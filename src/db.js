import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultDbPath = fileURLToPath(new URL('../data/app.sqlite', import.meta.url));

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
const RENTAL_STATUS = "'REQUESTED','APPROVED','RENTED','RETURNED','CANCELLED','REJECTED'";

// 스키마는 서버 시작 시 CREATE IF NOT EXISTS로 준비합니다. 업무 규칙은 서비스가 판단하고,
// 아래 제약(UNIQUE·CHECK·외래 키)은 서비스 검사를 우회한 저장을 막는 마지막 방어선입니다.
export function openDb(path = defaultDbPath) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      role          TEXT NOT NULL CHECK (role IN ('STUDENT','MANAGER')),
      salt          TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT ${NOW}
    );

    CREATE TABLE IF NOT EXISTS equipment (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      category    TEXT NOT NULL,
      serial_no   TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','RENTED','INACTIVE')),
      created_at  TEXT NOT NULL DEFAULT ${NOW},
      updated_at  TEXT NOT NULL DEFAULT ${NOW}
    );

    CREATE TABLE IF NOT EXISTS rentals (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      equipment_id INTEGER NOT NULL REFERENCES equipment(id),
      user_id      INTEGER NOT NULL REFERENCES users(id),
      start_date   TEXT NOT NULL,
      end_date     TEXT NOT NULL,
      purpose      TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN (${RENTAL_STATUS})),
      rented_at    TEXT,
      returned_at  TEXT,
      created_at   TEXT NOT NULL DEFAULT ${NOW},
      updated_at   TEXT NOT NULL DEFAULT ${NOW},
      CHECK (end_date >= start_date)
    );
    CREATE INDEX IF NOT EXISTS idx_rentals_equipment ON rentals(equipment_id, status);
    CREATE INDEX IF NOT EXISTS idx_rentals_user ON rentals(user_id, status);
    -- 한 장비는 동시에 하나의 대여만 RENTED(수령됨) 상태가 될 수 있습니다.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_rentals_one_rented
      ON rentals(equipment_id) WHERE status = 'RENTED';

    CREATE TABLE IF NOT EXISTS rental_history (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id   INTEGER NOT NULL REFERENCES rentals(id),
      actor_id    INTEGER NOT NULL REFERENCES users(id),
      action      TEXT NOT NULL CHECK (action IN ('REQUEST','APPROVE','REJECT','CANCEL','CHECKOUT','RETURN')),
      from_status TEXT CHECK (from_status IN (${RENTAL_STATUS})),
      to_status   TEXT NOT NULL CHECK (to_status IN (${RENTAL_STATUS})),
      reason      TEXT,
      created_at  TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_history_rental ON rental_history(rental_id);
  `);
  return db;
}
