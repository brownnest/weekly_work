'use strict';
// 6단계: 회차 계산 순수 함수(server/recurrence.js)와 일정 입력 검증(server/events.js). docs/api_contract_stage6.md C6-05~C6-09, F절.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const rec = require('../server/recurrence');
const ev = require('../server/events');

const D = (s) => rec.parseDay(s);
const F = (days) => days.map(rec.formatDay);
const rule = (start, freq, o = {}) => ({
  start: D(start),
  freq,
  endType: o.until ? 'until' : o.count ? 'count' : 'never',
  until: o.until ? D(o.until) : null,
  count: o.count ?? null,
});
const between = (r, a, b) => F(rec.occurrencesBetween(r, D(a), D(b)));

describe('정수 달력 변환', () => {
  test('parseDay/formatDay 왕복, weeks.js와 같은 일수, 잘못된 날짜 null', () => {
    const weeks = require('../server/weeks');
    for (const s of ['1970-01-01', '2000-02-29', '2026-11-27', '2028-02-29', '2100-12-31', '9999-12-31']) {
      assert.equal(rec.formatDay(D(s)), s);
      assert.equal(D(s), weeks.parseDate(s), s);
    }
    for (const s of ['2026-02-29', '2100-02-29', '2026-13-01', '2026-04-31', '26-01-01', '2026-1-01', '', null, 20261127]) {
      assert.equal(rec.parseDay(s), null, String(s));
    }
    assert.equal(rec.weekdayOf(D('2026-11-27')), 5); // 금
    assert.equal(rec.weekdayOf(D('1970-01-01')), 4); // 목
  });
  test('윤년·월 일수', () => {
    assert.equal(rec.daysInMonth(2028, 2), 29);
    assert.equal(rec.daysInMonth(2100, 2), 28);
    assert.equal(rec.daysInMonth(2000, 2), 29);
    assert.equal(rec.daysInMonth(2026, 4), 30);
  });
  test('addYears: 5년 뒤 같은 월·일, 없으면 말일(F7)', () => {
    assert.equal(rec.formatDay(rec.addYears(D('2028-02-29'), 5)), '2033-02-28');
    assert.equal(rec.formatDay(rec.addYears(D('2026-11-27'), 5)), '2031-11-27');
    assert.equal(rec.formatDay(rec.addYears(D('2028-02-29'), 4)), '2032-02-29');
  });
  test('Date 로컬 시간대와 무관(TZ 변경해도 같은 결과)', () => {
    const { spawnSync } = require('node:child_process');
    const { childEnv } = require('./helpers');
    const code = "const r=require('./server/recurrence');process.stdout.write(JSON.stringify(r.occurrencesBetween({start:r.parseDay('2026-01-31'),freq:'monthly',endType:'never',until:null,count:null},r.parseDay('2026-01-01'),r.parseDay('2026-12-31')).map(r.formatDay)))";
    const outs = ['UTC', 'America/Los_Angeles', 'Asia/Seoul', 'Pacific/Kiritimati'].map((tz) => {
      const r = spawnSync(process.execPath, ['-e', code], { cwd: require('./helpers').ROOT, env: childEnv({ TZ: tz }), encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    });
    for (const o of outs) assert.equal(o, outs[0]);
    assert.deepEqual(JSON.parse(outs[0]), ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31', '2026-08-31', '2026-10-31', '2026-12-31']);
  });
});

describe('회차 계산(C6-08)', () => {
  test('none: 시작일 하나', () => {
    assert.deepEqual(between(rule('2026-11-27', 'none'), '2026-11-01', '2026-11-30'), ['2026-11-27']);
    assert.deepEqual(between(rule('2026-11-27', 'none'), '2026-12-01', '2026-12-31'), []);
  });
  test('daily: 범위 안 매일, 시작 전 없음, until 포함, count', () => {
    assert.deepEqual(between(rule('2026-11-29', 'daily'), '2026-11-01', '2026-12-02'), ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    assert.deepEqual(between(rule('2026-11-29', 'daily', { until: '2026-12-01' }), '2026-11-01', '2026-12-31'), ['2026-11-29', '2026-11-30', '2026-12-01']);
    assert.deepEqual(between(rule('2026-11-29', 'daily', { count: 2 }), '2026-11-01', '2026-12-31'), ['2026-11-29', '2026-11-30']);
  });
  test('weekly: 같은 요일, count·until', () => {
    const r = rule('2026-11-27', 'weekly');
    assert.deepEqual(between(r, '2026-12-01', '2026-12-31'), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
    assert.deepEqual(between(rule('2026-11-27', 'weekly', { count: 3 }), '2026-11-01', '2027-01-31'), ['2026-11-27', '2026-12-04', '2026-12-11']);
    assert.deepEqual(between(rule('2026-11-27', 'weekly', { until: '2026-12-11' }), '2026-12-01', '2026-12-31'), ['2026-12-04', '2026-12-11']);
    assert.deepEqual(between(rule('2026-11-27', 'weekly', { until: '2026-12-10' }), '2026-12-01', '2026-12-31'), ['2026-12-04']);
  });
  test('monthly 31일: 31일 없는 달 건너뜀', () => {
    const r = rule('2027-01-31', 'monthly');
    assert.deepEqual(between(r, '2027-01-01', '2027-12-31'), ['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31', '2027-08-31', '2027-10-31', '2027-12-31']);
    assert.deepEqual(between(r, '2027-02-01', '2027-02-28'), []);
    assert.deepEqual(between(r, '2027-04-01', '2027-04-30'), []);
  });
  test('monthly 30일·29일: 2월 건너뜀(29일은 윤년 2월 포함)', () => {
    assert.deepEqual(between(rule('2027-01-30', 'monthly'), '2027-01-01', '2027-04-30'), ['2027-01-30', '2027-03-30', '2027-04-30']);
    assert.deepEqual(between(rule('2027-01-29', 'monthly'), '2027-01-01', '2027-03-31'), ['2027-01-29', '2027-03-29']);
    assert.deepEqual(between(rule('2028-01-29', 'monthly'), '2028-01-01', '2028-03-31'), ['2028-01-29', '2028-02-29', '2028-03-29']);
    assert.deepEqual(between(rule('2028-01-30', 'monthly'), '2028-02-01', '2028-02-29'), []);
  });
  test('monthly count: 건너뛴 달은 세지 않음', () => {
    const r = rule('2027-01-31', 'monthly', { count: 3 });
    assert.deepEqual(between(r, '2027-01-01', '2028-12-31'), ['2027-01-31', '2027-03-31', '2027-05-31']);
    assert.equal(rec.isOccurrence(r, D('2027-05-31')), true);
    assert.equal(rec.isOccurrence(r, D('2027-07-31')), false);
    // 2028-01-29 매월 4회: 1/29, 2/29(윤년), 3/29, 4/29
    assert.deepEqual(between(rule('2028-01-29', 'monthly', { count: 4 }), '2028-01-01', '2028-12-31'), ['2028-01-29', '2028-02-29', '2028-03-29', '2028-04-29']);
  });
  test('monthly until 포함', () => {
    assert.deepEqual(between(rule('2027-01-31', 'monthly', { until: '2027-05-31' }), '2027-01-01', '2027-12-31'), ['2027-01-31', '2027-03-31', '2027-05-31']);
    assert.deepEqual(between(rule('2027-01-31', 'monthly', { until: '2027-05-30' }), '2027-01-01', '2027-12-31'), ['2027-01-31', '2027-03-31']);
  });
  test('종료 없음: 먼 미래 월도 그 월 회차만(산술 건너뛰기)', () => {
    assert.deepEqual(between(rule('2026-11-27', 'daily'), '9999-12-30', '9999-12-31'), ['9999-12-30', '9999-12-31']);
    assert.deepEqual(between(rule('2026-11-27', 'weekly'), '2526-01-01', '2526-01-15').length, 2);
    assert.deepEqual(between(rule('2027-01-31', 'monthly'), '9999-12-01', '9999-12-31'), ['9999-12-31']);
  });
  test('isOccurrence: 요일·일 불일치, 시작 전, until 이후, count 초과', () => {
    const w = rule('2026-11-27', 'weekly', { count: 2 });
    assert.equal(rec.isOccurrence(w, D('2026-12-04')), true);
    assert.equal(rec.isOccurrence(w, D('2026-12-11')), false);
    assert.equal(rec.isOccurrence(w, D('2026-12-03')), false);
    assert.equal(rec.isOccurrence(w, D('2026-11-20')), false);
    assert.equal(rec.isOccurrence(rule('2026-11-27', 'daily', { until: '2026-11-28' }), D('2026-11-29')), false);
    assert.equal(rec.isOccurrence(rule('2026-11-27', 'none'), D('2026-11-27')), true);
    assert.equal(rec.isOccurrence(rule('2026-11-27', 'none'), D('2026-11-28')), false);
    assert.equal(rec.isOccurrence(rule('2027-01-31', 'monthly'), D('2027-03-30')), false);
  });
  test('recurrenceLabel', () => {
    assert.equal(rec.recurrenceLabel(rule('2026-11-27', 'none')), '반복 없음');
    assert.equal(rec.recurrenceLabel(rule('2026-11-27', 'daily')), '매일 · 종료 없음');
    assert.equal(rec.recurrenceLabel(rule('2026-11-27', 'weekly', { count: 10 })), '매주 금요일 · 10회');
    assert.equal(rec.recurrenceLabel(rule('2027-01-31', 'monthly', { until: '2027-06-30' })), '매월 31일 · 2027-06-30까지 (해당 날짜가 없는 달은 건너뜀)');
    assert.equal(rec.recurrenceLabel(rule('2027-01-15', 'monthly')), '매월 15일 · 종료 없음');
  });
});

describe('일정 입력 검증(C6-05~07, F1·F2·F5·F7)', () => {
  const T = (o) => ev.checkTime({ all_day: false, start_date: '2026-11-27', start_time: '10:00', end_date: '2026-11-27', end_time: '11:00', ...o });
  test('시간: 종료 > 시작(날짜+시각 합쳐), 같으면 end, 23:00~익일 01:00 허용, 31일 상한', () => {
    assert.ok(T({}).value);
    assert.deepEqual(T({ end_time: '10:00' }).errors, { end: '종료 일시는 시작 일시보다 늦어야 합니다.' });
    assert.ok(T({ end_time: '09:00' }).errors.end);
    assert.ok(T({ start_time: '23:00', end_date: '2026-11-28', end_time: '01:00' }).value);
    assert.ok(T({ end_date: '2026-12-28', end_time: '10:00' }).value); // 정확히 31일
    assert.ok(T({ end_date: '2026-12-28', end_time: '10:01' }).errors.end);
    assert.ok(T({ start_time: '24:00' }).errors.start_time);
    assert.ok(T({ end_time: '9:00' }).errors.end_time);
    assert.ok(T({ start_time: null }).errors.start_time);
    assert.ok(T({ start_date: '2026-02-30' }).errors.start_date);
    assert.ok(T({ all_day: 'yes' }).errors.all_day);
    assert.ok(T({ all_day: undefined }).errors.all_day);
  });
  test('종일: 시각 무시(null), end ≥ start, end-start ≤ 30', () => {
    const A = (o) => T({ all_day: true, ...o });
    assert.deepEqual(A({}).value, { all_day: 1, start_date: '2026-11-27', start_time: null, end_date: '2026-11-27', end_time: null });
    assert.ok(A({ end_date: '2026-11-26' }).errors.end);
    assert.ok(A({ end_date: '2026-12-27' }).value);
    assert.ok(A({ end_date: '2026-12-28' }).errors.end);
  });
  test('반복 간격 상한(F2): 종일 0/6/27일, 시간 24/168/672시간', () => {
    const R = (freq, time) => ev.checkRecurrence({ freq, end_type: 'never' }, ev.checkTime(time).value);
    const allDay = (end) => ({ all_day: true, start_date: '2026-11-01', end_date: end });
    assert.ok(R('daily', allDay('2026-11-01')).value);
    assert.ok(R('daily', allDay('2026-11-02')).error);
    assert.ok(R('weekly', allDay('2026-11-07')).value);
    assert.ok(R('weekly', allDay('2026-11-08')).error);
    assert.ok(R('monthly', allDay('2026-11-28')).value);
    assert.ok(R('monthly', allDay('2026-11-29')).error);
    const timed = (end_date, end_time) => ({ all_day: false, start_date: '2026-11-01', start_time: '10:00', end_date, end_time });
    assert.ok(R('daily', timed('2026-11-02', '10:00')).value);
    assert.ok(R('daily', timed('2026-11-02', '10:01')).error);
    assert.ok(R('weekly', timed('2026-11-08', '10:00')).value);
    assert.ok(R('weekly', timed('2026-11-08', '10:01')).error);
    assert.ok(R('monthly', timed('2026-11-29', '10:00')).value);
    assert.ok(R('monthly', timed('2026-11-29', '10:01')).error);
  });
  test('반복: until ≥ 시작·5년 이내(말일 보정), count 1~500, 형식', () => {
    const t = ev.checkTime({ all_day: true, start_date: '2028-02-29', end_date: '2028-02-29' }).value;
    const R = (v) => ev.checkRecurrence(v, t);
    assert.deepEqual(R(undefined).value, { freq: 'none', end_type: 'never', until: null, count: null });
    assert.deepEqual(R({ freq: 'none', end_type: 'count', count: 3 }).value, { freq: 'none', end_type: 'never', until: null, count: null });
    assert.ok(R({ freq: 'monthly', end_type: 'until', until: '2033-02-28' }).value);
    assert.ok(R({ freq: 'monthly', end_type: 'until', until: '2033-03-01' }).error);
    assert.ok(R({ freq: 'monthly', end_type: 'until', until: '2028-02-28' }).error);
    assert.ok(R({ freq: 'monthly', end_type: 'until', until: null }).error);
    assert.deepEqual(R({ freq: 'weekly', end_type: 'count', count: 500, until: '2029-01-01' }).value, { freq: 'weekly', end_type: 'count', until: null, count: 500 });
    for (const c of [0, 501, 1.5, '3', null]) assert.ok(R({ freq: 'weekly', end_type: 'count', count: c }).error, String(c));
    assert.ok(R({ freq: 'yearly' }).error);
    assert.ok(R({ freq: 'daily', end_type: 'forever' }).error);
    assert.ok(R('daily').error);
    assert.ok(R([]).error);
  });
  test('제목·장소·설명·참석자', () => {
    assert.deepEqual(ev.checkTitle('  회의  '), { value: '회의' });
    assert.ok(ev.checkTitle(' ').error);
    assert.ok(ev.checkTitle('a\nb').error);
    assert.ok(ev.checkTitle('x'.repeat(101)).error);
    assert.ok(ev.checkTitle('😀'.repeat(100)).value);
    assert.deepEqual(ev.checkTitle('한'), { value: '한' });
    assert.deepEqual(ev.checkLocation(undefined), { value: '' });
    assert.ok(ev.checkLocation('a\r\nb').error);
    assert.ok(ev.checkLocation('x'.repeat(101)).error);
    assert.deepEqual(ev.checkDescription('첫줄\r\n둘째\t탭 '), { value: '첫줄\n둘째\t탭' });
    assert.ok(ev.checkDescription('벨\u0007').error);
    assert.ok(ev.checkDescription('x'.repeat(1001)).error);
    assert.ok(ev.checkDescription('x'.repeat(1000)).value);
    assert.deepEqual(ev.checkAttendees([' 홍길동 ', '', '김철수', '홍길동', '  ']), { value: ['홍길동', '김철수'] });
    assert.deepEqual(ev.checkAttendees(null), { value: [] });
    assert.ok(ev.checkAttendees('홍길동').error);
    assert.ok(ev.checkAttendees([1]).error);
    assert.ok(ev.checkAttendees(['a\nb']).error);
    assert.ok(ev.checkAttendees(['x'.repeat(31)]).error);
    assert.ok(ev.checkAttendees(Array.from({ length: 30 }, (_, i) => `p${i}`)).value);
    assert.ok(ev.checkAttendees(Array.from({ length: 31 }, (_, i) => `p${i}`)).error);
    assert.ok(ev.checkAttendees([...Array.from({ length: 30 }, (_, i) => `p${i}`), 'p0']).value); // 중복 제거 후 30
  });
  test('lastShownDate(F5): 시간 일정 익일 00:00 종료는 전날까지, 종일은 end 포함', () => {
    assert.equal(ev.lastShownDate({ all_day: 0, start_date: '2026-11-30', end_date: '2026-12-01', end_time: '00:00' }), '2026-11-30');
    assert.equal(ev.lastShownDate({ all_day: 0, start_date: '2026-11-30', end_date: '2026-12-01', end_time: '00:01' }), '2026-12-01');
    assert.equal(ev.lastShownDate({ all_day: 1, start_date: '2026-11-30', end_date: '2026-12-01', end_time: null }), '2026-12-01');
  });
});
