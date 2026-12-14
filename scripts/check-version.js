// node:sqlite와 --env-file-if-exists 옵션을 쓰므로 Node.js 24.x가 필요합니다.
if (Number(process.versions.node.split('.')[0]) !== 24) {
  console.error(`Node.js 24.x가 필요합니다. 현재 버전: ${process.version}`);
  process.exit(1);
}
