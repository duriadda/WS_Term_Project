// 날짜는 모두 'YYYY-MM-DD' 문자열(한국 시간 기준)로 다룹니다.
// 같은 형식의 문자열은 사전순 비교가 곧 날짜 비교이므로 SQL에서도 그대로 비교할 수 있습니다.
const kstFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
});

/** 서버 시각을 한국 날짜로 변환합니다. 클라이언트가 보낸 시각은 쓰지 않습니다. */
export const todayKST = (now = new Date()) => kstFormatter.format(now);

/** 실제로 존재하는 날짜인지까지 확인합니다. (예: 2026-02-30은 거부) */
export function isDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(value + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export function addDays(date, days) {
  const t = new Date(date + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

/** to - from 일수 (같은 날이면 0) */
export const daysBetween = (from, to) =>
  Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);
