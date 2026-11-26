'use strict';
// 주차 계산(server/weeks.js) 단위 테스트. 시각은 모두 명시적 시간대로 주므로 OS 시간대와 무관하다.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const w = require('../server/weeks');

/** KST 날짜 'YYYY-MM-DD'의 hh:mm 시각 */
const kst = (date, time = '12:00:00') => new Date(`${date}T${time}+09:00`);
const reportFor = (date, time) => w.currentWeek(kst(date, time)).report_date;

describe('W01 기본 예시', () => {
  test('2026-11-27 보고 → 실적 11/23~11/27, 계획 11/30~12/04', () => {
    const { week } = w.weekForReportDate('2026-11-27', kst('2026-11-24'));
    assert.deepEqual(week, {
      report_date: '2026-11-27',
      report_label: '2026년 11월 27일(금) 보고',
      today_kst: '2026-11-24',
      is_current: true,
      actual: { start: '2026-11-23', end: '2026-11-27', label: '11/23(월) ~ 11/27(금)' },
      plan: { start: '2026-11-30', end: '2026-12-04', label: '11/30(월) ~ 12/04(금)' },
      prev_report_date: '2026-11-20',
      next_report_date: '2026-12-04',
    });
    assert.deepEqual(w.currentWeek(kst('2026-11-24')), week);
  });
});

describe('기본 주차(오늘 KST 기준)', () => {
  const days = [
    ['2026-11-23', '월'],
    ['2026-11-24', '화'],
    ['2026-11-25', '수'],
    ['2026-11-26', '목'],
    ['2026-11-27', '금'],
    ['2026-11-28', '토'],
    ['2026-11-29', '일'],
  ];
  for (const [d, dow] of days) {
    test(`${d}(${dow}) → 2026-11-27 보고`, () => {
      assert.equal(reportFor(d, '00:00:00'), '2026-11-27');
      assert.equal(reportFor(d, '23:59:59'), '2026-11-27');
      const cw = w.currentWeek(kst(d));
      assert.equal(cw.today_kst, d);
      assert.equal(cw.is_current, true);
    });
  }

  test('토·일은 직전 금요일 보고', () => {
    assert.equal(reportFor('2026-12-05'), '2026-12-04');
    assert.equal(reportFor('2026-12-06'), '2026-12-04');
  });

  test('월요일 00:00 KST에 새 주차로 전환(UTC 기준 일요일 15:00)', () => {
    assert.equal(w.currentWeek(new Date('2026-11-29T14:59:59.999Z')).report_date, '2026-11-27');
    assert.equal(w.currentWeek(new Date('2026-11-29T15:00:00.000Z')).report_date, '2026-12-04');
    assert.equal(w.currentWeek(new Date('2026-11-29T15:00:00.000Z')).today_kst, '2026-11-30');
  });

  test('UTC로는 전날이어도 KST 날짜 기준(금 08:59 KST = 목 23:59 UTC)', () => {
    assert.equal(w.todayKst(new Date('2026-11-26T23:59:00Z')), '2026-11-27');
    assert.equal(w.todayKst(new Date('2026-11-26T14:59:59Z')), '2026-11-26');
  });
});

describe('연말 경계', () => {
  const cases = [
    ['2026-12-28', '2027-01-01'],
    ['2026-12-29', '2027-01-01'],
    ['2026-12-30', '2027-01-01'],
    ['2026-12-31', '2027-01-01'],
    ['2027-01-01', '2027-01-01'],
    ['2027-01-02', '2027-01-01'],
    ['2027-01-03', '2027-01-01'],
    ['2027-01-04', '2027-01-08'],
  ];
  for (const [d, r] of cases) {
    test(`${d} → ${r} 보고`, () => assert.equal(reportFor(d), r));
  }

  test('2027-01-01 보고: 연도가 다른 범위는 양쪽에 연도 표기', () => {
    const cw = w.currentWeek(kst('2026-12-31'));
    assert.equal(cw.report_label, '2027년 1월 1일(금) 보고');
    assert.deepEqual(cw.actual, { start: '2026-12-28', end: '2027-01-01', label: '2026/12/28(월) ~ 2027/01/01(금)' });
    assert.deepEqual(cw.plan, { start: '2027-01-04', end: '2027-01-08', label: '01/04(월) ~ 01/08(금)' });
    assert.equal(cw.prev_report_date, '2026-12-25');
    assert.equal(cw.next_report_date, '2027-01-08');
  });

  test('계획 범위가 해를 넘는 경우(2026-12-25 보고)', () => {
    const { week } = w.weekForReportDate('2026-12-25', kst('2026-11-24'));
    assert.equal(week.actual.label, '12/21(월) ~ 12/25(금)');
    assert.deepEqual(week.plan, { start: '2026-12-28', end: '2027-01-01', label: '2026/12/28(월) ~ 2027/01/01(금)' });
    assert.equal(week.is_current, false);
  });
});

describe('윤년', () => {
  test('2028-02-29(화)가 포함된 주 → 2028-03-03 보고', () => {
    const cw = w.currentWeek(kst('2028-02-29'));
    assert.equal(cw.today_kst, '2028-02-29');
    assert.equal(cw.report_date, '2028-03-03');
    assert.deepEqual(cw.actual, { start: '2028-02-28', end: '2028-03-03', label: '02/28(월) ~ 03/03(금)' });
    assert.deepEqual(cw.plan, { start: '2028-03-06', end: '2028-03-10', label: '03/06(월) ~ 03/10(금)' });
    assert.equal(cw.prev_report_date, '2028-02-25');
  });

  test('2028-02-25 보고 다음은 2028-03-03, 윤년 아닌 2027-02-29는 날짜 오류', () => {
    assert.equal(w.weekForReportDate('2028-02-25', kst('2028-02-29')).week.next_report_date, '2028-03-03');
    assert.equal(w.weekForReportDate('2028-02-25', kst('2028-02-29')).week.plan.label, '02/28(월) ~ 03/03(금)');
    assert.deepEqual(w.weekForReportDate('2027-02-29', kst('2027-01-01')), { error: 'BAD_REQUEST' });
  });
});

describe('report_date 검증', () => {
  test('금요일이 아니면 INVALID_REPORT_DATE', () => {
    for (const d of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-28', '2026-11-29']) {
      assert.deepEqual(w.weekForReportDate(d, kst('2026-11-24')), { error: 'INVALID_REPORT_DATE' }, d);
    }
  });

  test('형식 오류·없는 날짜는 BAD_REQUEST', () => {
    for (const d of ['', '2026-11-7', '2026/11/27', '20261127', '2026-11-27T00:00', ' 2026-11-27', '2026-02-30', '2026-13-04', '2026-00-02', 'abcd-ef-gh', null, undefined, 20261127]) {
      assert.deepEqual(w.weekForReportDate(d, kst('2026-11-24')), { error: 'BAD_REQUEST' }, String(d));
    }
  });

  test('prev/next는 7일 전후 금요일이며 그 주차로 다시 조회 가능', () => {
    const now = kst('2026-11-24');
    const cur = w.weekForReportDate('2026-11-27', now).week;
    const prev = w.weekForReportDate(cur.prev_report_date, now).week;
    const next = w.weekForReportDate(cur.next_report_date, now).week;
    assert.equal(prev.report_date, '2026-11-20');
    assert.equal(prev.next_report_date, '2026-11-27');
    assert.equal(prev.is_current, false);
    assert.equal(next.report_date, '2026-12-04');
    assert.equal(next.prev_report_date, '2026-11-27');
    assert.deepEqual(next.actual, cur.plan);
  });
});

describe('월 범위·FAKE_NOW 해석', () => {
  test('monthRange', () => {
    assert.deepEqual(w.monthRange('2026-11'), { month: '2026-11', start: '2026-11-01', end: '2026-11-30' });
    assert.deepEqual(w.monthRange('2028-02'), { month: '2028-02', start: '2028-02-01', end: '2028-02-29' });
    assert.deepEqual(w.monthRange('2026-12'), { month: '2026-12', start: '2026-12-01', end: '2026-12-31' });
    for (const m of ['2026-13', '2026-00', '2026-1', '202611', '2026-11-01', '', null]) assert.equal(w.monthRange(m), null, String(m));
  });

  test('parseFakeNow: 시간대 있는 ISO 또는 날짜만, 시간대 없는 시각은 거부', () => {
    assert.equal(w.parseFakeNow('2026-11-28T10:00:00+09:00').toISOString(), '2026-11-28T01:00:00.000Z');
    assert.equal(w.parseFakeNow('2026-11-28T01:00:00Z').toISOString(), '2026-11-28T01:00:00.000Z');
    assert.equal(w.todayKst(w.parseFakeNow('2026-11-28')), '2026-11-28');
    for (const v of ['2026-11-28T10:00:00', 'tomorrow', '', '2026-13-01T00:00:00Z', undefined]) assert.equal(w.parseFakeNow(v), null, String(v));
  });
});
