// 배포 빌드 시 .github/workflows/dongne-pages.yml이 아래 자리표시자를
// GitHub Secrets의 DATA_GO_KR_KEY 값으로 치환해 config.js를 생성한다.
// 주의: 자리표시자는 이 대입문 한 곳에만 둔다. 주석에 또 쓰면 그 주석 줄에도
//       키가 그대로 남아 배포본 소스에서 키가 두 번 보인다(빌드가 검사한다).
window.DATA_GO_KR_KEY = "__DATA_GO_KR_KEY__";
