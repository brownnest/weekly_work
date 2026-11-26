import { bannerAlt, APP_TITLE } from './core-values.js';
import { api, ApiError, NetworkError, latestFromConflict, latestCommentFromConflict, latestEventFromConflict } from './api.js';
import {
  describeCapabilities, normalizeAccount, accountsFromResponse,
  isValidYmd, isValidMonth, fridayOfWeek, monthOf, shiftMonth, monthTitle, monthGrid, longDate,
  eventDateRange, WEEKDAYS_MON_FIRST, CONTENT_MAX, charCount, addDays, daysBetween,
  TITLE_MAX, formatKstDateTime, validateTaskInput, taskStatusView,
  GROUP_ALL_LABEL, resolveGroupFilter, filterTasksByGroup, canConfirmTask,
  KIND_LABELS, shortDate, deriveTarget, reportTargetLabel, sourceBadgeLabel, deriveView, existingFromDuplicate,
  carryCandidateLabel,
  COMMENT_MAX, commentScopeNote, validateCommentBody, commentEdited, commentDate,
  EVENT_TITLE_MAX, EVENT_LOCATION_MAX, EVENT_DESCRIPTION_MAX, ATTENDEE_NAME_MAX, ATTENDEES_MAX, RECURRENCE_COUNT_MAX,
  RECURRENCE_FREQ_LABELS, RECURRENCE_END_LABELS, isValidHm, parseAttendees, addMinutesHm, eventWhenText, recurrencePreview,
  validateEventInput, placeOccurrences,
} from './format.js';

const main = document.getElementById('main');

// 화면 전환 시 로그인 화면에 한 번 보여줄 안내 문구
let pendingNotice = null;
// 저장·삭제 후 이동한 화면에 한 번 보여줄 완료 안내 { text, hash }
let pendingFlash = null;
// 화면 전환 순번: 늦게 도착한 이전 화면의 응답이 현재 화면을 덮어쓰지 않게 한다.
let routeSeq = 0;
// 좌측 팀 링크용 팀 목록(/api/calendars의 kind=team 항목에서 얻는다)
let teamsCache = null;

const INACTIVE_NOTICE = '사용 중지된 계정입니다. 다른 계정으로 로그인해 주세요.';
const RETURN_KEY = 'ww_return_hash';
const CALENDAR_KEY = 'ww_calendar_id'; // 캘린더 드롭다운 선택(같은 탭 세션 동안 유지)

function loadSavedCalendar() {
  try { return sessionStorage.getItem(CALENDAR_KEY); } catch { return null; }
}
function saveCalendar(id) {
  try { sessionStorage.setItem(CALENDAR_KEY, id); } catch { /* 저장 실패 시 다음 진입은 기본값(재무팀) */ }
}

// ---------- 공통 유틸 ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'testid') node.setAttribute('data-testid', v);
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of domKids(children)) {
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// DOM 자식 목록 정리: 배열을 펼치고 null·undefined·false를 뺀다. DOM의 replaceChildren/append는 null을 글자 'null'로 넣으므로
// (D7-01 '현재 상태 nullnull') 화면 코드는 노드.replaceChildren/append 대신 항상 put/add를 쓴다.
function domKids(list) {
  return list.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
}
// node의 자식을 kids로 바꾼다(빈 호출 = 비우기). node가 없으면 아무것도 하지 않는다.
function put(node, ...kids) {
  if (node) node.replaceChildren(...domKids(kids));
}
// node 끝에 kids를 붙인다.
function add(node, ...kids) {
  if (node) node.append(...domKids(kids));
}

function setView(...nodes) {
  put(main, ...nodes);
}

// 단일 카드 화면(작성·상세·수정·일정·없는 경로)을 팀 화면과 같은 배치(왼쪽 홈·팀 탐색 + 본문)로 표시한다.
// 팀 목록이 아직 없으면 카드만 먼저 보여주고, 목록을 받은 뒤 같은 화면이면 탐색을 붙인다(실패하면 카드만 유지).
// node는 요소 하나 또는 요소 배열(내 정보처럼 카드가 여러 개인 화면). 로그인 후 모든 화면(오류 안내 포함)은 이 함수로 그린다.
function setPage(node, activeId = null) {
  const nodes = [].concat(node);
  const wrap = (teams) => el('div', { class: 'layout' }, teamNav(teams, activeId), el('div', { class: 'layout__main' }, ...nodes));
  if (teamsCache) {
    setView(wrap(teamsCache));
    return;
  }
  setView(...nodes);
  const seq = routeSeq;
  loadTeams().then((teams) => {
    if (seq !== routeSeq || nodes[0].parentElement !== main) return;
    const focused = document.activeElement;
    setView(wrap(teams));
    if (focused && focused !== document.body && nodes.some((n) => n.contains(focused))) focused.focus({ preventScroll: true });
  }).catch(() => { /* 탐색 없이 카드만 표시 */ });
}

function setTitle(sub) {
  document.title = sub ? `${sub} · ${APP_TITLE}` : APP_TITLE;
}

function navigate(hash, { replace = false } = {}) {
  if (location.hash === hash) {
    route();
    return;
  }
  if (replace) {
    history.replaceState(null, '', hash);
    route();
  } else {
    location.hash = hash; // hashchange → route()
  }
}

// 화면을 다시 그리지 않고 주소만 바꾼다(캘린더 월·캘린더 선택 등).
function replaceHashSilently(hash) {
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

// 배너의 사용자 칩은 4단계 G6에서 제거했다. 현재 사용자는 #/me(주소로만), 계정 전환은 #/login에서 한다.

function loadingBox(text) {
  return el('p', { class: 'loading', role: 'status', testid: 'loading', text });
}

function networkErrorBox(message, onRetry) {
  return el('div', { class: 'alert alert--error', role: 'alert', testid: 'network-error' },
    el('p', { text: message }),
    el('button', { type: 'button', class: 'btn', testid: 'retry-button', onclick: onRetry, text: '다시 시도' }),
  );
}

function errorBox(message, { testid = 'load-error', onRetry, links = [] } = {}) {
  return el('div', { class: 'alert alert--error', role: 'alert', testid },
    el('p', { text: message }),
    el('div', { class: 'btn-row' },
      onRetry ? el('button', { type: 'button', class: 'btn', testid: 'retry-button', onclick: onRetry, text: '다시 시도' }) : null,
      ...links.map(([href, text, tid]) => el('a', { class: 'btn', href, testid: tid, text })),
    ),
  );
}

function rememberReturn() {
  const h = location.hash;
  if (h && h.startsWith('#/') && h !== '#/login') sessionStorage.setItem(RETURN_KEY, h);
}

function consumeReturn() {
  const h = sessionStorage.getItem(RETURN_KEY);
  sessionStorage.removeItem(RETURN_KEY);
  return h && h.startsWith('#/') && h !== '#/login' ? h : '#/';
}

// 인증 관련 오류면 로그인으로 보내고 true를 반환한다.
function redirectIfAuthError(err) {
  if (err instanceof ApiError && err.status === 401) {
    rememberReturn();
    navigate('#/login', { replace: true });
    return true;
  }
  if (err instanceof ApiError && err.status === 403 && err.code === 'ACCOUNT_INACTIVE') {
    pendingNotice = INACTIVE_NOTICE;
    navigate('#/login', { replace: true });
    return true;
  }
  return false;
}

// API 오류를 한국어 안내로 바꿔 화면에 그린다. 401·사용 중지는 로그인으로 이동.
// 로그인 후 화면의 오류는 왼쪽 탐색(홈·팀 링크)과 함께 표시한다(setPage). 사용자 확인(/api/me) 자체가
// 실패한 경우(bare)는 로그인 여부를 모르므로 탐색 없이 안내만 표시한다.
function showLoadError(err, retry, { notFound, activeId = null, bare = false } = {}) {
  if (redirectIfAuthError(err)) return;
  const show = (node) => (bare ? setView(node) : setPage(node, activeId));
  if (err instanceof NetworkError) {
    show(networkErrorBox(err.message, retry));
    return;
  }
  if (err instanceof ApiError && err.status === 404 && notFound) {
    show(notFound);
    return;
  }
  if (err instanceof ApiError && err.status === 403) {
    show(errorBox(`접근 권한이 없습니다. ${err.message}`, { testid: 'forbidden-error', links: [['#/', '첫 화면으로', 'go-home']] }));
    return;
  }
  show(errorBox(err.message || '화면을 불러오지 못했습니다.', { onRetry: retry, links: [['#/', '첫 화면으로', 'go-home']] }));
}

// 현재 사용자를 서버에서 다시 확인한다. 실패 시 화면을 처리하고 null을 반환한다.
async function requireMe(seq, retry) {
  try {
    const me = await api.getMe();
    if (seq !== routeSeq) return null;
    return me;
  } catch (err) {
    if (seq !== routeSeq) return null;
    showLoadError(err, retry, { bare: true }); // 401·사용 중지는 여기서 로그인으로 이동
    return null;
  }
}

async function loadTeams() {
  if (teamsCache) return teamsCache;
  const data = await api.getCalendars();
  teamsCache = teamsFromCalendars(data);
  return teamsCache;
}

function teamsFromCalendars(data) {
  return (data.calendars || [])
    .filter((c) => c.kind === 'team' && c.team_id != null)
    .map((c) => ({ team_id: c.team_id, name: c.name }));
}

// 왼쪽 탐색: 팀 링크(기획팀/재무팀/준법팀)만. 홈(첫 화면 캘린더)은 상단 배너 링크(#/)로 이동한다.
// 다른 팀 링크는 group 없이(전체로 시작). activeId가 팀이면 그 팀을 현재 위치로 강조한다.
function teamNav(teams, activeId) {
  return el('nav', { class: 'side', testid: 'team-nav', 'aria-label': '팀 바로가기' },
    el('ul', { class: 'side__list' },
      teams.map((t) => el('li', {},
        el('a', {
          href: `#/team/${t.team_id}`,
          class: String(t.team_id) === String(activeId) ? 'side__link is-active' : 'side__link',
          'aria-current': String(t.team_id) === String(activeId) ? 'page' : null,
          testid: `team-link-${t.team_id}`,
          text: t.name,
        })))),
  );
}

function parseHash() {
  const raw = location.hash || '#/';
  const body = raw.startsWith('#') ? raw.slice(1) : raw;
  const qi = body.indexOf('?');
  const path = (qi >= 0 ? body.slice(0, qi) : body) || '/';
  const query = new URLSearchParams(qi >= 0 ? body.slice(qi + 1) : '');
  const segs = path.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  return { path, segs, query };
}

// ---------- 라우팅 ----------

function route() {
  const seq = ++routeSeq;
  setTitle('');
  const { segs, query } = parseHash();
  const [a, b, c] = segs;

  if (a === 'login' && segs.length === 1) return renderLogin(seq);
  if (segs.length === 0) return renderHome(seq, query);
  if (a === 'me' && segs.length === 1) return renderMe(seq);
  if (a === 'team' && b && segs.length === 2) return renderTeam(seq, b, query);
  if (a === 'team' && b && c === 'new' && segs.length === 3) return renderTaskNew(seq, b, query);
  if (a === 'task' && b && segs.length === 2) return renderTaskDetail(seq, b, query);
  if (a === 'task' && b && c === 'edit' && segs.length === 3) return renderTaskEdit(seq, b, query);
  if (a === 'calendar' && b === 'new' && segs.length === 2) return renderEventNew(seq, query);
  if (a === 'calendar' && b === 'event' && c && segs.length === 3) return renderEventDetail(seq, c, query);
  if (a === 'calendar' && b === 'event' && c && segs[3] === 'edit' && segs.length === 4) return renderEventEdit(seq, c, query);
  return renderNotFound(seq);
}

// ---------- 로그인(계정 전환) 화면 ----------

async function renderLogin(seq) {
  setTitle('계정 전환');
  const notice = pendingNotice;
  pendingNotice = null;

  // tabindex=-1: 오류 발생 시 포커스를 옮겨 화면 밖에 있어도 사용자가 보게 한다.
  const errBox = el('div', { class: 'alert alert--error', role: 'alert', testid: 'login-error', tabindex: '-1', hidden: true });
  const listArea = el('div', { testid: 'account-list-area' }, loadingBox('계정 목록을 불러오는 중입니다…'));

  setView(el('section', { class: 'card', testid: 'login-view', 'aria-labelledby': 'login-title' },
    el('h1', { id: 'login-title', text: '계정 전환' }),
    el('p', { class: 'dev-notice', testid: 'login-dev-notice' },
      el('strong', { text: '로컬 개발용 가상 계정 전환' }),
      ' — 실제 임직원 계정이 아닌 가상 계정입니다. 운영 로그인 방식은 회사 서버 이전 단계에서 결정됩니다. 이미 로그인한 상태라면 계정을 선택하는 순간 그 계정으로 바뀝니다(기존 로그인은 종료).'),
    notice ? el('div', { class: 'alert alert--warn', role: 'alert', testid: 'login-notice', text: notice }) : null,
    errBox,
    listArea,
  ));

  // G6: 로그인 상태에서도 이 화면을 열 수 있다. 화면에 들어온 것만으로는 로그아웃하지 않고,
  // 계정을 선택하면 서버가 기존 세션을 폐기하고 새 세션을 만든다(/api/dev/login).

  let accounts;
  try {
    accounts = accountsFromResponse(await api.getDevAccounts()).map(normalizeAccount);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err instanceof NetworkError) {
      put(listArea, networkErrorBox(err.message, () => renderLogin(seq)));
    } else if (err instanceof ApiError && err.status === 404) {
      put(listArea, el('div', { class: 'alert alert--error', role: 'alert', testid: 'accounts-error',
        text: '가상 계정 전환은 로컬 개발 모드에서만 사용할 수 있습니다.' }));
    } else {
      put(listArea, el('div', { class: 'alert alert--error', role: 'alert', testid: 'accounts-error', text: err.message }));
    }
    return;
  }
  if (seq !== routeSeq) return;

  if (accounts.length === 0) {
    put(listArea, el('p', { class: 'muted', testid: 'account-list-empty', text: '등록된 가상 계정이 없습니다.' }));
    return;
  }

  const buttons = [];
  const showError = (msg) => {
    errBox.textContent = msg;
    errBox.hidden = false;
  };
  // 오류 상자는 표 위에 있어 목록 아래쪽 버튼을 누르면 화면 밖에 있을 수 있다.
  const revealError = () => {
    errBox.focus({ preventScroll: true });
    errBox.scrollIntoView({ block: 'center' });
  };

  async function onSelect(account, button) {
    errBox.hidden = true;
    buttons.forEach((b) => { b.disabled = true; });
    const original = button.textContent;
    button.textContent = '로그인 중…';
    try {
      await api.devLogin(account.userId); // user_id만 전송, 응답 본문은 재사용하지 않음
      teamsCache = null;
      // 계정을 바꾸면 캘린더 선택도 기본값(재무팀)부터 다시 시작한다.
      try { sessionStorage.removeItem(CALENDAR_KEY); } catch { /* 무시 */ }
      navigate(consumeReturn()); // 로그인 전에 열려던 화면(없으면 첫 화면)으로 복귀
      return;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ACCOUNT_INACTIVE') {
        showError(`${account.name}(${account.email}) 계정은 로그인할 수 없습니다. ${err.message}`);
      } else {
        showError(err.message);
      }
    }
    button.textContent = original;
    buttons.forEach((b) => { b.disabled = false; });
    revealError();
  }

  const tbody = el('tbody');
  for (const a of accounts) {
    const btn = el('button', {
      type: 'button',
      class: a.isActive ? 'btn btn--primary' : 'btn btn--ghost',
      testid: `account-select-${a.userId}`,
      'aria-label': `${a.name} (${a.email}, ${a.org}, ${a.role}${a.isActive ? '' : ', 사용 중지'}) 계정으로 로그인`,
      text: '이 계정으로 로그인',
    });
    btn.addEventListener('click', () => onSelect(a, btn));
    buttons.push(btn);

    add(tbody, el('tr', { testid: `account-row-${a.userId}`, class: a.isActive ? '' : 'row--inactive' },
      el('td', { 'data-label': '이름' }, el('span', { class: 'strong', text: a.name }),
        el('span', { class: 'muted small', text: ` (ID ${a.userId})` })),
      el('td', { 'data-label': '이메일', text: a.email }),
      el('td', { 'data-label': '소속', text: a.org }),
      el('td', { 'data-label': '역할', text: a.role }),
      el('td', { 'data-label': '사용 여부' },
        el('span', { class: a.isActive ? 'status status--on' : 'status status--off', testid: `account-status-${a.userId}`,
          text: a.isActive ? '사용' : '사용 중지' })),
      el('td', { 'data-label': '선택' }, btn),
    ));
  }

  put(listArea, el('table', { class: 'table', testid: 'account-list' },
    el('caption', { class: 'sr-only', text: '가상 계정 목록' }),
    el('thead', {}, el('tr', {},
      ...['이름', '이메일', '소속', '역할', '사용 여부', '선택'].map((h) => el('th', { scope: 'col', text: h })))),
    tbody,
  ));
}

// ---------- 현재 사용자 화면 (#/me) ----------

async function renderMe(seq) {
  setTitle('내 정보');
  setView(loadingBox('현재 사용자 정보를 확인하는 중입니다…'));
  const me = await requireMe(seq, () => renderMe(seq));
  if (!me) return;

  const field = (label, value, testid) => [
    el('dt', { text: label }),
    el('dd', { testid, text: value ?? '' }),
  ];

  const caps = describeCapabilities(me.capabilities);
  const capList = el('ul', { class: 'cap-list', testid: 'capability-list' },
    caps.map((c) => el('li', { class: 'cap-list__item', testid: `capability-${c.key}`, 'data-value': String(c.allowed) },
      el('span', { class: 'cap-list__label', text: c.label }),
      el('span', {
        class: c.kind === 'scope' ? 'status status--info' : c.allowed ? 'status status--on' : c.allowed === false ? 'status status--off' : 'status',
        text: c.text,
      }),
    )),
  );

  const switchBtn = el('button', { type: 'button', class: 'btn', testid: 'switch-account-button', text: '계정 전환' });
  // 계정 선택 화면으로 이동만 한다. 계정을 고르면 서버가 기존 세션을 새 세션으로 바꾼다(G6).
  switchBtn.addEventListener('click', () => navigate('#/login'));

  setPage([
    el('section', { class: 'card', testid: 'me-view', 'aria-labelledby': 'me-title' },
      el('div', { class: 'card__head' },
        el('h1', { id: 'me-title', text: '현재 로그인 사용자' }),
        switchBtn,
      ),
      el('dl', { class: 'info-grid' },
        field('이름', me.display_name, 'current-user-name'),
        field('이메일', me.email, 'current-user-email'),
        field('소속', me.org_label, 'current-user-org'),
        field('역할', me.role_label, 'current-user-role'),
        field('사용자 ID', String(me.user_id), 'current-user-id'),
      ),
      el('p', { class: 'muted small', text: '이름이 같은 직원은 사용자 ID로 구분합니다.' }),
    ),
    el('section', { class: 'card', testid: 'capability-view', 'aria-labelledby': 'cap-title' },
      el('h2', { id: 'cap-title', text: '내 권한' }),
      el('p', { class: 'muted small', text: '서버가 계산한 권한입니다. 화면 표시는 안내용이며 최종 권한은 서버가 판단합니다.' }),
      caps.length ? capList : el('p', { class: 'muted', testid: 'capability-empty', text: '서버에서 받은 권한 정보가 없습니다.' }),
    ),
  ]);
}

// ---------- 첫 화면 (#/) : 팀 링크 + 월간 캘린더 ----------

async function renderHome(seq, query) {
  setTitle('');
  setView(loadingBox('첫 화면을 불러오는 중입니다…'));
  const retry = () => renderHome(seq, query);
  const me = await requireMe(seq, retry);
  if (!me) return;

  let cal;
  try {
    cal = await api.getCalendars();
  } catch (err) {
    if (seq === routeSeq) showLoadError(err, retry, { activeId: 'home' });
    return;
  }
  if (seq !== routeSeq) return;
  teamsCache = teamsFromCalendars(cal);

  const calendars = cal.calendars || [];
  const today = isValidYmd(cal.today_kst) ? cal.today_kst : null;
  const qCal = query.get('calendar');
  const qMonth = query.get('month');
  const saved = loadSavedCalendar();
  // 우선순위: 주소의 calendar > 이 탭 세션에서 고른 캘린더 > 서버 기본값(재무팀)
  const state = {
    calendarId: calendars.some((c) => c.calendar_id === qCal) ? qCal
      : calendars.some((c) => c.calendar_id === saved) ? saved
      : calendars.some((c) => c.calendar_id === cal.default_calendar_id) ? cal.default_calendar_id
        : calendars[0]?.calendar_id,
    month: isValidMonth(qMonth) ? qMonth : today ? monthOf(today) : null,
  };

  if (!state.calendarId || !state.month) {
    setPage(errorBox('캘린더 정보를 불러오지 못했습니다.', { onRetry: retry }), 'home');
    return;
  }

  const select = el('select', { id: 'calendar-select', class: 'input', testid: 'calendar-select' },
    calendars.map((c) => el('option', { value: c.calendar_id, text: c.name })));
  select.value = state.calendarId;

  const title = el('h1', { class: 'cal__title', id: 'calendar-title', testid: 'calendar-title', 'aria-live': 'polite' });
  const notice = el('p', { class: 'notice small', testid: 'calendar-readonly-notice', hidden: true });
  const status = el('div', { class: 'cal__status', testid: 'calendar-status' });
  const gridHost = el('div', { class: 'cal__wrap' });

  let eventsSeq = 0;

  function currentCalendar() {
    return calendars.find((c) => c.calendar_id === state.calendarId);
  }

  // 변경 권한은 서버 값(can_edit)만 따른다. 역할로 추정하지 않는다.
  function syncNotice(c, canEdit) {
    notice.hidden = canEdit;
    notice.textContent = canEdit ? '' : `${c.name} 일정은 조회만 할 수 있습니다. 등록·수정·삭제 권한이 없습니다.`;
  }

  function update({ pushUrl = true } = {}) {
    if (seq !== routeSeq) return;
    if (pushUrl) replaceHashSilently(`#/?calendar=${encodeURIComponent(state.calendarId)}&month=${state.month}`);
    const c = currentCalendar();
    title.textContent = monthTitle(state.month);
    setTitle(`${c.name} ${monthTitle(state.month)}`);
    syncNotice(c, !!c.can_edit);
    put(gridHost, buildGrid(c, []));
    loadEvents(c);
  }

  async function loadEvents(c) {
    const mySeq = ++eventsSeq;
    put(status, loadingBox('일정을 불러오는 중입니다…'));
    let data;
    try {
      data = await api.getCalendarEvents(c.calendar_id, state.month);
    } catch (err) {
      if (mySeq !== eventsSeq || seq !== routeSeq) return;
      if (redirectIfAuthError(err)) return;
      put(status, err instanceof NetworkError
        ? networkErrorBox(err.message, () => loadEvents(c))
        : errorBox(`일정을 불러오지 못했습니다. ${err.message}`, { testid: 'calendar-error', onRetry: () => loadEvents(c) }));
      return;
    }
    if (mySeq !== eventsSeq || seq !== routeSeq) return;
    const events = Array.isArray(data?.events) ? data.events : [];
    // 월 조회 응답의 can_edit가 있으면 그 값을 우선한다(캘린더 목록과 같아야 함, C절).
    const canEdit = typeof data?.can_edit === 'boolean' ? data.can_edit : !!c.can_edit;
    syncNotice(c, canEdit);
    put(gridHost, buildGrid(c, events, canEdit));
    put(status, events.length
      ? el('p', { class: 'muted small', testid: 'calendar-count', text: `${c.name} · ${monthTitle(state.month)} 일정 ${events.length}건` })
      : el('p', { class: 'muted small', testid: 'calendar-empty', text: `${c.name} · ${monthTitle(state.month)}에 등록된 일정이 없습니다.` }));
  }

  // 한 칸에 보이는 최대 회차 수. 넘치면 '+N건' 버튼으로 그 칸을 펼친다(숨긴 회차도 DOM에는 있다).
  const CELL_LIMIT = 3;

  function buildGrid(c, events, canEdit = !!c.can_edit) {
    // 날짜별 회차 배치(여러 날 회차는 이달의 겹치는 각 칸에)
    const byDate = placeOccurrences(events, state.month);

    const thead = el('thead', {}, el('tr', {},
      WEEKDAYS_MON_FIRST.map((w, i) => el('th', { scope: 'col', class: i === 5 ? 'is-sat' : i === 6 ? 'is-sun' : null, text: w }))));
    const tbody = el('tbody');
    for (const week of monthGrid(state.month)) {
      const tr = el('tr');
      for (const cell of week) {
        // 오늘 강조는 해당 월에 속한 칸에만(이전·다음 달 채움 칸 제외)
        const isToday = cell.inMonth && cell.date === today;
        const cls = ['cal__cell', cell.inMonth ? '' : 'is-out', isToday ? 'is-today' : '',
          cell.weekday === 5 ? 'is-sat' : '', cell.weekday === 6 ? 'is-sun' : ''].filter(Boolean).join(' ');
        const day = Number(cell.date.slice(8));
        const td = el('td', {
          class: cls,
          testid: cell.inMonth ? `calendar-day-${cell.date}` : null,
          'data-date': cell.date,
          'aria-current': isToday ? 'date' : null,
        });
        const dateLabel = `${longDate(cell.date)}${isToday ? ' 오늘' : ''}`;
        if (cell.inMonth && canEdit) {
          // 칸 전체를 덮는 등록 링크(일정 링크는 그 위에 표시). 오른쪽 위에 '+' 표시.
          add(td, el('a', {
            class: 'cal__add',
            href: `#/calendar/new?calendar=${encodeURIComponent(c.calendar_id)}&date=${cell.date}`,
            'aria-label': `${dateLabel} ${c.name} 일정 등록`,
            title: `${c.name} 일정 등록`,
            testid: `calendar-add-${cell.date}`,
          }, el('span', { class: 'cal__add-icon', 'aria-hidden': 'true', text: '+' })));
        }
        add(td, el('span', { class: 'cal__date', 'aria-label': cell.inMonth && canEdit ? null : dateLabel },
          el('span', { 'aria-hidden': cell.inMonth && canEdit ? 'true' : null, text: String(day) }),
          isToday ? el('span', { class: 'cal__today-badge', text: '오늘' }) : null));
        const list = cell.inMonth ? (byDate.get(cell.date) || []) : [];
        if (list.length) {
          const ul = el('ul', { class: 'cal__events' },
            list.map((p, i) => el('li', { class: i >= CELL_LIMIT ? 'is-overflow' : null }, occurrenceLink(p, cell.date))));
          add(td, ul);
          if (list.length > CELL_LIMIT) {
            const hiddenN = list.length - CELL_LIMIT;
            const more = el('button', { type: 'button', class: 'cal__more', testid: `calendar-more-${cell.date}`,
              'aria-expanded': 'false', 'aria-label': `${longDate(cell.date)} 일정 ${hiddenN}건 더 보기`, text: `+${hiddenN}건` });
            more.addEventListener('click', () => {
              const open = td.classList.toggle('is-expanded');
              more.setAttribute('aria-expanded', String(open));
              more.textContent = open ? '접기' : `+${hiddenN}건`;
              more.setAttribute('aria-label', open ? `${longDate(cell.date)} 일정 접기` : `${longDate(cell.date)} 일정 ${hiddenN}건 더 보기`);
            });
            add(td, more);
          }
        }
        add(tr, td);
      }
      add(tbody, tr);
    }
    return el('table', { class: 'cal', testid: 'calendar-grid', 'aria-labelledby': 'calendar-title' }, thead, tbody);
  }

  // 회차 링크. testid는 calendar-event-<id>-<occ>-<칸 날짜> 하나로 고정(F13, 여러 날 회차는 칸마다 칸 날짜가 다름).
  function occurrenceLink({ e, starts }, cellDate) {
    const occ = e.occurrence_date ?? e.start_date;
    const title = e.title ?? '(제목 없음)';
    const timeText = !e.all_day && starts && isValidHm(e.start_time) ? `${e.start_time} ` : '';
    const multi = e.end_date && e.start_date && e.end_date !== e.start_date
      && !(!e.all_day && e.end_time === '00:00' && daysBetween(e.start_date, e.end_date) === 1); // F5: 익일 00:00 종료는 하루 일정
    const aria = [
      e.is_recurring ? '반복 일정' : null,
      e.all_day ? '종일' : (isValidHm(e.start_time) ? `${e.start_time} 시작` : null),
      title,
      multi ? `${eventWhenText(e)}${starts ? '' : ' (이어지는 일정)'}` : null,
      e.is_exception ? '개별 수정된 회차' : null,
    ].filter(Boolean).join(', ');
    return el('a', {
      class: ['cal__event', e.all_day ? 'is-allday' : '', e.is_recurring ? 'is-recurring' : '', multi && !starts ? 'is-cont' : ''].filter(Boolean).join(' '),
      href: `#/calendar/event/${encodeURIComponent(e.event_id)}?date=${encodeURIComponent(occ)}`,
      testid: `calendar-event-${e.event_id}-${occ}-${cellDate}`,
      'data-event-id': e.event_id,
      'data-occurrence-date': occ,
      title: `${e.is_recurring ? '[반복] ' : ''}${timeText}${title}`,
      'aria-label': aria,
    },
    e.is_recurring ? el('span', { class: 'cal__rec', 'aria-hidden': 'true', text: '↻ ' }) : null,
    timeText ? el('span', { class: 'cal__time', 'aria-hidden': 'true', text: timeText }) : null,
    el('span', { 'aria-hidden': 'true', text: title }));
  }

  select.addEventListener('change', () => { state.calendarId = select.value; saveCalendar(state.calendarId); update(); });
  const prev = el('button', { type: 'button', class: 'btn', testid: 'calendar-prev', text: '◀ 이전 달', 'aria-label': '이전 달' });
  const next = el('button', { type: 'button', class: 'btn', testid: 'calendar-next', text: '다음 달 ▶', 'aria-label': '다음 달' });
  const todayBtn = el('button', { type: 'button', class: 'btn', testid: 'calendar-today', text: '오늘' });
  prev.addEventListener('click', () => { state.month = shiftMonth(state.month, -1); update(); });
  next.addEventListener('click', () => { state.month = shiftMonth(state.month, 1); update(); });
  todayBtn.addEventListener('click', () => { if (today) { state.month = monthOf(today); update(); } });

  setView(el('div', { class: 'layout', testid: 'home-view' },
    teamNav(teamsCache, 'home'),
    el('section', { class: 'card cal-card', testid: 'calendar-view', 'aria-labelledby': 'calendar-title' },
      takeFlash(),
      el('div', { class: 'cal__toolbar' },
        el('div', { class: 'cal__picker' },
          el('label', { for: 'calendar-select', class: 'strong', text: '캘린더' }),
          select),
        title,
        el('div', { class: 'btn-row' }, prev, todayBtn, next),
      ),
      notice,
      status,
      gridHost,
      el('p', { class: 'muted small', text: today ? `오늘(한국 시간): ${longDate(today)}` : '' }),
    ),
  ));
  update({ pushUrl: false });
}

// ---------- 팀 주간 화면 (#/team/:id?week=) ----------

// 팀 현황 주소. group이 없으면(전체) 생략한다.
function teamHash(teamId, week, group) {
  const q = new URLSearchParams();
  if (week) q.set('week', week);
  if (group) q.set('group', group);
  const qs = q.toString();
  return `#/team/${encodeURIComponent(teamId)}${qs ? `?${qs}` : ''}`;
}

// 상세·수정 주소에 현재 그룹 필터를 이어 붙인다(수정 후 같은 필터의 현황으로 복귀하기 위해).
function withGroup(hash, group) {
  return group ? `${hash}?group=${encodeURIComponent(group)}` : hash;
}

// 주소의 group 쿼리(문자열, 검사 전). 팀 그룹인지는 팀 현황 화면이 팀 정보로 다시 검사한다.
function groupParam(query) {
  const g = query && query.get('group');
  return g ? g : null;
}

function teamNotFound() {
  return errorBox('팀을 찾을 수 없습니다. 좌측 팀 링크에서 다시 선택해 주세요.', { testid: 'team-not-found', links: [['#/', '첫 화면으로', 'go-home']] });
}

// week 쿼리 검사. 올바르지 않으면 화면을 처리하고 undefined, 정상이면 report_date 또는 null(기본 주차)
// 형식이 맞는 날짜는 금요일이 아니어도 바꾸지 않고 서버에 그대로 보낸다(TM-07).
// 서버가 400 INVALID_REPORT_DATE로 거부하면 weeklyErrorHandler가 오류 안내를 표시한다.
// (날짜 선택기에서 고른 날짜만 화면에서 그 주 금요일로 바꿔 이동한다.)
function resolveWeekParam(teamId, query) {
  const week = query.get('week');
  if (!week) return null;
  if (!isValidYmd(week)) {
    setPage(errorBox(`주차 날짜(${week}) 형식이 올바르지 않습니다. YYYY-MM-DD 형식의 금요일이어야 합니다.`,
      { testid: 'week-invalid', links: [[teamHash(teamId), '이번 주로 이동', 'week-invalid-current']] }), teamId);
    return undefined;
  }
  return week;
}

function weeklyErrorHandler(err, retry, teamId) {
  if (err instanceof ApiError && err.status === 400) {
    if (err.code === 'INVALID_REPORT_DATE') {
      setPage(errorBox('보고 주차를 열 수 없습니다. 주소의 주차 날짜는 보고일인 금요일이어야 합니다. 날짜 선택기로 이동하거나 이번 주로 이동해 주세요.',
        { testid: 'week-invalid', links: [[teamHash(teamId), '이번 주로 이동', 'week-invalid-current']] }), teamId);
      return;
    }
    setPage(errorBox(`보고 주차를 열 수 없습니다. ${err.message}`, { testid: 'week-invalid',
      links: [[teamHash(teamId), '이번 주로 이동', 'week-invalid-current']] }), teamId);
    return;
  }
  showLoadError(err, retry, { notFound: teamNotFound(), activeId: teamId });
}

// 상태 표시(원 + 글자). 작성중=회색 원, 확정=녹색 원(4단계). 색만으로 구분하지 않도록 글자를 함께 쓴다.
function statusBadge(t, testid) {
  const v = taskStatusView(t);
  return el('span', { class: `task-status task-status--${v.tone}`, testid, 'data-status': v.status ?? '' },
    el('span', { class: 'task-status__dot', 'aria-hidden': 'true' }),
    el('span', { class: 'task-status__label', text: v.label }));
}

// Drop 배지(4단계). 글자 'Drop'을 항상 포함한다.
function dropBadge(testid) {
  return el('span', { class: 'badge badge--drop', testid, title: 'Drop(업무 중단)', text: 'Drop' });
}

// 서버 응답의 사용자 객체 → "이름 · 소속" (동명이인 구분)
function personLabel(p) {
  if (!p) return '';
  return p.org_label ? `${p.display_name ?? ''} · ${p.org_label}` : (p.display_name ?? '');
}

// 현황 목록·작성/수정 양식의 등록자는 이름만(주간 실적·차주 계획 공통, 2026-11-25 사용자 요청).
// 상세·삭제 확인·수정 화면 메타 줄은 동명이인 구분을 위해 "이름 · 소속"(personLabel) 유지.
function authorLabel(t) {
  return t?.created_by?.display_name ?? '';
}

// 팀 페이지 목록 항목: 상태 · 그룹구분 · 업무명 · 예정일/완료일 · 등록자(서버 응답의 created_by)
function taskItem(t, group = null) {
  const title = t.title ?? `업무 #${t.task_id}`;
  const dateLabel = t.due_date_label ?? (t.kind === 'actual' ? '완료일' : '예정일');
  const author = authorLabel(t);
  const dropped = t.is_dropped === true;
  const source = sourceBadgeLabel(t);
  // 5단계: 현재 사용자가 볼 수 있는 코멘트 수(서버 계산). 필드가 없거나 0이면 표시하지 않는다.
  const commentCount = Number.isInteger(t.comment_count) && t.comment_count > 0 ? t.comment_count : 0;
  return el('li', { class: dropped ? 'task-list__item is-dropped' : 'task-list__item', testid: `task-item-${t.task_id}`, 'data-task-id': t.task_id },
    el('a', { class: 'task-row', href: withGroup(`#/task/${encodeURIComponent(t.task_id)}`, group), testid: `task-link-${t.task_id}`,
      'aria-label': `${title}, ${dropped ? 'Drop, ' : ''}${taskStatusView(t).label}${source ? `, 출처 ${source}` : ''}, 그룹 ${t.group_name ?? '없음'}, ${dateLabel} ${t.due_date || '미정'}, 등록자 ${author}${commentCount ? `, 코멘트 ${commentCount}개` : ''}` },
    el('span', { class: 'task-row__top' },
      // Drop은 상태와 함께 글자로 표시한다(예: 'Drop · 확정'). 색만으로 구분하지 않는다.
      dropped ? dropBadge(`task-drop-badge-${t.task_id}`) : null,
      dropped ? el('span', { class: 'task-row__sep', 'aria-hidden': 'true', text: '·' }) : null,
      statusBadge(t, `task-status-${t.task_id}`),
      source ? el('span', { class: 'badge badge--source', testid: `task-source-badge-${t.task_id}`, 'data-action': t.source_action, text: source }) : null,
      t.group_name ? el('span', { class: 'chip', testid: `task-group-${t.task_id}`, text: t.group_name }) : null,
      el('span', { class: 'task-row__title', testid: `task-title-${t.task_id}`, text: title })),
    el('span', { class: 'task-row__meta' },
      el('span', { testid: `task-date-${t.task_id}`, text: `${dateLabel} ${t.due_date || '미정'}` }),
      el('span', { class: 'task-row__sep', 'aria-hidden': 'true', text: '·' }),
      el('span', { testid: `task-author-${t.task_id}` }, '등록자 ', el('strong', { text: author })),
      commentCount > 0 ? el('span', { class: 'task-row__sep', 'aria-hidden': 'true', text: '·' }) : null,
      commentCount > 0 ? el('span', { class: 'comment-count', testid: `task-comment-count-${t.task_id}`, text: `코멘트 ${commentCount}` }) : null)));
}

// 저장·삭제 후 이동한 화면에서 한 번만 보여주는 완료 안내
function takeFlash() {
  if (!pendingFlash) return null;
  const f = pendingFlash;
  pendingFlash = null;
  if (f.hash && f.hash !== location.hash) return null;
  return el('p', { class: 'alert alert--ok', role: 'status', testid: 'flash', text: f.text });
}

async function renderTeam(seq, teamId, query) {
  setTitle('팀 주간업무');
  setView(loadingBox('팀 주간업무를 불러오는 중입니다…'));
  const retry = () => renderTeam(seq, teamId, query);
  // 주소 검사보다 사용자 확인을 먼저 한다(로그인 확인 → 401이면 로그인 화면).
  const me = await requireMe(seq, retry);
  if (!me) return;
  const week = resolveWeekParam(teamId, query);
  if (week === undefined) return;

  let data; let teams;
  try {
    [data, teams] = await Promise.all([api.getTeamWeekly(teamId, week), loadTeams()]);
  } catch (err) {
    if (seq === routeSeq) weeklyErrorHandler(err, retry, teamId);
    return;
  }
  if (seq !== routeSeq) return;

  const w = data.week || {};
  const teamName = data.team?.team_name ?? '';
  setTitle(`${teamName} ${w.report_label ?? ''}`);
  const weekQ = query.get('week') || null;

  // 그룹 필터(화면에서 적용, 서버 API 변경 없음). 팀 그룹이 아닌 값·없음 → 전체(null).
  const groups = Array.isArray(data.team?.groups) ? data.team.groups : [];
  const rawGroup = groupParam(query);
  let group = resolveGroupFilter(rawGroup, groups);
  const flash = takeFlash();
  if (rawGroup && !group) replaceHashSilently(teamHash(teamId, weekQ, null)); // 잘못된 값은 주소에서도 뺀다

  const picker = el('input', {
    type: 'date', id: 'week-picker', class: 'input', testid: 'week-picker', value: w.report_date ?? '',
    title: '고른 날짜가 속한 주의 금요일 보고를 엽니다',
  });
  picker.addEventListener('change', () => {
    if (!isValidYmd(picker.value)) return;
    navigate(teamHash(teamId, fridayOfWeek(picker.value), group));
  });

  const groupSel = el('select', { id: 'group-filter', class: 'input', testid: 'group-filter',
    title: '주간 실적·차주 계획에 함께 적용됩니다' },
  el('option', { value: '', text: GROUP_ALL_LABEL }),
  groups.map((g) => el('option', { value: g, text: g })));
  groupSel.value = group ?? '';

  const prevLink = el('a', { class: 'btn', testid: 'week-prev', 'aria-label': '이전 주 보고', text: '◀ 이전 주' });
  const curLink = el('a', { class: w.is_current ? 'btn is-active' : 'btn', testid: 'week-current',
    'aria-current': w.is_current ? 'true' : null, text: '이번 주' });
  const nextLink = el('a', { class: 'btn', testid: 'week-next', 'aria-label': '다음 주 보고', text: '다음 주 ▶' });
  const syncLinks = () => {
    prevLink.setAttribute('href', teamHash(teamId, w.prev_report_date, group));
    curLink.setAttribute('href', teamHash(teamId, null, group));
    nextLink.setAttribute('href', teamHash(teamId, w.next_report_date, group));
  };

  const section = (type, label, range, allItems) => {
    const id = `${type}-title`;
    const items = filterTasksByGroup(allItems, group);
    let body;
    if (allItems.length === 0) body = el('p', { class: 'empty', testid: `${type}-empty`, text: '미등록' });
    else if (items.length === 0) body = el('p', { class: 'empty', testid: `${type}-filter-empty`, text: '해당 그룹의 업무가 없습니다' });
    else body = el('ul', { class: 'task-list', testid: `${type}-list` }, items.map((t) => taskItem(t, group)));
    return el('section', { class: 'card week-area', testid: `${type}-section`, 'data-group': group ?? GROUP_ALL_LABEL, 'aria-labelledby': id },
      el('div', { class: 'week-area__head' },
        el('h2', { id },
          el('span', { text: label }),
          el('span', { class: 'week-area__range', testid: `${type}-range`, text: range?.label ?? w[type]?.label ?? '' })),
        data.can_edit
          ? el('a', {
            class: 'btn btn--primary', testid: `task-new-link-${type}`,
            href: `#/team/${encodeURIComponent(teamId)}/new?type=${type}&week=${w.report_date}${group ? `&group=${encodeURIComponent(group)}` : ''}`,
            'aria-label': `${teamName} ${label} 등록`, text: '등록',
          })
          : null),
      body,
    );
  };

  const areas = el('div', { class: 'week-areas' });
  const renderAreas = () => put(areas, 
    section('actual', '주간 실적', data.actual, Array.isArray(data.actual?.items) ? data.actual.items : []),
    section('plan', '차주 계획', data.plan, Array.isArray(data.plan?.items) ? data.plan.items : []),
  );

  groupSel.addEventListener('change', () => {
    group = resolveGroupFilter(groupSel.value, groups);
    // 화면만 다시 그리고 주소의 group만 바꾼다(주차는 그대로). 목록은 이미 받은 이번 주차 데이터에 필터만 적용.
    replaceHashSilently(teamHash(teamId, weekQ, group));
    syncLinks();
    renderAreas();
  });
  syncLinks();
  renderAreas();

  setView(el('div', { class: 'layout', testid: 'team-view' },
    teamNav(teams, data.team?.team_id ?? teamId),
    el('div', { class: 'layout__main' },
      el('section', { class: 'card week-nav', testid: 'week-nav', 'aria-labelledby': 'team-title' },
        // 왼쪽: 팀 제목 → 그룹 필터 → 보고일 → 이번 주 배지 / 오른쪽: 이전·이번·다음 주 → 날짜로 이동
        el('div', { class: 'week-nav__bar' },
          el('div', { class: 'week-nav__title' },
            el('h1', { id: 'team-title', testid: 'team-title', text: `${teamName} 주간업무` }),
            el('div', { class: 'week-nav__group' },
              el('label', { for: 'group-filter', text: '그룹' }),
              groupSel),
            el('p', { class: 'week-label' },
              el('span', { testid: 'week-label', text: w.report_label ?? '' }),
              w.is_current ? el('span', { class: 'chip chip--on', testid: 'week-is-current', text: '이번 주' }) : null)),
          el('div', { class: 'week-nav__controls' },
            el('div', { class: 'btn-row' }, prevLink, curLink, nextLink),
            el('div', { class: 'week-nav__picker' },
              el('label', { for: 'week-picker', text: '날짜로 이동' }),
              picker)),
        ),
        flash,
        data.can_edit ? null : el('p', { class: 'notice small', testid: 'task-readonly-notice',
          text: me.role === 'cfo'
            ? 'CFO 계정은 업무를 등록·수정할 수 없습니다. 코멘트는 각 업무 상세 화면에서 작성할 수 있습니다.'
            : '현재 계정은 업무를 등록·수정할 수 없습니다.' }),
      ),
      areas,
    ),
  ));
}

// ---------- 업무 작성·수정 공통 ----------

const TYPE_INFO = {
  actual: { label: '주간 실적', dateLabel: '완료일' },
  plan: { label: '차주 계획', dateLabel: '예정일' },
};
// 양식에 표시하는 필드. 이 밖의 서버 오류 필드는 양식 위 오류 상자에 모아 보여준다.
// is_dropped는 Drop 선택이 가능한 항목(can_drop)의 수정 화면에만 있다 — 없으면 일반 오류 상자로 보낸다.
// carry_from_task_id는 차주 계획 작성 화면(이월 드롭다운이 있을 때)에만 있다.
const FORM_FIELDS = ['group_name', 'title', 'due_date', 'content', 'is_dropped', 'carry_from_task_id'];
const FIELD_LABELS = { group_name: '그룹구분', title: '업무명', due_date: '날짜', content: '주요 내용', report_date: '보고 주차', kind: '구분', team_id: '팀', version: '버전', is_dropped: 'Drop', carry_from_task_id: '이월할 전주 업무' };

function noPermText(me, action) {
  return me.role === 'cfo'
    ? `업무 ${action} 권한이 없습니다. CFO 계정은 업무를 등록·수정·삭제할 수 없고 코멘트만 작성할 수 있습니다.`
    : `업무 ${action} 권한이 없습니다.`;
}

// 작성·수정 양식. 등록자는 표시만 하고 요청에는 넣지 않는다.
// opts: { groups, dateLabel, authorName, authorHelp, initial, canConfirm, showDrop, cancel, onSubmit(values, action) }
// showDrop=true(서버 can_drop, 이월된 항목)면 'Drop(업무 중단)' 체크박스를 두고 values()에 is_dropped를 넣는다.
// 버튼: 취소 · 임시저장(action 'draft') · 저장(action 'confirm', 저장하면 확정됨).
// canConfirm=false(원등록자 아님)면 저장 버튼 없이 '원등록자만 확정할 수 있습니다' 안내만 둔다.
// 값이 바뀌지 않았어도 요청을 보낸다(임시저장본을 그대로 확정하는 경우 — 변경 여부 판단은 서버).
// carry(선택, 차주 계획 작성만): { select, extra: [노드...] } → 업무명 바로 위에 '이월할 전주 업무' 줄을 둔다.
// ui.setBlocked(true)면 임시저장·저장을 막는다(이미 이월된 후보 선택 등).
function buildTaskForm(opts) {
  const { groups, dateLabel, authorName, authorHelp, initial = {}, canConfirm = true, showDrop = false, carry = null } = opts;
  const errs = {};
  const errEl = (field) => {
    errs[field] = el('p', { id: `field-error-${field}`, class: 'field-error', testid: `field-error-${field}`, hidden: true });
    return errs[field];
  };
  const required = () => el('span', { class: 'req', 'aria-hidden': 'true', text: ' *' });

  const groupSel = el('select', { id: 'task-group', class: 'input', testid: 'task-group', required: true, 'aria-required': 'true',
    'aria-describedby': 'field-error-group_name', disabled: groups.length === 0 },
  groups.length ? el('option', { value: '', text: '그룹을 선택하세요' }) : el('option', { value: '', text: '등록된 그룹 없음' }),
  groups.map((g) => el('option', { value: g, text: g })));
  const ensureGroupOption = (g) => {
    // 현재 값이 팀 그룹 목록에 없으면(그룹 변경 등) 선택지로 남겨 사용자가 바꾸게 한다.
    if (g && ![...groupSel.options].some((o) => o.value === g)) {
      add(groupSel, el('option', { value: g, text: `${g} (현재 팀 그룹 아님)` }));
    }
  };
  ensureGroupOption(initial.group_name);
  if (initial.group_name) groupSel.value = initial.group_name;

  // 업무명: 한 줄 input(줄바꿈 입력 불가). maxlength는 UTF-16 단위라 쓰지 않고 저장 시 검사한다.
  const titleIn = el('input', { id: 'task-title', class: 'input', type: 'text', testid: 'task-title', autocomplete: 'off',
    required: true, 'aria-required': 'true', 'aria-describedby': 'task-title-help field-error-title',
    value: initial.title ?? '' });
  const dateIn = el('input', { id: 'task-date', class: 'input', type: 'date', testid: 'task-date', value: initial.due_date ?? '',
    'aria-describedby': 'field-error-due_date' });

  // 주요 내용: maxlength 미사용. 카운터는 CRLF→LF, NFC 정규화 후 코드 포인트 수(서버와 같은 기준).
  const counter = el('span', { class: 'counter', testid: 'task-content-counter', 'aria-live': 'polite' });
  const content = el('textarea', { id: 'task-content', class: 'input', rows: '6', testid: 'task-content',
    'aria-describedby': 'task-content-counter-label field-error-content' });
  content.value = initial.content ?? '';
  const syncCounter = () => {
    const n = charCount(content.value);
    counter.textContent = `${n} / ${CONTENT_MAX}`;
    counter.classList.toggle('counter--full', n === CONTENT_MAX);
    counter.classList.toggle('counter--over', n > CONTENT_MAX);
  };
  content.addEventListener('input', syncCounter);
  syncCounter();

  const dropIn = showDrop
    ? el('input', { id: 'task-drop', type: 'checkbox', class: 'checkbox', testid: 'drop-checkbox',
      'aria-describedby': 'task-drop-help field-error-is_dropped' })
    : null;
  if (dropIn) dropIn.checked = initial.is_dropped === true;

  const generalErr = el('div', { class: 'alert alert--error', role: 'alert', testid: 'task-form-error', tabindex: '-1', hidden: true });
  // 첫 번째 submit 버튼이 임시저장이므로 입력란에서 Enter를 누르면 임시저장(확정 아님)으로 처리된다.
  const DRAFT_TEXT = '임시저장';
  const CONFIRM_TEXT = '저장';
  const draftBtn = el('button', { type: 'submit', class: 'btn', testid: 'save-draft', value: 'draft',
    'aria-describedby': 'save-draft-help', text: DRAFT_TEXT });
  const confirmBtn = canConfirm
    ? el('button', { type: 'submit', class: 'btn btn--primary', testid: 'save-confirm', value: 'confirm',
      'aria-describedby': 'save-confirm-help', text: CONFIRM_TEXT })
    : null;
  const actionNote = canConfirm
    ? el('span', { id: 'save-confirm-help', class: 'muted small', testid: 'save-confirm-help', text: '저장하면 확정됩니다' })
    : el('span', { class: 'notice small form-actions__note', testid: 'confirm-owner-only', text: '원등록자만 확정할 수 있습니다' });

  const row = (labelNode, forId, ...controls) => el('div', { class: 'form-row' },
    el('label', { for: forId, class: 'form-row__label' }, labelNode), el('div', { class: 'form-row__control' }, ...controls));

  const form = el('form', { class: 'form', testid: 'task-form', novalidate: true },
    el('p', { class: 'muted small' }, el('span', { class: 'req', 'aria-hidden': 'true', text: '*' }), ' 표시는 필수 입력입니다.'),
    generalErr,
    row(['그룹구분', required()], 'task-group', groupSel, errEl('group_name')),
    carry ? el('div', { class: 'form-row', testid: 'carry-source-row' },
      el('label', { for: carry.select.id, class: 'form-row__label', text: '이월할 전주 업무' }),
      el('div', { class: 'form-row__control' }, carry.select, ...(carry.extra || []), errEl('carry_from_task_id'))) : null,
    row(['업무명', required()], 'task-title', titleIn,
      el('span', { id: 'task-title-help', class: 'muted small', text: `한 줄, 최대 ${TITLE_MAX}자` }), errEl('title')),
    row('등록자', 'task-author', el('input', { id: 'task-author', class: 'input', type: 'text', testid: 'task-author',
      value: authorName ?? '', readonly: true, 'aria-readonly': 'true' }),
    el('span', { class: 'muted small', text: authorHelp })),
    row(el('span', { testid: 'task-date-label', text: dateLabel }), 'task-date', dateIn, errEl('due_date')),
    row('주요 내용', 'task-content', content,
      el('span', { id: 'task-content-counter-label', class: 'muted small' }, `최대 ${CONTENT_MAX}자 · `, counter), errEl('content')),
    dropIn ? el('div', { class: 'form-row', testid: 'drop-row' },
      el('span', { class: 'form-row__label', 'aria-hidden': 'true', text: 'Drop' }),
      el('div', { class: 'form-row__control' },
        el('label', { for: 'task-drop', class: 'checkbox-label' }, dropIn, el('span', { text: 'Drop(업무 중단)' })),
        el('span', { id: 'task-drop-help', class: 'muted small',
          text: '전주에서 이월된 업무를 더 진행하지 않을 때 선택합니다. Drop된 업무는 실적 생성·이월할 수 없습니다. 임시저장·저장 규칙은 다른 입력과 같습니다.' }),
        errEl('is_dropped'))) : null,
    el('div', { class: 'form-actions', testid: 'task-form-actions' },
      opts.cancel ?? null, draftBtn, confirmBtn, actionNote,
      el('span', { id: 'save-draft-help', class: 'sr-only', text: '임시저장하면 작성중 상태로 남습니다' })),
  );

  const controls = { group_name: groupSel, title: titleIn, due_date: dateIn, content };
  if (dropIn) controls.is_dropped = dropIn;
  if (carry) controls.carry_from_task_id = carry.select;
  let busy = false;
  let blocked = false;
  const syncButtons = () => {
    draftBtn.disabled = busy || blocked;
    if (confirmBtn) confirmBtn.disabled = busy || blocked;
  };
  const ui = {
    form,
    values: () => {
      const v = {
        group_name: groupSel.value,
        title: titleIn.value.trim(),
        due_date: dateIn.value || null,
        content: content.value.replace(/\r\n/g, '\n'),
      };
      if (dropIn) v.is_dropped = dropIn.checked;
      return v;
    },
    setValues: (v) => {
      ensureGroupOption(v.group_name);
      groupSel.value = v.group_name ?? '';
      titleIn.value = v.title ?? '';
      dateIn.value = v.due_date ?? '';
      content.value = v.content ?? '';
      if (dropIn) dropIn.checked = v.is_dropped === true;
      syncCounter();
    },
    clearErrors: () => {
      for (const e of Object.values(errs)) { e.hidden = true; e.textContent = ''; }
      for (const c of Object.values(controls)) c.removeAttribute('aria-invalid');
      generalErr.hidden = true; put(generalErr);
    },
    // fields: { field: message }. 양식에 없는 필드는 일반 오류 상자에 모은다.
    showFieldErrors: (fields) => {
      const extra = [];
      let first = null;
      for (const [k, msg] of Object.entries(fields || {})) {
        if (FORM_FIELDS.includes(k) && errs[k]) {
          errs[k].textContent = String(msg);
          errs[k].hidden = false;
          controls[k].setAttribute('aria-invalid', 'true');
          first = first || controls[k];
        } else {
          extra.push(`${FIELD_LABELS[k] ?? k}: ${msg}`);
        }
      }
      if (extra.length) ui.showGeneral('입력 내용을 확인해 주세요.', extra);
      else if (first) first.focus();
    },
    showGeneral: (msg, list = [], extraNode = null) => {
      put(generalErr, el('p', { text: msg }),
        list.length ? el('ul', {}, list.map((x) => el('li', { text: x }))) : null, extraNode);
      generalErr.hidden = false;
      generalErr.focus({ preventScroll: true });
      generalErr.scrollIntoView({ block: 'center' });
    },
    setBusy: (b, action) => {
      draftBtn.textContent = b && action === 'draft' ? '임시저장 중…' : DRAFT_TEXT;
      if (confirmBtn) confirmBtn.textContent = b && action === 'confirm' ? '저장 중…' : CONFIRM_TEXT;
      syncButtons();
    },
    // 업무명·주요 내용만 채운다(이월 후보 선택). 그룹·날짜는 그대로 둔다.
    fillTitleContent: ({ title, content: text }) => {
      titleIn.value = title ?? '';
      content.value = (text ?? '').replace(/\r\n/g, '\n');
      syncCounter();
      for (const k of ['title', 'content']) { errs[k].hidden = true; errs[k].textContent = ''; controls[k].removeAttribute('aria-invalid'); }
    },
    clearFieldError: (k) => {
      if (errs[k]) { errs[k].hidden = true; errs[k].textContent = ''; }
      if (controls[k]) controls[k].removeAttribute('aria-invalid');
    },
    setBlocked: (b) => { blocked = !!b; syncButtons(); },
    isBusy: () => busy,
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || blocked) return; // 중복 제출 방지, 막힌 상태(이미 이월된 후보 선택)에서는 보내지 않음
    // 누른 버튼으로 action 결정(Enter 등 버튼 정보가 없으면 임시저장). 저장 버튼이 없으면 확정 요청을 만들지 않는다.
    const action = confirmBtn && e.submitter === confirmBtn ? 'confirm' : 'draft';
    ui.clearErrors();
    const v = ui.values();
    const local = validateTaskInput(v);
    if (Object.keys(local).length) { ui.showFieldErrors(local); return; }
    busy = true; ui.setBusy(true, action);
    try {
      await opts.onSubmit(v, action);
    } finally {
      busy = false;
      if (form.isConnected) ui.setBusy(false);
    }
  });
  return ui;
}

// 저장 요청 공통 오류 처리(입력값은 그대로 둔다).
function handleSaveError(err, ui, me, { teamBack } = {}) {
  if (redirectIfAuthError(err)) return;
  if (err instanceof NetworkError) { ui.showGeneral(`${err.message} 입력한 내용은 그대로 남아 있습니다.`); return; }
  if (err instanceof ApiError && err.status === 400 && err.fields) { ui.showFieldErrors(err.fields); return; }
  if (err instanceof ApiError && err.status === 403 && err.code === 'CONFIRM_FORBIDDEN') {
    ui.showGeneral('원등록자만 확정할 수 있습니다. 입력한 내용은 저장되지 않았습니다. 임시저장은 할 수 있습니다.');
    return;
  }
  if (err instanceof ApiError && err.status === 403) { ui.showGeneral(`${noPermText(me, '저장')} (${err.message})`); return; }
  if (err instanceof ApiError && err.status === 404) {
    ui.showGeneral(err.code === 'TASK_NOT_FOUND' ? '업무를 찾을 수 없습니다. 다른 사용자가 이미 삭제했을 수 있습니다.'
      : err.code === 'TEAM_NOT_FOUND' ? '팀을 찾을 수 없습니다.' : err.message, [],
    teamBack ? el('a', { class: 'btn', href: teamBack, testid: 'task-back-team', text: '팀 화면으로' }) : null);
    return;
  }
  ui.showGeneral(`저장하지 못했습니다. ${err?.message ?? '잠시 후 다시 시도해 주세요.'}`);
}

// ---------- 업무 작성 (#/team/:id/new?type=&week=) ----------

async function renderTaskNew(seq, teamId, query) {
  setTitle('업무 작성');
  setView(loadingBox('작성 화면을 준비하는 중입니다…'));
  const retry = () => renderTaskNew(seq, teamId, query);
  // 주소 검사보다 사용자 확인을 먼저 한다(로그인 확인 → 401이면 로그인 화면).
  const me = await requireMe(seq, retry);
  if (!me) return;
  const type = query.get('type');
  const info = TYPE_INFO[type];
  if (!info) {
    setPage(errorBox('작성 유형이 올바르지 않습니다. 팀 화면에서 주간 실적 또는 차주 계획의 등록 버튼을 눌러 주세요.',
      { testid: 'task-new-invalid-type', links: [[teamHash(teamId), '팀 화면으로', 'task-new-back']] }), teamId);
    return;
  }
  const week = resolveWeekParam(teamId, query);
  if (week === undefined) return;

  let data;
  try {
    data = await api.getTeamWeekly(teamId, week);
  } catch (err) {
    if (seq === routeSeq) weeklyErrorHandler(err, retry, teamId);
    return;
  }
  if (seq !== routeSeq) return;

  const w = data.week || {};
  const team = data.team || {};
  // 현황에서 쓰던 그룹 필터(있으면) — 양식의 기본 그룹으로 고르고, 저장 후 같은 필터로 돌아간다.
  const group = resolveGroupFilter(groupParam(query), Array.isArray(team.groups) ? team.groups : []);
  const back = teamHash(teamId, w.report_date, group);
  setTitle(`${team.team_name ?? ''} ${info.label} 작성`);

  const head = el('div', { class: 'card__head' },
    el('h1', { id: 'task-new-title', text: `${team.team_name ?? ''} ${info.label} 작성` }),
    el('a', { class: 'btn', href: back, testid: 'task-cancel', text: '팀 화면으로' }));
  const target = el('p', { class: 'muted', testid: 'task-target' },
    `${w.report_label ?? ''} · ${info.label} ${data[type]?.label ?? w[type]?.label ?? ''}`);

  if (!data.can_edit) {
    setPage(el('section', { class: 'card', testid: 'task-new-view', 'aria-labelledby': 'task-new-title' }, head, target,
      el('div', { class: 'alert alert--warn', role: 'alert', testid: 'task-new-forbidden', text: noPermText(me, '등록') })), team.team_id ?? teamId);
    return;
  }

  const groups = Array.isArray(team.groups) ? team.groups : [];
  // 기본 그룹: 현황에서 고른 그룹 필터 > 팀 기본 그룹(준법팀 '준법') > 미선택
  const initialGroup = group
    ?? (team.default_group && groups.includes(team.default_group) ? team.default_group : '');
  const teamIdNum = team.team_id ?? Number(teamId);
  // 차주 계획 작성에만 '이월할 전주 업무' 드롭다운(G1). 실적 작성에는 없다.
  const carry = type === 'plan' ? buildCarryPicker(group) : null;
  const ui = buildTaskForm({
    groups,
    dateLabel: info.dateLabel,
    authorName: me.display_name, // 이름만(실적·계획 공통, 기존과 같음)
    authorHelp: '등록자는 로그인한 계정으로 서버가 기록합니다. 다른 사람이 수정해도 바뀌지 않습니다.',
    initial: { group_name: initialGroup },
    canConfirm: true, // 새 작성: 작성자가 곧 원등록자
    carry: carry ? { select: carry.select, extra: carry.extra } : null,
    cancel: el('a', { class: 'btn', href: back, testid: 'task-form-cancel', text: '취소' }),
    onSubmit: async (v, action) => {
      let item;
      const source = carry ? carry.selected() : null;
      try {
        // 등록자·이름·이메일·상태는 보내지 않는다. 확정 여부는 action으로만 요청한다.
        // 전주 업무를 골랐으면 원본 task_id만 함께 보낸다(입력 필드는 화면 값 그대로).
        item = await api.createTask({ team_id: teamIdNum, report_date: w.report_date, kind: type, ...v, action,
          carry_from_task_id: source ? source.task_id : undefined });
      } catch (err) {
        if (seq !== routeSeq) return;
        if (source && carry.handleError(err, ui, source)) return;
        handleSaveError(err, ui, me);
        return;
      }
      if (seq !== routeSeq) return;
      const dest = teamHash(item?.team_id ?? teamId, item?.report_date ?? w.report_date, group);
      pendingFlash = { text: `'${item?.title ?? v.title}' 업무를 ${source ? '이월해 ' : ''}${action === 'confirm' ? '저장(확정)' : '임시저장'}했습니다.`, hash: dest };
      navigate(dest);
    },
  });
  if (carry) carry.attach(ui, () => api.getCarryCandidates(teamIdNum, w.report_date), seq);

  setPage(el('section', { class: 'card', testid: 'task-new-view', 'data-type': type, 'aria-labelledby': 'task-new-title' }, head, target, ui.form),
    team.team_id ?? teamId);
  if (carry) carry.load();
}

// ---------- 4단계 G절: 차주 계획 작성의 '이월할 전주 업무' 드롭다운 ----------
// 후보 선택 = 업무명·주요 내용 미리 채우기(수정 가능). 그룹·예정일은 현재 폼 값 유지.
// '직접 입력'으로 되돌리면 연결만 해제(입력값 유지, carry_from_task_id 미전송).
// 후보 조회가 실패하거나 0건이어도 직접 입력으로 계속 작성할 수 있다.
function buildCarryPicker(group) {
  const DIRECT = '';
  let candidates = [];
  let ui = null; let fetcher = null; let seq = 0;

  const select = el('select', { id: 'carry-source', class: 'input', testid: 'carry-source-select',
    'aria-describedby': 'carry-source-help carry-source-status field-error-carry_from_task_id' },
  el('option', { value: DIRECT, text: '직접 입력' }));
  const help = el('span', { id: 'carry-source-help', class: 'muted small', testid: 'carry-source-help',
    text: '내가 처음 등록한 바로 앞 주 업무(이 보고일의 주간 실적, 지난 보고의 차주 계획) 중 Drop되지 않은 항목입니다. 고르면 업무명·주요 내용을 채웁니다(수정 가능). 그룹·예정일은 바뀌지 않습니다.' });
  const status = el('span', { id: 'carry-source-status', class: 'muted small', testid: 'carry-source-status', role: 'status' });
  const existingBox = el('p', { class: 'notice small', testid: 'carry-existing-notice', hidden: true });

  const selected = () => {
    if (select.value === DIRECT) return null;
    return candidates.find((c) => String(c.task_id) === select.value) ?? null;
  };

  const existingText = (ex) => `${ex.report_date ? `${shortDate(ex.report_date)} 보고 차주 계획` : '기존 이월 계획'}${ex.title ? ` · ${ex.title}` : ''}`;

  // 현재 선택에 맞게 '이미 이월됨' 안내와 저장 버튼 막기를 맞춘다.
  function syncExisting() {
    const c = selected();
    const ex = c && c.existing_carry && c.existing_carry.task_id != null ? c.existing_carry : null;
    if (ex) {
      put(existingBox, '이미 이월한 계획이 있습니다 → ',
        el('a', { href: withGroup(`#/task/${encodeURIComponent(ex.task_id)}`, group), testid: 'carry-existing-link', text: existingText(ex) }),
        el('br'), '같은 업무를 다시 이월할 수 없어 임시저장·저장이 막혀 있습니다. 다른 업무를 고르거나 \'직접 입력\'으로 바꿔 주세요.');
      existingBox.hidden = false;
    } else {
      existingBox.hidden = true;
      put(existingBox);
    }
    ui?.setBlocked(!!ex);
  }

  select.addEventListener('change', () => {
    ui?.clearFieldError('carry_from_task_id');
    const c = selected();
    if (c) ui?.fillTitleContent({ title: c.title, content: c.content });
    syncExisting();
  });

  function renderOptions(keepValue) {
    put(select, el('option', { value: DIRECT, text: '직접 입력' }),
      ...candidates.map((c) => el('option', { value: String(c.task_id), text: carryCandidateLabel(c),
        'data-kind': c.kind, 'data-existing': c.existing_carry ? 'true' : null })));
    select.value = keepValue && candidates.some((c) => String(c.task_id) === keepValue) ? keepValue : DIRECT;
  }

  async function load() {
    const keep = select.value;
    const mySeq = seq;
    select.disabled = true;
    put(status, '이월 후보를 불러오는 중입니다…');
    let res;
    try {
      res = await fetcher();
    } catch (err) {
      if (mySeq !== routeSeq) return;
      select.disabled = false;
      if (redirectIfAuthError(err)) return;
      candidates = [];
      renderOptions(DIRECT);
      syncExisting();
      put(status, 
        el('span', { class: 'field-error', testid: 'carry-source-error',
          text: `이월 후보를 불러오지 못했습니다. ${err instanceof NetworkError ? '서버 연결을 확인해 주세요.' : err?.message ?? ''} 직접 입력으로 계속 작성할 수 있습니다. ` }),
        el('button', { type: 'button', class: 'btn btn--small', testid: 'carry-source-retry', text: '다시 불러오기', onclick: load }));
      return;
    }
    if (mySeq !== routeSeq) return;
    select.disabled = false;
    candidates = (Array.isArray(res?.items) ? res.items : []).filter((c) => c && c.task_id != null);
    renderOptions(keep);
    syncExisting();
    put(status, candidates.length
      ? `이월할 수 있는 전주 업무 ${candidates.length}건`
      : el('span', { testid: 'carry-source-empty', text: '이월할 전주 업무가 없습니다. 직접 입력해 주세요.' }));
  }

  // 서버가 이월을 거부했을 때(입력은 그대로 둠). 처리했으면 true.
  function handleError(err, formUi, source) {
    if (!(err instanceof ApiError)) return false;
    const reloadBtn = () => el('button', { type: 'button', class: 'btn', testid: 'carry-source-reload', text: '이월 후보 다시 불러오기', onclick: load });
    const keep = '입력한 내용은 저장되지 않았고 그대로 남아 있습니다.';
    const toDirect = '\'직접 입력\'으로 바꾸면 이월 연결 없이 저장할 수 있습니다.';
    switch (err.code) {
      case 'DUPLICATE_DERIVED': {
        const ex = existingFromDuplicate(err);
        if (ex) { source.existing_carry = ex; put(select.querySelector(`option[value="${CSS.escape(String(source.task_id))}"]`), carryCandidateLabel(source)); }
        syncExisting(); // 기존 항목이 있으면 안내 + 저장 막기
        formUi.showGeneral(`이미 이월한 계획이 있습니다. 새 항목을 만들지 않았습니다. ${keep}`, [],
          ex ? el('a', { class: 'btn', href: withGroup(`#/task/${encodeURIComponent(ex.task_id)}`, group), testid: 'duplicate-existing-link',
            text: `기존 항목 열기 (${existingText(ex)})` }) : reloadBtn());
        return true;
      }
      case 'CARRY_NOT_OWNER':
        formUi.showGeneral(`본인이 처음 등록한 업무만 이월할 수 있습니다. ${keep} ${toDirect}`);
        return true;
      case 'CARRY_TEAM_MISMATCH':
        formUi.showGeneral(`선택한 전주 업무는 이 팀의 업무가 아니어서 이월할 수 없습니다. ${keep} ${toDirect}`, [], reloadBtn());
        return true;
      case 'CARRY_WEEK_MISMATCH':
        formUi.showGeneral(`선택한 업무는 이 주차로 이월할 수 없습니다. 바로 앞 주를 대상으로 한 업무만 이월할 수 있습니다. ${keep} ${toDirect}`, [], reloadBtn());
        return true;
      case 'CARRY_SOURCE_NOT_FOUND':
        formUi.showGeneral(`선택한 전주 업무를 찾을 수 없습니다. 다른 사용자가 삭제했을 수 있습니다. ${keep} ${toDirect}`, [], reloadBtn());
        return true;
      case 'TASK_DROPPED':
        formUi.showGeneral(`선택한 전주 업무가 Drop(업무 중단)되어 이월할 수 없습니다. ${keep} ${toDirect}`, [], reloadBtn());
        return true;
      default:
        return false;
    }
  }

  return {
    select,
    extra: [existingBox, help, status],
    selected,
    attach: (formUi, fn, routeSeqAtRender) => { ui = formUi; fetcher = fn; seq = routeSeqAtRender; },
    load,
    handleError,
  };
}

// ---------- 업무 상세 (#/task/:id) ----------

function taskNotFoundView() {
  return el('section', { class: 'card', testid: 'task-not-found', 'aria-labelledby': 'task-nf-title' },
    el('h1', { id: 'task-nf-title', text: '업무를 찾을 수 없습니다' }),
    el('p', { class: 'muted', text: '삭제되었거나 주소가 올바르지 않습니다.' }),
    el('a', { class: 'btn', href: '#/', testid: 'go-home', text: '첫 화면으로' }));
}

function taskTargetText(t) {
  return `${t.team_name ?? ''} · ${longDate(t.report_date)} 보고 · ${t.kind_label ?? TYPE_INFO[t.kind]?.label ?? ''}`;
}

async function renderTaskDetail(seq, taskId, query = null) {
  setTitle('업무 상세');
  setView(loadingBox('업무를 불러오는 중입니다…'));
  const retry = () => renderTaskDetail(seq, taskId, query);
  const group = groupParam(query); // 현황의 그룹 필터를 수정 화면·복귀 주소로 이어 준다
  const me = await requireMe(seq, retry);
  if (!me) return;

  let t;
  try {
    t = await api.getTask(taskId);
  } catch (err) {
    if (seq !== routeSeq) return;
    showLoadError(err, retry, { notFound: taskNotFoundView() });
    return;
  }
  if (seq !== routeSeq) return;
  t = t?.task ?? t ?? {};
  setTitle(`${t.title ?? '업무'} 상세`);

  const teamBack = teamHash(t.team_id, t.report_date, group);
  const dateLabel = t.due_date_label ?? TYPE_INFO[t.kind]?.dateLabel ?? '날짜';
  const field = (label, testid, value) => [el('dt', { text: label }), el('dd', { testid }, value)];
  const confirmed = t.status === 'confirmed';

  const actions = [];
  if (t.can_edit) actions.push(el('a', { class: 'btn btn--primary', href: withGroup(`#/task/${encodeURIComponent(t.task_id)}/edit`, group), testid: 'task-edit', text: '수정' }));
  if (t.can_delete) {
    const delBtn = el('button', { type: 'button', class: 'btn btn--danger', testid: 'task-delete', text: '삭제' });
    delBtn.addEventListener('click', () => openDeleteDialog(seq, t, me, delBtn, teamBack));
    actions.push(delBtn);
  }
  const dropped = t.is_dropped === true;

  // 5단계: 업무 카드 아래 코멘트 영역(별도 카드). 코멘트 조작은 이 영역만 다시 그리고 업무 카드(상태 배지 등)는 그대로 둔다.
  setPage([el('section', { class: 'card', testid: 'task-detail', 'data-task-id': t.task_id, 'aria-labelledby': 'task-title' },
    el('div', { class: 'card__head' },
      el('h1', { id: 'task-title', testid: 'task-detail-title', text: t.title ?? `업무 #${taskId}` }),
      el('a', { class: 'btn', href: teamBack, testid: 'task-back-team', text: '팀 화면으로' })),
    takeFlash(),
    el('p', { class: 'muted', testid: 'task-detail-target', text: taskTargetText(t) }),
    dropped ? el('p', { class: 'notice small', testid: 'task-detail-dropped' },
      dropBadge('task-detail-drop-badge'), ' 이 업무는 Drop(업무 중단)되었습니다.') : null,
    sourceLine(t, group, 'task-source'),
    el('dl', { class: 'info-grid' },
      field('상태', 'task-detail-status', el('span', { class: 'status-line' },
        dropped ? dropBadge('task-detail-status-drop') : null,
        dropped ? el('span', { class: 'task-row__sep', 'aria-hidden': 'true', text: '·' }) : null,
        statusBadge(t, 'task-detail-status-badge'))),
      field('팀', 'task-detail-team', t.team_name ?? ''),
      field('보고 주차', 'task-detail-week', `${longDate(t.report_date)} 보고`),
      field('구분', 'task-detail-kind', t.kind_label ?? ''),
      field('그룹구분', 'task-detail-group', t.group_name ?? ''),
      field('업무명', 'task-detail-name', t.title ?? ''),
      field(dateLabel, 'task-detail-date', t.due_date || '미정'),
      field('주요 내용', 'task-detail-content', t.content
        ? el('span', { class: 'pre-wrap', text: t.content })
        : el('span', { class: 'muted', text: '(내용 없음)' })),
      field('등록자(원등록자)', 'task-detail-author', personLabel(t.created_by)),
      field('등록 시각', 'task-detail-created-at', formatKstDateTime(t.created_at)),
      // 최종 수정자·시각은 수정 이력이 있을 때만 표시(TK-51)
      t.updated_by ? field('최종 수정자', 'task-detail-updater', personLabel(t.updated_by)) : null,
      t.updated_by ? field('최종 수정 시각', 'task-detail-updated-at', formatKstDateTime(t.updated_at)) : null,
      // 확정자·확정 시각은 확정 상태일 때만 표시
      confirmed ? field('확정자', 'task-detail-confirmer', t.confirmed_by ? personLabel(t.confirmed_by) : '-') : null,
      confirmed ? field('확정 시각', 'task-detail-confirmed-at', t.confirmed_at ? formatKstDateTime(t.confirmed_at) : '-') : null,
    ),
    derivedList(t, group),
    deriveActions(seq, t, me, group),
    actions.length
      ? el('div', { class: 'btn-row', testid: 'task-actions' }, ...actions)
      : el('p', { class: 'notice small', testid: 'task-readonly-notice',
        text: me.role === 'cfo' ? 'CFO 계정은 업무를 수정·삭제할 수 없습니다. 아래에서 코멘트를 작성할 수 있습니다.' : '현재 계정은 이 업무를 수정·삭제할 수 없습니다.' }),
  ), buildCommentSection(seq, t, me)], t.team_id);
}

// ---------- 5단계: 업무별 코멘트 (#/task/:id 아래) ----------
// 조회 범위는 서버가 정한다(계약 stage5 F절: 모든 역할이 업무의 코멘트 전체 조회). 화면은 받은 목록·건수를 거르지 않고 그대로 보여준다. 작성자는 서버가 세션 user_id로 기록하므로
// 요청 본문에는 body(·version)만 넣는다. 코멘트 조작은 이 영역만 다시 그리고 업무 카드(상태 배지 등)는 건드리지 않는다.

function buildCommentSection(seq, t, me) {
  const taskId = t.task_id;
  const caps = (me && me.capabilities) || {};
  const canWrite = caps.comment_write !== false; // 계약: CFO 포함 모든 로그인 사용자. 서버가 false를 줄 때만 숨긴다.
  const state = {
    comments: null,
    count: Number.isInteger(t.comment_count) ? t.comment_count : null,
    scope: caps.comment_view_scope ?? null,
  };
  const editing = new Map(); // comment_id → { draft, version, msg: { text, latest?, locked? } | null }

  const countEl = el('span', { testid: 'comment-count' });
  const scopeNote = el('p', { class: 'muted small comment-scope', testid: 'comment-scope-note', hidden: true });
  const statusEl = el('p', { class: 'alert alert--ok small', role: 'status', testid: 'comment-status', hidden: true });
  const listWrap = el('div', { class: 'comment-list-wrap' });

  const syncHead = () => {
    countEl.textContent = state.count == null ? '' : ` (${state.count})`;
    const note = commentScopeNote(state.scope);
    scopeNote.textContent = note ?? '';
    scopeNote.hidden = !note;
  };
  const showStatus = (text) => { statusEl.textContent = text || ''; statusEl.hidden = !text; };

  // 401·사용 중지면 로그인으로 보낸다(true 반환)
  const authGone = (err) => err instanceof ApiError && (err.status === 401 || err.code === 'ACCOUNT_INACTIVE') && redirectIfAuthError(err);
  const isMine = (c) => !!(c && c.created_by && me && c.created_by.user_id === me.user_id);

  async function load({ keepStatus = false } = {}) {
    if (!keepStatus) showStatus('');
    if (state.comments == null) put(listWrap, loadingBox('코멘트를 불러오는 중입니다…'));
    let data;
    try {
      data = await api.getComments(taskId);
    } catch (err) {
      if (seq !== routeSeq || authGone(err)) return false;
      const text = err instanceof NetworkError ? err.message
        : err instanceof ApiError && err.code === 'TASK_NOT_FOUND' ? '업무가 삭제되어 코멘트를 표시할 수 없습니다.'
          : `코멘트를 불러오지 못했습니다. ${err.message ?? ''}`.trim();
      put(listWrap, el('div', { class: 'alert alert--error', role: 'alert', testid: 'comment-load-error' },
        el('p', { text }),
        el('button', { type: 'button', class: 'btn', testid: 'comment-retry', text: '다시 시도', onclick: () => load() })));
      return false;
    }
    if (seq !== routeSeq) return false;
    state.comments = Array.isArray(data?.comments) ? data.comments.filter((c) => c && c.comment_id != null) : [];
    state.count = Number.isInteger(data?.visible_count) ? data.visible_count : state.comments.length;
    if (state.scope == null && typeof data?.scope === 'string') state.scope = data.scope;
    syncHead();
    renderList();
    return true;
  }

  function renderList(focusId = null) {
    const list = state.comments ?? [];
    if (!list.length) {
      put(listWrap, el('p', { class: 'empty', testid: 'comment-empty', text: '표시할 코멘트가 없습니다' }));
      return;
    }
    put(listWrap, el('ul', { class: 'comment-list', testid: 'comment-list' }, list.map(commentItem)));
    if (focusId != null) listWrap.querySelector(`[data-testid="comment-edit-input-${focusId}"]`)?.focus();
  }

  function counterText(node, value) {
    const n = charCount(String(value ?? '').trim());
    node.textContent = `${n} / ${COMMENT_MAX}`;
    node.classList.toggle('counter--full', n === COMMENT_MAX);
    node.classList.toggle('counter--over', n > COMMENT_MAX);
  }

  function commentItem(c) {
    const id = c.comment_id;
    const ed = editing.get(id);
    const canEdit = typeof c.can_edit === 'boolean' ? c.can_edit : isMine(c);
    const canDelete = typeof c.can_delete === 'boolean' ? c.can_delete : isMine(c);
    const head = el('div', { class: 'comment__head' },
      el('strong', { class: 'comment__author', testid: `comment-author-${id}`, text: c.created_by?.display_name ?? '' }),
      el('span', { class: 'muted small', testid: `comment-date-${id}`, text: commentDate(c) }),
      commentEdited(c) ? el('span', { class: 'muted small', testid: `comment-edited-${id}`, text: '· 수정됨' }) : null,
      !ed && (canEdit || canDelete) ? el('span', { class: 'comment__actions' },
        canEdit ? el('button', { type: 'button', class: 'btn btn--small', testid: `comment-edit-${id}`, text: '수정',
          'aria-label': '내 코멘트 수정',
          onclick: () => { editing.set(id, { draft: c.body ?? '', version: c.version, msg: null }); showStatus(''); renderList(id); } }) : null,
        canDelete ? el('button', { type: 'button', class: 'btn btn--small', testid: `comment-delete-${id}`, text: '삭제',
          'aria-label': '내 코멘트 삭제', onclick: (e) => openCommentDeleteDialog(c, e.currentTarget) }) : null) : null);
    return el('li', { class: 'comment', testid: `comment-item-${id}`, 'data-comment-id': id },
      head,
      ed ? editBox(c, ed) : el('p', { class: 'comment__body pre-wrap', testid: `comment-body-${id}`, text: c.body ?? '' }));
  }

  function editBox(c, ed) {
    const id = c.comment_id;
    const input = el('textarea', { class: 'input comment__textarea', rows: 3, testid: `comment-edit-input-${id}`,
      'aria-label': '코멘트 수정 내용', 'aria-describedby': `comment-edit-counter-${id}` });
    input.value = ed.draft;
    const counter = el('span', { class: 'counter', id: `comment-edit-counter-${id}`, testid: `comment-edit-counter-${id}` });
    counterText(counter, input.value);
    const msg = el('div', { class: 'alert alert--error small', role: 'alert', testid: `comment-edit-error-${id}`, hidden: !ed.msg });
    if (ed.msg) {
      add(msg, el('p', { text: ed.msg.text }));
      if (ed.msg.latest != null) {
        add(msg, el('p', { class: 'small', text: '최신 내용:' }),
          el('p', { class: 'comment__latest pre-wrap', testid: `comment-conflict-latest-${id}`, text: ed.msg.latest }));
      }
      const latestC = ed.msg.latestComment;
      if (latestC) {
        add(msg, el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn btn--small', testid: `comment-reload-latest-${id}`, text: '최신 불러오기',
          onclick: () => {
            // 이때만 최신 본문·version으로 바꾼다(입력란을 최신 본문으로 덮어씀).
            ed.version = latestC.version;
            ed.draft = latestC.body ?? '';
            ed.msg = null;
            state.comments = state.comments.map((x) => (x.comment_id === id ? latestC : x));
            renderList(id);
          } })));
      }
    }
    const save = el('button', { type: 'button', class: 'btn btn--primary btn--small', testid: `comment-edit-save-${id}`, text: '저장', disabled: !!ed.msg?.locked });
    const cancel = el('button', { type: 'button', class: 'btn btn--small', testid: `comment-edit-cancel-${id}`, text: '취소' });
    input.addEventListener('input', () => { ed.draft = input.value; counterText(counter, input.value); });
    cancel.addEventListener('click', async () => {
      const locked = ed.msg?.locked;
      editing.delete(id);
      if (locked) await load({ keepStatus: true }); else renderList();
      listWrap.querySelector(`[data-testid="comment-edit-${id}"]`)?.focus();
    });
    let busy = false;
    save.addEventListener('click', async () => {
      if (busy) return;
      const v = validateCommentBody(input.value);
      if (v) { ed.msg = { text: v }; renderList(id); return; }
      busy = true; save.disabled = true; cancel.disabled = true; save.textContent = '저장 중…';
      let res;
      try {
        res = await api.updateComment(id, { body: input.value, version: ed.version });
      } catch (err) {
        busy = false;
        if (seq !== routeSeq || authGone(err)) return;
        await handleEditError(c, ed, err);
        if (seq !== routeSeq) return;
        renderList(id);
        return;
      }
      if (seq !== routeSeq) return;
      editing.delete(id);
      const updated = res?.comment ?? res;
      if (updated && updated.comment_id === id) {
        state.comments = state.comments.map((x) => (x.comment_id === id ? updated : x));
        renderList();
      } else {
        await load({ keepStatus: true });
      }
      showStatus('코멘트를 수정했습니다.');
      listWrap.querySelector(`[data-testid="comment-edit-${id}"]`)?.focus();
    });
    return el('div', { class: 'comment__edit' },
      input,
      el('span', { class: 'muted small' }, `최대 ${COMMENT_MAX}자 · `, counter),
      msg,
      el('div', { class: 'btn-row' }, save, cancel));
  }

  async function handleEditError(c, ed, err) {
    const id = c.comment_id;
    if (err instanceof ApiError && err.status === 409) {
      // 입력은 그대로 두고 최신 내용을 보여준 뒤, 최신 version으로 다시 저장할 수 있게 한다.
      let latest = latestCommentFromConflict(err);
      if (!latest) {
        try {
          const data = await api.getComments(taskId);
          latest = (Array.isArray(data?.comments) ? data.comments : []).find((x) => x && x.comment_id === id) || null;
        } catch { latest = null; }
      }
      if (latest && latest.comment_id === id) {
        // D5-01: version은 바꾸지 않는다(그대로 다시 저장하면 다시 409). '최신 불러오기'를 눌러야 최신 본문·version으로 바뀐다.
        ed.msg = { text: '다른 화면에서 이 코멘트가 먼저 수정되었습니다. 입력한 내용은 그대로 두었습니다. 아래 최신 내용을 확인하고 \'최신 불러오기\'를 누른 뒤 다시 수정해 주세요. (최신 불러오기를 누르면 입력란이 최신 내용으로 바뀝니다.)',
          latest: latest.body ?? '', latestComment: latest };
      } else {
        ed.msg = { text: '이 코멘트는 이미 삭제되었습니다. 입력한 내용은 저장되지 않았습니다. 취소를 누르면 목록을 새로 불러옵니다.', locked: true };
      }
      return;
    }
    if (err instanceof ApiError && err.status === 404) {
      ed.msg = { text: '코멘트를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다. 취소를 누르면 목록을 새로 불러옵니다.', locked: true };
      return;
    }
    if (err instanceof ApiError && err.status === 403) {
      ed.msg = { text: `본인이 작성한 코멘트만 수정할 수 있습니다. (${err.message})`, locked: true };
      return;
    }
    if (err instanceof ApiError && err.status === 400 && err.fields) {
      ed.msg = { text: err.fields.body ?? (Object.values(err.fields).join(' ') || err.message) };
      return;
    }
    ed.msg = { text: err instanceof NetworkError ? err.message : `코멘트를 수정하지 못했습니다. ${err.message ?? ''}`.trim() };
  }

  function openCommentDeleteDialog(c, opener) {
    const id = c.comment_id;
    const msg = el('div', { class: 'alert alert--error', testid: 'comment-delete-error', role: 'alert', hidden: true });
    const confirmBtn = el('button', { type: 'button', class: 'btn btn--danger', testid: 'comment-delete-confirm', text: '삭제' });
    const cancelBtn = el('button', { type: 'button', class: 'btn', testid: 'comment-delete-cancel', text: '취소' });
    const body = String(c.body ?? '');
    const chars = [...body];
    const preview = chars.length > 200 ? `${chars.slice(0, 200).join('')}…` : body;
    const dlg = el('dialog', { class: 'dialog', testid: 'comment-delete-dialog', 'aria-labelledby': 'comment-delete-title', 'aria-describedby': 'comment-delete-scope' },
      el('h2', { id: 'comment-delete-title', text: '이 코멘트를 삭제할까요?' }),
      el('dl', { class: 'info-grid dialog__target' },
        el('dt', { text: '업무' }), el('dd', { text: t.title ?? `업무 #${taskId}` }),
        el('dt', { text: '작성' }), el('dd', { text: `${c.created_by?.display_name ?? ''} · ${commentDate(c)}` }),
        el('dt', { text: '내용' }), el('dd', {}, el('span', { class: 'pre-wrap', testid: 'comment-delete-preview', text: preview }))),
      el('p', { id: 'comment-delete-scope', class: 'notice', text: '삭제 범위: 이 코멘트 1건. 업무와 다른 코멘트에는 영향이 없습니다.' }),
      msg,
      el('div', { class: 'form-actions' }, confirmBtn, cancelBtn));
    let reloadOnClose = false;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      if (reloadOnClose && seq === routeSeq) load({ keepStatus: true });
      if (opener?.isConnected) opener.focus();
    };
    cancelBtn.addEventListener('click', close);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!cancelBtn.disabled) close(); }); // Esc
    window.addEventListener('hashchange', () => { reloadOnClose = false; close(); }, { once: true });
    const fail = (text) => { put(msg, el('p', { text })); msg.hidden = false; };

    let busy = false;
    confirmBtn.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      msg.hidden = true;
      confirmBtn.disabled = true; cancelBtn.disabled = true; confirmBtn.textContent = '삭제 중…';
      try {
        await api.deleteComment(id, c.version);
      } catch (err) {
        busy = false;
        confirmBtn.disabled = false; cancelBtn.disabled = false; confirmBtn.textContent = '삭제';
        if (seq !== routeSeq) return;
        if (err instanceof ApiError && (err.status === 401 || err.code === 'ACCOUNT_INACTIVE')) { close(); redirectIfAuthError(err); return; }
        if (err instanceof ApiError && err.status === 409) {
          confirmBtn.disabled = true; reloadOnClose = true;
          fail('다른 화면에서 이 코멘트가 먼저 수정되었습니다. 취소를 눌러 최신 내용을 확인한 뒤 다시 삭제해 주세요.');
          return;
        }
        if (err instanceof ApiError && err.status === 404) {
          confirmBtn.disabled = true; reloadOnClose = true;
          fail('이미 삭제된 코멘트입니다. 취소를 누르면 목록을 새로 불러옵니다.');
          return;
        }
        if (err instanceof ApiError && err.status === 403) { fail(`본인이 작성한 코멘트만 삭제할 수 있습니다. (${err.message})`); return; }
        fail(err instanceof NetworkError ? err.message : `코멘트를 삭제하지 못했습니다. ${err.message ?? ''}`.trim());
        return;
      }
      editing.delete(id);
      reloadOnClose = false;
      close();
      if (seq !== routeSeq) return;
      const ok = await load();
      if (ok) showStatus('코멘트를 삭제했습니다.');
      if (input.isConnected) input.focus();
    });

    add(document.body, dlg);
    dlg.showModal();
    cancelBtn.focus();
  }

  // 작성 입력란(여러 줄). maxlength는 UTF-16 단위라 쓰지 않고 서버와 같은 기준으로 센다.
  const input = el('textarea', { id: 'comment-input', class: 'input comment__textarea', rows: 3, testid: 'comment-input',
    placeholder: '코멘트를 입력해 주세요', 'aria-describedby': 'comment-counter-label comment-form-error' });
  const counter = el('span', { class: 'counter', testid: 'comment-counter', 'aria-live': 'polite' });
  counterText(counter, '');
  const formError = el('p', { id: 'comment-form-error', class: 'field-error', testid: 'comment-form-error', role: 'alert', hidden: true });
  const submitBtn = el('button', { type: 'submit', class: 'btn btn--primary', testid: 'comment-submit', text: '등록' });
  const setFormError = (text) => {
    formError.textContent = text ?? '';
    formError.hidden = !text;
    if (text) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  };
  input.addEventListener('input', () => { counterText(counter, input.value); if (!formError.hidden) setFormError(null); });
  let submitting = false;
  const form = el('form', { class: 'comment-form', testid: 'comment-form', novalidate: true },
    el('label', { for: 'comment-input', class: 'strong', text: '코멘트 작성' }),
    input,
    el('div', { class: 'comment-form__foot' },
      el('span', { id: 'comment-counter-label', class: 'muted small' }, `최대 ${COMMENT_MAX}자 · `, counter),
      submitBtn),
    formError);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return; // 중복 등록 방지
    const v = validateCommentBody(input.value);
    if (v) { setFormError(v); input.focus(); return; }
    setFormError(null);
    showStatus('');
    submitting = true; submitBtn.disabled = true; submitBtn.textContent = '등록 중…';
    try {
      await api.createComment(taskId, input.value);
    } catch (err) {
      submitting = false; submitBtn.disabled = false; submitBtn.textContent = '등록';
      if (seq !== routeSeq || authGone(err)) return;
      if (err instanceof ApiError && err.status === 404) setFormError('업무가 삭제되어 코멘트를 등록할 수 없습니다. 팀 화면에서 목록을 확인해 주세요.');
      else if (err instanceof ApiError && err.status === 403) setFormError(`코멘트를 등록할 권한이 없습니다. (${err.message})`);
      else if (err instanceof ApiError && err.status === 400 && err.fields) setFormError(err.fields.body ?? Object.values(err.fields).join(' '));
      else setFormError(err instanceof NetworkError ? err.message : `코멘트를 등록하지 못했습니다. ${err.message ?? ''}`.trim());
      return; // 입력 내용은 그대로 둔다
    }
    submitting = false; submitBtn.disabled = false; submitBtn.textContent = '등록';
    if (seq !== routeSeq) return;
    input.value = '';
    counterText(counter, '');
    await load();
    showStatus('코멘트를 등록했습니다.');
  });

  syncHead();
  load();

  return el('section', { class: 'card comment-section', testid: 'comment-section', 'aria-labelledby': 'comment-title' },
    el('h2', { id: 'comment-title', testid: 'comment-heading' }, '코멘트', countEl),
    scopeNote,
    statusEl,
    listWrap,
    canWrite ? form : el('p', { class: 'notice small', testid: 'comment-readonly-notice', text: '현재 계정은 코멘트를 작성할 수 없습니다.' }));
}

// ---------- 4단계: 출처·파생 항목·실적 생성 ----------
// (이월은 G절 변경으로 상세 화면에서 하지 않는다. carry 라벨은 파생 목록 표시용으로만 남긴다.)

const ACTION_INFO = {
  to_actual: { label: '실적 생성', title: '실적을 생성할까요?', existing: '이미 실적을 생성했습니다' },
  carry: { label: '이월' },
};

// 출처 줄: "이월 출처: 11/20 보고 차주 계획 · 업무명"(원본 링크) / 원본이 삭제됐으면 "원본 삭제됨".
// testid: <prefix>(줄), <prefix>-link(원본 링크), <prefix>-deleted(삭제 안내)
function sourceLine(t, group, prefix) {
  const label = sourceBadgeLabel(t);
  const src = t.source && typeof t.source === 'object' ? t.source : null;
  if (!label && !src) return null;
  const head = `${label ?? '원본'} 출처: `;
  if (!src || src.deleted === true || src.task_id == null) {
    return el('p', { class: 'source-line small', testid: prefix },
      el('span', { class: 'muted', text: head }),
      el('span', { class: 'muted', testid: `${prefix}-deleted`, text: '원본 삭제됨' }));
  }
  const kindLabel = src.kind_label ?? KIND_LABELS[src.kind] ?? '';
  return el('p', { class: 'source-line small', testid: prefix },
    el('span', { class: 'muted', text: head }),
    el('a', { href: withGroup(`#/task/${encodeURIComponent(src.task_id)}`, group), testid: `${prefix}-link`,
      text: `${shortDate(src.report_date)} 보고 ${kindLabel} · ${src.title ?? `업무 #${src.task_id}`}` }));
}

function derivedText(d) {
  return `${shortDate(d.report_date)} 보고 ${d.kind_label ?? KIND_LABELS[d.kind] ?? ''}`;
}

// 이 항목에서 만들어진(삭제되지 않은) 파생 항목 링크 목록
function derivedList(t, group) {
  const { derived } = deriveView(t);
  if (!derived.length) return null;
  return el('div', { class: 'derived', testid: 'task-derived-list' },
    el('p', { class: 'muted small derived__title', text: '이 업무에서 만든 항목' }),
    el('ul', { class: 'derived__list' },
      derived.filter((d) => d && d.task_id != null).map((d) => el('li', {},
        el('span', { class: 'badge badge--source', text: d.action_label ?? ACTION_INFO[d.action]?.label ?? d.action ?? '' }), ' ',
        el('a', { href: withGroup(`#/task/${encodeURIComponent(d.task_id)}`, group), testid: `task-derived-link-${d.task_id}`,
          text: derivedText(d) })))));
}

// 상세의 실적 생성 조작. 서버 힌트 can_to_actual이 true일 때만 버튼을 둔다(없으면 숨김).
// 이월은 차주 계획 작성 화면의 '이월할 전주 업무'에서 한다(G1) — 상세에는 이월 버튼·링크가 없다.
function deriveActions(seq, t, me, group) {
  const v = deriveView(t);
  if (!t.can_edit && !v.canToActual) return null; // CFO 등 편집 권한 없음
  if (v.dropped) {
    return el('p', { class: 'notice small', testid: 'task-derive-dropped',
      text: 'Drop된 업무는 실적 생성할 수 없고, 다음 주 계획의 이월 후보에도 나오지 않습니다.' });
  }
  const items = [];
  const existingLink = (action, d, testid) => el('p', { class: 'derive-existing small', testid },
    `${ACTION_INFO[action].existing} → `,
    el('a', { href: withGroup(`#/task/${encodeURIComponent(d.task_id)}`, group), testid: `${testid}-link`, text: derivedText(d) }));
  const button = (action, testid) => {
    const b = el('button', { type: 'button', class: 'btn', testid, text: ACTION_INFO[action].label });
    b.addEventListener('click', () => openDeriveDialog(seq, t, me, action, b, group));
    return b;
  };
  if (v.showToActual) {
    if (v.existingToActual) items.push(existingLink('to_actual', v.existingToActual, 'task-to-actual-existing'));
    else if (v.canToActual) items.push(button('to_actual', 'task-to-actual'));
  }
  if (!items.length) return null;
  return el('div', { class: 'derive-actions', testid: 'task-derive-actions' },
    el('div', { class: 'btn-row derive-actions__row' }, ...items),
    el('p', { class: 'muted small', text: '실적 생성은 다음 주 주간 실적으로 새 항목을 만듭니다. 원본은 그대로 남습니다.' }));
}

// 실적 생성 확인 대화(브라우저 confirm 대신 화면 안 대화 상자)
function openDeriveDialog(seq, t, me, action, opener, group) {
  const info = ACTION_INFO[action];
  const target = deriveTarget(t, action);
  const teamBack = teamHash(t.team_id, t.report_date, group);
  const msg = el('div', { class: 'alert alert--error', testid: 'derive-error', role: 'alert', hidden: true });
  const confirmBtn = el('button', { type: 'button', class: 'btn btn--primary', testid: 'derive-confirm', text: info.label });
  const cancelBtn = el('button', { type: 'button', class: 'btn', testid: 'derive-cancel', text: '취소' });
  const row = (k, v, testid) => [el('dt', { text: k }), el('dd', { testid, text: v })];

  const dlg = el('dialog', { class: 'dialog', testid: 'derive-dialog', 'data-action': action,
    'aria-labelledby': 'derive-title', 'aria-describedby': 'derive-notice' },
  el('h2', { id: 'derive-title', text: info.title }),
  el('dl', { class: 'info-grid dialog__target', testid: 'derive-target' },
    row('원본', `${longDate(t.report_date)} 보고 ${t.kind_label ?? KIND_LABELS[t.kind] ?? ''}`, 'derive-source'),
    row('대상 팀', t.team_name ?? '', 'derive-target-team'),
    row('대상 보고 주차', target ? reportTargetLabel(target.report_date, target.kind) : '서버 규칙에 따라 정해집니다', 'derive-target-week'),
    row('업무명', t.title ?? '', 'derive-target-title')),
  el('p', { id: 'derive-notice', class: 'notice', testid: 'derive-notice' },
    el('strong', { text: '원본은 그대로 남고 새 항목은 작성중으로 만들어집니다.' }),
    el('br'),
    '만든 뒤 열리는 수정 화면에서 내용을 실제 결과로 고쳐 주세요. 코멘트·확정 기록은 복사되지 않습니다.'),
  msg,
  el('div', { class: 'form-actions' }, confirmBtn, cancelBtn),
  );
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); if (opener?.isConnected) opener.focus(); };
  cancelBtn.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!cancelBtn.disabled) close(); }); // Esc
  window.addEventListener('hashchange', close, { once: true });
  const fail = (text, ...nodes) => { put(msg, el('p', { text }), ...nodes); msg.hidden = false; };
  const reloadBtn = () => el('button', { type: 'button', class: 'btn', testid: 'derive-reload', text: '최신 내용 불러오기',
    onclick: () => { close(); renderTaskDetail(seq, t.task_id, parseHash().query); } });

  let busy = false;
  confirmBtn.addEventListener('click', async () => {
    if (busy) return; // 중복 요청 방지
    msg.hidden = true;
    busy = true;
    confirmBtn.disabled = true; cancelBtn.disabled = true; confirmBtn.textContent = `${info.label} 중…`;
    let res;
    try {
      res = await api.toActual(t.task_id);
    } catch (err) {
      busy = false;
      confirmBtn.disabled = false; cancelBtn.disabled = false; confirmBtn.textContent = info.label;
      if (seq !== routeSeq) return;
      if (err instanceof ApiError && (err.status === 401 || err.code === 'ACCOUNT_INACTIVE')) { close(); redirectIfAuthError(err); return; }
      if (err instanceof ApiError && err.status === 409 && err.code === 'DUPLICATE_DERIVED') {
        confirmBtn.disabled = true;
        const ex = existingFromDuplicate(err);
        fail('이미 만들어진 항목이 있습니다. 새 항목을 만들지 않았습니다.',
          ex ? el('a', { class: 'btn', href: withGroup(`#/task/${encodeURIComponent(ex.task_id)}`, group), testid: 'derive-existing-link',
            text: `기존 항목 열기 (${ex.report_date ? `${shortDate(ex.report_date)} 보고 ` : ''}${ex.kind_label ?? KIND_LABELS[ex.kind] ?? ''}${ex.title ? ` · ${ex.title}` : ''})` })
            : reloadBtn());
        return;
      }
      if (err instanceof ApiError && err.status === 409 && err.code === 'TASK_DROPPED') {
        confirmBtn.disabled = true;
        fail('Drop된 업무는 실적 생성할 수 없습니다. 다른 사용자가 방금 Drop했을 수 있습니다.', reloadBtn());
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        confirmBtn.disabled = true;
        fail('원본 업무를 찾을 수 없습니다. 다른 사용자가 이미 삭제했을 수 있습니다.',
          el('a', { class: 'btn', href: teamBack, testid: 'derive-go-team', text: '팀 화면으로' }));
        return;
      }
      if (err instanceof ApiError && err.status === 403) { fail(`${noPermText(me, info.label)} (${err.message})`); return; }
      if (err instanceof ApiError && err.status === 400 && err.code === 'INVALID_SOURCE_KIND') {
        confirmBtn.disabled = true;
        fail('차주 계획 항목에서만 실적을 생성할 수 있습니다.');
        return;
      }
      if (err instanceof ApiError && err.status === 400 && err.fields) {
        fail('입력 내용을 확인해 주세요.', el('ul', {},
          Object.entries(err.fields).map(([k, m]) => el('li', { text: `${FIELD_LABELS[k] ?? k}: ${m}` }))));
        return;
      }
      fail(err instanceof NetworkError ? err.message : `${info.label}하지 못했습니다. ${err.message}`);
      return;
    }
    if (seq !== routeSeq) { close(); return; }
    const item = res?.task ?? res ?? {};
    // 새 항목 수정 화면으로 이동(그룹 필터 유지). 대상 보고일 라벨은 서버 응답의 report_date·kind 기준.
    const dest = item.task_id != null
      ? withGroup(`#/task/${encodeURIComponent(item.task_id)}/edit`, group)
      : teamHash(item.team_id ?? t.team_id, item.report_date ?? target?.report_date ?? t.report_date, group);
    const where = item.report_date && item.kind ? reportTargetLabel(item.report_date, item.kind)
      : target ? reportTargetLabel(target.report_date, target.kind) : '새 항목';
    pendingFlash = {
      text: `${info.label}: ${where} 항목을 작성중으로 만들었습니다. 내용을 실제 결과로 고친 뒤 임시저장하거나 저장해 주세요.`,
      hash: dest,
    };
    navigate(dest);
    close();
  });

  add(document.body, dlg);
  dlg.showModal();
  cancelBtn.focus();
}

// ---------- 삭제 확인 대화 (브라우저 confirm 대신 화면 안 대화 상자) ----------

function openDeleteDialog(seq, t, me, opener, teamBack = teamHash(t.team_id, t.report_date)) {
  const msg = el('div', { class: 'alert alert--error', testid: 'delete-error', role: 'alert', hidden: true });
  const confirmBtn = el('button', { type: 'button', class: 'btn btn--danger', testid: 'delete-confirm', text: '삭제' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', testid: 'delete-cancel', text: '취소' });
  const row = (k, v, testid) => [el('dt', { text: k }), el('dd', { testid, text: v })];
  const dlg = el('dialog', { class: 'dialog', testid: 'delete-dialog', 'aria-labelledby': 'delete-title', 'aria-describedby': 'delete-scope' },
    el('h2', { id: 'delete-title', text: '이 업무를 삭제할까요?' }),
    el('dl', { class: 'info-grid dialog__target', testid: 'delete-target' },
      row('팀', t.team_name ?? '', 'delete-target-team'),
      row('주차', `${longDate(t.report_date)} 보고`, 'delete-target-week'),
      row('구분', t.kind_label ?? '', 'delete-target-kind'),
      row('업무명', t.title ?? '', 'delete-target-title'),
      row('등록자', personLabel(t.created_by), 'delete-target-author')),
    el('p', { id: 'delete-scope', class: 'notice', testid: 'delete-scope' },
      el('strong', { text: '삭제 범위: 이 항목 1건, 코멘트 포함' }),
      el('br'), '다른 주차·다른 항목에는 영향이 없습니다. 삭제한 업무는 목록에서 사라집니다.'),
    msg,
    el('div', { class: 'form-actions' }, confirmBtn, cancelBtn),
  );
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); if (opener?.isConnected) opener.focus(); };
  cancelBtn.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!cancelBtn.disabled) close(); }); // Esc
  // 화면이 바뀌면 대화도 닫는다.
  window.addEventListener('hashchange', close, { once: true });
  const fail = (text, node) => { put(msg, el('p', { text }), node ?? null); msg.hidden = false; };

  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true; cancelBtn.disabled = true; confirmBtn.textContent = '삭제 중…';
    msg.hidden = true;
    try {
      await api.deleteTask(t.task_id, t.version);
    } catch (err) {
      confirmBtn.disabled = false; cancelBtn.disabled = false; confirmBtn.textContent = '삭제';
      if (seq !== routeSeq) return;
      if (err instanceof ApiError && (err.status === 401 || err.code === 'ACCOUNT_INACTIVE')) { close(); redirectIfAuthError(err); return; }
      if (err instanceof ApiError && err.status === 409) {
        confirmBtn.disabled = true;
        fail('다른 사용자가 먼저 수정했습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.',
          el('button', { type: 'button', class: 'btn', testid: 'delete-reload', text: '최신 내용 불러오기',
            onclick: () => { close(); renderTaskDetail(seq, t.task_id, parseHash().query); } }));
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        confirmBtn.disabled = true;
        fail('이미 삭제된 업무입니다.', el('a', { class: 'btn', href: teamBack, testid: 'delete-go-team', text: '팀 화면으로' }));
        return;
      }
      if (err instanceof ApiError && err.status === 403) { fail(`${noPermText(me, '삭제')} (${err.message})`); return; }
      fail(err instanceof NetworkError ? err.message : `삭제하지 못했습니다. ${err.message}`);
      return;
    }
    if (seq !== routeSeq) { close(); return; }
    pendingFlash = { text: `'${t.title}' 업무를 삭제했습니다.`, hash: teamBack };
    // 삭제한 업무 상세는 기록에서 바꿔치기한다(브라우저 뒤로가 '업무를 찾을 수 없습니다'로 가지 않게).
    navigate(teamBack, { replace: true });
    close();
  });

  add(document.body, dlg);
  dlg.showModal();
  cancelBtn.focus();
}

// ---------- 업무 수정 (#/task/:id/edit) ----------

async function renderTaskEdit(seq, taskId, query = null) {
  setTitle('업무 수정');
  setView(loadingBox('수정 화면을 준비하는 중입니다…'));
  const retry = () => renderTaskEdit(seq, taskId, query);
  const group = groupParam(query); // 목록→상세→수정으로 전달된 현황의 그룹 필터
  const me = await requireMe(seq, retry);
  if (!me) return;

  let t;
  try {
    t = await api.getTask(taskId);
  } catch (err) {
    if (seq !== routeSeq) return;
    showLoadError(err, retry, { notFound: taskNotFoundView() });
    return;
  }
  if (seq !== routeSeq) return;
  t = t?.task ?? t ?? {};
  const detailHash = withGroup(`#/task/${encodeURIComponent(t.task_id)}`, group);
  const teamBack = teamHash(t.team_id, t.report_date, group);

  const head = el('div', { class: 'card__head' },
    el('h1', { id: 'task-edit-title', text: `${t.team_name ?? ''} ${t.kind_label ?? ''} 수정` }),
    el('a', { class: 'btn', href: detailHash, testid: 'task-cancel', text: '상세로' }));
  const target = el('p', { class: 'muted', testid: 'task-target', text: taskTargetText(t) });

  if (!t.can_edit) {
    setPage(el('section', { class: 'card', testid: 'task-edit-view', 'aria-labelledby': 'task-edit-title' }, head, target,
      el('div', { class: 'alert alert--warn', role: 'alert', testid: 'task-edit-forbidden', text: noPermText(me, '수정') }),
      el('a', { class: 'btn', href: teamBack, testid: 'task-back-team', text: '팀 화면으로' })), t.team_id);
    return;
  }

  // 그룹 목록은 업무가 속한 팀 기준(로그인 사용자 소속과 무관)
  let data;
  try {
    data = await api.getTeamWeekly(t.team_id, t.report_date);
  } catch (err) {
    if (seq === routeSeq) showLoadError(err, retry, { activeId: t.team_id });
    return;
  }
  if (seq !== routeSeq) return;
  setTitle(`${t.title ?? '업무'} 수정`);

  let version = t.version;
  const groups = Array.isArray(data.team?.groups) ? data.team.groups : [];
  const conflictBox = el('div', { class: 'alert alert--warn', role: 'alert', testid: 'version-conflict', tabindex: '-1', hidden: true });
  const meta = el('p', { class: 'muted small', testid: 'task-edit-meta' });
  const syncMeta = (x) => {
    meta.textContent = `원등록자 ${personLabel(x.created_by)}`
      + (x.updated_by ? ` · 최종 수정 ${personLabel(x.updated_by)} ${formatKstDateTime(x.updated_at)}` : '');
  };
  syncMeta(t);
  const statusHost = el('p', { class: 'task-edit-status', testid: 'task-edit-status' });
  const syncStatus = (x) => put(statusHost, el('span', { class: 'muted small', text: '현재 상태 ' }),
    x.is_dropped === true ? dropBadge('task-edit-status-drop') : null,
    x.is_dropped === true ? el('span', { class: 'task-row__sep', 'aria-hidden': 'true', text: '·' }) : null,
    statusBadge(x, 'task-edit-status-badge'));
  syncStatus(t);
  // 확정(저장) 버튼은 원등록자에게만. 서버 can_confirm 우선, 없으면 created_by == 나 && task_confirm_own으로 대체(최종 판단은 서버).
  const canConfirm = canConfirmTask(t, me);

  const ui = buildTaskForm({
    groups,
    dateLabel: t.due_date_label ?? TYPE_INFO[t.kind]?.dateLabel ?? '날짜',
    authorName: authorLabel(t), // 이름만(실적·계획 공통)
    authorHelp: '원등록자는 수정해도 바뀌지 않습니다. 수정자는 로그인한 계정으로 서버가 기록합니다.',
    initial: t,
    canConfirm,
    // Drop 체크박스는 서버가 can_drop=true(이월된 항목 + 편집 권한)라고 알려준 항목에만. 필드가 없으면 숨김.
    showDrop: t.can_drop === true,
    cancel: el('a', { class: 'btn', href: detailHash, testid: 'task-form-cancel', text: '취소' }),
    onSubmit: async (v, action) => {
      conflictBox.hidden = true;
      let item;
      try {
        // version·action만 함께 보낸다. 팀·주차·구분·등록자·상태는 보내지 않는다.
        // 값이 바뀌지 않았어도 그대로 보낸다(임시저장본 확정 등, 판단은 서버).
        item = await api.updateTask(t.task_id, { version, ...v, action });
      } catch (err) {
        if (seq !== routeSeq) return;
        if (err instanceof ApiError && err.status === 409) { showConflict(err); return; }
        handleSaveError(err, ui, me, { teamBack });
        return;
      }
      if (seq !== routeSeq) return;
      // 성공 → 업무의 팀·보고 주차·전달받은 그룹 필터의 현황으로 복귀. 현황은 서버에서 목록을 새로 받는다.
      const saved = item?.task ?? item ?? {};
      const dest = teamHash(saved.team_id ?? t.team_id, saved.report_date ?? t.report_date, group);
      pendingFlash = { text: `'${saved.title ?? v.title}' 업무를 ${action === 'confirm' ? '저장(확정)' : '임시저장'}했습니다.`, hash: dest };
      navigate(dest);
    },
  });

  function applyLatest(latest) {
    t = latest;
    version = latest.version;
    ui.clearErrors();
    ui.setValues(latest);
    syncMeta(latest);
    syncStatus(latest);
    conflictBox.hidden = true;
    put(conflictBox);
  }

  // 409: 입력 내용을 덮어쓰기 전에 안내를 먼저 보여주고, 사용자가 누르면 최신 내용을 불러온다(TK-33).
  function showConflict(err) {
    const latest = latestFromConflict(err);
    const who = latest?.updated_by ? `${personLabel(latest.updated_by)}님이 ${formatKstDateTime(latest.updated_at)}에` : '다른 사용자가';
    const reload = el('button', { type: 'button', class: 'btn btn--primary', testid: 'version-conflict-reload', text: '최신 내용 불러오기' });
    reload.addEventListener('click', async () => {
      reload.disabled = true;
      try {
        const fresh = await api.getTask(t.task_id); // 409 본문 이후 또 바뀌었을 수 있어 다시 조회한다
        if (seq !== routeSeq) return;
        applyLatest(fresh?.task ?? fresh);
      } catch (e) {
        if (seq !== routeSeq) return;
        if (redirectIfAuthError(e)) return;
        if (latest && !(e instanceof ApiError && e.status === 404)) { applyLatest(latest); return; }
        reload.disabled = false;
        add(conflictBox, el('p', { testid: 'version-conflict-error', text: e instanceof ApiError && e.status === 404
          ? '업무가 삭제되어 불러올 수 없습니다.' : `최신 내용을 불러오지 못했습니다. ${e.message}` }));
      }
    });
    put(conflictBox, 
      el('p', { class: 'strong', text: '다른 사용자가 먼저 수정했습니다.' }),
      el('p', { text: `${who} 이 업무를 수정해 지금 입력한 내용으로는 저장할 수 없습니다. 최신 내용을 불러온 뒤 다시 수정해 주세요. 불러오면 입력 중인 내용은 최신 내용으로 바뀌므로 필요한 내용은 미리 복사해 두세요.` }),
      el('div', { class: 'btn-row' }, reload));
    conflictBox.hidden = false;
    conflictBox.focus({ preventScroll: true });
    conflictBox.scrollIntoView({ block: 'center' });
  }

  setPage(el('section', { class: 'card', testid: 'task-edit-view', 'data-task-id': t.task_id, 'aria-labelledby': 'task-edit-title' },
    head, takeFlash(), target, statusHost, meta, sourceLine(t, group, 'task-edit-source'), conflictBox, ui.form), t.team_id);
}

// ---------- 6단계: 월간 일정 공통 ----------

// 캘린더 주소(첫 화면). month가 없으면 캘린더만.
function calendarHash(calendarId, month) {
  const q = new URLSearchParams();
  if (calendarId) q.set('calendar', calendarId);
  if (month) q.set('month', month);
  const qs = q.toString();
  return `#/${qs ? `?${qs}` : ''}`;
}

function eventDetailHash(eventId, date) {
  return `#/calendar/event/${encodeURIComponent(eventId)}${date ? `?date=${encodeURIComponent(date)}` : ''}`;
}

function eventEditHash(eventId, scope, date) {
  const q = new URLSearchParams();
  if (date) q.set('date', date);
  q.set('scope', scope);
  return `#/calendar/event/${encodeURIComponent(eventId)}/edit?${q}`;
}

// 상세 응답에서 화면에 보일 값: 회차가 있으면 회차 값, 없으면 시리즈 값.
function eventShown(ev) {
  return ev && ev.occurrence ? { ...ev, ...ev.occurrence } : ev;
}

// 그 회차(없으면 시리즈 시작)의 월
function eventMonth(ev) {
  const s = eventShown(ev);
  return isValidYmd(s?.start_date) ? monthOf(s.start_date) : null;
}

function eventNotFoundView(err) {
  const occ = err instanceof ApiError && err.code === 'OCCURRENCE_NOT_FOUND';
  return el('section', { class: 'card', testid: 'event-not-found', 'aria-labelledby': 'event-nf-title' },
    el('h1', { id: 'event-nf-title', text: occ ? '이 회차를 찾을 수 없습니다' : '일정을 찾을 수 없습니다' }),
    el('p', { class: 'muted', text: occ
      ? '이 날짜의 회차가 삭제되었거나, 반복 규칙이 바뀌어 더 이상 없는 날짜입니다.'
      : '삭제되었거나 주소가 올바르지 않습니다.' }),
    el('a', { class: 'btn', href: '#/', testid: 'go-home', text: '첫 화면으로' }));
}

function eventForbiddenText(calName) {
  return `${calName ? `${calName} ` : ''}일정을 등록·수정·삭제할 권한이 없습니다. 조회만 할 수 있습니다.`;
}

// 양식 안 오류 위치(행) — 서버 fields 키 → 행. 이 밖의 키는 양식 위 오류 상자에 모은다.
const EVENT_FIELD_ROWS = {
  calendar_id: 'calendar', title: 'title', all_day: 'all_day',
  start_date: 'start', start_time: 'start', start: 'start',
  end_date: 'end', end_time: 'end', end: 'end',
  location: 'location', description: 'description', attendees: 'attendees', recurrence: 'recurrence',
};
const EVENT_FIELD_LABELS = {
  calendar_id: '캘린더', title: '제목', all_day: '종일', start_date: '시작 날짜', start_time: '시작 시각', start: '시작',
  end_date: '종료 날짜', end_time: '종료 시각', end: '종료', location: '장소', description: '설명', attendees: '참석자',
  recurrence: '반복', scope: '수정 범위', occurrence_date: '회차 날짜', version: '버전',
};

// 일정 등록·수정 양식. 등록자는 표시만 하고 요청에 넣지 않는다.
// opts: { mode: 'new'|'series'|'occurrence', calendars(등록: 변경 가능한 캘린더만), calendarId, calendarName(수정: 표시만),
//         registrantName, initial, scopeNote, cancelHref, onSubmit(values) }
function buildEventForm(opts) {
  const { mode, initial = {}, registrantName } = opts;
  const showRecurrence = mode !== 'occurrence';
  const errHosts = {};
  const errEls = {};
  const errHost = (row) => {
    errHosts[row] = el('div', { class: 'field-errors', id: `event-errors-${row}` });
    return errHosts[row];
  };
  const required = () => el('span', { class: 'req', 'aria-hidden': 'true', text: ' *' });
  const row = (labelNode, forId, ...controls) => el('div', { class: 'form-row' },
    forId ? el('label', { for: forId, class: 'form-row__label' }, labelNode) : el('span', { class: 'form-row__label' }, labelNode),
    el('div', { class: 'form-row__control' }, ...controls));

  // 캘린더: 등록은 변경 권한 있는 캘린더만 선택, 수정은 표시만(C6-03 등록 후 변경 불가)
  let calendarCtl;
  if (mode === 'new') {
    calendarCtl = el('select', { id: 'event-calendar', class: 'input', testid: 'event-calendar', 'aria-describedby': 'event-errors-calendar' },
      opts.calendars.map((c) => el('option', { value: c.calendar_id, text: c.name })));
    calendarCtl.value = opts.calendarId;
  } else {
    calendarCtl = el('input', { id: 'event-calendar', class: 'input', type: 'text', testid: 'event-calendar', readonly: true,
      'aria-readonly': 'true', value: opts.calendarName ?? '', 'data-calendar-id': opts.calendarId ?? '' });
  }

  const titleIn = el('input', { id: 'event-title', class: 'input', type: 'text', testid: 'event-title', autocomplete: 'off',
    required: true, 'aria-required': 'true', 'aria-describedby': 'event-title-help event-errors-title', value: initial.title ?? '' });
  const allDayIn = el('input', { id: 'event-all-day', type: 'checkbox', class: 'checkbox', testid: 'event-all-day',
    'aria-describedby': 'event-errors-all_day' });
  allDayIn.checked = initial.all_day === true;

  const startDate = el('input', { id: 'event-start-date', class: 'input', type: 'date', testid: 'event-start-date',
    'aria-label': '시작 날짜', 'aria-describedby': 'event-errors-start', value: initial.start_date ?? '' });
  const startTime = el('input', { id: 'event-start-time', class: 'input', type: 'time', testid: 'event-start-time',
    'aria-label': '시작 시각', 'aria-describedby': 'event-errors-start', value: initial.start_time ?? '09:00' });
  const endDate = el('input', { id: 'event-end-date', class: 'input', type: 'date', testid: 'event-end-date',
    'aria-label': '종료 날짜', 'aria-describedby': 'event-errors-end', value: initial.end_date ?? '' });
  const endTime = el('input', { id: 'event-end-time', class: 'input', type: 'time', testid: 'event-end-time',
    'aria-label': '종료 시각', 'aria-describedby': 'event-errors-end', value: initial.end_time ?? '10:00' });

  const locationIn = el('input', { id: 'event-location', class: 'input', type: 'text', testid: 'event-location', autocomplete: 'off',
    'aria-describedby': 'event-location-help event-errors-location', value: initial.location ?? '' });

  const counter = el('span', { class: 'counter', testid: 'event-description-counter', 'aria-live': 'polite' });
  const descIn = el('textarea', { id: 'event-description', class: 'input', rows: '5', testid: 'event-description',
    'aria-describedby': 'event-description-help event-errors-description' });
  descIn.value = initial.description ?? '';
  const syncCounter = () => {
    const n = charCount(descIn.value);
    counter.textContent = `${n} / ${EVENT_DESCRIPTION_MAX}`;
    counter.classList.toggle('counter--full', n === EVENT_DESCRIPTION_MAX);
    counter.classList.toggle('counter--over', n > EVENT_DESCRIPTION_MAX);
  };
  descIn.addEventListener('input', syncCounter);
  syncCounter();

  // 참석자: 쉼표·줄바꿈으로 구분해 입력, 저장 전 미리보기(서버와 같은 규칙으로 정리한 이름 목록)
  const attIn = el('textarea', { id: 'event-attendees', class: 'input', rows: '2', testid: 'event-attendees',
    placeholder: '예: 홍길동, 김철수', 'aria-describedby': 'event-attendees-help event-attendees-preview event-errors-attendees' });
  attIn.value = Array.isArray(initial.attendees) ? initial.attendees.join(', ') : '';
  const attPreview = el('div', { id: 'event-attendees-preview', class: 'attendee-preview', testid: 'event-attendees-preview', 'aria-live': 'polite' });
  const syncAttendees = () => {
    const names = parseAttendees(attIn.value);
    put(attPreview, names.length
      ? el('span', { class: 'muted small', text: `저장될 참석자 ${names.length}명: ` })
      : el('span', { class: 'muted small', text: '참석자 없음' }),
    ...names.map((n) => el('span', { class: 'chip', text: n })));
  };
  attIn.addEventListener('input', syncAttendees);
  syncAttendees();

  // 반복(occurrence 수정에서는 숨김)
  const rec = initial.recurrence || {};
  const freqSel = el('select', { id: 'event-recurrence-freq', class: 'input', testid: 'event-recurrence-freq',
    'aria-describedby': 'event-recurrence-preview event-errors-recurrence' },
  ['none', 'daily', 'weekly', 'monthly'].map((f) => el('option', { value: f, text: RECURRENCE_FREQ_LABELS[f] })));
  freqSel.value = rec.freq && RECURRENCE_FREQ_LABELS[rec.freq] ? rec.freq : 'none';
  const endSel = el('select', { id: 'event-recurrence-end', class: 'input', testid: 'event-recurrence-end', 'aria-label': '반복 종료 방식' },
    ['never', 'until', 'count'].map((f) => el('option', { value: f, text: RECURRENCE_END_LABELS[f] })));
  endSel.value = rec.end_type && RECURRENCE_END_LABELS[rec.end_type] ? rec.end_type : 'never';
  const untilIn = el('input', { id: 'event-recurrence-until', class: 'input', type: 'date', testid: 'event-recurrence-until',
    'aria-label': '반복 종료일', value: rec.until ?? '' });
  const countIn = el('input', { id: 'event-recurrence-count', class: 'input input--count', type: 'number', min: '1', max: String(RECURRENCE_COUNT_MAX),
    step: '1', inputmode: 'numeric', testid: 'event-recurrence-count', 'aria-label': '반복 횟수', value: rec.count ?? '' });
  const recPreview = el('span', { id: 'event-recurrence-preview', class: 'muted small', testid: 'event-recurrence-preview', 'aria-live': 'polite' });
  const endWrap = el('div', { class: 'inline-group', testid: 'event-recurrence-end-wrap' },
    el('span', { class: 'muted small', text: '종료' }), endSel,
    el('span', { class: 'inline-group', testid: 'event-recurrence-until-wrap' }, untilIn, el('span', { class: 'muted small', text: '까지' })),
    el('span', { class: 'inline-group', testid: 'event-recurrence-count-wrap' }, countIn, el('span', { class: 'muted small', text: '회' })));

  const startTimeWrap = el('span', { class: 'inline-group', testid: 'event-start-time-wrap' }, startTime);
  const endTimeWrap = el('span', { class: 'inline-group', testid: 'event-end-time-wrap' }, endTime);

  const readValues = () => {
    const allDay = allDayIn.checked;
    const v = {
      title: titleIn.value.trim(),
      all_day: allDay,
      start_date: startDate.value,
      start_time: allDay ? null : startTime.value,
      end_date: endDate.value,
      end_time: allDay ? null : endTime.value,
      location: locationIn.value.trim(),
      description: descIn.value.replace(/\r\n/g, '\n'),
      attendees: parseAttendees(attIn.value),
    };
    if (showRecurrence) {
      const freq = freqSel.value;
      const endType = freq === 'none' ? 'never' : endSel.value;
      const cnt = countIn.value.trim();
      v.recurrence = {
        freq,
        end_type: endType,
        until: endType === 'until' ? (untilIn.value || null) : null,
        count: endType === 'count' ? (/^\d+$/.test(cnt) ? Number(cnt) : (cnt ? NaN : null)) : null,
      };
    }
    return v;
  };

  const syncVisibility = () => {
    const allDay = allDayIn.checked;
    startTimeWrap.hidden = allDay;
    endTimeWrap.hidden = allDay;
    if (showRecurrence) {
      const on = freqSel.value !== 'none';
      endWrap.hidden = !on;
      endWrap.querySelector('[data-testid="event-recurrence-until-wrap"]').hidden = !on || endSel.value !== 'until';
      endWrap.querySelector('[data-testid="event-recurrence-count-wrap"]').hidden = !on || endSel.value !== 'count';
      const v = readValues();
      recPreview.textContent = `미리보기: ${recurrencePreview(v.recurrence, v.start_date)}`;
    }
  };
  allDayIn.addEventListener('change', syncVisibility);
  freqSel.addEventListener('change', syncVisibility);
  endSel.addEventListener('change', syncVisibility);
  untilIn.addEventListener('input', syncVisibility);
  countIn.addEventListener('input', syncVisibility);

  // 시작을 바꾸면 종료를 뒤따르게 한다: 종료 날짜가 시작보다 앞이면 시작 날짜로, 같은 날 종료 시각이 시작 이하이면 시작 + 1시간.
  let prevStart = startDate.value;
  startDate.addEventListener('change', () => {
    const s = startDate.value;
    if (isValidYmd(s) && isValidYmd(prevStart) && isValidYmd(endDate.value)) {
      // 기간 유지: 종료 = 새 시작 + 원래 길이(날짜 문자열 계산, 시간대 변환 없음)
      endDate.value = addDays(s, Math.max(0, daysBetween(prevStart, endDate.value)));
    } else if (isValidYmd(s) && (!isValidYmd(endDate.value) || endDate.value < s)) {
      endDate.value = s;
    }
    prevStart = s;
    syncVisibility();
  });
  startTime.addEventListener('change', () => {
    if (startDate.value === endDate.value && isValidHm(startTime.value) && (!isValidHm(endTime.value) || endTime.value <= startTime.value)) {
      endTime.value = addMinutesHm(startTime.value, 60);
    }
  });

  const generalErr = el('div', { class: 'alert alert--error', role: 'alert', testid: 'event-form-error', tabindex: '-1', hidden: true });
  const SAVE_TEXT = '저장';
  const saveBtn = el('button', { type: 'submit', class: 'btn btn--primary', testid: 'event-save', text: SAVE_TEXT });
  const cancel = el('a', { class: 'btn', href: opts.cancelHref, testid: 'event-cancel', text: '취소' });

  const form = el('form', { class: 'form', testid: 'event-form', novalidate: true, 'data-mode': mode },
    el('p', { class: 'muted small' }, el('span', { class: 'req', 'aria-hidden': 'true', text: '*' }), ' 표시는 필수 입력입니다.'),
    opts.scopeNote ?? null,
    generalErr,
    row('등록자', 'event-registrant', el('input', { id: 'event-registrant', class: 'input', type: 'text', testid: 'event-registrant',
      value: registrantName ?? '', readonly: true, 'aria-readonly': 'true', 'aria-describedby': 'event-registrant-help' }),
    el('span', { id: 'event-registrant-help', class: 'muted small', text: mode === 'new'
      ? '등록자는 로그인한 계정으로 서버가 기록합니다.'
      : '원본 등록자는 수정해도 바뀌지 않습니다. 수정자는 로그인한 계정으로 서버가 기록합니다.' })),
    row('캘린더', 'event-calendar', calendarCtl,
      mode === 'new' ? el('span', { class: 'muted small', text: '일정을 변경할 권한이 있는 캘린더만 선택할 수 있습니다. 등록 후에는 캘린더를 바꿀 수 없습니다.' })
        : el('span', { class: 'muted small', text: '등록 후에는 캘린더를 바꿀 수 없습니다.' }),
      errHost('calendar')),
    row(['제목', required()], 'event-title', titleIn,
      el('span', { id: 'event-title-help', class: 'muted small', text: `한 줄, 최대 ${EVENT_TITLE_MAX}자` }), errHost('title')),
    el('div', { class: 'form-row' },
      el('span', { class: 'form-row__label', 'aria-hidden': 'true', text: '종일' }),
      el('div', { class: 'form-row__control' },
        el('label', { for: 'event-all-day', class: 'checkbox-label' }, allDayIn, el('span', { text: '종일 일정' })),
        errHost('all_day'))),
    row(['시작', required()], null, el('div', { class: 'inline-group' }, startDate, startTimeWrap), errHost('start')),
    row(['종료', required()], null, el('div', { class: 'inline-group' }, endDate, endTimeWrap),
      el('span', { class: 'muted small', text: '종일 일정은 종료 날짜를 포함합니다. 한 일정의 길이는 최대 31일입니다.' }), errHost('end')),
    row('장소', 'event-location', locationIn,
      el('span', { id: 'event-location-help', class: 'muted small', text: `한 줄, 최대 ${EVENT_LOCATION_MAX}자` }), errHost('location')),
    row('설명', 'event-description', descIn,
      el('span', { id: 'event-description-help', class: 'muted small' }, `최대 ${EVENT_DESCRIPTION_MAX}자 · `, counter), errHost('description')),
    row('참석자', 'event-attendees', attIn,
      el('span', { id: 'event-attendees-help', class: 'muted small',
        text: `이름을 쉼표(,) 또는 줄바꿈으로 구분해 입력합니다. 최대 ${ATTENDEES_MAX}명, 한 명당 ${ATTENDEE_NAME_MAX}자. 참석자에게 알림은 가지 않습니다.` }),
      attPreview, errHost('attendees')),
    showRecurrence ? el('div', { class: 'form-row', testid: 'event-recurrence-row' },
      el('label', { for: 'event-recurrence-freq', class: 'form-row__label', text: '반복' }),
      el('div', { class: 'form-row__control' },
        el('div', { class: 'inline-group' }, freqSel, endWrap),
        recPreview, errHost('recurrence'))) : null,
    el('div', { class: 'form-actions', testid: 'event-form-actions' }, cancel, saveBtn),
  );

  const controls = { title: titleIn, all_day: allDayIn, start_date: startDate, start_time: startTime, end_date: endDate, end_time: endTime,
    start: startDate, end: endDate, location: locationIn, description: descIn, attendees: attIn, recurrence: freqSel, calendar_id: calendarCtl };
  let busy = false;
  const ui = {
    form,
    values: readValues,
    calendarId: () => (mode === 'new' ? calendarCtl.value : opts.calendarId),
    setValues: (v) => {
      titleIn.value = v.title ?? '';
      allDayIn.checked = v.all_day === true;
      startDate.value = v.start_date ?? '';
      endDate.value = v.end_date ?? '';
      if (isValidHm(v.start_time)) startTime.value = v.start_time;
      if (isValidHm(v.end_time)) endTime.value = v.end_time;
      locationIn.value = v.location ?? '';
      descIn.value = v.description ?? '';
      attIn.value = Array.isArray(v.attendees) ? v.attendees.join(', ') : '';
      if (showRecurrence && v.recurrence) {
        freqSel.value = RECURRENCE_FREQ_LABELS[v.recurrence.freq] ? v.recurrence.freq : 'none';
        endSel.value = RECURRENCE_END_LABELS[v.recurrence.end_type] ? v.recurrence.end_type : 'never';
        untilIn.value = v.recurrence.until ?? '';
        countIn.value = v.recurrence.count ?? '';
      }
      prevStart = startDate.value;
      syncCounter(); syncAttendees(); syncVisibility();
    },
    clearErrors: () => {
      for (const h of Object.values(errHosts)) put(h);
      for (const k of Object.keys(errEls)) delete errEls[k];
      for (const c of Object.values(controls)) c.removeAttribute('aria-invalid');
      generalErr.hidden = true; put(generalErr);
    },
    // fields: { 필드: 메시지 }. 'attendees[2]'·'recurrence.until'처럼 하위 키는 앞부분으로 행을 찾는다.
    showFieldErrors: (fields) => {
      const extra = [];
      let first = null;
      for (const [k, msg] of Object.entries(fields || {})) {
        const base = k.split(/[.[]/)[0];
        const rowKey = EVENT_FIELD_ROWS[k] ?? EVENT_FIELD_ROWS[base];
        if (rowKey && errHosts[rowKey] && !(rowKey === 'recurrence' && !showRecurrence)) {
          const p = el('p', { class: 'field-error', testid: `event-error-${k}`, text: String(msg) });
          add(errHosts[rowKey], p);
          errEls[k] = p;
          const ctl = controls[k] ?? controls[base];
          if (ctl) { ctl.setAttribute('aria-invalid', 'true'); first = first || ctl; }
        } else {
          extra.push(`${EVENT_FIELD_LABELS[k] ?? EVENT_FIELD_LABELS[base] ?? k}: ${msg}`);
        }
      }
      if (extra.length) ui.showGeneral('입력 내용을 확인해 주세요.', extra);
      else if (first) first.focus();
    },
    showGeneral: (msg, list = [], extraNode = null) => {
      put(generalErr, el('p', { text: msg }),
        list.length ? el('ul', {}, list.map((x) => el('li', { text: x }))) : null, extraNode);
      generalErr.hidden = false;
      generalErr.focus({ preventScroll: true });
      generalErr.scrollIntoView({ block: 'center' });
    },
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return; // 중복 제출 방지
    ui.clearErrors();
    const v = readValues();
    const local = validateEventInput(v);
    if (Object.keys(local).length) { ui.showFieldErrors(local); return; }
    busy = true; saveBtn.disabled = true; saveBtn.textContent = '저장 중…';
    try {
      await opts.onSubmit(v);
    } finally {
      busy = false;
      if (form.isConnected) { saveBtn.disabled = false; saveBtn.textContent = SAVE_TEXT; }
    }
  });
  syncVisibility();
  return ui;
}

// 일정 저장 공통 오류 처리(입력값은 그대로 둔다). 409는 호출한 화면이 처리한다.
function handleEventSaveError(err, ui, calName) {
  if (redirectIfAuthError(err)) return;
  if (err instanceof NetworkError) { ui.showGeneral(`${err.message} 입력한 내용은 그대로 남아 있습니다.`); return; }
  if (err instanceof ApiError && err.status === 400 && err.fields) { ui.showFieldErrors(err.fields); return; }
  if (err instanceof ApiError && err.status === 400) { ui.showGeneral(`저장하지 못했습니다. ${err.message} 입력한 내용은 그대로 남아 있습니다.`); return; }
  if (err instanceof ApiError && err.status === 403) {
    ui.showGeneral(`${eventForbiddenText(calName)} 입력한 내용은 저장되지 않았습니다. (${err.message})`);
    return;
  }
  if (err instanceof ApiError && err.status === 404) {
    const text = err.code === 'CALENDAR_NOT_FOUND' ? '캘린더를 찾을 수 없습니다.'
      : err.code === 'OCCURRENCE_NOT_FOUND' ? '이 회차를 찾을 수 없습니다. 다른 사용자가 회차를 삭제했거나 반복 규칙을 바꿨을 수 있습니다.'
        : err.code === 'EVENT_NOT_FOUND' ? '일정을 찾을 수 없습니다. 다른 사용자가 이미 삭제했을 수 있습니다.' : err.message;
    ui.showGeneral(text, [], el('a', { class: 'btn', href: '#/', testid: 'go-home', text: '첫 화면으로' }));
    return;
  }
  ui.showGeneral(`저장하지 못했습니다. ${err?.message ?? '잠시 후 다시 시도해 주세요.'}`);
}

// ---------- 일정 등록 (#/calendar/new?calendar=&date=) ----------

async function renderEventNew(seq, query) {
  setTitle('일정 등록');
  setView(loadingBox('일정 등록 화면을 준비하는 중입니다…'));
  const retry = () => renderEventNew(seq, query);
  const me = await requireMe(seq, retry);
  if (!me) return;

  let cal;
  try {
    cal = await api.getCalendars();
  } catch (err) {
    if (seq === routeSeq) showLoadError(err, retry, { activeId: 'home' });
    return;
  }
  if (seq !== routeSeq) return;
  teamsCache = teamsFromCalendars(cal);
  const calendars = cal.calendars || [];
  const editable = calendars.filter((c) => c.can_edit === true); // 서버 can_edit만 따른다
  const qCal = query.get('calendar');
  const qDate = query.get('date');
  const date = isValidYmd(qDate) ? qDate : cal.today_kst;
  const asked = calendars.find((c) => c.calendar_id === qCal);
  const head = (back) => el('div', { class: 'card__head' }, el('h1', { id: 'event-new-title', text: '일정 등록' }),
    el('a', { class: 'btn', href: back, testid: 'event-back', text: '캘린더로' }));

  // 주소의 캘린더가 권한 밖이거나 변경 가능한 캘린더가 없으면 안내만(저장 없음)
  if ((asked && !asked.can_edit) || editable.length === 0) {
    const shownCal = asked ?? calendars.find((c) => c.calendar_id === cal.default_calendar_id);
    const back = calendarHash(shownCal?.calendar_id, isValidYmd(date) ? monthOf(date) : null);
    const alt = editable[0];
    setPage(el('section', { class: 'card', testid: 'event-new-view', 'aria-labelledby': 'event-new-title' },
      head(back),
      el('div', { class: 'alert alert--warn', role: 'alert', testid: 'event-forbidden' },
        el('p', { text: asked ? eventForbiddenText(asked.name) : '일정을 등록할 수 있는 캘린더가 없습니다. 조회만 할 수 있습니다.' }),
        el('div', { class: 'btn-row' },
          el('a', { class: 'btn', href: back, testid: 'event-forbidden-back', text: '캘린더로' }),
          alt ? el('a', { class: 'btn', href: `#/calendar/new?calendar=${encodeURIComponent(alt.calendar_id)}${isValidYmd(date) ? `&date=${date}` : ''}`,
            testid: 'event-forbidden-alt', text: `${alt.name} 일정 등록으로` }) : null)),
    ), 'home');
    return;
  }

  const calId = asked ? asked.calendar_id
    : editable.some((c) => c.calendar_id === cal.default_calendar_id) ? cal.default_calendar_id : editable[0].calendar_id;
  const backHref = () => calendarHash(ui.calendarId(), isValidYmd(date) ? monthOf(date) : null);
  const backLink = el('a', { class: 'btn', testid: 'event-back', text: '캘린더로' });

  const ui = buildEventForm({
    mode: 'new',
    calendars: editable,
    calendarId: calId,
    registrantName: me.display_name, // 표시만, 요청에 넣지 않음
    initial: { all_day: false, start_date: date, end_date: date, start_time: '09:00', end_time: '10:00',
      recurrence: { freq: 'none', end_type: 'never', until: null, count: null } },
    cancelHref: calendarHash(calId, isValidYmd(date) ? monthOf(date) : null),
    onSubmit: async (v) => {
      const calendarId = ui.calendarId();
      let saved;
      try {
        saved = await api.createEvent(calendarId, v);
      } catch (err) {
        if (seq !== routeSeq) return;
        handleEventSaveError(err, ui, editable.find((c) => c.calendar_id === calendarId)?.name);
        return;
      }
      if (seq !== routeSeq) return;
      const ev = saved?.event ?? saved ?? {};
      const destCal = ev.calendar_id ?? calendarId;
      const dest = calendarHash(destCal, monthOf(isValidYmd(ev.start_date) ? ev.start_date : v.start_date));
      saveCalendar(destCal);
      pendingFlash = { text: `'${ev.title ?? v.title}' 일정을 등록했습니다.`, hash: dest };
      navigate(dest);
    },
  });
  // 캘린더 선택을 바꾸면 '캘린더로'·'취소'도 그 캘린더로
  const syncBack = () => {
    const h = backHref();
    backLink.setAttribute('href', h);
    ui.form.querySelector('[data-testid="event-cancel"]').setAttribute('href', h);
  };
  ui.form.querySelector('[data-testid="event-calendar"]').addEventListener('change', syncBack);
  syncBack();

  setPage(el('section', { class: 'card', testid: 'event-new-view', 'aria-labelledby': 'event-new-title' },
    el('div', { class: 'card__head' }, el('h1', { id: 'event-new-title', text: '일정 등록' }), backLink),
    ui.form), 'home');
}

// ---------- 일정 상세 (#/calendar/event/:id?date=) ----------

async function loadEvent(seq, eventId, date, retry) {
  try {
    const ev = await api.getEvent(eventId, date);
    if (seq !== routeSeq) return null;
    return ev?.event ?? ev;
  } catch (err) {
    if (seq !== routeSeq) return null;
    showLoadError(err, retry, { notFound: eventNotFoundView(err), activeId: 'home' });
    return null;
  }
}

async function renderEventDetail(seq, eventId, query) {
  setTitle('일정 상세');
  setView(loadingBox('일정을 불러오는 중입니다…'));
  const retry = () => renderEventDetail(seq, eventId, query);
  const me = await requireMe(seq, retry);
  if (!me) return;
  const qDate = query?.get('date');
  if (qDate && !isValidYmd(qDate)) {
    setPage(errorBox(`회차 날짜(${qDate}) 형식이 올바르지 않습니다. YYYY-MM-DD 형식이어야 합니다.`,
      { testid: 'event-not-found', links: [['#/', '첫 화면으로', 'go-home']] }), 'home');
    return;
  }
  const ev = await loadEvent(seq, eventId, qDate, retry);
  if (!ev) return;

  const s = eventShown(ev);
  const occ = ev.occurrence ?? null;
  const occDate = occ?.occurrence_date ?? (qDate || null);
  const back = calendarHash(ev.calendar_id, eventMonth(ev));
  setTitle(`${s.title ?? '일정'} 상세`);
  const field = (label, testid, value) => [el('dt', { text: label }), el('dd', { testid }, value)];
  const none = (text = '(없음)') => el('span', { class: 'muted', text });
  const attendees = Array.isArray(s.attendees) ? s.attendees : [];

  const updated = [];
  if (ev.updated_by) updated.push(`${personLabel(ev.updated_by)} · ${formatKstDateTime(ev.updated_at)}`);
  const occUpdated = occ?.updated_by ? `${personLabel(occ.updated_by)} · ${formatKstDateTime(occ.updated_at)}` : null;

  const OVERRIDE_LABELS = { title: '제목', time: '일시', location: '장소', description: '설명', attendees: '참석자' };
  const overridden = Array.isArray(occ?.overridden) ? occ.overridden.map((k) => OVERRIDE_LABELS[k] ?? k) : [];

  const actions = [];
  if (ev.can_edit) {
    const editBtn = el('button', { type: 'button', class: 'btn btn--primary', testid: 'event-edit', text: '수정' });
    editBtn.addEventListener('click', () => {
      if (!ev.is_recurring) { navigate(eventEditHash(ev.event_id, 'series', occDate)); return; }
      openEventScopeDialog({ date: occDate, opener: editBtn,
        onPick: (scope) => navigate(eventEditHash(ev.event_id, scope, occDate)) });
    });
    actions.push(editBtn);
  }
  if (ev.can_delete) {
    const delBtn = el('button', { type: 'button', class: 'btn btn--danger', testid: 'event-delete', text: '삭제' });
    delBtn.addEventListener('click', () => openEventDeleteDialog(seq, ev, occDate, delBtn));
    actions.push(delBtn);
  }

  setPage(el('section', { class: 'card', testid: 'event-detail', 'data-event-id': ev.event_id, 'data-occurrence-date': occDate ?? '',
    'aria-labelledby': 'event-detail-title' },
  el('div', { class: 'card__head' },
    el('h1', { id: 'event-detail-title', testid: 'event-detail-title' },
      ev.is_recurring ? el('span', { class: 'cal__rec', 'aria-hidden': 'true', text: '↻ ' }) : null,
      s.title ?? `일정 #${eventId}`),
    el('a', { class: 'btn', href: back, testid: 'event-back', text: '캘린더로' })),
  takeFlash(),
  occ?.is_exception ? el('p', { class: 'notice small', testid: 'event-detail-exception' },
    el('strong', { text: '이 회차는 개별 수정됨' }),
    overridden.length ? ` — 반복 일정과 달라진 항목: ${overridden.join('·')}` : '') : null,
  el('dl', { class: 'info-grid' },
    field('캘린더', 'event-detail-calendar', ev.calendar_name ?? ev.calendar_id ?? ''),
    field('일시', 'event-detail-when', eventWhenText(s)),
    ev.is_recurring && occDate ? field('회차', 'event-detail-occurrence', `${longDate(occDate)} 회차`) : null,
    field('반복', 'event-detail-recurrence', ev.recurrence?.label ?? (ev.is_recurring ? '반복' : '반복 없음')),
    field('장소', 'event-detail-location', s.location ? s.location : none()),
    field('설명', 'event-detail-description', s.description ? el('span', { class: 'pre-wrap', text: s.description }) : none('(설명 없음)')),
    field('참석자', 'event-detail-attendees', attendees.length
      ? el('ul', { class: 'attendee-list' }, attendees.map((n) => el('li', { class: 'chip', text: n })))
      : none()),
    field('등록자', 'event-detail-registrant', personLabel(ev.created_by)),
    field('등록 시각', 'event-detail-created-at', formatKstDateTime(ev.created_at)),
    field('최종 수정', 'event-detail-updated', updated.length ? updated[0] : none('수정 이력 없음')),
    occUpdated ? field('이 회차 수정', 'event-detail-occurrence-updated', occUpdated) : null,
  ),
  actions.length
    ? el('div', { class: 'btn-row', testid: 'event-actions' }, ...actions)
    : el('p', { class: 'notice small', testid: 'event-readonly-notice', text: eventForbiddenText(ev.calendar_name) }),
  ), 'home');
}

// 반복 일정 수정 범위 선택(화면 안 대화). date가 없으면(시리즈로 열었을 때) '이 일정만'은 고를 수 없다.
function openEventScopeDialog({ date, opener, onPick, onCancel }) {
  const occBtn = el('button', { type: 'button', class: 'btn btn--primary', testid: 'event-scope-occurrence', disabled: !date,
    text: '이 일정만' });
  const serBtn = el('button', { type: 'button', class: 'btn', testid: 'event-scope-series', text: '반복 일정 전체' });
  const cancelBtn = el('button', { type: 'button', class: 'btn btn--ghost', testid: 'event-scope-cancel', text: '취소' });
  const dlg = el('dialog', { class: 'dialog', testid: 'event-scope-dialog', 'aria-labelledby': 'event-scope-title' },
    el('h2', { id: 'event-scope-title', text: '반복 일정을 수정합니다' }),
    el('ul', { class: 'scope-help' },
      el('li', {}, el('strong', { text: '이 일정만' }), date ? ` — ${longDate(date)} 회차만 바뀝니다.` : ' — 회차 날짜가 없어 선택할 수 없습니다.'),
      el('li', {}, el('strong', { text: '반복 일정 전체' }), ' — 모든 회차에 적용됩니다. 개별 수정한 회차는 유지됩니다.')),
    el('div', { class: 'form-actions' }, occBtn, serBtn, cancelBtn));
  let picked = false;
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); if (!picked && opener?.isConnected) opener.focus(); };
  const pick = (scope) => { picked = true; close(); onPick(scope); };
  occBtn.addEventListener('click', () => pick('occurrence'));
  serBtn.addEventListener('click', () => pick('series'));
  cancelBtn.addEventListener('click', () => { close(); if (onCancel) onCancel(); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); if (onCancel) onCancel(); }); // Esc
  window.addEventListener('hashchange', () => { if (dlg.isConnected) { picked = true; close(); } }, { once: true });
  add(document.body, dlg);
  dlg.showModal();
  (date ? occBtn : serBtn).focus();
  return dlg;
}

// 일정 삭제 확인(화면 안 대화). 반복 일정은 '이 일정만'(회차 날짜 표시) / '반복 일정 전체'를 고른다.
function openEventDeleteDialog(seq, ev, occDate, opener) {
  const s = eventShown(ev);
  const recurring = ev.is_recurring === true;
  const msg = el('div', { class: 'alert alert--error', testid: 'event-delete-error', role: 'alert', hidden: true });
  const confirmBtn = el('button', { type: 'button', class: 'btn btn--danger', testid: 'event-delete-confirm', text: '삭제' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', testid: 'event-delete-cancel', text: '취소' });
  const row = (k, v, testid) => [el('dt', { text: k }), el('dd', { testid, text: v })];

  let scopeBox = null;
  const radios = {};
  if (recurring) {
    const opt = (scope, label, help, disabled) => {
      radios[scope] = el('input', { type: 'radio', name: 'event-delete-scope', value: scope, id: `event-delete-scope-${scope}`,
        testid: `event-delete-scope-${scope}`, disabled });
      return el('label', { for: `event-delete-scope-${scope}`, class: 'scope-option' }, radios[scope],
        el('span', {}, el('strong', { text: label }), el('br'), el('span', { class: 'muted small', text: help })));
    };
    scopeBox = el('fieldset', { class: 'scope-options', testid: 'event-delete-scope' },
      el('legend', { class: 'strong', text: '삭제 범위' }),
      opt('occurrence', '이 일정만', occDate ? `${longDate(occDate)} 회차만 삭제합니다. 다른 회차는 그대로입니다.` : '회차 날짜가 없어 선택할 수 없습니다.', !occDate),
      opt('series', '반복 일정 전체', `모든 회차(개별 수정한 회차 포함)를 삭제합니다. ${ev.recurrence?.label ?? ''}`.trim(), false));
    (occDate ? radios.occurrence : radios.series).checked = true;
  }
  const scope = () => (recurring ? (radios.occurrence.checked ? 'occurrence' : 'series') : 'series');

  const dlg = el('dialog', { class: 'dialog', testid: 'event-delete-dialog', 'aria-labelledby': 'event-delete-title' },
    el('h2', { id: 'event-delete-title', text: '이 일정을 삭제할까요?' }),
    el('dl', { class: 'info-grid dialog__target', testid: 'event-delete-target' },
      row('캘린더', ev.calendar_name ?? '', 'event-delete-target-calendar'),
      row('제목', s.title ?? '', 'event-delete-target-title'),
      row('일시', eventWhenText(s), 'event-delete-target-when'),
      row('등록자', personLabel(ev.created_by), 'event-delete-target-registrant')),
    scopeBox ?? el('p', { class: 'notice', testid: 'event-delete-scope-note', text: '삭제 범위: 이 일정 1건. 삭제한 일정은 캘린더에서 사라집니다.' }),
    msg,
    el('div', { class: 'form-actions' }, confirmBtn, cancelBtn));
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); if (opener?.isConnected) opener.focus(); };
  cancelBtn.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!cancelBtn.disabled) close(); });
  window.addEventListener('hashchange', close, { once: true });
  const fail = (text, node) => { put(msg, el('p', { text }), node ?? null); msg.hidden = false; };

  confirmBtn.addEventListener('click', async () => {
    const sc = scope();
    confirmBtn.disabled = true; cancelBtn.disabled = true; confirmBtn.textContent = '삭제 중…';
    msg.hidden = true;
    try {
      await api.deleteEvent(ev.event_id, { version: ev.version, scope: sc, date: occDate });
    } catch (err) {
      confirmBtn.disabled = false; cancelBtn.disabled = false; confirmBtn.textContent = '삭제';
      if (seq !== routeSeq) return;
      if (err instanceof ApiError && (err.status === 401 || err.code === 'ACCOUNT_INACTIVE')) { close(); redirectIfAuthError(err); return; }
      if (err instanceof ApiError && err.status === 409) {
        confirmBtn.disabled = true;
        fail('다른 사용자가 먼저 수정했습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.',
          el('button', { type: 'button', class: 'btn', testid: 'event-delete-reload', text: '최신 불러오기',
            onclick: () => { close(); renderEventDetail(seq, ev.event_id, parseHash().query); } }));
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        confirmBtn.disabled = true;
        fail(err.code === 'OCCURRENCE_NOT_FOUND' ? '이미 삭제된 회차입니다.' : '이미 삭제된 일정입니다.',
          el('a', { class: 'btn', href: calendarHash(ev.calendar_id, eventMonth(ev)), testid: 'event-delete-go-calendar', text: '캘린더로' }));
        return;
      }
      if (err instanceof ApiError && err.status === 403) { fail(`${eventForbiddenText(ev.calendar_name)} (${err.message})`); return; }
      if (err instanceof ApiError && err.status === 400 && err.fields) {
        fail(`삭제하지 못했습니다. ${Object.values(err.fields).join(' ')}`); return;
      }
      fail(err instanceof NetworkError ? err.message : `삭제하지 못했습니다. ${err.message}`);
      return;
    }
    if (seq !== routeSeq) { close(); return; }
    const dest = calendarHash(ev.calendar_id, eventMonth(ev));
    pendingFlash = { text: sc === 'occurrence' && recurring
      ? `'${s.title}' 일정의 ${longDate(occDate)} 회차를 삭제했습니다.`
      : `'${s.title}' 일정을 삭제했습니다.`, hash: dest };
    // 삭제한 일정 상세는 기록에서 바꿔치기한다(브라우저 뒤로가 '일정을 찾을 수 없습니다'로 가지 않게).
    navigate(dest, { replace: true });
    close();
  });

  add(document.body, dlg);
  dlg.showModal();
  cancelBtn.focus();
}

// ---------- 일정 수정 (#/calendar/event/:id/edit?date=&scope=occurrence|series) ----------

async function renderEventEdit(seq, eventId, query) {
  setTitle('일정 수정');
  setView(loadingBox('수정 화면을 준비하는 중입니다…'));
  const retry = () => renderEventEdit(seq, eventId, query);
  const me = await requireMe(seq, retry);
  if (!me) return;
  const qDate = query?.get('date') || null;
  const qScope = query?.get('scope');
  if (qDate && !isValidYmd(qDate)) {
    setPage(errorBox(`회차 날짜(${qDate}) 형식이 올바르지 않습니다. YYYY-MM-DD 형식이어야 합니다.`,
      { testid: 'event-not-found', links: [['#/', '첫 화면으로', 'go-home']] }), 'home');
    return;
  }
  // 이 회차만 수정이면 회차 값이 필요하다(시리즈 값도 함께 온다). 전체 수정은 시리즈 값으로 채운다.
  // 전체 수정도 ?date=가 있으면 그 회차를 함께 받아 저장 후 이동할 월(F9)을 정한다. 그 회차가 없으면(404) 시리즈만 받는다.
  let ev;
  if (qDate) {
    try {
      const r = await api.getEvent(eventId, qDate);
      if (seq !== routeSeq) return;
      ev = r?.event ?? r;
    } catch (err) {
      if (seq !== routeSeq) return;
      if (!(qScope !== 'occurrence' && err instanceof ApiError && err.code === 'OCCURRENCE_NOT_FOUND')) {
        showLoadError(err, retry, { notFound: eventNotFoundView(err), activeId: 'home' });
        return;
      }
    }
  }
  if (!ev) ev = await loadEvent(seq, eventId, undefined, retry);
  if (!ev) return;
  const detailHash = eventDetailHash(ev.event_id, qDate);

  const head = el('div', { class: 'card__head' },
    el('h1', { id: 'event-edit-title', text: '일정 수정' }),
    el('a', { class: 'btn', href: detailHash, testid: 'event-back', text: '상세로' }));

  if (!ev.can_edit) {
    setPage(el('section', { class: 'card', testid: 'event-edit-view', 'aria-labelledby': 'event-edit-title' }, head,
      el('div', { class: 'alert alert--warn', role: 'alert', testid: 'event-forbidden' },
        el('p', { text: eventForbiddenText(ev.calendar_name) }),
        el('div', { class: 'btn-row' },
          el('a', { class: 'btn', href: detailHash, testid: 'event-forbidden-back', text: '상세로' })))), 'home');
    return;
  }

  // 범위 결정: 반복 없는 일정은 항상 series. 반복 일정인데 범위가 없거나 잘못됐으면 화면 안 대화로 고른다.
  let scope = qScope;
  if (!ev.is_recurring) scope = 'series';
  else if (scope === 'occurrence' && !qDate) scope = null;
  if (scope !== 'series' && scope !== 'occurrence') {
    setPage(el('section', { class: 'card', testid: 'event-edit-view', 'aria-labelledby': 'event-edit-title' }, head,
      el('p', { class: 'muted', testid: 'event-scope-pending', text: '수정할 범위를 선택해 주세요.' })), 'home');
    openEventScopeDialog({ date: qDate, opener: null,
      onPick: (sc) => navigate(eventEditHash(ev.event_id, sc, qDate), { replace: true }),
      onCancel: () => navigate(detailHash, { replace: true }) });
    return;
  }
  if (scope !== qScope) replaceHashSilently(eventEditHash(ev.event_id, scope, qDate));

  const isOcc = scope === 'occurrence';
  let version = ev.version;
  const initialOf = (x) => (isOcc ? { ...eventShown(x) } : { ...x });
  setTitle(`${eventShown(ev).title ?? '일정'} 수정`);

  const scopeNote = isOcc
    ? el('p', { class: 'notice small', testid: 'event-edit-scope-note' },
      el('strong', { text: `${longDate(qDate)} 회차` }), ' — 이 회차만 바뀝니다. 반복 설정은 반복 일정 전체 수정에서 바꿀 수 있습니다.')
    : ev.is_recurring
      ? el('p', { class: 'notice small', testid: 'event-edit-scope-note' },
        el('strong', { text: '반복 일정 전체' }), ' — 개별 수정한 회차는 유지됩니다. 반복 규칙을 바꿔 없어지는 회차의 개별 변경은 사라집니다.')
      : null;

  const meta = el('p', { class: 'muted small', testid: 'event-edit-meta' });
  const syncMeta = (x) => {
    meta.textContent = `${x.calendar_name ?? ''} · 원본 등록자 ${personLabel(x.created_by)}`
      + (x.updated_by ? ` · 최종 수정 ${personLabel(x.updated_by)} ${formatKstDateTime(x.updated_at)}` : '');
  };
  syncMeta(ev);
  const conflictBox = el('div', { class: 'alert alert--warn', role: 'alert', testid: 'event-conflict', tabindex: '-1', hidden: true });

  const ui = buildEventForm({
    mode: isOcc ? 'occurrence' : 'series',
    calendarId: ev.calendar_id,
    calendarName: ev.calendar_name,
    registrantName: ev.created_by?.display_name ?? '', // 원본 등록자 이름(표시만)
    initial: initialOf(ev),
    scopeNote,
    cancelHref: detailHash,
    onSubmit: async (v) => {
      conflictBox.hidden = true;
      let saved;
      const send = (confirmRemove) => api.updateEvent(ev.event_id,
        { version, scope, occurrence_date: isOcc ? qDate : undefined, ...v, confirm_remove_exceptions: confirmRemove });
      try {
        // version·scope(·occurrence_date)와 필드만 보낸다. 캘린더·등록자·수정자는 보내지 않는다.
        saved = await send(false);
      } catch (err) {
        if (seq !== routeSeq) return;
        if (err instanceof ApiError && err.status === 409 && err.code === 'EXCEPTIONS_WILL_BE_REMOVED') {
          // F10: 개별 변경 회차가 사라진다는 경고 → 화면 안 대화에서 확인하면 같은 본문 + 플래그로 재전송
          const ok = await confirmExceptionsRemoval(err);
          if (seq !== routeSeq || !ok) return;
          try {
            saved = await send(true);
          } catch (err2) {
            if (seq !== routeSeq) return;
            if (err2 instanceof ApiError && err2.status === 409 && err2.code !== 'EXCEPTIONS_WILL_BE_REMOVED') { showConflict(err2); return; }
            handleEventSaveError(err2, ui, ev.calendar_name);
            return;
          }
        } else {
          if (err instanceof ApiError && err.status === 409) { showConflict(err); return; }
          handleEventSaveError(err, ui, ev.calendar_name);
          return;
        }
      }
      if (seq !== routeSeq) return;
      const out = saved?.event ?? saved ?? {};
      // F9: 수정을 시작한 회차의 월. 회차 수정은 옮긴 시작일, 전체 수정은 ?date= 회차(옮겨진 회차면 그 시작일), date가 없으면 시리즈 시작 월.
      const startOf = isOcc ? (out.occurrence?.start_date ?? v.start_date)
        : qDate ? (out.occurrence?.start_date ?? (ev.occurrence?.is_exception ? ev.occurrence.start_date : qDate))
          : (out.start_date ?? v.start_date);
      const dest = calendarHash(out.calendar_id ?? ev.calendar_id, monthOf(isValidYmd(startOf) ? startOf : v.start_date));
      pendingFlash = { text: isOcc
        ? `'${v.title}' 일정의 ${longDate(qDate)} 회차를 수정했습니다.`
        : `'${out.title ?? v.title}' 일정을 수정했습니다.`, hash: dest };
      navigate(dest);
    },
  });

  function applyLatest(latest) {
    version = latest.version;
    ui.clearErrors();
    ui.setValues(initialOf(latest));
    syncMeta(latest);
    conflictBox.hidden = true;
    put(conflictBox);
  }

  // 409: 입력을 바로 덮어쓰지 않고 안내만. '최신 불러오기'를 누를 때만 version·값을 갱신한다.
  function showConflict(err) {
    const latest = latestEventFromConflict(err);
    const who = latest?.updated_by ? `${personLabel(latest.updated_by)}님이 ${formatKstDateTime(latest.updated_at)}에` : '다른 사용자가';
    const reload = el('button', { type: 'button', class: 'btn btn--primary', testid: 'event-reload-latest', text: '최신 불러오기' });
    reload.addEventListener('click', async () => {
      reload.disabled = true;
      try {
        const fresh = await api.getEvent(ev.event_id, isOcc ? qDate : undefined); // 409 이후 또 바뀌었을 수 있어 다시 조회
        if (seq !== routeSeq) return;
        applyLatest(fresh?.event ?? fresh);
      } catch (e) {
        if (seq !== routeSeq) return;
        if (redirectIfAuthError(e)) return;
        // 시리즈 수정은 409 본문의 시리즈 상세로 대신할 수 있다(회차 값은 본문에 없어 다시 조회해야 한다).
        if (latest && !isOcc && !(e instanceof ApiError && e.status === 404)) { applyLatest(latest); return; }
        reload.disabled = false;
        add(conflictBox, el('p', { testid: 'event-conflict-error', text: e instanceof ApiError && e.status === 404
          ? (e.code === 'OCCURRENCE_NOT_FOUND' ? '이 회차가 삭제되었거나 반복 규칙이 바뀌어 불러올 수 없습니다.' : '일정이 삭제되어 불러올 수 없습니다.')
          : `최신 내용을 불러오지 못했습니다. ${e.message}` }));
      }
    });
    put(conflictBox, 
      el('p', { class: 'strong', text: '다른 사용자가 먼저 수정했습니다.' }),
      el('p', { text: `${who} 이 일정을 수정해 지금 입력한 내용으로는 저장할 수 없습니다. 입력한 내용은 그대로 남아 있습니다. '최신 불러오기'를 누르면 입력란이 최신 내용으로 바뀌므로 필요한 내용은 미리 복사해 두세요.` }),
      el('div', { class: 'btn-row' }, reload));
    conflictBox.hidden = false;
    conflictBox.focus({ preventScroll: true });
    conflictBox.scrollIntoView({ block: 'center' });
  }

  // F10 경고 대화. 확인하면 true, 취소하면 false(입력은 그대로).
  function confirmExceptionsRemoval(err) {
    const b = err.body && err.body.error ? err.body.error : {};
    const removed = Array.isArray(b.removed) ? b.removed : [];
    const n = Number.isInteger(b.removed_count) ? b.removed_count : removed.length;
    const KIND = { modified: '개별 수정', cancelled: '개별 삭제' };
    return new Promise((resolve) => {
      const okBtn = el('button', { type: 'button', class: 'btn btn--danger', testid: 'event-exceptions-confirm', text: '계속 저장' });
      const cancelBtn = el('button', { type: 'button', class: 'btn', testid: 'event-exceptions-cancel', text: '취소' });
      const dlg = el('dialog', { class: 'dialog', testid: 'event-exceptions-dialog', 'aria-labelledby': 'event-exceptions-title' },
        el('h2', { id: 'event-exceptions-title', text: `개별 변경한 회차 ${n}건이 사라집니다. 계속할까요?` }),
        el('p', { class: 'muted small', text: '반복 규칙을 바꾸면 더 이상 생기지 않는 회차의 개별 수정·삭제 내용이 없어지며, 규칙을 되돌려도 복구되지 않습니다.' }),
        removed.length ? el('ul', { class: 'scope-help', testid: 'event-exceptions-list' },
          removed.slice(0, 20).map((r) => el('li', { text: `${longDate(r.occurrence_date)} 회차 (${KIND[r.kind] ?? r.kind})` })),
          removed.length > 20 ? el('li', { text: `외 ${removed.length - 20}건` }) : null) : null,
        el('div', { class: 'form-actions' }, okBtn, cancelBtn));
      let done = false;
      const finish = (v) => { if (done) return; done = true; if (dlg.open) dlg.close(); dlg.remove(); resolve(v); };
      okBtn.addEventListener('click', () => finish(true));
      cancelBtn.addEventListener('click', () => finish(false));
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
      window.addEventListener('hashchange', () => finish(false), { once: true });
      add(document.body, dlg);
      dlg.showModal();
      cancelBtn.focus();
    });
  }

  setPage(el('section', { class: 'card', testid: 'event-edit-view', 'data-event-id': ev.event_id, 'data-scope': scope,
    'aria-labelledby': 'event-edit-title' },
  head, meta, conflictBox, ui.form), 'home');
}

// ---------- 없는 경로 ----------

async function renderNotFound(seq) {
  setTitle('페이지 없음');
  const me = await requireMe(seq, () => renderNotFound(seq));
  if (!me) return;
  setPage(el('section', { class: 'card', testid: 'not-found', 'aria-labelledby': 'nf-title' },
    el('h1', { id: 'nf-title', text: '페이지를 찾을 수 없습니다' }),
    el('p', { class: 'muted', text: '주소가 올바른지 확인해 주세요.' }),
    el('a', { class: 'btn', href: '#/', testid: 'go-home', text: '첫 화면으로' })), null);
}

// ---------- 시작 ----------

// 핵심가치는 배너 이미지 안에만 있다(별도 텍스트 띠 없음). 대체 텍스트는 core-values.js 한 곳에서 관리한다.
{
  const bannerImg = document.querySelector('[data-testid="banner-img"]');
  if (bannerImg) bannerImg.alt = bannerAlt();
}
window.addEventListener('hashchange', () => {
  route();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
});
route();
