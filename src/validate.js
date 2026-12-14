import { badInput } from './errors.js';
import { isDateString } from './dates.js';
import { isStrongPassword } from './password.js';
import { STATUS_LABELS } from './policy.js';

// 입력 형식 검사. "형식이 맞는가"만 보고, "허용되는가"(업무 규칙)는 서비스가 판단합니다.

export function positiveId(value, what = 'ID') {
  if (typeof value === 'number' ? !Number.isSafeInteger(value) || value < 1 : !/^[1-9]\d{0,15}$/.test(String(value)))
    throw badInput(`${what}가 올바르지 않습니다.`);
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw badInput(`${what}가 올바르지 않습니다.`);
  return n;
}

/** 객체 본문인지, 허용하지 않은 키(예: role)가 없는지 확인합니다. */
function objectBody(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badInput();
  const extra = Object.keys(body).filter(k => !allowed.includes(k));
  if (extra.length) throw badInput(`허용하지 않는 항목이 포함되어 있습니다: ${extra.join(', ')}`);
  return body;
}

/** 본문이 없거나 빈 객체여야 하는 행동 API(승인·취소 등) */
export function emptyBody(body) {
  if (body === undefined) return;
  objectBody(body, []);
}

function text(value, label, { min = 1, max }) {
  if (typeof value !== 'string') throw badInput(`${label}을(를) 입력하세요.`);
  const v = value.trim();
  if (v.length < min || v.length > max) throw badInput(`${label}은(는) ${min}~${max}자로 입력하세요.`);
  return v;
}

export function signupBody(body) {
  const b = objectBody(body, ['username', 'password', 'name']);
  if (typeof b.username !== 'string' || !/^[a-z0-9_]{4,20}$/.test(b.username))
    throw badInput('아이디는 영문 소문자·숫자·밑줄(_) 4~20자로 입력하세요.');
  if (!isStrongPassword(b.password)) throw badInput('비밀번호는 8~72자이며 영문과 숫자를 모두 포함해야 합니다.');
  return { username: b.username, password: b.password, name: text(b.name, '이름', { max: 20 }) };
}

export function loginBody(body) {
  const b = objectBody(body, ['username', 'password']);
  if (typeof b.username !== 'string' || !b.username || b.username.length > 40 ||
      typeof b.password !== 'string' || !b.password || b.password.length > 100)
    throw badInput('아이디와 비밀번호를 입력하세요.');
  return b;
}

export function rentalBody(body) {
  const b = objectBody(body, ['equipmentId', 'startDate', 'endDate', 'purpose']);
  if (!isDateString(b.startDate) || !isDateString(b.endDate)) throw badInput('날짜는 YYYY-MM-DD 형식의 실제 날짜여야 합니다.');
  return {
    equipmentId: positiveId(b.equipmentId, '장비 ID'),
    startDate: b.startDate,
    endDate: b.endDate,
    purpose: text(b.purpose, '사용 목적', { min: 2, max: 200 })
  };
}

export function reasonBody(body) {
  const b = objectBody(body, ['reason']);
  return text(b.reason, '거절 사유', { min: 2, max: 200 });
}

const serial = v => {
  const s = text(v, '자산 번호', { min: 3, max: 30 }).toUpperCase();
  if (!/^[A-Z0-9-]+$/.test(s)) throw badInput('자산 번호는 영문·숫자·하이픈(-)만 사용할 수 있습니다.');
  return s;
};

export function equipmentBody(body, { partial = false } = {}) {
  const b = objectBody(body, ['name', 'category', 'serialNo', 'description']);
  const out = {};
  if (!partial || b.name !== undefined) out.name = text(b.name, '장비 이름', { max: 60 });
  if (!partial || b.category !== undefined) out.category = text(b.category, '분류', { max: 30 });
  if (!partial || b.serialNo !== undefined) out.serialNo = serial(b.serialNo);
  if (b.description !== undefined) out.description = text(b.description, '설명', { min: 0, max: 300 });
  else if (!partial) out.description = '';
  if (partial && !Object.keys(out).length) throw badInput('수정할 항목이 없습니다.');
  return out;
}

export function statusFilter(value) {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !(value in STATUS_LABELS)) throw badInput('상태 필터가 올바르지 않습니다.');
  return value;
}
