# 인증 API

로그인 상태·프로필 등 값은 [로그인 후 상태](/guide/auth/session-state)를 참고하세요.

## 로그인

| 메서드 | 설명 |
|--------|------|
| [`SignInAnonymouslyAsync`](/guide/auth/anonymous) | 게스트 로그인 |
| [`SignInWithGoogleAsync`](/guide/social/google/signin) | Google 로그인 · Android·iOS 네이티브 |
| [`SignInWithGoogleIdTokenAsync`](/guide/social/google/signin-token) | Google 로그인 · 커스텀 ID 토큰 |
| [`SignInWithAppleAsync`](/guide/social/apple/signin) | Apple 로그인 · 플랫폼 자동 |
| [`SignInWithAppleIdTokenAsync`](/guide/social/apple/signin-token) | Apple 로그인 · 커스텀 ID 토큰 |
| [`TriggerAutoLoginAsync`](/guide/auth/auto-login) | 저장된 세션으로 자동 로그인 |
| [`RestoreSessionAsync`](/guide/auth/restore-session) | 저장된 토큰으로 세션만 복원 |

## 계정 연동

| 메서드 | 설명 |
|--------|------|
| [`LinkGoogleToGuestAsync`](/guide/social/google/link) | 익명 계정에 Google 연동 · Android·iOS 네이티브 |
| [`LinkGoogleToGuestWithIdTokenAsync`](/guide/social/google/link-token) | 익명 계정에 Google 연동 · 커스텀 ID 토큰 |
| [`LinkAppleToGuestAsync`](/guide/social/apple/link) | 익명 계정에 Apple 연동 · iOS 네이티브 |
| [`LinkAppleToGuestWithIdTokenAsync`](/guide/social/apple/link-token) | 익명 계정에 Apple 연동 · 커스텀 ID 토큰 |
| [`LinkGoogleNativeAsync`](/guide/social/google/add) | 로그인된 계정에 Google 추가 연동 · Android·iOS 네이티브 |
| [`LinkGoogleWithIdTokenAsync`](/guide/social/google/add-token) | 로그인된 계정에 Google 추가 연동 · 커스텀 ID 토큰 |
| [`LinkAppleNativeAsync`](/guide/social/apple/add) | 로그인된 계정에 Apple 추가 연동 · iOS 네이티브 |
| [`LinkAppleWithIdTokenAsync`](/guide/social/apple/add-token) | 로그인된 계정에 Apple 추가 연동 · 커스텀 ID 토큰 |
| [`UnlinkGoogleAsync`](/guide/social/google/unlink) | 계정에서 Google 연동 해제 |
| [`UnlinkAppleAsync`](/guide/social/apple/unlink) | 계정에서 Apple 연동 해제 |

## 로그아웃 · 보안

| 멤버 | 설명 |
|------|------|
| [`SignOutFullyAsync`](/guide/auth/logout) | 전체 로그아웃 |
| [`GetBanInfoAsync`](/guide/auth/ban#manual-lookup) | 계정 차단 정보 조회 |
| [`OnDuplicateLoginDetected`](/guide/auth/duplicate-login) | 중복 로그인 감지 이벤트 |
