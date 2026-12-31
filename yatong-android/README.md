# 📱 야통이 안드로이드 앱

웹 야통이(`../yatong/`)를 감싸는 네이티브 래퍼. 매통이 안드로이드 앱(`../callnote-android/`)을
패키지명·주소만 바꿔 그대로 가져온 것이라 동작 방식·권한·한계가 같다.

```
통화 종료 감지 → 6초 뒤 미디어저장소에서 새 통화 녹음 탐색
  → 백그라운드 WebView에 녹음 주입 → 웹앱이 AI로 정리해 "확인 필요" 주문으로 저장
  → 알림 탭 또는 앱을 열어 확인
```

- 패키지: `ga.mrhomes.yatong` (매통이와 함께 설치 가능)
- 화면: https://land3lab.github.io/mrhomesga/yatong/ 를 WebView로 표시 — 웹을 고치면 앱에도 반영
- 빌드: `.github/workflows/yatong-android-build.yml` → main 에 push 되면 릴리스 `yatong-android` 에 `yatong.apk` 게시
- 서명 키(`release-key.jks`)는 매통이와 같은 개인 사이드로드용 키다. 보안 주의는 `../callnote-android/README.md` 참고.

## 설치

1. GitHub Releases → `yatong-android` 에서 `yatong.apk` 다운로드 → 설치
2. 첫 실행 시 전화·통화기록·알림·음악/오디오 권한 허용
3. 앱 안 ⚙️ 설정에서 Gemini API 키 입력
4. 갤럭시 전화 앱 → 설정 → 통화 녹음 → 자동 녹음 켜기
