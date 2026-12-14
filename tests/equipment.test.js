// 장비 관리: CRUD, 권한, 삭제 대신 비활성화 규칙
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, approvedRental } from './helpers.js';

const tablet = { name: '태블릿 (iPad Air)', category: '태블릿', serialNo: 'tab-001', description: '애플펜슬 포함' };

test('E01 담당자는 장비를 등록·수정할 수 있고, 새로고침 후에도 목록에 남는다', async t => {
  const f = await fixture(t);
  const created = await f.request('/api/equipment', { token: f.tokens.manager, method: 'POST', body: tablet });
  assert.equal(created.status, 201);
  assert.equal(created.data.serialNo, 'TAB-001', '자산 번호는 대문자로 저장');
  assert.equal(created.data.status, 'AVAILABLE');

  const updated = await f.request(`/api/equipment/${created.data.id}`, { token: f.tokens.manager, method: 'PATCH', body: { description: '펜슬·케이스 포함' } });
  assert.equal(updated.data.description, '펜슬·케이스 포함');
  assert.equal(updated.data.name, tablet.name);

  const list = await f.request('/api/equipment');
  assert.ok(list.data.some(e => e.id === created.data.id && e.description === '펜슬·케이스 포함'));
});

test('E02 학생은 장비를 등록·수정·삭제할 수 없다', async t => {
  const f = await fixture(t);
  const before = f.snapshot();
  assert.equal((await f.request('/api/equipment', { token: f.tokens.student1, method: 'POST', body: tablet })).status, 403);
  assert.equal((await f.request('/api/equipment/1', { token: f.tokens.student1, method: 'PATCH', body: { name: '해킹' } })).status, 403);
  assert.equal((await f.request('/api/equipment/1', { token: f.tokens.student1, method: 'DELETE' })).status, 403);
  assert.equal((await f.request('/api/equipment/1/deactivate', { token: f.tokens.student1, method: 'POST', body: {} })).status, 403);
  assert.equal((await f.request('/api/equipment', { method: 'POST', body: tablet })).status, 401);
  assert.deepEqual(f.snapshot(), before);
});

test('E03 자산 번호가 중복되면 등록·수정 모두 409', async t => {
  const f = await fixture(t);
  const dup = await f.request('/api/equipment', { token: f.tokens.manager, method: 'POST', body: { ...tablet, serialNo: 'cam-001' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'SERIAL_TAKEN');
  const upd = await f.request('/api/equipment/1', { token: f.tokens.manager, method: 'PATCH', body: { serialNo: 'CAM-001' } });
  assert.equal(upd.status, 409);
  assert.equal(f.equipmentRow(1).serial_no, 'LAPTOP-001');
});

test('E04 대여 기록이 없는 장비는 삭제되고, 기록이 있으면 409와 함께 비활성화를 안내한다', async t => {
  const f = await fixture(t);
  const del = await f.request('/api/equipment/4', { token: f.tokens.manager, method: 'DELETE' });
  assert.equal(del.status, 204);
  assert.equal((await f.request('/api/equipment/4')).status, 404);

  const id = (await f.apply('student1', { equipmentId: 3 })).data.id;
  await f.act('student1', id, 'cancel'); // 취소된 기록도 이력이다
  const blocked = await f.request('/api/equipment/3', { token: f.tokens.manager, method: 'DELETE' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'HAS_RENTAL_HISTORY');
  assert.match(blocked.data.message, /비활성화/);
  assert.ok(f.equipmentRow(3));
});

test('E05 비활성화하면 대기 중 신청이 사유와 함께 자동 거절된다', async t => {
  const f = await fixture(t);
  const a = (await f.apply('student1', { equipmentId: 3 })).data.id;
  const b = (await f.apply('student2', { equipmentId: 3, startDate: '2026-12-20', endDate: '2026-12-21' })).data.id;
  const res = await f.request('/api/equipment/3/deactivate', { token: f.tokens.manager, method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.data.equipment.status, 'INACTIVE');
  assert.deepEqual(res.data.autoRejected, [a, b]);
  for (const id of [a, b]) {
    assert.equal(f.rentalRow(id).status, 'REJECTED');
    assert.equal(f.historyRows(id).at(-1).reason, '장비 사용 중지로 자동 거절');
  }
  // 재활성화 후 다시 신청 가능
  assert.equal((await f.request('/api/equipment/3/activate', { token: f.tokens.manager, method: 'POST', body: {} })).data.status, 'AVAILABLE');
  assert.equal((await f.apply('student3', { equipmentId: 3 })).status, 201);
});

test('E06 승인·대여 중인 신청이 있는 장비는 비활성화할 수 없다', async t => {
  const f = await fixture(t);
  await approvedRental(f, 'student1', { equipmentId: 3 });
  const pending = (await f.apply('student2', { equipmentId: 3, startDate: '2026-12-20', endDate: '2026-12-21' })).data.id;
  const before = f.snapshot();
  const res = await f.request('/api/equipment/3/deactivate', { token: f.tokens.manager, method: 'POST', body: {} });
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'HAS_ACTIVE_RENTALS');
  assert.deepEqual(f.snapshot(), before, '대기 신청도 거절되지 않아야 함');
  assert.equal(f.rentalRow(pending).status, 'REQUESTED');
});

test('E07 장비 입력값 검사: 필수값 누락·형식 오류는 400', async t => {
  const f = await fixture(t);
  for (const body of [{ ...tablet, name: '' }, { ...tablet, serialNo: '한글번호' }, { category: '분류' }, { ...tablet, extra: 1 }]) {
    const res = await f.request('/api/equipment', { token: f.tokens.manager, method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await f.request('/api/equipment/1', { token: f.tokens.manager, method: 'PATCH', body: {} })).status, 400);
  assert.equal(f.count('equipment'), 6);
});
