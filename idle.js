/* 직원 포털 — 장시간 무조작 자동 로그아웃
   - 기준 시간은 Date.now() 차이로 계산한다. 백그라운드 탭의 타이머 지연·절전 복귀에도 시간이 어긋나지 않는다.
   - 같은 브라우저의 다른 탭(포털 탭, 그리고 나중에 붙일 다른 앱)의 조작은 localStorage 'ha_activity' 로 서로 알린다.
   - 경고가 뜬 뒤에는 '계속 사용' 버튼만 연장으로 인정한다(마우스가 스친 것만으로는 연장하지 않는다).
   - 이 파일은 화면 편의 기능이다. 서버 세션을 끊는 것은 Firebase signOut(app.js)이 담당한다. */
(function () {
  'use strict';
  var KEY = 'ha_activity';
  var EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
  var st = null;

  function lsSet(v) { try { localStorage.setItem(KEY, String(v)); } catch (e) { /* 저장소 차단 시 이 탭 안에서만 동작 */ } }

  function stop() {
    if (!st) return;
    clearInterval(st.timer);
    EVENTS.forEach(function (n) { window.removeEventListener(n, st.onAct, true); });
    window.removeEventListener('storage', st.onStorage);
    document.removeEventListener('visibilitychange', st.onVis);
    window.removeEventListener('focus', st.onVis);
    window.removeEventListener('pageshow', st.onVis);
    st = null;
  }

  /* opts: { timeoutMs, warnMs, onWarn(remainingSec), onResume(), onExpire() } */
  function start(opts) {
    stop();
    var now = Date.now();
    var s = {
      last: now, warnAt: 0, warning: false, lastWrite: 0, done: false,
      timeoutMs: opts.timeoutMs, warnMs: opts.warnMs, o: opts
    };
    function mark(t) {
      s.last = t;
      if (t - s.lastWrite > 5000) { s.lastWrite = t; lsSet(t); }
    }
    s.onAct = function () {
      if (s.done || s.warning) return;           // 경고 중에는 버튼으로만 연장
      mark(Date.now());
    };
    s.onStorage = function (ev) {
      if (s.done || ev.key !== KEY) return;
      var v = Number(ev.newValue) || 0;
      if (v > s.last && v <= Date.now() + 2000) {
        if (s.warning && v > s.warnAt) { s.warning = false; s.o.onResume(); } // 다른 탭에서 조작이 있었다 = 자리에 있다
        if (!s.warning) s.last = v;
      }
    };
    s.check = function () {
      if (s.done) return;
      var t = Date.now(), idle = t - s.last;
      if (idle < 0) { s.last = t; idle = 0; }     // 시계가 뒤로 갔으면 조작으로 본다
      if (idle >= s.timeoutMs + s.warnMs) { s.done = true; s.o.onExpire(); return; }
      if (idle >= s.timeoutMs) {
        if (!s.warning) { s.warning = true; s.warnAt = t; }
        s.o.onWarn(Math.max(0, Math.ceil((s.timeoutMs + s.warnMs - idle) / 1000)));
      } else if (s.warning) { s.warning = false; s.o.onResume(); }
    };
    s.onVis = function () { s.check(); };
    s.extend = function () {
      if (s.done) return;
      var t = Date.now();
      s.warning = false; s.last = t; s.lastWrite = t; lsSet(t);
      s.o.onResume();
    };
    EVENTS.forEach(function (n) { window.addEventListener(n, s.onAct, { capture: true, passive: true }); });
    window.addEventListener('storage', s.onStorage);
    document.addEventListener('visibilitychange', s.onVis);
    window.addEventListener('focus', s.onVis);
    window.addEventListener('pageshow', s.onVis);
    s.timer = setInterval(s.check, 1000);
    st = s;
    mark(now);
  }

  window.Idle = {
    start: start,
    stop: stop,
    extend: function () { if (st) st.extend(); }
  };
})();
