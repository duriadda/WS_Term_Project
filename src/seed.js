import { hashPassword } from './password.js';
import { todayKST, addDays } from './dates.js';

// 테스트 계정. 비밀번호는 코드에 두지 않고 seed() 호출 시 전달받습니다(.env의 SEED_PASSWORD).
export const SEED_USERS = [
  { id: 1, username: 'manager', name: '장비 담당자', role: 'MANAGER' },
  { id: 2, username: 'student1', name: '김하늘', role: 'STUDENT' },
  { id: 3, username: 'student2', name: '이바다', role: 'STUDENT' },
  { id: 4, username: 'student3', name: '박산들', role: 'STUDENT' }
];

export const SEED_EQUIPMENT = [
  { id: 1, name: '노트북 (MacBook Air 13)', category: '노트북', serial: 'LAPTOP-001', description: 'M3 · 16GB · 충전기 포함' },
  { id: 2, name: '미러리스 카메라 (Sony A7C)', category: '카메라', serial: 'CAM-001', description: '28-60mm 렌즈 · 배터리 2개' },
  { id: 3, name: '카메라 삼각대', category: '촬영 보조', serial: 'TRI-001', description: '최대 높이 160cm' },
  { id: 4, name: '아두이노 실습 키트', category: '임베디드', serial: 'ARD-001', description: 'Uno R4 · 센서 20종' },
  { id: 5, name: 'VR 헤드셋 (Meta Quest 3)', category: 'VR', serial: 'VR-001', description: '컨트롤러 2개 포함' },
  { id: 6, name: '빔프로젝터', category: '발표 장비', serial: 'PRJ-001', description: '램프 교체 수리 중', inactive: true }
];

/**
 * 비어 있는 DB에 초기 데이터를 넣습니다.
 * - demo=false: 계정과 장비만 (자동화 테스트용, 날짜에 의존하지 않음)
 * - demo=true : 시연용 대여 기록까지. 날짜는 '오늘' 기준 상대값이라 언제 초기화해도 같은 상황이 재현됩니다.
 */
export function seed(db, { password, demo = false, now = new Date() }) {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return false;
  db.exec('BEGIN');
  try {
    const insertUser = db.prepare('INSERT INTO users (id, username, name, role, salt, password_hash) VALUES (?,?,?,?,?,?)');
    for (const u of SEED_USERS) {
      const { salt, hash } = hashPassword(password);
      insertUser.run(u.id, u.username, u.name, u.role, salt, hash);
    }
    const insertEquipment = db.prepare('INSERT INTO equipment (id, name, category, serial_no, description, status) VALUES (?,?,?,?,?,?)');
    for (const e of SEED_EQUIPMENT) insertEquipment.run(e.id, e.name, e.category, e.serial, e.description, e.inactive ? 'INACTIVE' : 'AVAILABLE');
    if (demo) seedDemoRentals(db, todayKST(now));
    db.exec('COMMIT');
    return true;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// 각 단계: [행동, 이전 상태, 다음 상태, 행위자(MANAGER=1 / 'self'=신청자), 사유]
const STEPS = {
  APPROVE: ['APPROVED', 'REQUESTED', 1],
  CHECKOUT: ['RENTED', 'APPROVED', 1],
  RETURN: ['RETURNED', 'RENTED', 1],
  CANCEL: ['CANCELLED', 'REQUESTED', 'self'],
  REJECT: ['REJECTED', 'REQUESTED', 1, '해당 기간 학과 행사 사용 예정']
};

function seedDemoRentals(db, today) {
  const d = n => addDays(today, n);
  // 시연 시나리오: 기간이 겹치는 두 신청(카메라), 연체 중인 학생(student3), 진행 중·완료된 대여
  const rentals = [
    { equipmentId: 2, userId: 2, start: d(1), end: d(3), purpose: '졸업작품 인터뷰 촬영', steps: [] },
    { equipmentId: 2, userId: 3, start: d(2), end: d(4), purpose: '동아리 홍보 영상 촬영', steps: [] },
    { equipmentId: 1, userId: 2, start: d(-2), end: d(2), purpose: '캡스톤 디자인 발표 준비', steps: ['APPROVE', 'CHECKOUT'] },
    { equipmentId: 3, userId: 4, start: d(-5), end: d(-1), purpose: '야외 촬영 실습', steps: ['APPROVE', 'CHECKOUT'] },
    { equipmentId: 4, userId: 3, start: d(-10), end: d(-7), purpose: '임베디드 시스템 과제', steps: ['APPROVE', 'CHECKOUT', 'RETURN'] },
    { equipmentId: 5, userId: 3, start: d(5), end: d(6), purpose: 'VR 콘텐츠 시연회', steps: ['APPROVE'] },
    { equipmentId: 5, userId: 2, start: d(1), end: d(2), purpose: 'VR 체험 부스 준비', steps: ['CANCEL'] },
    { equipmentId: 4, userId: 4, start: d(3), end: d(4), purpose: '센서 실험', steps: ['REJECT'] }
  ];
  const insertRental = db.prepare('INSERT INTO rentals (equipment_id, user_id, start_date, end_date, purpose, status, rented_at, returned_at) VALUES (?,?,?,?,?,?,?,?)');
  const insertHistory = db.prepare('INSERT INTO rental_history (rental_id, actor_id, action, from_status, to_status, reason) VALUES (?,?,?,?,?,?)');
  for (const r of rentals) {
    const finalStatus = r.steps.length ? STEPS[r.steps.at(-1)][0] : 'REQUESTED';
    const rentedAt = r.steps.includes('CHECKOUT') ? r.start + 'T01:00:00.000Z' : null;
    const returnedAt = r.steps.includes('RETURN') ? r.end + 'T08:00:00.000Z' : null;
    const id = Number(insertRental.run(r.equipmentId, r.userId, r.start, r.end, r.purpose, finalStatus, rentedAt, returnedAt).lastInsertRowid);
    insertHistory.run(id, r.userId, 'REQUEST', null, 'REQUESTED', null);
    for (const action of r.steps) {
      const [to, from, actor, reason = null] = STEPS[action];
      insertHistory.run(id, actor === 'self' ? r.userId : actor, action, from, to, reason);
    }
    if (finalStatus === 'RENTED') db.prepare("UPDATE equipment SET status='RENTED' WHERE id=?").run(r.equipmentId);
  }
}
