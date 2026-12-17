// "숏폼 만들기" 분석 일꾼의 속(워커 highlight.worker.js가 돌린다. 워커를 못 쓰면 화면 스레드에서 같은 코드를 돌린다).
// 영상 파일을 Mediabunny(WebCodecs)로 직접 읽어 낮은 해상도 그림과 소리 세기만 뽑는다.
// 파일은 이 기기 안에서만 읽고, 밖으로 보내는 것은 없다.
//
// 받는 말: analyze{id, blob, a, b, width, step, near} · audio16k{id, blob, parts:[{s,e,at,gain}], total} · cancel
// 보내는 말: progress{id, frac, phase} · result{id, res} · audio{id, audio} · error{id, msg}
export function makeHighlightCore(post, loadMB) {
  let gen = 0; // 취소되면 올라간다

  const errMsg = (e) => String((e && (e.message || e.name)) || e || '알 수 없는 오류').slice(0, 200);

  function canvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
    return null;
  }

  // ── 두 그림(회색, gw×gh)의 차이와 전체 이동(카메라가 움직인 양)을 찾는다 ──
  function pairStats(A, B, gw, gh, R) {
    let z = 0, n = 0;
    for (let y = R; y < gh - R; y++) for (let x = R; x < gw - R; x++) { const i = y * gw + x; z += Math.abs(A[i] - B[i]); n++; }
    z /= Math.max(1, n);
    let best = z, bx = 0, by = 0;
    if (z > 0.01) {
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (!dx && !dy) continue;
          let s = 0;
          for (let y = R; y < gh - R; y += 1) {
            const ro = y * gw, rs = (y + dy) * gw + dx;
            for (let x = R; x < gw - R; x++) s += Math.abs(A[ro + x] - B[rs + x]);
            if (s / n > best) break; // 이미 더 나쁘다
          }
          s /= n;
          if (s < best) { best = s; bx = dx; by = dy; }
        }
      }
    }
    // 이동으로 차이가 많이 설명될 때만 "화면 전체가 움직였다"로 본다
    const global = best < z * 0.7;
    return { z, vx: global ? bx : 0, vy: global ? by : 0 };
  }

  // ── 그림: 열쇠 장면 + 바로 뒤 몇 장만 풀어(가볍다) 움직임·흔들림·밝기를 잰다 ──
  async function visual(mb, input, a, b, opt, g, prog) {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) return null;
    const pk = new mb.EncodedPacketSink(vt);
    const binSec = 0.5, nb = Math.max(1, Math.ceil((b - a) / binSec));
    const bytes = new Float32Array(nb);
    const keys = [];
    let first = null;
    try { first = await pk.getKeyPacket(a, { metadataOnly: true }); } catch (e) { first = null; }
    first ||= await pk.getFirstPacket({ metadataOnly: true });
    let nPk = 0, nKey = 0;
    if (first) {
      for await (const p of pk.packets(first, undefined, { metadataOnly: true })) {
        if (g !== gen) throw Object.assign(new Error('취소'), { cancelled: true });
        if (p.timestamp > b + 2) break;
        nPk++;
        if (p.type === 'key') { nKey++; if (p.timestamp >= a - 0.01 && p.timestamp < b) keys.push(p.timestamp); }
        else { const k = Math.floor((p.timestamp - a) / binSec); if (k >= 0 && k < nb) bytes[k] += p.byteLength; }
        if ((nPk & 2047) === 0) prog(0.08 * Math.min(1, (p.timestamp - a) / Math.max(0.1, b - a)), 'scan');
      }
    }
    const allKey = nPk > 0 && nKey >= nPk * 0.9; // 모든 장면이 열쇠 장면(압축 크기로는 움직임을 못 잰다)
    keys.sort((x, y) => x - y);

    const out = { binSec, bytes: allKey ? null : bytes, keyCount: nKey, pkCount: nPk, mode: 'none', t: [], motion: [], shake: [], luma: [], change: [] };
    const canDec = typeof VideoDecoder !== 'undefined' && (await vt.canDecode().catch(() => false));
    if (!canDec) { prog(0.6, 'vis'); return out; }

    // 그릴 크기
    const dw = (await vt.getDisplayWidth()) || 16, dh = (await vt.getDisplayHeight()) || 9;
    const W = Math.max(16, Math.round(opt.width)), H = Math.max(9, Math.round(W * dh / dw));
    const cv = canvas(W, H);
    if (!cv) { prog(0.6, 'vis'); return out; }
    const cx = cv.getContext('2d', { willReadFrequently: true, alpha: false });
    // 비교용 회색 격자(그림의 절반 크기)
    const gw = Math.max(8, Math.floor(W / 2)), gh = Math.max(6, Math.floor(H / 2));
    const R = W >= 128 ? 5 : 3;
    const toGray = () => {
      const d = cx.getImageData(0, 0, W, H).data;
      const G = new Float32Array(gw * gh);
      let lum = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          let s = 0;
          for (let yy = 0; yy < 2; yy++) for (let xx = 0; xx < 2; xx++) {
            const i = ((y * 2 + yy) * W + (x * 2 + xx)) * 4;
            s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          }
          const v = s / (4 * 255);
          G[y * gw + x] = v; lum += v;
        }
      }
      return { G, lum: lum / (gw * gh) };
    };

    // 지점 고르기: step 칸마다 그 칸 안의 첫 열쇠 장면. 열쇠 장면이 드물면 순서대로 다 푸는 길로
    // 열쇠 장면 간격이 지점 간격보다 넓으면(폰 영상은 보통 1~2초) 지점 간격을 열쇠 간격에 맞춘다(조각 길이까지)
    let step = opt.step;
    const near = Math.max(1, opt.near | 0);
    if (keys.length >= 3) {
      const gaps = [];
      for (let i = 1; i < keys.length; i++) gaps.push(keys[i] - keys[i - 1]);
      gaps.sort((x, y) => x - y);
      const med = gaps[gaps.length >> 1];
      if (med > step && med <= (opt.maxStep || 2) + 0.05) step = med * 0.999;
    }
    out.step = step;
    const wins = Math.max(1, Math.ceil((b - a) / step));
    const pts = [];
    let ki = 0;
    for (let w = 0; w < wins; w++) {
      const w0 = a + w * step, w1 = Math.min(b, w0 + step);
      while (ki < keys.length && keys[ki] < w0 - 1e-3) ki++;
      if (ki < keys.length && keys[ki] < w1 - 1e-3) pts.push(keys[ki]);
    }
    const useKeys = pts.length >= wins * 0.7;
    const groups = []; // {t, frames:[{ts,G,lum}]}
    const total = useKeys ? pts.length : wins;
    let done = 0, lastProg = 0;
    const tick = () => { const now = Date.now(); if (now - lastProg > 150) { lastProg = now; prog(0.08 + 0.52 * done / Math.max(1, total), 'vis'); } };

    if (useKeys) {
      out.mode = 'keys';
      const cfg = await vt.getDecoderConfig();
      let decErr = null;
      const span = []; // 그룹별 [시작, 끝] 시각
      const onFrame = (f) => {
        try {
          const ts = f.timestamp / 1e6;
          // 어느 그룹 그림인지(시각으로 찾는다)
          let gi = -1;
          for (let k = span.length - 1; k >= 0 && k >= span.length - 4; k--) if (ts >= span[k][0] - 1e-3 && ts <= span[k][1] + 1e-3) { gi = k; break; }
          if (gi < 0) for (let k = 0; k < span.length; k++) if (ts >= span[k][0] - 1e-3 && ts <= span[k][1] + 1e-3) { gi = k; break; }
          if (gi >= 0) {
            cx.drawImage(f, 0, 0, W, H);
            const r = toGray();
            groups[gi].frames.push({ ts, G: r.G, lum: r.lum });
          }
        } catch (e) { /* 한 장 실패는 넘어간다 */ } finally { f.close(); }
      };
      const dec = new VideoDecoder({ output: onFrame, error: (e) => { decErr = e; } });
      dec.configure(cfg);
      for (let i = 0; i < pts.length; i++) {
        if (g !== gen) { try { dec.close(); } catch (e) { /* */ } throw Object.assign(new Error('취소'), { cancelled: true }); }
        if (decErr) break;
        const kp = await pk.getPacket(pts[i]);
        if (!kp || kp.type !== 'key') { done++; continue; }
        const list = [kp];
        let q = kp;
        for (let j = 0; j < near; j++) { q = await pk.getNextPacket(q); if (!q || q.type === 'key') break; list.push(q); }
        let hi = kp.timestamp;
        for (const x of list) hi = Math.max(hi, x.timestamp + (x.duration || 0) * 0.5);
        groups.push({ t: kp.timestamp, frames: [] });
        span.push([kp.timestamp, hi]);
        for (const x of list) dec.decode(x.toEncodedVideoChunk());
        // 디코더가 밀리지 않게 기다린다
        while (dec.decodeQueueSize > 6 && !decErr) await new Promise((r) => setTimeout(r, 1));
        done++; tick();
        if ((i & 15) === 15) await new Promise((r) => setTimeout(r, 0)); // 출력 받을 틈
      }
      try { if (!decErr) await dec.flush(); } catch (e) { decErr = decErr || e; }
      try { dec.close(); } catch (e) { /* */ }
      if (decErr && !groups.some((x) => x.frames.length)) throw decErr;
    } else {
      // 열쇠 장면이 드문 영상: 처음부터 순서대로 풀되, 지점 가까운 그림만 그린다
      out.mode = 'seq';
      const sink = new mb.VideoSampleSink(vt);
      let w = 0, cur = null;
      for await (const s of sink.samples(a, b)) {
        if (g !== gen) { s.close(); throw Object.assign(new Error('취소'), { cancelled: true }); }
        const ts = s.timestamp;
        const wi = Math.floor((ts - a) / step);
        if (wi !== w || !cur) {
          if (cur && cur.frames.length) groups.push(cur);
          w = wi; cur = { t: ts, frames: [] };
          done = Math.min(total, wi); tick();
        }
        if (cur.frames.length <= near) {
          try { s.draw(cx, 0, 0, W, H); const r = toGray(); cur.frames.push({ ts, G: r.G, lum: r.lum }); } catch (e) { /* */ }
        }
        s.close();
      }
      if (cur && cur.frames.length) groups.push(cur);
    }

    // 지점별 숫자 만들기
    let prevG = null;
    const scale = 64 / gw; // 64px 폭 기준으로 맞춘 이동량
    for (const gr of groups) {
      const fr = gr.frames.sort((x, y) => x.ts - y.ts);
      if (!fr.length) continue;
      let zs = 0, nz = 0, acc = 0, na = 0, pv = null;
      for (let k = 1; k < fr.length; k++) {
        const dt = Math.max(1 / 120, fr[k].ts - fr[k - 1].ts);
        const ps = pairStats(fr[k - 1].G, fr[k].G, gw, gh, R);
        const per = (1 / 30) / dt; // 1/30초당 값으로 맞춘다
        zs += ps.z * per; nz++;
        const v = { x: ps.vx * scale * per, y: ps.vy * scale * per };
        if (pv) { acc += Math.hypot(v.x - pv.x, v.y - pv.y); na++; }
        pv = v;
      }
      out.t.push(gr.t);
      out.motion.push(nz ? zs / nz : 0);
      out.shake.push(na ? acc / na : 0);
      out.luma.push(fr[0].lum);
      let ch = 0;
      if (prevG) { const A = fr[0].G; let s = 0; for (let i = 0; i < A.length; i++) s += Math.abs(A[i] - prevG[i]); ch = s / A.length; }
      out.change.push(ch);
      prevG = fr[0].G;
    }
    prog(0.6, 'vis');
    return out;
  }

  // ── 소리: 20ms 조각마다 세기·말소리 대역 세기·부호 바뀜 수(파일은 조각씩 풀어 통째로 안 올린다) ──
  function biquad(type, f0, sr, q = 0.707) {
    const w = 2 * Math.PI * f0 / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; } else { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; }
    const a0 = 1 + al, a1 = -2 * cs, a2 = 1 - al;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
  }
  const bq = (f, x) => { const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2; f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y; return y; };

  async function monoOf(s, tmp) {
    const ch = s.numberOfChannels, nf = s.numberOfFrames;
    const mono = new Float32Array(nf);
    for (let c = 0; c < ch; c++) {
      const need = s.allocationSize({ planeIndex: c, format: 'f32-planar' }) / 4;
      if (!tmp.buf || tmp.buf.length < need) tmp.buf = new Float32Array(need);
      s.copyTo(tmp.buf, { planeIndex: c, format: 'f32-planar' });
      for (let j = 0; j < nf; j++) mono[j] += tmp.buf[j];
    }
    if (ch > 1) for (let j = 0; j < nf; j++) mono[j] /= ch;
    return mono;
  }

  async function audioFeat(mb, input, a, b, g, prog, p0, p1) {
    if (typeof AudioDecoder === 'undefined') return null;
    const at = await input.getPrimaryAudioTrack();
    if (!at || !(await at.canDecode().catch(() => false))) return null;
    const sr = await at.getSampleRate();
    const FS = 0.02, n = Math.max(1, Math.ceil((b - a) / FS));
    const e = new Float32Array(n), eb = new Float32Array(n), zc = new Float32Array(n), cnt = new Uint16Array(n);
    const hp = biquad('hp', 300, sr), lp = biquad('lp', 3000, sr);
    const sink = new mb.AudioSampleSink(at);
    const tmp = {};
    let prev = 0, lastProg = 0;
    for await (const s of sink.samples(a, b)) {
      if (g !== gen) { s.close(); throw Object.assign(new Error('취소'), { cancelled: true }); }
      let mono;
      try { mono = await monoOf(s, tmp); } finally { s.close(); }
      const t0 = s.timestamp;
      const base = (t0 - a) / FS, per = 1 / (sr * FS);
      for (let j = 0; j < mono.length; j++) {
        const k = Math.floor(base + j * per);
        const x = mono[j];
        const y = bq(lp, bq(hp, x));
        if (k < 0 || k >= n) { prev = x; continue; }
        e[k] += x * x; eb[k] += y * y; cnt[k]++;
        if ((x >= 0) !== (prev >= 0)) zc[k]++;
        prev = x;
      }
      const now = Date.now();
      if (now - lastProg > 150) { lastProg = now; prog(p0 + (p1 - p0) * Math.min(1, (t0 - a) / Math.max(0.1, b - a)), 'sound'); }
    }
    for (let k = 0; k < n; k++) { const c = cnt[k] || 1; e[k] /= c; eb[k] /= c; zc[k] /= c; }
    return { frameSec: FS, e, eb, zc, sr };
  }

  // ── 자막용 소리: 고른 구간만 풀어 16kHz 모노로 타임라인 자리에 깐다 ──
  async function audio16k(mb, input, parts, total, g) {
    const SR = 16000;
    const len = Math.max(1, Math.ceil(total * SR));
    const sum = new Float32Array(len), cnt = new Uint8Array(len);
    const at = await input.getPrimaryAudioTrack();
    if (!at || typeof AudioDecoder === 'undefined' || !(await at.canDecode().catch(() => false))) return null;
    const sr = await at.getSampleRate();
    const sink = new mb.AudioSampleSink(at);
    const tmp = {};
    for (const pt of parts) {
      const gain = pt.gain ?? 1;
      for await (const s of sink.samples(pt.s, pt.e)) {
        if (g !== gen) { s.close(); throw Object.assign(new Error('취소'), { cancelled: true }); }
        let mono;
        try { mono = await monoOf(s, tmp); } finally { s.close(); }
        const t0 = s.timestamp;
        for (let j = 0; j < mono.length; j++) {
          const t = t0 + j / sr;
          if (t < pt.s || t >= pt.e) continue;
          const i = Math.floor((pt.at + (t - pt.s)) * SR);
          if (i < 0 || i >= len) continue;
          sum[i] += mono[j] * gain; if (cnt[i] < 255) cnt[i]++;
        }
      }
    }
    for (let i = 0; i < len; i++) if (cnt[i]) sum[i] /= cnt[i];
    return sum;
  }

  async function withInput(blob, fn) {
    const mb = await loadMB();
    const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS });
    try { return await fn(mb, input); } finally { try { input.dispose(); } catch (e) { /* */ } }
  }

  return async function onMessage(m) {
    if (!m) return;
    if (m.type === 'cancel') { gen++; return; }
    const g = gen, id = m.id;
    try {
      if (m.type === 'analyze') {
        const t0 = Date.now();
        const prog = (frac, phase) => post({ type: 'progress', id, frac, phase });
        const res = await withInput(m.blob, async (mb, input) => {
          const dur = await input.computeDuration();
          const a = Math.max(0, m.a || 0), b = Math.min(dur || m.b, m.b || dur);
          const vis = await visual(mb, input, a, b, m, g, prog);
          let aud = null;
          try { aud = await audioFeat(mb, input, a, b, g, prog, 0.6, 1); } catch (e) { if (e.cancelled) throw e; aud = null; }
          return { a, b, dur, vis, aud };
        });
        res.ms = Date.now() - t0;
        if (g !== gen) return;
        post({ type: 'result', id, res });
      } else if (m.type === 'audio16k') {
        const audio = await withInput(m.blob, (mb, input) => audio16k(mb, input, m.parts, m.total, g));
        if (g !== gen) return;
        post({ type: 'audio', id, audio }, audio ? [audio.buffer] : []);
      }
    } catch (e) {
      if (e && e.cancelled) return;
      post({ type: 'error', id, msg: errMsg(e) });
    }
  };
}
