// 미리보기 그림 공급 워커: 영상 풀기를 화면 스레드 밖에서 한다(재생이 안 끊기게)
import { makeFeedCore } from './feedcore.js';
import * as MB from '../vendor/mediabunny.min.mjs';

const core = makeFeedCore(
  (m, transfer) => self.postMessage(m, transfer || []),
  () => Promise.resolve(MB),
);
self.onmessage = (e) => core(e.data);
