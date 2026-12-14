import { missing, forbidden, conflict, isUniqueViolation } from './errors.js';
import { createTransaction } from './transaction.js';

// 장비 관리 규칙. 대여 기록이 있는 장비는 이력 보존을 위해 삭제하지 않고 비활성화합니다.
const serialTaken = serialNo => conflict('SERIAL_TAKEN', `자산 번호 ${serialNo}는 이미 등록되어 있습니다.`);
const AUTO_REJECT_REASON = '장비 사용 중지로 자동 거절';

export function createEquipmentService({ repo }) {
  const transaction = createTransaction(repo.db);
  const requireManager = actor => {
    if (actor.role !== 'MANAGER') throw forbidden('장비 담당자만 장비를 관리할 수 있습니다.');
  };
  const load = id => {
    const equipment = repo.equipment(id);
    if (!equipment) throw missing('장비');
    return equipment;
  };
  // 서비스에서 먼저 확인하고, 동시에 같은 번호가 들어오는 경우는 UNIQUE 제약이 막습니다.
  const saveWithUniqueSerial = (serialNo, save) => {
    try { return save(); } catch (e) { if (isUniqueViolation(e)) throw serialTaken(serialNo); throw e; }
  };

  return {
    create(actor, fields) {
      return transaction(() => {
        requireManager(actor);
        if (repo.equipmentBySerial(fields.serialNo)) throw serialTaken(fields.serialNo);
        return saveWithUniqueSerial(fields.serialNo, () => repo.insertEquipment(fields));
      });
    },

    update(actor, id, changes) {
      return transaction(() => {
        requireManager(actor);
        const current = load(id);
        const next = {
          name: changes.name ?? current.name,
          category: changes.category ?? current.category,
          serialNo: changes.serialNo ?? current.serialNo,
          description: changes.description ?? current.description
        };
        const owner = repo.equipmentBySerial(next.serialNo);
        if (owner && owner.id !== id) throw serialTaken(next.serialNo);
        return saveWithUniqueSerial(next.serialNo, () => repo.updateEquipment(id, next));
      });
    },

    // 비활성화: 장비 상태 변경 + 대기 중 신청 자동 거절 + 거절 이력을 한 트랜잭션으로 처리합니다.
    deactivate(actor, id) {
      return transaction(() => {
        requireManager(actor);
        const equipment = load(id);
        if (equipment.status === 'INACTIVE') throw conflict('INVALID_STATE', '이미 사용 중지된 장비입니다.');
        if (repo.occupyingCountForEquipment(id) > 0)
          throw conflict('HAS_ACTIVE_RENTALS', '승인되었거나 대여 중인 신청이 있어 사용 중지할 수 없습니다. 반납 또는 취소 후 다시 시도하세요.');
        const autoRejected = [];
        for (const rental of repo.requestedForEquipment(id)) {
          repo.setRentalStatus(rental.id, 'REJECTED');
          repo.addHistory({ rentalId: rental.id, actorId: actor.id, action: 'REJECT', fromStatus: 'REQUESTED', toStatus: 'REJECTED', reason: AUTO_REJECT_REASON });
          autoRejected.push(rental.id);
        }
        return { equipment: repo.setEquipmentStatus(id, 'INACTIVE'), autoRejected };
      });
    },

    activate(actor, id) {
      return transaction(() => {
        requireManager(actor);
        const equipment = load(id);
        if (equipment.status !== 'INACTIVE') throw conflict('INVALID_STATE', '사용 중지된 장비만 다시 사용할 수 있습니다.');
        return repo.setEquipmentStatus(id, 'AVAILABLE');
      });
    },

    remove(actor, id) {
      return transaction(() => {
        requireManager(actor);
        load(id);
        if (repo.rentalCountForEquipment(id) > 0)
          throw conflict('HAS_RENTAL_HISTORY', '대여 기록이 있는 장비는 이력 보존을 위해 삭제할 수 없습니다. 대신 사용 중지(비활성화)를 이용하세요.');
        repo.deleteEquipment(id);
      });
    }
  };
}
