'use strict';
// 6단계: 월간 일정과 반복 회차. docs/api_contract_stage6.md A~C절.
// - 조회: 모든 활성 로그인 임직원이 4개 캘린더 전체(C6-01). 변경: permissions.canEditCalendar(user, calendar_id) 한 곳(C6-02).
// - 등록자(created_by)는 세션 user_id로만 기록하고 바꿀 수 없다(DB 트리거). 본문의 created_by·updated_by·calendar_id(PATCH)·이름 등은 무시.
// - 회차 계산은 server/recurrence.js(순수 함수, 일수 정수 계산, KST 로컬 날짜 그대로).
// - 회차 식별 = event_id + occurrence_date(그 회차의 원래 시작일). 개별 수정·삭제는 calendar_event_exceptions.
// - 동시 수정: 시리즈 행 version 하나로 낙관적 잠금(회차 변경도 시리즈 version +1). 값이 같은 PATCH는 no-op.
// - 기록 시각은 주입된 now()(dev FAKE_NOW 반영). 저장 UTC ISO, 응답 KST(+09:00).
const { canEditCalendar } = require('./permissions');
const { ApiError } = require('./errors');
const { withTransaction } = require('./db');
const { toKstIso, codePointLength, normalizeNewlines } = require('./tasks');
const weeks = require('./weeks');
const rec = require('./recurrence');

const TITLE_MAX = 100;
const LOCATION_MAX = 100;
const DESCRIPTION_MAX = 1000;
const ATTENDEE_MAX = 30;
const ATTENDEES_MAX = 30;
const COUNT_MAX = 500;
const UNTIL_MAX_YEARS = 5;
const MAX_SPAN_DAYS = 31; // 한 회차 길이 상한(종일은 포함 범위 31일 = end-start ≤ 30)
const INTERVAL_DAYS = Object.freeze({ daily: 1, weekly: 7, monthly: 28 }); // 반복 회차 길이 상한(C6-07)
const FREQS = Object.freeze(['none', 'daily', 'weekly', 'monthly']);
const END_TYPES = Object.freeze(['never', 'until', 'count']);
const SCOPES = Object.freeze(['series', 'occurrence']);
const TIME_FIELDS = Object.freeze(['all_day', 'start_date', 'start_time', 'end_date', 'end_time']);

const ID_RE = /^[1-9][0-9]{0,15}$/;
const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const LINE_BAD_CHARS = /[\u0000-\u001F\u007F]/; // 한 줄 필드: 줄바꿈 포함 모든 제어 문자 금지
const DESC_BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F]/; // 설명: 줄바꿈·탭만 허용

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---- 필드 검증(순수 함수). 반환: { value } | { error } ----

function checkLine(v, label, { required, max }) {
  if (v === undefined || v === null) return required ? { error: `${label}을(를) 입력해 주세요.` } : { value: '' };
  if (typeof v !== 'string') return { error: `${label}은(는) 문자열이어야 합니다.` };
  const t = normalizeNewlines(v.normalize('NFC')).trim();
  if (t === '') return required ? { error: `${label}을(를) 입력해 주세요.` } : { value: '' };
  if (/\n/.test(t)) return { error: `${label}은(는) 한 줄로 입력해 주세요.` };
  if (LINE_BAD_CHARS.test(t)) return { error: `${label}에 사용할 수 없는 제어 문자가 있습니다.` };
  const n = codePointLength(t);
  if (n > max) return { error: `${label}은(는) ${max}자 이하로 입력해 주세요. (현재 ${n}자)` };
  return { value: t };
}

const checkTitle = (v) => checkLine(v, '제목', { required: true, max: TITLE_MAX });
const checkLocation = (v) => checkLine(v, '장소', { required: false, max: LOCATION_MAX });

/** 설명: NFC → CRLF/CR→LF → 앞뒤 공백 제거, 0~1000 코드 포인트, 줄바꿈·탭 외 제어 문자 금지 */
function checkDescription(v) {
  if (v === undefined || v === null) return { value: '' };
  if (typeof v !== 'string') return { error: '설명은 문자열이어야 합니다.' };
  const t = normalizeNewlines(v.normalize('NFC')).trim();
  if (DESC_BAD_CHARS.test(t)) return { error: '설명에 사용할 수 없는 제어 문자가 있습니다.' };
  const n = codePointLength(t);
  if (n > DESCRIPTION_MAX) return { error: `설명은 ${DESCRIPTION_MAX}자 이하로 입력해 주세요. (현재 ${n}자)` };
  return { value: t };
}

/** 참석자: 문자열 배열. 각 NFC·trim 후 1~30자 한 줄, 빈 값 제거, 완전 중복 제거(첫 순서), 최대 30명 */
function checkAttendees(v) {
  if (v === undefined || v === null) return { value: [] };
  if (!Array.isArray(v)) return { error: '참석자는 이름 목록(배열)이어야 합니다.' };
  const out = [];
  for (const raw of v) {
    if (typeof raw !== 'string') return { error: '참석자 이름은 문자열이어야 합니다.' };
    const t = normalizeNewlines(raw.normalize('NFC')).trim();
    if (t === '') continue;
    if (/\n/.test(t)) return { error: '참석자 이름은 한 줄로 입력해 주세요.' };
    if (LINE_BAD_CHARS.test(t)) return { error: '참석자 이름에 사용할 수 없는 제어 문자가 있습니다.' };
    const n = codePointLength(t);
    if (n > ATTENDEE_MAX) return { error: `참석자 이름은 ${ATTENDEE_MAX}자 이하로 입력해 주세요. (${t.slice(0, 10)}… ${n}자)` };
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > ATTENDEES_MAX) return { error: `참석자는 최대 ${ATTENDEES_MAX}명까지 입력할 수 있습니다. (현재 ${out.length}명)` };
  return { value: out };
}

const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * 시간 묶음 검증(C6-06). input = { all_day, start_date, start_time, end_date, end_time }.
 * 반환: { value: { all_day: 0|1, start_date, start_time, end_date, end_time } } | { errors: { 필드: 메시지 } }
 * 종일이면 시각은 무시(null). 시간 일정은 종료 > 시작(같으면 fields.end), 한 회차 최대 31일.
 */
function checkTime(input) {
  const errors = {};
  const allDay = input.all_day;
  if (typeof allDay !== 'boolean') errors.all_day = '종일 여부(all_day)는 true 또는 false여야 합니다.';
  const sd = rec.parseDay(input.start_date);
  const ed = rec.parseDay(input.end_date);
  if (input.start_date === undefined || input.start_date === null || input.start_date === '') errors.start_date = '시작일을 입력해 주세요.';
  else if (sd === null) errors.start_date = '시작일은 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.';
  if (input.end_date === undefined || input.end_date === null || input.end_date === '') errors.end_date = '종료일을 입력해 주세요.';
  else if (ed === null) errors.end_date = '종료일은 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.';
  const timed = allDay === false;
  if (timed) {
    for (const [k, label] of [['start_time', '시작 시각'], ['end_time', '종료 시각']]) {
      const t = input[k];
      if (t === undefined || t === null || t === '') errors[k] = `${label}을 입력해 주세요.`;
      else if (typeof t !== 'string' || !TIME_RE.test(t)) errors[k] = `${label}은 HH:MM(00:00~23:59) 형식이어야 합니다.`;
    }
  }
  if (Object.keys(errors).length) return { errors };
  if (!timed) {
    if (ed < sd) return { errors: { end: '종료일은 시작일과 같거나 이후여야 합니다.' } };
    if (ed - sd > MAX_SPAN_DAYS - 1) return { errors: { end: `일정 한 회차의 길이는 최대 ${MAX_SPAN_DAYS}일입니다.` } };
    return { value: { all_day: 1, start_date: input.start_date, start_time: null, end_date: input.end_date, end_time: null } };
  }
  const s = sd * 1440 + toMinutes(input.start_time);
  const e = ed * 1440 + toMinutes(input.end_time);
  if (e <= s) return { errors: { end: '종료 일시는 시작 일시보다 늦어야 합니다.' } };
  if (e - s > MAX_SPAN_DAYS * 1440) return { errors: { end: `일정 한 회차의 길이는 최대 ${MAX_SPAN_DAYS}일입니다.` } };
  return { value: { all_day: 0, start_date: input.start_date, start_time: input.start_time, end_date: input.end_date, end_time: input.end_time } };
}

/** 회차 길이가 N일 이하인지(종일 = 포함 일수, 시간 일정 = 분) */
function spanWithin(time, days) {
  const sd = rec.parseDay(time.start_date);
  const ed = rec.parseDay(time.end_date);
  if (time.all_day) return ed - sd + 1 <= days;
  return ed * 1440 + toMinutes(time.end_time) - (sd * 1440 + toMinutes(time.start_time)) <= days * 1440;
}

/**
 * 반복 검증(C6-07). time = checkTime의 value(시작일·회차 길이 기준).
 * 반환: { value: { freq, end_type, until, count } } | { error }
 * 생략·null = 반복 없음. freq=none이면 종료 값 무시(never/null). 종료 유형과 맞지 않는 until·count는 무시(null로 저장).
 */
function checkRecurrence(v, time) {
  const NONE = { freq: 'none', end_type: 'never', until: null, count: null };
  if (v === undefined || v === null) return { value: NONE };
  if (typeof v !== 'object' || Array.isArray(v)) return { error: '반복 설정 형식이 올바르지 않습니다.' };
  const freq = v.freq === undefined || v.freq === null ? 'none' : v.freq;
  if (typeof freq !== 'string' || !FREQS.includes(freq)) return { error: '반복은 반복 없음·매일·매주·매월 중에서 선택해 주세요.' };
  if (freq === 'none') return { value: NONE };
  const endType = v.end_type === undefined || v.end_type === null ? 'never' : v.end_type;
  if (typeof endType !== 'string' || !END_TYPES.includes(endType)) return { error: '반복 종료는 종료 없음·종료일·횟수 중에서 선택해 주세요.' };
  const out = { freq, end_type: endType, until: null, count: null };
  const startDay = rec.parseDay(time.start_date);
  if (endType === 'until') {
    const u = rec.parseDay(v.until);
    if (u === null) return { error: '반복 종료일은 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.' };
    if (u < startDay) return { error: '반복 종료일은 시작일과 같거나 이후여야 합니다.' };
    if (u > rec.addYears(startDay, UNTIL_MAX_YEARS)) return { error: `반복 종료일은 시작일로부터 ${UNTIL_MAX_YEARS}년 이내여야 합니다.` };
    out.until = v.until;
  } else if (endType === 'count') {
    const c = v.count;
    if (!(typeof c === 'number' && Number.isInteger(c) && c >= 1 && c <= COUNT_MAX)) {
      return { error: `반복 횟수는 1~${COUNT_MAX} 사이의 정수여야 합니다.` };
    }
    out.count = c;
  }
  const iv = intervalError(freq, time);
  if (iv) return { error: iv };
  return { value: out };
}

/** DB 행 -> 회차 계산 규칙 */
function ruleOf(row) {
  return {
    start: rec.parseDay(row.start_date),
    freq: row.rec_freq,
    endType: row.rec_end_type,
    until: row.rec_until != null ? rec.parseDay(row.rec_until) : null,
    count: row.rec_count != null ? Number(row.rec_count) : null,
  };
}

const sameArr = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 시리즈 행 + 회차 원래 시작일 + 예외(없으면 null) -> 회차 값.
 * 덮어쓰지 않은 필드는 시리즈 값, 시간 묶음은 all_day IS NULL이면 시리즈 시간(시작일 = 회차일, 종료 = 회차 + 원본 길이).
 */
function occurrenceOf(ev, occDate, exc) {
  const dur = rec.parseDay(ev.end_date) - rec.parseDay(ev.start_date);
  const m = exc && exc.kind === 'modified' ? exc : null;
  const overridden = [];
  const pick = (f) => {
    if (m && m[f] != null) {
      overridden.push(f);
      return m[f];
    }
    return ev[f];
  };
  const title = pick('title');
  const location = pick('location');
  const description = pick('description');
  const attendees = JSON.parse(pick('attendees'));
  let time;
  if (m && m.all_day != null) {
    overridden.push('time');
    time = { all_day: m.all_day, start_date: m.start_date, start_time: m.start_time, end_date: m.end_date, end_time: m.end_time };
  } else {
    time = {
      all_day: ev.all_day,
      start_date: occDate,
      start_time: ev.start_time,
      end_date: rec.formatDay(rec.parseDay(occDate) + dur),
      end_time: ev.end_time,
    };
  }
  return { occurrence_date: occDate, title, location, description, attendees, ...time, exc: m, overridden };
}

/**
 * 회차가 표시되는 마지막 날짜(F5). 종일은 end_date 포함. 시간 일정의 종료 시각은 배타라
 * 익일 00:00에 끝나면 전날까지(end > start이므로 start_date 이상).
 */
function lastShownDate(o) {
  if (!o.all_day && o.end_time === '00:00' && o.end_date > o.start_date) return rec.formatDay(rec.parseDay(o.end_date) - 1);
  return o.end_date;
}

/** 반복 간격 상한 위반 메시지(F2). 위반 없으면 null. time.all_day는 0|1 */
function intervalError(freq, time) {
  if (!INTERVAL_DAYS[freq] || spanWithin(time, INTERVAL_DAYS[freq])) return null;
  return {
    daily: time.all_day ? '매일 반복하는 종일 일정은 하루짜리만 가능합니다.' : '매일 반복하는 일정의 한 회차는 24시간 이하여야 합니다.',
    weekly: time.all_day ? '매주 반복하는 종일 일정의 한 회차는 7일 이하여야 합니다.' : '매주 반복하는 일정의 한 회차는 168시간(7일) 이하여야 합니다.',
    monthly: time.all_day ? '매월 반복하는 종일 일정의 한 회차는 28일 이하여야 합니다.' : '매월 반복하는 일정의 한 회차는 672시간(28일) 이하여야 합니다.',
  }[freq];
}

/** 정렬: 회차 시작일 → 종일 먼저 → 시작 시각 → event_id → occurrence_date */
function compareOccurrences(a, b) {
  if (a.start_date !== b.start_date) return a.start_date < b.start_date ? -1 : 1;
  if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
  const at = a.start_time || '';
  const bt = b.start_time || '';
  if (at !== bt) return at < bt ? -1 : 1;
  if (a.event_id !== b.event_id) return a.event_id - b.event_id;
  return a.occurrence_date < b.occurrence_date ? -1 : a.occurrence_date > b.occurrence_date ? 1 : 0;
}

/**
 * 라우트 등록.
 * @param {import('express').Express} app
 * @param {object} deps { db, requireAuth, orgLabel, now, calendarList(user), queryString(req, name) }
 */
function registerEventRoutes(app, { db, requireAuth, orgLabel, now = () => new Date(), calendarList, queryString }) {
  const q = {
    person: db.prepare(
      `SELECT u.user_id, u.display_name, u.role, u.team_id, t.team_name FROM users u LEFT JOIN teams t ON t.team_id = u.team_id
        WHERE u.user_id = ?`
    ),
    activeById: db.prepare('SELECT * FROM calendar_events WHERE event_id = ? AND deleted_at IS NULL'),
    // 월과 겹칠 수 있는 시리즈: 시작이 월말 이전(반복 없음은 종료가 월초 이후) 또는 날짜를 옮긴 수정 회차가 월과 겹침
    monthCandidates: db.prepare(
      `SELECT e.* FROM calendar_events e
        WHERE e.calendar_id = ? AND e.deleted_at IS NULL
          AND ((e.start_date <= ? AND (e.rec_freq <> 'none' OR e.end_date >= ?))
               OR (e.rec_freq <> 'none' AND EXISTS (
                     SELECT 1 FROM calendar_event_exceptions x
                      WHERE x.event_id = e.event_id AND x.deleted_at IS NULL AND x.kind = 'modified'
                        AND x.all_day IS NOT NULL AND x.start_date <= ? AND x.end_date >= ?)))`
    ),
    excOf: db.prepare(
      'SELECT * FROM calendar_event_exceptions WHERE event_id = ? AND deleted_at IS NULL ORDER BY occurrence_date'
    ),
    excFor: db.prepare(
      'SELECT * FROM calendar_event_exceptions WHERE event_id = ? AND occurrence_date = ? AND deleted_at IS NULL'
    ),
    insert: db.prepare(
      `INSERT INTO calendar_events(calendar_id, title, location, description, attendees, all_day, start_date, start_time,
                                   end_date, end_time, rec_freq, rec_end_type, rec_until, rec_count, version, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ),
    // 조건부 갱신: 같은 version 동시 요청 중 하나만 성공
    update: db.prepare(
      `UPDATE calendar_events
          SET title = ?, location = ?, description = ?, attendees = ?, all_day = ?, start_date = ?, start_time = ?,
              end_date = ?, end_time = ?, rec_freq = ?, rec_end_type = ?, rec_until = ?, rec_count = ?,
              updated_by = ?, updated_at = ?, version = version + 1
        WHERE event_id = ? AND version = ? AND deleted_at IS NULL`
    ),
    // 회차 변경 시 시리즈 version +1, 수정자 기록(C6-15)
    bump: db.prepare(
      `UPDATE calendar_events SET updated_by = ?, updated_at = ?, version = version + 1
        WHERE event_id = ? AND version = ? AND deleted_at IS NULL`
    ),
    softDelete: db.prepare(
      `UPDATE calendar_events SET deleted_by = ?, deleted_at = ?, version = version + 1
        WHERE event_id = ? AND version = ? AND deleted_at IS NULL`
    ),
    excInsert: db.prepare(
      `INSERT INTO calendar_event_exceptions(event_id, occurrence_date, kind, title, location, description, attendees,
                                             all_day, start_date, start_time, end_date, end_time, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    excUpdate: db.prepare(
      `UPDATE calendar_event_exceptions
          SET kind = ?, title = ?, location = ?, description = ?, attendees = ?,
              all_day = ?, start_date = ?, start_time = ?, end_date = ?, end_time = ?, updated_by = ?, updated_at = ?
        WHERE exception_id = ? AND deleted_at IS NULL`
    ),
    excSoftDelete: db.prepare(
      'UPDATE calendar_event_exceptions SET deleted_by = ?, deleted_at = ? WHERE exception_id = ? AND deleted_at IS NULL'
    ),
  };

  const nowIso = () => now().toISOString();

  function personOf(userId, cache) {
    if (userId == null) return null;
    if (cache && cache.has(userId)) return cache.get(userId);
    const u = q.person.get(userId);
    const p = u ? { user_id: u.user_id, display_name: u.display_name, org_label: orgLabel(u) } : { user_id: userId, display_name: null, org_label: '' };
    if (cache) cache.set(userId, p);
    return p;
  }

  const eventNotFound = () => new ApiError(404, 'EVENT_NOT_FOUND', '일정을 찾을 수 없습니다.');
  const calendarNotFound = () => new ApiError(404, 'CALENDAR_NOT_FOUND', '해당 캘린더를 찾을 수 없습니다.');
  const occurrenceNotFound = () => new ApiError(404, 'OCCURRENCE_NOT_FOUND', '해당 날짜의 일정 회차를 찾을 수 없습니다.');
  const validationError = (fields) => new ApiError(400, 'VALIDATION_ERROR', '입력값을 확인해 주세요.', { fields });

  function findCalendar(user, calendarId) {
    return calendarList(user).find((c) => c.calendar_id === calendarId) || null;
  }

  function requireEdit(user, calendarId) {
    if (!canEditCalendar(user, calendarId)) {
      const msg = calendarId === 'cfo'
        ? 'CFO 일정은 CFO만 등록·수정·삭제할 수 있습니다.'
        : '팀 일정은 본부 팀원·팀장만 등록·수정·삭제할 수 있습니다.';
      throw new ApiError(403, 'FORBIDDEN', msg);
    }
  }

  function loadEvent(rawId) {
    if (typeof rawId !== 'string' || !ID_RE.test(rawId)) throw eventNotFound();
    const ev = q.activeById.get(Number(rawId));
    if (!ev) throw eventNotFound();
    return ev;
  }

  /** 회차 값. 회차가 아니거나 cancelled면 null. 반복 없는 일정은 date = start_date만. */
  function resolveOccurrence(ev, date) {
    if (typeof date !== 'string') return null;
    const day = rec.parseDay(date);
    if (day === null) return null;
    if (ev.rec_freq === 'none') return date === ev.start_date ? occurrenceOf(ev, date, null) : null;
    if (!rec.isOccurrence(ruleOf(ev), day)) return null;
    const exc = q.excFor.get(ev.event_id, date);
    if (exc && exc.kind === 'cancelled') return null;
    return occurrenceOf(ev, date, exc || null);
  }

  function recurrenceOut(ev) {
    return {
      freq: ev.rec_freq,
      end_type: ev.rec_end_type,
      until: ev.rec_until,
      count: ev.rec_count != null ? Number(ev.rec_count) : null,
      label: rec.recurrenceLabel(ruleOf(ev)),
    };
  }

  function occurrenceOut(occ, cache) {
    const exc = occ.exc;
    return {
      occurrence_date: occ.occurrence_date,
      is_exception: Boolean(exc),
      overridden: occ.overridden,
      title: occ.title,
      location: occ.location,
      description: occ.description,
      attendees: occ.attendees,
      all_day: occ.all_day === 1,
      start_date: occ.start_date,
      start_time: occ.start_time,
      end_date: occ.end_date,
      end_time: occ.end_time,
      // 그 회차 예외의 마지막 변경자(만든 뒤 수정이 없으면 만든 사람). 예외가 없으면 null.
      updated_by: exc ? personOf(exc.updated_by ?? exc.created_by, cache) : null,
      updated_at: exc ? toKstIso(exc.updated_at ?? exc.created_at) : null,
    };
  }

  function toDetail(ev, user, occ) {
    const cache = new Map();
    const cal = findCalendar(user, ev.calendar_id);
    const editable = canEditCalendar(user, ev.calendar_id);
    return {
      event_id: ev.event_id,
      calendar_id: ev.calendar_id,
      calendar_name: cal ? cal.name : null,
      title: ev.title,
      location: ev.location,
      description: ev.description,
      attendees: JSON.parse(ev.attendees),
      all_day: ev.all_day === 1,
      start_date: ev.start_date,
      start_time: ev.start_time,
      end_date: ev.end_date,
      end_time: ev.end_time,
      recurrence: recurrenceOut(ev),
      is_recurring: ev.rec_freq !== 'none',
      version: ev.version,
      created_by: personOf(ev.created_by, cache),
      created_at: toKstIso(ev.created_at),
      updated_by: personOf(ev.updated_by, cache),
      updated_at: toKstIso(ev.updated_at),
      can_edit: editable,
      can_delete: editable,
      occurrence: occ ? occurrenceOut(occ, cache) : null,
    };
  }

  function toSummary(ev, occ, cache) {
    return {
      event_id: ev.event_id,
      occurrence_date: occ.occurrence_date,
      calendar_id: ev.calendar_id,
      title: occ.title,
      all_day: occ.all_day === 1,
      start_date: occ.start_date,
      start_time: occ.start_time,
      end_date: occ.end_date,
      end_time: occ.end_time,
      location: occ.location,
      is_recurring: ev.rec_freq !== 'none',
      is_exception: Boolean(occ.exc),
      created_by: personOf(ev.created_by, cache),
    };
  }

  /** 월(포함 범위 start~end, 'YYYY-MM-DD')과 겹치는 회차 요약 목록 */
  function monthOccurrences(calendarId, range) {
    const mStart = rec.parseDay(range.start);
    const mEnd = rec.parseDay(range.end);
    const overlaps = (o) => o.start_date <= range.end && lastShownDate(o) >= range.start;
    const cache = new Map();
    const out = [];
    for (const ev of q.monthCandidates.all(calendarId, range.end, range.start, range.end, range.start)) {
      if (ev.rec_freq === 'none') {
        const o = occurrenceOf(ev, ev.start_date, null);
        if (overlaps(o)) out.push(toSummary(ev, o, cache));
        continue;
      }
      const rule = ruleOf(ev);
      const dur = rec.parseDay(ev.end_date) - rec.parseDay(ev.start_date);
      const excs = new Map(q.excOf.all(ev.event_id).map((x) => [x.occurrence_date, x]));
      const seen = new Set();
      for (const day of rec.occurrencesBetween(rule, mStart - dur, mEnd)) {
        const date = rec.formatDay(day);
        seen.add(date);
        const x = excs.get(date);
        if (x && x.kind === 'cancelled') continue;
        const o = occurrenceOf(ev, date, x || null);
        if (overlaps(o)) out.push(toSummary(ev, o, cache));
      }
      // 다른 달에서 이 달로 날짜를 옮긴 수정 회차
      for (const [date, x] of excs) {
        if (seen.has(date) || x.kind !== 'modified' || x.all_day == null) continue;
        if (!rec.isOccurrence(rule, rec.parseDay(date))) continue;
        const o = occurrenceOf(ev, date, x);
        if (overlaps(o)) out.push(toSummary(ev, o, cache));
      }
    }
    return out.sort(compareOccurrences);
  }

  function requireBody(req) {
    const b = req.body;
    if (b === null || typeof b !== 'object' || Array.isArray(b)) {
      throw new ApiError(400, 'BAD_REQUEST', '요청 본문은 JSON 객체여야 합니다(Content-Type: application/json).');
    }
    return b;
  }

  function checkVersionValue(v, label) {
    if (v === undefined || v === null || v === '') throw validationError({ version: `${label} 기준 version이 필요합니다.` });
    if (!(typeof v === 'number' && Number.isSafeInteger(v) && v > 0)) throw validationError({ version: 'version은 양의 정수여야 합니다.' });
    return v;
  }

  function checkScope(v, ev) {
    if (v === undefined || v === null || v === '') return 'series';
    if (typeof v !== 'string' || !SCOPES.includes(v)) throw validationError({ scope: 'scope는 series(반복 일정 전체) 또는 occurrence(이 일정만)여야 합니다.' });
    if (v === 'occurrence' && ev.rec_freq === 'none') throw validationError({ scope: '반복 일정이 아니므로 이 일정만 수정·삭제할 수 없습니다.' });
    return v;
  }

  function conflict(eventId, user, occDate) {
    const latest = q.activeById.get(eventId);
    if (!latest) return eventNotFound();
    const occ = occDate ? resolveOccurrence(latest, occDate) : null;
    return new ApiError(409, 'VERSION_CONFLICT', '다른 사용자가 먼저 수정했습니다. 최신 내용을 불러온 뒤 다시 수정해 주세요.', {
      current: toDetail(latest, user, occ),
    });
  }

  /**
   * 내용 필드(제목·장소·설명·참석자) 검증. 보낸 필드만 검사하고 생략은 base 값 유지.
   * 반환 { values, fields(오류) }
   */
  function checkContentFields(body, base, fields) {
    const v = {};
    const apply = (name, fn) => {
      if (!has(body, name)) {
        v[name] = base[name];
        return;
      }
      const r = fn(body[name]);
      if (r.error) fields[name] = r.error;
      else v[name] = r.value;
    };
    apply('title', checkTitle);
    apply('location', checkLocation);
    apply('description', checkDescription);
    apply('attendees', checkAttendees);
    return v;
  }

  /** 시간 필드 병합 후 검증. 보낸 필드만 덮어쓴다(base는 { all_day: 0|1, ... }). */
  function checkTimeFields(body, base, fields) {
    const input = {
      all_day: has(body, 'all_day') ? body.all_day : base.all_day === 1,
      start_date: has(body, 'start_date') ? body.start_date : base.start_date,
      start_time: has(body, 'start_time') ? body.start_time : base.start_time,
      end_date: has(body, 'end_date') ? body.end_date : base.end_date,
      end_time: has(body, 'end_time') ? body.end_time : base.end_time,
    };
    const r = checkTime(input);
    if (r.errors) {
      Object.assign(fields, r.errors);
      return null;
    }
    return r.value;
  }

  // ---- GET /api/calendars/:calendar_id/events?month=YYYY-MM ----
  app.get('/api/calendars/:calendar_id/events', requireAuth, (req, res) => {
    const cal = findCalendar(req.user, req.params.calendar_id);
    if (!cal) throw calendarNotFound();
    let month = queryString(req, 'month');
    if (month === undefined || month === '') month = weeks.currentMonthKst(now());
    const range = weeks.monthRange(month);
    if (!range) throw new ApiError(400, 'BAD_REQUEST', 'month는 YYYY-MM 형식이어야 합니다.');
    res.json({
      calendar_id: cal.calendar_id,
      month: range.month,
      range: { start: range.start, end: range.end },
      can_edit: cal.can_edit,
      events: monthOccurrences(cal.calendar_id, range),
    });
  });

  // ---- POST /api/calendars/:calendar_id/events ----
  // 순서: 404 CALENDAR_NOT_FOUND -> 403 FORBIDDEN -> 400 (본문 형식·입력)
  app.post('/api/calendars/:calendar_id/events', requireAuth, (req, res) => {
    const cal = findCalendar(req.user, req.params.calendar_id);
    if (!cal) throw calendarNotFound();
    requireEdit(req.user, cal.calendar_id);
    const body = requireBody(req);
    const fields = {};
    const content = checkContentFields(body, {}, fields);
    if (!has(body, 'title')) fields.title = checkTitle(undefined).error;
    const time = checkTime({
      all_day: body.all_day,
      start_date: body.start_date,
      start_time: body.start_time,
      end_date: body.end_date,
      end_time: body.end_time,
    });
    if (time.errors) Object.assign(fields, time.errors);
    let recurrence = null;
    if (time.value) {
      const r = checkRecurrence(body.recurrence, time.value);
      if (r.error) fields.recurrence = r.error;
      else recurrence = r.value;
    }
    if (Object.keys(fields).length) throw validationError(fields);
    const t = time.value;
    const id = Number(
      q.insert.run(
        cal.calendar_id,
        content.title,
        content.location ?? '',
        content.description ?? '',
        JSON.stringify(content.attendees ?? []),
        t.all_day,
        t.start_date,
        t.start_time,
        t.end_date,
        t.end_time,
        recurrence.freq,
        recurrence.end_type,
        recurrence.until,
        recurrence.count,
        req.user.user_id,
        nowIso()
      ).lastInsertRowid
    );
    res.status(201).json(toDetail(q.activeById.get(id), req.user, null));
  });

  // ---- GET /api/events/:event_id?date=YYYY-MM-DD ----
  app.get('/api/events/:event_id', requireAuth, (req, res) => {
    const ev = loadEvent(req.params.event_id);
    const date = queryString(req, 'date');
    if (date === undefined || date === '') return res.json(toDetail(ev, req.user, null));
    const occ = resolveOccurrence(ev, date);
    if (!occ) throw occurrenceNotFound();
    res.json(toDetail(ev, req.user, occ));
  });

  // ---- PATCH /api/events/:event_id ----
  // 순서(C6-17): 404 EVENT_NOT_FOUND -> 403 FORBIDDEN -> 400 본문 형식·version·scope·occurrence_date 형식
  //   -> 404 OCCURRENCE_NOT_FOUND -> 409 VERSION_CONFLICT -> 400 입력. 값이 같으면 no-op(version 유지, 200).
  app.patch('/api/events/:event_id', requireAuth, (req, res) => {
    const ev = loadEvent(req.params.event_id);
    requireEdit(req.user, ev.calendar_id);
    const body = requireBody(req);
    const version = checkVersionValue(body.version, '수정');
    const scope = checkScope(body.scope, ev);
    if (scope === 'occurrence') return patchOccurrence(req, res, ev, body, version);

    if (version !== ev.version) throw conflict(ev.event_id, req.user, null);
    const fields = {};
    const base = { ...ev, attendees: JSON.parse(ev.attendees) };
    const content = checkContentFields(body, base, fields);
    const time = checkTimeFields(body, ev, fields);
    let recurrence = null;
    if (time) {
      const current = { freq: ev.rec_freq, end_type: ev.rec_end_type, until: ev.rec_until, count: ev.rec_count != null ? Number(ev.rec_count) : null };
      const r = checkRecurrence(has(body, 'recurrence') ? body.recurrence : current, time);
      if (r.error) fields.recurrence = r.error;
      else recurrence = r.value;
    }
    if (Object.keys(fields).length) throw validationError(fields);

    const next = {
      title: content.title,
      location: content.location,
      description: content.description,
      attendees: JSON.stringify(content.attendees),
      ...time,
      rec_freq: recurrence.freq,
      rec_end_type: recurrence.end_type,
      rec_until: recurrence.until,
      rec_count: recurrence.count,
    };
    const changed = Object.keys(next).some((k) => (next[k] ?? null) !== (ev[k] == null ? null : k === 'rec_count' ? Number(ev[k]) : ev[k]));
    if (!changed) return res.json(toDetail(ev, req.user, null)); // no-op

    const ruleChanged = ['start_date', 'rec_freq', 'rec_end_type', 'rec_until', 'rec_count'].some(
      (k) => (next[k] ?? null) !== (ev[k] == null ? null : k === 'rec_count' ? Number(ev[k]) : ev[k])
    );
    // F10: 반복 규칙 변경으로 사라질 예외(수정·삭제 회차). 확인 플래그 없으면 저장하지 않고 409.
    const doomed = (rows, rule) =>
      rows.filter((x) => next.rec_freq === 'none' || !rec.isOccurrence(rule, rec.parseDay(x.occurrence_date)));
    if (ruleChanged && body.confirm_remove_exceptions !== true) {
      const removed = doomed(q.excOf.all(ev.event_id), ruleOf(next));
      if (removed.length) {
        throw new ApiError(
          409,
          'EXCEPTIONS_WILL_BE_REMOVED',
          `개별 변경한 회차 ${removed.length}건이 사라집니다. 계속하려면 확인 후 다시 저장해 주세요.`,
          { removed_count: removed.length, removed: removed.map((x) => ({ occurrence_date: x.occurrence_date, kind: x.kind })) }
        );
      }
    }
    const at = nowIso();
    withTransaction(db, () => {
      const u = q.update.run(
        next.title, next.location, next.description, next.attendees, next.all_day, next.start_date, next.start_time,
        next.end_date, next.end_time, next.rec_freq, next.rec_end_type, next.rec_until, next.rec_count,
        req.user.user_id, at, ev.event_id, version
      );
      if (u.changes !== 1) throw conflict(ev.event_id, req.user, null);
      // C6-13: 반복 규칙이 바뀌어 더 이상 생성되지 않는 회차의 예외는 같은 트랜잭션에서 소프트 삭제(되돌려도 부활 안 함).
      // F3: 반복 없음으로 바꾸면 모든 예외 소프트 삭제.
      if (ruleChanged) {
        for (const x of doomed(q.excOf.all(ev.event_id), ruleOf(next))) q.excSoftDelete.run(req.user.user_id, at, x.exception_id);
      }
    });
    res.json(toDetail(q.activeById.get(ev.event_id), req.user, null));
  });

  function patchOccurrence(req, res, ev, body, version) {
    const date = body.occurrence_date;
    if (date === undefined || date === null || date === '') throw validationError({ occurrence_date: '수정할 회차 날짜(occurrence_date)가 필요합니다.' });
    // F14: 문자열 아님·형식 오류·없는 날짜는 400, 형식이 맞지만 회차가 아니면 아래에서 404
    if (typeof date !== 'string' || rec.parseDay(date) === null) {
      throw validationError({ occurrence_date: 'occurrence_date는 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.' });
    }
    const occ = resolveOccurrence(ev, date);
    if (!occ) throw occurrenceNotFound();
    if (version !== ev.version) throw conflict(ev.event_id, req.user, date);

    const fields = {};
    if (body.recurrence !== undefined) fields.recurrence = '이 일정만 수정할 때는 반복 설정을 바꿀 수 없습니다. 반복 일정 전체 수정에서 바꿔 주세요.';
    const content = checkContentFields(body, occ, fields);
    const time = checkTimeFields(body, occ, fields);
    if (time) {
      const iv = intervalError(ev.rec_freq, time); // F2: 회차 수정에도 반복 간격 상한
      if (iv) fields.end = iv;
    }
    if (Object.keys(fields).length) throw validationError(fields);

    const plain = occurrenceOf(ev, date, null); // 시리즈 값을 따르는 회차 값
    const cur = occ;
    const sameTime = (a, b) => TIME_FIELDS.every((f) => (a[f] ?? null) === (b[f] ?? null));
    const sameAll = (a) =>
      a.title === content.title && a.location === content.location && a.description === content.description &&
      sameArr(a.attendees, content.attendees) && sameTime(a, time);
    if (sameAll(cur)) return res.json(toDetail(ev, req.user, occ)); // no-op

    // 시리즈와 다른 필드만 저장(C6-11). 시간은 묶음.
    const ov = {
      title: content.title !== plain.title ? content.title : null,
      location: content.location !== plain.location ? content.location : null,
      description: content.description !== plain.description ? content.description : null,
      attendees: sameArr(content.attendees, plain.attendees) ? null : JSON.stringify(content.attendees),
    };
    const timeOv = sameTime(time, plain) ? null : time;
    const empty = Object.values(ov).every((x) => x === null) && timeOv === null;
    const at = nowIso();
    withTransaction(db, () => {
      const b = q.bump.run(req.user.user_id, at, ev.event_id, version);
      if (b.changes !== 1) throw conflict(ev.event_id, req.user, date);
      const existing = q.excFor.get(ev.event_id, date);
      const timeArgs = timeOv
        ? [timeOv.all_day, timeOv.start_date, timeOv.start_time, timeOv.end_date, timeOv.end_time]
        : [null, null, null, null, null];
      if (empty) {
        // 덮어쓴 값이 모두 시리즈와 같아지면 개별 수정 표시를 없앤다(시리즈 값을 그대로 따름).
        if (existing) q.excSoftDelete.run(req.user.user_id, at, existing.exception_id);
      } else if (existing) {
        q.excUpdate.run('modified', ov.title, ov.location, ov.description, ov.attendees, ...timeArgs, req.user.user_id, at, existing.exception_id);
      } else {
        q.excInsert.run(ev.event_id, date, 'modified', ov.title, ov.location, ov.description, ov.attendees, ...timeArgs, req.user.user_id, at);
      }
    });
    const latest = q.activeById.get(ev.event_id);
    res.json(toDetail(latest, req.user, resolveOccurrence(latest, date)));
  }

  // ---- DELETE /api/events/:event_id?version=N&scope=series|occurrence&date=YYYY-MM-DD ----
  // 순서: 404 EVENT_NOT_FOUND -> 403 FORBIDDEN -> 400 version·scope·date 형식 -> 404 OCCURRENCE_NOT_FOUND -> 409. 204.
  app.delete('/api/events/:event_id', requireAuth, (req, res) => {
    const ev = loadEvent(req.params.event_id);
    requireEdit(req.user, ev.calendar_id);
    const rawVersion = queryString(req, 'version');
    if (rawVersion === undefined || rawVersion === '') throw validationError({ version: '삭제 기준 version이 필요합니다.' });
    if (!ID_RE.test(rawVersion)) throw validationError({ version: 'version은 양의 정수여야 합니다.' });
    const version = Number(rawVersion);
    const scope = checkScope(queryString(req, 'scope'), ev);
    const at = nowIso();

    if (scope === 'series') {
      if (version !== ev.version) throw conflict(ev.event_id, req.user, null);
      const d = q.softDelete.run(req.user.user_id, at, ev.event_id, version);
      if (d.changes !== 1) throw conflict(ev.event_id, req.user, null);
      return res.status(204).end();
    }

    const date = req.query.date; // 배열 등 문자열이 아닌 값도 400 VALIDATION_ERROR(F14)
    if (date === undefined || date === '') throw validationError({ date: '삭제할 회차 날짜(date)가 필요합니다.' });
    if (typeof date !== 'string' || rec.parseDay(date) === null) {
      throw validationError({ date: 'date는 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.' });
    }
    const occ = resolveOccurrence(ev, date);
    if (!occ) throw occurrenceNotFound();
    if (version !== ev.version) throw conflict(ev.event_id, req.user, date);
    withTransaction(db, () => {
      const b = q.bump.run(req.user.user_id, at, ev.event_id, version);
      if (b.changes !== 1) throw conflict(ev.event_id, req.user, date);
      const existing = q.excFor.get(ev.event_id, date);
      if (existing) {
        q.excUpdate.run('cancelled', null, null, null, null, null, null, null, null, null, req.user.user_id, at, existing.exception_id);
      } else {
        q.excInsert.run(ev.event_id, date, 'cancelled', null, null, null, null, null, null, null, null, null, req.user.user_id, at);
      }
    });
    res.status(204).end();
  });
}

module.exports = {
  registerEventRoutes,
  checkTitle,
  checkLocation,
  checkDescription,
  checkAttendees,
  checkTime,
  checkRecurrence,
  occurrenceOf,
  compareOccurrences,
  lastShownDate,
  intervalError,
  INTERVAL_DAYS,
  MAX_SPAN_DAYS,
};
