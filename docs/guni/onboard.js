/* 첫 실행 · 가입 · 캐릭터 고르기 · 음성 통화. 전부 시연이라 입력값은 어디에도 보내지 않아요. */
(function () {
  'use strict';

  var A = window.GuniApp, U = window.GuniUI;
  var el = A.el, icon = U.icon, mascot = U.mascot;
  var wait = A.wait, every = A.every, quiet = A.quiet, go = A.go, show = A.show, toast = A.toast;

  var DEMO_CODE = '123456'; // 시연용 인증번호(실제 문자는 보내지 않아요)
  var VOICES = [
    { n: '맑음', pitch: 1.5, rate: 1.05 },
    { n: '포근', pitch: 1.2, rate: 0.9 },
    { n: '차분', pitch: 0.75, rate: 0.9 },
    { n: '씩씩', pitch: 1, rate: 1.2 }
  ];
  var canSpeak = 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

  function speak(text, v) {
    if (!canSpeak || A.auto()) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try {
      window.speechSynthesis.cancel();
      var u = new window.SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR';
      u.pitch = v.pitch;
      u.rate = v.rate;
      var ko = window.speechSynthesis.getVoices().filter(function (x) { return /^ko/i.test(x.lang); })[0];
      if (ko) u.voice = ko;
      window.speechSynthesis.speak(u);
    } catch (e) { /* 소리가 안 나도 화면은 그대로 써요 */ }
  }
  function hush() { if (canSpeak) { try { window.speechSynthesis.cancel(); } catch (e) {} } }

  /* 버튼: 살짝 눌렸다 튀어나오고, 되는 기기에서는 짧게 진동 */
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!b || b.disabled) return;
    if (e.isTrusted && navigator.vibrate) { try { navigator.vibrate(8); } catch (err) {} }
    if (b.matches('.cta,.btn,.round-btn,.vbtn')) {
      b.classList.remove('pop');
      void b.offsetWidth;
      b.classList.add('pop');
    }
  });

  /* ── 스플래시 ── */
  A.ROUTES.splash = function (t, arg) {
    var g = A.who('guni');
    var root = el('section', 'splash',
      '<div class="sp-mid"><div class="sp-char">' + mascot(g.spec, 124) + '</div></div><p class="sp-name">구니</p>');
    show(root, '');
    return wait(1900, t).then(function () {
      if (A.auto()) return { pause: 0 };
      return go((arg && arg.next) || 'signup');
    });
  };

  /* ── 가입 ── */
  var PITCH = ['지출을 줄여 줘요 💰', '전화를 대신 걸어 줘요 📞', '약속을 잡아 줘요 🤝', '필요한 걸 대신 주문해 줘요 🛒', '예약도 알아서 챙겨 줘요 🗓️'];
  var FRIENDS = [
    [{ shape: 'cloud', color: '#cfc4fb' }, 46], [{ shape: 'star', color: '#ffe08a' }, 60],
    [{ shape: 'drop', color: '#8fe3c0' }, 88], [{ shape: 'mochi', color: '#ffc9a8' }, 60], [{ shape: 'egg', color: '#9cc7ff' }, 46]
  ];

  A.ROUTES.signup = function (t) {
    var root = el('section', 'signup',
      '<header class="su-head"><button class="round-btn" type="button" data-act="back" aria-label="뒤로" hidden>' + icon('back') + '</button></header>' +
      '<div class="su-clip"><div class="su-track">' +

      '<div class="su-step">' +
      '<div class="su-hero"><div class="su-friends">' + FRIENDS.map(function (f) { return mascot(f[0], f[1]); }).join('') + '</div>' +
      '<h1 class="su-title">나만의 AI 비서, 구니</h1><div class="su-rot" aria-live="off"></div></div>' +
      '<div class="su-foot"><button class="cta" type="button" data-act="start">바로 시작하기</button>' +
      '<button class="su-link" type="button" data-act="phone">휴대폰 번호로 시작하기</button>' +
      '<p class="su-tiny">시연용 화면이에요. 입력한 내용은 어디에도 보내지 않아요.</p></div></div>' +

      '<div class="su-step"><div class="su-form"><h2 class="su-h">휴대폰 번호를 알려 주세요</h2>' +
      '<p class="su-sub">시연이라 실제 문자는 보내지 않아요.</p>' +
      '<input class="su-input" data-f="phone" type="tel" inputmode="numeric" maxlength="13" placeholder="010-0000-0000" autocomplete="off" aria-label="휴대폰 번호"></div>' +
      '<div class="su-foot"><button class="cta" type="button" data-act="sendcode" disabled>인증번호 받기</button></div></div>' +

      '<div class="su-step"><div class="su-form"><h2 class="su-h">인증번호 여섯 자리를 입력해 주세요</h2>' +
      '<p class="su-sub">시연용 인증번호는 ' + DEMO_CODE + '이에요.</p>' +
      '<div class="code">' + new Array(7).join('<input type="text" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="인증번호 한 자리">') + '</div>' +
      '<p class="su-err" role="alert"></p></div>' +
      '<div class="su-foot"><button class="su-link" type="button" data-act="resend">인증번호 다시 받기</button></div></div>' +

      '<div class="su-step"><div class="su-form"><h2 class="su-h">어떻게 불러 드릴까요?</h2>' +
      '<p class="su-sub">이름은 이 기기에만 저장돼요.</p>' +
      '<input class="su-input" data-f="name" type="text" maxlength="10" placeholder="이름 또는 별명" autocomplete="off" aria-label="이름 또는 별명"></div>' +
      '<div class="su-foot"><button class="cta" type="button" data-act="done" disabled>다음</button></div></div>' +

      '</div></div>');

    var track = root.querySelector('.su-track');
    var steps = root.querySelectorAll('.su-step');
    var back = root.querySelector('[data-act="back"]');
    var rot = root.querySelector('.su-rot');
    var phoneIn = root.querySelector('[data-f="phone"]');
    var nameIn = root.querySelector('[data-f="name"]');
    var sendBtn = root.querySelector('[data-act="sendcode"]');
    var doneBtn = root.querySelector('[data-act="done"]');
    var codeBox = root.querySelector('.code');
    var cells = codeBox.querySelectorAll('input');
    var err = root.querySelector('.su-err');
    var step = 0, typed = false, fillRun = 0;

    function setStep(i) {
      step = i;
      track.style.transform = 'translateX(' + (-100 * i) + '%)';
      back.hidden = i === 0;
      Array.prototype.forEach.call(steps, function (s, k) { s.inert = k !== i; });
      var target = i === 1 ? phoneIn : i === 2 ? cells[0] : i === 3 ? nameIn : null;
      if (target && !A.auto()) setTimeout(function () { if (step === i) target.focus({ preventScroll: true }); }, 360);
      if (i === 2) startCode();
    }

    /* 3초마다 바뀌는 한 줄 */
    var pi = 0;
    function rotate() {
      var old = rot.firstElementChild;
      var line = el('span', 'su-line');
      line.textContent = PITCH[pi % PITCH.length];
      pi += 1;
      if (old) {
        old.classList.add('out');
        setTimeout(function () { old.remove(); }, 420);
      }
      rot.appendChild(line);
    }
    rotate();
    every(3000, rotate);

    /* 번호: 화면에만 있고 저장·전송하지 않아요 */
    function phoneDigits() { return phoneIn.value.replace(/\D/g, '').slice(0, 11); }
    function formatPhone() {
      var d = phoneDigits();
      var out = d;
      if (d.length > 7) out = d.slice(0, 3) + '-' + d.slice(3, d.length === 10 ? 6 : 7) + '-' + d.slice(d.length === 10 ? 6 : 7);
      else if (d.length > 3) out = d.slice(0, 3) + '-' + d.slice(3);
      phoneIn.value = out;
      sendBtn.disabled = !/^01\d{8,9}$/.test(d);
    }
    phoneIn.addEventListener('input', formatPhone);
    phoneIn.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !sendBtn.disabled) sendBtn.click(); });
    sendBtn.addEventListener('click', function () { setStep(2); });

    /* 인증번호 여섯 칸 */
    function clearCode() {
      Array.prototype.forEach.call(cells, function (c) { c.value = ''; });
      codeBox.classList.remove('ok', 'bad', 'shake');
    }
    function startCode() {
      clearCode();
      err.textContent = '';
      typed = false;
      var run = ++fillRun;
      // 1.5초 뒤 시연용 번호가 저절로 채워지는 연출(먼저 입력을 시작하면 하지 않아요)
      quiet(wait(1500, t).then(function () {
        function put(i) {
          if (run !== fillRun || typed || step !== 2) return;
          if (i >= 6) { check(); return; }
          cells[i].value = DEMO_CODE.charAt(i);
          return wait(110, t).then(function () { return put(i + 1); });
        }
        return put(0);
      }));
    }
    function check() {
      var v = Array.prototype.map.call(cells, function (c) { return c.value; }).join('');
      if (v.length < 6) return;
      if (v === DEMO_CODE) {
        err.textContent = '';
        codeBox.classList.add('ok');
        quiet(wait(650, t).then(function () { if (step === 2) setStep(3); }));
      } else {
        codeBox.classList.add('bad', 'shake');
        err.textContent = '인증번호가 맞지 않아요. 다시 입력해 주세요.';
        setTimeout(function () { codeBox.classList.remove('shake'); }, 450);
      }
    }
    Array.prototype.forEach.call(cells, function (c, i) {
      c.addEventListener('input', function () {
        typed = true;
        var cur = c, idx = i;
        if (codeBox.classList.contains('bad')) { // 틀린 뒤 다시 누르면 첫 칸부터 새로
          var keep = c.value;
          clearCode();
          err.textContent = '';
          cur = cells[0];
          idx = 0;
          cur.value = keep;
        }
        cur.value = cur.value.replace(/\D/g, '').slice(-1);
        if (cur.value && idx < 5) cells[idx + 1].focus();
        else if (cur !== c) cur.focus();
        check();
      });
      c.addEventListener('keydown', function (e) {
        if (e.key === 'Backspace' && !cells[i].value && i > 0) {
          typed = true;
          cells[i - 1].value = '';
          cells[i - 1].focus();
          e.preventDefault();
        }
      });
      c.addEventListener('paste', function (e) {
        e.preventDefault();
        var text = (e.clipboardData || window.clipboardData).getData('text') || '';
        var d = text.replace(/\D/g, '').slice(0, 6);
        if (!d) return;
        typed = true;
        clearCode();
        err.textContent = '';
        Array.prototype.forEach.call(cells, function (x, k) { x.value = d.charAt(k) || ''; });
        cells[Math.min(d.length, 5)].focus();
        check();
      });
    });
    root.querySelector('[data-act="resend"]').addEventListener('click', function () {
      toast('시연이라 문자는 가지 않아요. ' + DEMO_CODE + '을 넣어 주세요');
      startCode();
      cells[0].focus();
    });

    /* 이름: 이것만 이 기기에 저장해요 */
    nameIn.addEventListener('input', function () { doneBtn.disabled = !nameIn.value.trim(); });
    nameIn.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !doneBtn.disabled) doneBtn.click(); });
    doneBtn.addEventListener('click', function () {
      A.store.set(A.KEY_USER, nameIn.value.trim().slice(0, 10));
      go('pick');
    });

    root.querySelector('[data-act="start"]').addEventListener('click', function () { go('pick'); });
    root.querySelector('[data-act="phone"]').addEventListener('click', function () { setStep(1); });
    back.addEventListener('click', function () { fillRun += 1; setStep(Math.max(0, step - 1)); });

    setStep(0);
    show(root, '');
    if (!A.auto()) return;

    // 자동 재생: 한 줄이 바뀌는 걸 보여 주고 번호 → 인증 → 이름
    function typeInto(input, text, i) {
      if (i > text.length) return Promise.resolve();
      input.value = text.slice(0, i);
      input.dispatchEvent(new Event('input'));
      return wait(120, t).then(function () { return typeInto(input, text, i + 1); });
    }
    return wait(6800, t).then(function () {
      setStep(1);
      return wait(900, t);
    }).then(function () {
      return typeInto(phoneIn, '01012345678', 1);
    }).then(function () {
      return wait(700, t);
    }).then(function () {
      setStep(2);
      return wait(3600, t);
    }).then(function () {
      return typeInto(nameIn, '하늘', 1);
    }).then(function () {
      return wait(1300, t);
    }).then(function () { return { pause: 300 }; });
  };

  /* ── 캐릭터 고르기 ── */
  A.ROUTES.pick = function (t) {
    var saved = A.getProfile();
    var st = saved ? { shape: saved.shape, hue: saved.hue, mat: saved.mat, name: saved.name, voice: saved.voice }
      : { shape: 'drop', hue: 155, mat: 'basic', name: '구니', voice: 0 };
    var big = A.view.clientHeight < 700 ? 108 : 148;

    var root = el('section', 'pick',
      '<header class="pk-head"><button class="round-btn" type="button" data-act="back" aria-label="뒤로">' + icon('back') + '</button>' +
      '<h1 class="pk-title"></h1>' +
      '<button class="round-btn" type="button" data-act="dice" aria-label="무작위로 고르기">' + icon('dice') + '</button></header>' +
      '<div class="pk-stage"><div class="pk-big"></div></div>' +
      '<div class="pk-body scroll">' +
      '<div class="pk-sec"><span class="pk-label">모양</span><div class="pk-row" data-row="shape"></div></div>' +
      '<div class="pk-sec pad"><span class="pk-label">색</span><input class="hue" type="range" min="0" max="359" step="1" aria-label="몸 색"></div>' +
      '<div class="pk-sec"><span class="pk-label">재질</span><div class="pk-row" data-row="mat"></div></div>' +
      '<div class="pk-sec pad"><span class="pk-label">이름</span><input class="pk-name" type="text" maxlength="8" autocomplete="off" aria-label="비서 이름"></div>' +
      '<div class="pk-sec"><span class="pk-label">목소리</span><div class="pk-row" data-row="voice"></div>' +
      '<p class="pk-hint" hidden>이 브라우저에서는 미리 듣기가 안 돼요. 고르는 건 그대로 할 수 있어요.</p></div>' +
      '</div>' +
      '<div class="pk-cta"><button class="cta" type="button" data-act="ok">이 친구로 할게요</button></div>');

    var bigBox = root.querySelector('.pk-big');
    var hue = root.querySelector('.hue');
    var nameIn = root.querySelector('.pk-name');
    var cta = root.querySelector('.pk-cta');
    var rows = {
      shape: root.querySelector('[data-row="shape"]'),
      mat: root.querySelector('[data-row="mat"]'),
      voice: root.querySelector('[data-row="voice"]')
    };
    var user = A.userName();
    root.querySelector('.pk-title').textContent = user ? user + '님과 함께할 친구를 골라 주세요' : '함께할 친구를 골라 주세요';
    nameIn.value = st.name;
    hue.value = st.hue;

    function paintColor() { root.style.setProperty('--mc', U.hueColor(st.hue)); }
    function paintBig(bounce) {
      bigBox.innerHTML = mascot({ shape: st.shape, mat: st.mat }, big);
      if (bounce) {
        bigBox.classList.remove('boing');
        void bigBox.offsetWidth;
        bigBox.classList.add('boing');
      }
    }
    function mark(row, id) {
      Array.prototype.forEach.call(rows[row].children, function (b) {
        var on = b.dataset.id === String(id);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        if (on && b.scrollIntoView && !A.reduceMotion) {
          rows[row].scrollTo({ left: b.offsetLeft - rows[row].clientWidth / 2 + b.offsetWidth / 2, behavior: 'smooth' });
        }
      });
    }
    function reveal() { cta.classList.add('show'); }

    U.SHAPES.forEach(function (s) {
      var b = el('button', 'shape-btn', mascot({ shape: s.id }, 34));
      b.type = 'button';
      b.dataset.id = s.id;
      b.setAttribute('aria-label', s.n + ' 모양');
      b.addEventListener('click', function () { st.shape = s.id; mark('shape', s.id); paintBig(true); reveal(); });
      rows.shape.appendChild(b);
    });
    U.MATS.forEach(function (m) {
      var b = el('button', 'chip-pick', mascot({ shape: 'egg', mat: m.id, noface: true }, 24));
      var sp = el('span');
      sp.textContent = m.n;
      b.appendChild(sp);
      b.type = 'button';
      b.dataset.id = m.id;
      b.addEventListener('click', function () { st.mat = m.id; mark('mat', m.id); paintBig(true); reveal(); });
      rows.mat.appendChild(b);
    });
    VOICES.forEach(function (v, i) {
      var b = el('button', 'chip-pick voice-btn' + (canSpeak ? '' : ' dim'), '<span class="play">' + icon('play', 13) + '</span>');
      var sp = el('span');
      sp.textContent = v.n;
      b.appendChild(sp);
      b.type = 'button';
      b.dataset.id = String(i);
      b.setAttribute('aria-label', v.n + ' 목소리 미리 듣기');
      b.addEventListener('click', function () {
        st.voice = i;
        mark('voice', i);
        reveal();
        speak('안녕하세요! 오늘도 잘 부탁드려요.', v);
      });
      rows.voice.appendChild(b);
    });
    if (!canSpeak) root.querySelector('.pk-hint').hidden = false;

    hue.addEventListener('input', function () { st.hue = Number(hue.value); paintColor(); reveal(); });
    nameIn.addEventListener('input', reveal);
    function roll() {
      st.shape = U.SHAPES[Math.floor(Math.random() * U.SHAPES.length)].id;
      st.mat = U.MATS[Math.floor(Math.random() * U.MATS.length)].id;
      st.hue = Math.floor(Math.random() * 360);
      hue.value = st.hue;
      paintColor();
      mark('shape', st.shape);
      mark('mat', st.mat);
      paintBig(true);
      reveal();
    }
    root.querySelector('[data-act="dice"]').addEventListener('click', roll);
    root.querySelector('[data-act="back"]').addEventListener('click', function () {
      hush();
      A.back(A.getProfile() ? 'me' : 'signup');
    });

    function fly() {
      var src = bigBox.querySelector('.mascot');
      if (!src || A.reduceMotion || !src.animate) return;
      var pr = A.phone.getBoundingClientRect(), r = src.getBoundingClientRect();
      var k = pr.width / A.phone.offsetWidth || 1;
      var w = r.width / k, left = (r.left - pr.left) / k, top = (r.top - pr.top) / k;
      var f = el('div', 'flyer', mascot({ shape: st.shape, mat: st.mat, color: U.hueColor(st.hue) }, w));
      f.style.left = left + 'px';
      f.style.top = top + 'px';
      A.phone.appendChild(f);
      var dx = A.phone.offsetWidth / 2 - (left + w / 2), dy = 76 - (top + w / 2);
      var an = f.animate([
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + (40 / w) + ')', opacity: 1, offset: 0.85 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + (40 / w) + ')', opacity: 0 }
      ], { duration: 680, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'forwards' });
      an.onfinish = function () { f.remove(); };
      setTimeout(function () { f.remove(); }, 1200);
    }
    function choose() {
      hush();
      st.name = nameIn.value.trim().slice(0, 8) || '구니';
      A.setProfile(st, !A.auto()); // 자동 재생 중에는 저장하지 않고 이번 재생에만 써요
      fly();
    }
    root.querySelector('[data-act="ok"]').addEventListener('click', function () { choose(); go('call'); });

    paintColor();
    paintBig(false);
    mark('shape', st.shape);
    mark('mat', st.mat);
    mark('voice', st.voice);
    show(root, '');

    if (!A.auto()) {
      quiet(wait(2500, t).then(reveal)); // 그대로 두고 싶은 분도 넘어갈 수 있게
      return;
    }
    // 자동 재생: 주사위 세 번 → 모양·색·재질을 하나씩 골라 마무리
    function slideHue(to) {
      var from = st.hue, i = 0;
      function stepHue() {
        i += 1;
        st.hue = Math.round(from + (to - from) * i / 14);
        hue.value = st.hue;
        paintColor();
        return i >= 14 ? Promise.resolve() : wait(45, t).then(stepHue);
      }
      return stepHue();
    }
    return wait(1300, t).then(function () { roll(); return wait(1100, t); })
      .then(function () { roll(); return wait(1100, t); })
      .then(function () { roll(); return wait(1300, t); })
      .then(function () { st.shape = 'cloud'; mark('shape', 'cloud'); paintBig(true); return wait(900, t); })
      .then(function () { return slideHue(338); })
      .then(function () { return wait(600, t); })
      .then(function () { st.mat = 'jelly'; mark('mat', 'jelly'); paintBig(true); reveal(); return wait(1700, t); })
      .then(function () { choose(); return wait(150, t); })
      .then(function () { return { pause: 0 }; });
  };

  /* ── 재질 12종 모음(확인용: ?s=mats) ── */
  A.ROUTES.mats = function () {
    var root = el('section', 'matsg', '<h1 class="page-title">재질 12종</h1><div class="scroll"><div class="mat-grid"></div></div>');
    var grid = root.querySelector('.mat-grid');
    var q = new URLSearchParams(location.search);
    var shape = q.get('shape') || 'drop';
    var h = Number(q.get('hue'));
    U.MATS.forEach(function (m) {
      var c = el('div', 'mat-cell', mascot({ shape: shape, mat: m.id, color: U.hueColor(h >= 0 && h < 360 && q.get('hue') ? h : 155) }, 86));
      var p = el('span');
      p.textContent = m.n;
      c.appendChild(p);
      grid.appendChild(c);
    });
    show(root, '');
  };

  /* ── 음성 통화 ── */
  var SCRIPT = [
    ['g', ['안녕하세요! 편하게 말씀해 주세요.']],
    ['u', 2600],
    ['g', ['이번 주 금요일 저녁, 네 분 자리요?', '회사 근처 한식당으로 7시쯤 찾아볼게요.']],
    ['u', 2400],
    ['g', ['네, 주차되는 곳으로 고를게요.', '예약하기 전에 먼저 보여 드릴게요.']],
    ['u', 1900],
    ['g', ['좋아요. 찾는 대로 대화창에 남겨 둘게요.']]
  ];
  var SUMMARY = '통화 내용을 정리했어요. 금요일 저녁 7시, 네 분, 회사 근처 주차되는 한식당으로 찾아볼게요. 예약하기 전에 먼저 보여 드릴게요.';
  var SUMMARY_SHORT = '통화가 금방 끝났네요. 못다 한 이야기는 여기에 적어 주셔도 돼요.';

  A.hooks.cleanup.push(function () {
    hush();
    Array.prototype.forEach.call(A.phone.querySelectorAll('.voice'), function (v) { v.remove(); });
  });

  function openVoice(ch, autoEnd) {
    if (A.phone.querySelector('.voice')) return Promise.resolve();
    var t = A.token();
    var c = ch.who;
    var size = A.view.clientHeight < 700 ? 112 : 150;
    var v = el('div', 'voice',
      '<div class="v-top"><span class="v-kind">음성 통화</span><b class="v-name"></b><span class="v-time">0:00</span></div>' +
      '<div class="v-mid"><div class="v-rings"><i></i><i></i><i></i></div><div class="v-char">' + mascot(c.spec, size, 'listening') + '</div></div>' +
      '<div class="v-cap"><p class="v-status"></p><div class="v-lines" aria-live="polite"></div></div>' +
      '<div class="v-btns">' +
      '<button class="vbtn" type="button" data-act="mute" aria-pressed="false"><span class="v-ic">' + icon('mic', 24) + '</span><span class="v-lb">음소거</span></button>' +
      '<button class="vbtn on" type="button" data-act="spk" aria-pressed="true"><span class="v-ic">' + icon('speaker', 24) + '</span><span class="v-lb">스피커</span></button>' +
      '<button class="vbtn end" type="button" data-act="end"><span class="v-ic">' + icon('hangup', 26) + '</span><span class="v-lb">끊기</span></button>' +
      '</div>');
    v.style.setProperty('--mc', c.color);
    v.querySelector('.v-name').textContent = c.name;
    var face = v.querySelector('.v-char .mascot');
    var status = v.querySelector('.v-status');
    var lines = v.querySelector('.v-lines');
    var timeEl = v.querySelector('.v-time');
    var muteBtn = v.querySelector('[data-act="mute"]');
    var spkBtn = v.querySelector('[data-act="spk"]');
    var mode = 'listen', muted = false, spk = true, ended = false, sec = 0, lv = 0, said = 0, finish;
    var voice = VOICES[c.voice] || VOICES[0];

    function paint() {
      face.classList.toggle('is-talking', mode === 'talk');
      face.classList.toggle('is-listening', mode === 'listen');
      v.classList.toggle('talk', mode === 'talk');
      status.textContent = mode === 'talk' ? c.name + josa(c.name) + ' 말하는 중' : muted ? '음소거 중이에요' : '듣고 있어요';
      // 내 차례가 되면 구니의 자막은 지워서, 윗줄과 자막이 늘 같은 사람 것이 되게 해요.
      if (mode !== 'talk') Array.prototype.forEach.call(lines.children, function (o) { o.classList.add('gone'); });
    }
    function josa(name) {
      var code = name.charCodeAt(name.length - 1);
      return code >= 0xAC00 && code <= 0xD7A3 && (code - 0xAC00) % 28 ? '이' : '가';
    }
    function line(text) {
      var p = el('p', 'v-line');
      p.textContent = text;
      Array.prototype.forEach.call(lines.querySelectorAll('.gone'), function (o) { o.remove(); });
      Array.prototype.forEach.call(lines.children, function (o) { o.classList.add('old'); });
      while (lines.children.length > 1) lines.firstElementChild.remove();
      lines.appendChild(p);
      if (spk) speak(text, voice);
    }
    function hold(ms) {
      return wait(ms, t).then(function () { if (ended) throw new A.Stop(); });
    }
    function play(i) {
      if (i >= SCRIPT.length) return Promise.resolve();
      var turn = SCRIPT[i];
      if (turn[0] === 'u') {
        mode = 'listen';
        paint();
        return hold(turn[1]).then(function () { return play(i + 1); });
      }
      mode = 'talk';
      paint();
      var p = Promise.resolve();
      turn[1].forEach(function (text) {
        p = p.then(function () { line(text); said += 1; return hold(700 + text.length * 105); });
      });
      return p.then(function () { return play(i + 1); });
    }

    var tick = every(1000, function () { sec += 1; timeEl.textContent = A.fmt(sec); });
    var pulse = every(110, function () {
      var target = mode === 'talk' ? 0.35 + Math.random() * 0.65 : muted ? 0.04 : 0.08 + Math.random() * 0.16;
      lv += (target - lv) * 0.6;
      v.style.setProperty('--lv', lv.toFixed(3));
    });

    function end() {
      if (ended) return;
      ended = true;
      clearInterval(tick);
      clearInterval(pulse);
      hush();
      v.classList.add('out');
      setTimeout(function () { v.remove(); }, 320);
      if (t !== A.token()) { finish(); return; }
      ch.note('음성 통화 · ' + A.fmt(sec));
      quiet(wait(500, t).then(function () {
        return ch.say(t, said >= 5 ? SUMMARY : SUMMARY_SHORT, 1100);
      }).then(finish, function (e) { finish(); throw e; }));
    }
    muteBtn.addEventListener('click', function () {
      muted = !muted;
      muteBtn.classList.toggle('on', muted);
      muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
      muteBtn.querySelector('.v-ic').innerHTML = icon(muted ? 'micoff' : 'mic', 24);
      paint();
    });
    spkBtn.addEventListener('click', function () {
      spk = !spk;
      spkBtn.classList.toggle('on', spk);
      spkBtn.setAttribute('aria-pressed', spk ? 'true' : 'false');
      spkBtn.querySelector('.v-ic').innerHTML = icon(spk ? 'speaker' : 'speakeroff', 24);
      if (!spk) hush();
    });
    v.querySelector('[data-act="end"]').addEventListener('click', end);

    paint();
    A.phone.appendChild(v);
    return new Promise(function (resolve) {
      finish = resolve;
      quiet(hold(900).then(function () { return play(0); }).then(function () {
        mode = 'listen';
        paint();
        if (autoEnd) return hold(1200).then(end);
      }));
    });
  }
  A.hooks.voice = function (ch) { quiet(openVoice(ch, false)); };

  A.ROUTES.voice = function (t) {
    var ch = A.buildChat('guni');
    show(ch.root, 'chat');
    return wait(700, t).then(function () {
      return openVoice(ch, A.auto());
    }).then(function () {
      if (A.auto()) return wait(2600, t);
    });
  };

  window.GuniOnboard = { VOICES: VOICES };
})();
