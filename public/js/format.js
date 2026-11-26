// 화면 표시용 순수 함수 (DOM 비의존, Node에서도 import 가능).

// capabilities 키 → 한국어 설명. 표시 순서 = 배열 순서. PRD 1단계 권한표 기준.
export const CAPABILITY_LABELS = [
  ['task_view', '3개 팀 주간업무 본문 조회'],
  ['task_edit_all_teams', '3개 팀 실적·계획 등록·수정·삭제, 전환·이월'],
  ['task_confirm_own', '본인이 등록한 실적·계획 항목 확정'],
  ['comment_write', '코멘트 작성'],
  ['comment_edit_own', '본인 코멘트 수정·삭제'],
  ['comment_view_scope', '코멘트 조회 범위'],
  ['calendar_view', '3개 팀 및 CFO 일정 조회'],
  ['team_calendar_edit', '3개 팀 일정 등록·수정·삭제'],
  ['cfo_calendar_edit', 'CFO 일정 등록·수정·삭제'],
];

// 계약 stage5 F절: 모든 역할 'all'. 다른 값이 오면 아래 describeOne이 '알 수 없는 범위'로 그대로 드러낸다.
export const COMMENT_VIEW_SCOPE_LABELS = {
  all: '열람 가능한 모든 업무의 코멘트 전체',
};

// capabilities 객체를 [{ key, label, kind: 'bool'|'scope'|'unknown', allowed, text }] 목록으로 변환한다.
// 서버가 알려주지 않은 키는 만들지 않고, 모르는 키는 원래 키 이름으로 그대로 보여준다.
export function describeCapabilities(capabilities) {
  const caps = capabilities && typeof capabilities === 'object' ? capabilities : {};
  const known = new Set(CAPABILITY_LABELS.map(([k]) => k));
  const rows = [];

  for (const [key, label] of CAPABILITY_LABELS) {
    if (!(key in caps)) continue;
    rows.push(describeOne(key, label, caps[key]));
  }
  for (const key of Object.keys(caps)) {
    if (known.has(key)) continue;
    rows.push(describeOne(key, `${key} (설명 미등록)`, caps[key], true));
  }
  return rows;
}

function describeOne(key, label, value, unknown = false) {
  if (typeof value === 'boolean') {
    return { key, label, kind: unknown ? 'unknown' : 'bool', allowed: value, text: value ? '가능' : '불가' };
  }
  if (key === 'comment_view_scope') {
    const text = COMMENT_VIEW_SCOPE_LABELS[value] || `알 수 없는 범위 (${String(value)})`;
    return { key, label, kind: 'scope', allowed: value !== 'none' && value != null, text };
  }
  return { key, label, kind: 'unknown', allowed: null, text: String(value) };
}

// 계정 목록 항목에서 화면 표시값을 뽑는다. 계약에 목록 필드가 명시되지 않아 /api/me 형식을 기준으로 방어적으로 읽는다.
export function normalizeAccount(a) {
  return {
    userId: a.user_id,
    name: a.display_name ?? a.name ?? '',
    email: a.email ?? '',
    org: a.org_label ?? (a.team && a.team.team_name) ?? a.team_name ?? '',
    role: a.role_label ?? a.role ?? '',
    isActive: a.is_active === true || a.is_active === 1,
  };
}

export function accountsFromResponse(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.accounts)) return data.accounts;
  return [];
}

// ---------- 날짜 (YYYY-MM-DD 문자열, 시간대 영향 없이 UTC 기준으로만 계산) ----------
// 주차 계산의 기준은 서버다. 아래 함수는 달력 그리드 배치와 날짜 선택 → 금요일 변환에만 쓴다.

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YM_RE = /^(\d{4})-(\d{2})$/;
export const WEEKDAYS_MON_FIRST = ['월', '화', '수', '목', '금', '토', '일'];

const pad = (n) => String(n).padStart(2, '0');

// 올바른 달력 날짜이면 UTC Date, 아니면 null
export function parseYmd(s) {
  const m = typeof s === 'string' ? YMD_RE.exec(s) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

export function isValidYmd(s) { return parseYmd(s) !== null; }

export function isValidMonth(s) {
  const m = typeof s === 'string' ? YM_RE.exec(s) : null;
  return !!m && +m[2] >= 1 && +m[2] <= 12;
}

export function toYmd(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function addDays(ymd, n) {
  const d = parseYmd(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return toYmd(d);
}

// 월요일=0 … 일요일=6
export function weekdayMonFirst(ymd) {
  return (parseYmd(ymd).getUTCDay() + 6) % 7;
}

// 주(월~일)의 금요일 = 그 주 월요일 + 4일. 토·일은 직전 금요일(PRD 주차 규칙과 같음)
export function fridayOfWeek(ymd) {
  return addDays(ymd, 4 - weekdayMonFirst(ymd));
}

export function monthOf(ymd) { return ymd.slice(0, 7); }

export function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${pad((idx % 12) + 1)}`;
}

export function monthTitle(month) {
  const [y, m] = month.split('-').map(Number);
  return `${y}년 ${m}월`;
}

// 월~일 기준 달력 그리드. [[{ date, inMonth, weekday }, ...7], ...] (4~6주)
export function monthGrid(month) {
  const first = `${month}-01`;
  const last = addDays(`${shiftMonth(month, 1)}-01`, -1);
  let cur = addDays(first, -weekdayMonFirst(first));
  const end = addDays(last, 6 - weekdayMonFirst(last));
  const weeks = [];
  while (cur <= end) {
    const week = [];
    for (let i = 0; i < 7; i++) {
      week.push({ date: cur, inMonth: monthOf(cur) === month, weekday: i });
      cur = addDays(cur, 1);
    }
    weeks.push(week);
  }
  return weeks;
}

// 2026-11-24 → "2026년 11월 24일(화)"
export function longDate(ymd) {
  const d = parseYmd(ymd);
  if (!d) return ymd;
  return `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WEEKDAYS_MON_FIRST[weekdayMonFirst(ymd)]})`;
}

// 일정 객체에서 표시 날짜 범위를 읽는다. 6단계 일정 필드가 확정되기 전이므로 방어적으로 읽는다.
export function eventDateRange(e) {
  const start = [e.start_date, e.date, typeof e.start === 'string' ? e.start.slice(0, 10) : null, e.occurrence_date]
    .find((v) => isValidYmd(v));
  if (!start) return null;
  const endCand = [e.end_date, typeof e.end === 'string' ? e.end.slice(0, 10) : null].find((v) => isValidYmd(v));
  const end = endCand && endCand >= start ? endCand : start;
  return { start, end };
}

// 주요 내용 최대 길이(문자 수, 코드 포인트 기준)
export const CONTENT_MAX = 300;
// 서버와 같은 기준: CRLF→LF, NFC 정규화 후 유니코드 코드 포인트 수(이모지 1개 = 1자)
export function charCount(s) { return [...String(s ?? '').replace(/\r\n/g, '\n').normalize('NFC')].length; }

// 업무명 최대 길이(앞뒤 공백 제거 후, 코드 포인트 기준)
export const TITLE_MAX = 100;

// KST ISO 문자열 "2026-11-24T15:40:00+09:00" → "2026-11-24 15:40". 형식이 다르면 원문 그대로.
export function formatKstDateTime(iso) {
  if (typeof iso !== 'string') return '';
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]}` : iso;
}

// 업무 입력값 화면 검사(서버 검증과 같은 기준의 기본 항목만). 오류가 없으면 빈 객체.
// 최종 검증은 서버가 하며, 서버 VALIDATION_ERROR의 fields가 오면 그대로 표시한다.
export function validateTaskInput({ group_name, title, content }) {
  const fields = {};
  if (!group_name) fields.group_name = '그룹구분을 선택해 주세요.';
  const t = (title || '').trim();
  if (!t) fields.title = '업무명을 입력해 주세요.';
  else if (/[\r\n]/.test(t)) fields.title = '업무명은 한 줄로 입력해 주세요.';
  else if (charCount(t) > TITLE_MAX) fields.title = `업무명은 ${TITLE_MAX}자 이하로 입력해 주세요. (현재 ${charCount(t)}자)`;
  const n = charCount((content || '').replace(/\r\n/g, '\n'));
  if (n > CONTENT_MAX) fields.content = `주요 내용은 ${CONTENT_MAX}자 이하로 입력해 주세요. (현재 ${n}자)`;
  return fields;
}

// 팀 현황 그룹 필터 값: 팀 그룹 중 하나면 그 값, 아니면 null(= 전체)
export const GROUP_ALL_LABEL = '전체';
export function resolveGroupFilter(value, groups) {
  return typeof value === 'string' && Array.isArray(groups) && groups.includes(value) ? value : null;
}
// 업무 목록에 그룹 필터 적용(null이면 전체)
export function filterTasksByGroup(items, group) {
  const list = Array.isArray(items) ? items : [];
  return group ? list.filter((t) => t && t.group_name === group) : list;
}

// 현재 사용자가 이 업무를 확정(저장)할 수 있는지 — 화면 힌트일 뿐이고 서버가 최종 판단한다.
// 서버가 can_confirm을 주면 그 값을, 없으면 원등록자 본인 + task_confirm_own 권한으로 대체 계산한다.
export function canConfirmTask(task, me) {
  if (task && typeof task.can_confirm === 'boolean') return task.can_confirm;
  const owner = task && task.created_by && task.created_by.user_id;
  return !!(me && owner != null && owner === me.user_id && me.capabilities && me.capabilities.task_confirm_own === true);
}

// 업무 상태 표시: 서버 status/status_label 기준. 모르는 상태는 서버 라벨 그대로 회색.
export function taskStatusView(t) {
  const status = t && t.status;
  const label = (t && t.status_label) || (status === 'confirmed' ? '확정' : status === 'draft' ? '작성중' : status || '');
  const tone = status === 'confirmed' ? 'confirmed' : status === 'draft' ? 'draft' : 'other';
  return { status, label, tone };
}

// ---------- 4단계: 실적 생성·이월·Drop (화면 힌트·표시용, 최종 판단은 서버) ----------

export const KIND_LABELS = { actual: '주간 실적', plan: '차주 계획' };
export const SOURCE_ACTION_LABELS = { to_actual: '실적 생성', carry: '이월' };

// 2026-11-20 → "11/20" (목록·링크의 짧은 보고일)
export function shortDate(ymd) {
  return isValidYmd(ymd) ? `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}` : String(ymd ?? '');
}

// 파생 대상(화면 계산, 서버 규칙 D4-02·D4-03과 같음). KST 날짜 문자열을 UTC 기준으로만 더해 연말도 정확하다.
// to_actual: plan(R) → actual(R+7) / carry: actual(R) → plan(R), plan(R) → plan(R+7). 대상이 없으면 null.
export function deriveTarget(task, action) {
  const r = task && task.report_date;
  if (!isValidYmd(r)) return null;
  if (action === 'to_actual') return task.kind === 'plan' ? { kind: 'actual', report_date: addDays(r, 7) } : null;
  if (action === 'carry') {
    if (task.kind === 'actual') return { kind: 'plan', report_date: r };
    if (task.kind === 'plan') return { kind: 'plan', report_date: addDays(r, 7) };
  }
  return null;
}

// "2026년 12월 4일(금) 보고 주간 실적"
export function reportTargetLabel(reportDate, kind) {
  return `${longDate(reportDate)} 보고 ${KIND_LABELS[kind] ?? ''}`.trim();
}

// 출처 배지 라벨: 서버 source_action_label 우선. 원본이 없으면 null.
export function sourceBadgeLabel(t) {
  if (!t || !t.source_action) return null;
  return t.source_action_label || SOURCE_ACTION_LABELS[t.source_action] || t.source_action;
}

// 상세 화면의 실적 생성 표시 상태. 서버 힌트 can_to_actual이 true가 아니면 버튼을 숨긴다.
// (G절: 상세의 이월 버튼은 없어졌고 can_carry는 쓰지 않는다.)
// existingToActual: 이미 만들어진(삭제되지 않은) 실적 생성 파생 항목(derived 목록에서 찾음).
export function deriveView(t) {
  const derived = t && Array.isArray(t.derived) ? t.derived : [];
  const find = (a) => derived.find((d) => d && d.action === a && d.task_id != null) || null;
  return {
    dropped: !!(t && t.is_dropped === true),
    showToActual: !!t && t.kind === 'plan',
    canToActual: !!t && t.can_to_actual === true,
    existingToActual: find('to_actual'),
    derived,
  };
}

// 차주 계획 작성 화면의 '이월할 전주 업무' 선택지 문구(G2).
// "업무명 (계획·회계)" / "업무명 (실적·자금)", 이미 이월된 후보는 뒤에 " (이미 이월됨)".
export const KIND_SHORT_LABELS = { actual: '실적', plan: '계획' };
export function carryCandidateLabel(c) {
  if (!c) return '';
  const kind = KIND_SHORT_LABELS[c.kind] ?? c.kind_label ?? '';
  const tag = [kind, c.group_name].filter(Boolean).join('·');
  const title = c.title ?? `업무 #${c.task_id}`;
  return `${title}${tag ? ` (${tag})` : ''}${c.existing_carry ? ' (이미 이월됨)' : ''}`;
}

// ---------- 5단계: 업무별 코멘트 (표시·입력 힌트, 조회 범위 필터와 최종 검증은 서버) ----------

export const COMMENT_MAX = 1000;

// 상세 화면의 범위 안내 한 줄. 계약 stage5 F절: 업무를 열람할 수 있는 모든 로그인 임직원이 그 업무의 코멘트 전체를
// 조회하므로 역할과 무관하게 같은 문구를 쓴다(인자는 하위 호환용으로만 받고 사용하지 않는다).
export const COMMENT_SCOPE_NOTE = '이 업무의 모든 코멘트가 표시됩니다.';
export function commentScopeNote(_scope) {
  return COMMENT_SCOPE_NOTE;
}

// 서버와 같은 기준(CRLF→LF, NFC, 앞뒤 공백 제거 후 코드 포인트 수)으로 입력을 검사한다. 정상이면 null.
export function validateCommentBody(s) {
  const t = String(s ?? '').replace(/\r\n/g, '\n').normalize('NFC').trim();
  if (!t) return '코멘트 내용을 입력해 주세요.';
  const n = [...t].length;
  if (n > COMMENT_MAX) return `코멘트는 ${COMMENT_MAX}자 이하로 입력해 주세요. (현재 ${n}자)`;
  return null;
}

// 수정 여부: 서버가 updated_at을 기록했으면 수정됨
export function commentEdited(c) {
  return !!(c && typeof c.updated_at === 'string' && c.updated_at);
}

// 등록일(YYYY-MM-DD): 서버 created_date 우선, 없으면 created_at 앞 10자리(KST 문자열)
export function commentDate(c) {
  if (!c) return '';
  if (isValidYmd(c.created_date)) return c.created_date;
  return typeof c.created_at === 'string' && isValidYmd(c.created_at.slice(0, 10)) ? c.created_at.slice(0, 10) : '';
}

// 409 DUPLICATE_DERIVED 본문의 기존 항목(error.existing). 없으면 null.
export function existingFromDuplicate(err) {
  const b = err && err.body;
  const e = b && b.error && b.error.existing;
  return e && typeof e === 'object' && e.task_id != null ? e : null;
}

// ---------- 6단계: 월간 일정·반복 회차 (표시·입력 힌트, 최종 검증과 회차 계산은 서버) ----------

export const EVENT_TITLE_MAX = 100;
export const EVENT_LOCATION_MAX = 100;
export const EVENT_DESCRIPTION_MAX = 1000;
export const ATTENDEE_NAME_MAX = 30;
export const ATTENDEES_MAX = 30;
export const RECURRENCE_COUNT_MAX = 500;
export const RECURRENCE_FREQ_LABELS = { none: '반복 없음', daily: '매일', weekly: '매주', monthly: '매월' };
export const RECURRENCE_END_LABELS = { never: '종료 없음', until: '종료일', count: '횟수' };

const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export function isValidHm(s) { return typeof s === 'string' && HM_RE.test(s); }

const nfcTrim = (s) => String(s ?? '').replace(/\r\n/g, '\n').normalize('NFC').trim();

// 참석자 입력(쉼표·줄바꿈 구분) → 이름 배열. 앞뒤 공백 제거, 빈 값 제거, 완전 중복 제거(첫 순서 유지). 서버 규칙(C6-05)과 같다.
export function parseAttendees(text) {
  const out = [];
  for (const part of String(text ?? '').replace(/\r\n/g, '\n').split(/[,\n]/)) {
    const name = part.normalize('NFC').trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

// "HH:MM"에 분을 더한다(같은 날 안에서, 23:59를 넘지 않음).
export function addMinutesHm(hm, minutes) {
  if (!isValidHm(hm)) return hm;
  const [h, m] = hm.split(':').map(Number);
  const t = Math.min(23 * 60 + 59, Math.max(0, h * 60 + m + minutes));
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

// 두 날짜 사이의 일수(b - a)
export function daysBetween(a, b) {
  const da = parseYmd(a); const db = parseYmd(b);
  if (!da || !db) return null;
  return Math.round((db - da) / 86400000);
}

// 일정·회차의 일시 문구. 종일/시간, 여러 날을 구분한다.
export function eventWhenText(e) {
  if (!e || !isValidYmd(e.start_date)) return '';
  const s = e.start_date;
  const end = isValidYmd(e.end_date) ? e.end_date : s;
  if (e.all_day) {
    if (end === s) return `${longDate(s)} 종일`;
    return `${longDate(s)} ~ ${longDate(end)} 종일 (${daysBetween(s, end) + 1}일)`;
  }
  const st = e.start_time ?? '';
  const et = e.end_time ?? '';
  if (end === s) return `${longDate(s)} ${st} ~ ${et}`;
  return `${longDate(s)} ${st} ~ ${longDate(end)} ${et}`;
}

// 등록·수정 화면의 반복 미리보기(안내용). 확정 문구는 서버 recurrence.label을 쓴다.
export function recurrencePreview({ freq, end_type, until, count }, startDate) {
  if (!freq || freq === 'none') return '반복 없음';
  let base = RECURRENCE_FREQ_LABELS[freq] ?? freq;
  let note = '';
  if (isValidYmd(startDate)) {
    if (freq === 'weekly') base = `매주 ${WEEKDAYS_MON_FIRST[weekdayMonFirst(startDate)]}요일`;
    if (freq === 'monthly') {
      const day = Number(startDate.slice(8));
      base = `매월 ${day}일`;
      if (day >= 29) note = ' (해당 날짜가 없는 달은 건너뜀)';
    }
  }
  let end = '종료 없음';
  if (end_type === 'until') end = isValidYmd(until) ? `${until}까지` : '종료일 미입력';
  if (end_type === 'count') end = count ? `${count}회` : '횟수 미입력';
  return `${base} · ${end}${note}`;
}

// 일정 입력값 화면 검사(서버 C6-05~07의 기본 항목만). 오류가 없으면 빈 객체. 키는 서버 fields 키와 같게 쓴다.
export function validateEventInput(v) {
  const f = {};
  const title = nfcTrim(v.title);
  if (!title) f.title = '제목을 입력해 주세요.';
  else if (/\n/.test(title)) f.title = '제목은 한 줄로 입력해 주세요.';
  else if ([...title].length > EVENT_TITLE_MAX) f.title = `제목은 ${EVENT_TITLE_MAX}자 이하로 입력해 주세요. (현재 ${[...title].length}자)`;
  const loc = nfcTrim(v.location);
  if (/\n/.test(loc)) f.location = '장소는 한 줄로 입력해 주세요.';
  else if ([...loc].length > EVENT_LOCATION_MAX) f.location = `장소는 ${EVENT_LOCATION_MAX}자 이하로 입력해 주세요. (현재 ${[...loc].length}자)`;
  const dn = charCount(v.description);
  if (dn > EVENT_DESCRIPTION_MAX) f.description = `설명은 ${EVENT_DESCRIPTION_MAX}자 이하로 입력해 주세요. (현재 ${dn}자)`;
  const att = Array.isArray(v.attendees) ? v.attendees : [];
  const longName = att.find((n) => [...n].length > ATTENDEE_NAME_MAX);
  if (longName) f.attendees = `참석자 이름은 한 명당 ${ATTENDEE_NAME_MAX}자 이하로 입력해 주세요. (${longName.slice(0, 10)}…)`;
  else if (att.length > ATTENDEES_MAX) f.attendees = `참석자는 최대 ${ATTENDEES_MAX}명까지 입력할 수 있습니다. (현재 ${att.length}명)`;

  if (!isValidYmd(v.start_date)) f.start_date = '시작 날짜를 입력해 주세요.';
  if (!isValidYmd(v.end_date)) f.end_date = '종료 날짜를 입력해 주세요.';
  if (!v.all_day) {
    if (!isValidHm(v.start_time)) f.start_time = '시작 시각을 입력해 주세요.';
    if (!isValidHm(v.end_time)) f.end_time = '종료 시각을 입력해 주세요.';
  }
  if (!f.start_date && !f.end_date && !f.start_time && !f.end_time) {
    const span = daysBetween(v.start_date, v.end_date);
    if (v.all_day) {
      if (span < 0) f.end = '종료 날짜는 시작 날짜와 같거나 뒤여야 합니다.';
      else if (span > 30) f.end = '일정 길이는 최대 31일입니다.';
    } else if (`${v.end_date} ${v.end_time}` <= `${v.start_date} ${v.start_time}`) {
      f.end = '종료 일시는 시작 일시보다 뒤여야 합니다.';
    } else if (span > 31 || (span === 31 && v.end_time > v.start_time)) {
      f.end = '일정 길이는 최대 31일입니다.';
    }
  }
  const r = v.recurrence;
  if (r && r.freq && r.freq !== 'none') {
    if (r.end_type === 'until') {
      if (!isValidYmd(r.until)) f.recurrence = '반복 종료일을 입력해 주세요.';
      else if (isValidYmd(v.start_date) && r.until < v.start_date) f.recurrence = '반복 종료일은 시작 날짜와 같거나 뒤여야 합니다.';
    } else if (r.end_type === 'count') {
      if (!Number.isInteger(r.count) || r.count < 1 || r.count > RECURRENCE_COUNT_MAX) f.recurrence = `반복 횟수는 1~${RECURRENCE_COUNT_MAX} 사이의 정수로 입력해 주세요.`;
    }
  }
  return f;
}

// 월 그리드 칸별 회차 배치(날짜는 문자열 계산, 시간대 변환 없음). 반환: Map(date → [{ e, first, starts }]) — first = 그 회차가 이달에 처음 표시되는 칸,
// starts = 회차 시작일 칸. 여러 날 회차는 겹치는 이달 칸마다 넣는다(서버 정렬 순서 유지).
export function placeOccurrences(events, month) {
  const cells = monthGrid(month).flat().filter((c) => c.inMonth).map((c) => c.date);
  const map = new Map();
  for (const e of Array.isArray(events) ? events : []) {
    const r = eventDateRange(e);
    if (!r) continue;
    // F5: 시간 일정의 종료 시각은 배타 — 익일 00:00에 끝나면 끝나는 날 칸에는 표시하지 않는다(종일 end_date는 포함).
    if (!e.all_day && e.end_time === '00:00' && r.end > r.start) r.end = addDays(r.end, -1);
    let first = true;
    for (const d of cells) {
      if (d < r.start || d > r.end) continue;
      if (!map.has(d)) map.set(d, []);
      map.get(d).push({ e, first, starts: d === r.start });
      first = false;
    }
  }
  return map;
}
