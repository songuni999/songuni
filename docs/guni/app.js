/* AI 비서 구니 — 시연 앱. 미리 짜 둔 대화만 재생하고 외부로 아무것도 보내지 않아요. */
(function () {
  'use strict';

  var icon = window.GuniUI.icon;
  var mascot = window.GuniUI.mascot;

  var CH = {
    guni: { name: '구니', color: '#8fe3c0' },
    dali: { name: '달이', color: '#cfc4fb' },
    kong: { name: '콩이', color: '#ffc9a8' },
    blue: { name: '현석님의 비서', color: '#9cc7ff' },
    yellow: { name: '구니', color: '#ffe08a' }
  };
  var SCREENS = ['call', 'order', 'browser', 'meet', 'connect', 'explore', 'splash', 'signup', 'pick', 'voice', 'mats'];
  var DEMO = ['splash', 'signup', 'pick', 'call', 'order', 'browser', 'meet', 'connect', 'explore', 'voice'];
  var CHATS = { call: 'guni', order: 'dali', browser: 'kong' };
  var hooks = { cleanup: [], voice: null };

  /* ── 저장값: 고른 캐릭터와 이름만 이 기기(localStorage)에 남겨요. 자동 재생 중에는 쓰지 않아요. ── */
  var KEY_PROFILE = 'guni.profile', KEY_USER = 'guni.user';
  var store = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { if (auto) return; try { window.localStorage.setItem(k, v); } catch (e) {} },
    del: function (k) { if (auto) return; try { window.localStorage.removeItem(k); } catch (e) {} }
  };
  function has(list, id) { return list.some(function (x) { return x.id === id; }); }
  function cleanProfile(p) {
    if (!p || typeof p !== 'object') return null;
    var hue = Number(p.hue), voice = Number(p.voice);
    var name = String(p.name == null ? '' : p.name).trim().slice(0, 8) || '구니';
    return {
      shape: has(window.GuniUI.SHAPES, p.shape) ? p.shape : 'drop',
      mat: has(window.GuniUI.MATS, p.mat) ? p.mat : 'basic',
      hue: hue >= 0 && hue < 360 ? Math.round(hue) : 155,
      voice: voice >= 0 && voice < 4 ? Math.floor(voice) : 0,
      name: name
    };
  }
  var profile = null;
  try { profile = cleanProfile(JSON.parse(store.get(KEY_PROFILE))); } catch (e) { profile = null; }
  function setProfile(p, persist) {
    profile = cleanProfile(p);
    if (persist && profile) store.set(KEY_PROFILE, JSON.stringify(profile));
  }
  function userName() { return String(store.get(KEY_USER) || '').trim().slice(0, 10); }
  function who(id) {
    var c = CH[id];
    if (id === 'guni' && profile) {
      var col = window.GuniUI.hueColor(profile.hue);
      return { name: profile.name, color: col, voice: profile.voice,
        spec: { shape: profile.shape, mat: profile.mat, color: col }, bubble: 'color-mix(in srgb,' + col + ' 70%,var(--bg))' };
    }
    return { name: c.name, color: c.color, voice: 0, spec: c.color, bubble: c.color };
  }

  var query = new URLSearchParams(location.search);
  var speed = Math.min(8, Math.max(0.25, parseFloat(query.get('speed')) || 1));
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var view = document.getElementById('view');
  var tabbar = document.getElementById('tabbar');
  var drawer = document.getElementById('drawer');
  var phone = document.getElementById('phone');

  /* ── 작은 도구 ── */
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html; // 고정 문구 전용. 사용자 입력은 textContent 로만 넣어요.
    return e;
  }
  function tint(color, pct) { return 'color-mix(in srgb,' + color + ' ' + pct + '%,var(--bg))'; }
  function fmt(sec) { return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }

  function Stop() {}
  var token = {};
  var timers = [];
  var auto = false;      // ?demo=all 자동 재생 중인지
  var route = '';
  var lastChat = 'call';

  function reset() {
    token = {};
    timers.forEach(clearInterval);
    timers = [];
    hooks.cleanup.forEach(function (f) { f(); });
  }
  function wait(ms, t) {
    return new Promise(function (res, rej) {
      setTimeout(function () { if (t === token) res(); else rej(new Stop()); }, ms / speed);
    });
  }
  function every(ms, fn) { var id = setInterval(fn, ms / speed); timers.push(id); return id; }
  function quiet(p) { return p.catch(function (e) { if (!(e instanceof Stop)) throw e; }); }

  var toastTimer = 0;
  function toast(text) {
    var wrap = document.getElementById('toastWrap');
    wrap.textContent = '';
    var t = el('div', 'toast');
    t.textContent = text;
    wrap.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { wrap.textContent = ''; }, 2200);
  }

  /* ── 화면 바꾸기 ── */
  function show(node, tab) {
    var old = view.lastElementChild;
    node.classList.add('screen');
    view.appendChild(node);
    if (old) {
      old.classList.add('leave');
      setTimeout(function () { old.remove(); }, 260);
    }
    tabbar.hidden = !tab;
    Array.prototype.forEach.call(tabbar.children, function (b) {
      var on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.conv'), function (b) {
      b.classList.toggle('on', b.dataset.go === route);
    });
  }

  /* 온 곳으로 돌아가기: 지나온 화면을 쌓아 두었다가 뒤로 버튼에서 꺼내요. */
  var hist = [], routeArg;
  function go(name, arg, opt) {
    if (route && route !== 'splash' && route !== name && !(opt && opt.back)) {
      hist.push({ name: route, arg: routeArg });
      if (hist.length > 40) hist.shift();
    }
    reset();
    closeDrawer();
    route = name;
    routeArg = arg;
    if (CHATS[name]) lastChat = name;
    return quiet(Promise.resolve().then(function () { return ROUTES[name](token, arg); }));
  }

  function back(fallback) {
    var h = hist.pop();
    while (h && h.name === route) h = hist.pop();
    if (!h || !ROUTES[h.name]) h = { name: fallback || 'call' };
    return go(h.name, h.arg, { back: true });
  }

  /* ── 대화 화면 뼈대 ── */
  var REPLIES = [
    '시연 화면이라 실제로 처리하진 않아요. 그래도 말씀은 잘 들었어요!',
    '지금은 미리 준비한 대화만 보여 드리고 있어요.',
    '시연 중이라 실제 전화·주문·예약은 하지 않아요.'
  ];
  var replyIdx = 0;

  function buildChat(id) {
    var c = who(id);
    var root = el('section', 'chat');
    root.style.setProperty('--c', c.bubble);
    root.innerHTML =
      '<header class="chat-head">' +
      '<button class="round-btn" type="button" data-act="menu" aria-label="지난 대화 열기">' + icon('menu') + '</button>' +
      '<div class="who"><div class="avatar">' + mascot(c.spec, 40) + '</div><span class="name-pill"></span></div>' +
      '<span class="head-gap"></span></header>' +
      '<div class="msgs" role="log" aria-live="polite"></div>' +
      '<form class="composer" autocomplete="off">' +
      '<button class="c-btn" type="button" data-act="plus" aria-label="첨부">' + icon('plus') + '</button>' +
      '<input type="text" name="m" maxlength="300" placeholder="메시지 보내기" aria-label="메시지 보내기" enterkeyhint="send">' +
      '<button class="c-btn" type="submit" data-act="send" aria-label="음성 입력">' + icon('mic') + '</button>' +
      '<button class="call-btn" type="button" data-act="call" aria-label="전화">' + icon('phone', 20) + '</button>' +
      '</form>';

    root.querySelector('.name-pill').textContent = c.name;
    var msgs = root.querySelector('.msgs');
    var face = root.querySelector('.avatar .mascot');
    var form = root.querySelector('form');
    var input = form.querySelector('input');
    var sendBtn = form.querySelector('[data-act="send"]');
    var lastSide = '';

    var ch = {
      root: root, msgs: msgs, who: c,
      note: function (text) {
        var n = el('div', 'log-note', icon('phone', 14));
        var sp = el('span');
        sp.textContent = text;
        n.appendChild(sp);
        msgs.appendChild(n);
        lastSide = '';
        ch.scroll();
      },
      scroll: function () {
        msgs.scrollTo({ top: msgs.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
      },
      state: function (s) { face.className = 'mascot' + (s ? ' is-' + s : ''); },
      row: function (side, node, wide) {
        var r = el('div', 'row ' + side + (wide ? ' wide' : '') + (lastSide === side ? ' cont' : ''));
        r.appendChild(node);
        msgs.appendChild(r);
        lastSide = side;
        ch.scroll();
        return r;
      },
      add: function (side, text) {
        var b = el('div', 'bubble');
        b.textContent = text;
        return ch.row(side, b);
      },
      card: function (node) { return ch.row('bot', node, true); },
      say: function (t, text, ms) {
        var ty = el('div', 'row bot' + (lastSide === 'bot' ? ' cont' : ''), '<div class="bubble typing"><i></i><i></i><i></i></div>');
        msgs.appendChild(ty);
        ch.scroll();
        return wait(ms || 1000, t).then(function () {
          ty.remove();
          return ch.add('bot', text);
        }, function (e) { ty.remove(); throw e; });
      }
    };

    function sync() {
      var has = input.value.trim().length > 0;
      sendBtn.classList.toggle('send', has);
      sendBtn.innerHTML = icon(has ? 'send' : 'mic');
      sendBtn.setAttribute('aria-label', has ? '보내기' : '음성 입력');
    }
    input.addEventListener('input', sync);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = input.value.trim();
      if (!v) { toast('시연 화면이라 음성 입력은 꺼져 있어요'); return; }
      input.value = '';
      sync();
      ch.add('me', v); // textContent 로 들어가요
      var t = token;
      quiet(wait(500, t).then(function () {
        return ch.say(t, REPLIES[replyIdx++ % REPLIES.length], 1100);
      }));
    });
    root.querySelector('[data-act="menu"]').addEventListener('click', openDrawer);
    root.querySelector('[data-act="plus"]').addEventListener('click', function () {
      toast('시연 화면이라 파일은 첨부되지 않아요');
    });
    root.querySelector('[data-act="call"]').addEventListener('click', function () {
      if (hooks.voice) hooks.voice(ch);
    });
    return ch;
  }

  /* ── 1. 대신 전화 ── */
  var CALL_LINES = [
    ['a', '안녕하세요, 고객센터입니다. 무엇을 도와드릴까요?'],
    ['g', '안녕하세요, 가입자분을 대신해 연락드린 AI 비서예요. 요금제를 더 저렴한 걸로 바꾸고 싶어요.'],
    ['a', '위임 확인됐습니다. 지금은 월 54,900원 요금제를 쓰고 계시네요.'],
    ['g', '데이터는 한 달에 5GB쯤 쓰세요. 거기에 맞는 가장 저렴한 요금제가 있을까요?'],
    ['a', '알뜰 5G 7GB, 월 12,900원 요금제가 있습니다.'],
    ['g', '바꾸면 위약금이나 약정이 생기나요?'],
    ['a', '약정이 끝나서 위약금은 없습니다.'],
    ['g', '좋아요, 그 요금제로 바꿔 주세요.'],
    ['a', '변경 완료됐습니다. 다음 달 1일부터 적용돼요.']
  ];

  function playCall(t) {
    var ch = buildChat('guni');
    show(ch.root, 'chat');
    var card, log, timeEl, tick, sec = 0;

    function line(i) {
      if (i >= CALL_LINES.length) return Promise.resolve();
      var side = CALL_LINES[i][0];
      return wait(i === 0 ? 1500 : 1750, t).then(function () {
        var r = el('div', 'cl ' + side);
        var p = el('p');
        p.textContent = CALL_LINES[i][1];
        if (side === 'a') {
          r.innerHTML = '<span class="spk">' + icon('speaker', 15) + '</span>';
          r.appendChild(p);
        } else {
          r.appendChild(p);
          r.insertAdjacentHTML('beforeend', mascot(who('guni').spec, 20));
        }
        log.appendChild(r);
        log.classList.toggle('fade', log.scrollHeight > log.clientHeight + 2);
        log.scrollTo({ top: log.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
        ch.scroll();
        return line(i + 1);
      });
    }

    return wait(500, t).then(function () {
      ch.add('me', '내 핸드폰 요금제 더 저렴한 걸로 바꿔 줄 수 있어? 전화로 해야 한대.');
      return wait(600, t);
    }).then(function () {
      ch.state('thinking');
      return ch.say(t, '통신사 고객센터에 전화해서, 쓰시는 양에 맞는 더 저렴한 요금제로 바꿔 달라고 할게요.', 1400);
    }).then(function () {
      return wait(600, t);
    }).then(function () {
      ch.state('calling');
      card = el('div', 'card call-card',
        '<div class="call-top"><span class="call-ic">' + icon('phone', 19) + '</span>' +
        '<div class="call-txt"><b class="call-title">고객센터와 통화 중...</b><span class="call-num">1588-0000</span></div>' +
        '<div class="call-right"><span class="wave"><i></i><i></i><i></i><i></i><i></i></span><span class="call-time">0:00</span></div></div>' +
        '<div class="call-log"></div>');
      log = card.querySelector('.call-log');
      timeEl = card.querySelector('.call-time');
      ch.card(card);
      tick = every(1000, function () { sec += 1; timeEl.textContent = fmt(sec); });
      return line(0);
    }).then(function () {
      return wait(1500, t);
    }).then(function () {
      clearInterval(tick);
      card.classList.add('ended');
      card.querySelector('.call-title').textContent = '통화 끝';
      ch.state('');
      return ch.say(t, '통화 끝! 알뜰 5G 7GB 월 12,900원 요금제로 바꿨어요. 지금보다 월 42,000원 아끼고 위약금도 없어요.', 1200);
    });
  }

  /* ── 2. 주문 ── */
  function playOrder(t) {
    var ch = buildChat('dali');
    show(ch.root, 'chat');
    var chip;
    return wait(500, t).then(function () {
      return ch.say(t, '메일로 온 기숙사 체크리스트 봤어요. 아직 없는 것만 골라서 주문해 드릴까요?', 1200);
    }).then(function () {
      return wait(1500, t);
    }).then(function () {
      ch.add('me', '응, 부탁해');
      return wait(700, t);
    }).then(function () {
      ch.state('working');
      chip = el('div', 'chip', '<span class="spin"></span><span class="chip-t">장바구니에 담는 중</span>');
      ch.row('bot', chip);
      return wait(2800, t);
    }).then(function () {
      ch.state('');
      chip.classList.add('done');
      chip.innerHTML = icon('check', 16) + '<span>장바구니에 6개 담았어요</span>';
      return wait(500, t);
    }).then(function () {
      var card = el('div', 'card order-card',
        '<div class="done-head"><span class="done-ic">' + icon('check', 18) + '</span><b class="done-title">주문 완료!</b></div>' +
        '<div class="goods">' +
        '<div class="good" style="background:#eef3ff">🛏️</div>' +
        '<div class="good" style="background:#fff1e6">🧺</div>' +
        '<div class="good" style="background:#fff8d9">💡</div>' +
        '<div class="good more"><span class="stack"><span>🧴</span><span>🧦</span><span>🔌</span></span>+3</div>' +
        '</div>' +
        '<div class="kv"><span>배송지</span><b>한빛대학교 생활관 B동 312호</b></div>' +
        '<div class="kv"><span>배송 메시지</span><b>경비실에 맡겨 주세요</b></div>' +
        '<div class="kv sep"><span>쇼핑몰</span><b>하루마켓</b></div>' +
        '<div class="kv"><span>품목</span><b>6개</b></div>' +
        '<div class="kv"><span>도착 예정</span><b>이번 주 금요일</b></div>' +
        '<div class="kv total"><span>총 결제</span><b>89,400원</b></div>' +
        '<div class="btn-row"><button class="btn ghost" type="button" data-act="cancel">취소하기</button>' +
        '<button class="btn dark" type="button" data-act="track">배송 조회</button></div>');
      card.querySelector('[data-act="track"]').addEventListener('click', function () {
        quiet(ch.say(token, '현재 위치: 판매자 물류센터(상품 준비 중) · 금요일 오후 도착 예정이에요.', 800));
      });
      card.querySelector('[data-act="cancel"]').addEventListener('click', function () {
        quiet(ch.say(token, '시연 화면이라 실제 주문은 들어가지 않았어요. 취소할 것도 없으니 안심하세요.', 800));
      });
      ch.card(card);
      return wait(1000, t);
    }).then(function () {
      return ch.say(t, '금요일에 기숙사로 도착해요.', 1100);
    }).then(function () {
      if (!auto) return;
      return wait(1200, t).then(function () {
        return ch.say(t, '현재 위치: 판매자 물류센터(상품 준비 중) · 금요일 오후 도착 예정이에요.', 900);
      });
    });
  }

  /* ── 3. 브라우저 예약 ── */
  function playBrowser(t) {
    var ch = buildChat('kong');
    show(ch.root, 'chat');
    var card, mock, cursor, status, tick, sec = 12;

    function tapOn(sel) {
      var target = mock.querySelector(sel);
      if (!target) return;
      var x = target.offsetLeft + target.offsetWidth / 2;
      var y = target.offsetTop + target.offsetHeight / 2;
      var p = target.offsetParent;
      while (p && p !== mock) { x += p.offsetLeft; y += p.offsetTop; p = p.offsetParent; }
      cursor.style.left = x + 'px';
      cursor.style.top = y + 'px';
      setTimeout(function () {
        if (t !== token) return;
        var r = el('span', 'tap');
        r.style.left = x + 'px';
        r.style.top = y + 'px';
        mock.appendChild(r);
        setTimeout(function () { r.remove(); }, 1000);
      }, reduceMotion ? 0 : 620);
    }
    function pick(n) {
      Array.prototype.forEach.call(mock.querySelectorAll('.stay'), function (s, i) { s.classList.toggle('sel', i === n); });
    }

    return wait(500, t).then(function () {
      ch.add('me', '다음 주말 제주 숙소 예약해 줘. 바다 보이는 곳으로, 1박 15만 원 아래면 좋겠어.');
      return wait(600, t);
    }).then(function () {
      ch.state('thinking');
      return ch.say(t, '네, 조건에 맞는 숙소를 찾아서 예약해 볼게요.', 1200);
    }).then(function () {
      return wait(500, t);
    }).then(function () {
      ch.state('working');
      card = el('div', 'card br-card',
        '<div class="br-head">' + mascot(CH.kong.color, 24) + '<span>콩이의 브라우저</span></div>' +
        '<div class="br-status"><span class="br-label">숙소 예약 중...</span> · <span class="br-time">0:12</span></div>' +
        '<div class="mock">' +
        '<div class="mock-bar"><i></i><i></i><i></i><span class="mock-url">바다쉼 · 제주 숙소 찾기</span></div>' +
        '<div class="mock-body">' +
        '<div class="mock-search"><span class="mock-q">' + icon('search', 14) + '제주 애월 · 12.19~20 · 2명</span><span class="mock-go">검색</span></div>' +
        stay('🌊', '#e6f1ff', '애월 바다뷰 스테이', '★ 4.8 · 바다 전망', '138,000원') +
        stay('🍊', '#fff1e0', '귤밭 옆 작은 집', '★ 4.6 · 정원 전망', '96,000원') +
        stay('🌅', '#fff6d6', '협재 노을 하우스', '★ 4.7 · 바다 전망', '149,000원') +
        '</div><span class="cursor"></span></div>' +
        '<button class="btn dark br-open" type="button">브라우저 열기</button>');
      mock = card.querySelector('.mock');
      cursor = card.querySelector('.cursor');
      status = card.querySelector('.br-status');
      var timeEl = card.querySelector('.br-time');
      card.querySelector('.br-open').addEventListener('click', function () {
        toast('시연 화면이라 브라우저는 열리지 않아요');
      });
      ch.card(card);
      tick = every(1000, function () { sec += 1; timeEl.textContent = fmt(sec); });
      return wait(1300, t);
    }).then(function () {
      tapOn('.mock-go');
      return wait(2300, t);
    }).then(function () {
      tapOn('.stay:nth-of-type(4) .stay-pic');
      return wait(900, t);
    }).then(function () {
      pick(2);
      return wait(1500, t);
    }).then(function () {
      tapOn('.stay:nth-of-type(2) .stay-pic');
      return wait(900, t);
    }).then(function () {
      pick(0);
      return wait(1500, t);
    }).then(function () {
      tapOn('.stay.sel .stay-book');
      return wait(1700, t);
    }).then(function () {
      clearInterval(tick);
      ch.state('');
      status.classList.add('wait');
      cursor.classList.add('off');
      card.querySelector('.br-label').textContent = '결제 전 확인을 기다리는 중';
      return ch.say(t, '애월 바다뷰 스테이, 1박 138,000원으로 예약 직전까지 해 뒀어요. 결제 전에 한 번 확인해 주세요.', 1100);
    });
  }
  function stay(emo, bg, name, meta, price) {
    return '<div class="stay"><span class="stay-pic" style="background:' + bg + '">' + emo + '</span>' +
      '<div class="stay-txt"><div class="stay-name">' + name + '</div><div class="stay-meta">' + meta + '</div></div>' +
      '<div class="stay-side"><div class="stay-price">' + price + '</div><span class="stay-book">예약</span></div></div>';
  }

  /* ── 4. 비서끼리 약속 ── */
  function playMeet(t) {
    var L = CH.blue.color, R = CH.yellow.color;
    var root = el('section', 'meet',
      '<header class="sub-head">' +
      '<button class="round-btn" type="button" data-act="back" aria-label="뒤로">' + icon('back') + '</button>' +
      '<h1 class="sub-title">토요일 등산 약속 잡기</h1>' +
      '<span class="duo">' + mascot(L, 24) + mascot(R, 24) + '</span></header>' +
      '<p class="sub-note">구니와 현석님의 비서</p>' +
      '<div class="msgs" role="log"></div>' +
      '<div class="watchbar"><span class="live"></span>구니가 대화 중 · 보기만 할 수 있어요</div>');
    root.querySelector('[data-act="back"]').addEventListener('click', function () { back(CHATS[lastChat] ? lastChat : 'call'); });
    var msgs = root.querySelector('.msgs');
    var last = '';
    show(root, '');

    function scroll() { msgs.scrollTo({ top: msgs.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' }); }
    function row(side, bubble) {
      var color = side === 'left' ? L : R;
      var r = el('div', 'row ' + side + (last === side ? ' cont' : ''),
        '<span class="mini-av" style="background:' + tint(color, 32) + '">' + mascot(color, 22) + '</span>');
      r.appendChild(bubble);
      msgs.appendChild(r);
      last = side;
      scroll();
      return r;
    }
    function say(side, text, extra, ms) {
      var ty = row(side, el('div', 'bubble typing', '<i></i><i></i><i></i>'));
      var keep = last;
      return wait(ms || 1100, t).then(function () {
        var b = el('div', 'bubble');
        b.textContent = text;
        if (extra) b.appendChild(extra);
        ty.replaceChild(b, ty.lastChild);
        last = keep;
        scroll();
        return wait(900, t);
      });
    }
    function note(text) {
      var n = el('div', 'note');
      n.textContent = '✓ ' + text;
      msgs.appendChild(n);
      last = '';
      scroll();
      return wait(1100, t);
    }
    var opts = el('div', 'opts',
      opt(1, '산아래 두부집', '12:30 예약 가능 · 걸어서 4분') +
      opt(2, '솔밭 칼국수', '대기 20분 안팎 · 걸어서 7분') +
      opt(3, '구름마루 보리밥', '13:00 예약 가능 · 걸어서 10분'));

    return wait(600, t).then(function () {
      return say('right', '안녕하세요, 구니예요. 이번 토요일 등산 시간을 맞춰 보려고요. 오전 8시 청계산 입구 어떠세요?');
    }).then(function () {
      return say('left', '현석님 일정 확인해 볼게요. 토요일 오전은 비어 있어서 승인을 요청드렸어요.');
    }).then(function () {
      return wait(500, t);
    }).then(function () {
      return note('현석님이 토요일 오전을 승인했어요');
    }).then(function () {
      return say('left', '8시에 청계산입구역 2번 출구에서 뵙는 걸로 할게요. 내려와서 드실 점심도 같이 정할까요?');
    }).then(function () {
      return say('right', '좋아요. 내려오는 길 근처로 세 곳 찾아봤어요.', opts, 1400);
    }).then(function () {
      return say('left', '현석님은 두부 요리를 좋아하세요. 1번 어떠세요?');
    }).then(function () {
      return say('right', '네, 산아래 두부집 12시 30분에 두 분으로 예약해 둘게요.');
    }).then(function () {
      return note('토요일 일정을 두 분 캘린더에 넣었어요');
    });
  }
  function opt(n, name, meta) {
    return '<div class="opt"><span class="opt-n">' + n + '</span><div><div class="opt-name">' + name + '</div><div class="opt-meta">' + meta + '</div></div></div>';
  }

  /* ── 5. 앱 및 서비스 연결하기 ── */
  var CATS = ['전체', '쇼핑', '금융', '교통', '정부', '업무'];
  var APPS = [
    { n: '메일', d: '온 메일을 읽고 답장 초안을 써요', c: '업무', col: '#9cc7ff', on: true },
    { n: '캘린더', d: '일정을 확인하고 새 약속을 넣어요', c: '업무', col: '#8fe3c0', on: true },
    { n: '쇼핑몰', d: '필요한 물건을 찾아 주문해요', c: '쇼핑', col: '#cfc4fb', on: true },
    { n: '음식 배달', d: '자주 드시는 메뉴를 주문해요', c: '쇼핑', col: '#ffc9a8', on: false },
    { n: '식당 예약', d: '자리를 알아보고 예약해요', c: '쇼핑', col: '#ffe08a', on: true },
    { n: '은행', d: '잔액과 이체 내역을 확인해요', c: '금융', col: '#9cc7ff', on: false },
    { n: '카드', d: '결제 내역을 정리해 알려 드려요', c: '금융', col: '#cfc4fb', on: true },
    { n: '통신사', d: '요금제와 청구서를 살펴봐요', c: '금융', col: '#8fe3c0', on: true },
    { n: '항공권', d: '항공편을 찾고 예약을 바꿔요', c: '교통', col: '#ffc9a8', on: false },
    { n: '정부 민원', d: '증명서를 떼고 민원을 신청해요', c: '정부', col: '#ffe08a', on: false },
    { n: '업무 메신저', d: '놓친 대화를 요약해 드려요', c: '업무', col: '#9cc7ff', on: true }
  ];

  function playConnect(t) {
    var root = el('section', 'connect',
      '<header class="sub-head">' +
      '<button class="round-btn" type="button" data-act="back" aria-label="뒤로">' + icon('back') + '</button>' +
      '<h1 class="sub-title big">앱 및 서비스 연결하기</h1>' +
      '<button class="round-btn" type="button" data-act="add" aria-label="서비스 추가">' + icon('plus') + '</button></header>' +
      '<div class="chips" role="tablist"></div>' +
      '<div class="scroll"><div class="app-list"></div></div>' +
      '<label class="glass">' + icon('search', 20) +
      '<input type="search" maxlength="30" placeholder="앱 또는 서비스 검색" aria-label="앱 또는 서비스 검색" autocomplete="off"></label>');
    var chips = root.querySelector('.chips');
    var list = root.querySelector('.app-list');
    var input = root.querySelector('input');
    var cat = '전체';

    function render() {
      var q = input.value.trim().toLowerCase();
      list.textContent = '';
      var shown = 0;
      APPS.forEach(function (a) {
        if (cat !== '전체' && a.c !== cat) return;
        if (q && (a.n + ' ' + a.d).toLowerCase().indexOf(q) < 0) return;
        var r = el('div', 'app',
          '<span class="badge" style="background:' + tint(a.col, 45) + '">' + a.n.charAt(0) + '</span>' +
          '<div class="app-txt"><div class="app-name">' + a.n + '</div><div class="app-desc">' + a.d + '</div></div>');
        var b = el('button', 'tog');
        b.type = 'button';
        function paint() {
          b.classList.toggle('on', a.on);
          b.innerHTML = icon(a.on ? 'check' : 'plus', 18);
          b.setAttribute('aria-label', a.n + (a.on ? ' 연결됨, 누르면 끊어요' : ' 연결하기'));
          b.setAttribute('aria-pressed', a.on ? 'true' : 'false');
        }
        paint();
        b.addEventListener('click', function () { a.on = !a.on; paint(); });
        r.style.animationDelay = (shown * 25) + 'ms';
        r.appendChild(b);
        list.appendChild(r);
        shown += 1;
      });
      if (!shown) {
        var e = el('p', 'empty-line');
        e.textContent = '찾는 서비스가 아직 없어요';
        list.appendChild(e);
      }
    }
    function setCat(c) {
      cat = c;
      Array.prototype.forEach.call(chips.children, function (b) {
        b.classList.toggle('on', b.textContent === c);
        b.setAttribute('aria-selected', b.textContent === c ? 'true' : 'false');
      });
      render();
    }
    CATS.forEach(function (c) {
      var b = el('button', 'chip-btn');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.textContent = c;
      b.addEventListener('click', function () { setCat(c); });
      chips.appendChild(b);
    });
    input.addEventListener('input', render);
    root.querySelector('[data-act="back"]').addEventListener('click', function () { back('me'); });
    root.querySelector('[data-act="add"]').addEventListener('click', function () {
      toast('시연 화면이라 새 서비스는 추가되지 않아요');
    });
    setCat('전체');
    show(root, '');
    if (!auto) return;

    // 자동 재생: 분류를 눌러 보고, 하나 연결하고, 검색해 봐요.
    function type(text, i) {
      if (i > text.length) return Promise.resolve();
      input.value = text.slice(0, i);
      render();
      return wait(260, t).then(function () { return type(text, i + 1); });
    }
    return wait(1800, t).then(function () {
      setCat('금융');
      return wait(1600, t);
    }).then(function () {
      var b = list.querySelector('.tog:not(.on)');
      if (b) b.click();
      return wait(1500, t);
    }).then(function () {
      setCat('전체');
      return wait(1200, t);
    }).then(function () {
      return type('예약', 1);
    }).then(function () {
      return wait(1800, t);
    }).then(function () {
      input.value = '';
      APPS[5].on = false;
      render();
    });
  }

  /* ── 6. 둘러보기 ── */
  var IDEAS = [
    { e: '✈️', t: '항공권 환불 받기', d: '지난달 결항된 항공편 환불이 아직 안 들어왔어요. 항공사에 대신 문의해서 받아 드릴게요.' },
    { e: '👶', t: '영유아 검진 예약', d: '검진 기간이 다음 달까지예요. 가까운 소아과에 가능한 시간을 알아보고 예약해 둘게요.' },
    { e: '🏃', t: '하프마라톤 접수', d: '봄 대회 접수가 다음 주에 열려요. 시간 맞춰 신청하고 연습 일정도 짜 드릴게요.' },
    { e: '💐', t: '결혼기념일 준비', d: '기념일이 3주 남았어요. 식당 예약과 꽃 배달을 미리 챙겨 둘게요.' },
    { e: '🛒', t: '유모차 가격 살피기', d: '찜해 두신 유모차 가격을 매일 확인하고 있어요. 원하시는 가격 아래로 내려가면 바로 알려 드릴게요.', tag: '지켜보는 중' },
    { e: '🌙', t: '수면 루틴 만들기', d: '요즘 잠드는 시간이 들쭉날쭉해요. 취침 알림을 맞추고 아침 일정을 가볍게 정리해 드릴게요.' }
  ];

  function playExplore(t) {
    var root = el('section', 'explore', '<h1 class="page-title">맡기실 만한 일</h1><div class="scroll"><div class="sug-list"></div></div>');
    var list = root.querySelector('.sug-list');
    IDEAS.forEach(function (it, i) {
      var b = el('button', 'sug',
        '<span class="sug-emo">' + it.e + '</span><span class="sug-txt"><span class="sug-title"><span>' + it.t + '</span>' +
        (it.tag ? '<span class="tag">' + it.tag + '</span>' : '') + '</span>' +
        '<span class="sug-desc" style="display:block">' + it.d + '</span></span>');
      b.type = 'button';
      b.style.animationDelay = (i * 50) + 'ms';
      b.addEventListener('click', function () { go('task', it); });
      list.appendChild(b);
    });
    show(root, 'explore');
    if (auto) return wait(4500, t);
  }

  function playTask(t, it) {
    var ch = buildChat('guni');
    show(ch.root, 'chat');
    return wait(500, t).then(function () {
      ch.state('thinking');
      return ch.say(t, '「' + it.t + '」, 지금부터 제가 맡아 볼게요. 필요한 것부터 확인하고 진행 상황을 알려 드릴게요.', 1200);
    }).then(function () { ch.state('working'); return wait(2600, t); })
      .then(function () { ch.state(''); });
  }

  /* ── 보관함 · 나 ── */
  function playLibrary() {
    var root = el('section', 'library',
      '<h1 class="page-title">보관함</h1><div class="center">' +
      '<svg class="empty-art" width="132" height="104" viewBox="0 0 132 104" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M22 46l12-26h64l12 26"/><path d="M22 46h28a16 16 0 0 0 32 0h28v36a8 8 0 0 1-8 8H30a8 8 0 0 1-8-8V46z"/>' +
      '<path d="M66 4v7M44 8l3 6M88 8l-3 6" opacity=".7"/></svg>' +
      '<p class="empty-title">아직 맡긴 일이 없어요</p>' +
      '<p class="empty-sub">대화에서 일을 맡기시면 끝난 일이 여기에 차곡차곡 모여요.</p></div>');
    show(root, 'library');
  }

  function playMe() {
    var linked = APPS.filter(function (a) { return a.on; }).length;
    var g = who('guni');
    var root = el('section', 'me',
      '<h1 class="page-title">나</h1><div class="scroll">' +
      '<div class="me-top"><button class="me-av" type="button" aria-label="캐릭터 꾸미기">' + mascot(g.spec, 100) + '</button>' +
      '<p class="me-name"></p><p class="me-sub">함께한 지 12일째예요 · 누르면 꾸밀 수 있어요</p>' +
      '<div class="level"><div class="level-row"><b>레벨 3</b><span>다음 레벨까지 일 2개</span></div><div class="bar"><i></i></div></div></div>' +
      '<div class="set-list">' +
      set('link', '앱 및 서비스 연결하기', linked + '개 연결됨', 'connect') +
      set('bell', '알림', '켜짐') +
      set('smile', '말투', '해요체') +
      set('lock', '개인정보와 권한', '') +
      set('help', '도움말', '') +
      set('restart', '처음부터 다시 보기', '', 'restart') +
      '</div></div>');
    root.style.setProperty('--c', g.bubble);
    root.querySelector('.me-name').textContent = g.name;
    root.querySelector('.me-av').addEventListener('click', function () { go('pick'); });
    Array.prototype.forEach.call(root.querySelectorAll('.set'), function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.go === 'restart') {
          profile = null;
          store.del(KEY_PROFILE);
          store.del(KEY_USER);
          go('splash', { next: 'signup' });
        } else if (b.dataset.go) go(b.dataset.go);
        else toast('시연 화면이라 이 설정은 열리지 않아요');
      });
    });
    show(root, 'me');
    setTimeout(function () { var i = root.querySelector('.bar i'); if (i) i.style.width = '62%'; }, 120);
  }
  function set(ic, label, sub, goTo) {
    return '<button class="set" type="button"' + (goTo ? ' data-go="' + goTo + '"' : '') + '><span class="set-ic">' + icon(ic, 19) + '</span>' +
      '<span class="set-txt">' + label + '</span><span class="set-sub">' + sub + '</span><span class="chev">' + icon('chevron', 18) + '</span></button>';
  }

  var ROUTES = {
    call: playCall, order: playOrder, browser: playBrowser, meet: playMeet,
    connect: playConnect, explore: playExplore, task: playTask, library: playLibrary, me: playMe
  };

  /* ── 탭 · 서랍 ── */
  var TABS = [
    { id: 'chat', label: '대화', ic: 'chat' },
    { id: 'explore', label: '둘러보기', ic: 'compass' },
    { id: 'library', label: '보관함', ic: 'box' },
    { id: 'me', label: '나', ic: 'user' }
  ];
  TABS.forEach(function (tb) {
    var b = el('button', 'tab', icon(tb.ic, 22) + '<span>' + tb.label + '</span>');
    b.type = 'button';
    b.dataset.tab = tb.id;
    b.addEventListener('click', function () { go(tb.id === 'chat' ? lastChat : tb.id); });
    tabbar.appendChild(b);
  });

  var CONVS = [
    { go: 'call', title: '요금제 바꾸기', sub: '구니 · 대신 전화', col: CH.guni.color },
    { go: 'order', title: '기숙사 준비물 주문', sub: '달이 · 주문', col: CH.dali.color },
    { go: 'browser', title: '제주 숙소 예약', sub: '콩이 · 브라우저', col: CH.kong.color },
    { go: 'meet', title: '토요일 등산 약속 잡기', sub: '구니와 현석님의 비서', col: CH.blue.color }
  ];
  function renderDrawer() {
    var list = document.getElementById('drawerList');
    var g = who('guni');
    list.textContent = '';
    CONVS.forEach(function (c) {
      var mine = c.go === 'call';
      var b = el('button', 'conv' + (c.go === route ? ' on' : ''),
        '<span class="conv-av" style="background:' + tint(mine ? g.color : c.col, 32) + '">' + mascot(mine ? g.spec : c.col, 30) + '</span>' +
        '<span class="conv-txt"><span class="conv-title" style="display:block">' + c.title + '</span><span class="conv-sub"></span></span>');
      b.querySelector('.conv-sub').textContent = mine ? g.name + ' · 대신 전화' : c.sub;
      b.type = 'button';
      b.dataset.go = c.go;
      b.addEventListener('click', function () { go(c.go); });
      list.appendChild(b);
    });
  }
  function openDrawer() { renderDrawer(); drawer.classList.add('open'); drawer.inert = false; }
  function closeDrawer() { drawer.classList.remove('open'); drawer.inert = true; }
  document.getElementById('scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDrawer(); });

  document.getElementById('sbRight').innerHTML = window.GuniUI.statusIcons;

  /* 데스크톱 창이 낮으면 폰 틀을 줄여서 다 보이게 */
  function fit() {
    if (window.innerWidth <= 480) { phone.style.transform = ''; return; }
    var s = Math.min(1, (window.innerHeight - 32) / 844, (window.innerWidth - 32) / 390);
    phone.style.transform = s < 1 ? 'scale(' + s.toFixed(4) + ')' : '';
  }
  window.addEventListener('resize', fit);
  fit();

  /* ── 시작 ── */
  function pause(ms) { return new Promise(function (r) { setTimeout(r, ms / speed); }); }
  function demoAll(i) {
    var mine = go(DEMO[i % DEMO.length]);
    return mine.then(function (r) { return pause(r && r.pause != null ? r.pause : 2400); }).then(function () { return demoAll(i + 1); });
  }

  /* 가입·캐릭터 고르기·음성 통화(onboard.js)가 화면을 더 등록한 뒤 start() 를 불러요. */
  function start() {
    var s = query.get('s');
    if (query.get('demo') === 'all') {
      auto = true;
      demoAll(0);
    } else if (SCREENS.indexOf(s) >= 0 && ROUTES[s]) {
      go(s, s === 'splash' ? { next: 'signup' } : undefined);
    } else if (ROUTES.splash) {
      go('splash', { next: profile ? 'call' : 'signup' });
    } else {
      go('call');
    }
  }

  window.GuniApp = {
    el: el, tint: tint, fmt: fmt, wait: wait, every: every, quiet: quiet, toast: toast, show: show, go: go,
    Stop: Stop, hooks: hooks, ROUTES: ROUTES, buildChat: buildChat, who: who, store: store, KEY_USER: KEY_USER,
    setProfile: setProfile, getProfile: function () { return profile; }, userName: userName,
    token: function () { return token; }, auto: function () { return auto; },
    phone: phone, view: view, reduceMotion: reduceMotion, speed: speed, start: start, query: query,
    back: back, SCREENS: SCREENS, DEMO: DEMO, CH: CH,
    linkedCount: function () { return APPS.filter(function (a) { return a.on; }).length; },
    forgetAll: function () { profile = null; store.del(KEY_PROFILE); store.del(KEY_USER); }
  };
})();
