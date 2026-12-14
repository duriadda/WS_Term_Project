// 대여 정책 값. 규칙 문서(docs/design.md 4장)와 테스트가 이 값을 기준으로 합니다.
export const POLICY = Object.freeze({
  MAX_RENTAL_DAYS: 7,        // 한 번에 빌릴 수 있는 최대 일수 (시작일·종료일 포함)
  MAX_ADVANCE_DAYS: 30,      // 오늘부터 며칠 뒤까지 시작일로 신청할 수 있는가
  MAX_ACTIVE_PER_STUDENT: 3  // 학생 한 명의 진행 중(REQUESTED·APPROVED·RENTED) 신청 상한
});

// 진행 중인 신청: 아직 끝나지 않아 장비나 신청 한도를 차지하는 상태
export const ACTIVE_STATUSES = ['REQUESTED', 'APPROVED', 'RENTED'];
// 장비의 기간을 실제로 점유하는 상태: 겹침 검사의 대상
export const OCCUPYING_STATUSES = ['APPROVED', 'RENTED'];

export const STATUS_LABELS = Object.freeze({
  REQUESTED: '승인 대기', APPROVED: '승인됨', RENTED: '대여 중',
  RETURNED: '반납 완료', CANCELLED: '취소됨', REJECTED: '거절됨'
});
