'use strict';
// 6단계: 반복 일정 회차 계산(순수 함수). docs/api_contract_stage6.md C6-07~C6-09·C6-13.
// - 날짜는 "1970-01-01부터의 일수"(정수)로만 다룬다. Date 객체·로컬 시간대를 쓰지 않는다(정수 달력 변환).
// - 모든 날짜·시각은 KST 로컬 값 그대로(시간대 변환 없음).
// - rule = { start: 일수, freq: 'none'|'daily'|'weekly'|'monthly', endType: 'never'|'until'|'count',
//            until: 일수|null, count: 정수|null }
//   회차는 시작일(occurrence_date) 일수로 나타낸다. 회차의 종료 = 회차 시작 + 원본 길이(호출 쪽에서 계산).

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
const MIN_YEAR = 1970;
const MAX_YEAR = 9999;
const pad2 = (n) => String(n).padStart(2, '0');

// ---- 정수 달력 변환 (proleptic Gregorian, H. Hinnant days_from_civil / civil_from_days) ----

function daysFromCivil(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12; // 3월 = 0
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z) {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function daysInMonth(y, m) {
  return m === 2 && isLeap(y) ? 29 : MONTH_DAYS[m - 1];
}

/** 요일 0=일 … 6=토 (1970-01-01 = 목요일) */
function weekdayOf(day) {
  return (((day + 4) % 7) + 7) % 7;
}

/** 'YYYY-MM-DD' -> 일수. 형식·달력상 유효하지 않으면 null. */
function parseDay(s) {
  if (typeof s !== 'string') return null;
  const mt = DATE_RE.exec(s);
  if (!mt) return null;
  const y = Number(mt[1]);
  const m = Number(mt[2]);
  const d = Number(mt[3]);
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return daysFromCivil(y, m, d);
}

/** 일수 -> 'YYYY-MM-DD' */
function formatDay(day) {
  const c = civilFromDays(day);
  return `${String(c.y).padStart(4, '0')}-${pad2(c.m)}-${pad2(c.d)}`;
}

/** 시작일 + n년(같은 월·일, 없는 날짜(2/29)는 그 달 말일) */
function addYears(day, n) {
  const c = civilFromDays(day);
  const y = c.y + n;
  return daysFromCivil(y, c.m, Math.min(c.d, daysInMonth(y, c.m)));
}

const monthIndex = (c) => c.y * 12 + (c.m - 1);

// ---- 회차 계산 ----

/**
 * 매월 규칙에서 월 순번 k(시작 월 = 0)의 회차 일수. 그 달에 해당 날짜가 없으면 null(건너뜀).
 */
function monthlyCandidate(startCivil, k) {
  const idx = monthIndex(startCivil) + k;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  if (startCivil.d > daysInMonth(y, m)) return null;
  return daysFromCivil(y, m, startCivil.d);
}

/** 종료 조건(until 상한)을 반영한 상한 일수 */
function upperBound(rule, to) {
  return rule.endType === 'until' && rule.until != null ? Math.min(to, rule.until) : to;
}

/**
 * [from, to](일수, 포함)에 시작하는 회차 시작일 목록(오름차순).
 * 종료 없음·until은 산술로 첫 후보로 건너뛴다(시작~범위 끝 전체를 만들지 않음).
 * count 종료의 매월은 최대 500회라 시작부터 순회한다(건너뛴 달은 세지 않음).
 * 개별 삭제(cancelled)·수정 예외는 반영하지 않는다(호출 쪽에서 적용 — cancelled도 count에 포함되므로 여기서 셈).
 */
function occurrencesBetween(rule, from, to) {
  const out = [];
  const start = rule.start;
  const hi = upperBound(rule, to);
  if (hi < start || hi < from) return out;
  const maxN = rule.endType === 'count' ? rule.count - 1 : Infinity;

  if (rule.freq === 'none') {
    if (start >= from && start <= hi) out.push(start);
    return out;
  }
  if (rule.freq === 'daily' || rule.freq === 'weekly') {
    const step = rule.freq === 'daily' ? 1 : 7;
    let n = from <= start ? 0 : Math.ceil((from - start) / step);
    for (; n <= maxN; n += 1) {
      const day = start + n * step;
      if (day > hi) break;
      out.push(day);
    }
    return out;
  }
  if (rule.freq === 'monthly') {
    const sc = civilFromDays(start);
    const lastK = monthIndex(civilFromDays(hi)) - monthIndex(sc);
    if (rule.endType === 'count') {
      let ordinal = 0;
      for (let k = 0; k <= lastK && ordinal <= maxN; k += 1) {
        const day = monthlyCandidate(sc, k);
        if (day === null) continue; // 해당 날짜가 없는 달은 건너뛰고 세지 않음
        ordinal += 1;
        if (day >= from && day <= hi) out.push(day);
      }
      return out;
    }
    const firstK = Math.max(0, monthIndex(civilFromDays(Math.max(from, start))) - monthIndex(sc));
    for (let k = firstK; k <= lastK; k += 1) {
      const day = monthlyCandidate(sc, k);
      if (day !== null && day >= from && day <= hi) out.push(day);
    }
    return out;
  }
  return out;
}

/** day가 규칙상 회차 시작일인지(예외 미반영). */
function isOccurrence(rule, day) {
  if (!Number.isInteger(day) || day < rule.start) return false;
  if (rule.endType === 'until' && rule.until != null && day > rule.until) return false;
  const limit = rule.endType === 'count' ? rule.count : Infinity;
  switch (rule.freq) {
    case 'none':
      return day === rule.start;
    case 'daily':
      return day - rule.start < limit;
    case 'weekly':
      return (day - rule.start) % 7 === 0 && (day - rule.start) / 7 < limit;
    case 'monthly': {
      const sc = civilFromDays(rule.start);
      const dc = civilFromDays(day);
      if (dc.d !== sc.d) return false;
      if (limit === Infinity) return true;
      // count: 시작 월부터 day의 달까지 실제 생성된 회차 수(건너뛴 달 제외)
      const lastK = monthIndex(dc) - monthIndex(sc);
      let ordinal = 0;
      for (let k = 0; k <= lastK; k += 1) {
        if (monthlyCandidate(sc, k) !== null) ordinal += 1;
        if (ordinal > limit) return false;
      }
      return ordinal <= limit;
    }
    default:
      return false;
  }
}

/** 반복 설명(한국어). 예: '매주 금요일 · 10회', '매월 31일 · 2027-06-30까지 (해당 날짜가 없는 달은 건너뜀)' */
function recurrenceLabel(rule) {
  if (!rule || rule.freq === 'none') return '반복 없음';
  let head;
  if (rule.freq === 'daily') head = '매일';
  else if (rule.freq === 'weekly') head = `매주 ${WEEKDAY_KO[weekdayOf(rule.start)]}요일`;
  else head = `매월 ${civilFromDays(rule.start).d}일`;
  let tail;
  if (rule.endType === 'until') tail = `${formatDay(rule.until)}까지`;
  else if (rule.endType === 'count') tail = `${rule.count}회`;
  else tail = '종료 없음';
  const skip = rule.freq === 'monthly' && civilFromDays(rule.start).d >= 29 ? ' (해당 날짜가 없는 달은 건너뜀)' : '';
  return `${head} · ${tail}${skip}`;
}

module.exports = {
  daysFromCivil,
  civilFromDays,
  daysInMonth,
  isLeap,
  weekdayOf,
  parseDay,
  formatDay,
  addYears,
  occurrencesBetween,
  isOccurrence,
  recurrenceLabel,
  WEEKDAY_KO,
};
