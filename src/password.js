import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

// 비밀번호는 사용자마다 다른 salt와 scrypt로 해시해 저장합니다. 원문은 어디에도 저장하지 않습니다.
const KEY_LENGTH = 64;

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: scryptSync(password, salt, KEY_LENGTH).toString('hex') };
}

export function verifyPassword(password, salt, hash) {
  // 길이가 같은 버퍼를 상수 시간으로 비교해 응답 시간 차이로 정보가 새지 않게 합니다.
  return timingSafeEqual(scryptSync(password, salt, KEY_LENGTH), Buffer.from(hash, 'hex'));
}

// 없는 아이디로 로그인할 때도 같은 계산을 해 "아이디 존재 여부"가 응답 시간으로 드러나지 않게 합니다.
const DUMMY = hashPassword(randomBytes(12).toString('hex'));
export const burnPasswordCheck = password => { verifyPassword(password, DUMMY.salt, DUMMY.hash); return false; };

/** 비밀번호 정책: 8~72자, 영문과 숫자를 각각 하나 이상 */
export const isStrongPassword = p =>
  typeof p === 'string' && p.length >= 8 && p.length <= 72 && /[A-Za-z]/.test(p) && /\d/.test(p);
