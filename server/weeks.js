'use strict';
// 보고 주차 계산(한국 시간). 순수 함수만 둔다. 시간대 라이브러리 없이 UTC+9 고정(DST 없음).
// 규칙(docs/api_contract_stage2.md B절):
// - 주는 월~일. 보고일 = 그 주 금요일. 실적 = 그 주 월~금, 계획 = 다음 주 월~금.
// - 기준일이 어느 요일이든 보고일 = 같은 주 월요일 + 4일(토·일은 직전 금요일, 월요일에 새 주차).
// 날짜는 내부적으로 "1970-01-01부터의 일수"(정수)로 다룬다.

const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 86400 * 1000;
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const MIN_YEAR = 1970;
const MAX_YEAR = 9999;

const pad2 = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' -> 일수. 형식·달력상 유효하지 않으면 null. */
function parseDate(s) {
  if (typeof s !== 'string') return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < MIN_YEAR || y > MAX_YEAR || mo < 1 || mo > 12 || d < 1) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms / DAY_MS;
}

/** 일수 -> { y, m, d, dow } (dow: 0=일 … 6=토) */
function parts(day) {
  const dt = new Date(day * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), dow: dt.getUTCDay() };
}

/** 일수 -> 'YYYY-MM-DD' */
function formatDate(day) {
  const p = parts(day);
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

/** 요일(0=일 … 6=토) */
function weekday(day) {
  return parts(day).dow;
}

/** 같은 주(월~일) 월요일 */
function mondayOf(day) {
  return day - ((weekday(day) + 6) % 7);
}

/** 기준 시각(Date 또는 ms)의 KST 날짜(일수) */
function kstDay(now) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
}

/** 기준 시각의 KST 날짜 'YYYY-MM-DD' */
function todayKst(now) {
  return formatDate(kstDay(now));
}

/** 기준일(일수)이 속한 주의 보고일(금요일, 일수) */
function reportDayFor(day) {
  return mondayOf(day) + 4;
}

/** 'MM/DD(요일)' — withYear면 'YYYY/MM/DD(요일)' */
function shortLabel(day, withYear) {
  const p = parts(day);
  return `${withYear ? `${p.y}/` : ''}${pad2(p.m)}/${pad2(p.d)}(${WEEKDAY_KO[p.dow]})`;
}

/** 범위 label. 시작·종료 연도가 다를 때만 양쪽 모두 연도 표기(예: 2026/12/28(월) ~ 2027/01/01(금)). */
function rangeLabel(start, end) {
  const withYear = parts(start).y !== parts(end).y;
  return `${shortLabel(start, withYear)} ~ ${shortLabel(end, withYear)}`;
}

function reportLabel(day) {
  const p = parts(day);
  return `${p.y}년 ${p.m}월 ${p.d}일(${WEEKDAY_KO[p.dow]}) 보고`;
}

/**
 * 보고일(금요일, 일수)과 오늘(KST, 일수)로 계약의 week 객체를 만든다.
 */
function buildWeek(reportDay, today) {
  if (weekday(reportDay) !== 5) throw new RangeError('reportDay must be a Friday');
  const aStart = reportDay - 4;
  const pStart = reportDay + 3;
  const pEnd = reportDay + 7;
  return {
    report_date: formatDate(reportDay),
    report_label: reportLabel(reportDay),
    today_kst: formatDate(today),
    is_current: reportDayFor(today) === reportDay,
    actual: { start: formatDate(aStart), end: formatDate(reportDay), label: rangeLabel(aStart, reportDay) },
    plan: { start: formatDate(pStart), end: formatDate(pEnd), label: rangeLabel(pStart, pEnd) },
    prev_report_date: formatDate(reportDay - 7),
    next_report_date: formatDate(reportDay + 7),
  };
}

/** 기준 시각의 기본 보고 주차 */
function currentWeek(now) {
  const today = kstDay(now);
  return buildWeek(reportDayFor(today), today);
}

/**
 * report_date 문자열 검증 후 week 객체.
 * 반환: { week } | { error: 'BAD_REQUEST' | 'INVALID_REPORT_DATE' }
 */
function weekForReportDate(reportDate, now) {
  const day = parseDate(reportDate);
  if (day === null) return { error: 'BAD_REQUEST' };
  if (weekday(day) !== 5) return { error: 'INVALID_REPORT_DATE' };
  return { week: buildWeek(day, kstDay(now)) };
}

/** 'YYYY-MM' -> { month, start, end } (start·end 'YYYY-MM-DD'). 형식 오류면 null. */
function monthRange(month) {
  if (typeof month !== 'string') return null;
  const m = MONTH_RE.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (y < MIN_YEAR || y > MAX_YEAR || mo < 1 || mo > 12) return null;
  const start = Date.UTC(y, mo - 1, 1) / DAY_MS;
  const end = Date.UTC(y, mo, 1) / DAY_MS - 1;
  return { month, start: formatDate(start), end: formatDate(end) };
}

/** 기준 시각의 KST 월 'YYYY-MM' */
function currentMonthKst(now) {
  return todayKst(now).slice(0, 7);
}

/**
 * FAKE_NOW 값 해석. 'YYYY-MM-DD'(그 날짜 KST 09:00으로 해석됨) 또는
 * 시간대가 있는 ISO 시각(예: 2026-11-27T09:00:00+09:00, ...Z). 시간대 없는 시각은 PC 시간대에 따라
 * 달라지므로 거부한다. 해석할 수 없으면 null.
 */
function parseFakeNow(value) {
  const re = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;
  if (typeof value !== 'string' || !re.test(value.trim())) return null;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? new Date(ms) : null;
}

module.exports = {
  KST_OFFSET_MS,
  parseDate,
  formatDate,
  weekday,
  mondayOf,
  kstDay,
  todayKst,
  reportDayFor,
  rangeLabel,
  reportLabel,
  buildWeek,
  currentWeek,
  weekForReportDate,
  monthRange,
  currentMonthKst,
  parseFakeNow,
};
