// 자동 자막: 소리 준비(16kHz 모노) → 워커에서 Whisper 인식 → 텍스트 클립으로 깔기
// 글자는 텍스트 노드와 캔버스로만 그린다(innerHTML 안 씀). 소리는 기기 밖으로 나가지 않는다.
import { store } from './store.js';
import { h, toast, cleanText, safeLocal, fmtBytes, MAX_TEXT } from './util.js';
import { icon } from './icons.js';
import { media, loadAudioRanges, pickAudio } from './media.js';
import { TEXT_PRESETS, presetStyle } from './effects.js';
import { makeTextClip, avClips, clipEnd, canvasSize, shortScale, insertTrack, sortTrack, EPS } from './model.js';
import { textLayout } from './render.js';
import { CAPTION_CONFIG as C } from './caption.config.js';

const SR = 16000;
const isMob = () => document.body.classList.contains('m');
export const defaultModel = () => {
  const saved = safeLocal('nc_cap_model');
  if (saved && C.models[saved]) return saved;
  return isMob() ? 'fast' : 'accurate';
};

// ── 대상 고르기: 고른 영상·오디오(분할 화면 포함) 클립, 없으면 전체 타임라인 ──
export function captionTarget() {
  const p = store.video;
  const f = store.mode === 'video' ? store.selected() : null;
  if (f && ['video', 'audio', 'collage'].includes(f.clip.type)) {
    const clips = avClips({ clips: [f.clip] });
    return { kind: 'clip', name: f.clip.name || '고른 클립', clips, a: f.clip.start, b: clipEnd(f.clip), clipId: f.clip.id };
  }
  const clips = [];
  for (const tr of p.tracks) {
    if (tr.muted || tr.kind === 'text') continue;
    for (const c of avClips(tr)) {
      if (c.disabled || c.muted || (c.volume ?? 1) <= 0) continue;
      if (tr.hidden && c.type === 'video') continue;
      clips.push(c);
    }
  }
  const b = clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  return { kind: 'all', name: '전체 타임라인', clips, a: 0, b };
}

// ── 소리 준비: 클립의 자르기(in)·속도·위치를 반영해 타임라인 시간 그대로 16kHz 모노로 섞는다 ──
export async function prepareAudio(target) {
  const dur = Math.min(C.maxAudioSec, Math.max(0, target.b - target.a));
  if (dur < 0.3) return null;
  const len = Math.ceil(dur * SR);
  const ctx = new OfflineAudioContext(1, len, SR);
  let used = 0;
  // 대상 구간 [a, b]와 겹치는 부분만, 원본에서도 그 구간만 푼다(긴 영상 통째로 풀기 방지)
  const parts = [];
  for (const c of target.clips) {
    const m = media.get(c.mediaId);
    if (!m || !m.hasAudio) continue;
    const speed = c.speed || 1;
    const t0 = Math.max(c.start, target.a), t1 = Math.min(clipEnd(c), target.a + dur);
    if (t1 - t0 <= EPS) continue;
    const off = Math.max(0, (c.in || 0) + (t0 - c.start) * speed);
    parts.push({ c, speed, t0, t1, off });
  }
  const bufs = await loadAudioRanges(parts.map((q) => ({ id: q.c.mediaId, s: q.off, e: q.off + (q.t1 - q.t0) * q.speed })));
  for (const { c, speed, t0, t1, off: srcOff } of parts) {
    const pk = pickAudio(bufs.get(c.mediaId), srcOff);
    if (!pk) continue;
    const buf = pk.buf, off = pk.off;
    const srcLen = Math.min((t1 - t0) * speed, Math.max(0, buf.duration - off));
    if (srcLen <= 0) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = speed;
    const g = ctx.createGain();
    g.gain.value = Math.max(0.05, Math.min(2, c.volume ?? 1));
    src.connect(g); g.connect(ctx.destination);
    src.start(t0 - target.a, off, srcLen);
    used++;
  }
  if (!used) return null;
  const ab = await ctx.startRendering();
  return { audio: ab.getChannelData(0), offset: target.a, dur };
}

// ── 말소리 찾기: 30ms 조각의 세기(RMS)로 판단(기준은 소리 크기에 맞춰 움직인다) ──
const FR = Math.round(SR * 0.03);
function frameRms(audio) {
  const n = Math.floor(audio.length / FR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * FR, e = j + FR; j < e; j++) s += audio[j] * audio[j];
    out[i] = Math.sqrt(s / FR);
  }
  return out;
}
function voiceThreshold(rms) {
  if (!rms.length) return 1;
  const sorted = Float32Array.from(rms).sort();
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
  return Math.max(0.004, p95 * 0.12);
}
const voicedRatio = (rms, thr, s, e) => {
  const a = Math.max(0, Math.floor(s / 0.03)), b = Math.min(rms.length, Math.ceil(e / 0.03));
  if (b <= a) return 0;
  let v = 0;
  for (let i = a; i < b; i++) if (rms[i] > thr) v++;
  return v / (b - a);
};

// Whisper가 소리 없는 곳에서 자주 지어내는 말(소리가 약할 때만 버린다)
const HALLU = [/시청해\s*주셔서\s*감사/, /구독.*좋아요/, /^MBC\s*뉴스/, /자막\s*(제공|제작)/, /^(감사합니다|고맙습니다)[.!]?$/, /^\.+$/];
const ONLY_TAGS = /^[\s\[\(（【♪♬~*\-.,!?…·]*(음악|박수|웃음|music|applause|laughter)?[\s\]\)）】♪♬~*\-.,!?…·]*$/i;

function cleanSeg(t) {
  return cleanText(String(t || '').replace(/\s+/g, ' ').trim(), MAX_TEXT);
}

// ── 한 줄 나누기: 16자를 넘으면 문장부호·띄어쓰기·연결 어미 뒤에서 자른다 ──
const visLen = (s) => Array.from(s.replace(/\s/g, '')).length;
const SOFT_END = /(고|서|며|면|는데|지만|니까|아서|어서|해서|하고|그리고|그래서|다음|먼저|이제)$/;
export function splitLine(text, max = C.maxLineChars) {
  const s = text.trim();
  if (visLen(s) <= max) return s ? [s] : [];
  const spaces = [];
  for (let i = 1; i < s.length - 1; i++) if (s[i] === ' ') spaces.push(i);
  const total = visLen(s);
  let best = -1, bestScore = -Infinity;
  for (const i of spaces) {
    const left = s.slice(0, i), right = s.slice(i + 1);
    const ll = visLen(left), rl = visLen(right);
    if (ll < 2 || rl < 2) continue;
    let score = -Math.abs(ll - total / 2) * 1.0;          // 가운데에 가까울수록
    if (/[.,!?…~]$/.test(left)) score += 12;               // 문장부호 뒤
    else if (SOFT_END.test(left)) score += 5;              // 연결 어미 뒤
    if (ll > max) score -= (ll - max) * 0.5;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  if (best < 0) {
    // 띄어쓰기가 없으면 글자 수로 자른다
    const ch = Array.from(s), out = [];
    const n = Math.ceil(ch.length / max), per = Math.ceil(ch.length / n);
    for (let i = 0; i < ch.length; i += per) out.push(ch.slice(i, i + per).join(''));
    return out;
  }
  return [...splitLine(s.slice(0, best), max), ...splitLine(s.slice(best + 1), max)];
}

// 인식 결과 → 자막 목록 [{start, end, text}] (타임라인 시간)
export function buildCaptions(chunks, prep, p = store.video) {
  const { W, H } = canvasSize(p);
  const maxChars = W < H ? (C.maxLineCharsPortrait || 12) : C.maxLineChars;
  const rms = frameRms(prep.audio);
  const thr = voiceThreshold(rms);
  const segs = [];
  let prevEnd = 0;
  const sorted = [...chunks].sort((x, y) => (x.s ?? 0) - (y.s ?? 0));
  sorted.forEach((c, i) => {
    let s = Math.max(prevEnd, Math.max(0, c.s ?? 0));
    let e = c.e ?? (sorted[i + 1]?.s ?? prep.dur);
    e = Math.min(prep.dur, Math.max(e, s + 0.3));
    const text = cleanSeg(c.text);
    if (!text || ONLY_TAGS.test(text)) return;
    const vr = voicedRatio(rms, thr, s, e);
    if (vr < 0.05) return;                                   // 말소리 없음
    if (HALLU.some((r) => r.test(text)) && vr < 0.25) return; // 지어낸 말
    // 앞뒤 무음을 조금 깎아 자막이 말과 맞게
    const a = Math.max(0, Math.floor(s / 0.03)), b = Math.min(rms.length, Math.ceil(e / 0.03));
    let fa = a, fb = b;
    while (fa < b && rms[fa] <= thr) fa++;
    while (fb > fa && rms[fb - 1] <= thr) fb--;
    if (fb > fa) { s = Math.max(s, fa * 0.03 - 0.15); e = Math.min(e, fb * 0.03 + 0.25); }
    segs.push({ s, e, text });
    prevEnd = e;
  });
  const out = [];
  for (const g of segs) {
    const parts = splitLine(g.text, maxChars);
    const tot = parts.reduce((a, p) => a + Math.max(1, visLen(p)), 0);
    let t = g.s;
    parts.forEach((p, k) => {
      const d = k === parts.length - 1 ? g.e - t : (g.e - g.s) * Math.max(1, visLen(p)) / tot;
      out.push({ start: t, end: t + d, text: p });
      t += d;
    });
  }
  // 짧은 틈은 메워 깜빡이지 않게, 너무 짧은 자막은 늘린다
  for (let i = 0; i < out.length; i++) {
    const nx = out[i + 1];
    if (nx && nx.start - out[i].end < 0.35) out[i].end = nx.start;
    if (out[i].end - out[i].start < C.minClipSec) out[i].end = Math.min(nx ? nx.start : prep.dur, out[i].start + C.minClipSec);
  }
  return out
    .filter((x) => x.end - x.start > 0.05)
    .map((x) => ({ start: prep.offset + x.start, end: prep.offset + x.end, text: x.text }));
}

// ── 스타일: 자막 자리(아래쪽)에 두고, 가장 긴 줄도 화면 폭 안에 들어가게 크기를 맞춘다 ──
const isCap = (c) => c.type === 'text' && c.cap === 1;
export const captionClips = (p = store.video) => p.tracks.flatMap((t) => t.clips.filter(isCap));

function styleClip(c, presetId, p) {
  const { style } = presetStyle(presetId);
  const k = shortScale(p);
  Object.assign(c.text, style, { size: Math.round(style.size * k), strokeW: Math.round(style.strokeW * k), content: c.text.content });
  c.text.preset = presetId;
  c.tf.x = 0.5; c.tf.y = C.captionY; c.tf.scale = 1; c.tf.rot = 0;
}
function fitSizes(clips, p) {
  if (!clips.length) return;
  const { W } = canvasSize(p);
  let maxW = 0;
  for (const c of clips) { const L = textLayout(c); maxW = Math.max(maxW, L.w + L.pad * 2); }
  if (maxW <= W * 0.9) return;
  const f = (W * 0.9) / maxW;
  for (const c of clips) {
    c.text.size = Math.max(16, Math.floor(c.text.size * f));
    c.text.strokeW = Math.round(c.text.strokeW * f);
  }
}
export function applyCaptionStyle(presetId) {
  const p = store.video;
  const list = captionClips(p);
  if (!list.length) { toast('자동 자막이 아직 없어요'); return 0; }
  for (const c of list) styleClip(c, presetId, p);
  fitSizes(list, p);
  const name = TEXT_PRESETS.find((x) => x.id === presetId)?.name || presetId;
  store.commit(`자막 ${list.length}개에 '${name}' 스타일을 입혔어요`, { undoHint: true });
  return list.length;
}

// 자막 목록 → 자막 텍스트 클립들(스타일·크기 맞춤까지). 타임라인에는 아직 안 넣는다
export function makeCaptionClips(caps, presetId = 'sub', p = store.video) {
  const made = [];
  for (const x of caps) {
    const c = makeTextClip(presetId, x.start, p, x.text);
    c.dur = Math.max(0.1, x.end - x.start);
    c.cap = 1;
    styleClip(c, presetId, p);
    made.push(c);
  }
  fitSizes(made, p);
  return made;
}

// 자막 깔기: 실행취소 한 번으로 전부 지워지게 한 번에 commit 한다
export function insertCaptions(caps, target, presetId = 'sub') {
  const p = store.video;
  store.commit(); // 지금 상태를 실행취소 지점으로 남긴다
  const a = target.a, b = target.b;
  // 같은 구간의 예전 자동 자막은 새 것으로 바꾼다
  for (const tr of p.tracks) tr.clips = tr.clips.filter((c) => !(isCap(c) && c.start < b - EPS && clipEnd(c) > a + EPS));
  let tr = p.tracks.find((t) => t.kind === 'text' && !t.locked && !t.clips.some((c) => c.start < b - EPS && clipEnd(c) > a + EPS));
  if (!tr) tr = insertTrack(p, 'text');
  const made = makeCaptionClips(caps, presetId, p);
  tr.clips.push(...made);
  sortTrack(tr);
  store.select(null);
  store.commit(`자동 자막 ${made.length}개를 넣었어요`, { undoHint: true });
  return made;
}

// ── 워커 ──
let worker = null;
function getWorker() {
  if (!worker) worker = new Worker(new URL('./caption.worker.js', import.meta.url), { type: 'module' });
  return worker;
}
function killWorker() { if (worker) { try { worker.terminate(); } catch (e) { /* */ } worker = null; } }
export const releaseRecognizer = killWorker; // 인식기를 내려 메모리를 돌려준다

// 모델을 이미 받아 뒀는지(캐시) 확인
export async function isCached(modelKey, device = 'wasm') {
  try {
    if (typeof caches === 'undefined') return false;
    const m = C.models[modelKey];
    const cache = await caches.open('transformers-cache');
    const keys = (await cache.keys()).map((r) => r.url);
    const need = Object.entries(m[device]).map(([f, d]) => `${m.id}/resolve/${C.revision}/onnx/${f}${d === 'fp32' ? '' : d === 'q8' ? '_quantized' : '_' + d}.onnx`);
    return need.every((n) => keys.some((u) => u.endsWith(n)));
  } catch (e) { return false; }
}

// 시간 기록(오디오 1초당 걸린 시간) → 안내 문구에 쓴다
const speedKey = (k) => 'nc_cap_speed_' + k;
function estSec(modelKey, sec) {
  const r = parseFloat(safeLocal(speedKey(modelKey)) || '') || C.measured[modelKey];
  return r ? Math.max(1, Math.round(r * sec)) : null;
}

/**
 * 자막 만들기 한 번. onStage({stage:'prep'|'load'|'listen'|'done', frac, ...})
 * 반환: { ok, count, reason, ... }. cancel()로 멈춘다.
 */
// prep: 미리 만든 16kHz 소리({audio, offset, dur})를 주면 소리 준비를 건너뛴다(숏폼 만들기가 고른 구간만 풀어 준다)
// insert: false면 타임라인에 깔지 않고 자막 목록만 돌려준다. project: 자막 줄 길이를 정할 때 볼 프로젝트(기본 지금 영상)
export function runCaption({ model = defaultModel(), device = C.device || 'wasm', style = 'sub', onStage = () => {}, target = null, prep: given = null, insert = true, project = null } = {}) {
  let cancelled = false, rejectFn = null;
  const job = {
    cancel() { cancelled = true; killWorker(); rejectFn?.(Object.assign(new Error('취소'), { cancelled: true })); },
  };
  job.promise = (async () => {
    const tg = target || captionTarget();
    if (!given && !tg.clips.length) return { ok: false, reason: 'nosound' };
    onStage({ stage: 'prep', frac: 0 });
    const t0 = performance.now();
    const prep = given || await prepareAudio(tg);
    if (cancelled) throw Object.assign(new Error('취소'), { cancelled: true });
    if (!prep) return { ok: false, reason: 'nosound' };
    const rms = frameRms(prep.audio), thr = voiceThreshold(rms);
    if (voicedRatio(rms, thr, 0, prep.dur) < 0.01) return { ok: false, reason: 'nospeech' };
    const w = getWorker();
    const audio = prep.audio.slice(); // 워커로 넘길 복사본(원본 버퍼는 그대로)
    const res = await new Promise((resolve, reject) => {
      rejectFn = reject;
      w.onmessage = (ev) => {
        const d = ev.data || {};
        if (d.type === 'load') onStage({ stage: 'load', frac: d.frac, loaded: d.loaded, total: d.total });
        else if (d.type === 'loaded') onStage({ stage: 'loaded', bytes: d.bytes, device: d.device, ms: d.ms, hosts: d.hosts });
        else if (d.type === 'device') onStage({ stage: 'device', device: d.device });
        else if (d.type === 'fallback') onStage({ stage: 'fallback', from: d.from, msg: d.msg });
        else if (d.type === 'listen') onStage({ stage: 'listen', frac: d.frac });
        else if (d.type === 'done') resolve(d);
        else if (d.type === 'error') reject(Object.assign(new Error(d.msg), { oom: d.oom }));
      };
      w.onerror = (e) => { e.preventDefault?.(); killWorker(); reject(Object.assign(new Error(e.message || '인식기가 멈췄어요'), { oom: true, crashed: true })); };
      w.postMessage({ type: 'run', audio, model, device }, [audio.buffer]);
    });
    if (isMob()) killWorker(); // 폰은 끝나면 메모리를 바로 돌려준다
    const caps = buildCaptions(res.chunks, prep, project || store.video);
    const ms = performance.now() - t0;
    safeLocal(speedKey(model), String((res.ms / 1000 / prep.dur).toFixed(3)));
    if (!caps.length) return { ok: false, reason: 'nospeech', text: res.text, chunks: res.chunks, ms };
    if (!insert) return { ok: true, count: caps.length, text: res.text, chunks: res.chunks, captions: caps, ms, asrMs: res.ms, device: res.device, dur: prep.dur };
    const made = insertCaptions(caps, tg, style);
    onStage({ stage: 'done', count: made.length });
    return { ok: true, count: made.length, text: res.text, chunks: res.chunks, captions: caps, ms, asrMs: res.ms, device: res.device, dur: prep.dur };
  })();
  return job;
}

// ── 화면: 자동 자막 창(PC는 가운데 창, 폰은 아래에서 올라오는 시트) ──
let openDlg = null;
export function openCaptionDialog(opt = {}) {
  if (store.mode !== 'video') { toast('자동 자막은 영상 편집에서 쓸 수 있어요'); return; }
  if (openDlg) { openDlg.remove(); openDlg = null; }
  const tg = captionTarget();
  if (!tg.clips.length) { toast('소리가 있는 영상이나 오디오를 먼저 넣어 주세요'); return; }
  const mob = isMob();
  let model = opt.model || defaultModel(), style = 'sub', job = null, running = false;
  const secs = Math.max(0, tg.b - tg.a);

  const segBox = h('div', { class: 'seg cap-seg', role: 'radiogroup', 'aria-label': '인식 모델' });
  const cachedMark = {};
  const drawSeg = () => segBox.replaceChildren(...Object.entries(C.models).map(([k, m]) => {
    const est = estSec(k, secs);
    const sub = `약 ${m.sizeMB.wasm}MB${cachedMark[k] ? ' · 받아 둠' : ''}${est ? ` · 약 ${est}초` : ''}`;
    return h('button', {
      class: 'seg-btn cap-mbtn' + (model === k ? ' on' : ''), role: 'radio', 'aria-checked': model === k ? 'true' : 'false', dataset: { model: k, tip: `${m.name}: ${m.note}. 처음 한 번 모델 ${m.sizeMB.wasm}MB를 받고, 그 뒤로는 기기에 남은 것을 써요` },
      onclick: () => { if (running) return; model = k; safeLocal('nc_cap_model', k); drawSeg(); warn.classList.toggle('hidden', !(mob && model === 'accurate')); },
    }, h('b', null, m.name), h('small', null, sub));
  }));
  drawSeg();
  Promise.all(Object.keys(C.models).map(async (k) => { cachedMark[k] = await isCached(k); })).then(drawSeg);

  const styleBox = h('div', { class: 'chip-grid cap-styles' });
  const drawStyles = () => styleBox.replaceChildren(...TEXT_PRESETS.map((p) => h('button', {
    class: 'chip' + (style === p.id ? ' on' : ''), dataset: { tip: `새 자막을 '${p.name}' 스타일로 넣어요` },
    onclick: () => { style = p.id; drawStyles(); },
  }, p.name)));
  drawStyles();

  const warn = h('div', { class: 'warn-note' + (mob && model === 'accurate' ? '' : ' hidden') }, '폰에서 "정확하게"는 메모리를 많이 써요. 중간에 멈추면 "빠르게"로 해 주세요.');
  const bar = h('div', { class: 'pbar-fill' });
  const status = h('div', { class: 'ex-status', id: 'cap-status' }, '');
  const sub = h('div', { class: 'ex-eta muted', id: 'cap-sub' }, '');
  const prog = h('div', { class: 'ex-progress hidden', id: 'cap-progress' }, h('div', { class: 'pbar-track' }, bar), status, sub);
  const result = h('div', { class: 'cap-result hidden', id: 'cap-result' });
  const opts = h('div', { class: 'cap-opts' },
    h('div', { class: 'prow' }, h('label', { class: 'plabel' }, '대상'), h('span', { class: 'cap-target' }, `${tg.kind === 'clip' ? '고른 클립' : '전체 타임라인'} · ${secs.toFixed(1)}초`)),
    h('div', { class: 'lp-sub' }, '인식 방식'), segBox, warn,
    h('div', { class: 'lp-sub' }, '자막 스타일'), styleBox,
    h('p', { class: 'note' }, '소리는 이 기기 안에서만 들어요(밖으로 보내지 않아요). 모델은 처음 한 번만 받아요.'));
  const startBtn = h('button', { class: 'pbtn primary big', id: 'cap-start', dataset: { tip: '고른 방식으로 말소리를 듣고 자막을 깔아요' } }, icon('cc', 18), '자막 만들기');
  const closeBtn = h('button', { class: 'pbtn', id: 'cap-cancel', dataset: { tip: '창 닫기 (만드는 중에는 멈추기)' } }, '닫기');
  const close = () => {
    if (running) { job?.cancel(); return; }
    dlg.remove(); openDlg = null;
  };
  const dlg = h('div', { class: 'modal-back cap-back' },
    h('div', { class: 'modal cap-modal', role: 'dialog', 'aria-label': '자동 자막' },
      h('div', { class: 'modal-head' }, icon('cc', 20), h('b', null, '자동 자막'), h('button', { class: 'ibtn', onclick: close, 'aria-label': '닫기', dataset: { tip: '닫기' } }, icon('close'))),
      opts, prog, result,
      h('div', { class: 'modal-foot' }, closeBtn, startBtn)));
  closeBtn.addEventListener('click', close);

  const setBar = (f) => { bar.style.width = (Math.max(0, Math.min(1, f)) * 100).toFixed(1) + '%'; };
  const showResult = (kids) => { result.replaceChildren(...kids.filter(Boolean)); result.classList.remove('hidden'); };
  const reset = () => {
    running = false;
    prog.classList.add('hidden'); opts.classList.remove('hidden'); startBtn.classList.remove('hidden');
    closeBtn.textContent = '닫기';
  };
  const start = async () => {
    if (running) return;
    running = true;
    opts.classList.add('hidden'); startBtn.classList.add('hidden'); result.classList.add('hidden');
    prog.classList.remove('hidden'); closeBtn.textContent = '취소'; closeBtn.dataset.tip = '자막 만들기를 멈춰요';
    setBar(0); status.textContent = '소리 준비 중…'; sub.textContent = '';
    const name = C.models[model].name;
    let device = 'wasm';
    job = runCaption({
      model, style, device: opt.device || C.device || 'wasm', target: tg,
      onStage: (s) => {
        if (s.stage === 'device') device = s.device;
        if (s.stage === 'load') {
          setBar(s.frac);
          status.textContent = `모델 받는 중 ${Math.round(s.frac * 100)}%`;
          sub.textContent = s.total ? `${fmtBytes(s.loaded)} / ${fmtBytes(s.total)} · ${name}` : name;
        } else if (s.stage === 'loaded') {
          setBar(0); status.textContent = '듣는 중 0%'; sub.textContent = `${name} · ${device === 'webgpu' ? 'WebGPU' : 'WASM'}`;
        } else if (s.stage === 'fallback') {
          sub.textContent = 'WebGPU가 안 돼서 WASM으로 다시 해요';
        } else if (s.stage === 'listen') {
          setBar(s.frac); status.textContent = `듣는 중 ${Math.round(s.frac * 100)}%`;
        }
      },
    });
    try {
      const r = await job.promise;
      reset();
      if (!r.ok) {
        const msg = r.reason === 'nosound' ? '소리가 있는 영상·오디오가 없어요' : '말소리를 못 찾았어요';
        showResult([h('div', { class: 'warn-note', id: 'cap-nospeech' }, msg)]);
        toast(msg);
        return;
      }
      setBar(1);
      showResult([
        h('div', { class: 'cap-done', id: 'cap-done' }, icon('check', 18), h('b', null, `완료: 자막 ${r.count}개`)),
        h('div', { class: 'ex-info' }, `${name} · ${r.device === 'webgpu' ? 'WebGPU' : 'WASM'} · ${(r.ms / 1000).toFixed(1)}초 걸림`),
        h('p', { class: 'note' }, '글을 고치려면 자막을 두 번 누르세요. 마음에 안 들면 되돌리기 한 번으로 전부 지워져요.'),
      ]);
      opts.classList.add('hidden'); startBtn.classList.add('hidden');
      closeBtn.textContent = '닫기'; closeBtn.dataset.tip = '창 닫기';
    } catch (e) {
      reset();
      if (e.cancelled) { toast('자막 만들기를 멈췄어요'); return; }
      console.warn('[자동 자막]', e);
      killWorker();
      if (e.oom) {
        const kids = [h('div', { class: 'warn-note', id: 'cap-oom' }, model === 'accurate'
          ? '메모리가 모자라 멈췄어요. "빠르게"로 바꿔 다시 해 볼까요?'
          : '메모리가 모자라 멈췄어요. 영상을 짧게 나누거나 다른 앱을 닫고 다시 해 주세요.')];
        if (model === 'accurate') kids.push(h('button', { class: 'pbtn primary', id: 'cap-to-fast', onclick: () => { model = 'fast'; safeLocal('nc_cap_model', 'fast'); drawSeg(); warn.classList.add('hidden'); result.classList.add('hidden'); start(); } }, '"빠르게"로 다시 하기'));
        showResult(kids);
      } else {
        const net = /fetch|network|Failed to fetch|load/i.test(e.message || '');
        showResult([h('div', { class: 'warn-note', id: 'cap-err' }, net ? '모델을 받지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요.' : '자막을 만들지 못했어요: ' + String(e.message || e).slice(0, 120))]);
      }
    }
  };
  startBtn.addEventListener('click', start);
  document.body.append(dlg);
  openDlg = dlg;
  if (opt.autoStart) start();
  return { start, el: dlg };
}

export function hasCaptions() { return captionClips().length > 0; }
