/* 화면 설정(다크 모드 · 글자 크기). 첫 그림이 그려지기 전에 적용하려고 head 에서 불러요. */
(function () {
  'use strict';
  var root = document.documentElement;
  var q = new URLSearchParams(location.search);
  var SCALE = { sm: 0.9, md: 1, lg: 1.12, xl: 1.25 };
  var ORDER = ['sm', 'md', 'lg', 'xl'];
  var K_THEME = 'guni.theme', K_FONT = 'guni.font';

  function read(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function write(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }

  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var mode = /^(dark|light)$/.test(q.get('theme') || '') ? q.get('theme')
    : /^(dark|light|system)$/.test(read(K_THEME) || '') ? read(K_THEME) : 'light';
  var font = SCALE[q.get('font')] ? q.get('font') : SCALE[read(K_FONT)] ? read(K_FONT) : 'md';
  var temp = null; // 자동 재생이 잠깐 덮어쓰는 테마(저장하지 않아요)

  function isDark() {
    var m = temp || mode;
    return m === 'dark' || (m === 'system' && !!mq && mq.matches);
  }
  function apply() {
    root.setAttribute('data-theme', isDark() ? 'dark' : 'light');
    root.style.setProperty('--fs', String(SCALE[font]));
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark() ? '#131316' : '#ffffff');
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  apply();

  window.GuniPrefs = {
    ORDER: ORDER,
    mode: function () { return mode; },
    font: function () { return font; },
    isDark: isDark,
    setMode: function (m, persist) {
      if (!/^(dark|light|system)$/.test(m)) return;
      mode = m;
      if (persist) write(K_THEME, m);
      apply();
    },
    setFont: function (f, persist) {
      if (!SCALE[f]) return;
      font = f;
      if (persist) write(K_FONT, f);
      apply();
    },
    setTemp: function (m) { temp = m; apply(); },
    forget: function () {
      try { window.localStorage.removeItem(K_THEME); window.localStorage.removeItem(K_FONT); } catch (e) {}
      mode = 'light';
      font = 'md';
      apply();
    }
  };
})();
