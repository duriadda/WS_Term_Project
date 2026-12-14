# 학과 장비 대여 서비스

웹서비스설계 Term Project · 202210641 장현욱 (개인)

> **학생이 학과 장비 대여를 신청하고, 장비 담당자가 승인·수령·반납을 처리하는 서비스**

학과 장비실의 노트북·카메라·VR 기기 같은 장비를 메신저나 종이 장부로 빌리면 같은 기간에 예약이 겹치고, 누가 반납하지 않았는지 확인하기 어렵습니다. 이 서비스는 대여 신청부터 반납까지를 하나의 흐름으로 만들고, 기간 중복·연체·권한 규칙을 서버에서 검사합니다.

- **배포 주소: http://s.jedutools.io:20059/rental/** (테스트 계정 비밀번호는 LMS 제출란 참고)
- 설계 문서 (ERD·상태 전이도·업무 규칙·API): [docs/design.md](docs/design.md)
- 보고서: [docs/report.pdf](docs/report.pdf) (원본 `docs/report/report.html`) · 테스트 결과·화면 캡처: [docs/evidence/](docs/evidence/)

## 주요 기능

| 역할 | 기능 |
|---|---|
| 비로그인 | 장비 목록, 장비별 예약된 기간 조회, 회원가입 |
| 학생 | 대여 신청(기간·목적), 내 신청 조회, 취소, 변경 이력 조회 |
| 장비 담당자 | 신청 승인·거절(사유), 수령 확인, 반납 처리, 상태별 필터(연체 포함), 장비 등록·수정·사용 중지·삭제 |

핵심 업무 규칙 (전체 목록은 [설계 문서 4장](docs/design.md#4-업무-규칙--행동별-실행-주체와-조건)):
- 같은 장비에서 **기간이 겹치는 신청은 하나만 승인** (동시 승인 포함)
- 대여 기간 최대 7일, 시작일은 30일 이내, 진행 중 신청은 1인 3건까지
- **반납 기한이 지난 장비가 있으면 새로 신청할 수 없음**
- 본인 신청만 취소 가능, 승인된 신청은 시작일 전까지만 취소
- 수령 확인·반납 처리 시 대여 상태와 장비 상태를 **한 트랜잭션**으로 변경
- 대여 기록이 있는 장비는 삭제하지 않고 **사용 중지(비활성화)**. 사용 중지 시 대기 신청은 자동 거절

## 사용 기술

| 구분 | 기술 | 버전 |
|---|---|---|
| 런타임 | Node.js | 24.x (내장 `node:sqlite` 사용) |
| 서버 | Express | 5.3.0 |
| 인증 | JSON Web Token (`jsonwebtoken`), 비밀번호 `scrypt` 해시 | 9.0.3 |
| DB | SQLite (`node:sqlite`) | Node 내장 |
| 화면 | HTML·CSS·JavaScript (프레임워크 없음, 서버가 정적 파일 제공) | - |
| 테스트 | `node:test` (Node 내장 테스트 러너) | - |
| 배포 | JCloud (Ubuntu 24.04) · nginx 리버스 프록시 · systemd | - |

## 프로젝트 구조

```text
.
├── src/
│   ├── server.js             # 진입점: 환경변수, DB 열기, 초기 데이터, 서버 시작
│   ├── app.js                # Express 라우트, 입력 검증 호출, 공통 오류 응답
│   ├── auth.js               # 회원가입·로그인, JWT 발급·검증 미들웨어
│   ├── rental-service.js     # 대여 업무 규칙 (신청·승인·거절·취소·수령·반납)
│   ├── equipment-service.js  # 장비 관리 규칙 (등록·수정·사용 중지·삭제)
│   ├── repository.js         # SQL 모음 (권한·규칙 판단 없음)
│   ├── transaction.js        # BEGIN IMMEDIATE ~ COMMIT/ROLLBACK 래퍼
│   ├── db.js                 # 스키마와 제약 조건
│   ├── seed.js               # 테스트 계정·장비·시연용 대여 기록
│   ├── validate.js           # 요청 형식 검사
│   ├── password.js           # scrypt 해시·검증
│   ├── dates.js / policy.js  # 한국 날짜 계산 / 정책 값
│   └── errors.js             # AppError와 오류 코드
├── public/                   # 화면 (index.html, app.js, style.css)
├── tests/                    # 자동화 테스트 41개
├── scripts/                  # DB 초기화, Node 버전 확인, 보고서 PDF 생성, 화면 캡처
├── deploy/                   # nginx 설정 조각, systemd 서비스, 배포 스크립트
└── docs/                     # 설계 문서, 보고서, 테스트 결과·화면 캡처
```

## 설치와 실행

**요구 사항:** Node.js 24.x (`node --version`으로 확인), npm

```bash
git clone <저장소 주소>
cd equipment-rental
npm ci                      # 의존성 설치
cp .env.example .env        # 환경변수 파일 만들기 → SEED_PASSWORD 등 값 입력
npm start                   # http://127.0.0.1:3000
```

처음 실행하면 `data/app.sqlite`가 만들어지고 테스트 계정·장비·시연용 대여 기록이 들어갑니다.

### 환경변수 (`.env`)

| 이름 | 설명 | 기본값 |
|---|---|---|
| `JWT_SECRET` | JWT 서명 키 (32자 이상) | 비우면 `data/jwt-secret.txt`에 무작위 키를 만들어 재사용 |
| `SEED_PASSWORD` | 초기 테스트 계정의 공통 비밀번호 (8자 이상, 영문+숫자) | 비우면 첫 실행 때 무작위 생성 후 콘솔에 한 번 출력 |
| `HOST` | 서버가 열 주소 | `127.0.0.1` |
| `PORT` | 서버 포트 | `3000` |
| `DB_PATH` | SQLite 파일 경로 | `data/app.sqlite` |

비밀번호·비밀키는 저장소에 넣지 않습니다. `.env`와 `data/`는 `.gitignore`에 포함되어 있습니다.

### DB 초기화 (예시 데이터 다시 넣기)

```bash
# 서버를 먼저 종료한 뒤
npm run db:reset            # RESET 입력 → DB 파일 삭제 후 초기 데이터 생성
```

시연용 대여 기록은 **초기화한 날짜 기준 상대 날짜**로 만들어지므로, 언제 초기화해도 같은 상황(겹치는 대기 신청 2건, 연체 1건, 대여 중 1건 등)이 재현됩니다.

### 테스트 계정

| 아이디 | 역할 | 시연 데이터 상황 |
|---|---|---|
| `manager` | 장비 담당자 | 모든 신청 관리 |
| `student1` | 학생 | 카메라 대기 신청, 노트북 대여 중 |
| `student2` | 학생 | 카메라 대기 신청(student1과 기간 겹침), VR 승인됨 |
| `student3` | 학생 | 삼각대 **연체 중** → 새 신청 불가 |

비밀번호는 `SEED_PASSWORD`로 정하며, 배포 서버의 계정 정보는 LMS 제출란에만 적습니다.

## 테스트

```bash
npm test
```

임시 폴더에 테스트 전용 DB를 만들고, 날짜를 2026-12-14로 고정해 실행합니다. 실제 DB(`data/`)는 건드리지 않습니다.

| 파일 | 내용 |
|---|---|
| `tests/auth.test.js` | 회원가입(해시 저장, 역할 위조 거절, 중복 아이디), 로그인 실패, 토큰 없음·변조 |
| `tests/rental-rules.test.js` | 정상 흐름, 입력·기간 규칙과 경계값, 중복 요청, 기간 겹침, 권한 위반, 상태 규칙, 연체 |
| `tests/equipment.test.js` | 장비 CRUD, 권한, 자산 번호 중복, 삭제 대신 비활성화, 자동 거절 |
| `tests/consistency.test.js` | **처리 도중 저장 실패를 일부러 일으켜** 일부만 반영되지 않는지(롤백) 확인 |
| `tests/concurrency.test.js` | 서버 프로세스 2개가 겹치는 두 신청을 동시에 승인 → 하나만 승인 (20회 반복) |

## JCloud 배포

```text
외부 브라우저 ──▶ :20059 (JCloud 포트 포워딩) ──▶ nginx :80
                                                 ├─ /rental/* ──▶ Node 서버 127.0.0.1:3000 ──▶ SQLite (data/app.sqlite)
                                                 └─ /*        ──▶ 같은 인스턴스의 다른 정적 사이트 (변경 없음)
```

- Node 서버는 `127.0.0.1`에만 열려 있어 외부에서는 nginx를 거쳐서만 접근할 수 있습니다.
- 화면은 API를 상대경로(`api/...`)로 호출하므로 `/rental/` 하위 경로에서도 localhost가 아닌 배포 서버의 API를 부릅니다.
- 같은 인스턴스에 이미 다른 사이트가 `/`에 배포되어 있어, 기존 nginx 설정에는 `include` 한 줄만 추가했습니다.

### 최초 설치 (인스턴스에서 한 번)

```bash
# 1) Node.js 24 설치 (nodejs.org 공식 바이너리, 체크섬 검증)
V=v24.22.3; F=node-$V-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/$V/$F && curl -fsSLO https://nodejs.org/dist/$V/SHASUMS256.txt
grep " $F\$" SHASUMS256.txt | sha256sum -c -
sudo mkdir -p /opt/nodejs && sudo tar -xJf $F -C /opt/nodejs
sudo ln -sfn /opt/nodejs/node-$V-linux-x64 /opt/nodejs/current
for b in node npm npx; do sudo ln -sfn /opt/nodejs/current/bin/$b /usr/local/bin/$b; done

# 2) 코드 업로드 (로컬에서): git archive HEAD | ssh -p <포트> ubuntu@<호스트> "mkdir -p ~/equipment-rental && tar -x -C ~/equipment-rental"
cd ~/equipment-rental && npm ci --omit=dev

# 3) 환경변수: .env.example을 복사해 JWT_SECRET·SEED_PASSWORD를 채우고 권한을 600으로
cp .env.example .env && chmod 600 .env && nano .env

# 4) systemd 서비스 등록 (재부팅·비정상 종료 시 자동 재시작)
sudo cp deploy/equipment-rental.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now equipment-rental

# 5) nginx: 설정 조각 복사 후, 기존 server { listen 80; ... } 블록 안에 한 줄 추가
sudo cp deploy/nginx-rental.conf /etc/nginx/snippets/equipment-rental.conf
#    include snippets/equipment-rental.conf;
sudo nginx -t && sudo systemctl reload nginx
```

### 재배포 (로컬에서)

```bash
SSH_KEY=~/키파일.pem ./deploy/deploy.sh   # 커밋된 코드 전송 → npm ci → 서비스 재시작 → 상태 확인
```

`.env`와 `data/`(DB)는 전송하지 않으므로 재배포해도 데이터가 유지됩니다. 시연 데이터를 처음 상태로 되돌리려면 인스턴스에서 `sudo systemctl stop equipment-rental && npm run db:reset && sudo systemctl start equipment-rental`을 실행합니다.

### 상태 확인

```bash
systemctl status equipment-rental              # 실행 상태
sudo journalctl -u equipment-rental -n 50      # 서버 로그
curl http://127.0.0.1:3000/api/health          # 인스턴스 내부에서 상태 확인
```

## 보고서 다시 만들기

```bash
./scripts/build-report.sh   # docs/report/report.html → docs/report.pdf (macOS Chrome 헤드리스 인쇄)
# 화면 캡처 다시 찍기: 서버를 시연 데이터로 초기화하고 실행한 상태에서
node scripts/capture-screens.mjs http://127.0.0.1:3000/ http://s.jedutools.io:20059/rental/ docs/evidence/screens <SEED_PASSWORD>
```

## 기존 코드 재사용

과제 2(신청 승인 서비스)의 코드를 기반으로 확장했습니다. 세부 내용은 보고서 3장에 적습니다.

| 가져온 부분 | 변경 내용 |
|---|---|
| JWT 인증 미들웨어, scrypt 비밀번호 검증 | 회원가입 추가, 없는 아이디도 같은 시간이 걸리도록 수정 |
| 트랜잭션 래퍼 (`BEGIN IMMEDIATE`) | 서비스마다 있던 것을 `transaction.js`로 분리해 공통 사용 |
| Express 앱 구성, 공통 오류 응답, 테스트 헬퍼, 2-프로세스 동시성 테스트 구조 | 날짜 고정(clock)과 저장 실패 주입(wrapRepo) 옵션 추가 |

도메인(장비·대여·기간 겹침·연체·수령/반납), 스키마, 화면, 테스트 시나리오는 새로 작성했습니다.
