/* 직원 포털 v0.5
   - 직원 전용 문(문틈 불빛) 로그인 화면, 장시간 무조작 자동 로그아웃(idle.js)
   - 로그인: ID → ID@LOGIN_DOMAIN 으로 Firebase 로그인 → staff/{uid} 실시간 구독
   - 문서 없음 / active 거짓 / 허용 외 role → 즉시 로그아웃 (fail-closed)
   - 화면 분기는 접근 통제가 아니다. 실제 보호는 각 앱 로그인과 Firestore 규칙이 담당한다. */
const C = window.PORTAL_CONFIG;
const $ = (s) => document.querySelector(s);
const FB_VER = '10.14.1';
const ID_RE = /^[a-z0-9._-]{3,32}$/i;

const params = new URLSearchParams(location.search);
const isLocal = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';

function show(name) {
  for (const v of ['wait', 'login', 'home']) $('#view-' + v).hidden = v !== name;
}

function setMsg(text, info) {
  const el = $('#login-msg');
  el.textContent = text || '';
  el.classList.toggle('info', !!info);
}

/* 화면 톤은 야간 하나로 고정한다. 창 불빛 비율만 시간대에 맞추고, 로컬 미리보기에서만 ?tone= 을 허용한다. */
const requestedTone = isLocal ? params.get('tone') : null;
const windowTone = window.Skyline.TONES.includes(requestedTone) ? requestedTone : window.Skyline.toneForHour(new Date().getHours());
window.Skyline.render($('#bldg'), windowTone);

/* 문틈 불빛 상태: idle / ready / busy / open */
function setSeam(state) {
  for (const id of ['view-wait', 'view-login']) $('#' + id).dataset.seam = state;
}
const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

/* 자동 로그아웃 기준. 프런트 PC처럼 콘솔을 계속 켜 두는 기기는 보스 확인 후 조정한다. */
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;   // 조작이 없는 시간
const IDLE_WARN_MS = 60 * 1000;           // 경고를 보여 주는 시간

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? '늦은 시간이네요' : h < 12 ? '좋은 아침이에요' : h < 18 ? '안녕하세요' : '수고 많으셨어요';
}

let homeShown = false;
let cameFromLogin = false;                // 이 화면에서 직접 로그인했을 때만 '문 열림' 연출을 쓴다
let signedIn = false;                     // 지연 렌더 중에 로그아웃되면 홈 화면을 그리지 않기 위한 표시
function renderHome(staff) {
  /* 로그인 화면에서 넘어올 때만 문이 열리듯 한 박자 쉰다. 이후 스냅샷 갱신은 즉시 반영. */
  if (!homeShown && cameFromLogin && !reducedMotion) {
    homeShown = true;
    setSeam('open');
    setTimeout(() => paintHome(staff), 380);
    return;
  }
  homeShown = true;
  paintHome(staff);
}

function paintHome(staff) {
  if (!signedIn && !(C.ALLOW_PREVIEW && isLocal && params.get('preview') === 'staff')) return;
  const name = typeof staff.name === 'string' && staff.name.trim() ? staff.name.trim() : '직원';
  $('#greet').textContent = greeting() + ', ' + name + '님';
  const apps = C.APPS.filter((a) => a.roles.includes(staff.role));
  window.Tiles.render($('#tiles'), apps, { pendingLabel: '준비 중' });
  show('home');
}

/* 미리보기: 로컬에서만, 로그인 없이 메뉴 화면 확인용 */
if (C.ALLOW_PREVIEW && isLocal && params.get('preview') === 'staff') {
  renderHome({ name: '미리보기', role: 'admin' });
} else {
  startAuth();
}

async function startAuth() {
  show('wait');
  let fb;
  try {
    const base = 'https://www.gstatic.com/firebasejs/' + FB_VER + '/';
    const [app, auth, fs] = await Promise.all([
      import(base + 'firebase-app.js'),
      import(base + 'firebase-auth.js'),
      import(base + 'firebase-firestore.js')
    ]);
    const a = app.initializeApp(C.FIREBASE);
    fb = { auth: auth.getAuth(a), db: fs.getFirestore(a), A: auth, F: fs };
  } catch (e) {
    show('login');
    setMsg('연결하지 못했어요. 네트워크를 확인한 뒤 새로고침해 주세요.');
    return; // 로그인 버튼은 비활성 유지 (fail-closed)
  }

  let unsubStaff = null;
  const stopStaff = () => { if (unsubStaff) { unsubStaff(); unsubStaff = null; } };

  /* 로그아웃은 두 번 눌러야 실행된다.
     예약 인입 콘솔과 같은 Firebase 세션을 쓰므로, 포털에서 로그아웃하면 열어 둔 콘솔 탭의 새 예약 알림도 멈춘다.
     실수로 누르는 것을 막기 위해 첫 번째 누름은 안내만 보여 주고 5초 안에 한 번 더 눌러야 한다. */
  const LOGOUT_LABEL = '로그아웃';
  const LOGOUT_ARMED_LABEL = '한 번 더 눌러 로그아웃';
  const LOGOUT_NOTE = '로그아웃하면 예약 인입 콘솔도 함께 로그아웃돼요. 열어 둔 콘솔 탭의 새 예약 알림도 멈춰요.';
  let logoutArmed = false;
  let logoutTimer = 0;

  function resetLogout() {
    logoutArmed = false;
    clearTimeout(logoutTimer);
    logoutTimer = 0;
    const btn = $('#logout');
    btn.textContent = LOGOUT_LABEL;
    btn.classList.remove('warn');
    $('#logout-note').textContent = '';
  }

  function armLogout() {
    logoutArmed = true;
    const btn = $('#logout');
    btn.textContent = LOGOUT_ARMED_LABEL;
    btn.classList.add('warn');
    $('#logout-note').textContent = LOGOUT_NOTE;
    clearTimeout(logoutTimer);
    logoutTimer = setTimeout(resetLogout, 5000);
  }

  /* ── 자동 로그아웃 경고창 ── */
  const dlg = $('#idle-dlg');
  let dlgReturnFocus = null;
  function showIdleWarn(sec) {
    $('#idle-sec').textContent = String(sec);
    if (!dlg.hidden) return;
    dlgReturnFocus = document.activeElement;
    dlg.hidden = false;
    $('#idle-keep').focus();
  }
  function hideIdleWarn() {
    if (dlg.hidden) return;
    dlg.hidden = true;
    if (dlgReturnFocus && dlgReturnFocus.focus && document.contains(dlgReturnFocus)) dlgReturnFocus.focus();
    dlgReturnFocus = null;
  }
  /* 경고창 안에서만 Tab 이동, Esc는 아무것도 하지 않는다(연장은 버튼으로만) */
  dlg.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab') return;
    const items = [$('#idle-keep'), $('#idle-out')];
    const i = items.indexOf(document.activeElement);
    ev.preventDefault();
    items[(i + (ev.shiftKey ? items.length - 1 : 1)) % items.length].focus();
  });
  $('#idle-keep').addEventListener('click', () => window.Idle.extend());
  $('#idle-out').addEventListener('click', () => deny(''));

  let idleOn = false;
  function startIdle() {
    if (idleOn) return;
    idleOn = true;
    window.Idle.start({
      timeoutMs: IDLE_TIMEOUT_MS, warnMs: IDLE_WARN_MS,
      onWarn: showIdleWarn, onResume: hideIdleWarn,
      onExpire: () => deny('오래 쓰지 않아 로그아웃했어요. 다시 들어와 주세요.', true)
    });
  }
  function stopIdle() { idleOn = false; window.Idle.stop(); hideIdleWarn(); }

  async function deny(message, info) {
    signedIn = false;
    homeShown = false;
    cameFromLogin = false;
    stopIdle();
    /* 같은 브라우저의 다른 탭·앱이 로그아웃을 알아챌 수 있도록 표시를 남긴다(앱 쪽 수신은 후속 작업). */
    try { localStorage.setItem('ha_logout', String(Date.now())); } catch (e) { /* 저장소 차단 시 생략 */ }
    resetLogout();
    stopStaff();
    try { await fb.A.signOut(fb.auth); } catch (e) { /* 이미 로그아웃 상태 */ }
    show('login');
    setSeam('idle');
    syncReady();
    setMsg(message, !!info);
  }

  /* ── 매일 저녁 8시 30분 자동 만료 (ha-bridge.js 의 규칙) ──
     로그인 시각(auth_time)과 서버 시각(강제 갱신한 토큰의 iat)은 Firebase 가 정한 값이다.
     PC를 끄고 다음 날 켜서 어제 로그인이 남아 있으면 화면을 그리기 전에 여기서 막는다. */
  const CUT = window.HaBridge && window.HaBridge.cutoff;
  let authTimeMs = 0;
  let lastForce = 0;
  async function cutoffExpired(user, force) {
    if (!CUT || !user) return false;
    try {
      if (force || !authTimeMs) {
        const r = await user.getIdTokenResult(true);
        authTimeMs = Number(r.claims.auth_time) * 1000;
        lastForce = Date.now();
        return CUT.claimsExpired(r.claims, Date.now());
      }
      return CUT.expired(authTimeMs, Date.now());
    } catch (e) {
      /* 서버 갱신 실패(오프라인 등): 저장된 토큰의 로그인 시각으로 기기 시계 판정. 그것도 못 읽으면 막지 않는다(오류로 업무가 막히는 것을 피함). */
      try {
        if (!authTimeMs) authTimeMs = Number((await user.getIdTokenResult()).claims.auth_time) * 1000;
        return CUT.expired(authTimeMs, Date.now());
      } catch (e2) { return false; }
    }
  }
  async function cutoffTick() {
    const user = fb.auth.currentUser;
    if (!user || !signedIn) return;
    if (await cutoffExpired(user, Date.now() - lastForce > 10 * 60 * 1000)) deny(CUT.MSG, true);
  }
  setInterval(cutoffTick, 30000);
  document.addEventListener('visibilitychange', cutoffTick);
  window.addEventListener('focus', cutoffTick);
  window.addEventListener('pageshow', cutoffTick);

  fb.A.onAuthStateChanged(fb.auth, async (user) => {
    stopStaff();
    authTimeMs = 0;
    if (!user) { signedIn = false; stopIdle(); show('login'); setSeam('idle'); syncReady(); return; }
    show('wait');
    if (await cutoffExpired(user, true)) return deny(CUT.MSG, true);
    stopStaff();
    unsubStaff = fb.F.onSnapshot(
      fb.F.doc(fb.db, 'staff', user.uid),
      (snap) => {
        const st = snap.exists() ? snap.data() : null;
        if (!st) return deny('직원 정보를 찾지 못했어요. 점장에게 문의해 주세요.');
        if (!st.active) return deny('사용이 중지된 계정이에요. 점장에게 문의해 주세요.');
        if (!C.ALLOWED_ROLES.includes(st.role)) return deny('이 계정으로는 들어갈 수 없어요. 점장에게 문의해 주세요.');
        signedIn = true;
        startIdle();
        renderHome(st);
      },
      () => deny('계정 정보를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.')
    );
  });

  /* 아이디·비밀번호가 둘 다 채워지면 문틈 불빛이 밝아진다 */
  function syncReady() {
    $('#login-btn').disabled = false;
    if ($('#view-login').dataset.seam === 'busy' || $('#view-login').dataset.seam === 'open') return;
    setSeam($('#uid').value.trim() && $('#upw').value ? 'ready' : 'idle');
  }
  $('#uid').addEventListener('input', syncReady);
  $('#upw').addEventListener('input', syncReady);

  $('#login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = $('#uid').value.trim();
    const pw = $('#upw').value;
    if (!ID_RE.test(id)) return setMsg('아이디는 영문·숫자 3자 이상으로 입력해 주세요.');
    if (!pw) return setMsg('비밀번호를 입력해 주세요.');
    const btn = $('#login-btn');
    btn.disabled = true;
    setSeam('busy');
    cameFromLogin = true;
    setMsg('확인하고 있어요…', true);
    try {
      await fb.A.signInWithEmailAndPassword(fb.auth, id + '@' + C.LOGIN_DOMAIN, pw);
      $('#upw').value = '';
      setMsg('');
    } catch (e) {
      const code = e && e.code;
      $('#upw').value = '';
      cameFromLogin = false;
      setSeam('idle');
      syncReady();
      if (code === 'auth/too-many-requests') setMsg('시도가 너무 많았어요. 잠시 뒤에 다시 해 주세요.');
      else if (code === 'auth/network-request-failed') setMsg('네트워크가 불안정해요. 연결을 확인해 주세요.');
      else setMsg('아이디 또는 비밀번호를 다시 확인해 주세요.');
    }
  });

  $('#logout').addEventListener('click', () => {
    if (!logoutArmed) return armLogout();
    deny('');
  });
  /* 다른 곳을 누르거나 Esc를 누르면 확인 상태를 해제한다 */
  document.addEventListener('click', (ev) => { if (logoutArmed && !ev.target.closest('#logout')) resetLogout(); });
  document.addEventListener('keydown', (ev) => { if (logoutArmed && ev.key === 'Escape') resetLogout(); });
}
