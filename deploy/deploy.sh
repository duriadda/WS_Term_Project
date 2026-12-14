#!/usr/bin/env bash
# 커밋된 코드를 JCloud 인스턴스에 올리고 서비스를 재시작합니다. (최초 설치는 README의 "JCloud 배포" 참고)
# 사용법: SSH_KEY=~/키파일.pem ./deploy/deploy.sh
# - git archive로 커밋된 파일만 보내므로 .env, data/(DB), node_modules는 전송되지 않습니다.
set -euo pipefail

HOST="${DEPLOY_HOST:-ubuntu@s.jedutools.io}"
PORT="${DEPLOY_PORT:-10059}"
KEY="${SSH_KEY:?SSH_KEY 환경변수에 SSH 키 파일 경로를 지정하세요}"
APP_DIR=/home/ubuntu/equipment-rental
SSH=(ssh -i "$KEY" -p "$PORT" -o IdentitiesOnly=yes "$HOST")

cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain)" ]; then
  echo "커밋하지 않은 변경이 있습니다. 커밋한 뒤 배포하세요." >&2
  exit 1
fi

echo "▶ 배포할 커밋: $(git rev-parse --short HEAD)"
git archive --format=tar HEAD | "${SSH[@]}" "mkdir -p $APP_DIR && tar -x -C $APP_DIR"
"${SSH[@]}" "set -e; cd $APP_DIR && echo $(git rev-parse HEAD) > REVISION && npm ci --omit=dev --no-audit --no-fund \
  && sudo systemctl restart equipment-rental && sleep 2 && curl -fsS http://127.0.0.1:3000/api/health && echo"
echo "▶ 완료: http://s.jedutools.io:20059/rental/"
