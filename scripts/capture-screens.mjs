// 보고서용 화면 캡처: 헤드리스 Chrome을 DevTools 프로토콜(CDP)로 조작해 2배 해상도 PNG를 저장합니다.
// 사용법 (서버를 시연 데이터로 초기화한 뒤): node scripts/capture-screens.mjs <로컬 앱 URL> <배포 URL> <출력 폴더> <로컬 비밀번호>
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [LOCAL, DEPLOYED, OUT, PW] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333;
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'capture-chrome-'))}`,
  '--no-first-run', '--hide-scrollbars', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });

let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); if (targets.some(t => t.type === 'page')) break; } catch {}
  await sleep(200);
}
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map(); const waiters = [];
ws.addEventListener('message', ev => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); }
  else if (msg.method) for (const w of [...waiters]) if (w.method === msg.method) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg.params); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const once = method => new Promise(resolve => waiters.push({ method, resolve }));

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });

async function go(url) { const loaded = once('Page.loadEventFired'); await send('Page.navigate', { url }); await loaded; await sleep(900); }
async function js(expression) {
  const r = await send('Runtime.evaluate', { expression: `(async () => { ${HELPERS}; ${expression} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  await sleep(800);
  return r.result.value;
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, name + '.png'), Buffer.from(data, 'base64'));
  console.log('saved', name);
}

// 페이지 안에서 쓰는 도우미: 텍스트로 카드와 버튼을 찾습니다.
const HELPERS = `
  const card = t => { const c = [...document.querySelectorAll('article.card')].find(a => a.textContent.includes(t)); if (!c) throw new Error('카드 없음: ' + t); return c; };
  const btn = (root, label) => { const b = [...root.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(label)); if (!b) throw new Error('버튼 없음: ' + label); return b; };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const login = async u => { const r = await (await fetch('api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: ${JSON.stringify(PW)} }) })).json();
    sessionStorage.setItem('token', r.accessToken); sessionStorage.setItem('user', JSON.stringify(r.user)); };
`;
async function loginAs(user) { await go(LOCAL); await js(`await login('${user}')`); await go(LOCAL); }

try {
  // 01 배포 주소 (비로그인 첫 화면)
  await go(DEPLOYED); await shot('01-deployed-home');

  // 02~03 학생: 신청 폼 → 접수
  await loginAs('student1');
  await js(`btn(card('아두이노 실습 키트'), '대여 신청').click()`);
  await js(`const f = card('아두이노 실습 키트').querySelector('form'); f.purpose.value = '임베디드 팀 프로젝트 센서 실습'; f.scrollIntoView({ block: 'center' })`);
  await shot('02-student-apply-form');
  await js(`btn(card('아두이노 실습 키트'), '신청하기').click(); await wait(500); window.scrollTo(0, 0)`);
  await shot('03-student-applied');

  // 04 연체 학생의 신청 거절
  await loginAs('student3');
  await js(`btn(card('아두이노 실습 키트'), '대여 신청').click()`);
  await js(`const f = card('아두이노 실습 키트').querySelector('form'); f.purpose.value = '센서 실험'; btn(f, '신청하기').click(); await wait(500); window.scrollTo(0, 0)`);
  await shot('04-overdue-student-blocked');

  // 05~06 담당자: 승인 대기 목록 → 겹치는 신청 승인 거절
  await loginAs('manager');
  await shot('05-manager-requests');
  await js(`btn(card('#1 미러리스'), '승인').click()`);
  await js(`btn(card('#2 미러리스'), '승인').click(); await wait(400); window.scrollTo(0, 0)`);
  await shot('06-manager-period-conflict');

  // 07~08 연체 필터 → 반납 처리(연체 기록) → 이력
  await js(`btn(document.querySelector('.filters'), '연체').click()`);
  await shot('07-manager-overdue-filter');
  await js(`btn(card('카메라 삼각대'), '반납 처리').click()`);
  await js(`btn(document.querySelector('.filters'), '종료').click()`);
  await js(`btn(card('카메라 삼각대'), '변경 이력').click(); await wait(400); window.scrollTo(0, 0)`);
  await shot('08-manager-return-history');

  // 09 장비 관리: 대여 기록이 있는 장비 삭제 거절
  await js(`btn(document.querySelector('#tabs'), '장비 관리').click()`);
  await js(`const c = card('미러리스 카메라'); btn(c, '삭제').click(); await wait(200); btn(c, '한 번 더').click(); await wait(400); window.scrollTo(0, 0)`);
  await shot('09-inventory-delete-blocked');

  // 10 학생: 내 대여에서 승인 결과와 이력 확인
  await loginAs('student1');
  await js(`btn(document.querySelector('#tabs'), '내 대여').click()`);
  await js(`btn(card('#1 미러리스'), '변경 이력').click()`);
  await shot('10-student-my-rentals');
} finally {
  ws.close();
  chrome.kill();
}
