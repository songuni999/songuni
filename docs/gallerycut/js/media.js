// 미디어 가져오기·검증·썸네일·파형
import { db } from './db.js';
import { uid, cleanText, fmtBytes, toast } from './util.js';
import { makeFeedCore } from './feedcore.js';

export const media = new Map(); // id → 기록(+실행 중 url/bitmap/thumbImgs)
const audioBuffers = new Map();

const MB = 1024 * 1024;
export const LIMITS = { image: 50 * MB, video: 2048 * MB, audio: 200 * MB };
const EXT = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image',
  mp4: 'video', webm: 'video', mov: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio',
};
export const ACCEPT = '.jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mov,.mp3,.wav,.m4a,.aac,.ogg,image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/ogg';
export const ACCEPT_IMAGE = '.jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif';

// 폰(특히 아이폰)은 탭 메모리가 작다 → 큰 작업 기준을 낮춘다
const UA = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
export const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_KAKAO = /KAKAOTALK/i.test(UA);
const lowMem = () => IS_IOS || /Android|Mobile/i.test(UA);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Mediabunny(WebCodecs): <video> 없이 파일 상자를 직접 읽고 그림·소리를 푼다 ──
// 카톡 같은 iOS 앱 속 브라우저(WKWebView)는 사용자 손길 없이 만든 <video>를 아예 안 열 때가 있어서,
// 가져오기·멈춘 화면·내보내기는 이 길을 먼저 쓴다.
let mbP = null;
export function loadMB() {
  mbP ||= import('../vendor/mediabunny.min.mjs').catch((e) => { mbP = null; throw e; });
  return mbP;
}
const HAS_VD = () => typeof VideoDecoder !== 'undefined';
const HAS_AD = () => typeof AudioDecoder !== 'undefined';
const shortErr = (e) => String((e && (e.message || e.name)) || e || '').replace(/\s+/g, ' ').slice(0, 70);
async function mbInput(blob) {
  const mb = await loadMB();
  return { mb, input: new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS }) };
}
function fitSize(w, h, max) {
  if (!w || !h) return null;
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(2, Math.round(w * s)), h: Math.max(2, Math.round(h * s)) };
}
// 시간 제한 있는 기다림: 시간이 지나면 fallback 값을 돌려준다
const within = (p, ms, fallback) => Promise.race([p, sleep(ms).then(() => fallback)]);

// ── 진단: 다음에 또 못 열면 원인을 바로 알 수 있게 오류 안내 밑에 한 줄로 붙인다 ──
export function browserTag() {
  let b;
  if (IS_KAKAO) b = '카톡';
  else if (/NAVER\(inapp|NAVER/.test(UA)) b = '네이버앱';
  else if (/Instagram/.test(UA)) b = '인스타';
  else if (/FBAN|FBAV/.test(UA)) b = '페북';
  else if (/Whale/.test(UA)) b = '웨일';
  else if (/CriOS/.test(UA)) b = '크롬(iOS)';
  else if (/EdgiOS|Edg\//.test(UA)) b = '엣지';
  else if (/FxiOS|Firefox\//.test(UA)) b = '파이어폭스';
  else if (/SamsungBrowser/.test(UA)) b = '삼성';
  else if (IS_IOS && /Version\/[\d.]+.*Safari/.test(UA)) b = '사파리';
  else if (IS_IOS) b = 'iOS 앱 속 브라우저';
  else if (/Chrome\//.test(UA)) b = '크롬';
  else if (/Safari\//.test(UA)) b = '사파리';
  else b = '기타';
  const v = UA.match(/OS (\d+)[_.](\d+)/);
  return IS_IOS && v ? `${b} iOS${v[1]}.${v[2]}` : b;
}
function newDiag(file) {
  return { br: browserTag(), vd: HAS_VD(), ad: HAS_AD(), mb: '', el: '', codec: '', size: file.size || 0, type: file.type || '' };
}
export function diagText(d) {
  if (!d) return '';
  return [d.br, `VideoDecoder ${d.vd ? '있음' : '없음'}`, `AudioDecoder ${d.ad ? '있음' : '없음'}`,
    d.codec ? `코덱 ${d.codec}` : '코덱 ?', `mb ${d.mb || '안 씀'}`, d.el ? `영상태그 ${d.el}` : '',
    fmtBytes(d.size), d.type || '형식표시 없음'].filter(Boolean).join(' · ');
}
const elState = (el) => `ns${el.networkState} rs${el.readyState} err${el.error ? el.error.code : '-'}`;

// ── 손길로 풀어 둔 영상·소리 요소 모음 ──
// WKWebView는 요소마다 사용자 손길(터치·클릭) 안에서 load()/play()를 한 번 불러야 열어 준다.
// 화면을 누를 때마다 빈 요소 몇 개를 풀어 두었다가 가져오기·미리보기에 돌려 쓴다.
const elPool = { video: [], audio: [] };
function freshEl(kind) {
  const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
  el.muted = true; el.defaultMuted = true; el.playsInline = true;
  el.setAttribute('muted', ''); el.setAttribute('playsinline', ''); el.setAttribute('webkit-playsinline', '');
  return el;
}
export function takeEl(kind) {
  const k = kind === 'audio' ? 'audio' : 'video';
  const el = elPool[k].pop() || freshEl(k);
  el.muted = true;
  return el;
}
export function giveEl(el) {
  if (!el) return;
  try { el.pause(); el.removeAttribute('src'); el.load(); } catch (e) { /* */ }
  try { el.remove(); } catch (e) { /* */ }
  if (!el.__unlocked || el.__ac) return; // 손길로 풀린 것만 다시 쓴다(소리 장치에 묶인 것은 제외)
  const k = el.tagName === 'AUDIO' ? 'audio' : 'video';
  if (elPool[k].length < 3) elPool[k].push(el);
}
const gestureHooks = new Set();
export function onUserGesture(fn) { gestureHooks.add(fn); }
function primeOnGesture() {
  for (const k of ['video', 'audio']) {
    while (elPool[k].length < (k === 'video' ? 2 : 1)) elPool[k].push(freshEl(k));
    for (const el of elPool[k]) {
      if (el.__unlocked) continue;
      try { el.load(); el.__unlocked = true; } catch (e) { /* */ }
    }
  }
  for (const fn of gestureHooks) { try { fn(); } catch (e) { /* */ } }
}
if (typeof document !== 'undefined') {
  for (const ev of ['touchend', 'pointerup', 'click', 'keydown']) document.addEventListener(ev, primeOnGesture, { capture: true, passive: true });
}

// ── mp4/mov(ISO 상자) 읽기: 상자 머리(8~16바이트)만 골라 읽어 메모리를 거의 안 쓴다 ──
const ISO_TOP = new Set(['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'pnot', 'uuid', 'meta', 'junk', 'pdin', 'moof', 'mfra', 'styp', 'sidx', 'prfl']);
const str4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const u32 = (b, o) => (b[o] * 0x1000000) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const isFourCC = (t) => /^[\x20-\x7e]{4}$/.test(t);
async function readBytes(file, a, n) { return new Uint8Array(await file.slice(a, Math.min(file.size, a + n)).arrayBuffer()); }

// 맨 위 상자 목록. stopAt 상자를 만나면 거기서 멈춘다
async function isoTopBoxes(file, max = 16, stopAt = null) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= file.size && out.length < max) {
    const b = await readBytes(file, pos, 16);
    if (b.length < 8) break;
    let size = u32(b, 0), hdr = 8;
    const type = str4(b, 4);
    if (!isFourCC(type)) break;
    if (size === 1) { if (b.length < 16) break; size = u32(b, 8) * 0x100000000 + u32(b, 12); hdr = 16; }
    else if (size === 0) size = file.size - pos;
    if (size < hdr) break;
    out.push({ type, pos, size, hdr });
    if (stopAt && type === stopAt) break;
    pos += size;
  }
  return out;
}

// 아이폰 MOV는 ftyp 'qt  ' → wide → mdat → moov(맨 끝) 순서. 앞쪽 상자 몇 개 안에 ftyp/moov/mdat가 있어야 통과
async function isoLooksOk(file) {
  const boxes = await isoTopBoxes(file, 8);
  if (!boxes.length || !ISO_TOP.has(boxes[0].type)) return false;
  return boxes.some((x) => x.type === 'ftyp' || x.type === 'moov' || x.type === 'mdat');
}

// moov 안에서 트랙 종류(vide/soun)와 코덱(avc1/hvc1…)을 알아낸다. 실패하면 null
async function probeIso(file) {
  const boxes = await isoTopBoxes(file, 4000, 'moov');
  const moov = boxes.find((x) => x.type === 'moov');
  if (!moov || moov.size > 48 * MB) return null;
  const m = await readBytes(file, moov.pos, moov.size);
  const r = { video: false, audio: false, codecs: [] };
  for (let i = 4; i + 20 <= m.length; i++) {
    const c = m[i];
    if (c === 0x68 && str4(m, i) === 'hdlr') { // 'h'
      const ht = str4(m, i + 12);
      if (ht === 'vide') r.video = true; else if (ht === 'soun') r.audio = true;
    } else if (c === 0x73 && str4(m, i) === 'stsd') { // 's'
      const f = str4(m, i + 16);
      if (isFourCC(f) && !r.codecs.includes(f)) r.codecs.push(f);
    }
  }
  return r;
}
const HEVC = ['hvc1', 'hev1', 'dvh1', 'dvhe'];
const PRORES = ['apch', 'apcn', 'apcs', 'apco', 'ap4h', 'ap4x', 'aprn', 'aprh'];

// 파일 앞 바이트(매직 넘버)로 실제 내용 확인
async function sniffOk(file, ext) {
  const b = await readBytes(file, 0, 16);
  if (b.length < 4) return false;
  const s = (o, n) => String.fromCharCode(...b.slice(o, o + n));
  switch (ext) {
    case 'jpg': case 'jpeg': return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'png': return b[0] === 0x89 && s(1, 3) === 'PNG';
    case 'gif': return s(0, 4) === 'GIF8';
    case 'webp': return s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP';
    case 'mp4': case 'mov': case 'm4a': return isoLooksOk(file);
    case 'webm': return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case 'mp3': return s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case 'wav': return s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE';
    case 'aac': return (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) || s(0, 4) === 'ADIF' || s(0, 3) === 'ID3';
    case 'ogg': return s(0, 4) === 'OggS';
    default: return false;
  }
}

// 확장자가 없거나 낯선 이름(폰 갤러리에서 가끔 생김)일 때 내용으로 형식을 알아낸다
async function sniffExt(file) {
  for (const ext of ['jpg', 'png', 'gif', 'webp', 'webm', 'mp4', 'wav', 'ogg']) {
    try { if (await sniffOk(file, ext)) return ext; } catch (e) { /* 다음 후보 */ }
  }
  return '';
}

export async function validateFile(file) {
  const name = file.name || '';
  const dot = name.lastIndexOf('.');
  let ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (ext === 'qt') ext = 'mov';
  if (ext === 'heic' || ext === 'heif') return { ok: false, reason: 'HEIC 사진은 아직 못 열어요. 아이폰 설정 > 카메라 > 포맷 > 높은 호환성으로 찍은 사진(jpg)을 넣어 주세요' };
  if (!EXT[ext] && file.size > 0) ext = await sniffExt(file); // 내용 검사로만 정한다
  const kind = EXT[ext];
  if (!kind) return { ok: false, reason: `지원하지 않는 형식이에요 (${(dot > 0 ? name.slice(dot + 1) : '') || '확장자 없음'})` };
  if (file.size <= 0) return { ok: false, reason: '빈 파일이에요' };
  if (file.size > LIMITS[kind]) return { ok: false, reason: `파일이 너무 커요 (${fmtBytes(file.size)}, 최대 ${fmtBytes(LIMITS[kind])})` };
  let ok = false;
  try { ok = await sniffOk(file, ext); } catch (e) { ok = false; }
  if (!ok) return { ok: false, reason: '파일 내용이 확장자와 달라요' };
  return { ok: true, kind, ext };
}

function waitEvent(el, ev, ms = 15000) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + ev)); }, ms);
    const ok = () => { cleanup(); res(); };
    const bad = () => { cleanup(); rej(new Error('media error')); };
    function cleanup() { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); }
    el.addEventListener(ev, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}
export async function seekEl(el, t) {
  if (Math.abs(el.currentTime - t) < 0.001 && el.readyState >= 2) return;
  const p = waitEvent(el, 'seeked', 8000);
  el.currentTime = t;
  try { await p; } catch (e) { /* 넘어간다 */ }
}

async function canvasToBlob(c, type = 'image/jpeg', q = 0.75) {
  return new Promise((res) => c.toBlob((b) => res(b), type, q));
}

let decodeCtx = null;
async function decodeAudio(blob) {
  const buf = await blob.arrayBuffer();
  decodeCtx ||= new OfflineAudioContext(2, 48000, 48000);
  return await decodeCtx.decodeAudioData(buf);
}
const PEAK_RATE = 50;
function computePeaks(ab) {
  const n = Math.max(1, Math.ceil(ab.duration * PEAK_RATE));
  const out = new Float32Array(n);
  const chs = [];
  for (let c = 0; c < ab.numberOfChannels; c++) chs.push(ab.getChannelData(c));
  const per = ab.length / n;
  for (let i = 0; i < n; i++) {
    let mx = 0;
    const a = Math.floor(i * per), b = Math.min(ab.length, Math.floor((i + 1) * per));
    const step = Math.max(1, Math.floor((b - a) / 200));
    for (const d of chs) for (let j = a; j < b; j += step) { const v = Math.abs(d[j]); if (v > mx) mx = v; }
    out[i] = mx;
  }
  return out;
}

// 녹화한 webm은 길이가 Infinity로 나올 때가 있다 → 맨 끝으로 한 번 이동해 실제 길이를 알아낸다
async function settleDuration(el, known) {
  if (isFinite(el.duration) && el.duration > 0) return el.duration;
  try {
    const p = new Promise((res) => {
      const done = () => { if (isFinite(el.duration)) { el.removeEventListener('durationchange', done); el.removeEventListener('timeupdate', done); res(); } };
      el.addEventListener('durationchange', done); el.addEventListener('timeupdate', done);
      setTimeout(res, 6000);
    });
    el.currentTime = 1e101;
    await p;
    el.currentTime = 0;
    await new Promise((r) => setTimeout(r, 50));
  } catch (e) { /* */ }
  if (isFinite(el.duration) && el.duration > 0) return el.duration;
  return known || 0;
}

// 이벤트 하나라도 오면 그 이름을, 시간이 지나면 'timeout'을 돌려준다(절대 throw 안 함)
function waitAny(el, evs, ms) {
  return new Promise((res) => {
    const fns = [];
    const done = (v) => { clearTimeout(t); for (const [e, f] of fns) el.removeEventListener(e, f); res(v); };
    const t = setTimeout(() => done('timeout'), ms);
    for (const e of [...evs, 'error']) { const f = () => done(e); fns.push([e, f]); el.addEventListener(e, f); }
  });
}
// 아이폰 사파리는 재생 전에는 그림을 안 풀 때가 있다 → 소리 끈 채 잠깐 재생했다 멈춰 깨운다
async function kick(el) {
  try {
    const p = el.play();
    if (p && p.then) await Promise.race([p.catch(() => {}), sleep(1500)]);
  } catch (e) { /* 재생 막혀도 넘어간다 */ }
  try { el.pause(); } catch (e) { /* */ }
}
function isBlank(x, w, h) {
  try {
    const d = x.getImageData(0, 0, w, h).data;
    for (let i = 0; i < d.length; i += 4 * 7) if (d[i] > 8 || d[i + 1] > 8 || d[i + 2] > 8) return false;
    return true;
  } catch (e) { return false; }
}
async function seekQuick(el, t, ms) {
  if (Math.abs(el.currentTime - t) < 0.001 && el.readyState >= 2) return true;
  const p = waitAny(el, ['seeked'], ms);
  try { el.currentTime = t; } catch (e) { return false; }
  return (await p) === 'seeked';
}

// 숨은 자리(화면 밖 2px). 아이폰은 문서에 붙은 영상이라야 그림을 잘 푼다
let hideBox = null;
function hiddenHolder() {
  if (!hideBox || !hideBox.isConnected) {
    hideBox = document.createElement('div');
    hideBox.setAttribute('aria-hidden', 'true');
    hideBox.style.cssText = 'position:fixed;left:-20px;top:-20px;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none;z-index:-1';
    document.body.append(hideBox);
  }
  return hideBox;
}

// 영상·소리 요소를 열어 길이(메타데이터)를 받는다. 실패하면 r에 'error'|'timeout'
async function openMediaEl(blob, kind, quick = false) {
  const el = takeEl(kind);
  el.preload = 'metadata';
  hiddenHolder().append(el);
  const url = URL.createObjectURL(blob);
  const w = waitAny(el, ['loadedmetadata'], quick ? 8000 : lowMem() ? 20000 : 15000);
  el.src = url;
  try { el.load(); } catch (e) { /* */ }
  let r = el.readyState >= 1 ? 'loadedmetadata' : await w;
  if (r === 'timeout') { // 깨워 보고 한 번 더 기다린다
    const w2 = waitAny(el, ['loadedmetadata'], quick ? 5000 : 10000);
    await kick(el);
    r = el.readyState >= 1 ? 'loadedmetadata' : await w2;
  }
  return { el, url, r };
}
function closeMediaEl(o) {
  if (!o) return;
  giveEl(o.el);
  try { URL.revokeObjectURL(o.url); } catch (e) { /* */ }
}

// 못 여는 영상 → 이유를 알려 주는 한국어 안내(+진단 한 줄)
function cantOpen(probe, why, diag) {
  const codecs = probe?.codecs || [];
  let msg;
  if (codecs.some((c) => HEVC.includes(c))) msg = '이 영상 형식(HEVC)을 이 브라우저가 못 열어요. 아이폰 설정 > 카메라 > 포맷 > 높은 호환성으로 찍거나 사파리에서 열어 보세요.';
  else if (codecs.some((c) => PRORES.includes(c))) msg = '이 영상 형식(ProRes)은 이 브라우저가 못 열어요. 아이폰 설정 > 카메라 > 포맷에서 ProRes를 끄고 찍은 영상을 넣어 주세요.';
  else if (why === 'timeout') msg = '영상을 여는 데 너무 오래 걸려요. 길거나 큰 영상이면 잘라서 넣거나, 사파리에서 열어 보세요.';
  else msg = '이 영상을 이 브라우저가 못 열어요. 사파리나 크롬에서 열어 보세요.';
  if (IS_KAKAO) msg += ' 카톡 안에서 열었다면 오른쪽 아래 ⋯ > 다른 브라우저로 열기를 눌러 보세요.';
  const e = new Error(msg);
  e.friendly = true;
  e.why = why;
  if (diag) e.diag = diagText(diag);
  return e;
}
function withDiag(e, diag) {
  if (e && typeof e === 'object' && !e.diag && diag) e.diag = diagText(diag);
  return e;
}

// 파일 상자 정보(길이·크기·회전·소리 트랙)를 Mediabunny로 읽는다. 실패하면 null(+diag.mb에 이유)
async function mbMeta(file, kind, diag) {
  let input = null;
  try {
    const r = await mbInput(file);
    input = r.input;
    const vt = kind === 'video' ? await input.getPrimaryVideoTrack() : null;
    const at = await input.getPrimaryAudioTrack();
    if (!vt && !at) throw new Error('트랙 없음');
    const meta = { input, vt, at, duration: await input.computeDuration(), width: 0, height: 0, rotation: 0, vDec: false, aDec: false };
    if (vt) {
      meta.codec = await vt.getCodec();
      meta.width = await vt.getDisplayWidth();
      meta.height = await vt.getDisplayHeight();
      meta.rotation = await vt.getRotation();
      meta.vDec = HAS_VD() && await vt.canDecode();
    }
    if (at) meta.aDec = await at.canDecode(); // PCM은 AudioDecoder 없이도 된다
    diag.mb = `ok ${meta.codec || (at ? 'audio' : '')} ${meta.width}x${meta.height} r${meta.rotation} ${meta.duration.toFixed(1)}s v${meta.vDec ? 'O' : 'X'} a${at ? (meta.aDec ? 'O' : 'X') : '-'}`;
    if (!diag.codec && meta.codec) diag.codec = meta.codec;
    return meta;
  } catch (e) {
    diag.mb = '오류 ' + shortErr(e);
    try { input?.dispose(); } catch (er) { /* */ }
    return null;
  }
}

// 파일 상자 읽기가 어떤 이유로 멈춰 버려도 가져오기가 영영 안 끝나는 일은 없게 시간 제한을 둔다
async function mbMetaT(file, kind, diag) {
  let late = false;
  const p = mbMeta(file, kind, diag).then((m) => { if (late && m) { try { m.input.dispose(); } catch (e) { /* */ } } return m; });
  const r = await within(p, lowMem() ? 25000 : 20000, 'timeout');
  if (r === 'timeout') { late = true; diag.mb = '시간초과'; return null; }
  return r;
}

// 썸네일: VideoDecoder로 띄엄띄엄 푼다. 실패하거나 오래 걸리면 있는 만큼만(없어도 가져오기는 성공)
async function mbThumbs(meta, rec, prog, diag) {
  try {
    const mb = await loadMB();
    const low = lowMem();
    const n = Math.max(1, Math.min(low ? 12 : 40, Math.ceil(rec.duration / 1)));
    const th = 72, tw = Math.max(1, Math.round(th * rec.width / rec.height));
    const sink = new mb.CanvasSink(meta.vt, { width: tw, height: th, fit: 'fill', poolSize: 1 });
    const c = document.createElement('canvas'); c.width = tw; c.height = th;
    const x = c.getContext('2d');
    const ts = [];
    for (let i = 0; i < n; i++) ts.push(Math.max(0, Math.min(rec.duration - 0.05, (i + 0.5) * rec.duration / n)));
    const iter = sink.canvasesAtTimestamps(ts);
    const deadline = performance.now() + (low ? 20000 : 40000);
    let i = 0;
    try {
      while (i < n && performance.now() < deadline) {
        const r = await within(iter.next().catch((e) => { diag.mb += ' 썸네일오류 ' + shortErr(e); return null; }), 8000, null);
        if (!r || r.done) break;
        i++;
        if (!r.value) continue;
        x.drawImage(r.value.canvas, 0, 0, tw, th);
        const b = await canvasToBlob(c);
        if (b) rec.thumbs.push(b);
        prog({ stage: 'thumbs', i, n });
      }
    } finally { iter.return?.().catch?.(() => {}); }
  } catch (e) { diag.mb += ' 썸네일오류 ' + shortErr(e); console.warn('썸네일 건너뜀', e); }
}

// 소리 파형: 조각씩 풀어 봉우리만 모은다(파일을 통째로 메모리에 안 올린다)
async function mbPeaks(at, dur) {
  const mb = await loadMB();
  const sink = new mb.AudioBufferSink(at);
  const n = Math.max(1, Math.ceil(dur * PEAK_RATE));
  const out = new Float32Array(n);
  let any = false;
  for await (const { buffer, timestamp } of sink.buffers()) {
    const sr = buffer.sampleRate, len = buffer.length;
    const step = Math.max(1, Math.floor(sr / PEAK_RATE / 200));
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const d = buffer.getChannelData(ch);
      for (let j = 0; j < len; j += step) {
        const k = Math.floor((timestamp + j / sr) * PEAK_RATE);
        if (k < 0 || k >= n) continue;
        const v = Math.abs(d[j]);
        if (v > out[k]) out[k] = v;
      }
    }
    any = true;
  }
  return any ? out : null;
}

// 재생용 Blob: mov 꼬리표(video/quicktime)를 못 트는 브라우저면 'video/mp4'로 바꿔 단다(내용은 그대로, 복사 없음)
function playableBlob(file, iso) {
  if (!iso || !file.type || file.type === 'video/mp4' || !/^video\//.test(file.type)) return file;
  try { if (document.createElement('video').canPlayType(file.type)) return file; } catch (e) { /* */ }
  return file.slice(0, file.size, 'video/mp4');
}

// 영상 요소로 열어 길이·크기·썸네일을 얻는다(예전 방식). 실패하면 throw(e.why = 'timeout'|'error')
async function analyzeEl(file, rec, known, probe, prog, diag, iso, quick) {
  let kind = rec.kind;
  // 1차: 받은 그대로. 2차(mov·mp4만): 'video/mp4'로 꼬리표를 바꿔 다시(브라우저가 quicktime 꼬리표를 싫어할 때)
  const tries = [file];
  if (kind === 'video' && iso && file.type !== 'video/mp4' && !quick) tries.push(file.slice(0, file.size, 'video/mp4'));
  let o = null, why = 'error';
  for (const b of tries) {
    o = await openMediaEl(b, kind, quick);
    if (o.r === 'loadedmetadata') { rec.useBlob = b; break; }
    why = o.r;
    diag.el = `${elState(o.el)} ${why === 'timeout' ? '시간초과' : '오류'}`;
    closeMediaEl(o); o = null;
  }
  if (!o) {
    if (kind === 'audio') { const e = new Error('이 소리 파일을 이 브라우저가 못 열어요'); e.why = why; throw withDiag(e, diag); }
    throw cantOpen(probe, why, diag);
  }
  const el = o.el;
  try {
    rec.duration = await settleDuration(el, known);
    if (kind === 'video') {
      if (!el.videoWidth) { // 아이폰은 첫 그림을 풀어야 크기가 나올 때가 있다
        const w = waitAny(el, ['resize', 'loadeddata'], 5000);
        await kick(el);
        if (!el.videoWidth) await w;
      }
      rec.width = el.videoWidth; rec.height = el.videoHeight;
      if (!rec.width) {
        diag.el = `${elState(el)} 크기0`;
        if (probe?.video) throw cantOpen(probe, 'error', diag); // 그림 트랙은 있는데 못 푼다(HEVC 미지원 등)
        rec.kind = kind = 'audio';
      }
    }
    if (kind === 'video') {
      // 썸네일: 실패하거나 오래 걸리면 있는 만큼만(없어도 가져오기는 성공)
      try {
        if (el.readyState < 2) {
          const w = waitAny(el, ['loadeddata', 'canplay'], 4000);
          try { el.preload = 'auto'; } catch (e) { /* */ }
          if ((await w) === 'timeout' && el.readyState < 2) { const w2 = waitAny(el, ['loadeddata', 'canplay'], 4000); await kick(el); await w2; }
        }
        const low = lowMem();
        const n = Math.max(1, Math.min(low ? 12 : 40, Math.ceil(rec.duration / 1)));
        const th = 72, tw = Math.max(1, Math.round(th * rec.width / rec.height));
        const c = document.createElement('canvas'); c.width = tw; c.height = th;
        const x = c.getContext('2d');
        const deadline = performance.now() + (low ? 15000 : 40000);
        let fails = 0;
        for (let i = 0; i < n; i++) {
          if (performance.now() > deadline) break;
          const t = Math.max(0, Math.min(rec.duration - 0.05, (i + 0.5) * rec.duration / n));
          if (!(await seekQuick(el, t, 4000))) { if (++fails >= 2) break; continue; }
          fails = 0;
          x.drawImage(el, 0, 0, tw, th);
          // 첫 장은 디코더가 덜 깨서 까맣게 나올 때가 있다(사파리 계열) → 잠깐 기다려 다시 그린다
          for (let k = 0; i === 0 && k < 3 && isBlank(x, tw, th); k++) {
            await sleep(200);
            await seekQuick(el, Math.min(rec.duration - 0.05, t + 0.04 * (k + 1)), 3000); // 한 번 더 옮겨야 그림이 풀리기도 한다
            x.drawImage(el, 0, 0, tw, th);
          }
          const b = await canvasToBlob(c);
          if (b) rec.thumbs.push(b);
          prog({ stage: 'thumbs', i: i + 1, n });
        }
      } catch (e) { console.warn('썸네일 건너뜀', e); }
    }
  } finally {
    closeMediaEl(o);
  }
}

async function analyze(file, kind, known = 0, opt = {}) {
  const prog = opt.onProgress || (() => {});
  const rec = { kind, duration: 0, width: 0, height: 0, hasAudio: false, thumbs: [], peaks: null, peakRate: PEAK_RATE };
  if (kind === 'image') {
    const bmp = await createImageBitmap(file);
    rec.width = bmp.width; rec.height = bmp.height; rec.duration = 3;
    const th = 160, tw = Math.max(1, Math.round(th * bmp.width / bmp.height));
    const c = document.createElement('canvas'); c.width = Math.min(tw, 400); c.height = th;
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    rec.thumbs = [await canvasToBlob(c)];
    bmp.close?.();
    return rec;
  }
  const ext = opt.ext || '';
  const iso = ['mp4', 'mov', 'm4a'].includes(ext) || /mp4|quicktime|m4a/.test(file.type || '');
  const diag = newDiag(file);
  let probe = null;
  if (iso) { try { probe = await probeIso(file); } catch (e) { probe = null; } }
  if (probe?.codecs?.length) diag.codec = probe.codecs.join('/');
  if (kind === 'video' && probe && !probe.video && probe.audio) kind = rec.kind = 'audio'; // 그림 없는 mov/mp4

  prog({ stage: 'open' });
  // 녹화한 webm(길이 정보 없음)은 예전처럼 영상 요소 먼저, 나머지는 Mediabunny 먼저
  const mbFirst = ext !== 'webm' && !/webm/.test(file.type || '');
  let meta = mbFirst ? await mbMetaT(file, kind, diag) : null;
  // 파일 상자만으로 끝낼 수 있나: 길이를 알고, 그림은 VideoDecoder로 풀 수 있거나 소리뿐인 파일
  const metaEnough = (mt) => mt && mt.duration > 0 && (mt.vt ? mt.vDec && mt.width > 0 : !!mt.at);
  const fromMeta = async (mt, thumbs) => {
    if (!mt.vt) kind = rec.kind = 'audio';
    rec.duration = mt.duration;
    if (mt.vt) {
      rec.width = mt.width; rec.height = mt.height;
      rec.useBlob = playableBlob(file, iso);
      if (thumbs) await mbThumbs(mt, rec, prog, diag);
    }
  };
  try {
    if (metaEnough(meta)) {
      await fromMeta(meta, true);
      rec.via = 'mb';
    } else {
      try {
        await analyzeEl(file, rec, known, probe, prog, diag, iso, !!(meta && meta.duration > 0));
        kind = rec.kind;
        rec.via = 'el';
      } catch (e) {
        if (!meta && !mbFirst) meta = await mbMetaT(file, kind, diag); // webm: 영상 요소가 못 열면 Mediabunny로
        if (metaEnough(meta)) { await fromMeta(meta, true); rec.via = 'mb'; }
        // 영상 요소가 끝내 안 열렸지만(손길 없이는 막는 앱 속 브라우저 등) 파일 상자에서 길이·크기는 읽었다
        // → 썸네일 없이 가져온다. 화면을 누르면 미리보기 요소를 깨운다
        else if (meta && meta.duration > 0 && e.why === 'timeout' && (meta.width > 0 || !meta.vt)) { await fromMeta(meta, false); rec.via = 'meta'; }
        else throw withDiag(e, diag);
      }
    }
    // 소리(파형)
    prog({ stage: 'sound' });
    let decoded = false;
    if (meta && !meta.at) { rec.hasAudio = false; rec.peaks = null; decoded = true; } // 소리 트랙 없음 → 파일을 읽을 필요 없다
    if (!decoded && meta?.at && meta.aDec) {
      try {
        const pk = await within(mbPeaks(meta.at, rec.duration || meta.duration).catch((e) => { diag.mb += ' 소리오류 ' + shortErr(e); return null; }), 90000, null);
        if (pk) { rec.hasAudio = true; rec.peaks = pk; decoded = true; }
      } catch (e) { diag.mb += ' 소리오류 ' + shortErr(e); }
    }
    // 예전 방식: 통째로 풀기. 큰 파일은 폰 탭이 죽는다 → 건너뛰고 소리는 그대로 낸다(파형만 없음)
    const decodeMax = lowMem() ? 100 * MB : 400 * MB;
    let tried = false;
    if (!decoded && file.size < decodeMax) {
      tried = true;
      try {
        const ab = await decodeAudio(file);
        rec.hasAudio = ab.length > 0;
        rec.peaks = computePeaks(ab);
        if (!rec.duration) rec.duration = ab.duration;
        decoded = true;
      } catch (e) { rec.hasAudio = false; }
    }
    if (!decoded) {
      if (kind === 'audio') rec.hasAudio = true;
      else if (meta) rec.hasAudio = !!meta.at;
      else if (probe) rec.hasAudio = probe.audio;
      else rec.hasAudio = !tried; // 너무 커서 못 읽은 영상은 소리가 있다고 본다
      rec.peaks = null;
    }
  } finally {
    try { meta?.input.dispose(); } catch (e) { /* */ }
  }
  if (kind === 'audio' && !rec.duration) throw withDiag(new Error('길이를 알 수 없는 오디오'), diag);
  rec.diag = diagText(diag);
  return rec;
}

async function hydrate(rec) {
  rec.url = URL.createObjectURL(rec.blob);
  if (rec.kind === 'image') {
    try { rec.bitmap = await createImageBitmap(rec.blob); } catch (e) { rec.bitmap = null; }
  }
  rec.thumbImgs = [];
  for (const b of rec.thumbs || []) {
    try { rec.thumbImgs.push(await createImageBitmap(b)); } catch (e) { /* */ }
  }
  rec.thumbUrl = rec.thumbs && rec.thumbs[0] ? URL.createObjectURL(rec.thumbs[0]) : '';
  media.set(rec.id, rec);
  return rec;
}

// 파일 하나 가져오기 → 기록 반환(실패 시 throw)
export async function importFile(file, opt = {}) {
  let kind = opt.kind, ext = opt.ext || '';
  const prog = opt.onProgress || (() => {});
  if (!opt.trusted) {
    prog({ stage: 'check' });
    const v = await validateFile(file);
    if (!v.ok) throw new Error(v.reason);
    kind = v.kind; ext = v.ext;
  }
  const { useBlob, ...info } = await analyze(file, kind, opt.duration || 0, { ext, onProgress: prog });
  const blob = useBlob || file; // 꼬리표를 바꿔야 열렸으면 그 Blob으로 재생한다
  const rec = {
    id: uid('m'), // 내부 이름은 새 ID
    name: cleanText(opt.name || file.name || '파일', 80),
    mime: blob.type || file.type || '',
    size: file.size,
    created: Date.now(),
    ...info,
    blob,
  };
  const { url, bitmap, thumbImgs, thumbUrl, ...plain } = rec;
  prog({ stage: 'save' });
  // 저장이 실패하거나(사파리 Blob 저장 오류·용량) 너무 오래 걸려도 이번 편집은 계속한다
  let saved = false;
  try { saved = await Promise.race([db.put('media', plain), sleep(30000).then(() => false)]); } catch (e) { saved = false; }
  if (!saved) {
    console.warn('미디어 저장 실패(용량?)');
    if (!saveWarned) { saveWarned = true; toast('이 기기에 저장은 못 했어요. 지금 편집은 되지만 새로고침하면 이 파일은 다시 넣어야 해요', { type: 'err', ms: 7000 }); }
  }
  return hydrate(rec);
}
let saveWarned = false;

export async function loadAllMedia() {
  const list = await db.all('media');
  list.sort((a, b) => (a.created || 0) - (b.created || 0));
  for (const rec of list) {
    try { await hydrate(rec); } catch (e) { console.warn('미디어 복원 실패', e); }
  }
}

export async function removeMedia(id) {
  const m = media.get(id);
  if (!m) return;
  try { URL.revokeObjectURL(m.url); if (m.thumbUrl) URL.revokeObjectURL(m.thumbUrl); } catch (e) { /* */ }
  media.delete(id);
  audioBuffers.delete(id);
  for (let i = winCache.length - 1; i >= 0; i--) if (winCache[i].id === id) winCache.splice(i, 1);
  await db.del('media', id);
}

// 소리 전체(내보내기·자막용). AudioDecoder가 있으면 조각씩 풀어 붙인다(파일을 통째로 안 읽음), 없으면 예전 방식
async function mbAudioBuffer(blob) {
  if (!HAS_AD() || typeof AudioBuffer === 'undefined') return null; // 사파리 26 전에는 AudioDecoder가 없다
  let input = null;
  try {
    const r = await mbInput(blob);
    input = r.input;
    const at = await input.getPrimaryAudioTrack();
    if (!at || !(await at.canDecode())) return null;
    const sr = await at.getSampleRate();
    const ch = Math.max(1, Math.min(2, await at.getNumberOfChannels()));
    const dur = await at.computeDuration();
    const len = Math.max(1, Math.ceil(dur * sr));
    if (!(sr > 0) || len > sr * 60 * 60 * 3) return null;
    const out = new AudioBuffer({ length: len, numberOfChannels: ch, sampleRate: sr });
    const sink = new r.mb.AudioBufferSink(at);
    for await (const { buffer, timestamp } of sink.buffers()) {
      if (buffer.sampleRate !== sr) return null; // 풀린 소리 빠르기가 다르면(드묾) 예전 방식으로
      let o = Math.round(timestamp * sr);
      for (let c = 0; c < ch; c++) {
        let s = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
        let oo = o;
        if (oo < 0) { s = s.subarray(-oo); oo = 0; }
        if (oo >= len || !s.length) continue;
        if (oo + s.length > len) s = s.subarray(0, len - oo);
        out.copyToChannel(s, c, oo);
      }
    }
    return out;
  } catch (e) {
    console.warn('소리 풀기(Mediabunny) 실패 → 예전 방식', e);
    return null;
  } finally {
    try { input?.dispose(); } catch (e) { /* */ }
  }
}

// 폰에서 파일을 통째로 메모리에 읽어 풀면(decodeAudioData) 탭이 죽는 크기. 가져오기 파형과 같은 기준
const FULL_PHONE_MAX = 100 * MB;
const isPhone = () => lowMem() || (typeof document !== 'undefined' && !!document.body && document.body.classList.contains('m'));
const fullDecodeRisky = (m) => isPhone() && (m.blob?.size || m.size || 0) > FULL_PHONE_MAX;

export async function getAudioBuffer(id) {
  if (audioBuffers.has(id)) return audioBuffers.get(id);
  const m = media.get(id);
  if (!m || !m.blob) return null;
  const p = mbAudioBuffer(m.blob).then((b) => {
    if (b) return b;
    if (fullDecodeRisky(m)) { console.warn('폰에서 큰 파일의 소리를 통째로 풀면 탭이 죽어서 건너뜀', m.name); return null; }
    return decodeAudio(m.blob);
  }).catch(() => null);
  audioBuffers.set(id, p);
  return p;
}

// ── 쓰는 구간만 풀기(내보내기·자막·미리듣기 예비 소리) ──
// 20분 영상에서 30초만 쓰면 20분 치 소리(스테레오 약 460MB)를 다 풀지 않고, 쓰는 구간 앞뒤로 조금씩만 푼다.
// 짧은 파일·대부분을 쓰는 경우·AudioDecoder가 없을 때는 예전처럼 통째로(getAudioBuffer).
const PART_PAD = 0.5; // 구간 앞뒤 여유(초): 디코더가 처음 몇 ms 흔들리는 것·속도 보간이 쓰는 곳 밖에서 끝나게
const PART_GAP = 1.0; // 이보다 가까운 구간은 하나로 합친다(같은 소리를 두 번 풀지 않게)
const PART_MIN_DUR = 30; // 이보다 짧은 파일은 그냥 통째로(작아서 이득이 없다)
const PART_MAX_USE = 0.8; // 파일의 80% 넘게 쓰면 통째로

export function mergeRanges(list, dur, pad = PART_PAD, gap = PART_GAP) {
  const r = [];
  for (const x of list) {
    const s = Math.max(0, x.s - pad), e = Math.min(dur, x.e + pad);
    if (e > s) r.push({ s, e });
  }
  r.sort((a, b) => a.s - b.s);
  const out = [];
  for (const x of r) {
    const last = out[out.length - 1];
    if (last && x.s <= last.e + gap) last.e = Math.max(last.e, x.e);
    else out.push({ s: x.s, e: x.e });
  }
  return out;
}

// 합친 구간마다 AudioBuffer 하나. 샘플 자리는 통째로 풀 때(mbAudioBuffer)와 똑같이 맞춘다
async function mbAudioParts(blob, ranges) {
  if (!HAS_AD() || typeof AudioBuffer === 'undefined') return null;
  let input = null;
  try {
    const r = await mbInput(blob);
    input = r.input;
    const at = await input.getPrimaryAudioTrack();
    if (!at || !(await at.canDecode())) return null;
    const sr = await at.getSampleRate();
    const ch = Math.max(1, Math.min(2, await at.getNumberOfChannels()));
    const dur = await at.computeDuration();
    if (!(sr > 0) || !(dur > 0)) return null;
    const total = Math.max(1, Math.ceil(dur * sr));
    const sink = new r.mb.AudioBufferSink(at);
    const parts = [];
    for (const g of mergeRanges(ranges, dur)) {
      const s0 = Math.max(0, Math.floor(g.s * sr)), e0 = Math.min(total, Math.ceil(g.e * sr));
      if (e0 <= s0) continue;
      const len = e0 - s0;
      const out = new AudioBuffer({ length: len, numberOfChannels: ch, sampleRate: sr });
      for await (const { buffer, timestamp } of sink.buffers(s0 / sr, e0 / sr)) {
        if (buffer.sampleRate !== sr) return null; // 풀린 소리 빠르기가 다르면(드묾) 통째로 방식으로
        const o = Math.round(timestamp * sr) - s0;
        for (let c = 0; c < ch; c++) {
          let s = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
          let oo = o;
          if (oo < 0) { s = s.subarray(-oo); oo = 0; }
          if (oo >= len || !s.length) continue;
          if (oo + s.length > len) s = s.subarray(0, len - oo);
          out.copyToChannel(s, c, oo);
        }
      }
      parts.push({ t0: s0 / sr, buf: out });
    }
    return parts;
  } catch (e) {
    console.warn('구간 소리 풀기 실패 → 통째로', e);
    return null;
  } finally {
    try { input?.dispose(); } catch (e) { /* */ }
  }
}

// reqs: [{ id, s, e }] 원본 시각(초) 구간. 돌려주는 값: Map id → { full: AudioBuffer } | { parts: [{t0, buf}] } | { skip: true } | null
// 돌려받은 조각은 캐시하지 않는다(다 쓰면 버려진다). 이미 통째로 풀어 둔 소리가 있으면 그것을 쓴다.
export async function loadAudioRanges(reqs) {
  const by = new Map();
  for (const q of reqs) {
    if (!(q.e > q.s)) continue;
    if (!by.has(q.id)) by.set(q.id, []);
    by.get(q.id).push(q);
  }
  const out = new Map();
  for (const [id, list] of by) {
    const m = media.get(id);
    if (!m || !m.blob) { out.set(id, null); continue; }
    if (audioBuffers.has(id)) {
      const b = await audioBuffers.get(id);
      if (b) { out.set(id, { full: b }); continue; }
    }
    const dur = m.duration || 0;
    if (HAS_AD() && dur >= PART_MIN_DUR) {
      const used = mergeRanges(list, dur).reduce((a, g) => a + g.e - g.s, 0);
      if (used < dur * PART_MAX_USE) {
        const parts = await mbAudioParts(m.blob, list);
        if (parts) { out.set(id, parts.length ? { parts } : null); continue; } // 빈 목록 = 쓰는 구간이 소리 끝 뒤(풀 것 없음)
      }
    }
    const b = await getAudioBuffer(id);
    out.set(id, b ? { full: b } : (fullDecodeRisky(m) ? { skip: true } : null));
  }
  return out;
}

// 원본 시각 off부터 쓰는 소리: { buf, off(그 buf 안 위치) }. 없으면 null
export function pickAudio(a, off) {
  if (!a) return null;
  if (a.full) return { buf: a.full, off };
  for (const p of a.parts || []) {
    if (off >= p.t0 - 1e-6 && off < p.t0 + p.buf.duration) return { buf: p.buf, off: Math.max(0, off - p.t0) };
  }
  return null;
}

// 미리듣기 예비 소리(영상 요소가 안 열릴 때): 지금 위치부터 [s, e]만 풀고 최근 것 몇 개를 기억한다.
// 같은 구간을 풀고 있는 중이면 그 결과를 같이 기다린다(다음 조각 미리 풀기와 겹쳐도 두 번 안 푼다)
const winCache = []; // { id, t0, buf, full }
const winPending = []; // { id, s, e, p }
const WIN_MIN = 20; // 이만큼(초)만 앞으로 들어 있으면 이미 풀어 둔 조각을 쓴다
function winCovers(w, s, e, md) {
  if (w.full) return true;
  const t1 = w.t0 + w.buf.duration;
  return w.t0 <= s + 1e-6 && s < t1 && (t1 >= Math.min(e, s + WIN_MIN) - 0.01 || t1 >= md - 0.3);
}
const fromWin = (w, s) => ({ buf: w.buf, off: s - w.t0, end: w.full ? Infinity : w.t0 + w.buf.duration });
export async function audioWindow(id, s, e) {
  const m = media.get(id);
  if (!m) return null;
  const md = m.duration || Infinity;
  for (const w of winCache) if (w.id === id && winCovers(w, s, e, md)) return fromWin(w, s);
  let pend = winPending.find((q) => q.id === id && q.s <= s + 1e-6 && q.e >= Math.min(e, s + WIN_MIN) - 0.01);
  if (!pend) {
    pend = { id, s, e, p: null };
    pend.p = (async () => {
      const a = (await loadAudioRanges([{ id, s, e }])).get(id);
      const pk = pickAudio(a, s);
      if (!pk) return null;
      const w = { id, t0: a.full ? 0 : s - pk.off, buf: pk.buf, full: !!a.full };
      if (!w.full) { winCache.push(w); while (winCache.length > 3) winCache.shift(); }
      return w;
    })().catch(() => null).finally(() => { const i = winPending.indexOf(pend); if (i >= 0) winPending.splice(i, 1); });
    winPending.push(pend);
  }
  const w = await pend.p;
  if (!w || !(w.full || (w.t0 <= s + 1e-6 && s < w.t0 + w.buf.duration))) return null;
  return fromWin(w, s);
}

export function thumbAt(m, srcT) {
  if (!m) return null;
  if (m.kind === 'image') return m.bitmap || m.thumbImgs?.[0] || null;
  const arr = m.thumbImgs || [];
  if (!arr.length) return null;
  const i = Math.max(0, Math.min(arr.length - 1, Math.floor(srcT / (m.duration || 1) * arr.length)));
  return arr[i];
}

// ── 영상 요소가 안 열릴 때 쓰는 그림 공급자(클립 하나에 하나) ──
// 워커(feed.worker.js)가 재생 위치보다 0.5~1초 앞서 미리보기 크기로 풀어 둔 그림을 줄 세워 두고,
// get(t)는 그 줄에서 t에 맞는 그림을 바로 꺼낸다(기다리지 않는다). 늦은 그림은 건너뛰고 시계는 안 멈춘다.
// 워커를 못 쓰면 화면 스레드에서 같은 일꾼(feedcore.js)을 돌린다.
export const canFeed = () => HAS_VD();
const feedLog = (...a) => { try { console.info('[그림공급]', ...a); } catch (e) { /* */ } };
export class FrameFeed {
  // size: 'preview'(폰은 짧은 변 540 이하, 미리보기 칸 크기) | 'export'(예전처럼 긴 변 960/1280)
  constructor(m, onReady, { size = 'preview', box = null } = {}) {
    this.m = m; this.onReady = onReady;
    this.q = []; this.shown = null;
    this.gen = 0; this.seekT = -1; this.seekAt = 0; this.posT = -1; this.posAt = 0;
    this.ended = false; this.dead = false; this.ready = false;
    this.used = performance.now(); this.playing = false;
    this.st = { mode: '', recv: 0, dropped: 0, decoded: 0, skipped: 0, restarts: 0 };
    const low = lowMem();
    let sz;
    if (size === 'export') sz = fitSize(m.width, m.height, low ? 960 : 1280);
    else {
      const w = m.width || 1080, h = m.height || 1920;
      const short = low ? 540 : 720;
      let k = Math.min(1, short / Math.max(1, Math.min(w, h)));
      if (box && box.w > 0 && box.h > 0) k = Math.min(k, Math.max(box.w, box.h, 360) / Math.max(w, h));
      sz = { w: Math.max(2, Math.round(w * k / 2) * 2), h: Math.max(2, Math.round(h * k / 2) * 2) };
    }
    this.cfg = {
      type: 'open', blob: m.blob, w: sz ? sz.w : (m.width || 640), h: sz ? sz.h : (m.height || 360),
      fpsCap: low ? 30 : 60,
      testDelay: (typeof window !== 'undefined' && window.__feedTestDelay) || 0,
      drawCost: (typeof window !== 'undefined' && window.__feedTestDelay) ? 150000 : 0,
    };
    this.ahead = low ? 0.6 : 1.0;
    this.start();
  }
  start() {
    let w = null;
    const canWorker = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && !(typeof window !== 'undefined' && window.__feedNoWorker);
    if (canWorker) {
      try { w = new Worker(new URL('./feed.worker.js', import.meta.url), { type: 'module' }); } catch (e) { w = null; }
    }
    if (w) {
      this.st.mode = 'worker'; this.worker = w;
      w.onmessage = (e) => this.onMsg(e.data);
      w.onerror = (e) => { try { e.preventDefault(); } catch (er) { /* */ } feedLog('워커 실패 → 화면 스레드로', e && e.message); this.inline(); };
      this.send = (msg) => { try { w.postMessage(msg); } catch (e) { this.inline(); } };
      // 워커가 조용히 안 뜨는 경우(일부 앱 속 브라우저): 4초 안에 준비 신호가 없으면 화면 스레드로
      this.readyTimer = setTimeout(() => { if (!this.ready && !this.dead) { feedLog('워커 응답 없음 → 화면 스레드로'); this.inline(); } }, 4000);
    } else this.inline(true);
    this.send(this.cfg);
  }
  inline(first = false) {
    if (this.dead || this.st.mode === 'main') return;
    if (this.worker) { try { this.worker.terminate(); } catch (e) { /* */ } this.worker = null; }
    clearTimeout(this.readyTimer);
    this.st.mode = 'main';
    const core = makeFeedCore((m) => this.onMsg(m), loadMB);
    this.send = (msg) => core(msg);
    // 시험용 느린 폰 흉내: 화면 스레드에서는 시험 장치가 VideoDecoder에 직접 걸어 두므로 여기서 또 늦추지 않는다
    this.cfg = { ...this.cfg, testDelay: 0 };
    if (first) return;
    {
      this.gen++; this.flush();
      this.send(this.cfg);
      if (this.seekT >= 0) this.seek(this.seekT);
    }
  }
  onMsg(d) {
    if (!d || this.dead) { if (d && d.bmp && d.bmp.close) d.bmp.close(); return; }
    if (d.type === 'frame') {
      if (d.gen !== this.gen) { if (d.bmp && d.bmp.close) d.bmp.close(); return; }
      this.st.recv++;
      if (d.st) Object.assign(this.st, { decoded: d.st.decoded, skipped: d.st.skipped, restarts: d.st.restarts });
      this.q.push({ ts: d.ts, dur: d.dur, bmp: d.bmp, w: d.w, h: d.h });
      if (!this.playing || !this.shown) { try { this.onReady?.(); } catch (e) { /* */ } }
    } else if (d.type === 'ready') {
      this.ready = true; clearTimeout(this.readyTimer);
    } else if (d.type === 'end') {
      if (d.gen === this.gen) this.ended = true;
    } else if (d.type === 'error') {
      if (this.st.mode === 'worker') { feedLog('워커에서 실패 → 화면 스레드로', d.phase, d.msg); this.inline(); return; }
      console.warn('그림 풀기 실패(멈춘 화면은 썸네일로)', d.msg);
      this.dead = true;
    }
  }
  free(x) { if (x && x.bmp && x.bmp.close && x !== this.shown) { try { x.bmp.close(); } catch (e) { /* */ } } }
  flush() { for (const x of this.q) this.free(x); this.q = []; }
  seek(t) {
    this.gen++; this.seekT = t; this.seekAt = performance.now(); this.ended = false;
    this.flush();
    this.posT = t; this.posAt = this.seekAt;
    this.send({ type: 'seek', gen: this.gen, t, ahead: this.playing ? this.ahead : 0.12 });
  }
  // t: 원하는 원본 시각, playing: 재생 중이면 앞서 풀고 늦은 그림은 버린다
  get(t, playing = false) {
    const now = performance.now();
    this.used = now; this.playing = playing;
    if (this.dead) return this.out();
    t = Math.max(0, t);
    const q = this.q;
    // 지나간 그림 버리기: t 이하인 것 중 마지막 하나만 남긴다
    while (q.length >= 2 && q[1].ts <= t + 1e-4) { const x = q.shift(); if (playing && x !== this.shown) this.st.dropped++; this.free(x); }
    const head = q[0];
    const pending = this.seekT >= 0 && now - this.seekAt < 1500 && Math.abs(this.seekT - t) < (playing ? 1.0 : 0.04);
    let need = false;
    if (!head) need = !pending && !(this.ended && this.seekT >= 0 && t >= this.seekT - 1e-3);
    else if (head.ts > t + (playing ? 0.25 : 0.05)) need = !pending; // 줄보다 뒤로 갔다
    else if (t - (head.ts + (head.dur || 0)) > (playing ? 1.2 : 2.0) && !this.ended) need = !pending; // 너무 앞서 갔다
    // 재생 중 뒤처져서 다시 잡을 때는 조금 더 앞에서 시작한다(푸는 동안 시계가 앞서 가므로)
    if (need) this.seek(playing ? t + (head ? 0.4 : 0.05) : t);
    else if (Math.abs(t - this.posT) > 0.02 || now - this.posAt > 100) {
      this.posT = t; this.posAt = now;
      this.send({ type: 'pos', t, ahead: playing ? this.ahead : 0.12 });
    }
    const f = q[0] && q[0].ts <= t + (playing ? 0.05 : 0.02) ? q[0] : null;
    if (f && f !== this.shown) {
      const old = this.shown; this.shown = f;
      if (old && !q.includes(old)) this.free(old);
    }
    return this.out();
  }
  out() { const s = this.shown; return s ? { img: s.bmp, w: s.w, h: s.h, ts: s.ts, feed: true } : null; }
  close() {
    this.dead = true;
    clearTimeout(this.readyTimer);
    try { this.send?.({ type: 'close' }); } catch (e) { /* */ }
    const w = this.worker; this.worker = null;
    if (w) setTimeout(() => { try { w.terminate(); } catch (e) { /* */ } }, 50);
    const s = this.shown; this.shown = null;
    for (const x of this.q) this.free(x);
    this.q = [];
    if (s && s.bmp && s.bmp.close) { try { s.bmp.close(); } catch (e) { /* */ } }
  }
}
