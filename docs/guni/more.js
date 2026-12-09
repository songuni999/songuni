/* 설정 · 개인정보 · 구독 · 친구 · 보관함 · 알림/위젯 미리보기 · 나 탭. 결제·카메라·알림 권한은 쓰지 않는 시연이에요. */
(function () {
  'use strict';

  var A = window.GuniApp, U = window.GuniUI, P = window.GuniPrefs;
  var el = A.el, icon = U.icon, mascot = U.mascot, tint = A.tint;
  var wait = A.wait, every = A.every, quiet = A.quiet, go = A.go, show = A.show, toast = A.toast;
  var q = A.query;
  var live = function () { return !A.auto(); }; // 자동 재생 중에는 저장하지 않아요

  function each(list, fn) { Array.prototype.forEach.call(list, fn); }
  function head(title, right) {
    return '<header class="sub-head"><button class="round-btn" type="button" data-act="back" aria-label="뒤로">' + icon('back') + '</button>' +
      '<h1 class="sub-title big">' + title + '</h1>' + (right || '<span class="head-gap"></span>') + '</header>';
  }
  function onBack(root, fallback) {
    root.querySelector('[data-act="back"]').addEventListener('click', function () { A.back(fallback); });
  }
  function text(tag, cls, value) { var e = el(tag, cls); e.textContent = value; return e; }
  function sw(on, label) {
    var b = el('button', 'sw');
    b.type = 'button';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.setAttribute('aria-label', label);
    return b;
  }
  function row(icName, label, sub, cls) {
    var b = el('button', 'set' + (cls ? ' ' + cls : ''),
      '<span class="set-ic">' + icon(icName, 19) + '</span><span class="set-txt">' + label + '</span>' +
      '<span class="set-sub"></span><span class="chev">' + icon('chevron', 18) + '</span>');
    b.type = 'button';
    b.querySelector('.set-sub').textContent = sub || '';
    return b;
  }

  /* 아래에서 올라오는 확인 시트 */
  function sheet(o) {
    return new Promise(function (resolve) {
      var w = el('div', 'sheet-wrap',
        '<div class="sheet-scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grab"></div>' +
        '<h2 class="sheet-title"></h2><p class="sheet-text"></p><div class="sheet-extra"></div>' +
        '<div class="btn-row"><button class="btn ghost" type="button" data-a="no"></button><button class="btn dark" type="button" data-a="ok"></button></div></div>');
      w.querySelector('.sheet-title').textContent = o.title;
      w.querySelector('.sheet-text').textContent = o.text || '';
      if (o.node) w.querySelector('.sheet-extra').appendChild(o.node);
      var ok = w.querySelector('[data-a="ok"]'), no = w.querySelector('[data-a="no"]');
      ok.textContent = o.ok || '확인';
      no.textContent = o.cancel || '취소';
      if (o.danger) ok.className = 'btn red';
      if (o.single) no.hidden = true;
      var done = false;
      function close(v) {
        if (done) return;
        done = true;
        w.classList.add('out');
        setTimeout(function () { w.remove(); }, 250);
        resolve(v);
      }
      ok.addEventListener('click', function () { close(true); });
      no.addEventListener('click', function () { close(false); });
      w.querySelector('.sheet-scrim').addEventListener('click', function () { close(false); });
      A.phone.appendChild(w);
    });
  }
  function pressSheet(which) {
    var b = A.phone.querySelector('.sheet-wrap:not(.out) [data-a="' + which + '"]');
    if (b) b.click();
  }
  A.hooks.cleanup.push(function () {
    each(A.phone.querySelectorAll('.sheet-wrap,.scan,.party'), function (n) { n.remove(); });
    if (tempDark) { tempDark = false; P.setTemp(null); }
  });
  var tempDark = false;

  /* ── 나 탭 ── */
  var MEMS = ['커피는 아이스 아메리카노로 드세요', '토요일 아침에는 등산을 가세요', '택배는 경비실에 맡겨 달라고 하세요', '통신비는 월 2만 원 아래를 원하세요'];
  var BOOKED = [['내일 오전 9:00', '영유아 검진 예약 전화하기'], ['금요일 오후', '기숙사 택배 도착 확인하기']];
  var DOING = [['제주 숙소 예약', 80, '결제 전 확인을 기다리고 있어요'], ['유모차 가격 지켜보기', 35, '매일 아침 가격을 확인해요']];
  var mems = MEMS.slice();

  A.ROUTES.me = function () {
    var g = A.who('guni');
    var root = el('section', 'me',
      '<h1 class="page-title">나</h1><div class="scroll">' +
      '<div class="me-top"><button class="me-av" type="button" aria-label="캐릭터 꾸미기">' + mascot(g.spec, 100) + '</button>' +
      '<p class="me-name"></p><p class="me-sub">함께한 지 12일째예요 · 누르면 꾸밀 수 있어요</p>' +
      '<div class="level"><div class="level-row"><b>레벨 3</b><span>다음 레벨까지 일 2개</span></div><div class="bar"><i></i></div></div></div>' +
      '<div class="pad"><h2 class="grp-title">기억하고 있는 것</h2><div data-g="mem"></div>' +
      '<h2 class="grp-title">예약해 둔 일</h2><div data-g="book"></div>' +
      '<h2 class="grp-title">진행 중인 일</h2><div data-g="doing"></div></div>' +
      '<div class="set-list"></div></div>');
    root.style.setProperty('--c', g.bubble);
    root.querySelector('.me-name').textContent = g.name;
    root.querySelector('.me-av').addEventListener('click', function () { go('pick'); });

    var memBox = root.querySelector('[data-g="mem"]');
    function paintMem() {
      memBox.textContent = '';
      if (!mems.length) { memBox.appendChild(text('p', 'line-s', '지금은 기억하고 있는 게 없어요.')); return; }
      mems.forEach(function (m) {
        var r = el('div', 'line mem');
        var t = el('div', 'line-txt');
        t.appendChild(text('div', 'line-t', m));
        var b = text('button', 'mini', '지우기');
        b.type = 'button';
        b.setAttribute('aria-label', m + ' 지우기');
        b.addEventListener('click', function () {
          r.classList.add('bye');
          setTimeout(function () { mems = mems.filter(function (x) { return x !== m; }); paintMem(); }, 240);
        });
        r.appendChild(t);
        r.appendChild(b);
        memBox.appendChild(r);
      });
    }
    paintMem();
    var book = root.querySelector('[data-g="book"]');
    BOOKED.forEach(function (b) {
      var r = el('div', 'line');
      var t = el('div', 'line-txt');
      t.appendChild(text('div', 'line-t', b[1]));
      t.appendChild(text('div', 'line-s', b[0]));
      r.appendChild(t);
      book.appendChild(r);
    });
    var doing = root.querySelector('[data-g="doing"]');
    DOING.forEach(function (d) {
      var r = el('div', 'line');
      var t = el('div', 'line-txt');
      t.appendChild(text('div', 'line-t', d[0]));
      t.appendChild(text('div', 'line-s', d[2]));
      var p = el('div', 'prog', '<i style="width:' + d[1] + '%"></i>');
      t.appendChild(p);
      r.appendChild(t);
      doing.appendChild(r);
    });

    var list = root.querySelector('.set-list');
    [['link', '앱 및 서비스 연결하기', A.linkedCount() + '개 연결됨', 'connect'], ['user', '친구', friendCount() + '명', 'friends'],
      ['smile', '설정', '', 'settings'], ['restart', '처음부터 다시 보기', '', 'restart']].forEach(function (d) {
      var b = row(d[0], d[1], d[2]);
      b.dataset.go = d[3];
      b.addEventListener('click', function () {
        if (d[3] === 'restart') { A.forgetAll(); go('splash', { next: 'signup' }); } else go(d[3]);
      });
      list.appendChild(b);
    });
    show(root, 'me');
    setTimeout(function () { var i = root.querySelector('.bar i'); if (i) i.style.width = '62%'; }, 120);
  };

  /* ── 설정 ── */
  var FONT_NAMES = { sm: '작게', md: '보통', lg: '크게', xl: '아주 크게' };
  var plan = 'lite';
  try { var sp = window.localStorage.getItem('guni.plan'); if (sp === 'plus' || sp === 'pro') plan = sp; } catch (e) {}
  var PLANS = [
    { id: 'lite', n: '라이트', p: '무료', jobs: '10개', call: '30분', apps: '3개' },
    { id: 'plus', n: '플러스', p: '월 9,900원', jobs: '100개', call: '5시간', apps: '10개', pop: true },
    { id: 'pro', n: '프로', p: '월 19,900원', jobs: '제한 없음', call: '제한 없음', apps: '제한 없음' }
  ];
  function planOf(id) { return PLANS.filter(function (p) { return p.id === id; })[0]; }
  function setPlan(id) {
    plan = id;
    if (live()) { try { window.localStorage.setItem('guni.plan', id); } catch (e) {} }
  }

  A.ROUTES.settings = function () {
    var g = A.who('guni');
    var root = el('section', 'settings', head('설정') +
      '<div class="scroll"><div class="pad">' +
      '<div class="set-list" data-g="a" style="padding:6px 0 0"></div>' +
      '<div class="st-card"><div class="st-row">글자 크기<span data-f="fname"></span></div>' +
      '<div class="st-prev">글자가 이만큼 크게 보여요.</div>' +
      '<input class="rng" type="range" min="0" max="3" step="1" aria-label="글자 크기">' +
      '<div class="ticks"><span>작게</span><span>보통</span><span>크게</span><span>아주 크게</span></div></div>' +
      '<div data-g="theme"></div>' +
      '<div class="set-list" data-g="b" style="padding:6px 0 20px"></div>' +
      '</div></div>');
    onBack(root, 'me');
    var ga = root.querySelector('[data-g="a"]'), gb = root.querySelector('[data-g="b"]');
    var V = window.GuniOnboard.VOICES;

    var r1 = row('bell', '알림', '미리보기');
    r1.addEventListener('click', function () { go('widgets'); });
    var r2 = row('speaker', '목소리', V[g.voice] ? V[g.voice].n : V[0].n);
    r2.addEventListener('click', function () { go('pick'); });
    ga.appendChild(r1);
    ga.appendChild(r2);

    var rng = root.querySelector('.rng'), fname = root.querySelector('[data-f="fname"]');
    function paintFont() { fname.textContent = FONT_NAMES[P.font()]; rng.value = P.ORDER.indexOf(P.font()); }
    rng.addEventListener('input', function () { P.setFont(P.ORDER[Number(rng.value)] || 'md', live()); paintFont(); });
    paintFont();

    var th = root.querySelector('[data-g="theme"]');
    var darkSw = sw(false, '다크 모드'), sysSw = sw(false, '기기 설정 따르기');
    function line(label, sub, control) {
      var l = el('div', 'line');
      var t = el('div', 'line-txt');
      t.appendChild(text('div', 'line-t', label));
      if (sub) t.appendChild(text('div', 'line-s', sub));
      l.appendChild(t);
      l.appendChild(control);
      return l;
    }
    th.appendChild(line('다크 모드', '', darkSw));
    th.appendChild(line('기기 설정 따르기', '휴대폰이 어두운 화면이면 구니도 어둡게 보여요.', sysSw));
    function paintTheme() {
      var sys = P.mode() === 'system';
      darkSw.setAttribute('aria-checked', P.isDark() ? 'true' : 'false');
      darkSw.setAttribute('aria-disabled', sys ? 'true' : 'false');
      sysSw.setAttribute('aria-checked', sys ? 'true' : 'false');
    }
    darkSw.addEventListener('click', function () {
      if (P.mode() === 'system') { toast('기기 설정을 따르는 중이에요'); return; }
      P.setMode(P.isDark() ? 'light' : 'dark', live());
      paintTheme();
    });
    sysSw.addEventListener('click', function () {
      P.setMode(P.mode() === 'system' ? (P.isDark() ? 'dark' : 'light') : 'system', live());
      paintTheme();
    });
    paintTheme();

    var r3 = row('phone', '연결된 기기', '1대');
    r3.addEventListener('click', function () {
      sheet({ title: '연결된 기기', text: '이 휴대폰 · 지금 쓰는 중이에요. 시연 화면이라 다른 기기는 연결되지 않아요.', ok: '확인', single: true });
    });
    var r4 = row('box', '구독', planOf(plan).n);
    r4.dataset.go = 'plans';
    r4.addEventListener('click', function () { go('plans'); });
    var r5 = row('lock', '개인정보', '');
    r5.dataset.go = 'privacy';
    r5.addEventListener('click', function () { go('privacy'); });
    var r6 = row('restart', '계정 삭제', '', 'danger');
    r6.dataset.go = 'delete';
    r6.addEventListener('click', function () {
      sheet({ title: '계정을 삭제할까요?', text: '시연 화면이라 실제 계정은 없어요. 삭제하면 이 기기에 저장한 캐릭터와 이름, 화면 설정을 지우고 처음부터 다시 보여 드려요.', ok: '삭제하기', danger: true })
        .then(function (yes) {
          if (!yes) return;
          A.forgetAll();
          if (live()) { P.forget(); try { window.localStorage.removeItem('guni.plan'); } catch (e) {} }
          plan = 'lite';
          go('splash', { next: 'signup' });
        });
    });
    [r3, r4, r5, r6].forEach(function (r) { gb.appendChild(r); });
    show(root, '');
  };

  /* ── 개인정보 ── */
  var PROMISES = ['구니는 정보를 광고에 쓰거나 외부에 팔지 않아요.', '돈이 나가거나 되돌리기 어려운 일은 먼저 여쭤보고 해요.',
    '연결한 앱에서는 맡기신 일에 필요한 것만 봐요.', '기억하고 있는 것은 언제든 지울 수 있어요.'];
  var LOGS = [
    ['오늘 09:12', '통신사 고객센터에 전화했어요', 'ok', '승인함'],
    ['오늘 08:40', '메일에서 기숙사 체크리스트를 읽었어요', '', '자동'],
    ['어제 21:05', '쇼핑몰에서 6개를 주문했어요', 'ok', '승인함'],
    ['어제 18:30', '숙소 결제를 하려고 여쭤봤어요', 'wait', '승인 대기'],
    ['12월 6일', '은행에서 3만 원을 보내려고 했어요', 'no', '거절함'],
    ['12월 5일', '캘린더에 등산 일정을 넣었어요', 'ok', '승인함']
  ];
  A.ROUTES.privacy = function () {
    var root = el('section', 'privacy', head('개인정보') + '<div class="scroll"><div class="pad" style="padding-bottom:24px">' +
      '<h2 class="grp-title" style="margin-top:10px">구니의 약속</h2><div data-g="p"></div>' +
      '<h2 class="grp-title">구니가 한 일</h2><div data-g="l"></div></div></div>');
    onBack(root, 'settings');
    var pb = root.querySelector('[data-g="p"]'), lb = root.querySelector('[data-g="l"]');
    PROMISES.forEach(function (p) {
      var d = el('div', 'promise', icon('check', 18));
      d.appendChild(text('span', '', p));
      pb.appendChild(d);
    });
    LOGS.forEach(function (l) {
      var r = el('div', 'line');
      var t = el('div', 'line-txt');
      t.appendChild(text('div', 'line-t', l[1]));
      t.appendChild(text('div', 'line-s', l[0]));
      r.appendChild(t);
      r.appendChild(text('span', 'stamp' + (l[2] ? ' ' + l[2] : ''), l[3]));
      lb.appendChild(r);
    });
    show(root, '');
  };

  /* ── 구독 ── */
  var CONF = ['#8fe3c0', '#cfc4fb', '#ffc9a8', '#9cc7ff', '#ffe08a'];
  function party(message) {
    var g = A.who('guni');
    var p = el('div', 'party', mascot(g.spec, 128, 'working'));
    p.appendChild(text('p', 'party-t', message));
    if (!A.reduceMotion) {
      for (var i = 0; i < 16; i++) {
        var c = el('i', 'conf');
        c.style.left = (6 + (i * 37) % 88) + '%';
        c.style.background = CONF[i % CONF.length];
        c.style.animationDelay = ((i * 53) % 400) + 'ms';
        p.appendChild(c);
      }
    }
    A.phone.appendChild(p);
    setTimeout(function () { p.classList.add('out'); }, 1700 / A.speed);
    setTimeout(function () { p.remove(); }, 2000 / A.speed);
  }

  A.ROUTES.plans = function (t) {
    if (A.auto()) plan = 'lite';
    var g = A.who('guni');
    var sel = plan === 'lite' ? 'plus' : plan;
    var root = el('section', 'plans', head('구독') +
      '<div class="scroll"><div class="pad"><div class="now">' + mascot(g.spec, 40) + '<span class="now-t"></span>' +
      '<button class="now-link" type="button" data-act="cancel" hidden>해지하기</button></div><div data-g="cards"></div></div></div>' +
      '<div class="foot"><button class="cta" type="button" data-act="start"></button>' +
      '<p class="foot-note">시연 화면이라 실제 결제는 되지 않아요.</p></div>');
    onBack(root, 'settings');
    var nowT = root.querySelector('.now-t'), cancel = root.querySelector('[data-act="cancel"]');
    var cards = root.querySelector('[data-g="cards"]'), cta = root.querySelector('[data-act="start"]');

    PLANS.forEach(function (p) {
      var b = el('button', 'plan',
        '<span class="plan-top"><span class="plan-n">' + p.n + '</span>' + (p.pop ? '<span class="plan-pop">많이 골라요</span>' : '') +
        '<span class="plan-p">' + p.p + '</span></span>' +
        '<span class="plan-specs"><div><b>' + p.jobs + '</b>한 달에 맡길 일</div><div><b>' + p.call + '</b>통화 시간</div><div><b>' + p.apps + '</b>연결할 앱</div></span>');
      b.type = 'button';
      b.dataset.id = p.id;
      b.addEventListener('click', function () { sel = p.id; paint(); });
      cards.appendChild(b);
    });
    function paint() {
      nowT.textContent = planOf(plan).n + '를 쓰고 있어요';
      cancel.hidden = plan === 'lite';
      each(cards.children, function (b) {
        b.classList.toggle('on', b.dataset.id === sel);
        b.setAttribute('aria-pressed', b.dataset.id === sel ? 'true' : 'false');
      });
      cta.disabled = sel === plan;
      cta.textContent = sel === plan ? '지금 쓰는 요금제예요' : sel === 'lite' ? '라이트로 바꾸기' : planOf(sel).n + ' 시작하기';
    }
    cta.addEventListener('click', function () {
      var p = planOf(sel);
      sheet({ title: p.n + ' · ' + p.p, text: '시연 화면이라 실제 결제는 되지 않아요. 확인을 누르면 구독한 것처럼 화면만 바뀌어요.', ok: '확인' })
        .then(function (yes) {
          if (!yes) return;
          setPlan(p.id);
          paint();
          if (p.id !== 'lite') party(p.n + ' 시작! 더 많이 도와드릴게요');
        });
    });
    cancel.addEventListener('click', function () {
      sheet({ title: planOf(plan).n + '를 해지할까요?', text: '시연 화면이라 실제로 바뀌는 건 없어요. 해지하면 라이트로 돌아가요.', ok: '해지하기', cancel: '계속 쓰기', danger: true })
        .then(function (yes) {
          if (!yes) return;
          setPlan('lite');
          sel = 'plus';
          paint();
          toast('해지했어요. 라이트로 돌아왔어요');
        });
    });
    paint();
    show(root, '');
    if (!A.auto()) return;
    return wait(1300, t).then(function () { sel = 'pro'; paint(); return wait(900, t); })
      .then(function () { sel = 'plus'; paint(); return wait(1000, t); })
      .then(function () { cta.click(); return wait(1700, t); })
      .then(function () { pressSheet('ok'); return wait(2900, t); });
  };

  /* ── 친구 ── */
  var SHARE = [['free', '일정 빈 시간', true], ['place', '지금 있는 곳', false], ['food', '좋아하는 음식', true], ['bday', '생일', true], ['gift', '받고 싶은 선물', false]];
  function person(id, n, spec, friend) {
    var share = {};
    SHARE.forEach(function (s) { share[s[0]] = s[2]; });
    return { id: id, n: n, spec: spec || null, friend: !!friend, asked: false, share: share };
  }
  var PEOPLE = [
    person('hs', '현석', { shape: 'drop', color: '#9cc7ff' }, true),
    person('sb', '새봄', { shape: 'flower', mat: 'jelly', color: U.hueColor(338) }),
    person('ed', '이든', { shape: 'toast', mat: 'clay', color: U.hueColor(38) }),
    person('db', '단비'),
    person('hn', '하늘', { shape: 'cloud', mat: 'balloon', color: U.hueColor(200) }),
    person('mr', '마루'),
    person('br', '보리')
  ];
  var QR_PAL = person('dd', '도담', { shape: 'star', mat: 'glow', color: U.hueColor(48) });
  function friendCount() { return PEOPLE.filter(function (p) { return p.friend; }).length; }
  function byId(id) { return PEOPLE.filter(function (p) { return p.id === id; })[0]; }
  function avatar(p, size) {
    var a = el('span', 'fr-av');
    if (p.spec) { a.style.background = tint(p.spec.color, 30); a.innerHTML = mascot(p.spec, size || 30); } else a.textContent = p.n.charAt(0);
    return a;
  }

  /* 진짜 QR 이 아니라 QR 처럼 보이는 무늬예요(읽히지 않아요). 위치 표시 3개 + 가운데 얼굴 자리. */
  function qrSvg(seedText) {
    var N = 25, seed = 7, i, x, y, out = '';
    for (i = 0; i < seedText.length; i++) seed = (seed * 31 + seedText.charCodeAt(i)) >>> 0;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    function inFinder(px, py) { return (px < 8 && py < 8) || (px > N - 9 && py < 8) || (px < 8 && py > N - 9); }
    for (y = 0; y < N; y++) {
      for (x = 0; x < N; x++) {
        var on = rnd() > 0.52;
        if (inFinder(x, y) || (Math.abs(x - 12) < 5 && Math.abs(y - 12) < 5)) continue;
        if (on) out += '<rect x="' + (x + 0.08) + '" y="' + (y + 0.08) + '" width=".84" height=".84" rx=".26"/>';
      }
    }
    function finder(fx, fy) {
      return '<rect x="' + (fx + 0.5) + '" y="' + (fy + 0.5) + '" width="6" height="6" rx="1.7" fill="none" stroke="#111" stroke-width="1"/>' +
        '<rect x="' + (fx + 2) + '" y="' + (fy + 2) + '" width="3" height="3" rx=".9"/>';
    }
    return '<svg viewBox="0 0 25 25" fill="#111" role="img" aria-label="내 QR 무늬">' + out + finder(0, 0) + finder(N - 7, 0) + finder(0, N - 7) + '</svg>';
  }

  A.ROUTES.friends = function (t, arg) {
    var g = A.who('guni');
    var tab = (arg && arg.tab) || q.get('tab') || 'list';
    if (['list', 'id', 'qr'].indexOf(tab) < 0) tab = 'list';
    var root = el('section', 'friends', head('친구') +
      '<div class="seg" role="tablist"><button type="button" data-tab="list">연락처</button><button type="button" data-tab="id">아이디 검색</button><button type="button" data-tab="qr">QR</button></div>' +
      '<div class="scroll"><div class="pad" data-g="body" style="padding-bottom:24px"></div></div>');
    onBack(root, 'me');
    var body = root.querySelector('[data-g="body"]');

    function personRow(p) {
      var r = el('div', 'line');
      var main = el(p.friend ? 'button' : 'div', 'line-txt' + (p.friend ? ' fr-row' : ''));
      main.appendChild(text('div', 'line-t', p.n));
      main.appendChild(text('div', 'line-s', p.friend ? '친구 · 알려 줄 것 정하기' : p.spec ? '구니를 쓰고 있어요' : '아직 구니를 쓰지 않아요'));
      r.appendChild(avatar(p));
      r.appendChild(main);
      if (p.friend) {
        main.type = 'button';
        main.addEventListener('click', function () { go('friend', { id: p.id }); });
        var c = el('span', 'chev', icon('chevron', 18));
        c.style.color = 'var(--faint)';
        r.appendChild(c);
      } else {
        var b = text('button', 'mini' + (p.spec && !p.asked ? ' dark' : ''), p.asked ? '요청함' : p.spec ? '친구 추가' : '초대');
        b.type = 'button';
        b.setAttribute('aria-label', p.n + ' ' + b.textContent);
        b.addEventListener('click', function () {
          if (!p.spec) { toast('시연 화면이라 초대 문자는 보내지 않아요'); return; }
          if (p.asked) return;
          sheet({ title: p.n + '님에게 친구 요청을 보낼까요?', text: '시연 화면이라 실제로 보내지는 않고, 바로 친구가 된 것처럼 보여 드려요.', ok: '보내기' })
            .then(function (yes) { if (yes) { p.friend = true; paint(); toast(p.n + '님과 친구가 됐어요'); } });
        });
        r.appendChild(b);
      }
      return r;
    }
    function paintList() {
      var fr = PEOPLE.filter(function (p) { return p.friend; }), rest = PEOPLE.filter(function (p) { return !p.friend; });
      body.appendChild(text('h2', 'grp-title', '친구 ' + fr.length + '명'));
      fr.forEach(function (p) { body.appendChild(personRow(p)); });
      body.appendChild(text('h2', 'grp-title', '연락처'));
      rest.forEach(function (p) { body.appendChild(personRow(p)); });
    }
    function paintId() {
      var input = el('input', 'id-in');
      input.type = 'search';
      input.maxLength = 16;
      input.placeholder = '아이디를 입력해 주세요';
      input.autocomplete = 'off';
      input.setAttribute('aria-label', '아이디 검색');
      var res = el('div');
      var timer = 0;
      body.appendChild(input);
      body.appendChild(text('p', 'line-s', '시연 화면이라 실제 사람을 찾지는 않아요.'));
      body.appendChild(res);
      input.addEventListener('input', function () {
        clearTimeout(timer);
        var v = input.value.trim();
        res.textContent = '';
        if (v.length < 2) return;
        timer = setTimeout(function () {
          var h = 0, i;
          for (i = 0; i < v.length; i++) h = (h * 33 + v.charCodeAt(i)) % 360;
          var p = person('x', '@' + v, { shape: U.SHAPES[h % U.SHAPES.length].id, color: U.hueColor(h) });
          var r = el('div', 'line');
          var tx = el('div', 'line-txt');
          tx.appendChild(text('div', 'line-t', p.n)); // 입력값은 textContent 로만
          tx.appendChild(text('div', 'line-s', '구니를 쓰고 있어요'));
          var b = text('button', 'mini dark', '친구 요청');
          b.type = 'button';
          b.addEventListener('click', function () { b.textContent = '요청함'; b.className = 'mini'; toast('시연 화면이라 요청은 보내지 않아요'); });
          r.appendChild(avatar(p));
          r.appendChild(tx);
          r.appendChild(b);
          res.textContent = '';
          res.appendChild(r);
        }, 380);
      });
    }
    function paintQr() {
      var card = el('div', 'qr-card', qrSvg(g.name) + '<span class="qr-face">' + mascot(g.spec, 48) + '</span>');
      body.appendChild(card);
      body.appendChild(text('p', 'qr-name', g.name));
      body.appendChild(text('p', 'qr-sub', '친구에게 이 화면을 보여 주세요.'));
      var b = text('button', 'cta', 'QR 찍기');
      b.type = 'button';
      b.dataset.act = 'scan';
      b.style.marginTop = '20px';
      b.addEventListener('click', scan);
      body.appendChild(b);
    }
    function scan() {
      var s = el('div', 'scan',
        '<div class="scan-box"><span class="scan-line"></span><span class="scan-pop" hidden></span></div>' +
        '<div><p class="scan-t">QR을 네모 안에 맞춰 주세요</p><p class="scan-s">시연 화면이라 카메라는 켜지 않아요.</p></div>' +
        '<button class="scan-x" type="button">닫기</button>');
      s.querySelector('.scan-x').addEventListener('click', function () { s.remove(); });
      A.phone.appendChild(s);
      quiet(wait(1500, t).then(function () {
        if (!s.isConnected) return;
        var pop = s.querySelector('.scan-pop');
        pop.innerHTML = mascot(QR_PAL.spec, 132);
        pop.hidden = false;
        s.classList.add('found');
        s.querySelector('.scan-t').textContent = QR_PAL.n + '님을 찾았어요';
        return wait(800, t).then(function () {
          if (!s.isConnected) return;
          return sheet({ title: QR_PAL.n + '님에게 친구 요청을 보낼까요?', text: '시연 화면이라 실제로 보내지는 않고, 바로 친구가 된 것처럼 보여 드려요.', ok: '보내기' });
        }).then(function (yes) {
          s.remove();
          if (!yes) return;
          if (!byId('dd')) PEOPLE.unshift(QR_PAL);
          QR_PAL.friend = true;
          go('friend', { id: 'dd' });
        });
      }));
    }
    function paint() {
      each(root.querySelectorAll('.seg button'), function (b) {
        b.classList.toggle('on', b.dataset.tab === tab);
        b.setAttribute('aria-selected', b.dataset.tab === tab ? 'true' : 'false');
      });
      body.textContent = '';
      if (tab === 'id') paintId(); else if (tab === 'qr') paintQr(); else paintList();
    }
    each(root.querySelectorAll('.seg button'), function (b) {
      b.setAttribute('role', 'tab');
      b.addEventListener('click', function () { tab = b.dataset.tab; paint(); });
    });
    paint();
    show(root, '');
    if (!A.auto()) return;
    QR_PAL.friend = false;
    return wait(1600, t).then(function () { tab = 'qr'; paint(); return wait(1900, t); })
      .then(function () { scan(); return wait(4300, t); })
      .then(function () { pressSheet('ok'); return wait(200, t); });
  };

  A.ROUTES.friend = function (t, arg) {
    var p = byId(arg && arg.id) || PEOPLE[0];
    var root = el('section', 'friend', head('') + '<div class="scroll"><div class="pad" style="padding-bottom:24px">' +
      '<div class="fr-top"><span class="fr-big"></span><p class="fr-name"></p><p class="line-s" data-f="st"></p></div>' +
      '<h2 class="grp-title">서로의 비서에게 알려 줄 것</h2><div data-g="sw"></div>' +
      '<p class="line-s" style="margin-top:12px">꺼 둔 것은 상대 비서가 물어봐도 구니가 알려 주지 않아요.</p></div></div>');
    onBack(root, 'friends');
    root.querySelector('.sub-title').textContent = p.n;
    root.querySelector('.fr-name').textContent = p.n;
    root.querySelector('[data-f="st"]').textContent = '친구예요 · ' + p.n + '님의 비서와 이야기할 수 있어요';
    var bigAv = root.querySelector('.fr-big');
    if (p.spec) { bigAv.style.background = tint(p.spec.color, 30); bigAv.innerHTML = mascot(p.spec, 70); }
    var box = root.querySelector('[data-g="sw"]');
    SHARE.forEach(function (s) {
      var l = el('div', 'line');
      var tx = el('div', 'line-txt');
      tx.appendChild(text('div', 'line-t', s[1]));
      var b = sw(p.share[s[0]], s[1]);
      b.addEventListener('click', function () {
        p.share[s[0]] = !p.share[s[0]];
        b.setAttribute('aria-checked', p.share[s[0]] ? 'true' : 'false');
      });
      l.appendChild(tx);
      l.appendChild(b);
      box.appendChild(l);
    });
    show(root, '');
  };

  /* ── 보관함 ── */
  var FILES = [
    ['오늘', [['🎙️', '고객센터 통화 녹음', '통화 녹음 · 2:14', 'call', true], ['💬', '요금제 변경 상담 대화록', '대화록 · 9줄', 'call'], ['🧾', '하루마켓 주문 영수증', '영수증 · 89,400원', 'order']]],
    ['어제', [['📄', '애월 바다뷰 스테이 예약 확인서', '예약 확인서 · 1박', 'browser'], ['📝', '기숙사 체크리스트', '문서 · 메일에서 가져옴', 'order']]],
    ['12월 5일', [['💬', '토요일 등산 약속 대화록', '대화록 · 6줄', 'meet'], ['📄', '청계산 코스 안내', '문서 · 2쪽', 'meet']]]
  ];
  var PHOTOS = [
    ['오늘', [['🛏️', '#eef3ff', 'order'], ['🧺', '#fff1e6', 'order'], ['💡', '#fff8d9', 'order']]],
    ['어제', [['🌊', '#e6f1ff', 'browser'], ['🍊', '#fff1e0', 'browser'], ['🌅', '#fff6d6', 'browser'], ['🗺️', '#e9f7ef', 'browser']]],
    ['12월 5일', [['⛰️', '#e9f7ef', 'meet'], ['🥾', '#fff1e6', 'meet'], ['🍲', '#ffeceb', 'meet']]]
  ];
  var WAVE = [5, 9, 13, 7, 11, 15, 8, 12, 6, 10, 14, 9, 5, 11, 7, 13, 8, 6, 10, 12, 7, 9, 5, 8];

  A.ROUTES.library = function (t) {
    var root, g = A.who('guni');
    if (q.get('empty') === '1') {
      root = el('section', 'library',
        '<h1 class="page-title">보관함</h1><div class="center"><div class="peek">' + mascot(g.spec, 76) +
        '<svg class="bx" width="150" height="84" viewBox="0 0 150 84" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path class="fill" d="M22 30h106v44a8 8 0 0 1-8 8H30a8 8 0 0 1-8-8V30z"/><path class="fill" d="M22 30L8 12h44l12 18M128 30l14-18H98L86 30"/><path d="M64 52h22"/></svg></div>' +
        '<p class="empty-title">아직 맡긴 일이 없어요</p>' +
        '<p class="empty-sub">대화에서 일을 맡기시면 끝난 일이 여기에 차곡차곡 모여요.</p></div>');
      show(root, 'library');
      return;
    }
    var kind = q.get('kind') === 'photo' ? 'photo' : 'file';
    root = el('section', 'library', '<h1 class="page-title">보관함</h1>' +
      '<div class="seg" role="tablist"><button type="button" data-tab="file">파일</button><button type="button" data-tab="photo">사진</button></div>' +
      '<div class="scroll"><div class="pad" data-g="body" style="padding-bottom:20px"></div></div>');
    var body = root.querySelector('[data-g="body"]');
    function paint() {
      each(root.querySelectorAll('.seg button'), function (b) {
        b.classList.toggle('on', b.dataset.tab === kind);
        b.setAttribute('aria-selected', b.dataset.tab === kind ? 'true' : 'false');
      });
      body.textContent = '';
      (kind === 'file' ? FILES : PHOTOS).forEach(function (grp) {
        body.appendChild(text('h2', 'day', grp[0]));
        if (kind === 'file') {
          grp[1].forEach(function (f) {
            var b = el('button', 'file', '<span class="file-ic">' + f[0] + '</span>');
            var tx = el('span', 'line-txt');
            tx.appendChild(text('span', 'line-t', f[1]));
            tx.firstChild.style.display = 'block';
            if (f[4]) {
              var w = el('span', 'wavebar');
              WAVE.forEach(function (h, i) { var bar = el('i', i < 9 ? 'p' : ''); bar.style.height = h + 'px'; w.appendChild(bar); });
              tx.appendChild(w);
            }
            tx.appendChild(text('span', 'line-s', f[2]));
            b.type = 'button';
            b.appendChild(tx);
            b.insertAdjacentHTML('beforeend', '<span style="color:var(--faint)">' + icon('chevron', 18) + '</span>');
            b.addEventListener('click', function () { go(f[3]); });
            body.appendChild(b);
          });
        } else {
          var grid = el('div', 'photos');
          grp[1].forEach(function (p) {
            var b = text('button', 'photo', p[0]);
            b.type = 'button';
            b.style.background = p[1];
            b.setAttribute('aria-label', grp[0] + ' 사진, 대화로 가기');
            b.addEventListener('click', function () { go(p[2]); });
            grid.appendChild(b);
          });
          body.appendChild(grid);
        }
      });
    }
    each(root.querySelectorAll('.seg button'), function (b) {
      b.setAttribute('role', 'tab');
      b.addEventListener('click', function () { kind = b.dataset.tab; paint(); });
    });
    paint();
    show(root, 'library');
    if (!A.auto()) return;
    return wait(2400, t).then(function () { kind = 'photo'; paint(); return wait(2200, t); });
  };

  /* ── 알림 · 위젯 미리보기 ── */
  A.ROUTES.widgets = function (t) {
    var g = A.who('guni');
    var hq = Number(q.get('hour'));
    var hour = q.get('hour') !== null && hq >= 0 && hq < 24 ? Math.floor(hq) : new Date().getHours();
    var mood = hour >= 22 || hour < 6 ? ['sleep', '쿨쿨… 필요하면 깨워 주세요'] : hour < 11 ? ['stretch', '좋은 아침이에요! 기지개 켜는 중이에요']
      : hour < 18 ? ['', '무엇을 도와드릴까요?'] : ['', '오늘도 수고 많으셨어요'];
    var clock = (hour < 12 ? '오전 ' : '오후 ') + ((hour % 12) || 12) + ':41';
    var root = el('section', 'home', head('알림 · 위젯 미리보기') +
      '<p class="home-clock"></p><div class="scroll">' +
      '<div class="noti"><div class="noti-top">' + mascot(A.CH.kong.color, 18) + '<span>콩이</span><time>지금</time></div>' +
      '<p class="noti-t" data-f="p-t">숙소 예약 중</p><p class="noti-s" data-f="p-s">바다 보이는 곳을 고르고 있어요</p><div class="prog"><i style="width:8%"></i></div></div>' +
      '<div class="noti"><div class="noti-top">' + mascot(g.spec, 18) + '<span data-f="n1"></span><time>12분 전</time></div>' +
      '<p class="noti-t">환불이 들어왔어요</p><p class="noti-s">결항된 항공편 184,000원이 계좌로 들어왔어요.</p></div>' +
      '<div class="noti"><div class="noti-top">' + mascot(g.spec, 18) + '<span data-f="n2"></span><time>1시간 전</time></div>' +
      '<p class="noti-t">동창회비 30,000원을 보낼까요?</p><p class="noti-s" data-f="a-s">승인하셔야 보내요.</p>' +
      '<div class="noti-acts"><button type="button" data-a="no">거절</button><button class="yes" type="button" data-a="yes">승인</button></div></div>' +
      '<div class="wd-row"><div class="wd small">' + mascot(g.spec, 70, mood[0]) +
      '<button class="wd-btn dark" type="button" data-go="voice">' + icon('phone', 15) + '전화</button></div>' +
      '<div class="wd-cap"><b>작은 위젯</b>홈 화면에서 바로 전화를 걸어요.</div></div>' +
      '<div class="wd big">' + mascot(g.spec, 78, mood[0]) + '<div class="wd-t"><p class="wd-hi"></p>' +
      '<div class="wd-acts"><button class="wd-btn" type="button" data-go="call">' + icon('chat', 15) + '대화</button>' +
      '<button class="wd-btn dark" type="button" data-go="voice">' + icon('phone', 15) + '전화</button></div></div></div>' +
      '</div>');
    onBack(root, 'settings');
    root.querySelector('.home-clock').textContent = clock + ' · 가상의 홈 화면이에요';
    root.querySelector('[data-f="n1"]').textContent = g.name;
    root.querySelector('[data-f="n2"]').textContent = g.name;
    root.querySelector('.wd-hi').textContent = mood[1];
    each(root.querySelectorAll('[data-go]'), function (b) { b.addEventListener('click', function () { go(b.dataset.go); }); });

    var bar = root.querySelector('.prog i'), pt = root.querySelector('[data-f="p-t"]'), ps = root.querySelector('[data-f="p-s"]');
    var pct = 8;
    var tick = every(500, function () {
      pct = Math.min(100, pct + 7);
      bar.style.width = pct + '%';
      if (pct >= 100) {
        clearInterval(tick);
        pt.textContent = '숙소 예약 직전이에요';
        ps.textContent = '결제 전에 한 번 확인해 주세요.';
      }
    });
    var acts = root.querySelector('.noti-acts'), as = root.querySelector('[data-f="a-s"]');
    each(acts.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        var yes = b.dataset.a === 'yes';
        acts.classList.add('gone');
        acts.inert = true;
        as.textContent = yes ? '승인했어요. 시연이라 실제로 보내지는 않아요.' : '거절했어요. 보내지 않을게요.';
        as.className = 'noti-res ' + (yes ? 'ok' : 'no');
      });
    });
    show(root, '');
    if (!A.auto()) return;
    return wait(3800, t).then(function () { acts.querySelector('[data-a="yes"]').click(); return wait(3600, t); });
  };

  /* ── 자동 재생 마지막: 다크 모드로 대화 화면 한 번(저장하지 않아요) ── */
  A.ROUTES.darkcall = function (t) {
    tempDark = true;
    P.setTemp('dark');
    return Promise.resolve(A.ROUTES.call(t)).then(function () { return wait(2200, t); }).then(function () {
      tempDark = false;
      P.setTemp(null);
      return { pause: 300 };
    });
  };

  /* 서랍 아래쪽 바로가기 */
  var links = document.getElementById('drawerLinks');
  [['user', '친구', 'friends'], ['smile', '설정', 'settings']].forEach(function (d) {
    var b = el('button', 'plink', icon(d[0], 20));
    b.appendChild(text('span', '', d[1]));
    b.type = 'button';
    b.dataset.go = d[2];
    b.addEventListener('click', function () { go(d[2]); });
    links.appendChild(b);
  });

  ['settings', 'privacy', 'plans', 'friends', 'friend', 'library', 'me', 'widgets'].forEach(function (s) {
    if (A.SCREENS.indexOf(s) < 0) A.SCREENS.push(s);
  });
  ['library', 'plans', 'friends', 'widgets', 'darkcall'].forEach(function (s) { A.DEMO.push(s); });

  A.start();
})();
