// 그림 공급 일꾼의 속(FrameFeed가 씀): 영상 파일을 VideoDecoder로 "재생 위치보다 조금 앞서" 풀어
// 미리보기 크기의 작은 그림(ImageBitmap)으로 보낸다. 워커 안에서 돌면 화면 스레드가 안 막힌다.
// 워커를 못 쓰는 브라우저에서는 화면 스레드에서 같은 코드를 그대로 돌린다.
//
// 받는 말: open{blob,w,h,fpsCap} · seek{gen,t,ahead} · pos{t,ahead} · close
// 보내는 말: ready{w,h} · frame{gen,ts,dur,bmp,w,h,st} · end{gen} · error{msg,phase}
export function makeFeedCore(post, loadMB) {
  let input = null, sink = null, rot = 0, W = 0, H = 0;
  let openP = null, closed = false;
  let gen = 0, play = 0, ahead = 0.6, minGap = 0;
  let wake = null;
  let testDelay = 0, drawCost = 0; // 시험용(느린 폰 흉내). 평소엔 0
  let oc = null, octx = null;
  const st = { decoded: 0, sent: 0, skipped: 0, restarts: 0 };
  const busy = (ms) => { const e = performance.now() + ms; while (performance.now() < e) { /* 시험용 */ } };
  const poke = () => { const w = wake; wake = null; if (w) w(); };

  function surface() {
    if (oc) return;
    if (typeof OffscreenCanvas !== 'undefined') oc = new OffscreenCanvas(W, H);
    else { oc = document.createElement('canvas'); oc.width = W; oc.height = H; }
    octx = oc.getContext('2d', { alpha: false });
  }
  function grab() {
    if (oc.transferToImageBitmap) return oc.transferToImageBitmap(); // 복사 없이 넘김, 캔버스는 다음 장에 다시 씀
    const c = oc; oc = null; octx = null; return c; // 오프스크린 캔버스가 없으면 캔버스째 넘긴다
  }

  async function open(m) {
    testDelay = +m.testDelay || 0; drawCost = +m.drawCost || 0;
    minGap = m.fpsCap > 0 ? 1 / m.fpsCap : 0;
    const mb = await loadMB();
    input = new mb.Input({ source: new mb.BlobSource(m.blob), formats: mb.ALL_FORMATS });
    const vt = await input.getPrimaryVideoTrack();
    if (!vt || !(await vt.canDecode())) throw new Error('이 영상은 여기서 못 풀어요');
    rot = (await vt.getRotation()) || 0;
    W = Math.max(2, Math.round(m.w)); H = Math.max(2, Math.round(m.h));
    sink = new mb.VideoSampleSink(vt);
    post({ type: 'ready', w: W, h: H });
  }

  async function run(g, t0) {
    let it = null, last = -1, first = true;
    try {
      await openP;
      if (g !== gen || closed) return;
      it = sink.samples(Math.max(0, t0)); // t0이 든 장면부터(앞 열쇠 장면부터 풀어서 버린다)
      for (;;) {
        if (g !== gen || closed) break;
        const r = await it.next();
        if (r.done || !r.value) { if (g === gen && !closed) post({ type: 'end', gen: g }); break; }
        const s = r.value;
        st.decoded++;
        if (testDelay) busy(testDelay);
        if (g !== gen || closed) { s.close(); break; }
        const ts = s.timestamp, dur = s.duration || 0;
        // 이미 지나간 장면, 너무 촘촘한 장면(60fps → 30fps)은 그림으로 안 옮기고 버린다
        const late = !first && ts + dur < play - 0.001;
        const dense = !first && last >= 0 && ts - last < minGap - 0.002;
        if (late || dense) { s.close(); st.skipped++; continue; }
        surface();
        try { s.drawWithFit(octx, { fit: 'fill', rotation: rot }); } finally { s.close(); }
        if (drawCost) busy((W * H) / drawCost);
        const bmp = grab();
        first = false; last = ts; st.sent++;
        post({ type: 'frame', gen: g, ts, dur, bmp, w: W, h: H, st: { ...st } }, bmp && bmp.close ? [bmp] : []);
        // 충분히 앞서 풀었으면 재생 위치가 따라올 때까지 쉰다
        while (g === gen && !closed && ts - play > ahead) await new Promise((res) => { wake = res; });
      }
    } catch (e) {
      if (g === gen && !closed) post({ type: 'error', phase: 'run', msg: String((e && (e.message || e.name)) || e) });
    } finally {
      try { await it?.return?.(); } catch (e) { /* */ }
    }
  }

  return function onMessage(m) {
    if (!m || closed) return;
    if (m.type === 'open') {
      openP = open(m).catch((e) => { post({ type: 'error', phase: 'open', msg: String((e && (e.message || e.name)) || e) }); throw e; });
      openP.catch(() => {});
    } else if (m.type === 'seek') {
      gen = m.gen; play = m.t; if (m.ahead > 0) ahead = m.ahead;
      st.restarts++;
      poke();
      run(gen, m.t);
    } else if (m.type === 'pos') {
      play = m.t; if (m.ahead > 0) ahead = m.ahead;
      poke();
    } else if (m.type === 'close') {
      closed = true; poke();
      try { input?.dispose(); } catch (e) { /* */ }
      input = null; sink = null; oc = null; octx = null;
    }
  };
}
