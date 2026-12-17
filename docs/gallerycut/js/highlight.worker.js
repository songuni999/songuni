// "숏폼 만들기" 분석 워커: 영상 그림·소리 살펴보기를 화면 스레드 밖에서 한다(화면이 멈추지 않게)
import { makeHighlightCore } from './highlightcore.js';
import * as MB from '../vendor/mediabunny.min.mjs';

const core = makeHighlightCore(
  (m, transfer) => self.postMessage(m, transfer || []),
  () => Promise.resolve(MB),
);
self.postMessage({ type: 'hello', canvas: typeof OffscreenCanvas !== 'undefined', vd: typeof VideoDecoder !== 'undefined', ad: typeof AudioDecoder !== 'undefined' });
self.onmessage = (e) => { core(e.data); };
