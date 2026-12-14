// DB 내용을 읽기 전용으로 출력합니다. 화면에서 한 작업이 테이블에 어떻게 저장됐는지 확인할 때 사용합니다.
// 사용법: npm run db:show            → 장비·대여 전체와 최근 이력 10건
//        npm run db:show -- 1 2      → 대여 #1, #2와 그 이력만
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { defaultDbPath } from '../src/db.js';

const path = process.env.DB_PATH || defaultDbPath;
if (!existsSync(path)) { console.error(`DB 파일이 없습니다: ${path}`); process.exit(1); }
const db = new DatabaseSync(path, { readOnly: true });
const ids = process.argv.slice(2).map(Number).filter(Number.isInteger);
const where = ids.length ? `WHERE id IN (${ids.join(',')})` : '';
const hWhere = ids.length ? `WHERE rental_id IN (${ids.join(',')})` : '';

console.log('\n[equipment]');
console.table(db.prepare('SELECT id, name, status FROM equipment ORDER BY id').all());
console.log('[rentals]');
console.table(db.prepare(`SELECT id, equipment_id, user_id, start_date, end_date, status, rented_at, returned_at FROM rentals ${where} ORDER BY id`).all());
console.log(ids.length ? '[rental_history]' : '[rental_history] 최근 10건');
console.table(db.prepare(`SELECT * FROM (SELECT id, rental_id, actor_id, action, from_status, to_status, reason, created_at
  FROM rental_history ${hWhere} ORDER BY id DESC ${ids.length ? '' : 'LIMIT 10'}) ORDER BY id`).all());
db.close();
