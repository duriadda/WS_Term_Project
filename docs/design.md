# 설계 문서 — 학과 장비 대여 서비스

> 한 문장 정의: **학생이 학과 장비 대여를 신청하고, 장비 담당자가 승인·수령·반납을 처리하는 서비스**

## 1. 사용자와 역할

| 역할 | 할 수 있는 일 |
|---|---|
| 비로그인 사용자 | 장비 목록과 장비별 예약된 기간 조회, 회원가입 |
| 학생 (`STUDENT`) | 대여 신청, 본인 신청 조회·취소, 본인 신청의 변경 이력 조회 |
| 장비 담당자 (`MANAGER`) | 장비 등록·수정·비활성화·재활성화·삭제, 모든 신청 조회, 승인·거절·수령 확인·반납 처리 |

회원가입으로는 학생 계정만 만들 수 있습니다. 담당자 계정은 초기 데이터로만 생성합니다. 요청 본문에 `role`을 넣으면 400으로 거절합니다.

## 2. ERD

```mermaid
erDiagram
    users ||--o{ rentals : "신청한다"
    equipment ||--o{ rentals : "대여된다"
    rentals ||--o{ rental_history : "변경이 기록된다"
    users ||--o{ rental_history : "행위자"

    users {
        INTEGER id PK
        TEXT username UK "영문 소문자·숫자·_ 4~20자"
        TEXT name
        TEXT role "STUDENT | MANAGER"
        TEXT salt
        TEXT password_hash "scrypt 64바이트"
        TEXT created_at
    }
    equipment {
        INTEGER id PK
        TEXT name
        TEXT category
        TEXT serial_no UK "자산 번호"
        TEXT description
        TEXT status "AVAILABLE | RENTED | INACTIVE"
        TEXT created_at
        TEXT updated_at
    }
    rentals {
        INTEGER id PK
        INTEGER equipment_id FK
        INTEGER user_id FK
        TEXT start_date "YYYY-MM-DD (KST)"
        TEXT end_date "start_date 이상"
        TEXT purpose
        TEXT status "REQUESTED | APPROVED | RENTED | RETURNED | CANCELLED | REJECTED"
        TEXT rented_at
        TEXT returned_at
        TEXT created_at
        TEXT updated_at
    }
    rental_history {
        INTEGER id PK
        INTEGER rental_id FK
        INTEGER actor_id FK
        TEXT action "REQUEST | APPROVE | REJECT | CANCEL | CHECKOUT | RETURN"
        TEXT from_status
        TEXT to_status
        TEXT reason
        TEXT created_at
    }
```

**저장 단계 제약 (최종 방어선)**
- `users.username UNIQUE`, `equipment.serial_no UNIQUE`
- `rentals.end_date >= start_date` (CHECK)
- `rentals(equipment_id) WHERE status='RENTED'` 부분 UNIQUE 인덱스: 한 장비를 동시에 두 명이 수령한 상태가 될 수 없음
- 외래 키(`PRAGMA foreign_keys=ON`): 대여 기록이 있는 장비나 사용자는 물리 삭제 불가

## 3. 상태 전이

### 3-1. 대여 신청 (`rentals.status`)

```mermaid
stateDiagram-v2
    [*] --> REQUESTED : 신청 (학생)
    REQUESTED --> APPROVED : 승인 (담당자)
    REQUESTED --> REJECTED : 거절 (담당자, 사유 필수)
    REQUESTED --> CANCELLED : 취소 (신청자 본인)
    APPROVED --> CANCELLED : 취소 (본인, 시작일 전)
    APPROVED --> RENTED : 수령 확인 (담당자, 대여 기간 중)
    RENTED --> RETURNED : 반납 처리 (담당자)
    RETURNED --> [*]
    CANCELLED --> [*]
    REJECTED --> [*]
```

종료 상태(`RETURNED`, `CANCELLED`, `REJECTED`)에서는 어떤 변경도 허용하지 않습니다.

### 3-2. 장비 (`equipment.status`)

| 현재 | 행동 | 다음 | 함께 바뀌는 데이터 |
|---|---|---|---|
| AVAILABLE | 수령 확인 | RENTED | 대여 → RENTED, 이력 (한 트랜잭션) |
| RENTED | 반납 처리 | AVAILABLE | 대여 → RETURNED, 이력 (한 트랜잭션) |
| AVAILABLE | 비활성화 | INACTIVE | 대기 중(REQUESTED) 신청 자동 거절 + 이력 (한 트랜잭션) |
| INACTIVE | 재활성화 | AVAILABLE | 없음 |

## 4. 업무 규칙 — 행동별 실행 주체와 조건

서버는 모든 변경 요청을 **인증 → 권한 → 대상 존재 → 현재 상태·조건 → 저장** 순서로 검사합니다. 검사와 저장은 하나의 `BEGIN IMMEDIATE` 트랜잭션 안에서 실행하므로, 검사한 뒤 저장하기 전에 다른 요청이 끼어들 수 없습니다.

| 행동 | 주체 | 허용 조건 | 거절 코드 |
|---|---|---|---|
| 신청 | 학생 | 장비가 존재하고 비활성 상태가 아님 | 404 / 409 `EQUIPMENT_INACTIVE` |
| | | 시작일 ≥ 오늘, 종료일 ≥ 시작일 | 400 `INVALID_PERIOD` |
| | | 대여 기간 최대 **7일** | 400 `PERIOD_TOO_LONG` |
| | | 시작일은 오늘부터 **30일** 이내 | 400 `TOO_FAR_AHEAD` |
| | | 본인에게 **연체 중인 대여가 없음** | 409 `OVERDUE_EXISTS` |
| | | 같은 장비에 기간이 겹치는 본인의 진행 중 신청이 없음 (중복 요청 방지) | 409 `DUPLICATE_REQUEST` |
| | | 본인의 진행 중 신청(REQUESTED·APPROVED·RENTED)이 **3건 미만** | 409 `ACTIVE_LIMIT` |
| | | 이미 승인·대여 중인 기간과 겹치지 않음 | 409 `PERIOD_UNAVAILABLE` |
| 승인 | 담당자 | REQUESTED 상태 | 409 `INVALID_STATE` |
| | | 장비가 비활성 상태가 아님 | 409 `EQUIPMENT_INACTIVE` |
| | | 종료일이 지나지 않음 | 409 `REQUEST_EXPIRED` |
| | | **같은 장비의 APPROVED·RENTED 건과 기간이 겹치지 않음** | 409 `PERIOD_CONFLICT` |
| 거절 | 담당자 | REQUESTED 상태, 사유 2~200자 | 409 / 400 |
| 취소 | 신청자 본인 | REQUESTED 상태 | 403 `FORBIDDEN` / 409 |
| | | 또는 APPROVED 상태이면서 오늘 < 시작일 | 409 `CANCEL_TOO_LATE` |
| 수령 확인 | 담당자 | APPROVED 상태, 시작일 ≤ 오늘 ≤ 종료일 | 409 `NOT_STARTED` / `REQUEST_EXPIRED` |
| | | 장비가 AVAILABLE (이전 대여자가 반납함) | 409 `EQUIPMENT_NOT_RETURNED` |
| 반납 처리 | 담당자 | RENTED 상태. 종료일보다 늦으면 이력에 연체 일수 기록 | 409 `INVALID_STATE` |
| 장비 비활성화 | 담당자 | APPROVED·RENTED 상태 신청이 없음 | 409 `HAS_ACTIVE_RENTALS` |
| 장비 삭제 | 담당자 | 대여 기록이 하나도 없음. 있으면 이력 보존을 위해 비활성화를 안내 | 409 `HAS_RENTAL_HISTORY` |

**연체의 정의:** 상태가 RENTED이고 종료일 < 오늘(KST)인 대여. 별도 컬럼에 저장하지 않고 조회 시점의 날짜로 계산합니다.

**기간 겹침 판단:** 두 기간 `[s1, e1]`, `[s2, e2]`가 `s1 ≤ e2 AND s2 ≤ e1`이면 겹칩니다(시작일·종료일 모두 포함). 연체 중인 RENTED 건은 종료일을 오늘로 연장한 것으로 간주합니다.

**날짜 기준:** 모든 "오늘"은 서버 시각을 `Asia/Seoul`로 변환한 날짜입니다. 클라이언트가 보낸 시각은 쓰지 않습니다.

## 5. 주요 API

공통: 요청·응답은 JSON. 오류는 `{ "code": "...", "message": "..." }`. 인증이 필요한 API는 `Authorization: Bearer <JWT>`.

| 메서드 | 경로 | 인증·권한 | 설명 |
|---|---|---|---|
| POST | `/api/auth/signup` | - | 학생 회원가입 → 201 |
| POST | `/api/auth/login` | - | 로그인 → JWT 발급 |
| GET | `/api/me` | 로그인 | 내 정보 |
| GET | `/api/equipment` | - | 장비 목록 (비활성 포함, 상태 표시) |
| GET | `/api/equipment/:id` | - | 장비 상세 |
| GET | `/api/equipment/:id/schedule` | - | 승인·대여 중인 기간 (개인정보 제외) |
| POST | `/api/equipment` | 담당자 | 장비 등록 → 201 |
| PATCH | `/api/equipment/:id` | 담당자 | 장비 정보 수정 |
| POST | `/api/equipment/:id/deactivate` | 담당자 | 비활성화 (대기 신청 자동 거절) |
| POST | `/api/equipment/:id/activate` | 담당자 | 재활성화 |
| DELETE | `/api/equipment/:id` | 담당자 | 삭제 (대여 기록 없을 때만) → 204 |
| POST | `/api/rentals` | 학생 | 대여 신청 → 201 |
| GET | `/api/rentals/mine` | 로그인 | 내 신청 목록 |
| GET | `/api/rentals?status=` | 담당자 | 전체 신청 목록 (상태 필터) |
| GET | `/api/rentals/:id` | 본인·담당자 | 신청 상세 |
| GET | `/api/rentals/:id/history` | 본인·담당자 | 변경 이력 |
| POST | `/api/rentals/:id/approve` | 담당자 | 승인 |
| POST | `/api/rentals/:id/reject` | 담당자 | 거절 `{ reason }` |
| POST | `/api/rentals/:id/cancel` | 본인 | 취소 |
| POST | `/api/rentals/:id/checkout` | 담당자 | 수령 확인 (대여 + 장비 상태 동시 변경) |
| POST | `/api/rentals/:id/return` | 담당자 | 반납 처리 (대여 + 장비 상태 동시 변경) |

## 6. 구현 범위

**구현함:** 위 표의 모든 기능, 변경 이력, 트랜잭션, 자동화 테스트, JCloud 배포

**구현하지 않음 (제한사항):**
- 연체 후 일정 기간 대여 제한 같은 벌점 제도 (현재는 연체 중일 때만 신청 차단)
- 알림(이메일·푸시), 장비 사진 업로드
- 담당자별 장비 담당 구분 (모든 담당자가 모든 장비를 관리)
- 비밀번호 변경·찾기, 토큰 강제 만료(로그아웃은 클라이언트 토큰 삭제)
