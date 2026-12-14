import { AppError, missing, forbidden, conflict, isUniqueViolation } from './errors.js';
import { createTransaction } from './transaction.js';
import { todayKST, addDays, daysBetween } from './dates.js';
import { POLICY, STATUS_LABELS } from './policy.js';

// 대여 업무 규칙. 규칙 목록과 오류 코드는 docs/design.md 4장과 같습니다.
// 모든 변경은 "권한 → 대상 → 현재 상태·조건 → 저장(상태 + 이력)" 순서로 하나의 트랜잭션 안에서 처리합니다.
// actor는 auth 미들웨어가 DB에서 다시 읽은 로그인 사용자이며, 역할도 요청 본문이 아닌 DB 값을 씁니다.

const ACTION_LABELS = { approve: '승인', reject: '거절', cancel: '취소', checkout: '수령 확인', return: '반납 처리' };
const invalidState = (rental, action) => conflict('INVALID_STATE',
  `현재 상태(${STATUS_LABELS[rental.status]})에서는 ${ACTION_LABELS[action]}할 수 없습니다.`, { status: rental.status });
const invalidPeriod = (code, message) => new AppError(400, code, message);

/** 조회 응답에 연체 여부를 덧붙입니다. 연체는 저장하지 않고 조회 시점의 날짜로 계산합니다. */
export function withOverdue(rental, today) {
  if (!rental) return rental;
  const lateDays = rental.status === 'RENTED' && rental.endDate < today ? daysBetween(rental.endDate, today) : 0;
  return { ...rental, overdue: lateDays > 0, lateDays };
}

export function createRentalService({ repo, clock = () => new Date() }) {
  const transaction = createTransaction(repo.db);
  const today = () => todayKST(clock());

  const requireManager = actor => {
    if (actor.role !== 'MANAGER') throw forbidden('장비 담당자만 처리할 수 있습니다.');
  };
  const loadRental = id => {
    const rental = repo.rental(id);
    if (!rental) throw missing('대여 신청');
    return rental;
  };
  // 상태 변경과 이력 저장을 항상 함께 실행합니다(호출하는 쪽이 트랜잭션 안에 있어야 함).
  const transition = (rental, actor, action, toStatus, { reason = null, ...timestamps } = {}) => {
    const updated = repo.setRentalStatus(rental.id, toStatus, timestamps);
    repo.addHistory({ rentalId: rental.id, actorId: actor.id, action, fromStatus: rental.status, toStatus, reason });
    return updated;
  };

  return {
    // ---------------- 신청 (학생) ----------------
    request(actor, { equipmentId, startDate, endDate, purpose }) {
      return transaction(() => {
        if (actor.role !== 'STUDENT') throw forbidden('학생만 대여를 신청할 수 있습니다.');
        const equipment = repo.equipment(equipmentId);
        if (!equipment) throw missing('장비');
        if (equipment.status === 'INACTIVE') throw conflict('EQUIPMENT_INACTIVE', '사용이 중지된 장비는 신청할 수 없습니다.');

        const t = today();
        if (startDate < t) throw invalidPeriod('INVALID_PERIOD', '대여 시작일은 오늘 이후여야 합니다.');
        if (endDate < startDate) throw invalidPeriod('INVALID_PERIOD', '반납 예정일은 시작일과 같거나 그 이후여야 합니다.');
        if (daysBetween(startDate, endDate) + 1 > POLICY.MAX_RENTAL_DAYS)
          throw invalidPeriod('PERIOD_TOO_LONG', `대여 기간은 최대 ${POLICY.MAX_RENTAL_DAYS}일입니다.`);
        if (startDate > addDays(t, POLICY.MAX_ADVANCE_DAYS))
          throw invalidPeriod('TOO_FAR_AHEAD', `시작일은 오늘부터 ${POLICY.MAX_ADVANCE_DAYS}일 이내로 선택하세요.`);

        const overdue = repo.overdueOfUser(actor.id, t);
        if (overdue.length) throw conflict('OVERDUE_EXISTS',
          `반납 기한이 지난 장비(${overdue[0].equipmentName})를 먼저 반납해야 새로 신청할 수 있습니다.`, { rentalIds: overdue.map(r => r.id) });

        // 같은 요청을 두 번 보낸 경우(더블 클릭·두 탭)도 여기서 걸러 기록이 한 건만 남습니다.
        const own = repo.overlappingOwn({ userId: actor.id, equipmentId, startDate, endDate });
        if (own) throw conflict('DUPLICATE_REQUEST', `같은 장비에 기간이 겹치는 신청(#${own.id})이 이미 있습니다.`, { rentalId: own.id });

        if (repo.activeCountOfUser(actor.id) >= POLICY.MAX_ACTIVE_PER_STUDENT)
          throw conflict('ACTIVE_LIMIT', `진행 중인 신청은 최대 ${POLICY.MAX_ACTIVE_PER_STUDENT}건까지 가능합니다.`);

        const taken = repo.conflicts({ equipmentId, startDate, endDate, today: t });
        if (taken.length) throw conflict('PERIOD_UNAVAILABLE',
          `이미 예약된 기간(${taken[0].startDate} ~ ${taken[0].endDate})과 겹칩니다. 다른 날짜를 선택하세요.`, { conflicts: taken });

        const created = repo.insertRental({ equipmentId, userId: actor.id, startDate, endDate, purpose });
        repo.addHistory({ rentalId: created.id, actorId: actor.id, action: 'REQUEST', fromStatus: null, toStatus: 'REQUESTED' });
        return withOverdue(created, t);
      });
    },

    // ---------------- 승인 (담당자) ----------------
    approve(actor, rentalId) {
      return transaction(() => {
        requireManager(actor);
        const rental = loadRental(rentalId);
        if (rental.status !== 'REQUESTED') throw invalidState(rental, 'approve');
        const equipment = repo.equipment(rental.equipmentId);
        if (equipment.status === 'INACTIVE') throw conflict('EQUIPMENT_INACTIVE', '사용이 중지된 장비라 승인할 수 없습니다.');
        const t = today();
        if (rental.endDate < t) throw conflict('REQUEST_EXPIRED', '대여 기간이 이미 지났습니다. 거절로 처리하세요.');
        // 트랜잭션 안에서 다시 조회하므로, 다른 담당자가 방금 승인한 건까지 반영된 최신 상태로 판단합니다.
        const taken = repo.conflicts({ equipmentId: rental.equipmentId, startDate: rental.startDate, endDate: rental.endDate, today: t, excludeId: rental.id });
        if (taken.length) throw conflict('PERIOD_CONFLICT',
          `같은 장비의 신청 #${taken[0].id}(${taken[0].startDate} ~ ${taken[0].endDate})와 기간이 겹쳐 승인할 수 없습니다.`, { conflicts: taken });
        return withOverdue(transition(rental, actor, 'APPROVE', 'APPROVED'), t);
      });
    },

    // ---------------- 거절 (담당자) ----------------
    reject(actor, rentalId, reason) {
      return transaction(() => {
        requireManager(actor);
        const rental = loadRental(rentalId);
        if (rental.status !== 'REQUESTED') throw invalidState(rental, 'reject');
        return withOverdue(transition(rental, actor, 'REJECT', 'REJECTED', { reason }), today());
      });
    },

    // ---------------- 취소 (신청자 본인) ----------------
    cancel(actor, rentalId) {
      return transaction(() => {
        const rental = loadRental(rentalId);
        // 담당자도 남의 신청은 취소할 수 없습니다. 담당자의 거부는 '거절'이라는 별도 업무입니다.
        if (rental.userId !== actor.id) throw forbidden('본인의 신청만 취소할 수 있습니다.');
        const t = today();
        if (rental.status === 'APPROVED' && rental.startDate <= t)
          throw conflict('CANCEL_TOO_LATE', '대여 시작일부터는 취소할 수 없습니다. 장비 담당자에게 문의하세요.');
        if (rental.status !== 'REQUESTED' && rental.status !== 'APPROVED') throw invalidState(rental, 'cancel');
        return withOverdue(transition(rental, actor, 'CANCEL', 'CANCELLED'), t);
      });
    },

    // ---------------- 수령 확인 (담당자): 대여 상태 + 장비 상태를 함께 변경 ----------------
    checkout(actor, rentalId) {
      return transaction(() => {
        requireManager(actor);
        const rental = loadRental(rentalId);
        if (rental.status !== 'APPROVED') throw invalidState(rental, 'checkout');
        const t = today();
        if (t < rental.startDate) throw conflict('NOT_STARTED', `대여 시작일(${rental.startDate}) 전에는 수령 처리할 수 없습니다.`);
        if (t > rental.endDate) throw conflict('REQUEST_EXPIRED', '대여 기간이 지나 수령 처리할 수 없습니다.');
        const equipment = repo.equipment(rental.equipmentId);
        if (equipment.status === 'RENTED') throw conflict('EQUIPMENT_NOT_RETURNED', '이전 대여자가 아직 장비를 반납하지 않았습니다.');
        if (equipment.status === 'INACTIVE') throw conflict('EQUIPMENT_INACTIVE', '사용이 중지된 장비입니다.');
        try {
          const updated = transition(rental, actor, 'CHECKOUT', 'RENTED', { rentedAt: true });
          repo.setEquipmentStatus(equipment.id, 'RENTED');
          return withOverdue(updated, t);
        } catch (e) {
          // 부분 UNIQUE 인덱스(한 장비에 RENTED 하나)가 마지막 방어선으로 걸린 경우
          if (isUniqueViolation(e)) throw conflict('EQUIPMENT_NOT_RETURNED', '이미 다른 대여로 수령된 장비입니다.');
          throw e;
        }
      });
    },

    // ---------------- 반납 처리 (담당자): 대여 상태 + 장비 상태를 함께 변경 ----------------
    returnRental(actor, rentalId) {
      return transaction(() => {
        requireManager(actor);
        const rental = loadRental(rentalId);
        if (rental.status !== 'RENTED') throw invalidState(rental, 'return');
        const t = today();
        const lateDays = Math.max(0, daysBetween(rental.endDate, t));
        const updated = transition(rental, actor, 'RETURN', 'RETURNED', { returnedAt: true, reason: lateDays ? `연체 ${lateDays}일` : null });
        repo.setEquipmentStatus(rental.equipmentId, 'AVAILABLE');
        return { ...withOverdue(updated, t), lateDays };
      });
    }
  };
}
