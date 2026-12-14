import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { openDb } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/app.js';

// 테스트마다 임시 폴더에 새 SQLite 파일을 만들고, 날짜를 고정한 서버를 임의 포트로 띄웁니다.
export const TEST_PASSWORD = 'Test1234';
export const START_DAY = '2026-12-14';

/** 'YYYY-MM-DD'를 한국 시간 정오의 Date로 바꿉니다. */
export const kstNoon = day => new Date(`${day}T03:00:00Z`);

export async function fixture(t, { today = START_DAY, wrapRepo } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rental-test-'));
  const path = join(dir, 'test.sqlite');
  const db = openDb(path);
  seed(db, { password: TEST_PASSWORD, demo: false });

  const clock = { now: kstNoon(today) };
  const server = createApp({ db, secret: randomBytes(48).toString('hex'), clock: () => clock.now, wrapRepo }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function request(path, { token, method = 'GET', body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await res.text();
    return { status: res.status, data: raw ? JSON.parse(raw) : null };
  }

  const login = async username =>
    (await request('/api/auth/login', { method: 'POST', body: { username, password: TEST_PASSWORD } })).data.accessToken;
  const tokens = {};
  for (const name of ['manager', 'student1', 'student2', 'student3']) tokens[name] = await login(name);

  return {
    db, base, request, tokens, login,
    setToday: day => { clock.now = kstNoon(day); },
    /** 학생 이름으로 대여 신청 */
    apply: (name, { equipmentId = 2, startDate = '2026-12-15', endDate = '2026-12-17', purpose = '수업 과제 촬영' } = {}) =>
      request('/api/rentals', { token: tokens[name], method: 'POST', body: { equipmentId, startDate, endDate, purpose } }),
    /** 행동 API 호출 (approve·cancel·checkout·return·reject) */
    act: (name, id, action, body = {}) => request(`/api/rentals/${id}/${action}`, { token: tokens[name], method: 'POST', body }),
    rentalRow: id => db.prepare('SELECT * FROM rentals WHERE id = ?').get(id),
    equipmentRow: id => db.prepare('SELECT * FROM equipment WHERE id = ?').get(id),
    historyRows: id => db.prepare('SELECT action, from_status, to_status, reason FROM rental_history WHERE rental_id = ? ORDER BY id').all(id),
    count: (table, where = '1=1') => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n,
    snapshot: () => ({
      rentals: db.prepare('SELECT * FROM rentals ORDER BY id').all(),
      equipment: db.prepare('SELECT * FROM equipment ORDER BY id').all(),
      history: db.prepare('SELECT * FROM rental_history ORDER BY id').all()
    })
  };
}

/** 신청 → 승인까지 진행한 대여 ID를 돌려줍니다. */
export async function approvedRental(f, name = 'student1', period = {}) {
  const created = await f.apply(name, period);
  if (created.status !== 201) throw new Error('신청 실패: ' + JSON.stringify(created.data));
  const approved = await f.act('manager', created.data.id, 'approve');
  if (approved.status !== 200) throw new Error('승인 실패: ' + JSON.stringify(approved.data));
  return created.data.id;
}
