// 트랜잭션 경계 (과제 2의 구현을 가져와 공통 모듈로 분리)
// - BEGIN IMMEDIATE: 시작 시점에 쓰기 잠금을 잡아, 다른 연결(다른 서버 프로세스)이
//   "검사"와 "저장" 사이에 끼어들어 같은 데이터를 바꾸지 못하게 합니다.
// - work()가 끝까지 성공하면 COMMIT, 업무 규칙 거부(AppError)든 저장 오류든 예외가 나면
//   ROLLBACK 후 다시 던집니다. → 실패한 요청은 상태·이력을 하나도 남기지 않습니다.
// - node:sqlite(DatabaseSync)는 동기 API라서 같은 프로세스 안에서는 BEGIN~COMMIT 사이에
//   다른 요청의 처리가 끼어들지 않습니다.
export function createTransaction(db) {
  return function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
  };
}
