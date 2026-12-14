// 동시 승인: 서버 프로세스 두 개가 같은 DB 파일로, 기간이 겹치는 두 신청을 동시에 승인합니다.
// 한 프로세스 안의 동기 코드는 원래 순서대로 실행되므로, 프로세스를 나눠야 "검사 후 저장 사이의 경쟁"을 재현할 수 있습니다.
// 반복 성공이 정확성의 증명은 아닙니다. 보호 방식(BEGIN IMMEDIATE로 검사·저장을 한 잠금 안에서 실행)을 보고서에 함께 설명합니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { seed } from '../src/seed.js';
import { TEST_PASSWORD, START_DAY } from './helpers.js';

test('X01 서버 두 개가 겹치는 두 신청을 동시에 승인해도 하나만 승인된다', { timeout: 60_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rental-race-'));
  const path = join(dir, 'shared.sqlite');
  const secret = randomBytes(48).toString('hex');
  const db = openDb(path);
  seed(db, { password: TEST_PASSWORD });
  const children = [];
  t.after(async () => {
    for (const p of children) if (p.exitCode === null) { p.send('stop'); await new Promise(r => p.once('exit', r)); }
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const worker = () => new Promise((resolve, reject) => {
    const p = fork(fileURLToPath(new URL('./server-worker.js', import.meta.url)), [path, secret, START_DAY], { silent: true });
    children.push(p);
    p.once('message', m => resolve(`http://127.0.0.1:${m.port}`));
    p.once('error', reject);
    p.once('exit', code => reject(new Error('서버 종료 ' + code)));
  });
  const [a, b] = await Promise.all([worker(), worker()]);
  const post = async (base, path, token, body = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const token = (await post(a, '/api/auth/login', null, { username: 'manager', password: TEST_PASSWORD })).data.accessToken;

  const insert = db.prepare("INSERT INTO rentals (equipment_id, user_id, start_date, end_date, purpose, status) VALUES (2, ?, ?, ?, '동시성 테스트', 'REQUESTED')");
  for (let i = 0; i < 20; i++) {
    db.exec('DELETE FROM rental_history; DELETE FROM rentals');
    const x = Number(insert.run(2, '2026-12-15', '2026-12-17').lastInsertRowid);
    const y = Number(insert.run(3, '2026-12-16', '2026-12-18').lastInsertRowid);
    const results = await Promise.all([post(a, `/api/rentals/${x}/approve`, token), post(b, `/api/rentals/${y}/approve`, token)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], JSON.stringify(results));
    assert.equal(results.find(r => r.status === 409).data.code, 'PERIOD_CONFLICT');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM rentals WHERE status = 'APPROVED'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM rental_history WHERE action = 'APPROVE'").get().n, 1);
  }
});
