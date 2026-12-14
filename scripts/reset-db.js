import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { rmSync, existsSync, statSync } from 'node:fs';
import { defaultDbPath, openDb } from '../src/db.js';
import { seed } from '../src/seed.js';
import { isStrongPassword } from '../src/password.js';

// DB 파일을 지우고 테스트 계정·장비·시연용 대여 기록을 다시 만듭니다. 서버를 먼저 종료하세요.
const dbPath = process.env.DB_PATH || defaultDbPath;
const password = process.env.SEED_PASSWORD;
if (!isStrongPassword(password)) {
  console.error('SEED_PASSWORD 환경변수(8자 이상, 영문+숫자)를 .env에 설정한 뒤 실행하세요.');
  process.exit(1);
}

if (!process.argv.includes('--yes')) {
  const prompt = createInterface({ input: stdin, output: stdout });
  console.log(`다음 DB의 모든 데이터를 지우고 초기 데이터로 다시 만듭니다.\n${dbPath}`);
  const answer = await prompt.question('계속하려면 RESET 입력: ');
  prompt.close();
  if (answer !== 'RESET') { console.log('취소했습니다.'); process.exit(0); }
}

// 디렉터리를 재귀 삭제하지 않고, 지정한 SQLite 파일만 지웁니다.
if (existsSync(dbPath) && !statSync(dbPath).isFile()) throw new Error('DB_PATH는 파일이어야 합니다.');
for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(dbPath + suffix, { force: true });
const db = openDb(dbPath);
seed(db, { password, demo: true });
db.close();
console.log('초기화 완료. 테스트 계정: manager, student1, student2, student3 (비밀번호: SEED_PASSWORD)');
