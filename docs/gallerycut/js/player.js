// 미리보기 재생 엔진: 숨긴 <video>/<audio>를 재생하며 캔버스에 합성, 소리는 WebAudio
import { store } from './store.js';
import { media, thumbAt, getAudioBuffer, takeEl, giveEl, onUserGesture, FrameFeed, canFeed } from './media.js';
import { clipEnd, srcTime, mediaDur, canvasSize, mainSceneAt, findClip, avClips } from './model.js';
import { renderFrame, imageSource } from './render.js';
import { FPS } from './util.js';

export function fadeGain(c, t) {
  let g = c.volume ?? 1;
  const local = t - c.start, rem = clipEnd(c) - t;
  if (c.fadeIn > 0 && local < c.fadeIn) g *= Math.max(0, local / c.fadeIn);
  if (c.fadeOut > 0 && rem < c.fadeOut) g *= Math.max(0, rem / c.fadeOut);
  return g;
}

// 클립별 미디어 요소를 시간에 맞춰 돌리는 장치(미리보기·실시간 녹화 공용)
export class ElementSync {
  constructor(holder, { audio = true, onFrame } = {}) {
    this.holder = holder; this.audio = audio; this.onFrame = onFrame;
    this.els = new Map(); this.ac = null; this.master = null;
    this.feeds = new Map(); // 클립 id → FrameFeed(영상 요소가 준비 전일 때 그림)
    this.spare = []; // 소리 장치에 묶인 채 쉬는 요소(다시 묶을 수 없어서 따로 둔다)
    this.playing = false; this.lastT = 0;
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
    e = { el, mediaId: c.mediaId, gain: null, born: performance.now(), wakes: 0 };
    this.els.set(c.id, e);
    this.connect(e);
    return e;
  }
  drop(id) {
    this.dropFeed(id);
    const e = this.els.get(id);
    if (!e) return;
    this.fbStop(e);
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
      try { if (el.readyState === 0) el.load(); } catch (er) { /* */ }
      try {
        const p = el.play();
        if (p && p.then) p.then(() => { if (!this.playing) el.pause(); }, () => {});
      } catch (er) { /* */ }
    }
  }
  // 영상 요소가 안 열려 소리가 안 날 때(앱 속 브라우저 등): 소리를 따로 풀어 WebAudio로 낸다
  fbStart(e, c) {
    if (e.fb || e.fbLoading || !this.ac) return;
    e.fbLoading = true;
    getAudioBuffer(c.mediaId).then((buf) => {
      e.fbLoading = false;
      if (!buf || !this.playing || this.els.get(c.id) !== e || e.fb || !this.ac) return;
      const t = this.lastT;
      if (t < c.start || t >= clipEnd(c)) return;
      const off = Math.max(0, srcTime(c, t));
      if (off >= buf.duration) return;
      const src = this.ac.createBufferSource();
      src.buffer = buf; src.playbackRate.value = c.speed || 1;
      const g = this.ac.createGain(); g.gain.value = 0;
      src.connect(g); g.connect(this.master);
      src.start(0, off);
      e.fb = { src, g, off, at: this.ac.currentTime, speed: c.speed || 1 };
    }).catch(() => { e.fbLoading = false; });
  }
  fbStop(e) {
    if (!e || !e.fb) return;
    try { e.fb.src.stop(); } catch (er) { /* */ }
    try { e.fb.src.disconnect(); e.fb.g.disconnect(); } catch (er) { /* */ }
    e.fb = null;
  }
  setVol(e, v) {
    if (e.gain) { e.gain.gain.value = v; }
    else { e.el.muted = v <= 0.001; e.el.volume = Math.max(0, Math.min(1, v)); }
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
        const el = e.el;
        const md = mediaDur(c);
        const want = Math.max(0, Math.min(isFinite(md) ? md - 0.04 : 1e9, srcTime(c, t)));
        const inside = t >= c.start && t < clipEnd(c);
        const audible = inside && !c.disabled && !c.muted && !tr.muted && !(tr.hidden && c.type !== 'audio');
        this.setVol(e, this.audio && audible ? fadeGain(c, t) : 0);
        // 소리 대신 내기: 재생 중인데 요소가 1.5초 넘게 안 열린 채면
        const m = media.get(c.mediaId);
        if (playing && inside && !c.disabled && this.audio && this.ac && m && m.hasAudio && (e.fb || (el.readyState < 2 && now - e.born > 1500))) {
          if (e.fb) {
            const pos = e.fb.off + (this.ac.currentTime - e.fb.at) * e.fb.speed;
            if (Math.abs(pos - want) > 0.35 || e.fb.speed !== (c.speed || 1)) this.fbStop(e); // 어긋나면 그 자리에서 다시
          }
          if (!e.fb) this.fbStart(e, c);
          else { e.fb.g.gain.value = audible ? fadeGain(c, t) : 0; this.setVol(e, 0); }
        } else if (e.fb) this.fbStop(e);
        if (playing && inside && !c.disabled) {
          if (Math.abs(el.playbackRate - (c.speed || 1)) > 1e-3) el.playbackRate = c.speed || 1;
          if (el.paused) {
            if (Math.abs(el.currentTime - want) > 0.05) el.currentTime = want;
            // 안 열린 요소에 매 장면 play()를 부르지 않는다(1초에 한 번만 다시 시도)
            if (el.readyState > 0 || !e.lastTry || now - e.lastTry > 1000) { e.lastTry = now; el.play().catch(() => {}); }
          } else if (Math.abs(el.currentTime - want) > 0.3 && !el.seeking) {
            el.currentTime = want;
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
  pauseAll() { this.playing = false; for (const e of this.els.values()) { this.fbStop(e); if (!e.el.paused) e.el.pause(); this.setVol(e, 0); } }
  get(clip, t) {
    if (clip.type === 'image') return imageSource(clip);
    const e = this.els.get(clip.id);
    if (e && e.el.readyState >= 2 && e.el.videoWidth) return { img: e.el, w: e.el.videoWidth, h: e.el.videoHeight };
    const m = media.get(clip.mediaId);
    const st = srcTime(clip, t);
    // 요소가 아직(또는 끝내) 안 열리면 VideoDecoder로 그 시각 그림을 풀어 쓴다
    const young = e && performance.now() - e.born <= 600;
    // 막 만든 요소는 잠깐 기다려 본다. 그래도 안 열리면(이벤트가 영영 안 올 수 있다) 다시 그려 그림 공급자로 넘어간다
    if (young && !e.recheck && this.onFrame) { e.recheck = true; setTimeout(() => { e.recheck = false; if (this.els.get(clip.id) === e && e.el.readyState < 2) this.onFrame(); }, 650); }
    if (m && m.kind === 'video' && m.blob && canFeed() && !young) {
      let f = this.feeds.get(clip.id);
      if (f && f.m !== m) { this.dropFeed(clip.id); f = null; }
      if (!f) { f = new FrameFeed(m, this.onFrame); this.feeds.set(clip.id, f); }
      const md = mediaDur(clip);
      const fr = f.get(Math.max(0, Math.min(isFinite(md) ? md - 0.04 : 1e9, st)));
      if (fr) return fr;
    }
    const th = thumbAt(m, st);
    return th ? { img: th, w: th.width, h: th.height } : null;
  }
}

export class Player {
  constructor(canvas, holder) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sync = new ElementSync(holder, { audio: true, onFrame: () => this.requestRender() });
    onUserGesture(() => this.sync.wake()); // 화면을 누를 때마다 안 열린 영상 요소를 깨운다
    this.raf = 0; this.pending = false;
    this.k = 1; this.W = 1080; this.H = 1920;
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
    renderFrame(this.ctx, p, store.t, this.sync, {
      W: this.W, H: this.H, k: this.k, pw: this.canvas.width, ph: this.canvas.height,
      original: store.compare, noAnim: store.mode === 'photo', hideId: store.editingId || null, preview: true,
    });
    store.emit('drawn');
  }
  play() {
    if (store.playing || store.mode === 'photo') return;
    const d = store.duration();
    if (d <= 0) return;
    this.sync.ensureAudio();
    this.sync.playing = true;
    this.sync.wake(); // 재생 버튼 = 사용자 손길 → 이때 영상 요소를 깨운다
    if (store.t >= d - 1 / FPS) store.setTime(0, 'player');
    store.playing = true;
    this.restartClock();
    store.emit('play');
    const tick = () => {
      if (!store.playing) return;
      const t = this.t0 + (performance.now() - this.n0) / 1000;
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
}

export { findClip, mainSceneAt };
