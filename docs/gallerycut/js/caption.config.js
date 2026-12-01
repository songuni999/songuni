// 자동 자막 설정은 이 파일 한 곳에 모은다.
// - 경로는 모두 이 파일(js/) 기준 상대경로다. 앱 껍데기(Capacitor 등)에 넣어도 그대로 돈다.
// - 모델을 앱 안에 같이 넣으려면: models/onnx-community/whisper-base/ 처럼 받아 두고
//   localModels: true, remoteModels: false 로 바꾼다(아래 localModelPath 기준).
// - 모델을 다른 서버에서 받으려면 remoteHost 만 바꾼다(huggingface.co 와 같은 폴더 구조여야 함).
export const CAPTION_CONFIG = {
  // 라이브러리(transformers.js 3.8.1)와 ONNX 런타임 wasm이 있는 폴더
  libPath: '../vendor/transformers/transformers.min.js',
  wasmPath: '../vendor/transformers/',

  // 모델 받는 곳. 외부로 나가는 요청은 이것뿐이다(소리·영상은 기기 밖으로 안 나감)
  remoteModels: true,
  remoteHost: 'https://huggingface.co/',
  remotePathTemplate: '{model}/resolve/{revision}/',
  revision: 'main',
  // 앱 안에 모델을 넣을 때 쓰는 폴더(기본은 꺼 둠: 켜 두면 없는 파일을 먼저 찾느라 404가 난다)
  localModels: false,
  localModelPath: '../models/',
  // 두 번째부터는 브라우저 캐시(Cache Storage 'transformers-cache')에서 꺼낸다
  useBrowserCache: true,

  language: 'korean',
  task: 'transcribe',
  chunkSec: 30,   // Whisper 한 번에 듣는 길이
  strideSec: 5,   // 앞뒤 겹치는 길이(경계에서 말이 잘리지 않게)

  // WASM이 기본. WebGPU는 되는 기기에서만 쓰는 덤(안 되면 바로 WASM으로 다시 한다)
  // dtype: WASM은 q8(가장 작고 CPU에서 빠름). WebGPU는 q8 연산을 못 해서 인코더 fp16/fp32 + 디코더 q4.
  models: {
    fast: {
      id: 'onnx-community/whisper-base',
      name: '빠르게',
      wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
      // 직접 잰 값(PC 크롬 계열·WASM 1스레드, 22초 한국어 영상): 받는 양 79.7MB, 인식 8.8초, 메모리 최고 약 0.68GB
      sizeMB: { wasm: 76, webgpu: 206 },
      note: '작고 빨라요. 폰 기본',
    },
    accurate: {
      id: 'onnx-community/whisper-small',
      name: '정확하게',
      wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      webgpu: { encoder_model: 'fp16', decoder_model_merged: 'q4' },
      // 직접 잰 값: 받는 양 251.8MB, 인식 25.7초, 메모리 최고 약 1.25GB
      sizeMB: { wasm: 240, webgpu: 410 },
      note: '더 정확해요. PC 기본',
    },
  },
  // 소리 1초당 인식에 걸린 시간(초). 화면 안내용 기본값(그 기기에서 한 번 돌리면 실제 잰 값으로 바뀜)
  measured: { fast: 0.4, accurate: 1.2 },

  // 'wasm'이 기본(iOS WKWebView·안드로이드 WebView에서도 됨). 'auto'로 바꾸면 WebGPU가 되는 곳에서 먼저 써 보고
  // 실패하면 WASM으로 다시 한다. WebGPU용 파일은 따로 받아야 해서(base 206MB) 기본은 꺼 둔다.
  device: 'wasm',

  // ONNX 세션 설정(메모리 아끼기). 폰 메모리를 생각해 메모리 풀(arena)을 끈다
  sessionOptions: { enableCpuMemArena: false, enableMemPattern: false },

  maxLineChars: 16,  // 한 줄이 이보다 길면 자연스러운 곳에서 나눈다
  maxLineCharsPortrait: 12, // 세로 영상(9:16 등)은 화면이 좁아 더 짧게 나눈다
  captionY: 0.8,     // 화면 아래쪽 자막 자리(0=맨 위, 1=맨 아래)
  minClipSec: 0.6,
  maxAudioSec: 60 * 60, // 한 번에 1시간까지
};
