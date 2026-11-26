'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { capabilitiesFor, can, ROLES, ROLE_BY_SOURCE_LABEL } = require('../server/permissions');

test('비활성·알 수 없는 역할(other 포함)은 권한 없음', () => {
  assert.equal(can({ role: 'member', is_active: 0 }, 'task_view'), false);
  assert.equal(can({ role: 'admin', is_active: 1 }, 'task_view'), false);
  assert.equal(can({ role: 'other', is_active: 1 }, 'task_view'), false);
  assert.equal(capabilitiesFor(null).comment_view_scope, 'none');
});

test('역할은 member/leader/cfo 세 가지, 타 부서 없음(I-03)', () => {
  assert.deepEqual(Object.keys(ROLES), ['member', 'leader', 'cfo']);
  assert.deepEqual(ROLE_BY_SOURCE_LABEL, { 팀원: 'member', 팀장: 'leader', CFO: 'cfo' });
});

test('코멘트 조회 범위 값(I-08)', () => {
  const u = (role) => ({ role, is_active: 1 });
  assert.equal(capabilitiesFor(u('member')).comment_view_scope, 'all');
  assert.equal(capabilitiesFor(u('leader')).comment_view_scope, 'all');
  assert.equal(capabilitiesFor(u('cfo')).comment_view_scope, 'all');
});

test('권한표 핵심 구분', () => {
  const u = (role) => ({ role, is_active: 1 });
  assert.equal(can(u('cfo'), 'cfo_calendar_edit'), true);
  for (const r of ['member', 'leader']) {
    assert.equal(can(u(r), 'cfo_calendar_edit'), false);
    assert.equal(can(u(r), 'team_calendar_edit'), true);
    assert.equal(can(u(r), 'task_edit_all_teams'), true);
    assert.equal(can(u(r), 'task_confirm_own'), true);
  }
  assert.equal(can(u('cfo'), 'team_calendar_edit'), false);
  assert.equal(can(u('cfo'), 'task_edit_all_teams'), false);
  assert.equal(can(u('cfo'), 'task_confirm_own'), false);
  for (const r of ['member', 'leader', 'cfo']) {
    assert.equal(can(u(r), 'task_view'), true);
    assert.equal(can(u(r), 'comment_write'), true);
    assert.equal(can(u(r), 'comment_edit_own'), true);
    assert.equal(can(u(r), 'calendar_view'), true);
  }
});
