// 업무 규칙 위반과 입력 오류를 HTTP 상태 코드·오류 코드·안내 문구로 표현합니다.
// 서비스는 AppError를 던지고, app.js의 오류 처리기가 { code, message } JSON으로 응답합니다.
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const badInput = (message = '요청 형식이 올바르지 않습니다.') => new AppError(400, 'BAD_INPUT', message);
export const missing = (what = '대상') => new AppError(404, 'NOT_FOUND', `${what}을(를) 찾을 수 없습니다.`);
export const forbidden = (message = '이 작업을 수행할 권한이 없습니다.') => new AppError(403, 'FORBIDDEN', message);
export const conflict = (code, message, details) => new AppError(409, code, message, details);

// SQLite 제약 위반 판별: 서비스 검사를 통과했더라도 저장 단계에서 걸리면 500 대신 409로 응답하기 위함
export const isUniqueViolation = e => e?.errcode === 2067 || e?.errcode === 1555 || /UNIQUE constraint failed/.test(e?.message ?? '');
