import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { seed } from './seed.js';
import { createApp } from './app.js';
import { isStrongPassword } from './password.js';

// 설정값은 환경변수(.env)에서 읽습니다. 항목 설명은 .env.example 참고.
const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
mkdirSync(dataDir, { recursive: true });

function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  // JWT_SECRET이 없으면 data/jwt-secret.txt(저장소 제외)에 무작위 키를 만들어 재시작 후에도 재사용합니다.
  const keyPath = dataDir + 'jwt-secret.txt';
  try { return readFileSync(keyPath, 'utf8').trim(); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const key = randomBytes(48).toString('hex');
    writeFileSync(keyPath, key, { mode: 0o600, flag: 'wx' });
    return key;
  }
}

const secret = loadSecret();
if (secret.length < 32) throw new Error('JWT_SECRET은 32자 이상이어야 합니다.');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT는 1~65535 사이 정수여야 합니다.');

const db = openDb(process.env.DB_PATH || undefined);

// DB가 비어 있을 때만 테스트 계정·장비·시연 데이터를 넣습니다.
let seedPassword = process.env.SEED_PASSWORD;
if (seedPassword && !isStrongPassword(seedPassword)) throw new Error('SEED_PASSWORD는 8자 이상이며 영문과 숫자를 포함해야 합니다.');
const generated = !seedPassword;
if (generated) seedPassword = randomBytes(6).toString('base64url') + '7a';
if (seed(db, { password: seedPassword, demo: true })) {
  console.log('초기 데이터를 만들었습니다. 테스트 계정: manager, student1, student2, student3');
  if (generated) console.log(`공통 비밀번호(이번에만 표시): ${seedPassword}`);
}

const app = createApp({ db, secret });
const server = app.listen(port, host, () => console.log(`장비 대여 서비스 실행 중: http://${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
