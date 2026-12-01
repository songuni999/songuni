// 자동 자막 인식기(Web Worker). 화면이 멈추지 않게 여기서 Whisper를 돌린다.
// 받는 것: 16kHz 모노 Float32 소리. 보내는 것: 진행률과 [시작, 끝, 글자] 구간들.
// 소리는 이 워커 밖(기기 밖)으로 나가지 않는다. 밖으로 나가는 요청은 모델 파일 받기뿐이다.
import { CAPTION_CONFIG as C } from './caption.config.js';

const rel = (p) => new URL(p, import.meta.url).href;
let T = null;          // transformers 모듈
let pipe = null, pipeKey = '';

async function lib() {
  if (T) return T;
  T = await import(rel(C.libPath));
  const env = T.env;
  env.allowRemoteModels = !!C.remoteModels;
  env.remoteHost = C.remoteHost;
  env.remotePathTemplate = C.remotePathTemplate;
  env.allowLocalModels = !!C.localModels;
  env.localModelPath = rel(C.localModelPath);
  env.useBrowserCache = !!C.useBrowserCache && typeof caches !== 'undefined';
  // ONNX 런타임 wasm도 앱 안의 파일을 쓴다(CDN에서 받지 않음)
  env.backends.onnx.wasm.wasmPaths = rel(C.wasmPath);
  env.backends.onnx.wasm.proxy = false;
  return T;
}

async function gpuInfo() {
  try {
    if (!self.navigator?.gpu) return null;
    const ad = await navigator.gpu.requestAdapter();
    if (!ad) return null;
    return { f16: ad.features.has('shader-f16') };
  } catch (e) { return null; }
}

const OOM_RE = /out of memory|memory access out of bounds|allocation failed|Array buffer allocation|could not allocate|failed to allocate|bad_alloc|Maximum memory|WebAssembly\.Memory|Aborted\(/i;
function errInfo(e) {
  const msg = String(e?.message || e || '알 수 없는 오류');
  return { msg, oom: OOM_RE.test(msg) };
}

// 모델 받기(진행률 보고). 파일별 받은 양을 모아 전체 %를 낸다
async function load(modelKey, device) {
  const m = C.models[modelKey];
  if (!m) throw new Error('모르는 모델: ' + modelKey);
  const key = modelKey + '|' + device;
  if (pipe && pipeKey === key) return pipe;
  if (pipe) { try { await pipe.dispose(); } catch (e) { /* */ } pipe = null; }
  const { pipeline } = await lib();
  let dtype = { ...m[device] };
  if (device === 'webgpu') {
    const g = await gpuInfo();
    if (!g) throw new Error('WebGPU 없음');
    if (dtype.encoder_model === 'fp16' && !g.f16) dtype.encoder_model = 'fp32';
  }
  const files = new Map();
  const expect = ((m.sizeMB && m.sizeMB[device]) || 0) * 1024 * 1024 * 0.98;
  let lastSent = 0;
  const progress_callback = (p) => {
    if (!p || !p.file) return;
    if (p.status === 'initiate') files.set(p.file, files.get(p.file) || { loaded: 0, total: 0 });
    if (p.status === 'progress') files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    if (p.status === 'done') { const f = files.get(p.file); if (f) f.loaded = f.total = Math.max(f.total, f.loaded); }
    const now = Date.now();
    if (now - lastSent < 150 && p.status === 'progress') return;
    lastSent = now;
    let a = 0, b = 0;
    for (const f of files.values()) { a += f.loaded; b += f.total; }
    // 큰 모델 파일은 크기가 늦게 알려지므로, 미리 아는 크기를 바닥값으로 쓴다(100%로 먼저 튀지 않게)
    b = Math.max(b, expect);
    postMessage({ type: 'load', loaded: a, total: b, frac: b ? Math.min(0.999, a / b) : 0 });
  };
  const t0 = performance.now();
  pipe = await pipeline('automatic-speech-recognition', m.id, { device, dtype, revision: C.revision, progress_callback, session_options: device === 'wasm' ? { ...(C.sessionOptions || {}) } : undefined });
  pipeKey = key;
  let bytes = 0;
  for (const f of files.values()) bytes += f.total || 0;
  // 시험용: 이 워커가 받은 파일의 주소(호스트) 목록 — 모델 외에 밖으로 나간 요청이 없는지 확인
  let hosts = [];
  try { hosts = [...new Set(performance.getEntriesByType('resource').map((e) => new URL(e.name).host))]; } catch (e) { /* */ }
  postMessage({ type: 'loaded', device, dtype, bytes, hosts, ms: performance.now() - t0 });
  return pipe;
}

// Whisper 생성 과정을 지켜보며 "듣는 중 %"를 낸다.
// put()은 새 조각(30초 창)마다 먼저 프롬프트를 받고, 그 뒤로 토큰을 하나씩 받는다.
function makeStreamer(totalSec, tsBegin) {
  const jump = C.chunkSec - 2 * C.strideSec;
  let chunk = -1, best = 0, lastSent = 0;
  const send = () => {
    const now = Date.now();
    if (now - lastSent < 200) return;
    lastSent = now;
    const pos = Math.min(totalSec, Math.max(0, chunk) * jump + best);
    postMessage({ type: 'listen', frac: totalSec ? Math.min(0.99, pos / totalSec) : 0 });
  };
  return {
    put(v) {
      const row = v && v[0];
      if (!row) return;
      if (row.length > 1) { chunk++; best = 0; send(); return; }
      const id = Number(row[0]);
      if (id >= tsBegin) { best = Math.max(best, (id - tsBegin) * 0.02); send(); }
    },
    end() { best = C.chunkSec; send(); },
  };
}

async function transcribe({ audio, modelKey, device }) {
  const sec = audio.length / 16000;
  const p = await load(modelKey, device);
  const gc = p.model.generation_config || {};
  const tsBegin = (gc.no_timestamps_token_id ?? 50363) + 1;
  postMessage({ type: 'listen', frac: 0 });
  const t0 = performance.now();
  const out = await p(audio, {
    language: C.language, task: C.task, return_timestamps: true,
    chunk_length_s: C.chunkSec, stride_length_s: C.strideSec,
    streamer: makeStreamer(sec, tsBegin),
  });
  const chunks = (out.chunks || []).map((c) => ({
    s: c.timestamp?.[0] ?? 0,
    e: c.timestamp?.[1] ?? null,
    text: String(c.text || ''),
  }));
  postMessage({ type: 'done', text: String(out.text || ''), chunks, ms: performance.now() - t0, device });
}

self.onmessage = async (ev) => {
  const d = ev.data || {};
  if (d.type !== 'run') return;
  const audio = d.audio instanceof Float32Array ? d.audio : null;
  if (!audio || !audio.length) { postMessage({ type: 'error', msg: '소리가 비어 있어요', oom: false }); return; }
  const devices = d.device === 'wasm' ? ['wasm'] : d.device === 'webgpu' ? ['webgpu'] : (await gpuInfo()) ? ['webgpu', 'wasm'] : ['wasm'];
  for (let i = 0; i < devices.length; i++) {
    try {
      postMessage({ type: 'device', device: devices[i] });
      await transcribe({ audio, modelKey: d.model, device: devices[i] });
      return;
    } catch (e) {
      const info = errInfo(e);
      console.warn('[자동 자막]', devices[i], info.msg);
      if (pipe) { try { await pipe.dispose(); } catch (er) { /* */ } pipe = null; pipeKey = ''; }
      // WebGPU가 실패하면 WASM으로 다시(메모리 부족이면 다시 해도 소용없으니 바로 알림)
      if (i < devices.length - 1 && !info.oom) { postMessage({ type: 'fallback', from: devices[i], msg: info.msg }); continue; }
      postMessage({ type: 'error', ...info });
      return;
    }
  }
};
