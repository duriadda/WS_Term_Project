// SQL과 업무 정책을 분리합니다. 이 파일의 함수는 권한·상태를 검사하지 않습니다.
// 서비스(rental-service.js, equipment-service.js)가 규칙을 판단한 뒤 호출합니다.
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// 연체 중인 RENTED 건은 종료일을 '오늘'까지 연장한 것으로 보고 기간 겹침을 판단합니다.
const EFFECTIVE_END = "CASE WHEN status = 'RENTED' AND end_date < :today THEN :today ELSE end_date END";

const EQUIPMENT_COLUMNS = `e.id, e.name, e.category, e.serial_no AS serialNo, e.description, e.status,
  e.created_at AS createdAt, e.updated_at AS updatedAt`;

const RENTAL_SELECT = `SELECT r.id, r.equipment_id AS equipmentId, e.name AS equipmentName, e.serial_no AS serialNo,
  r.user_id AS userId, u.name AS userName, u.username, r.start_date AS startDate, r.end_date AS endDate,
  r.purpose, r.status, r.rented_at AS rentedAt, r.returned_at AS returnedAt,
  r.created_at AS createdAt, r.updated_at AS updatedAt
  FROM rentals r JOIN equipment e ON e.id = r.equipment_id JOIN users u ON u.id = r.user_id`;

export function createRepository(db) {
  const q = sql => db.prepare(sql);
  return {
    db,

    // ---------- 사용자 ----------
    userByUsername: username => q('SELECT * FROM users WHERE username = ?').get(username),
    userById: id => q('SELECT * FROM users WHERE id = ?').get(id),
    insertUser({ username, name, role, salt, hash }) {
      const r = q('INSERT INTO users (username, name, role, salt, password_hash) VALUES (?,?,?,?,?)').run(username, name, role, salt, hash);
      return this.userById(Number(r.lastInsertRowid));
    },

    // ---------- 장비 ----------
    equipmentList: () => q(`SELECT ${EQUIPMENT_COLUMNS} FROM equipment e ORDER BY e.status = 'INACTIVE', e.id`).all(),
    equipment: id => q(`SELECT ${EQUIPMENT_COLUMNS} FROM equipment e WHERE e.id = ?`).get(id),
    equipmentBySerial: serialNo => q(`SELECT ${EQUIPMENT_COLUMNS} FROM equipment e WHERE e.serial_no = ?`).get(serialNo),
    insertEquipment({ name, category, serialNo, description }) {
      const r = q('INSERT INTO equipment (name, category, serial_no, description) VALUES (?,?,?,?)').run(name, category, serialNo, description);
      return this.equipment(Number(r.lastInsertRowid));
    },
    updateEquipment(id, { name, category, serialNo, description }) {
      q(`UPDATE equipment SET name = ?, category = ?, serial_no = ?, description = ?, updated_at = ${NOW} WHERE id = ?`)
        .run(name, category, serialNo, description, id);
      return this.equipment(id);
    },
    setEquipmentStatus(id, status) {
      q(`UPDATE equipment SET status = ?, updated_at = ${NOW} WHERE id = ?`).run(status, id);
      return this.equipment(id);
    },
    deleteEquipment: id => q('DELETE FROM equipment WHERE id = ?').run(id).changes,
    rentalCountForEquipment: id => q('SELECT COUNT(*) AS n FROM rentals WHERE equipment_id = ?').get(id).n,
    occupyingCountForEquipment: id =>
      q("SELECT COUNT(*) AS n FROM rentals WHERE equipment_id = ? AND status IN ('APPROVED','RENTED')").get(id).n,
    requestedForEquipment: id => q(`${RENTAL_SELECT} WHERE r.equipment_id = ? AND r.status = 'REQUESTED' ORDER BY r.id`).all(id),

    /** 장비의 오늘 이후 점유 기간 (개인정보 없이 기간과 상태만) */
    schedule: (equipmentId, today) => q(`SELECT start_date AS startDate, ${EFFECTIVE_END} AS endDate, status
      FROM rentals WHERE equipment_id = :equipmentId AND status IN ('APPROVED','RENTED')
      AND ${EFFECTIVE_END} >= :today ORDER BY start_date`).all({ equipmentId, today }),

    // ---------- 대여 ----------
    rental: id => q(`${RENTAL_SELECT} WHERE r.id = ?`).get(id),
    rentalsOfUser: userId => q(`${RENTAL_SELECT} WHERE r.user_id = ? ORDER BY r.id DESC`).all(userId),
    rentals: status => status
      ? q(`${RENTAL_SELECT} WHERE r.status = ? ORDER BY r.id DESC`).all(status)
      : q(`${RENTAL_SELECT} ORDER BY r.id DESC`).all(),
    insertRental({ equipmentId, userId, startDate, endDate, purpose }) {
      const r = q("INSERT INTO rentals (equipment_id, user_id, start_date, end_date, purpose, status) VALUES (?,?,?,?,?,'REQUESTED')")
        .run(equipmentId, userId, startDate, endDate, purpose);
      return this.rental(Number(r.lastInsertRowid));
    },
    setRentalStatus(id, status, { rentedAt = false, returnedAt = false } = {}) {
      q(`UPDATE rentals SET status = ?, updated_at = ${NOW}
         ${rentedAt ? `, rented_at = ${NOW}` : ''} ${returnedAt ? `, returned_at = ${NOW}` : ''} WHERE id = ?`).run(status, id);
      return this.rental(id);
    },

    /** 같은 장비에서 [startDate, endDate]와 겹치는 승인·대여 중 건 (excludeId 제외) */
    conflicts: ({ equipmentId, startDate, endDate, today, excludeId = 0 }) => q(`SELECT id, start_date AS startDate,
      ${EFFECTIVE_END} AS endDate, status FROM rentals
      WHERE equipment_id = :equipmentId AND status IN ('APPROVED','RENTED') AND id <> :excludeId
        AND start_date <= :endDate AND ${EFFECTIVE_END} >= :startDate ORDER BY start_date`)
      .all({ equipmentId, startDate, endDate, today, excludeId }),

    /** 같은 학생·같은 장비에서 기간이 겹치는 진행 중 신청 (중복 요청 판단) */
    overlappingOwn: ({ userId, equipmentId, startDate, endDate }) => q(`SELECT id FROM rentals
      WHERE user_id = ? AND equipment_id = ? AND status IN ('REQUESTED','APPROVED','RENTED')
        AND start_date <= ? AND end_date >= ? LIMIT 1`).get(userId, equipmentId, endDate, startDate),

    activeCountOfUser: userId =>
      q("SELECT COUNT(*) AS n FROM rentals WHERE user_id = ? AND status IN ('REQUESTED','APPROVED','RENTED')").get(userId).n,

    overdueOfUser: (userId, today) =>
      q(`${RENTAL_SELECT} WHERE r.user_id = ? AND r.status = 'RENTED' AND r.end_date < ? ORDER BY r.end_date`).all(userId, today),

    // ---------- 변경 이력 ----------
    history: rentalId => q(`SELECT h.id, h.rental_id AS rentalId, h.actor_id AS actorId, u.name AS actorName,
      h.action, h.from_status AS fromStatus, h.to_status AS toStatus, h.reason, h.created_at AS createdAt
      FROM rental_history h JOIN users u ON u.id = h.actor_id WHERE h.rental_id = ? ORDER BY h.id`).all(rentalId),
    addHistory({ rentalId, actorId, action, fromStatus = null, toStatus, reason = null }) {
      const r = q('INSERT INTO rental_history (rental_id, actor_id, action, from_status, to_status, reason) VALUES (?,?,?,?,?,?)')
        .run(rentalId, actorId, action, fromStatus, toStatus, reason);
      return Number(r.lastInsertRowid);
    }
  };
}
