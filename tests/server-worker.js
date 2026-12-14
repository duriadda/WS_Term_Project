// 동시성 테스트용: 같은 SQLite 파일을 쓰는 별도 서버 프로세스 (과제 2 구조 재사용)
// 인자: DB 경로, JWT 키, 고정할 날짜(YYYY-MM-DD)
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const [path, secret, day] = process.argv.slice(2);
const db = openDb(path);
const server = createApp({ db, secret, clock: () => new Date(`${day}T03:00:00Z`) })
  .listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
process.on('message', m => { if (m === 'stop') server.close(() => { db.close(); process.exit(0); }); });
