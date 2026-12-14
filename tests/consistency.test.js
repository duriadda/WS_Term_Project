// 처리 도중 오류: 여러 데이터를 바꾸는 작업 중간에 저장을 일부러 실패시켜, 일부만 반영되지 않는지 확인합니다.
// wrapRepo로 저장소 함수 하나를 "앞 단계는 이미 저장한 뒤 실패하는" 함수로 바꿉니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, approvedRental } from './helpers.js';

/** 지정한 저장소 함수가 조건을 만족할 때 예외를 던지게 합니다. 처음에는 꺼져 있습니다. */
function failing(method, when = () => true) {
  const control = { on: false };
  const wrapRepo = repo => {
    const original = repo[method].bind(repo);
    repo[method] = (...args) => {
      if (control.on && when(...args)) throw new Error(`테스트용 저장 실패: ${method}`);
      return original(...args);
    };
    return repo;
  };
  return { control, wrapRepo };
}

test('C01 수령 확인 중 장비 상태 저장이 실패하면 대여 상태·이력도 되돌아간다', async t => {
  const { control, wrapRepo } = failing('setEquipmentStatus');
  const f = await fixture(t, { wrapRepo });
  const id = await approvedRental(f, 'student1', { startDate: '2026-12-14', endDate: '2026-12-15' });
  const before = f.snapshot();

  control.on = true; // 대여 상태 변경 + CHECKOUT 이력 저장 "후" 장비 상태 저장에서 실패
  const res = await f.act('manager', id, 'checkout');
  assert.equal(res.status, 500);
  assert.equal(res.data.code, 'INTERNAL_ERROR');
  assert.deepEqual(f.snapshot(), before, '대여는 APPROVED, 장비는 AVAILABLE, 이력 추가 없음');

  control.on = false; // 원인을 해결하고 재시도하면 정상 처리된다
  assert.equal((await f.act('manager', id, 'checkout')).status, 200);
  assert.equal(f.rentalRow(id).status, 'RENTED');
  assert.equal(f.equipmentRow(2).status, 'RENTED');
});

test('C02 반납 처리 중 이력 저장이 실패하면 대여·장비 상태가 그대로 유지된다', async t => {
  const { control, wrapRepo } = failing('addHistory', ({ action }) => action === 'RETURN');
  const f = await fixture(t, { wrapRepo });
  const id = await approvedRental(f, 'student1', { startDate: '2026-12-14', endDate: '2026-12-15' });
  await f.act('manager', id, 'checkout');
  const before = f.snapshot();

  control.on = true;
  assert.equal((await f.act('manager', id, 'return')).status, 500);
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.rentalRow(id).status, 'RENTED');
  assert.equal(f.equipmentRow(2).status, 'RENTED');
});

test('C03 장비 비활성화 중 실패하면 이미 처리한 자동 거절도 모두 되돌아간다', async t => {
  const { control, wrapRepo } = failing('setEquipmentStatus');
  const f = await fixture(t, { wrapRepo });
  const a = (await f.apply('student1', { equipmentId: 3 })).data.id;
  const b = (await f.apply('student2', { equipmentId: 3, startDate: '2026-12-20', endDate: '2026-12-21' })).data.id;
  const before = f.snapshot();

  control.on = true; // 신청 2건 거절 + 이력 2건 저장 "후" 장비 상태 저장에서 실패
  assert.equal((await f.request('/api/equipment/3/deactivate', { token: f.tokens.manager, method: 'POST', body: {} })).status, 500);
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual([f.rentalRow(a).status, f.rentalRow(b).status], ['REQUESTED', 'REQUESTED']);
});

test('C04 신청 저장 후 이력 저장이 실패하면 신청 기록도 남지 않는다', async t => {
  const { control, wrapRepo } = failing('addHistory');
  const f = await fixture(t, { wrapRepo });
  control.on = true;
  assert.equal((await f.apply('student1')).status, 500);
  assert.equal(f.count('rentals'), 0);
  assert.equal(f.count('rental_history'), 0);
});

test('C05 잘못된 JSON 본문은 400이며 서버는 계속 동작한다', async t => {
  const f = await fixture(t);
  const res = await fetch(`${f.base}/api/rentals`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${f.tokens.student1}` }, body: '{"equipmentId": 2,'
  });
  assert.equal(res.status, 400);
  assert.equal((await f.request('/api/health')).status, 200);
});
