/* 직원 포털 v0.5
   - 직원 전용 문(문틈 불빛) 로그인 화면, 매일 저녁 8시 30분(한국시간) 자동 만료
   - 로그인: ID → ID@LOGIN_DOMAIN 으로 Firebase 로그인 → staff/{uid} 실시간 구독
   - 문서 없음 / active 거짓 / 허용 외 role → 즉시 로그아웃 (fail-closed)
   - 화면 분기는 접근 통제가 아니다. 실제 보호는 각 앱 로그인과 Firestore 규칙이 담당한다. */
const C = window.PORTAL_CONFIG;
const $ = (s) => document.querySelector(s);
const FB_VER = '10.14.1';
const ID_RE = /^[a-z0-9._-]{3,32}$/i;
const SU_ID_RE = /^[a-z0-9]{4,20}$/;     // 가입 신청 아이디: Firestore 규칙(signupRequests)과 같은 형식
const SU_PHONE_RE = /^01[0-9]{8,9}$/;

const params = new URLSearchParams(location.search);
const isLocal = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';

let curView = '';
function show(name) {
  curView = name;
  for (const v of ['wait', 'login', 'signup', 'done', 'home']) $('#view-' + v).hidden = v !== name;
  document.body.dataset.view = (name === 'signup' || name === 'done') ? 'login' : name;   // 로그인 화면은 넓은 구성, 홈은 기존 폭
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


function greeting() {
  const h = new Date().getHours();
  return h < 5 ? '늦은 시간이네요' : h < 12 ? '좋은 아침이에요' : h < 18 ? '안녕하세요' : '수고 많으셨어요';
}

let homeShown = false;
let cameFromLogin = false;                // 이 화면에서 직접 로그인했을 때만 '문 열림' 연출을 쓴다
let applying = false;                     // 가입 신청 중에는 직원 확인(staff 문서 조회)을 건너뛴다. 신청서를 쓰기 전에 로그아웃되는 것을 막기 위함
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

  async function deny(message, info) {
    const wasIn = signedIn;
    signedIn = false;
    homeShown = false;
    cameFromLogin = false;
    /* 같은 브라우저의 다른 탭·앱이 로그아웃을 알아챌 수 있도록 표시를 남긴다. 직원으로 들어와 있던 세션이 끝날 때만 남긴다
       (승인 대기·반려 같은 사람이 로그인에 실패한 경우에 다른 직원의 탭을 로그아웃시키지 않기 위함). */
    if (wasIn) { try { localStorage.setItem('ha_logout', String(Date.now())); } catch (e) { /* 저장소 차단 시 생략 */ } }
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
    if (applying) return;                                  // 가입 신청 중: 신청서를 다 쓸 때까지 직원 확인·화면 전환을 하지 않는다
    if (!user && (curView === 'signup' || curView === 'done')) return;   // 신청 화면에서 로그아웃 신호가 와도 화면을 유지
    if (!user) {
      signedIn = false; show('login'); setSeam('idle'); syncReady();
      /* 앱에서 8시 30분 만료로 넘어온 경우에만 안내를 보여 준다(고정 문구만 사용, 주소 값을 그대로 쓰지 않는다) */
      if (params.get('m') === 'cut' && CUT) { setMsg(CUT.MSG, true); try { history.replaceState(null, '', location.pathname); } catch (e) { /* 무시 */ } }
      return;
    }
    show('wait');
    if (await cutoffExpired(user, true)) return deny(CUT.MSG, true);
    stopStaff();
    unsubStaff = fb.F.onSnapshot(
      fb.F.doc(fb.db, 'staff', user.uid),
      (snap) => {
        const st = snap.exists() ? snap.data() : null;
        if (!st) return explainNoStaff(user);
        if (!st.active) return deny('사용이 중지된 계정이에요. 점장에게 문의해 주세요.');
        if (!C.ALLOWED_ROLES.includes(st.role)) return deny('이 계정으로는 들어갈 수 없어요. 점장에게 문의해 주세요.');
        signedIn = true;
        renderHome(st);
      },
      () => deny('계정 정보를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.')
    );
  });

  /* staff 문서가 없는 사람: 가입 신청 상태를 보고 알맞은 안내를 한다(어느 경우든 로그아웃 — 승인 전에는 아무 데도 못 들어간다) */
  async function explainNoStaff(user) {
    let msg = '직원 정보를 찾지 못했어요. 점장에게 문의해 주세요.';
    try {
      const r = await fb.F.getDoc(fb.F.doc(fb.db, 'signupRequests', user.uid));
      if (!r.exists()) msg = '가입 신청이 끝나지 않았어요. 「처음이에요 · 가입 신청」에서 같은 아이디로 다시 신청해 주세요.';
      else {
        const d = r.data(), st = d.status;
        const t0 = d.createdAt && d.createdAt.toMillis ? d.createdAt.toMillis() : 0;
        if (st === 'pending' && t0 && Date.now() - t0 > 7 * 864e5) msg = '신청 기간(7일)이 지났어요. 다시 신청해 주세요.';
        else if (st === 'pending') msg = '아직 승인을 기다리고 있어요. 점장이 확인하면 들어올 수 있어요.';
        else if (st === 'rejected') msg = '가입 신청이 반려됐어요. 점장에게 문의해 주세요.';
      }
    } catch (e) { /* 조회 실패: 기본 안내 */ }
    deny(msg, true);
  }

  /* ── 가입 신청 ──
     비밀번호는 Firebase 가 해시로 보관한다(우리 쪽에는 저장하지 않음). 신청서(signupRequests/{uid})에는 이름·전화번호·아이디만 남는다.
     신청이 끝나면 즉시 로그아웃한다. staff 문서가 생기기 전에는 어떤 데이터도 읽을 수 없다(Firestore 규칙). */
  const suMsg = (text, info) => { const el = $('#signup-msg'); el.textContent = text || ''; el.classList.toggle('info', !!info); };
  $('#go-signup').addEventListener('click', () => { setMsg(''); suMsg(''); show('signup'); $('#su-name').focus(); });
  $('#back-login').addEventListener('click', () => { show('login'); $('#uid').focus(); });
  $('#done-back').addEventListener('click', () => { show('login'); $('#uid').focus(); });
  $('#signup-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (applying) return;
    const name = $('#su-name').value.trim().replace(/\s+/g, ' ');
    const phone = $('#su-phone').value.replace(/[\s-]/g, '');
    const id = $('#su-id').value.trim().toLowerCase();
    const pw = $('#su-pw').value, pw2 = $('#su-pw2').value;
    if (name.length < 2 || name.length > 20) return suMsg('이름을 2~20자로 입력해 주세요.');
    if (!SU_PHONE_RE.test(phone)) return suMsg('전화번호를 숫자만 정확히 입력해 주세요. 예: 01012345678');
    if (!SU_ID_RE.test(id)) return suMsg('아이디는 영문 소문자·숫자 4~20자로 입력해 주세요.');
    if (pw.length < 10) return suMsg('비밀번호는 10자 이상으로 입력해 주세요.');
    if (pw !== pw2) return suMsg('비밀번호가 서로 달라요. 다시 확인해 주세요.');
    const btn = $('#signup-btn');
    btn.disabled = true; applying = true; suMsg('신청서를 보내고 있어요…', true);
    const email = id + '@' + C.LOGIN_DOMAIN;
    let created = false;
    try {
      let cred;
      try {
        cred = await fb.A.createUserWithEmailAndPassword(fb.auth, email, pw);
        created = true;
      } catch (e) {
        if (!e || e.code !== 'auth/email-already-in-use') throw e;
        /* 같은 아이디가 이미 있다: 신청이 끝나지 못한 본인의 계정이면 같은 비밀번호로 이어서 신청한다 */
        try { cred = await fb.A.signInWithEmailAndPassword(fb.auth, email, pw); } catch (e2) { throw e; }
        const [st, rq] = await Promise.all([
          fb.F.getDoc(fb.F.doc(fb.db, 'staff', cred.user.uid)),
          fb.F.getDoc(fb.F.doc(fb.db, 'signupRequests', cred.user.uid))
        ]);
        if (st.exists() || rq.exists()) { await fb.A.signOut(fb.auth); suMsg('이미 쓰고 있는 아이디예요. 다른 아이디로 신청해 주세요.'); return; }
      }
      await fb.F.setDoc(fb.F.doc(fb.db, 'signupRequests', cred.user.uid), { name, phone, loginId: id, status: 'pending', createdAt: fb.F.serverTimestamp() });
      ['su-name', 'su-phone', 'su-id', 'su-pw', 'su-pw2'].forEach((k) => { $('#' + k).value = ''; });
      suMsg('');
      await fb.A.signOut(fb.auth);
      show('done');
      $('#view-done').focus();
    } catch (e) {
      const code = e && e.code;
      try { await fb.A.signOut(fb.auth); } catch (e3) { /* 이미 로그아웃 */ }
      if (code === 'auth/email-already-in-use') suMsg('이미 쓰고 있는 아이디예요. 다른 아이디로 신청해 주세요.');
      else if (code === 'auth/weak-password') suMsg('비밀번호가 너무 약해요. 10자 이상으로 더 길게 만들어 주세요.');
      else if (code === 'auth/too-many-requests') suMsg('시도가 너무 많았어요. 잠시 뒤에 다시 해 주세요.');
      else if (code === 'auth/network-request-failed') suMsg('네트워크가 불안정해요. 연결을 확인한 뒤 다시 신청해 주세요.');
      else if (created) suMsg('신청서를 저장하지 못했어요. 같은 아이디·비밀번호로 한 번 더 신청해 주세요.');
      else suMsg('신청하지 못했어요. 잠시 뒤에 다시 해 주세요.');
    } finally { applying = false; btn.disabled = false; }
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
