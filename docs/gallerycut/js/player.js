// 미리보기 재생 엔진: 숨긴 <video>/<audio>를 재생하며 캔버스에 합성, 소리는 WebAudio
import { store } from './store.js';
import { media, thumbAt, audioWindow, takeEl, giveEl, onUserGesture, FrameFeed, canFeed } from './media.js';
import { clipEnd, srcTime, mediaDur, canvasSize, mainSceneAt, findClip, avClips } from './model.js';
import { renderFrame, imageSource } from './render.js';
import { FPS } from './util.js';
const FB_WIN = 60; // 예비 소리를 한 번에 푸는 길이(초, 타임라인 기준)

export function fadeGain(c, t) {
  let g = c.volume ?? 1;
  const local = t - c.start, rem = clipEnd(c) - t;
  if (c.fadeIn > 0 && local < c.fadeIn) g *= Math.max(0, local / c.fadeIn);
  if (c.fadeOut > 0 && rem < c.fadeOut) g *= Math.max(0, rem / c.fadeOut);
  return g;
}
// 원본 시각 → 타임라인 시각
const tlTime = (c, s) => c.start + (s - (c.in || 0)) / (c.speed || 1);

// 클립별 미디어 요소를 시간에 맞춰 돌리는 장치(미리보기·실시간 녹화 공용)
// follow=true(미리보기): 재생 중에는 시계가 영상 요소를 따라간다 → 요소를 되감지 않는다(아이폰에서 되감기는 곧 버벅임)
export class ElementSync {
  constructor(holder, { audio = true, onFrame, follow = false, feedSize = 'export' } = {}) {
    this.holder = holder; this.audio = audio; this.onFrame = onFrame;
    this.follow = follow; this.feedSize = feedSize; this.feedBox = null;
    this.els = new Map(); this.ac = null; this.master = null;
    this.feeds = new Map(); // 클립 id → FrameFeed(영상 요소가 안 열릴 때 그림)
    this.spare = []; // 소리 장치에 묶인 채 쉬는 요소(다시 묶을 수 없어서 따로 둔다)
    this.playing = false; this.lastT = 0; this.lead = null;
    this.pick = null; // 진단용: 마지막에 그린 영상 클립의 그림 출처
  }
  ensureAudio() {
    if (!this.audio) return;
    if (!this.ac) {
      try {
        this.ac = new (window.AudioContext || window.webkitAudioContext)();
        this.master = this.ac.createGain();
        this.master.connect(this.ac.destination);
        for (const e of this.els.values()) this.connect(e);
      } catch (e) { this.ac = null; }
    }
    if (this.ac && this.ac.state === 'suspended') this.ac.resume().catch(() => {});
  }
  connect(e) {
    if (!this.audio || !this.ac || e.gain) return;
    if (e.el.__ac === this.ac && e.el.__gain) { e.gain = e.el.__gain; e.gain.gain.value = 0; e.el.muted = false; return; }
    try {
      const s = this.ac.createMediaElementSource(e.el);
      const g = this.ac.createGain();
      g.gain.value = 0;
      s.connect(g); g.connect(this.master);
      e.gain = g; e.el.muted = false;
      e.el.__ac = this.ac; e.el.__gain = g;
    } catch (err) { /* 요소 볼륨으로 대신 */ }
  }
  ensure(c) {
    let e = this.els.get(c.id);
    if (e && e.mediaId === c.mediaId) return e;
    if (e) this.drop(c.id);
    const m = media.get(c.mediaId);
    if (!m) return null;
    // 손길로 풀어 둔 요소를 먼저 쓴다(앱 속 브라우저는 손길 없이 만든 요소를 안 열어 줄 수 있다)
    const tag = c.type === 'audio' ? 'AUDIO' : 'VIDEO';
    const si = this.spare.findIndex((x) => x.tagName === tag);
    const el = si >= 0 ? this.spare.splice(si, 1)[0] : takeEl(c.type === 'audio' ? 'audio' : 'video');
    el.preload = 'auto'; el.playsInline = true; el.muted = true;
    el.src = m.url;
    if (this.onFrame) { el.addEventListener('seeked', this.onFrame); el.addEventListener('loadeddata', this.onFrame); }
    this.holder.append(el);
    e = { el, mediaId: c.mediaId, gain: null, born: performance.now(), wakes: 0, clip: c, inside: false,
      lastCT: -1, lastAdv: 0, advN: 0, live: false, liveAt: 0, notLiveAt: performance.now(), startAt: 0, lastSeek: 0, useEl: false };
    this.els.set(c.id, e);
    this.connect(e);
    return e;
  }
  drop(id) {
    this.dropFeed(id);
    const e = this.els.get(id);
    if (!e) return;
    this.fbStop(e);
    if (this.lead === e) this.lead = null;
    const el = e.el;
    if (this.onFrame) { el.removeEventListener('seeked', this.onFrame); el.removeEventListener('loadeddata', this.onFrame); }
    if (el.__ac && el.__ac === this.ac) { // 소리 장치에 묶인 요소: 소리를 끄고 이 장치 안에서만 다시 쓴다
      try { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); } catch (er) { /* */ }
      if (el.__gain) el.__gain.gain.value = 0;
      if (this.spare.length < 4) this.spare.push(el);
    } else giveEl(el);
    this.els.delete(id);
  }
  dropFeed(id) { const f = this.feeds.get(id); if (f) { f.close(); this.feeds.delete(id); } }
  // 사용자 손길(터치·클릭·재생 버튼) 안에서 불린다: 아직 안 열린 요소를 load()/play()로 깨운다
  wake() {
    const now = performance.now();
    for (const e of this.els.values()) {
      const el = e.el;
      el.__unlocked = true;
      if (el.readyState >= 2 || e.wakes >= 3 || now - e.born < 300) continue;
      e.wakes++;
      try { if (el.readyState === 0 && (el.networkState === 0 || el.networkState === 3)) el.load(); } catch (er) { /* */ }
      try {
        const p = el.play();
        if (p && p.then) p.then(() => { if (!this.playing || !e.inside) el.pause(); }, () => {});
      } catch (er) { /* */ }
    }
  }
  // 재생 버튼 손길 안에서 바로 부른다: 지금 자리 요소는 맞춰 두고 play()를 손길 안에서 부른다
  // (아이폰·앱 속 브라우저는 손길 밖에서 부른 소리 있는 play()를 막을 수 있다)
  kick(p, t) {
    if (!p) return;
    const now = performance.now();
    for (const tr of p.tracks) {
      for (const c of avClips(tr)) {
        const near = t >= c.start - 1.2 && t < clipEnd(c) + 0.6;
        if (!near) continue;
        const e = this.ensure(c);
        if (!e) continue;
        const el = e.el;
        el.__unlocked = true;
        const inside = t >= c.start && t < clipEnd(c) && !c.disabled;
        try { if (el.readyState === 0 && (el.networkState === 0 || el.networkState === 3)) el.load(); } catch (er) { /* */ }
        if (inside) {
          const md = mediaDur(c);
          const want = Math.max(0, Math.min(isFinite(md) ? md - 0.04 : 1e9, srcTime(c, t)));
          try { if (el.readyState >= 1 && Math.abs(el.currentTime - want) > 0.05) { el.currentTime = want; e.lastSeek = now; } } catch (er) { /* */ }
          try { if (Math.abs(el.playbackRate - (c.speed || 1)) > 1e-3) el.playbackRate = c.speed || 1; } catch (er) { /* */ }
        }
        e.startAt = now; e.lastTry = now; e.advN = 0;
        try {
          const pr = el.play();
          if (pr && pr.then) pr.then(() => { if (!this.playing || !e.inside) el.pause(); }, () => {});
        } catch (er) { /* */ }
      }
    }
  }
  // 영상 요소가 안 열려 소리가 안 날 때(앱 속 브라우저 등): 소리를 따로 풀어 WebAudio로 낸다
  fbStart(e, c) {
    if (e.fb || e.fbLoading || !this.ac) return;
    e.fbLoading = true;
    // 파일 전체가 아니라 지금 위치부터 클립 끝(최대 FB_WIN초)까지만 푼다. 다 쓰면 다음 조각을 다시 푼다
    const speed = c.speed || 1;
    const s0 = Math.max(0, srcTime(c, this.lastT));
    const sEnd = Math.min((c.in || 0) + c.dur * speed, s0 + FB_WIN * speed + 2);
    audioWindow(c.mediaId, s0, sEnd).then((w) => {
      e.fbLoading = false;
      if (!w || !this.playing || this.els.get(c.id) !== e || e.fb || !this.ac) return;
      const t = this.lastT;
      if (t < c.start || t >= clipEnd(c)) return;
      if (e.live) return; // 그 사이 영상 요소가 살아났다
      const off = Math.max(0, srcTime(c, t));
      const boff = w.off + (off - s0); // 받은 조각 안 위치
      if (boff < 0 || boff >= w.buf.duration) return;
      const src = this.ac.createBufferSource();
      src.buffer = w.buf; src.playbackRate.value = speed;
      const g = this.ac.createGain(); g.gain.value = 0;
      src.connect(g); g.connect(this.master);
      src.start(0, boff);
      e.fb = { src, g, off, at: this.ac.currentTime, speed, end: w.end };
    }).catch(() => { e.fbLoading = false; });
  }
  fbStop(e) {
    if (!e || !e.fb) return;
    try { e.fb.src.stop(); } catch (er) { /* */ }
    try { e.fb.src.disconnect(); e.fb.g.disconnect(); } catch (er) { /* */ }
    e.fb = null;
  }
  // 소리 장치의 "지금 들리는" 시각(띄엄띄엄 오르는 currentTime 대신 출력 시각으로 매끄럽게)
  acNow() {
    const ac = this.ac;
    try {
      const o = ac.getOutputTimestamp && ac.getOutputTimestamp();
      if (o && o.contextTime > 0 && o.performanceTime > 0) {
        const v = o.contextTime + (performance.now() - o.performanceTime) / 1000;
        if (Math.abs(v - ac.currentTime) < 0.5) return v;
      }
    } catch (er) { /* */ }
    return ac.currentTime;
  }
  fbPos(fb) { return fb.off + Math.max(0, this.acNow() - fb.at) * fb.speed; }
  setVol(e, v) {
    if (e.gain) { e.gain.gain.value = v; }
    else { e.el.muted = v <= 0.001; e.el.volume = Math.max(0, Math.min(1, v)); }
  }
  // 요소가 실제로 앞으로 가고 있는지 본다(아이폰은 play() 뒤 한참 있다가 움직이기도 한다)
  track(e, now) {
    const el = e.el;
    const ct = el.currentTime;
    const moving = !el.paused && !el.seeking && el.readyState >= 2;
    if (moving && ct !== e.lastCT) {
      if (e.lastCT >= 0 && ct > e.lastCT && ct - e.lastCT < 0.5) e.advN++;
      e.lastAdv = now;
    }
    if (!moving) e.advN = 0;
    e.lastCT = ct;
    const live = moving && e.advN >= 2 && now - e.lastAdv < 400;
    if (live && !e.live) e.liveAt = now;
    if (!live && e.live) e.notLiveAt = now;
    e.live = live;
  }
  sync(p, t, playing) {
    const live = new Set();
    this.playing = playing; this.lastT = t;
    const now = performance.now();
    for (const tr of p.tracks) {
      for (const c of avClips(tr)) {
        live.add(c.id);
        const lead = playing ? 1.2 : 0.6;
        const near = t >= c.start - lead && t < clipEnd(c) + 0.6;
        const e = near ? this.ensure(c) : this.els.get(c.id);
        if (!e) continue;
        e.clip = c;
        const el = e.el;
        const md = mediaDur(c);
        const want = t < c.start ? (c.in || 0) : Math.max(0, Math.min(isFinite(md) ? md - 0.04 : 1e9, srcTime(c, t)));
        const inside = t >= c.start && t < clipEnd(c);
        e.inside = inside && !c.disabled;
        const audible = inside && !c.disabled && !c.muted && !tr.muted && !(tr.hidden && c.type !== 'audio');
        if (this.follow) this.track(e, now);
        // 소리 대신 내기: 재생 중인데 요소가 오래 안 움직이면 WebAudio로 소리를 낸다. 요소가 살아나면 요소 소리로 돌아간다
        const m = media.get(c.mediaId);
        const elDead = this.follow ? (!e.live && now - Math.max(e.notLiveAt, e.startAt, e.born) > 1000) : (el.readyState < 2 && now - e.born > 1500);
        let fbOn = false;
        if (playing && inside && !c.disabled && this.audio && this.ac && m && m.hasAudio && (e.fb || elDead)) {
          if (e.fb && this.follow && e.live && now - e.liveAt > 300) this.fbStop(e); // 요소가 살아났다
          else {
            if (e.fb) {
              const pos = this.fbPos(e.fb);
              const lim = this.follow ? 1.0 : 0.35; // 시계가 이 소리를 따라가므로 크게 어긋날 때만 다시
              const srcEnd = (c.in || 0) + c.dur * (c.speed || 1);
              if (Math.abs(pos - want) > lim || e.fb.speed !== (c.speed || 1) || (pos > e.fb.end - 0.05 && e.fb.end < srcEnd - 0.1)) this.fbStop(e); // 어긋남·풀어 둔 조각 끝(클립 끝 전)
              else if (!e.fb.pre && e.fb.end < srcEnd - 0.1 && pos > e.fb.end - 4) {
                // 조각이 곧 끝난다 → 다음 조각을 미리 풀어 둔다(끊김 줄이기)
                e.fb.pre = true;
                const s1 = Math.max(0, e.fb.end - 1.5);
                audioWindow(c.mediaId, s1, Math.min(srcEnd, s1 + FB_WIN * (c.speed || 1) + 2)).catch(() => {});
              }
            }
            if (!e.fb) this.fbStart(e, c);
            else { e.fb.g.gain.value = audible ? fadeGain(c, t) : 0; fbOn = true; }
          }
        } else if (e.fb) this.fbStop(e);
        this.setVol(e, this.audio && audible && !fbOn ? fadeGain(c, t) : 0);
        if (playing && inside && !c.disabled) {
          if (Math.abs(el.playbackRate - (c.speed || 1)) > 1e-3) el.playbackRate = c.speed || 1;
          if (!this.follow) {
            if (el.paused) {
              if (Math.abs(el.currentTime - want) > 0.05) el.currentTime = want;
              if (el.readyState > 0 || !e.lastTry || now - e.lastTry > 1000) { e.lastTry = now; el.play().catch(() => {}); }
            } else if (Math.abs(el.currentTime - want) > 0.3 && !el.seeking) {
              el.currentTime = want;
            }
          } else if (el.paused) {
            // 안 움직이는 요소: 매 장면 되감지 않는다(한 번 맞추고 1초에 한 번만 play() 다시)
            if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - want) > 0.25 && now - e.lastSeek > 800) { el.currentTime = want; e.lastSeek = now; }
            if (!e.lastTry || now - e.lastTry > 1000) {
              e.lastTry = now; e.startAt = now;
              el.play().catch(() => {});
            }
          } else if (!el.seeking && this.lead !== e) {
            // 시계를 이끄는 요소는 절대 안 건드린다. 나머지는 0.5초 넘게 어긋날 때만 한 번(1.5초 쉬고) 맞춘다
            const d = el.currentTime - want;
            if (Math.abs(d) > 0.5 && now - e.lastSeek > 1500 && el.readyState >= 1) { el.currentTime = want; e.lastSeek = now; e.advN = 0; }
          }
        } else {
          if (!el.paused) el.pause();
          if (!el.seeking && Math.abs(el.currentTime - want) > 0.5 / FPS && el.readyState >= 1) el.currentTime = want;
        }
      }
    }
    for (const id of [...this.els.keys()]) if (!live.has(id)) this.drop(id);
    for (const [id, f] of [...this.feeds]) if (!live.has(id) || now - f.used > 4000) this.dropFeed(id); // 안 쓰는 그림 공급자 정리
  }
  // 재생 시계의 기준: 움직이는 영상 요소 > (막 시작하는 영상이면 잠깐 대기) > 대신 내는 소리 > 없음(자체 시계)
  leadTime(now) {
    if (!this.follow || !this.playing) return null;
    let best = this.lead && this.lead.live && this.lead.inside && this.els.get(this.lead.clip.id) === this.lead ? this.lead : null;
    if (!best) {
      for (const e of this.els.values()) {
        if (!e.inside || !e.live) continue;
        if (!best || (e.clip.type === 'video' && best.clip.type !== 'video')) best = e;
      }
    }
    this.lead = best;
    if (best) return { t: tlTime(best.clip, best.el.currentTime), src: 'video' };
    for (const e of this.els.values()) {
      if (e.inside && e.clip.type === 'video' && e.el.readyState >= 2 && e.startAt && now - e.startAt < 700 && !e.el.paused) return { hold: true };
    }
    for (const e of this.els.values()) {
      if (e.inside && e.fb) return { t: tlTime(e.clip, this.fbPos(e.fb)), src: 'audio' };
    }
    return null;
  }
  pauseAll() { this.playing = false; this.lead = null; for (const e of this.els.values()) { this.fbStop(e); if (!e.el.paused) e.el.pause(); this.setVol(e, 0); e.live = false; e.advN = 0; } }
  get(clip, t) {
    if (clip.type === 'image') return imageSource(clip);
    const e = this.els.get(clip.id);
    const now = performance.now();
    const elOk = e && e.el.readyState >= 2 && e.el.videoWidth;
    const elFrame = () => ({ img: e.el, w: e.el.videoWidth, h: e.el.videoHeight });
    if (elOk) {
      if (!this.follow || !this.playing) { this.note(clip, 'video'); return elFrame(); }
      // 재생 중: 요소가 움직이면 요소 그림. 잠깐 멈칫(0.6초 안)이거나 막 시작하는 중이면 요소 그림을 그대로 둔다(그림 바꿔치기 깜빡임 방지)
      if (e.live) e.useEl = true;
      else if (e.useEl && now - e.notLiveAt > 600) e.useEl = false;
      const starting = !e.el.paused && e.startAt && now - e.startAt < 700;
      if (e.live || e.useEl || starting) { this.note(clip, 'video'); return elFrame(); }
    }
    const m = media.get(clip.mediaId);
    const st = srcTime(clip, t);
    // 요소가 아직(또는 끝내) 안 열리면 그림 공급자(워커 VideoDecoder)에서 그 시각 그림을 꺼낸다
    const young = e && now - e.born <= 600;
    // 막 만든 요소는 잠깐 기다려 본다. 그래도 안 열리면(이벤트가 영영 안 올 수 있다) 다시 그려 그림 공급자로 넘어간다
    if (young && !e.recheck && this.onFrame) { e.recheck = true; setTimeout(() => { e.recheck = false; if (this.els.get(clip.id) === e && e.el.readyState < 2) this.onFrame(); }, 650); }
    if (m && m.kind === 'video' && m.blob && canFeed() && !young) {
      let f = this.feeds.get(clip.id);
      if (f && f.m !== m) { this.dropFeed(clip.id); f = null; }
      if (!f) { f = new FrameFeed(m, this.onFrame, { size: this.feedSize, box: this.feedBox }); this.feeds.set(clip.id, f); }
      const md = mediaDur(clip);
      const fr = f.get(Math.max(0, Math.min(isFinite(md) ? md - 0.04 : 1e9, st)), this.playing);
      if (fr) { this.note(clip, 'feed', fr, f); return fr; }
    }
    if (elOk) { this.note(clip, 'video'); return elFrame(); }
    const th = thumbAt(m, st);
    this.note(clip, 'thumb', th);
    return th ? { img: th, w: th.width, h: th.height } : null;
  }
  // 진단용 기록(맨 위 영상 클립 하나만): 그림 출처와 그 그림의 원본 시각, 소리 시각
  note(clip, path, fr, feed) {
    if (clip.type !== 'video') return;
    const e = this.els.get(clip.id);
    let vts = null, key = null;
    if (path === 'video') {
      const el = e.el;
      // 진단 중에는 실제로 화면에 나온 장면 시각을 쓴다(currentTime은 장면 사이에도 계속 오른다)
      if (this.dbgOn && !el.__rvfc && el.requestVideoFrameCallback) { el.__rvfc = true; const loop = (n, md) => { el.__mt = md.mediaTime; if (el.__rvfc) el.requestVideoFrameCallback(loop); }; el.requestVideoFrameCallback(loop); }
      vts = el.__rvfc && el.__mt != null ? el.__mt : el.currentTime; key = 'v' + Math.round(vts * 1000);
    }
    else if (path === 'feed') { vts = fr.ts; key = 'f' + Math.round(fr.ts * 1000); }
    else key = 't' + (fr ? (fr.width || 0) : 0);
    let ats = null;
    if (e && e.fb && this.ac) ats = this.fbPos(e.fb);
    else if (e && e.live) ats = e.el.currentTime;
    this.pick = { path, key, vts, ats, clip, feed: feed || null };
  }
}

export class Player {
  constructor(canvas, holder) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sync = new ElementSync(holder, { audio: true, follow: true, feedSize: 'preview', onFrame: () => { if (!store.playing) this.requestRender(); } });
    onUserGesture(() => this.sync.wake()); // 화면을 누를 때마다 안 열린 영상 요소를 깨운다
    this.raf = 0; this.pending = false;
    this.k = 1; this.W = 1080; this.H = 1920;
    this.dbg = null; // 진단 표시(시간 표시 세 번 누르기 또는 ?debug=1)
    store.on('time', (src) => { if (src !== 'player') { if (store.playing) this.restartClock(); this.syncNow(); this.requestRender(); } });
    store.on('project', () => { this.syncNow(); this.requestRender(); });
    store.on('render', () => this.requestRender());
  }
  syncNow() { if (store.p) this.sync.sync(store.p, store.t, store.playing); }
  layout(cssW, cssH) {
    const p = store.p;
    if (!p) return;
    const { W, H } = canvasSize(p);
    this.W = W; this.H = H;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const k = Math.min(1, (cssW * dpr) / W);
    const pw = Math.max(2, Math.round(W * k)), ph = Math.max(2, Math.round(H * k));
    if (this.canvas.width !== pw || this.canvas.height !== ph) { this.canvas.width = pw; this.canvas.height = ph; }
    this.k = pw / W;
    this.sync.feedBox = { w: pw, h: ph };
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.requestRender();
  }
  requestRender() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.draw(); });
  }
  draw() {
    const p = store.p;
    if (!p) { this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); return; }
    this.sync.pick = null;
    renderFrame(this.ctx, p, store.t, this.sync, {
      W: this.W, H: this.H, k: this.k, pw: this.canvas.width, ph: this.canvas.height,
      original: store.compare, noAnim: store.mode === 'photo', hideId: store.editingId || null, preview: true,
    });
    if (this.dbg) this.debugTick();
    store.emit('drawn');
  }
  play() {
    if (store.playing || store.mode === 'photo') return;
    const d = store.duration();
    if (d <= 0) return;
    this.sync.ensureAudio();
    this.sync.playing = true;
    if (store.t >= d - 1 / FPS) store.setTime(0, 'player');
    this.sync.kick(store.p, store.t); // 재생 버튼 = 사용자 손길 → 이 안에서 바로 play()
    this.sync.wake();
    store.playing = true;
    this.restartClock();
    this.lastT = store.t;
    store.emit('play');
    const tick = () => {
      if (!store.playing) return;
      const now = performance.now();
      let t = this.t0 + (now - this.n0) / 1000;
      // 시계 맞추기: 움직이는 영상(또는 대신 내는 소리)을 따라간다. 크게 어긋나면 그 자리로, 작으면 살살 당긴다
      const L = this.sync.leadTime(now);
      if (L && L.hold) { t = store.t; this.t0 = t; this.n0 = now; } // 영상이 막 시작하는 중: 시계를 잠깐 잡아 둔다
      else if (L) {
        const dlt = L.t - t;
        if (Math.abs(dlt) > 0.25) { t = L.t; this.t0 = t; this.n0 = now; }
        else { this.t0 += dlt * 0.2; t = this.t0 + (now - this.n0) / 1000; }
      }
      if (t < store.t && store.t - t < 0.25) t = store.t; // 살짝 뒤로 가는 건 막는다(그림이 앞뒤로 떨림)
      this.clockSrc = L ? (L.hold ? 'hold' : L.src) : 'clock';
      const dur = store.duration();
      if (t >= dur) { store.setTime(dur, 'player'); this.pause(); return; }
      store.t = t;
      store.emit('time', 'player');
      this.sync.sync(store.p, t, true);
      this.draw();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  restartClock() { this.t0 = store.t; this.n0 = performance.now(); }
  pause() {
    if (!store.playing) return;
    store.playing = false;
    cancelAnimationFrame(this.raf);
    this.sync.pauseAll();
    this.syncNow();
    store.emit('play');
    this.requestRender();
  }
  toggle() { store.playing ? this.pause() : this.play(); }
  // ── 진단 표시: 길(영상 요소/그림 공급자), 실제 fps, 버린 장면, 최대 끊김, 소리-그림 어긋남 ──
  setDebug(on, el) {
    if (on) { this.dbg = { el, keys: [], last: null, lastAt: 0, gaps: [], shownAt: 0 }; el.hidden = false; this.sync.dbgOn = true; this.requestRender(); }
    else { if (this.dbg) this.dbg.el.hidden = true; this.dbg = null; this.sync.dbgOn = false; }
  }
  debugTick() {
    const D = this.dbg, pk = this.sync.pick, now = performance.now();
    if (pk) {
      if (pk.key !== D.last) {
        if (D.lastAt && store.playing) D.gaps.push([now, now - D.lastAt]);
        D.keys.push(now); D.last = pk.key; D.lastAt = now;
      }
      D.av = pk.ats != null && pk.vts != null ? Math.round((pk.ats - pk.vts) * 1000) : null;
      D.path = pk.path; D.feed = pk.feed;
    }
    while (D.keys.length && now - D.keys[0] > 1000) D.keys.shift();
    while (D.gaps.length && now - D.gaps[0][0] > 5000) D.gaps.shift();
    if (now - D.shownAt < 250) return;
    D.shownAt = now;
    const f = D.feed;
    const maxGap = D.gaps.reduce((a, g) => Math.max(a, g[1]), 0);
    const lines = [
      `길 ${D.path === 'feed' ? '그림공급(' + (f ? f.st.mode : '') + ')' : D.path === 'video' ? '영상요소' : (D.path || '-')} · 시계 ${store.playing ? (this.clockSrc || '-') : '멈춤'}`,
      `${store.playing ? D.keys.length : 0}fps · 최대끊김 ${Math.round(maxGap)}ms · 소리차 ${D.av == null ? '-' : D.av + 'ms'}`,
      f ? `버림 ${f.st.dropped}+${f.st.skipped} · 줄 ${f.q.length} · 풀기 ${f.st.decoded} · 다시 ${f.st.restarts}` : '',
    ];
    D.el.textContent = lines.filter(Boolean).join('\n');
  }
}

export { findClip, mainSceneAt };
