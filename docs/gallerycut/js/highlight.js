// 숏폼 만들기: 일상 영상(1~30분)을 넣고 버튼 하나로 15/30/60초 세로(9:16) 초안을 타임라인에 올린다.
// 규칙 방식(움직임·소리·말소리 점수)만 쓴다. 영상·소리는 이 기기 안에서만 살펴보고 밖으로 보내지 않는다.
// 흐름: 분석(워커) → 2초 조각 점수 → 구간 고르기 → 새 9:16 프로젝트 → (자동 자막) → 한 번에 commit(되돌리기 한 번)
import { store } from './store.js';
import { h, toast, cleanText, safeLocal, fmtDur, MAX_NAME } from './util.js';
import { icon } from './icons.js';
import { db } from './db.js';
import { media, loadMB } from './media.js';
import { newProject, makeMediaClip, addToMain, mainTrack, projectDuration, sortTrack, clipEnd } from './model.js';
import { TEXT_PRESETS } from './effects.js';
import { runCaption, defaultModel, makeCaptionClips, isCached } from './caption.js';
import { CAPTION_CONFIG as CC } from './caption.config.js';
import { HIGHLIGHT_CONFIG as HC } from './highlight.config.js';
import { makeHighlightCore } from './highlightcore.js';
import { tl } from './timeline.js';

const isMob = () => document.body.classList.contains('m');
const prof = () => (isMob() ? HC.analysis.phone : HC.analysis.pc);
const profKey = () => (isMob() ? 'phone' : 'pc');
const r2 = (v) => Math.round(v * 100) / 100;
const cancelErr = () => Object.assign(new Error('취소'), { cancelled: true });

// ── 분석 일꾼(워커, 안 되면 화면 스레드) ──
let W = null, wState = 'none', inline = null, nextId = 1, helloTimer = 0;
const jobs = new Map();
function onMsg(d) {
  if (!d) return;
  if (d.type === 'hello') {
    clearTimeout(helloTimer);
    // 워커 안에 그림판(OffscreenCanvas)이 없으면 그림 분석을 못 하니 화면 스레드로
    if (d.vd && !d.canvas) toInline('워커에 OffscreenCanvas 없음'); else wState = 'ok';
    return;
  }
  const j = jobs.get(d.id);
  if (!j) return;
  if (d.type === 'progress') j.onProg?.(d.frac, d.phase);
  else if (d.type === 'result') { jobs.delete(d.id); j.resolve(d.res); }
  else if (d.type === 'audio') { jobs.delete(d.id); j.resolve(d.audio); }
  else if (d.type === 'error') { jobs.delete(d.id); j.reject(new Error(d.msg)); }
}
function toInline(why) {
  if (wState === 'inline') return;
  console.info('[숏폼] 분석을 화면 스레드에서 해요:', why);
  clearTimeout(helloTimer);
  try { W?.terminate(); } catch (e) { /* */ }
  W = null; wState = 'inline';
  inline ||= makeHighlightCore((m) => onMsg(m), loadMB);
  for (const j of jobs.values()) inline(j.msg);
}
function ensureRunner() {
  if (W || wState === 'inline') return;
  if (typeof window !== 'undefined' && window.__hlForceInline) { toInline('시험: 화면 스레드 강제'); return; }
  try { W = new Worker(new URL('./highlight.worker.js', import.meta.url), { type: 'module' }); } catch (e) { W = null; }
  if (!W) { toInline('워커를 못 만듦'); return; }
  wState = 'wait';
  W.onmessage = (e) => onMsg(e.data);
  W.onerror = (e) => { try { e.preventDefault(); } catch (er) { /* */ } toInline((e && e.message) || '워커 오류'); };
  helloTimer = setTimeout(() => { if (wState === 'wait') toInline('워커 응답 없음'); }, 6000);
}
function call(msg, onProg) {
  ensureRunner();
  const id = nextId++;
  const m = { ...msg, id };
  return new Promise((resolve, reject) => {
    jobs.set(id, { msg: m, resolve, reject, onProg });
    if (wState === 'inline') inline(m); else W.postMessage(m);
  });
}
function stopRunner() {
  for (const j of jobs.values()) j.reject(cancelErr());
  jobs.clear();
  if (W) { try { W.terminate(); } catch (e) { /* */ } W = null; }
  clearTimeout(helloTimer);
  if (wState === 'inline') inline?.({ type: 'cancel' }); else wState = 'none';
}
export const analysisMode = () => wState; // 시험용: 'ok'(워커) | 'inline'

// ── 원본 고르기: 메인 트랙의 영상 클립(켜진 것). 없으면 가장 최근에 가져온 영상 ──
export function shortSources() {
  const p = store.video;
  const tr = mainTrack(p);
  const out = [];
  for (const c of [...(tr?.clips || [])].sort((x, y) => x.start - y.start)) {
    if (c.type !== 'video' || c.disabled) continue;
    const m = media.get(c.mediaId);
    if (!m || m.kind !== 'video' || !m.blob) continue;
    const a = Math.max(0, c.in || 0), b = Math.min(m.duration || 0, a + c.dur * (c.speed || 1));
    if (b - a < 1) continue;
    out.push({ m, a, b, volume: c.volume ?? 1, muted: !!c.muted || !!tr.muted });
  }
  if (out.length) return out;
  const vids = [...media.values()].filter((m) => m.kind === 'video' && m.blob && m.duration >= 1).sort((x, y) => (y.created || 0) - (x.created || 0));
  return vids[0] ? [{ m: vids[0], a: 0, b: vids[0].duration, volume: 1, muted: false }] : [];
}

// ── 분석(원본마다 한 번, 결과는 기억해 둔다) ──
const cache = new Map();
async function analyzeSources(srcs, onProg) {
  const pf = prof();
  const total = srcs.reduce((t, s) => t + (s.b - s.a), 0) || 1;
  let doneSec = 0;
  const out = [];
  for (const s of srcs) {
    const key = `${s.m.id}|${s.a.toFixed(2)}|${s.b.toFixed(2)}|${profKey()}`;
    let r = cache.get(key);
    if (!r) {
      r = await call({ type: 'analyze', blob: s.m.blob, a: s.a, b: s.b, width: pf.width, step: pf.step, near: pf.near, maxStep: HC.chunkSec },
        (f) => onProg((doneSec + Math.min(1, f) * (s.b - s.a)) / total));
      r.sp = r.aud ? speechFrames(r.aud) : null;
      cache.set(key, r);
    }
    doneSec += s.b - s.a;
    onProg(doneSec / total);
    out.push(r);
  }
  return out;
}

// ── 말소리 판정(20ms 조각): 세기가 바탕 소음보다 크고, 말 대역(300~3000Hz) 비중이 크고, 세기가 말처럼 출렁일 때 ──
export function speechFrames(aud) {
  const n = aud.e.length;
  const db = new Float32Array(n);
  for (let k = 0; k < n; k++) db[k] = 10 * Math.log10(aud.e[k] + 1e-12);
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(n * 0.1)] ?? -90;
  const thr = Math.max(-60, floor + 8);
  // 0.5초 창에서 말 대역 세기의 출렁임(변동 계수): 말은 크고, 일정한 소음·음은 작다
  const L = 12, eb = aud.eb;
  const pre = new Float64Array(n + 1), pre2 = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) { const v = Math.sqrt(eb[k]); pre[k + 1] = pre[k] + v; pre2[k + 1] = pre2[k] + v * v; }
  const sp = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (db[k] < thr) continue;
    const band = aud.e[k] > 0 ? aud.eb[k] / aud.e[k] : 0;
    if (band < 0.3) continue;
    const z = aud.zc[k];
    if (z < 0.004 || z > 0.3) continue;
    const a = Math.max(0, k - L), b = Math.min(n, k + L + 1), m = b - a;
    const mean = (pre[b] - pre[a]) / m, vr = Math.max(0, (pre2[b] - pre2[a]) / m - mean * mean);
    const cv = mean > 0 ? Math.sqrt(vr) / mean : 0;
    if (cv < 0.35) continue;
    sp[k] = 1;
  }
  // 말 사이 아주 짧은 틈(0.2초 이하)은 메운다
  let last = -100;
  for (let k = 0; k < n; k++) if (sp[k]) { if (k - last > 1 && k - last <= 10) for (let j = last + 1; j < k; j++) sp[j] = 1; last = k; }
  return { sp, db, frameSec: aud.frameSec };
}
function rangeIdx(a0, x0, x1, step, n) {
  const i0 = Math.max(0, Math.floor((x0 - a0) / step + 1e-6)), i1 = Math.min(n, Math.ceil((x1 - a0) / step - 1e-6));
  return [i0, Math.max(i0, i1)];
}
// 원본 [x0, x1)의 말소리 비율(분석이 없으면 null)
function speechIn(r, x0, x1) {
  if (!r || !r.sp) return null;
  const [i0, i1] = rangeIdx(r.a, x0, x1, r.sp.frameSec, r.sp.sp.length);
  if (i1 <= i0) return 0;
  let v = 0;
  for (let i = i0; i < i1; i++) v += r.sp.sp[i];
  return v / (i1 - i0);
}

// 값 목록 → 순위(0~1). 없는 값은 null
function pctRank(vals) {
  const idx = [];
  vals.forEach((v, i) => { if (v != null && isFinite(v)) idx.push([v, i]); });
  const out = new Array(vals.length).fill(null);
  if (!idx.length) return out;
  if (idx.length === 1) { out[idx[0][1]] = 0.5; return out; }
  idx.sort((x, y) => x[0] - y[0]);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const rk = (i + j) / 2 / (idx.length - 1);
    for (let k = i; k <= j; k++) out[idx[k][1]] = rk;
    i = j + 1;
  }
  return out;
}
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ── 2초 조각 점수 ──
export function scoreChunks(srcs, results) {
  const CH = HC.chunkSec, w = HC.weights;
  const chunks = [];
  srcs.forEach((s, si) => {
    const r = results[si];
    const vis = r.vis, aud = r.aud, sp = r.sp;
    const pk = s.m.peaks, pr = s.m.peakRate || 50;
    let prevLoud = null;
    for (let k = 0; ; k++) {
      const c0 = s.a + k * CH;
      if (c0 >= s.b - 0.5) break;
      const c1 = Math.min(s.b, c0 + CH);
      const f = { motion: null, bits: null, change: null, luma: null, shake: null, loud: null, loudVar: null, speech: 0 };
      if (vis && vis.t.length) {
        const ids = [];
        for (let i = 0; i < vis.t.length; i++) if (vis.t[i] >= c0 - 1e-3 && vis.t[i] < c1 - 1e-3) ids.push(i);
        if (!ids.length) { // 가까운 지점
          let bi = -1, bd = Infinity;
          for (let i = 0; i < vis.t.length; i++) { const d = Math.abs(vis.t[i] - (c0 + c1) / 2); if (d < bd) { bd = d; bi = i; } }
          if (bi >= 0 && bd < CH * 1.5) ids.push(bi);
        }
        if (ids.length) {
          f.motion = mean(ids.map((i) => vis.motion[i]));
          f.shake = mean(ids.map((i) => vis.shake[i]));
          f.luma = mean(ids.map((i) => vis.luma[i]));
          f.change = Math.max(...ids.map((i) => vis.change[i]));
        }
      }
      if (vis && vis.bytes) {
        const [i0, i1] = rangeIdx(r.a, c0, c1, vis.binSec, vis.bytes.length);
        let sB = 0; for (let i = i0; i < i1; i++) sB += vis.bytes[i];
        f.bits = i1 > i0 ? sB / ((i1 - i0) * vis.binSec) : null;
      }
      if (aud && sp) {
        const [i0, i1] = rangeIdx(r.a, c0, c1, sp.frameSec, sp.db.length);
        if (i1 > i0) {
          let s1 = 0, s2 = 0, v = 0;
          for (let i = i0; i < i1; i++) { const d = Math.max(-80, sp.db[i]); s1 += d; s2 += d * d; v += sp.sp[i]; }
          const n = i1 - i0, mu = s1 / n;
          f.loud = mu; f.loudVar = Math.sqrt(Math.max(0, s2 / n - mu * mu)) + (prevLoud != null ? Math.abs(mu - prevLoud) * 0.5 : 0);
          f.speech = v / n;
          prevLoud = mu;
        }
      } else if (pk && pk.length) { // 이미 있는 파형(가져올 때 계산)을 쓴다
        const [i0, i1] = rangeIdx(0, c0, c1, 1 / pr, pk.length);
        if (i1 > i0) {
          let s1 = 0, s2 = 0;
          for (let i = i0; i < i1; i++) { const d = 20 * Math.log10(pk[i] + 1e-6); s1 += d; s2 += d * d; }
          const n = i1 - i0, mu = s1 / n;
          f.loud = mu; f.loudVar = Math.sqrt(Math.max(0, s2 / n - mu * mu)) + (prevLoud != null ? Math.abs(mu - prevLoud) * 0.5 : 0);
          prevLoud = mu;
        }
      }
      chunks.push({ si, k, s: c0, e: c1, f });
    }
  });
  const rk = {};
  for (const key of ['motion', 'bits', 'change', 'loud', 'loudVar']) rk[key] = pctRank(chunks.map((c) => c.f[key]));
  chunks.forEach((c, i) => {
    const f = c.f;
    const rv = rk.motion[i], rb = rk.bits[i];
    const motion = rv != null ? (rb != null ? 0.65 * rv + 0.35 * rb : rv) : (rb ?? 0);
    const dark = f.luma != null ? clamp01((HC.darkLuma * 1.5 - f.luma) / HC.darkLuma) : 0;
    const shake = f.shake != null ? clamp01((f.shake - HC.shakeStart) / (HC.shakeFull - HC.shakeStart)) : 0;
    const still = f.motion != null && f.motion < HC.stillDiff ? 1 : 0;
    const speech = clamp01(f.speech / 0.5);
    c.speech = f.speech;
    c.parts = { motion: r2(motion), change: r2(rk.change[i] ?? 0), loud: r2(rk.loud[i] ?? 0), loudVar: r2(rk.loudVar[i] ?? 0), speech: r2(speech), dark: r2(dark), shake: r2(shake), still };
    c.score = w.motion * motion + w.change * (rk.change[i] ?? 0) + w.loud * (rk.loud[i] ?? 0) + w.loudVar * (rk.loudVar[i] ?? 0)
      + w.speech * speech - w.dark * dark - w.shake * shake - w.still * still;
  });
  return chunks;
}

// 원본 길이에 맞춘 실제 목표 길이
export function effectiveTarget(target, srcSec) {
  if (srcSec < target / HC.shortSourceRatio) return Math.min(srcSec, Math.max(HC.minResultSec, Math.floor(srcSec * HC.shortSourceRatio)));
  return target;
}

// ── 구간 고르기 ──
export function selectBlocks(chunks, target, srcs, results) {
  const CH = HC.chunkSec, MIN = HC.minBlockSec, MAX = HC.maxBlockSec, GAP = 0.5;
  const maxRun = Math.max(1, Math.floor(MAX / CH + 1e-6));
  const key = (si, k) => si + ':' + k;
  const byKey = new Map(chunks.map((c) => [key(c.si, c.k), c]));
  const sel = new Set();
  const runLen = (c) => {
    let n = 1;
    for (let k = c.k - 1; sel.has(key(c.si, k)); k--) n++;
    for (let k = c.k + 1; sel.has(key(c.si, k)); k++) n++;
    return n;
  };
  let tot = 0;
  // 조각 하나씩이 아니라 '창'(이어진 조각 몇 개) 단위로 고른다 → 3초짜리 컷이 잘게 흩어지지 않고 한 구간이 4~8초쯤 된다
  // 창 길이: 목표의 1/6 정도(15초→4초, 30초→6초, 60초→8초)
  const prefSec = Math.max(MIN + 1, Math.min(7, target / 6));
  const W = Math.max(1, Math.min(maxRun, Math.round(prefSec / CH)));
  const wins = [];
  for (let si = 0; si < srcs.length; si++) {
    const cs = chunks.filter((c) => c.si === si).sort((x, y) => x.k - y.k);
    const n = Math.min(W, cs.length);
    for (let i = 0; i + n <= cs.length; i++) {
      const part = cs.slice(i, i + n);
      const sc = part.map((c) => c.score);
      wins.push({ part, score: mean(sc) * 0.7 + Math.min(...sc) * 0.3 }); // 나쁜 조각 하나가 끼면 창 점수가 깎인다
    }
  }
  wins.sort((x, y) => y.score - x.score);
  for (const w of wins) {
    if (tot >= target - 1e-3) break;
    if (w.part.some((c) => sel.has(key(c.si, c.k)))) continue;
    const f = w.part[0], l = w.part[w.part.length - 1];
    let run = w.part.length;
    for (let k = f.k - 1; sel.has(key(f.si, k)); k--) run++;
    for (let k = l.k + 1; sel.has(key(f.si, k)); k++) run++;
    if (run > maxRun) continue; // 붙여서 최대 길이를 넘는 창은 건너뛴다
    for (const c of w.part) { sel.add(key(c.si, c.k)); tot += c.e - c.s; }
  }
  // 남는 자리가 있으면(창이 안 맞는 끝자리 등) 예전처럼 조각 하나씩 채운다
  for (const c of [...chunks].sort((x, y) => y.score - x.score)) {
    if (tot >= target - 1e-3) break;
    if (sel.has(key(c.si, c.k)) || runLen(c) > maxRun) continue;
    sel.add(key(c.si, c.k)); tot += c.e - c.s;
  }
  // 이어진 조각 → 덩어리
  let blocks = [];
  for (let si = 0; si < srcs.length; si++) {
    const cs = chunks.filter((c) => c.si === si).sort((x, y) => x.k - y.k);
    let cur = null;
    for (const c of cs) {
      if (!sel.has(key(si, c.k))) { cur = null; continue; }
      if (cur && cur.cs[cur.cs.length - 1].k === c.k - 1 && cur.cs.length < maxRun) { cur.cs.push(c); cur.e = c.e; }
      else { cur = { si, s: c.s, e: c.e, cs: [c] }; blocks.push(cur); }
    }
  }
  const score = (b) => mean(b.cs.map((c) => c.score));
  const chunkAt = (si, t) => chunks.find((c) => c.si === si && t >= c.s - 1e-6 && t < c.e - 1e-6);
  const limits = (b) => {
    const src = srcs[b.si];
    let lo = src.a, hi = src.b;
    for (const o of blocks) if (o !== b && o.si === b.si) { if (o.e <= b.s + 1e-6) lo = Math.max(lo, o.e + GAP); if (o.s >= b.e - 1e-6) hi = Math.min(hi, o.s - GAP); }
    return [lo, hi];
  };
  // 너무 짧은 덩어리(2초)는 점수 높은 이웃 쪽으로 늘려 최소 길이를 맞춘다
  for (const b of blocks) {
    let need = MIN - (b.e - b.s);
    if (need <= 1e-3) continue;
    const L = byKey.get(key(b.si, b.cs[0].k - 1)), R = byKey.get(key(b.si, b.cs[b.cs.length - 1].k + 1));
    const sides = [['l', L], ['r', R]].filter(([, c]) => c).sort((x, y) => y[1].score - x[1].score);
    for (const [side] of sides) {
      if (need <= 1e-3) break;
      const [lo, hi] = limits(b);
      if (side === 'r') { const add = Math.min(need, hi - b.e); if (add > 0) { b.e += add; need -= add; } }
      else { const add = Math.min(need, b.s - lo); if (add > 0) { b.s -= add; need -= add; } }
    }
  }
  if (blocks.length > 1) blocks = blocks.filter((b) => b.e - b.s >= MIN - 0.05);
  // 거의 붙은 두 덩어리(틈 1.5초 미만)는 하나로 합친다(짧게 튀는 컷이 안 생기게, 최대 길이 안에서)
  const mergeClose = (trim = true) => {
    blocks.sort((x, y) => x.si - y.si || x.s - y.s);
    for (let i = 0; i + 1 < blocks.length;) {
      const A = blocks[i], B = blocks[i + 1];
      if (A.si === B.si && B.s - A.e < 1.5 && (trim || Math.max(A.e, B.e) - A.s <= MAX + 1e-6)) {
        A.e = Math.max(A.e, B.e); A.cs = A.cs.concat(B.cs); blocks.splice(i + 1, 1);
        const over = A.e - A.s - MAX; // 합쳐서 최대 길이를 넘으면 점수 낮은 끝을 깎는다
        if (over > 1e-6) { if ((chunkAt(A.si, A.e - 0.01)?.score ?? 0) <= (chunkAt(A.si, A.s)?.score ?? 0)) A.e -= over; else A.s += over; }
      } else i++;
    }
  };
  mergeClose();
  tot = blocks.reduce((t, b) => t + b.e - b.s, 0);
  // 넘치면 점수 낮은 덩어리의 점수 낮은 끝을 깎는다(최소 길이는 지킨다)
  for (let guard = 0; tot > target + 1e-3 && guard < 200; guard++) {
    const excess = tot - target;
    const cand = blocks.filter((b) => b.e - b.s > MIN + 1e-3).sort((x, y) => score(x) - score(y));
    if (!cand.length) {
      const low = [...blocks].sort((x, y) => score(x) - score(y))[0];
      if (blocks.length > 1 && tot - (low.e - low.s) >= target * 0.85) { blocks.splice(blocks.indexOf(low), 1); tot -= low.e - low.s; continue; }
      break;
    }
    const b = cand[0];
    const cut = Math.min(excess, b.e - b.s - MIN);
    const sl = chunkAt(b.si, b.s)?.score ?? 0, sr = chunkAt(b.si, b.e - 0.01)?.score ?? 0;
    if (sr <= sl) b.e -= cut; else b.s += cut;
    tot -= cut;
  }
  // 모자라면 점수 높은 이웃 쪽으로 늘린다(최대 길이·간격은 지킨다)
  for (let guard = 0; tot < target - 0.05 && guard < 400; guard++) {
    let best = null;
    for (const b of blocks) {
      const [lo, hi] = limits(b);
      const room = MAX - (b.e - b.s);
      if (room < 0.05) continue;
      const rr = Math.min(room, hi - b.e), rl = Math.min(room, b.s - lo);
      if (rr > 0.05) { const sc = chunkAt(b.si, b.e + 0.01)?.score ?? -9; if (!best || sc > best.sc) best = { b, side: 'r', room: rr, sc }; }
      if (rl > 0.05) { const sc = chunkAt(b.si, b.s - 0.01)?.score ?? -9; if (!best || sc > best.sc) best = { b, side: 'l', room: rl, sc }; }
    }
    if (!best) break;
    const add = Math.min(best.room, target - tot, CH);
    if (best.side === 'r') best.b.e += add; else best.b.s -= add;
    tot += add;
  }
  // 덩어리 끝을 말 사이 조용한 곳으로(말이 중간에 잘리지 않게)
  for (const b of blocks) {
    const r = results[b.si];
    if (!r || !r.sp) continue;
    const { db, frameSec } = r.sp;
    const [lo, hi] = limits(b);
    const quiet = (x, x0, x1) => {
      const [i0, i1] = rangeIdx(r.a, Math.max(lo, x0), Math.min(hi, x1), frameSec, db.length);
      let bi = -1, bv = Infinity;
      for (let i = i0; i < i1; i++) if (db[i] < bv - 1) { bv = db[i]; bi = i; }
      return bi >= 0 ? r.a + (bi + 0.5) * frameSec : x;
    };
    const near = HC.edgeSnapSec;
    if ((speechIn(r, b.s - 0.3, b.s + 0.3) || 0) > 0.2) { const ns = quiet(b.s, b.s - near, b.s + near); if (b.e - ns >= MIN && b.e - ns <= MAX) b.s = ns; }
    if ((speechIn(r, b.e - 0.3, b.e + 0.3) || 0) > 0.2) { const ne = quiet(b.e, b.e - near, b.e + near); if (ne - b.s >= MIN && ne - b.s <= MAX) b.e = ne; }
  }
  mergeClose(false); // 끝을 옮긴 뒤에는 최대 길이 안에서만 합친다(깎으면 합계가 모자라진다)
  // 프레임 단위로 맞추고, 합계를 목표에 딱 맞춘다(마지막에 늘리거나 줄일 수 있는 덩어리에서)
  const fr = (v) => Math.round(v * 30) / 30;
  for (const b of blocks) { b.s = fr(b.s); b.e = fr(b.e); }
  blocks.sort((x, y) => x.si - y.si || x.s - y.s);
  tot = blocks.reduce((t, b) => t + b.e - b.s, 0);
  let diff = fr(target - tot);
  for (let i = blocks.length - 1; i >= 0 && Math.abs(diff) > 1e-3; i--) {
    const b = blocks[i];
    const [lo, hi] = limits(b);
    if (diff > 0) { const add = fr(Math.min(diff, hi - b.e, MAX - (b.e - b.s))); if (add > 0) { b.e = fr(b.e + add); diff = fr(diff - add); } }
    else { const cut = fr(Math.min(-diff, b.e - b.s - MIN)); if (cut > 0) { b.e = fr(b.e - cut); diff = fr(diff + cut); } }
  }
  return blocks.map((b) => ({ si: b.si, s: b.s, e: b.e, score: r2(score(b)), speech: r2(speechIn(results[b.si], b.s, b.e) ?? 0) }));
}

// ── 새 9:16 프로젝트 만들기(아직 화면에 안 올림) ──
export function buildProject(blocks, srcs, opt) {
  const old = store.video;
  const p = newProject();
  p.name = cleanText(`숏폼 ${Math.round(opt.target)}초 · ${old.name || '영상'}`, MAX_NAME);
  p.aspect = '9:16';
  p.exportRes = old.exportRes || 1080;
  p.fitMode = opt.fit === 'crop' ? 'fill' : 'fit';
  p.bg = '#000000';
  p.magnet = true;
  p.snap = old.snap ?? true;
  blocks.forEach((b, i) => {
    const src = srcs[b.si], m = src.m;
    const c = makeMediaClip(m, 0, p);
    c.in = b.s; c.speed = 1; c.dur = Math.max(1 / 30, b.e - b.s);
    c.volume = src.volume; c.muted = src.muted;
    c.fit = p.fitMode;
    c.bg = opt.fit === 'crop' ? { type: 'none', color: '#000000' } : { type: 'blur', color: '#000000' };
    c.transition = i < blocks.length - 1 && HC.transition ? { ...HC.transition } : null;
    addToMain(p, c, null);
  });
  return p;
}

// 타임라인 시각 [t0, t1)의 말소리 비율(새 프로젝트의 메인 클립 → 원본 분석)
function speechOnTimeline(p, srcs, results, t0, t1) {
  let v = 0, n = 0;
  for (const c of mainTrack(p).clips) {
    const a = Math.max(t0, c.start), b = Math.min(t1, clipEnd(c));
    if (b - a <= 1e-3) continue;
    const si = srcs.findIndex((s) => s.m.id === c.mediaId && c.in >= s.a - 1e-3 && c.in < s.b);
    const r = results[si];
    const x = speechIn(r, c.in + (a - c.start), c.in + (b - c.start));
    if (x == null) return 1; // 분석이 없으면 거르지 않는다
    v += x * (b - a); n += b - a;
  }
  return n ? v / n : 0;
}

// ── 자막: 고른 구간 소리만 워커에서 16kHz로 풀어 기존 자동 자막(Whisper)에 넘긴다 ──
let capJob = null;
async function captionsFor(p, srcs, results, opt, onStage) {
  const all = mainTrack(p).clips;
  // 말소리가 있는 구간만 이어 붙여 듣는다(말 없는 구간이 길게 앞에 있으면 Whisper가 시각을 틀리게 내는 일이 많다)
  const GAP = 0.6;
  const clips = all.filter((c) => !c.muted && media.get(c.mediaId)?.hasAudio && speechOnTimeline(p, srcs, results, c.start, clipEnd(c)) >= 0.05);
  if (!clips.length) return { clips: [], dropped: 0, ok: false, reason: all.some((c) => media.get(c.mediaId)?.hasAudio) ? 'nospeech' : 'nosound' };
  const map = []; // 이어 붙인 소리 시각 ↔ 타임라인 시각
  let cat = 0;
  for (const c of clips) { map.push({ t0: c.start, t1: clipEnd(c), c0: cat }); cat += c.dur + GAP; }
  const total = cat;
  const byMedia = new Map();
  clips.forEach((c, i) => {
    const m = media.get(c.mediaId);
    if (!byMedia.has(m.id)) byMedia.set(m.id, { m, parts: [] });
    byMedia.get(m.id).parts.push({ s: c.in, e: c.in + c.dur, at: map[i].c0, gain: Math.max(0.05, Math.min(2, c.volume ?? 1)) });
  });
  let audio = null;
  try {
    for (const { m, parts } of byMedia.values()) {
      const a16 = await call({ type: 'audio16k', blob: m.blob, parts, total });
      if (!a16) { audio = null; break; }
      if (!audio) audio = a16; else for (let i = 0; i < audio.length; i++) audio[i] += a16[i];
    }
  } catch (e) { if (e.cancelled) throw e; console.warn('[숏폼] 구간 소리 풀기 실패 → 예전 방식', e); audio = null; }
  let prep, target, toTl;
  if (audio) {
    prep = { audio, offset: 0, dur: total };
    target = { kind: 'all', name: '숏폼', clips, a: 0, b: total };
    toTl = (x) => { // 이어 붙인 시각 → 타임라인 시각(구간 밖으로 넘치는 끝은 자른다)
      const m = map.find((q) => x.start >= q.c0 - 1e-3 && x.start < q.c0 + (q.t1 - q.t0) + GAP);
      if (!m) return null;
      const s = m.t0 + (x.start - m.c0), e = Math.min(m.t1, m.t0 + (x.end - m.c0));
      return s < m.t1 - 0.1 && e - s > 0.1 ? { start: s, end: e, text: x.text } : null;
    };
  } else { // 소리 조각 풀기가 안 되는 기기(AudioDecoder 없음): 기존 방식으로 타임라인 그대로 듣는다
    prep = null;
    target = { kind: 'all', name: '숏폼', clips: all, a: 0, b: projectDuration(p) };
    toTl = (x) => x;
  }
  capJob = runCaption({ model: opt.model, style: opt.style, target, prep, insert: false, project: p, onStage });
  const r = await capJob.promise;
  capJob = null;
  if (!r.ok) return { clips: [], dropped: 0, ok: false, reason: r.reason, ms: r.ms };
  const mapped = r.captions.map(toTl).filter(Boolean);
  // 같은 말이 연달아 되풀이되면(인식기가 맴도는 경우) 첫 번째만 남긴다
  const norm = (t) => t.replace(/[\s.,!?…~]/g, '');
  // 괄호로 감싼 소리 설명([음악]·(박수) 같은 것)과 음표만 있는 줄은 말이 아니라서 뺀다
  const isSoundTag = (t) => { const v = t.trim(); return !v || /^[\[(（【<{♪♫♬*].*[\])）】>}♪♫♬*]$/.test(v) || !/[가-힣A-Za-z0-9]/.test(v); };
  const spoken = mapped.filter((x) => !isSoundTag(x.text));
  const dedup = spoken.filter((x, i) => !(i > 0 && norm(x.text) === norm(spoken[i - 1].text)));
  const kept = dedup.filter((x) => speechOnTimeline(p, srcs, results, x.start, x.end) >= HC.captionMinSpeech);
  return { clips: makeCaptionClips(kept, opt.style, p), dropped: r.captions.length - kept.length, ok: true, ms: r.ms, device: r.device, text: r.text };
}

// ── 숏폼 자막을 구간(메인 클립)에 묶기 ──
// 자막마다 원본 시각(link.src)을 기억해 두고, commit 때마다 그 원본 시각을 담은 메인 클립을 찾아 따라가게 한다.
// 구간을 지우면 그 구간 자막도 지워지고, 자르기·나누기·순서 바꾸기·끄기에도 자막이 따라간다.
// 사용자가 자막을 직접 옮기면 옮긴 자리를 새로 기억한다.
function linkCaptions(p, capClips) {
  const mains = mainTrack(p).clips;
  for (const c of capClips) {
    const b = mains.find((x) => c.start >= x.start - 1e-4 && c.start < clipEnd(x) - 1e-4) || mains[mains.length - 1];
    if (!b) continue;
    c.link = { m: b.mediaId, src: (b.in || 0) + (c.start - b.start) * (b.speed || 1) };
    c.linkAt = c.start; c.linkDis = !!b.disabled;
  }
}
export function syncLinkedCaptions(p) {
  if (!p || p !== store.video || !p.tracks) return;
  let any = false;
  for (const tr of p.tracks) if (tr.kind === 'text' && tr.clips.some((c) => c.link)) { any = true; break; }
  if (!any) return;
  const mains = (mainTrack(p)?.clips || []).filter((x) => x.type === 'video');
  const home = (c) => mains.find((x) => x.mediaId === c.link.m && c.link.src >= (x.in || 0) - 1e-4 && c.link.src < (x.in || 0) + x.dur * (x.speed || 1) - 1e-4);
  for (const tr of p.tracks) {
    if (tr.kind !== 'text') continue;
    tr.clips = tr.clips.filter((c) => {
      if (!c.link) return true;
      if (Math.abs(c.start - (c.linkAt ?? c.start)) > 1e-4) { // 사용자가 자막을 옮겼다 → 옮긴 자리의 원본 시각을 새로 기억
        const nb = mains.find((x) => c.start >= x.start - 1e-4 && c.start < clipEnd(x) - 1e-4);
        if (!nb) { delete c.link; delete c.linkAt; delete c.linkDis; return true; } // 구간 밖으로 옮기면 묶음을 푼다
        c.link = { m: nb.mediaId, src: (nb.in || 0) + (c.start - nb.start) * (nb.speed || 1) };
      }
      const b = home(c);
      if (!b) return false; // 그 원본 부분이 지워졌다 → 자막도 지운다
      c.start = Math.max(0, b.start + (c.link.src - (b.in || 0)) / (b.speed || 1));
      if (!!b.disabled !== c.linkDis) { c.disabled = !!b.disabled; c.linkDis = !!b.disabled; } // 구간을 끄고 켜면 자막도 같이
      c.linkAt = c.start;
      return true;
    });
    sortTrack(tr);
  }
}
store.beforeCommit.push(syncLinkedCaptions);

// ── 화면에 올리기: 지금 상태를 되돌리기 지점으로 남기고 한 번에 commit ──
function applyProject(p, capClips, stats) {
  store.commit(); // 지금 상태를 실행취소 지점으로
  db.put('kv', JSON.stringify(store.video), 'project_video_before_short').catch?.(() => {}); // 원래 프로젝트 따로 보관
  if (capClips.length) {
    linkCaptions(p, capClips);
    const tr = p.tracks.find((t) => t.kind === 'text');
    tr.clips.push(...capClips);
    sortTrack(tr);
  }
  store.video = p;
  store.sel = null; store.selTrans = null; store.cellSel = null;
  store.commit(`숏폼 완성 · ${fmtDur(stats.resultSec)} · 구간 ${stats.blocks}개`, { undoHint: true });
  store.emit('select');
  store.emit('aspect');
  store.setTime(0);
  requestAnimationFrame(() => { try { tl.fit(); } catch (e) { /* */ } });
}

// 예상 시간(초)
function estimate(srcSec, opt) {
  const rate = parseFloat(safeLocal('nc_hl_rate_' + profKey()) || '') || HC.estRate[profKey()];
  let s = srcSec * rate;
  if (opt.cap) s += (parseFloat(safeLocal('nc_cap_speed_' + opt.model) || '') || CC.measured[opt.model] || 0.5) * opt.eff + 3;
  return Math.max(2, Math.round(s));
}
const fmtEta = (s) => (s >= 60 ? `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초` : `${Math.max(1, Math.round(s))}초`);

/**
 * 숏폼 만들기 한 번(화면 없이도 돈다 — 시험 훅에서도 씀).
 * opt: { target, cap, fit:'blur'|'crop', style, model, onStage({stage, frac, text}) }
 */
export async function makeShort(opt = {}) {
  const onStage = opt.onStage || (() => {});
  const target = HC.targets.includes(+opt.target) ? +opt.target : HC.defaultTarget;
  const o = { target, cap: opt.cap !== false, fit: opt.fit === 'crop' ? 'crop' : 'blur', style: TEXT_PRESETS.some((x) => x.id === opt.style) ? opt.style : 'sub', model: opt.model && CC.models[opt.model] ? opt.model : defaultModel() };
  if (store.mode !== 'video') throw Object.assign(new Error('숏폼 만들기는 영상 편집에서 쓸 수 있어요'), { friendly: true });
  const srcs = shortSources();
  if (!srcs.length) throw Object.assign(new Error('먼저 영상을 넣어 주세요'), { friendly: true });
  const srcSec = srcs.reduce((t, s) => t + (s.b - s.a), 0);
  const eff = effectiveTarget(target, srcSec);
  const capW = o.cap ? 0.3 : 0;
  const T0 = performance.now();
  onStage({ stage: 'analyze', frac: 0 });
  const results = await analyzeSources(srcs, (f) => onStage({ stage: 'analyze', frac: f * (1 - capW), part: f }));
  const anaMs = performance.now() - T0;
  if (!results.some((r) => r.fromCache)) safeLocal('nc_hl_rate_' + profKey(), String((anaMs / 1000 / Math.max(1, srcSec)).toFixed(4)));
  results.forEach((r) => { r.fromCache = true; });
  onStage({ stage: 'pick', frac: 1 - capW });
  const chunks = scoreChunks(srcs, results);
  const blocks = selectBlocks(chunks, eff, srcs, results);
  if (!blocks.length) throw Object.assign(new Error('고를 장면을 못 찾았어요'), { friendly: true });
  const p = buildProject(blocks, srcs, { ...o, target: eff });
  let cap = { clips: [], dropped: 0, ok: false, reason: 'off' };
  let capMs = 0;
  if (o.cap) {
    const C0 = performance.now();
    try {
      cap = await captionsFor(p, srcs, results, o, (s) => {
        if (s.stage === 'load') onStage({ stage: 'load', frac: 1 - capW + capW * 0.3 * (s.frac || 0), loaded: s.loaded, total: s.total });
        else if (s.stage === 'listen') onStage({ stage: 'listen', frac: 1 - capW + capW * (0.3 + 0.7 * (s.frac || 0)), part: s.frac });
        else if (s.stage === 'loaded') onStage({ stage: 'listen', frac: 1 - capW + capW * 0.3, part: 0 });
      });
    } catch (e) {
      if (e && e.cancelled) throw e;
      console.warn('[숏폼] 자막 실패 → 자막 없이 올린다', e); // 모델을 못 받는 등: 구간은 그대로 올리고 자막만 뺀다
      capJob = null;
      cap = { clips: [], dropped: 0, ok: false, reason: 'error' };
    }
    capMs = performance.now() - C0;
  }
  const resultSec = projectDuration(p);
  const stats = {
    srcSec: r2(srcSec), target, eff, resultSec: r2(resultSec), blocks: blocks.length,
    ranges: blocks.map((b) => ({ src: b.si, s: r2(b.s), e: r2(b.e), len: r2(b.e - b.s), score: b.score, speech: b.speech })),
    captions: cap.clips.length, capDropped: cap.dropped, capReason: cap.ok ? '' : cap.reason,
    anaMs: Math.round(anaMs), capMs: Math.round(capMs), totalMs: Math.round(performance.now() - T0),
    mode: wState, vis: results.map((r) => (r.vis ? r.vis.mode : 'none')), points: results.map((r) => (r.vis ? r.vis.t.length : 0)),
    workerMs: results.map((r) => r.ms), fit: o.fit, model: o.model, style: o.style,
  };
  applyProject(p, cap.clips, stats);
  onStage({ stage: 'done', frac: 1 });
  lastStats = stats;
  lastChunks = chunks;
  return stats;
}
let lastStats = null, lastChunks = null;
export const shortDebug = () => ({ stats: lastStats, chunks: lastChunks });

export function cancelShort() {
  stopRunner();
  try { capJob?.cancel(); } catch (e) { /* */ }
  capJob = null;
}

// ── 화면: 숏폼 만들기 창(PC는 가운데 창, 폰은 아래에서 올라오는 시트) ──
let openDlg = null;
export function openShortDialog(opt = {}) {
  if (store.mode !== 'video') { toast('숏폼 만들기는 영상 편집에서 쓸 수 있어요'); return null; }
  if (openDlg) { openDlg.remove(); openDlg = null; }
  const srcs = shortSources();
  if (!srcs.length) { toast('먼저 ＋로 영상을 넣어 주세요'); return null; }
  const mob = isMob();
  const srcSec = srcs.reduce((t, s) => t + (s.b - s.a), 0);
  const hasAudio = srcs.some((s) => s.m.hasAudio);
  let target = +safeLocal('nc_hl_target'); if (!HC.targets.includes(target)) target = HC.defaultTarget;
  let cap = hasAudio && safeLocal('nc_hl_cap') !== '0';
  let fit = safeLocal('nc_hl_fit') === 'crop' ? 'crop' : 'blur';
  let style = safeLocal('nc_hl_style'); if (!TEXT_PRESETS.some((x) => x.id === style)) style = 'sub';
  const model = defaultModel();
  let running = false, done = false;

  const seg = (items, get, set, id) => {
    const box = h('div', { class: 'seg hl-seg', role: 'radiogroup', id });
    const draw = () => box.replaceChildren(...items.map(([v, label, tip]) => h('button', {
      class: 'seg-btn' + (get() === v ? ' on' : ''), role: 'radio', 'aria-checked': get() === v ? 'true' : 'false', dataset: { v: String(v), tip: tip || label },
      onclick: () => { if (running) return; set(v); draw(); refresh(); },
    }, label)));
    draw();
    return box;
  };
  const tSeg = seg(HC.targets.map((t) => [t, `${t}초`, `${t}초 숏폼으로 만들어요`]), () => target, (v) => { target = v; safeLocal('nc_hl_target', String(v)); }, 'hl-target');
  const fSeg = seg([['blur', '흐림 채우기', '가로 영상 위아래를 흐린 배경으로 채워요'], ['crop', '가운데 크롭', '가운데를 잘라 화면을 꽉 채워요']], () => fit, (v) => { fit = v; safeLocal('nc_hl_fit', v); }, 'hl-fit');
  const cSeg = seg([[true, '자막 켜기'], [false, '자막 끄기']], () => cap, (v) => { if (!hasAudio && v) { toast('소리가 없는 영상이라 자막을 못 만들어요'); return; } cap = v; safeLocal('nc_hl_cap', v ? '1' : '0'); }, 'hl-cap');
  const styleBox = h('div', { class: 'chip-grid hl-styles', id: 'hl-styles' });
  const drawStyles = () => styleBox.replaceChildren(...TEXT_PRESETS.map((x) => h('button', {
    class: 'chip' + (style === x.id ? ' on' : ''), dataset: { tip: `자막을 '${x.name}' 스타일로 넣어요`, preset: x.id },
    onclick: () => { if (running) return; style = x.id; safeLocal('nc_hl_style', x.id); drawStyles(); },
  }, x.name)));
  drawStyles();
  const styleWrap = h('div', { class: 'hl-style-wrap' }, h('div', { class: 'lp-sub' }, '자막 스타일'), styleBox);
  const estLine = h('div', { class: 'hl-est', id: 'hl-est' });
  const shortNote = h('div', { class: 'note hl-shortnote hidden', id: 'hl-shortnote' });
  const longWarn = h('div', { class: 'warn-note hidden', id: 'hl-longwarn' });
  let modelNote = '';
  isCached(model).then((ok) => { if (!ok) { modelNote = ` · 자막 모델 처음 한 번 약 ${CC.models[model].sizeMB.wasm}MB 받기`; refresh(); } });
  const refresh = () => {
    const eff = effectiveTarget(target, srcSec);
    const est = estimate(srcSec, { cap, model, eff });
    estLine.textContent = `예상 시간 약 ${fmtEta(est)}${cap ? modelNote : ''}`;
    shortNote.textContent = eff < target ? `영상이 ${fmtDur(srcSec)}라서 약 ${Math.round(eff)}초로 만들어요.` : '';
    shortNote.classList.toggle('hidden', !(eff < target));
    styleWrap.classList.toggle('hidden', !cap);
    const long = mob && srcSec >= HC.phoneLongSec;
    longWarn.textContent = long ? `영상이 ${Math.round(srcSec / 60)}분이라 오래 걸려요(약 ${fmtEta(est)}). 화면을 켜 둔 채 기다려 주세요. 중간에 다른 앱으로 가면 멈출 수 있어요.` : '';
    longWarn.classList.toggle('hidden', !long);
  };

  const bar = h('div', { class: 'pbar-fill' });
  const status = h('div', { class: 'ex-status', id: 'hl-status' }, '');
  const sub = h('div', { class: 'ex-eta muted', id: 'hl-sub' }, '');
  const prog = h('div', { class: 'ex-progress hidden', id: 'hl-progress' }, h('div', { class: 'pbar-track' }, bar), status, sub);
  const result = h('div', { class: 'cap-result hidden', id: 'hl-result' });
  const srcLine = `${srcs.length > 1 ? `영상 ${srcs.length}개` : (srcs[0].m.name || '영상').slice(0, 24)} · ${fmtDur(srcSec)}`;
  const opts = h('div', { class: 'cap-opts hl-opts' },
    h('div', { class: 'prow' }, h('label', { class: 'plabel' }, '원본'), h('span', { class: 'cap-target', id: 'hl-src' }, srcLine)),
    h('div', { class: 'lp-sub' }, '목표 길이'), tSeg,
    h('div', { class: 'lp-sub' }, '세로(9:16) 맞춤'), fSeg,
    h('div', { class: 'lp-sub' }, '자동 자막'), cSeg, styleWrap,
    shortNote, longWarn, estLine,
    h('p', { class: 'note' }, '움직임·소리·말소리로 장면을 골라 새 9:16 프로젝트로 올려요. 영상과 소리는 이 기기 안에서만 살펴봐요.'));
  const startBtn = h('button', { class: 'pbtn primary big', id: 'hl-start', dataset: { tip: '장면을 골라 숏폼 초안을 만들어요' } }, icon('short', 18), '숏폼 만들기');
  const closeBtn = h('button', { class: 'pbtn big', id: 'hl-cancel', dataset: { tip: '창 닫기 (만드는 중에는 멈추기)' } }, '닫기');
  const close = () => {
    if (running) { cancelShort(); return; }
    dlg.remove(); openDlg = null;
  };
  const dlg = h('div', { class: 'modal-back cap-back hl-back' },
    h('div', { class: 'modal cap-modal hl-modal', role: 'dialog', 'aria-label': '숏폼 만들기' },
      h('div', { class: 'modal-head' }, icon('short', 20), h('b', null, '숏폼 만들기'), h('button', { class: 'ibtn', onclick: close, 'aria-label': '닫기', dataset: { tip: '닫기' } }, icon('close'))),
      opts, prog, result,
      h('div', { class: 'modal-foot' }, closeBtn, startBtn)));
  closeBtn.addEventListener('click', close);
  refresh();

  const setBar = (f) => { bar.style.width = (Math.max(0, Math.min(1, f)) * 100).toFixed(1) + '%'; };
  const showResult = (kids) => { result.replaceChildren(...kids.filter(Boolean)); result.classList.remove('hidden'); };
  const reset = () => {
    running = false;
    prog.classList.add('hidden'); opts.classList.remove('hidden'); startBtn.classList.remove('hidden');
    closeBtn.textContent = '닫기';
  };
  const start = async () => {
    if (running || done) return;
    running = true;
    opts.classList.add('hidden'); startBtn.classList.add('hidden'); result.classList.add('hidden');
    prog.classList.remove('hidden'); closeBtn.textContent = '취소'; closeBtn.dataset.tip = '숏폼 만들기를 멈춰요';
    setBar(0); status.textContent = '분석 중이에요 0%'; sub.textContent = `예상 약 ${fmtEta(estimate(srcSec, { cap, model, eff: effectiveTarget(target, srcSec) }))}`;
    const t0 = performance.now();
    let lastSub = 0;
    try {
      const st = await makeShort({
        target, cap, fit, style, model,
        onStage: (s) => {
          setBar(s.frac);
          const now = performance.now();
          if (s.stage === 'analyze') {
            status.textContent = `분석 중이에요 ${Math.round((s.part ?? s.frac) * 100)}%`;
            if (now - lastSub > 500 && s.frac > 0.03) {
              lastSub = now;
              const el = (now - t0) / 1000, rem = el / s.frac * (1 - s.frac);
              sub.textContent = `남은 시간 약 ${fmtEta(rem)}`;
            }
          } else if (s.stage === 'pick') { status.textContent = '장면을 고르는 중이에요'; sub.textContent = ''; }
          else if (s.stage === 'load') { status.textContent = `자막 모델 받는 중 ${Math.round((s.loaded && s.total ? s.loaded / s.total : 0) * 100)}%`; sub.textContent = '처음 한 번만 받아요'; }
          else if (s.stage === 'listen') { status.textContent = `자막 만드는 중이에요 ${Math.round((s.part || 0) * 100)}%`; sub.textContent = ''; }
        },
      });
      running = false; done = true;
      prog.classList.add('hidden');
      setBar(1);
      closeBtn.textContent = '닫기'; closeBtn.dataset.tip = '창 닫기';
      showResult([
        h('div', { class: 'cap-done', id: 'hl-done' }, icon('check', 18), h('b', null, `완료: ${fmtDur(st.resultSec)} · 구간 ${st.blocks}개${cap ? ` · 자막 ${st.captions}개` : ''}`)),
        h('div', { class: 'ex-info' }, `${(st.totalMs / 1000).toFixed(1)}초 걸림 · 9:16 · ${fit === 'crop' ? '가운데 크롭' : '흐림 채우기'}`),
        cap && !st.captions && (!st.capReason || st.capReason === 'nospeech') ? h('div', { class: 'warn-note' }, '고른 구간에서 말소리를 못 찾아 자막은 안 넣었어요.') : null,
        cap && st.capReason === 'nosound' ? h('div', { class: 'warn-note' }, '영상에 소리가 없어 자막은 안 넣었어요.') : null,
        cap && st.capReason && !['nospeech', 'nosound'].includes(st.capReason) ? h('div', { class: 'warn-note' }, '자막은 이번에 못 만들었어요. "자동 자막" 메뉴에서 다시 해 볼 수 있어요.') : null,
        h('p', { class: 'note' }, '구간은 보통 클립처럼 끄고·지우고·길이를 바꿀 수 있어요. 마음에 안 들면 되돌리기 한 번으로 원래대로 돌아가요.'),
        h('button', { class: 'pbtn big', id: 'hl-undo', onclick: () => { store.undo(); dlg.remove(); openDlg = null; } }, icon('undo', 16), '원래대로 되돌리기'),
      ]);
    } catch (e) {
      reset();
      if (e.cancelled) { toast('숏폼 만들기를 멈췄어요'); return; }
      console.warn('[숏폼]', e);
      showResult([h('div', { class: 'warn-note', id: 'hl-err' }, e.friendly ? e.message : '숏폼을 만들지 못했어요: ' + String(e.message || e).slice(0, 120))]);
    }
  };
  startBtn.addEventListener('click', start);
  document.body.append(dlg);
  openDlg = dlg;
  if (opt.autoStart) start();
  return { start, el: dlg };
}
