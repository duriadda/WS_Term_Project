// 회원가입·로그인·인증 검사
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

const newUser = { username: 'newbie_01', password: 'Abcd1234', name: '새학생' };

test('A01 회원가입 성공: 학생 역할로 생성되고 비밀번호는 해시로만 저장된다', async t => {
  const f = await fixture(t);
  const res = await f.request('/api/auth/signup', { method: 'POST', body: newUser });
  assert.equal(res.status, 201);
  assert.deepEqual({ username: res.data.username, role: res.data.role }, { username: 'newbie_01', role: 'STUDENT' });
  assert.equal(res.data.password_hash, undefined, '응답에 해시가 노출되면 안 됨');
  const row = f.db.prepare('SELECT * FROM users WHERE username = ?').get('newbie_01');
  assert.notEqual(row.password_hash, newUser.password);
  assert.match(row.password_hash, /^[0-9a-f]{128}$/);
  assert.match(row.salt, /^[0-9a-f]{32}$/);
  const login = await f.request('/api/auth/login', { method: 'POST', body: { username: 'newbie_01', password: 'Abcd1234' } });
  assert.equal(login.status, 200);
  assert.ok(login.data.accessToken);
});

test('A02 회원가입으로 담당자 역할을 요청하면 거절되고 계정이 만들어지지 않는다', async t => {
  const f = await fixture(t);
  const before = f.count('users');
  const res = await f.request('/api/auth/signup', { method: 'POST', body: { ...newUser, role: 'MANAGER' } });
  assert.equal(res.status, 400);
  assert.equal(f.count('users'), before);
});

test('A03 같은 아이디로 두 번 가입하면 두 번째는 409이고 계정은 하나만 남는다', async t => {
  const f = await fixture(t);
  const [a, b] = await Promise.all([
    f.request('/api/auth/signup', { method: 'POST', body: newUser }),
    f.request('/api/auth/signup', { method: 'POST', body: newUser })
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal(f.count('users', "username = 'newbie_01'"), 1);
  const again = await f.request('/api/auth/signup', { method: 'POST', body: { ...newUser, username: 'manager' } });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'USERNAME_TAKEN');
});

test('A04 형식이 잘못된 회원가입 입력은 400과 이유를 안내한다', async t => {
  const f = await fixture(t);
  for (const body of [
    { ...newUser, password: 'short1' },          // 8자 미만
    { ...newUser, password: 'onlyletters' },     // 숫자 없음
    { ...newUser, username: 'AB' },              // 형식 위반
    { ...newUser, name: '   ' },                 // 공백 이름
    { username: 'abcd' }                         // 필수값 누락
  ]) {
    const res = await f.request('/api/auth/signup', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.data.code, 'BAD_INPUT');
    assert.ok(res.data.message);
  }
  assert.equal(f.count('users'), 4);
});

test('A05 틀린 비밀번호와 없는 아이디는 같은 401 응답을 받는다', async t => {
  const f = await fixture(t);
  const wrong = await f.request('/api/auth/login', { method: 'POST', body: { username: 'student1', password: 'Wrong9999' } });
  const unknown = await f.request('/api/auth/login', { method: 'POST', body: { username: 'nobody', password: 'Wrong9999' } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.data, unknown.data);
});

test('A06 토큰이 없거나 변조되면 인증이 필요한 API는 401로 거절한다', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/rentals/mine')).status, 401);
  const tampered = f.tokens.student1.slice(0, -2) + (f.tokens.student1.endsWith('A') ? 'BB' : 'AA');
  const res = await f.request('/api/rentals/mine', { token: tampered });
  assert.equal(res.status, 401);
  assert.equal(res.data.code, 'INVALID_TOKEN');
  const ok = await f.request('/api/me', { token: f.tokens.student1 });
  assert.equal(ok.data.username, 'student1');
});
