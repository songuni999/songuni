/* 직접 그린 선 아이콘(굵기 1.9 통일)과 캐릭터 SVG(모양 13 · 재질 12) */
(function () {
  'use strict';

  var P = {
    menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    micoff: '<path d="M9 9V6a3 3 0 0 1 6 0v5M15 13.2a3 3 0 0 1-5.2-.2M5.5 11a6.5 6.5 0 0 0 11 4.7M18.5 11a6.5 6.5 0 0 1-.4 2.2M12 17.5V21M4 4l16 16"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    hangup: '<path d="M3 13.5c5-5 13-5 18 0l-1.6 3.2-4-1.2-.4-2.6a9 9 0 0 0-6 0l-.4 2.6-4 1.2L3 13.5z"/>',
    send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    speaker: '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10"/>',
    speakeroff: '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4zM16 9.5l5 5M21 9.5l-5 5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5L8 5.5z"/>',
    dice: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 8.5v.01M15.5 8.5v.01M12 12v.01M8.5 15.5v.01M15.5 15.5v.01"/>',
    restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4.5v4h4"/>',
    chat: '<path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5 5-2z"/>',
    box: '<path d="M3 4.5h18V8H3zM4.5 8v10a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8M10 12h4"/>',
    user: '<circle cx="12" cy="8.5" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    chevron: '<path d="M9 5l7 7-7 7"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20.5a2 2 0 0 0 4 0"/>',
    smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5v.5M15 9.5v.5"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 16.8v.2"/>'
  };

  function icon(name, size) {
    var s = size || 22;
    return '<svg class="ic" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (P[name] || '') + '</svg>';
  }

  /* ── 몸통 모양 ── */
  function starPath() {
    var pts = [], i, a, r, d = '';
    for (i = 0; i < 10; i++) {
      a = -Math.PI / 2 + i * Math.PI / 5;
      r = i % 2 ? 27 : 47;
      pts.push([50 + r * Math.cos(a), 55 + r * Math.sin(a)]);
    }
    function mix(p, q, t) { return (p[0] + (q[0] - p[0]) * t).toFixed(1) + ' ' + (p[1] + (q[1] - p[1]) * t).toFixed(1); }
    for (i = 0; i < 10; i++) {
      var p = pts[i], prev = pts[(i + 9) % 10], next = pts[(i + 1) % 10];
      var t = i % 2 ? 0.3 : 0.34;
      d += (i ? 'L' : 'M') + mix(p, prev, t) + 'Q' + p[0].toFixed(1) + ' ' + p[1].toFixed(1) + ' ' + mix(p, next, t);
    }
    return d + 'Z';
  }
  function circle(cx, cy, r) {
    return 'M' + (cx - r).toFixed(1) + ' ' + cy.toFixed(1) + 'a' + r + ' ' + r + ' 0 1 0 ' + (2 * r) + ' 0a' + r + ' ' + r + ' 0 1 0 ' + (-2 * r) + ' 0Z';
  }
  function flowerPath() {
    var d = circle(50, 52, 27), i, a;
    for (i = 0; i < 5; i++) {
      a = -Math.PI / 2 + i * 2 * Math.PI / 5;
      d += circle(50 + 25 * Math.cos(a), 52 + 25 * Math.sin(a), 21);
    }
    return d;
  }

  /* f: 얼굴 중심 x, y, 크기 */
  var SHAPES = [
    { id: 'drop', b: 92, n: '물방울', f: [50, 60, 1], d: 'M50 10C58 10 62 20 70 26C84 36 92 50 92 64C92 82 74 92 50 92C26 92 8 82 8 64C8 50 16 36 30 26C38 20 42 10 50 10Z' },
    { id: 'mochi', b: 90, n: '떡', f: [50, 58, 1], d: 'M50 24C76 24 93 42 93 61C93 80 76 90 50 90C24 90 7 80 7 61C7 42 24 24 50 24Z' },
    { id: 'cloud', b: 88, n: '구름', f: [50, 63, 1], d: 'M28 88C14 88 6 78 6 66C6 55 13 47 23 45C24 30 36 20 50 20C64 20 76 30 77 45C87 47 94 55 94 66C94 78 86 88 72 88Z' },
    { id: 'bean', b: 92, n: '콩', f: [51, 58, 0.92], d: 'M40 10C60 6 82 22 86 46C90 70 76 90 54 92C32 94 14 82 14 62C14 52 21 47 23 39C25 29 27 13 40 10Z' },
    { id: 'star', b: 79, n: '별', f: [50, 58, 0.72], d: starPath() },
    { id: 'toast', b: 90, n: '식빵', f: [50, 62, 1], d: 'M22 90C17 90 14 87 14 82V47C8 43 6 37 6 32C6 20 22 12 50 12C78 12 94 20 94 32C94 37 92 43 86 47V82C86 87 83 90 78 90Z' },
    { id: 'pebble', b: 90, n: '조약돌', f: [52, 59, 1], d: 'M12 58C12 38 32 22 58 24C80 26 94 42 92 62C90 80 72 90 48 90C26 90 12 78 12 58Z' },
    { id: 'mushroom', b: 93, n: '버섯', f: [50, 72, 0.64], d: 'M50 10C78 10 95 28 95 44C95 53 88 57 78 57H73V78C73 87 64 93 50 93C36 93 27 87 27 78V57H22C12 57 5 53 5 44C5 28 22 10 50 10Z',
      x: '<g fill="#fff" opacity=".6"><circle cx="28" cy="36" r="7"/><circle cx="54" cy="26" r="9"/><circle cx="78" cy="40" r="6"/></g>' },
    { id: 'acorn', b: 93, n: '도토리', f: [50, 67, 0.86], d: 'M50 14C72 14 88 24 88 39C88 44 85 47 82 48C81 70 68 86 50 94C32 86 19 70 18 48C15 47 12 44 12 39C12 24 28 14 50 14Z',
      x: '<path d="M50 14C72 14 88 24 88 39C88 44 85 47 82 48H18C15 47 12 44 12 39C12 24 28 14 50 14Z" fill="#3a2a1a" opacity=".2"/>',
      out: '<path d="M50 15V8" fill="none" style="stroke:var(--mc)" stroke-width="6" stroke-linecap="round"/><path d="M50 15V8" fill="none" stroke="#3a2a1a" stroke-opacity=".2" stroke-width="6" stroke-linecap="round"/>' },
    { id: 'egg', b: 92, n: '달걀', f: [50, 61, 1], d: 'M50 8C70 8 86 36 86 60C86 80 70 92 50 92C30 92 14 80 14 60C14 36 30 8 50 8Z' },
    { id: 'heart', b: 89, n: '하트', f: [50, 46, 0.9], d: 'M50 90C30 76 8 60 8 38C8 24 18 14 30 14C39 14 46 19 50 26C54 19 61 14 70 14C82 14 92 24 92 38C92 60 70 76 50 90Z' },
    { id: 'flower', b: 87, n: '꽃', f: [50, 53, 0.8], d: flowerPath() },
    { id: 'peanut', b: 92, n: '땅콩', f: [50, 69, 0.85], d: 'M50 8C66 8 76 20 76 32C76 40 73 44 76 50C82 56 86 64 86 72C86 84 72 92 50 92C28 92 14 84 14 72C14 64 18 56 24 50C27 44 24 40 24 32C24 20 34 8 50 8Z' }
  ];
  var SHAPE_MAP = {};
  SHAPES.forEach(function (s) { SHAPE_MAP[s.id] = s; });

  var MATS = [
    { id: 'basic', n: '기본' }, { id: 'jelly', n: '젤리' }, { id: 'fur', n: '털' }, { id: 'glow', n: '빛' },
    { id: 'clay', n: '점토' }, { id: 'ice', n: '얼음' }, { id: 'gem', n: '보석' }, { id: 'icecream', n: '아이스크림' },
    { id: 'knit', n: '뜨개' }, { id: 'donut', n: '도넛' }, { id: 'metal', n: '금속' }, { id: 'balloon', n: '풍선' }
  ];
  var MAT_MAP = {};
  MATS.forEach(function (m) { MAT_MAP[m.id] = m; });

  function stops(list) {
    return list.map(function (s) {
      return '<stop offset="' + s[0] + '" stop-color="' + s[1] + '" stop-opacity="' + s[2] + '"/>';
    }).join('');
  }
  function sprinkle(x, y, rot, col) {
    return '<rect x="' + (x - 3.5) + '" y="' + (y - 1.4) + '" width="7" height="2.8" rx="1.4" fill="' + col + '" transform="rotate(' + rot + ' ' + x + ' ' + y + ')"/>';
  }
  var SPARK = 'M0 -9Q1 -1 9 0Q1 1 0 9Q-1 1 -9 0Q-1 -1 0 -9Z';

  /* 재질: defs(그라디언트·필터) / pre(몸 뒤) / body(몸) / over(몸 안쪽에 잘려 그려지는 빛·무늬) */
  function material(m, n, sh) {
    var MC = 'style="fill:var(--mc)"';
    function B(attrs) { return '<use href="#gb' + n + '" ' + attrs + '/>'; }
    var r = { defs: '', pre: '', body: B(MC), over: '', op: 1 };
    var hi = '<ellipse cx="34" cy="40" rx="9" ry="5.5" fill="#fff" opacity=".5" transform="rotate(-32 34 40)"/>';

    if (m === 'jelly') {
      r.op = 0.9;
      r.defs = '<radialGradient id="ga' + n + '" cx=".5" cy=".86" r=".5">' + stops([[0, '#fff', 0.5], [1, '#fff', 0]]) + '</radialGradient>' +
        '<radialGradient id="gd' + n + '" cx=".5" cy=".45" r=".62">' + stops([[0.55, '#000', 0], [1, '#000', 0.2]]) + '</radialGradient>';
      r.body = '<g style="filter:saturate(1.75) brightness(.9)">' + B(MC) + '</g>' + B('fill="url(#gd' + n + ')"') + B('fill="url(#ga' + n + ')"');
      r.over = '<path d="M20 40Q26 22 46 20Q52 20 50 25Q34 28 28 42Q24 47 20 40Z" fill="#fff" opacity=".85"/>' +
        '<circle cx="58" cy="23" r="3.4" fill="#fff" opacity=".9"/>' +
        '<path d="M30 82Q50 92 72 80" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="4" stroke-linecap="round"/>';
    } else if (m === 'fur') {
      r.defs = '<filter id="gf' + n + '" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="4"/>' +
        '<feDisplacementMap in="SourceGraphic" scale="11" xChannelSelector="R" yChannelSelector="G"/></filter>' +
        '<pattern id="gp' + n + '" width="9" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(18)">' +
        '<path d="M1 7q1.5-4 4-5" fill="none" stroke="#000" stroke-opacity=".13" stroke-width="1.2" stroke-linecap="round"/>' +
        '<path d="M5 8q1.5-4 4-5" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.2" stroke-linecap="round"/></pattern>' +
        '<radialGradient id="ga' + n + '" cx=".5" cy=".4" r=".7">' + stops([[0.55, '#000', 0], [1, '#000', 0.16]]) + '</radialGradient>';
      r.body = '<g filter="url(#gf' + n + ')">' + B(MC) + B('fill="url(#gp' + n + ')"') + B('fill="url(#ga' + n + ')"') + '</g>';
    } else if (m === 'glow') {
      r.defs = '<filter id="gf' + n + '" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="8"/></filter>' +
        '<radialGradient id="ga' + n + '" cx=".5" cy=".5" r=".55">' + stops([[0, '#fff', 0.95], [0.55, '#fff', 0.45], [1, '#fff', 0]]) + '</radialGradient>';
      r.pre = '<g filter="url(#gf' + n + ')" opacity=".9">' + B(MC) + '</g>';
      r.body += B('fill="url(#ga' + n + ')"');
    } else if (m === 'clay') {
      r.defs = '<filter id="gf' + n + '" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".05" numOctaves="3" seed="7" result="t"/>' +
        '<feDiffuseLighting in="t" surfaceScale="5" diffuseConstant="1.05" lighting-color="#fff" result="l"><feDistantLight azimuth="235" elevation="58"/></feDiffuseLighting>' +
        '<feComposite in="l" in2="SourceGraphic" operator="in" result="lc"/><feBlend in="SourceGraphic" in2="lc" mode="multiply"/></filter>' +
        '<linearGradient id="ga' + n + '" x1="0" y1="0" x2="1" y2="1">' + stops([[0, '#fff', 0.14], [0.5, '#000', 0], [1, '#000', 0.2]]) + '</linearGradient>';
      r.body = '<g filter="url(#gf' + n + ')">' + B(MC) + '</g>' + B('fill="url(#ga' + n + ')"');
      r.over = '<ellipse cx="68" cy="34" rx="7" ry="4" fill="#000" opacity=".07" transform="rotate(24 68 34)"/><ellipse cx="30" cy="80" rx="9" ry="3.5" fill="#000" opacity=".06"/>';
    } else if (m === 'ice') {
      r.defs = '<linearGradient id="ga' + n + '" x1="0" y1="0" x2="1" y2="1">' + stops([[0, '#fff', 0.75], [0.45, '#fff', 0.1], [1, '#1f5fb8', 0.42]]) + '</linearGradient>' +
        '<filter id="gf' + n + '" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="1" seed="3"/>' +
        '<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 2.4 -1.25"/><feComposite in2="SourceGraphic" operator="in"/></filter>';
      r.body += B('fill="#eaf4ff" opacity=".6"') + B('fill="url(#ga' + n + ')"');
      r.over = '<g filter="url(#gf' + n + ')" opacity=".9">' + B('fill="none" stroke="#fff" stroke-width="18"') + '</g>' +
        '<polygon points="0,40 40,0 58,0 12,66" fill="#fff" opacity=".55"/><polygon points="66,0 74,0 30,74 24,72" fill="#fff" opacity=".4"/>' +
        '<polygon points="56,100 100,40 100,62 76,100" fill="#1f5fb8" opacity=".16"/>' +
        '<path d="M50 100L58 78L48 62L62 44M58 78L76 72M48 62L30 58" fill="none" stroke="#fff" stroke-width="1.5" stroke-linejoin="miter"/>' +
        '<path d="' + SPARK + '" transform="translate(70 26)" fill="#fff"/><path d="' + SPARK + '" transform="translate(24 76) scale(.45)" fill="#fff"/>' +
        B('fill="none" stroke="#bcd9ff" stroke-width="3"');
    } else if (m === 'gem') {
      var pts = [[50, -10], [110, 10], [115, 60], [95, 110], [50, 115], [5, 110], [-15, 60], [-10, 10]];
      var sh = [['#fff', 0.42], ['#000', 0.08], ['#fff', 0.16], ['#000', 0.2], ['#000', 0.1], ['#fff', 0.1], ['#000', 0.14], ['#fff', 0.26]];
      var fac = '', i;
      for (i = 0; i < 8; i++) {
        var q = pts[(i + 1) % 8];
        fac += '<polygon points="50,54 ' + pts[i][0] + ',' + pts[i][1] + ' ' + q[0] + ',' + q[1] + '" fill="' + sh[i][0] + '" opacity="' + sh[i][1] + '"/>';
      }
      r.over = fac + '<polygon points="50,30 68,38 74,56 64,74 50,80 36,74 26,56 32,38" fill="#fff" fill-opacity=".2" stroke="#fff" stroke-opacity=".65" stroke-width="1.2" stroke-linejoin="round"/>' +
        '<path d="M32 38L10 20M68 38L90 20M74 56L100 60M26 56L0 60M36 74L20 100M64 74L80 100M50 30V0M50 80V100" stroke="#fff" stroke-opacity=".45" stroke-width="1"/>' +
        '<path d="' + SPARK + '" transform="translate(30 30)" fill="#fff"/><path d="' + SPARK + '" transform="translate(74 24) scale(.5)" fill="#fff"/>';
    } else if (m === 'icecream') {
      r.over = '<path d="M-5 46Q50 30 105 46M-5 64Q50 48 105 64M-5 82Q50 66 105 82" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="7" stroke-linecap="round"/>' +
        '<path d="M-5 54Q50 38 105 54M-5 72Q50 56 105 72M-5 90Q50 74 105 90" fill="none" stroke="#000" stroke-opacity=".06" stroke-width="3"/>' +
        '<path d="M0 0H100V30q-5 9-10 0q-6-6-12 2q-5 12-10 0q-6-8-12 1q-6 13-12 0q-5-7-10 1q-6 10-12 0q-5-7-10 0q-6 8-12-4Z" fill="#6b3f24"/>' +
        '<path d="M22 22Q36 14 52 15" fill="none" stroke="#fff" stroke-opacity=".4" stroke-width="3" stroke-linecap="round"/>';
    } else if (m === 'knit') {
      r.defs = '<pattern id="gp' + n + '" width="8" height="9" patternUnits="userSpaceOnUse">' +
        '<path d="M0 1L4 8L8 1" fill="none" stroke="#000" stroke-opacity=".2" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="M0 -1.4L4 5.6L8 -1.4" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></pattern>' +
        '<radialGradient id="ga' + n + '" cx=".45" cy=".4" r=".7">' + stops([[0.5, '#000', 0], [1, '#000', 0.16]]) + '</radialGradient>';
      r.body += B('fill="url(#gp' + n + ')"') + B('fill="url(#ga' + n + ')"');
      r.over = B('fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="4" stroke-dasharray="3 3.4"');
    } else if (m === 'donut') {
      r.defs = '<linearGradient id="ga' + n + '" x1="0" y1="0" x2="0" y2="1">' + stops([[0.6, '#000', 0], [1, '#7a4a16', 0.3]]) + '</linearGradient>';
      r.body = B('fill="#ecc089"') + B('fill="url(#ga' + n + ')"');
      r.over = '<path d="M0 0H100V70q-6 9-13 1q-7-8-14 2q-7 10-14 0q-7-9-15 1q-7 9-14 0q-7-8-15 1q-8 8-15-3Z" ' + MC + '/>' +
        '<path d="M0 0H100V70q-6 9-13 1q-7-8-14 2q-7 10-14 0q-7-9-15 1q-7 9-14 0q-7-8-15 1q-8 8-15-3Z" fill="none" stroke="#000" stroke-opacity=".08" stroke-width="2"/>' +
        '<path d="M22 36Q32 20 50 18" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="4" stroke-linecap="round"/>' +
        sprinkle(64, 24, 30, '#ff7a9a') + sprinkle(80, 40, -40, '#fff') + sprinkle(18, 52, 70, '#6ab7ff') + sprinkle(40, 30, -20, '#ffd84d') +
        sprinkle(84, 60, 15, '#8a6cff') + sprinkle(14, 36, -55, '#fff') + sprinkle(52, 40, 60, '#ff7a9a') + sprinkle(70, 12, -10, '#6ab7ff');
    } else if (m === 'metal') {
      r.defs = '<linearGradient id="ga' + n + '" x1="0" y1="0" x2="0" y2="1">' +
        stops([[0, '#fff', 0.95], [0.2, '#fff', 0.2], [0.46, '#101828', 0.5], [0.5, '#fff', 0.75], [0.62, '#fff', 0.1], [0.86, '#101828', 0.42], [1, '#fff', 0.3]]) + '</linearGradient>';
      r.body += B('fill="#7d8798" opacity=".5"') + B('fill="url(#ga' + n + ')"');
      r.over = '<polygon points="20,14 28,12 21,74 15,76" fill="#fff" opacity=".75"/><polygon points="80,30 84,30 82,84 78,86" fill="#fff" opacity=".3"/>' +
        B('fill="none" stroke="#101828" stroke-opacity=".3" stroke-width="2"');
    } else if (m === 'balloon') {
      r.defs = '<radialGradient id="ga' + n + '" cx=".34" cy=".3" r=".85">' + stops([[0, '#fff', 0.55], [0.5, '#fff', 0], [1, '#000', 0.24]]) + '</radialGradient>';
      r.pre = '<polygon points="46,89 54,89 57,99 43,99" transform="translate(0 ' + (sh.b - 91) + ')" ' + MC + ' stroke="#000" stroke-opacity=".12" stroke-width="1"/>';
      r.body += B('fill="url(#ga' + n + ')"');
      r.over = '<ellipse cx="32" cy="34" rx="9" ry="16" fill="#fff" opacity=".9" transform="rotate(30 32 34)"/><circle cx="72" cy="78" r="4.5" fill="#fff" opacity=".4"/>';
    } else {
      r.over = hi;
    }
    return r;
  }

  var uid = 0;
  /* spec: 색 문자열 또는 { shape, mat, color, noface }. color 를 비우면 바깥의 --mc 를 따라가요. */
  function mascot(spec, size, state) {
    if (typeof spec === 'string') spec = { color: spec };
    var sh = SHAPE_MAP[spec.shape] || SHAPES[0];
    var L = material(MAT_MAP[spec.mat] ? spec.mat : 'basic', ++uid, sh);
    var n = uid, s = size || 40, f = sh.f;
    var style = 'width:' + s + 'px;height:' + s + 'px;--bd:-' + (Math.random() * 2.4).toFixed(2) + 's;--td:-' + (Math.random() * 7).toFixed(2) + 's' +
      (spec.color ? ';--mc:' + spec.color : '');
    var face = spec.noface ? '' :
      '<g transform="translate(' + f[0] + ' ' + f[1] + ') scale(' + f[2] + ')">' +
      '<g class="m-eyes"><ellipse cx="-12" cy="0" rx="4.4" ry="6"/><ellipse cx="12" cy="0" rx="4.4" ry="6"/></g>' +
      '<ellipse cx="-24" cy="11" rx="6" ry="3.6" style="fill:var(--cheek,#ff8fa3)" opacity=".8"/><ellipse cx="24" cy="11" rx="6" ry="3.6" style="fill:var(--cheek,#ff8fa3)" opacity=".8"/>' +
      '<path class="m-mouth" d="M-4 10q4 3.6 8 0" fill="none" stroke="#1c1c1e" stroke-width="2.4" stroke-linecap="round"/>' +
      '<ellipse class="m-talk" cx="0" cy="12" rx="4.2" ry="4" fill="#1c1c1e"/></g>';
    return '<span class="mascot' + (state ? ' is-' + state : '') + '" style="' + style + '">' +
      '<svg viewBox="0 0 100 100" aria-hidden="true"><defs><path id="gb' + n + '" d="' + sh.d + '"/>' +
      '<clipPath id="gc' + n + '"><use href="#gb' + n + '"/></clipPath>' + L.defs + '</defs>' +
      '<g class="m-body">' + L.pre + '<g' + (L.op < 1 ? ' opacity="' + L.op + '"' : '') + '>' + L.body +
      '<g clip-path="url(#gc' + n + ')">' + L.over + (sh.x || '') + '</g></g>' + (sh.out || '') + face + '</g>' +
      '<g class="m-dots"><circle cx="72" cy="14" r="3.6"/><circle cx="83" cy="9" r="3.6"/><circle cx="94" cy="14" r="3.6"/></g>' +
      '<g class="m-zz" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M70 22h9l-9 10h9"/><path d="M84 6h7l-7 8h7"/></g>' +
      '<g class="m-phone"><circle cx="80" cy="78" r="17" style="fill:var(--btn,#111)"/>' +
      '<g transform="translate(69.5 67.5) scale(.875)" fill="none" style="stroke:var(--btn-t,#fff)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' + P.phone + '</g></g>' +
      '</svg></span>';
  }

  /* 파스텔 유지: 채도·밝기는 고정하고 색상만 바꿔요 */
  function hueColor(h) { return 'hsl(' + (Math.round(Number(h)) % 360) + ' 72% 79%)'; }

  var statusIcons =
    '<svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>' +
    '<svg width="27" height="13" viewBox="0 0 27 13" aria-hidden="true"><rect x=".7" y=".7" width="22.6" height="11.6" rx="3.6" fill="none" stroke="currentColor" stroke-opacity=".4" stroke-width="1.2"/><rect x="2.4" y="2.4" width="19.2" height="8.2" rx="2.2"/><rect x="24.6" y="4.2" width="2" height="4.6" rx="1" opacity=".45"/></svg>';

  window.GuniUI = { icon: icon, mascot: mascot, statusIcons: statusIcons, SHAPES: SHAPES, MATS: MATS, hueColor: hueColor };
})();
