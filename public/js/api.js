// 서버 API 호출 공통 모듈.
// - 쿠키(ww_session)는 HttpOnly이므로 JS에서 읽지 않는다. 브라우저가 credentials: 'same-origin'으로 자동 전송한다.
// - 이름·이메일·역할 같은 사용자 정보를 요청 본문에 담지 않는다.

export class ApiError extends Error {
  constructor(status, code, message, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    // 응답 본문 전체(409의 최신 항목 등). 화면은 계약에 있는 필드만 읽는다.
    this.body = body;
    // 400 VALIDATION_ERROR의 필드별 한국어 메시지 { field: message }
    const fields = body && body.error && body.error.fields;
    this.fields = fields && typeof fields === 'object' ? fields : null;
  }
}

export class NetworkError extends Error {
  constructor(cause) {
    super('서버에 연결할 수 없습니다. 서버 실행 상태와 네트워크를 확인한 뒤 다시 시도해 주세요.');
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

const FALLBACK_MESSAGES = {
  400: '요청 형식이 올바르지 않습니다.',
  401: '로그인이 필요합니다.',
  403: '접근 권한이 없습니다.',
  404: '요청한 대상을 찾을 수 없습니다.',
  500: '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
};

export function fallbackMessage(status) {
  return FALLBACK_MESSAGES[status] || `요청을 처리하지 못했습니다. (상태 코드 ${status})`;
}

export async function apiRequest(path, { method = 'GET', body } = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    throw new NetworkError(err);
  }

  let data = null;
  if (res.status !== 204) {
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
  }

  if (!res.ok) {
    const err = data && data.error ? data.error : {};
    throw new ApiError(res.status, err.code || null, err.message || fallbackMessage(res.status), data);
  }
  return data;
}

export const api = {
  getMe: () => apiRequest('/api/me'),
  getDevAccounts: () => apiRequest('/api/dev/accounts'),
  // 로그인 요청에는 user_id만 보낸다.
  devLogin: (userId) => apiRequest('/api/dev/login', { method: 'POST', body: { user_id: userId } }),
  logout: () => apiRequest('/api/logout', { method: 'POST' }),
  // 2단계: 주차·캘린더·팀 주간 (모두 GET, 사용자 정보는 보내지 않음)
  getCurrentWeek: () => apiRequest('/api/weeks/current'),
  getWeek: (reportDate) => apiRequest(`/api/weeks?report_date=${encodeURIComponent(reportDate)}`),
  getCalendars: () => apiRequest('/api/calendars'),
  getCalendarEvents: (calendarId, month) =>
    apiRequest(`/api/calendars/${encodeURIComponent(calendarId)}/events?month=${encodeURIComponent(month)}`),
  getTeamWeekly: (teamId, reportDate) =>
    apiRequest(`/api/teams/${encodeURIComponent(teamId)}/weekly${reportDate ? `?report_date=${encodeURIComponent(reportDate)}` : ''}`),
  getTask: (taskId) => apiRequest(`/api/tasks/${encodeURIComponent(taskId)}`),
  // 3단계: 업무 저장. 본문에 등록자·수정자·이름·이메일·상태를 넣지 않는다(서버가 세션 user_id로 기록).
  // 3.5단계: action = 'draft'(임시저장) | 'confirm'(저장=확정). 확정 가능 여부는 서버가 최종 판단한다.
  // 4단계(G3): 차주 계획 작성에서 전주 업무를 골랐을 때만 carry_from_task_id(원본 task_id)를 넣는다(undefined면 JSON에서 빠짐).
  createTask: ({ team_id, report_date, kind, group_name, title, due_date, content, action, carry_from_task_id }) =>
    apiRequest('/api/tasks', { method: 'POST', body: { team_id, report_date, kind, group_name, title, due_date, content, action, carry_from_task_id } }),
  // 4단계(G2): 차주 계획 작성 화면의 '이월할 전주 업무' 후보(서버가 세션 user_id로 최초 등록자 본인 항목만 준다)
  getCarryCandidates: (teamId, reportDate) =>
    apiRequest(`/api/tasks/carry-candidates?team_id=${encodeURIComponent(teamId)}&report_date=${encodeURIComponent(reportDate)}`),
  // 4단계: is_dropped는 Drop 선택이 가능한 항목(can_drop)의 수정 화면에서만 넣는다(undefined면 JSON에서 빠짐).
  updateTask: (taskId, { version, group_name, title, due_date, content, action, is_dropped }) =>
    apiRequest(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: { version, group_name, title, due_date, content, action, is_dropped } }),
  // 4단계: 실적 생성(plan → 다음 주 actual). 실행자는 서버가 세션으로 기록한다.
  // (이월은 G절 변경으로 차주 계획 작성 화면의 createTask + carry_from_task_id로만 한다.)
  toActual: (taskId) => apiRequest(`/api/tasks/${encodeURIComponent(taskId)}/to-actual`, { method: 'POST', body: {} }),
  deleteTask: (taskId, version) =>
    apiRequest(`/api/tasks/${encodeURIComponent(taskId)}?version=${encodeURIComponent(version)}`, { method: 'DELETE' }),
  // 5단계: 업무별 코멘트. 본문에는 body(·version)만 넣는다(작성자는 서버가 세션 user_id로 기록).
  getComments: (taskId) => apiRequest(`/api/tasks/${encodeURIComponent(taskId)}/comments`),
  createComment: (taskId, body) =>
    apiRequest(`/api/tasks/${encodeURIComponent(taskId)}/comments`, { method: 'POST', body: { body } }),
  updateComment: (commentId, { body, version }) =>
    apiRequest(`/api/comments/${encodeURIComponent(commentId)}`, { method: 'PATCH', body: { body, version } }),
  deleteComment: (commentId, version) =>
    apiRequest(`/api/comments/${encodeURIComponent(commentId)}?version=${encodeURIComponent(version)}`, { method: 'DELETE' }),
  // 6단계: 월간 일정·반복 회차. 본문에 등록자·수정자·이름·이메일을 넣지 않는다(서버가 세션 user_id로 기록).
  getEvent: (eventId, date) =>
    apiRequest(`/api/events/${encodeURIComponent(eventId)}${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  createEvent: (calendarId, fields) =>
    apiRequest(`/api/calendars/${encodeURIComponent(calendarId)}/events`, { method: 'POST', body: eventBody(fields) }),
  // scope: 'series' | 'occurrence'(occurrence_date 필수). calendar_id는 보내지 않는다(C6-03).
  // confirm_remove_exceptions: 서버가 409 EXCEPTIONS_WILL_BE_REMOVED로 경고한 뒤 사용자가 확인했을 때만 true(F10).
  updateEvent: (eventId, { version, scope, occurrence_date, confirm_remove_exceptions, ...fields }) =>
    apiRequest(`/api/events/${encodeURIComponent(eventId)}`, { method: 'PATCH',
      body: { version, scope, occurrence_date: scope === 'occurrence' ? occurrence_date : undefined, ...eventBody(fields),
        confirm_remove_exceptions: confirm_remove_exceptions === true ? true : undefined } }),
  deleteEvent: (eventId, { version, scope, date }) => {
    const q = new URLSearchParams({ version: String(version), scope });
    if (scope === 'occurrence' && date) q.set('date', date);
    return apiRequest(`/api/events/${encodeURIComponent(eventId)}?${q}`, { method: 'DELETE' });
  },
};

// 일정 저장 본문: 계약 필드만 골라 담는다(recurrence가 undefined면 JSON에서 빠짐 — 회차 수정에서는 보내지 않는다).
function eventBody({ title, all_day, start_date, start_time, end_date, end_time, location, description, attendees, recurrence }) {
  return { title, all_day, start_date, start_time, end_date, end_time, location, description, attendees, recurrence };
}

// 6단계: 일정 409 VERSION_CONFLICT 본문의 최신 시리즈 상세(계약: error.current). 없으면 null.
export function latestEventFromConflict(err) {
  const b = err && err.body;
  const c = b && b.error && b.error.current;
  return c && typeof c === 'object' && c.event_id != null ? c : null;
}

// 5단계: 코멘트 409 VERSION_CONFLICT 본문의 최신 코멘트(계약: error.current). 없으면 null.
export function latestCommentFromConflict(err) {
  const b = err && err.body;
  const c = b && b.error && b.error.current;
  return c && typeof c === 'object' && c.comment_id != null ? c : null;
}

// 409 VERSION_CONFLICT 응답 본문에서 최신 항목을 찾는다(계약: "본문에 최신 항목 포함").
// 위치가 계약에 고정되어 있지 않아 error.latest / error.task / latest / task 순으로 확인하고, 없으면 null.
export function latestFromConflict(err) {
  const b = err && err.body;
  if (!b || typeof b !== 'object') return null;
  const cands = [b.error && b.error.latest, b.error && b.error.task, b.error && b.error.current, b.latest, b.task, b.current];
  return cands.find((c) => c && typeof c === 'object' && c.task_id != null) || null;
}
