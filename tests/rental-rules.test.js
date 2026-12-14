// 대여 업무 규칙: 정상 흐름, 권한 위반, 입력·상태 오류, 중복 요청, 경계값
// 기준일은 2026-12-14(KST)로 고정합니다. 장비 2 = 카메라, 장비 6 = 비활성 빔프로젝터
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, approvedRental } from './helpers.js';

// ---------------- 정상 흐름 ----------------

test('R01 정상 흐름: 신청 → 승인 → 수령 → 반납, 이력과 장비 상태가 함께 바뀐다', async t => {
  const f = await fixture(t);
  const created = await f.apply('student1');
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'REQUESTED');
  const id = created.data.id;

  // 새 요청으로 다시 조회해도(새로고침과 같음) 저장 결과가 보인다
  const mine = await f.request('/api/rentals/mine', { token: f.tokens.student1 });
  assert.deepEqual(mine.data.map(r => [r.id, r.status]), [[id, 'REQUESTED']]);

  assert.equal((await f.act('manager', id, 'approve')).data.status, 'APPROVED');
  f.setToday('2026-12-15');
  const out = await f.act('manager', id, 'checkout');
  assert.equal(out.data.status, 'RENTED');
  assert.equal(f.equipmentRow(2).status, 'RENTED');
  assert.ok(f.rentalRow(id).rented_at);

  const back = await f.act('manager', id, 'return');
  assert.equal(back.data.status, 'RETURNED');
  assert.equal(back.data.lateDays, 0);
  assert.equal(f.equipmentRow(2).status, 'AVAILABLE');
  assert.deepEqual(f.historyRows(id).map(h => h.action), ['REQUEST', 'APPROVE', 'CHECKOUT', 'RETURN']);
});

// ---------------- 입력 오류 ----------------

test('R02 필수값 누락·잘못된 날짜 형식은 400이며 아무것도 저장되지 않는다', async t => {
  const f = await fixture(t);
  const cases = [
    { equipmentId: 2, startDate: '2026-12-15', endDate: '2026-12-16' },                       // 목적 누락
    { equipmentId: 2, startDate: '2026-12-15', endDate: '2026-12-16', purpose: ' ' },          // 공백 목적
    { equipmentId: 2, startDate: '2027-02-30', endDate: '2027-03-01', purpose: '촬영' },       // 없는 날짜
    { equipmentId: 2, startDate: '20261215', endDate: '2026-12-16', purpose: '촬영' },         // 형식 위반
    { equipmentId: 'abc', startDate: '2026-12-15', endDate: '2026-12-16', purpose: '촬영' },   // ID 형식
    { equipmentId: 2, startDate: '2026-12-15', endDate: '2026-12-16', purpose: '촬영', status: 'APPROVED' } // 허용하지 않는 키
  ];
  for (const body of cases) {
    const res = await f.request('/api/rentals', { token: f.tokens.student1, method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(res.data.message);
  }
  assert.equal(f.count('rentals'), 0);
});

test('R03 기간 규칙: 과거 시작·역순·7일 초과·30일 이후 시작은 거절, 경계값은 허용', async t => {
  const f = await fixture(t);
  const expect = async (period, status, code) => {
    const res = await f.apply('student1', period);
    assert.equal(res.status, status, JSON.stringify([period, res.data]));
    if (code) assert.equal(res.data.code, code);
    return res;
  };
  await expect({ startDate: '2026-12-13', endDate: '2026-12-14' }, 400, 'INVALID_PERIOD');  // 어제 시작
  await expect({ startDate: '2026-12-16', endDate: '2026-12-15' }, 400, 'INVALID_PERIOD');  // 종료 < 시작
  await expect({ startDate: '2026-12-15', endDate: '2026-12-22' }, 400, 'PERIOD_TOO_LONG'); // 8일
  await expect({ startDate: '2027-01-14', endDate: '2027-01-14' }, 400, 'TOO_FAR_AHEAD');   // 31일 뒤
  assert.equal(f.count('rentals'), 0);
  await expect({ startDate: '2026-12-14', endDate: '2026-12-20' }, 201);                    // 오늘 시작 + 정확히 7일
  await expect({ equipmentId: 3, startDate: '2027-01-13', endDate: '2027-01-13' }, 201);    // 정확히 30일 뒤
});

test('R04 사용 중지된 장비와 없는 장비는 신청할 수 없다', async t => {
  const f = await fixture(t);
  const inactive = await f.apply('student1', { equipmentId: 6 });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.data.code, 'EQUIPMENT_INACTIVE');
  assert.equal((await f.apply('student1', { equipmentId: 999 })).status, 404);
  assert.equal(f.count('rentals'), 0);
});

// ---------------- 중복 요청과 한도 ----------------

test('R05 같은 신청을 연속 두 번 보내면 두 번째는 409이고 기록은 한 건만 남는다', async t => {
  const f = await fixture(t);
  const first = await f.apply('student1');
  const second = await f.apply('student1');
  assert.equal(first.status, 201);
  assert.equal(second.status, 409);
  assert.equal(second.data.code, 'DUPLICATE_REQUEST');
  assert.equal(f.count('rentals'), 1);
  assert.equal(f.count('rental_history'), 1);
});

test('R06 같은 신청을 동시에 보내도(두 탭) 하나만 저장된다', async t => {
  const f = await fixture(t);
  const results = await Promise.all([f.apply('student1'), f.apply('student1'), f.apply('student1')]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409, 409]);
  assert.equal(f.count('rentals'), 1);
});

test('R07 진행 중인 신청은 학생당 3건까지만 가능하다', async t => {
  const f = await fixture(t);
  for (const equipmentId of [1, 2, 3]) assert.equal((await f.apply('student1', { equipmentId })).status, 201);
  const fourth = await f.apply('student1', { equipmentId: 4 });
  assert.equal(fourth.status, 409);
  assert.equal(fourth.data.code, 'ACTIVE_LIMIT');
  // 하나를 취소하면 다시 신청할 수 있다
  await f.act('student1', 1, 'cancel');
  assert.equal((await f.apply('student1', { equipmentId: 4 })).status, 201);
});

// ---------------- 기간 겹침 ----------------

test('R08 같은 장비의 겹치는 두 신청은 하나만 승인되고, 거절된 쪽은 대기 상태를 유지한다', async t => {
  const f = await fixture(t);
  const a = (await f.apply('student1', { startDate: '2026-12-15', endDate: '2026-12-17' })).data.id;
  const b = (await f.apply('student2', { startDate: '2026-12-17', endDate: '2026-12-19' })).data.id; // 17일이 겹침
  assert.equal((await f.act('manager', a, 'approve')).status, 200);
  const res = await f.act('manager', b, 'approve');
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'PERIOD_CONFLICT');
  assert.equal(res.data.details.conflicts[0].id, a);
  assert.equal(f.rentalRow(b).status, 'REQUESTED');
  assert.deepEqual(f.historyRows(b).map(h => h.action), ['REQUEST']);
});

test('R09 기간이 맞닿기만 하면(종료 다음 날 시작) 둘 다 승인된다', async t => {
  const f = await fixture(t);
  const a = (await f.apply('student1', { startDate: '2026-12-15', endDate: '2026-12-17' })).data.id;
  const b = (await f.apply('student2', { startDate: '2026-12-18', endDate: '2026-12-19' })).data.id;
  assert.equal((await f.act('manager', a, 'approve')).status, 200);
  assert.equal((await f.act('manager', b, 'approve')).status, 200);
});

test('R10 이미 승인된 기간과 겹치는 새 신청은 신청 단계에서 안내하고 거절한다', async t => {
  const f = await fixture(t);
  await approvedRental(f, 'student1', { startDate: '2026-12-15', endDate: '2026-12-17' });
  const res = await f.apply('student2', { startDate: '2026-12-16', endDate: '2026-12-16' });
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'PERIOD_UNAVAILABLE');
  // 일정 API는 기간만 보여주고 신청자 정보는 노출하지 않는다
  const schedule = await f.request('/api/equipment/2/schedule');
  assert.deepEqual(schedule.data, [{ startDate: '2026-12-15', endDate: '2026-12-17', status: 'APPROVED' }]);
});

// ---------------- 권한 ----------------

test('R11 학생이 승인·수령·반납을 시도하면 403이고 데이터는 그대로다', async t => {
  const f = await fixture(t);
  const id = (await f.apply('student1')).data.id;
  const before = f.snapshot();
  for (const action of ['approve', 'checkout', 'return']) {
    const res = await f.act('student1', id, action);
    assert.equal(res.status, 403, action);
  }
  assert.equal((await f.act('student1', id, 'reject', { reason: '셀프 거절' })).status, 403);
  assert.deepEqual(f.snapshot(), before);
});

test('R12 다른 학생의 신청은 취소·조회할 수 없고, 담당자도 남의 신청을 취소할 수 없다', async t => {
  const f = await fixture(t);
  const id = (await f.apply('student1')).data.id;
  const before = f.snapshot();
  assert.equal((await f.act('student2', id, 'cancel')).status, 403);
  assert.equal((await f.act('manager', id, 'cancel')).status, 403);
  assert.equal((await f.request(`/api/rentals/${id}`, { token: f.tokens.student2 })).status, 403);
  assert.equal((await f.request(`/api/rentals/${id}/history`, { token: f.tokens.student2 })).status, 403);
  assert.equal((await f.request('/api/rentals', { token: f.tokens.student2 })).status, 403);
  assert.deepEqual(f.snapshot(), before);
});

test('R13 담당자는 대여 신청을 할 수 없다', async t => {
  const f = await fixture(t);
  assert.equal((await f.apply('manager')).status, 403);
  assert.equal(f.count('rentals'), 0);
});

// ---------------- 상태 규칙 ----------------

test('R14 취소한 신청은 승인할 수 없고 취소 상태가 유지된다', async t => {
  const f = await fixture(t);
  const id = (await f.apply('student1')).data.id;
  assert.equal((await f.act('student1', id, 'cancel')).data.status, 'CANCELLED');
  const res = await f.act('manager', id, 'approve');
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'INVALID_STATE');
  assert.match(res.data.message, /취소됨/);
  assert.equal(f.rentalRow(id).status, 'CANCELLED');
});

test('R15 승인된 신청은 시작일 전까지만 본인이 취소할 수 있다', async t => {
  const f = await fixture(t);
  const early = await approvedRental(f, 'student1', { startDate: '2026-12-16', endDate: '2026-12-17' });
  assert.equal((await f.act('student1', early, 'cancel')).data.status, 'CANCELLED');

  const late = await approvedRental(f, 'student2', { startDate: '2026-12-16', endDate: '2026-12-17' });
  f.setToday('2026-12-16'); // 시작일 당일
  const res = await f.act('student2', late, 'cancel');
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'CANCEL_TOO_LATE');
  assert.equal(f.rentalRow(late).status, 'APPROVED');
});

test('R16 거절은 대기 중인 신청에만, 사유를 입력해야 한다', async t => {
  const f = await fixture(t);
  const id = (await f.apply('student1')).data.id;
  assert.equal((await f.act('manager', id, 'reject', {})).status, 400);
  assert.equal((await f.act('manager', id, 'reject', { reason: ' ' })).status, 400);
  const ok = await f.act('manager', id, 'reject', { reason: '해당 기간 학과 행사 사용' });
  assert.equal(ok.data.status, 'REJECTED');
  assert.equal(f.historyRows(id).at(-1).reason, '해당 기간 학과 행사 사용');
  assert.equal((await f.act('manager', id, 'reject', { reason: '다시 거절' })).status, 409);
});

test('R17 수령 확인은 대여 기간 중에만 가능하고, 같은 건을 두 번 수령 처리할 수 없다', async t => {
  const f = await fixture(t);
  const id = await approvedRental(f, 'student1', { startDate: '2026-12-16', endDate: '2026-12-17' });
  const early = await f.act('manager', id, 'checkout');
  assert.equal(early.status, 409);
  assert.equal(early.data.code, 'NOT_STARTED');
  assert.equal(f.equipmentRow(2).status, 'AVAILABLE');

  f.setToday('2026-12-16');
  const results = await Promise.all([f.act('manager', id, 'checkout'), f.act('manager', id, 'checkout')]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(f.count('rental_history', `rental_id = ${id} AND action = 'CHECKOUT'`), 1);
});

test('R18 종료된 상태(반납 완료)에서는 어떤 변경도 할 수 없다', async t => {
  const f = await fixture(t);
  const id = await approvedRental(f, 'student1', { startDate: '2026-12-14', endDate: '2026-12-15' });
  await f.act('manager', id, 'checkout');
  await f.act('manager', id, 'return');
  const before = f.snapshot();
  for (const [who, action] of [['manager', 'approve'], ['manager', 'checkout'], ['manager', 'return'], ['student1', 'cancel']]) {
    const res = await f.act(who, id, action);
    assert.equal(res.status, 409, action);
  }
  assert.deepEqual(f.snapshot(), before);
});

// ---------------- 연체 ----------------

test('R19 반납 기한이 지나면 연체로 표시되고, 반납 전까지 새 신청이 막힌다', async t => {
  const f = await fixture(t);
  const id = await approvedRental(f, 'student1', { equipmentId: 1, startDate: '2026-12-14', endDate: '2026-12-15' });
  await f.act('manager', id, 'checkout');

  f.setToday('2026-12-18'); // 종료일 3일 뒤
  const mine = await f.request('/api/rentals/mine', { token: f.tokens.student1 });
  assert.deepEqual([mine.data[0].overdue, mine.data[0].lateDays], [true, 3]);
  const blocked = await f.apply('student1', { equipmentId: 2, startDate: '2026-12-19', endDate: '2026-12-20' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'OVERDUE_EXISTS');

  const back = await f.act('manager', id, 'return');
  assert.equal(back.data.lateDays, 3);
  assert.equal(f.historyRows(id).at(-1).reason, '연체 3일');
  assert.equal((await f.apply('student1', { equipmentId: 2, startDate: '2026-12-19', endDate: '2026-12-20' })).status, 201);
});

test('R20 이전 대여자가 반납하지 않으면 다음 대여자의 수령을 처리할 수 없다', async t => {
  const f = await fixture(t);
  const first = await approvedRental(f, 'student1', { startDate: '2026-12-14', endDate: '2026-12-15' });
  await f.act('manager', first, 'checkout');
  const second = await approvedRental(f, 'student2', { startDate: '2026-12-17', endDate: '2026-12-18' });
  f.setToday('2026-12-17'); // student1은 연체 중
  const res = await f.act('manager', second, 'checkout');
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'EQUIPMENT_NOT_RETURNED');
  assert.equal(f.rentalRow(second).status, 'APPROVED');
});

test('R21 기간이 지난 대기 신청은 승인할 수 없다', async t => {
  const f = await fixture(t);
  const id = (await f.apply('student1', { startDate: '2026-12-15', endDate: '2026-12-16' })).data.id;
  f.setToday('2026-12-17');
  const res = await f.act('manager', id, 'approve');
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'REQUEST_EXPIRED');
});

test('R22 없는 신청 ID와 잘못된 ID 형식은 각각 404·400', async t => {
  const f = await fixture(t);
  assert.equal((await f.act('manager', 999, 'approve')).status, 404);
  assert.equal((await f.act('manager', 'abc', 'approve')).status, 400);
  assert.equal((await f.act('manager', 0, 'approve')).status, 400);
});
