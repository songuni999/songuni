// 미디어 가져오기·검증·썸네일·파형
import { db } from './db.js';
import { uid, cleanText, fmtBytes, toast } from './util.js';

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
async function openMediaEl(blob, kind) {
  const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
  el.muted = true; el.defaultMuted = true; el.playsInline = true;
  el.setAttribute('muted', ''); el.setAttribute('playsinline', ''); el.setAttribute('webkit-playsinline', '');
  el.preload = 'metadata';
  hiddenHolder().append(el);
  const url = URL.createObjectURL(blob);
  const w = waitAny(el, ['loadedmetadata'], lowMem() ? 20000 : 15000);
  el.src = url;
  try { el.load(); } catch (e) { /* */ }
  let r = el.readyState >= 1 ? 'loadedmetadata' : await w;
  if (r === 'timeout') { // 깨워 보고 한 번 더 기다린다
    const w2 = waitAny(el, ['loadedmetadata'], 10000);
    await kick(el);
    r = el.readyState >= 1 ? 'loadedmetadata' : await w2;
  }
  return { el, url, r };
}
function closeMediaEl(o) {
  if (!o) return;
  try { o.el.pause(); o.el.removeAttribute('src'); o.el.load(); } catch (e) { /* */ }
  try { o.el.remove(); } catch (e) { /* */ }
  try { URL.revokeObjectURL(o.url); } catch (e) { /* */ }
}

// 못 여는 영상 → 이유를 알려 주는 한국어 안내
function cantOpen(probe, why) {
  const codecs = probe?.codecs || [];
  let msg;
  if (codecs.some((c) => HEVC.includes(c))) msg = '이 영상 형식(HEVC)을 이 브라우저가 못 열어요. 아이폰 설정 > 카메라 > 포맷 > 높은 호환성으로 찍거나 사파리에서 열어 보세요.';
  else if (codecs.some((c) => PRORES.includes(c))) msg = '이 영상 형식(ProRes)은 이 브라우저가 못 열어요. 아이폰 설정 > 카메라 > 포맷에서 ProRes를 끄고 찍은 영상을 넣어 주세요.';
  else if (why === 'timeout') msg = '영상을 여는 데 너무 오래 걸려요. 길거나 큰 영상이면 잘라서 넣거나, 사파리에서 열어 보세요.';
  else msg = '이 영상을 이 브라우저가 못 열어요. 사파리나 크롬에서 열어 보세요.';
  if (IS_KAKAO) msg += ' 카톡 안에서 열었다면 오른쪽 아래 ⋯ > 다른 브라우저로 열기를 눌러 보세요.';
  const e = new Error(msg);
  e.friendly = true;
  return e;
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
  let probe = null;
  if (iso) { try { probe = await probeIso(file); } catch (e) { probe = null; } }
  if (kind === 'video' && probe && !probe.video && probe.audio) kind = rec.kind = 'audio'; // 그림 없는 mov/mp4

  prog({ stage: 'open' });
  // 1차: 받은 그대로. 2차(mov·mp4만): 'video/mp4'로 꼬리표를 바꿔 다시(브라우저가 quicktime 꼬리표를 싫어할 때)
  const tries = [file];
  if (kind === 'video' && iso && file.type !== 'video/mp4') tries.push(file.slice(0, file.size, 'video/mp4'));
  let o = null, why = 'error';
  for (const b of tries) {
    o = await openMediaEl(b, kind);
    if (o.r === 'loadedmetadata') { rec.useBlob = b; break; }
    why = o.r; closeMediaEl(o); o = null;
  }
  if (!o) {
    if (kind === 'audio') throw new Error('이 소리 파일을 이 브라우저가 못 열어요');
    throw cantOpen(probe, why);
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
        if (probe?.video) throw cantOpen(probe, 'error'); // 그림 트랙은 있는데 못 푼다(HEVC 미지원 등)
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
  // 소리(파형). 큰 파일을 통째로 읽으면 폰 탭이 죽는다 → 건너뛰고 소리는 그대로 낸다(파형만 없음)
  const decodeMax = lowMem() ? 100 * MB : 400 * MB;
  let decoded = false;
  if (file.size < decodeMax) {
    prog({ stage: 'sound' });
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
    else if (probe) rec.hasAudio = probe.audio;
    else rec.hasAudio = file.size >= decodeMax; // 너무 커서 못 읽은 영상은 소리가 있다고 본다
    rec.peaks = null;
  }
  if (kind === 'audio' && !rec.duration) throw new Error('길이를 알 수 없는 오디오');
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
  await db.del('media', id);
}

export async function getAudioBuffer(id) {
  if (audioBuffers.has(id)) return audioBuffers.get(id);
  const m = media.get(id);
  if (!m || !m.blob) return null;
  const p = decodeAudio(m.blob).catch(() => null);
  audioBuffers.set(id, p);
  return p;
}

export function thumbAt(m, srcT) {
  if (!m) return null;
  if (m.kind === 'image') return m.bitmap || m.thumbImgs?.[0] || null;
  const arr = m.thumbImgs || [];
  if (!arr.length) return null;
  const i = Math.max(0, Math.min(arr.length - 1, Math.floor(srcT / (m.duration || 1) * arr.length)));
  return arr[i];
}
