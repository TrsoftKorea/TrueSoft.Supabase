# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

TrueBase SDK — Unity UPM package (`com.truesoft.supabase`) for integrating Supabase services into Unity games. Targets Unity 2022.3+. Written in C# 11+. Distributed via Git URL, no npm/build scripts — Unity compiles the source directly.

## Supabase 프로젝트 규칙

**SQL 변경은 아래 라이브 프로젝트 전부에 Supabase MCP로 적용한다.** 한 곳만 고치면 갈라진 차이가 다음 온보딩에서야 드러난다.

| 프로젝트 | ref |
|----------|-----|
| ProjectR (DefenceR) | `wxivrmvtpufeczltward` |
| DevilSlayer | `owumqjyctqhuyailqutd` |
| 대기 1 | `cpxlwmsrcinkmbmgbsrg` |

**사용자가 "새 프로젝트에 SDK를 적용했다"고 알리면 이 표에 추가하고, 이후 SQL 변경 대상에 함께 넣는다.** 표에 없는 Supabase 프로젝트는 건드리지 않는다. 콘솔의 "새 프로젝트 만들기"로 꺼낼 대기 프로젝트는 `node "Tools~/StandbyProject/prepare.mjs"` 로 준비한다 — 이 표에도 저절로 더해진다(사용법은 그 폴더의 README).

`Samples~/DatabaseSetup/SQL/player/install.sql`이 유일한 캐노니컬 소스다. 프로젝트별 분기 SQL을 만들지 않고, 라이브 DB와 파일이 어긋나면 파일을 기준으로 수렴시킨다. 어긋났는지는 `node "Tools~/LiveCheck/check.mjs"`(DB 구조·함수 본문·서버 함수 코드를 표의 게임 전부와 대조)로 본다 — SQL·서버 함수를 올린 뒤 돌리고, 게시 버튼도 서버 파일이 든 게시 전에 돌린다.

## Unity-Specific Rules

- **Never create `.meta` files manually.** Unity auto-generates them for every asset. Adding them by hand causes conflicts.
- 패키지 빌드 스크립트는 없다 — Unity가 임포트 시 C# 소스를 직접 컴파일한다. 컴파일·규칙 검사는 아래 `Tools~` 도구(CoreCompileCheck·PlayerCompileCheck·SdkAudit·FailReasonCheck)로 한다.
- 동작 시험 러너는 없다. 동작 확인은 `Samples~/Examples/ExampleSupabaseScenarios.cs`(Play Mode 단축키 시나리오)로 한다.
- **Core 레이어 컴파일 검증**: `Runtime/Core/`는 UnityEngine 의존이 0(`noEngineReferences: true`)이라 Unity 없이 `dotnet build Tools~/CoreCompileCheck/CoreCompileCheck.csproj`로 컴파일 오류를 즉시 확인할 수 있다. Core 변경 후 실행 권장(경고 0 = 정상). `Runtime/Unity/`·`Editor/`는 UnityEngine 의존이라 이 도구로 검증 불가 — Unity 재컴파일 필요.
- **플랫폼 전용 코드 컴파일 검증**: 유니티 에디터 컴파일은 빌드 대상과 무관하게 `UNITY_EDITOR`가 켜져 `#if UNITY_IOS && !UNITY_EDITOR` 안쪽을 **한 번도 컴파일하지 않는다**(에디터 "오류 0"은 그 코드를 본 것이 아니다). 플랫폼 분기·IAP·`Runtime/Unity/PlayNanoo`를 고쳤으면 `bash "Tools~/PlayerCompileCheck/run.sh"`로 Android·iOS 플레이어 조건 컴파일을 돌린다. 사용 조건은 `Tools~/PlayerCompileCheck/README.md`.
- **규칙 정적 검사**: `dotnet run --project Tools~/SdkAudit` — 작업이 끝나면 Stop 훅이 `--if-changed` 로 자동 실행한다(검사 대상 경로가 바뀌었을 때만). **이 파일(CLAUDE.md)과 스킬도 검사 대상이다**(가리키는 API·사유가 실존하는지). 그 밖에 공개 표면(`internal` 멤버·`Try` 접두어·result 타입), 파사드 리셋 대칭성, 문서 정합성(없는 API·시그니처·기본값·`SupabaseReason` 표기), 문서 형식(알림 문법·헤딩 괄호·책갈피 누락·수식어·코드 우선), 가이드 페이지 꼴·표 꼴·용어·링크(규칙은 `.claude/rules/docs.md` 0·13·14절), 샘플 최신성, 미참조 공개 API, `install.sql` 설치 순서와 cron 등록 누락, Edge Function 끼리 복사해 둔 공통 구간(`═══ BEGIN 이름 ═══`)의 일치, 콘솔 서버·엣지 함수가 부르는 DB 함수·표가 `install.sql`에 있는지와 `verify.sql` 허용 목록의 일치, 이 파일의 구조 목록(어셈블리·Edge Function·Core 서비스·파사드·에디터 메뉴) 누락, 요청 본문을 익명 객체로 직렬화하는 곳(IL2CPP 기기에서 `{}`로 나감), 값을 돌려주지 않는(`returns void`) DB 함수를 빈 응답 허용(`allowEmptyBody: true`) 없이 부르는 곳(성공이 실패로 보임), 서버 응답 본문·HTTP 상태 글을 실패 사유로 그대로 넘기는 곳(게임의 `Reason`이 늘 `Unknown`), 지금까지 나간 SDK가 부르는 DB 함수·인자·실행 권한·서버 함수·표 칸이 `install.sql`에 남아 있는지(R23, 아래 「옛 빌드 호환」)를 검사한다. Roslyn 구문 파싱이라 `Runtime/Unity`도 UnityEngine 없이 본다. 파사드·공개 API·문서·`install.sql`을 손댄 뒤 실행한다. 규칙의 예외는 검사기에 반영해야 오탐이 안 난다 — `Tools~/SdkAudit/README.md`의 예외 표 참고.

## Architecture

The SDK has three layers:

**Core** (`Runtime/Core/`) — platform-agnostic, no Unity engine references:
- `Abstractions/` — `ISupabaseHttpClient`, `ISupabaseJsonSerializer` interfaces
- `Auth/` — `SupabaseAuthService`, `SupabaseAnonymousRecoveryService`, `SupabaseSessionChangeKind`
- `Config/` — `SupabaseOptions` (project URL, keys, table names, defaults)
- `Data/` — individual REST services (`SupabaseUserDataService`, `SupabaseRemoteConfigService`, `SupabaseMailboxService`, `SupabaseLeaderboardService`, `SupabaseMatchResultService`, `SupabaseCouponService`, `SupabaseChatService`, `SupabaseIAPService`, `SupabaseEdgeFunctionsService`, `SupabasePublicProfileService`, `SupabaseServerTimeService`, `SupabaseUserSessionService`, `SupabaseFriendService`, `SupabaseMatchLobbyService`, `SupabaseCustomerCenterService`, `SupabasePushService`, `SupabaseAppStatusService`)
- `Models/` — `SupabaseSession`, `SupabaseUser`, `SupabaseResult<T>`

**Unity** (`Runtime/Unity/`) — Unity-specific wrappers:
- `Supabase.cs` — static entry point, all public-facing API
- `SupabaseSDK.cs` — **`internal static class`**, all implementation. 어셈블리 밖(샘플·게임)에서는 보이지 않는다
- `SupabaseBridge.cs` — 어셈블리 밖 통합 런타임이 SDK 내부에 훅을 꽂는 전용 진입점. PlayNANOO 인터셉터·IAP 인터셉터·세이브 브리지 등록이 여기 있다. 게임이 부르는 API가 아니다
- `Config/SupabaseSettings.cs` — ScriptableObject for static values (URL, keys, table names). Must be saved to `Assets/Resources/SupabaseSettings.asset`.
- `Config/SupabaseRuntime.cs` — MonoBehaviour for scene lifecycle: RemoteConfig per-key polling, UserSave auto-sync. **로그인은 자동 실행되지 않음** — 개발자가 `Supabase.TriggerAutoLoginAsync()` 또는 직접 로그인 API를 원하는 타이밍에 호출. `public class` (non-sealed), `protected virtual Awake()` — 상속 가능. Optional but recommended.
- `Config/SupabaseUnityBootstrap.cs` — Auto-bootstraps from `Resources/SupabaseSettings` if no scene-placed runtime is present. Async APIs internally await initialization.
- Facades (`UserSavesFacade`, `RemoteConfigFacade`, `MailboxFacade`, `LeaderboardFacade`, `CouponFacade`, `ChatFacade`, `ServerFunctionsFacade`, `FriendFacade`, `MatchLobbyFacade`, `MatchResultFacade`) — high-level wrappers. **전부 `internal`**이며 `SupabaseSDK`의 `internal` 프로퍼티로만 접근한다 — 게임은 `Supabase` 파사드만 본다. `ChatFacade`는 구독 폴링(`ChatSubscription`)까지 들고 있다
- **게임이 직접 쓰지 않는 타입은 `internal`로 둔다.** HTTP·JSON 구현, 부트스트랩, 로그인 브리지, 로그인 결과 DTO가 여기 해당한다. 게임에 남는 공개 타입은 게임이 **직접 인스턴스를 들고 있는 것**(`ChatSubscription`·`RemoteConfigListener`·IAP 파사드·`StaticUserSave`·`SupabaseSettings` 등)뿐이다
- `Auth/Anonymous/DeviceFingerprintProvider.cs` — fingerprint for anonymous recovery
- `Auth/Google/` — `GoogleLoginBridge`, `NativeGoogleLoginProvider`. Android는 `Plugins/Android/GoogleLoginPlugin.java`(Credential Manager, 게임 빌드 때 함께 컴파일), iOS는 같은 브릿지가 `GoogleIosOAuth`(PKCE·토큰 교환) + `Plugins/iOS/TrueSoftGoogleLogin.mm`(기본 로그인 창)으로 처리
- `Auth/Apple/` — `AppleLoginBridge`, `AppleLoginResult` for Sign in with Apple
- `Http/UnitySupabaseHttpClient.cs` — `UnityWebRequest` implementation of `ISupabaseHttpClient`
- `Json/UnitySupabaseJsonSerializer.cs` — Newtonsoft.Json implementation of `ISupabaseJsonSerializer`

**Editor** (`Editor/`) — Unity editor tooling. 메뉴는 전부 `TrueSoft > Supabase` 아래에 있다:
- `설정 에셋 만들기` — `SupabaseSettings.asset` 생성 (`SupabaseSetupMenu.cs`)
- `씬에 런타임 오브젝트 만들기` — 씬에 `SupabaseRuntime` 배치 (`SupabaseSetupMenu.cs`)
- `클래스 생성/유저 데이터` — PostgREST OpenAPI 스키마에서 Row 클래스 생성 (`UserSaveClassGeneratorWindow.cs`)
- `클래스 생성/리더보드` — 리더보드 Row 클래스 생성 (`LeaderboardRowClassGeneratorWindow.cs`)
- `클래스 생성/원격 설정` — 원격 설정 클래스 생성 (`RemoteConfigClassGeneratorWindow.cs`)

### Assembly Definitions

- `TrueBase.Core.asmdef` — Core only, no UnityEngine references
- `TrueBase.Unity.asmdef` — Unity layer, depends on Core
- `TrueBase.Unity.IAP.asmdef` — IAP 파사드. `defineConstraints: TRUESOFT_IAP_AVAILABLE`(= `com.unity.purchasing` **5.0.0 이상**)이라 패키지가 없거나 4.x면 이 어셈블리만 통째로 빠지고 나머지는 그대로 컴파일된다. `UNITY_IAP_V5_1`(iOS SK1 강제용)도 여기 `versionDefines`에서 나온다. **Unity IAP 4 경로는 제거했다**(2026-09-22) — 유니티가 IAP 4 지원을 종료해 Billing Library 갱신이 끊겼다
- `TrueBase.Unity.PlayNanoo.asmdef` — PlayNANOO 병행 런타임. `defineConstraints: TRUEBASE_PLAYNANOO`(`Editor/IAPDefineSync.cs` 가 프로젝트에 `PlayNANOO*` DLL 이 있으면 켬)라 PlayNANOO 가 없으면 통째로 빠진다. 아래 「Samples」 절 참고
- `TrueBase.Editor.asmdef` — Editor tools only

## Key Concepts

### SupabaseResult\<T\> and Try API Pattern

게임에 공개하는 API는 `Supabase` 파사드의 **접두어 없는 메서드**(`Supabase.GetMailsAsync()` 등)이며, **항상 result 타입을 반환**한다:
- **값·데이터를 돌려주는 호출** → `SupabaseResult<T>` (`.IsSuccess`·`.Data`로 분기)
- **성공/실패만 알리는 액션** → `SupabaseResult` (암묵적 `bool` 변환 제공 → `if (await Supabase.Xxx())` 패턴 동작, 실패 사유 포함)

실패 사유는 두 가지로 노출된다: **타입 안전 분기는 `.Reason`(`SupabaseReason` enum, `Runtime/Core/Models/SupabaseReason.cs`)**, **원문·로깅은 `.ErrorCode`(string)**. `Reason`은 `ErrorCode` 문자열에서 `SupabaseReasonMap.FromErrorCode`로 매핑되며(문자열 값 기준이라 호출부가 상수든 raw든 인식됨), 카탈로그 밖 동적 사유는 `Unknown`. `.Fail(...)`에 넘기는 인자는 여전히 문자열(`ErrorCode` 원문)이다. 카탈로그는 전부 Core에 있다(`SupabaseErrorCode` 상수·`SupabaseReason` enum·`FromErrorCode` 모두 `Runtime/Core/Models/`). **`SupabaseErrorCode` 상수는 `internal`(SDK 전용)** — 게임은 `SupabaseReason` enum(`.Reason`)으로만 분기하고, 실패 원문은 `.ErrorCode` 문자열로 읽는다. Core 밖 SDK 계층(TrueBase.Unity·TrueBase.Unity.IAP)은 `InternalsVisibleTo`로 `SupabaseErrorCode`에 접근한다(`Runtime/Core/Models/SupabaseErrorCode.cs` 상단). 새 사유를 추가할 때 할 일은 넷이다 — ① `SupabaseErrorCode` 상수 ② `SupabaseReason` enum 멤버 ③ `docs~/guide/api/fail-reasons.md` 카탈로그 ④ 아래 로그 레벨 분류 판단(`IsExpectedFailureReason`). `FromErrorCode` 스위치는 상수를 직접 참조(`SupabaseErrorCode.X => SupabaseReason.X`)하므로 손댈 필요가 없고, 에러코드 문자열은 상수에만 존재한다. 상수가 Core에 있어 Core 서비스도 raw 문자열 대신 `SupabaseErrorCode.X`를 쓴다(카탈로그 밖 저수준 검증 사유만 raw 문자열 유지). 갱신 후 `dotnet run --project Tools~/FailReasonCheck`로 정합성·죽은 사유를 자동 검증한다.

**실패의 로그 레벨은 "누구 탓인가"로 정한다.** `SupabaseSDK.IsExpectedFailureReason`에 등록된 사유는 `Debug.Log`(일반)로, 나머지는 `Debug.LogError`로 나간다. 게임이 문구로 안내할 사유를 콘솔에 빨갛게 띄우면 진짜 오류가 묻히기 때문이다.

| 분류 | 예 | 로그 |
|------|-----|------|
| 유저가 입력·상태 때문에 정상 거절됨 | 글자 수 초과, 채팅 차단 중, 쿨타임, 쿠폰 코드 틀림·이미 사용 | 일반 |
| 게임·설정이 잘못됨 | 없는 채널 코드, 프로필에 서버 없음, 등록 안 된 리더보드 필드 | Error |
| 인프라 문제 | 네트워크, 파싱 실패 | Error |

**새 사유를 추가할 때 이 분류를 함께 판단한다.** 유저 탓이면 `IsExpectedFailureReason`의 switch에 추가한다. `LogAndReturnResult`를 거치는 API는 자동 적용되지만, `LogApiResult`를 직접 부르는 곳은 `errorOnFail: !IsExpectedFailureReason(...)`을 명시해야 한다.

**사유가 있으면 반드시 `IsSuccess = false`로 반환한다.** 호출자가 `Reason`을 확인할 수 있어야 하기 때문이다. 오류가 아닌 상황도 예외 없이 실패로 내보낸다 — 유저 세이브 저장 2종(`SaveNowAsync`·`RequestSave`)은 보낼 변경분이 없으면 `UserSaveNoChanges` 실패를 반환한다(`SaveNowAsync`의 `SupabaseSaveResult.IsSaved`는 이 경우까지 저장 완료로 본다). 이런 사유를 내부에서 다시 소비하는 코드(예: `LoadAsync`의 로드 후 초기 저장)는 `Reason`으로 걸러 경고 로그를 내지 않는다. 사유 없는 성공은 `SupabaseResult.Ok`뿐이다.

**bare value(`Task<string>`·`T`·리스트 원본 등)를 직접 반환하지 않는다. 공개 메서드에 `Try` 접두어를 쓰지 않는다.** 호출자가 성공/실패와 "결과 0개 vs 조회 실패"를 항상 구분할 수 있어야 한다.

적용 범위는 **게임이 직접 부르는 모든 공개 API**다 — `Supabase.*`, `SupabaseIAP.*`, `StaticUserSave<TRow>`의 공개 메서드, 생성기가 emit하는 래퍼, `RemoteConfig<T>`. 배선 전용인 `SupabaseBridge`는 게임 API가 아니라 대상이 아니다.

핸들을 돌려주는 팩토리(`CreateListener()` 등)는 런타임에 실패할 여지가 없어 result로 감싸지 않는다. `[RemoteConfigKey]` 누락처럼 개발 실수는 예외로 던진다.

**읽기 API를 팩토리로 감싸지 않는다.** 해제할 것도 상태도 없는 읽기는 정적 메서드 하나로 노출한다 — 게임이 필드를 들고 있을 이유가 없고, 클로저가 인자를 가둬 두면 같은 키에 설정이 다른 인스턴스를 만들 수 있는 것처럼 보이지만 실제로는 키 단위 설정을 서로 덮어쓴다.

`SupabaseResult`(액션)와 `SupabaseResult<T>`(데이터)는 하나의 타입 계층이다 — `SupabaseResult<T>`가 `SupabaseResult`를 상속하며, `SupabaseCallResult` 같은 별도 타입은 없다.

**`Supabase` 파사드에는 게임에 공개하는 API만 둔다(`internal` 멤버 금지).** 파사드에 내부 배선을 섞으면 게임이 볼 공개 표면이 흐려진다. 배선을 둘 곳은 호출자가 어디 있느냐로 갈린다.

| 호출자 | 참조 대상 |
|--------|-----------|
| 어셈블리 안(`Runtime/Unity`) | `SupabaseSDK`를 직접 |
| 어셈블리 밖(`Samples~`·통합 런타임) | `SupabaseBridge` |

`SupabaseSDK`는 `internal`이라 어셈블리 밖에서 보이지 않는다. 밖에서 필요한 배선은 **`Supabase`가 아니라 `SupabaseBridge`에** 추가한다.

구현·로깅은 `SupabaseSDK`의 내부 계층이 담당한다: `SupabaseSDK.TryXxxAsync()`가 실제 호출 + 고정 태그(`[Supabase.UserData.LoadAttributed]` 등) 로깅 후 `SupabaseResult`/`SupabaseResult<T>`를 반환하고, 파사드 `Supabase.XxxAsync()`는 그 결과를 그대로 돌려준다. 실패 사유는 `SupabaseErrorCode` 상수를 우선 사용하고, 없으면 추가한다. 이 규칙은 `Supabase.*`뿐 아니라 `StaticUserSave<TRow>`의 공개 메서드와 생성기가 emit하는 래퍼에도 동일 적용된다.

### account_id vs user_id

- `account_id` = `auth.users.id` — the current login session identity. Changes on re-auth/account swap.
- `user_id` — persistent player ID that survives re-authentication. Used for audit, analytics, and withdrawal handling.
- Game reads/writes always use `account_id` (matched by RLS `auth.uid()`). `user_id` is for ops tooling only.
- On account deletion, the DB row keeps `user_id` but `account_id` is set to NULL. Re-signup creates a **new row**; old saves are not auto-restored.

### User Saves (Diff Patching)

- Decorate C# fields with `[DataColumn("db_column_name")]` to map to PostgREST columns. Omit the argument to use the member name as the column name.
- Game-facing user-save API은 **`Supabase` 파사드**다: `LoadUserSaveAsync()`·`SaveNowAsync()`·`RequestSave()`·`DeleteUserSaveAsync()` (모두 result 타입 반환, `Try` 접두어 없음)와 저장 실패 알림 `OnSaveStatusChanged`. 행 존재 보장·전체 저장은 로드·저장 경로가 알아서 처리하므로 파사드에 없다. 구현은 `StaticUserSave<TRow>`의 동명 메서드이고, 파사드는 `IUserSaveOperations`(`Runtime/Unity/IUserSaveOperations.cs`)로 위임한다 — 서브클래스가 생성자에서 `SupabaseSDK._userSave`에 자신을 등록한다. **생성 클래스에는 `Row`와 정적 프로퍼티(+`MarkDirty`)만 emit한다** — 조작 API 래퍼를 다시 넣지 말 것. SDK가 저장 API를 바꿔도 생성 파일이 깨지지 않게 하려는 의도적 분리이며, 생성 파일은 DB 컬럼이 바뀔 때만 재생성한다. 로드 완료는 `await LoadAsync()` 반환으로 감지(별도 완료 이벤트 없음). `LoadAsync()`는 `SupabaseLoadResult`(SupabaseResult 파생, `Runtime/Core/Models/SupabaseLoadResult.cs`)를 반환하며 `.IsNewUser`(신규 유저=DB 행 없던 최초 로드 또는 콘솔 초기화 뒤 첫 로드 여부, 호출에 묶여 불변)로 신규 유저 후처리를 분기. 로드 전 초기값(fallback): 로그인 후·로드 전에 **컬렉션(jsonb) 컬럼**에 값을 세팅하면 로드 시 병합. **Auto\* 컬렉션(AutoList·AutoDict·2D)은 요소 단위 병합** — 서버에 **비기본값**이 든 인덱스·키는 유지, **서버에 없거나 값이 기본값**인 슬롯/키만 fallback으로 채움(리스트 3→4 확장 시 기존 실제값 유지, 빈/기본 슬롯만 채움). "기본값"은 `[AutoDefault]`(없으면 타입 기본값) 기준, 참조 타입 원소는 값 비교 불가라 서버 인스턴스 있으면 유지. 서버 SQL NULL이면 fallback 전체 적용. 스칼라 미지원(DB DEFAULT). 내부: `DataSchema.MergeServerOverFallback`가 `ApplyRow`에서 병합 — Auto\* 멤버는 복제본에 `[AutoDefault]` 레시피 복원(JSON 복제로 소실) 후 `IAutoDefaultable.FillMissingFrom`으로 채움. fallback 미설정 시 `CopyInto`와 동일.
- Auto-syncs on dirty with cooldown. Use `RequestSave()` or `SaveNowAsync()` for critical moments (scene change, logout, app quit). 세이브 타입을 모르는 내부 훅은 `SupabaseSDK.TrySaveAllAsync()`를 쓴다 — 파사드에 없다.
- The attributed-load / diff-patch building blocks (`TryLoadUserDataAttributedWithRowStateAsync`, `TryPatchUserDataDiffAsync`) live on `SupabaseSDK` only — `StaticUserSave` uses them to send only changed fields and skip the network when nothing changed. 파사드에는 노출하지 않는다.
- **Newtonsoft.Json:** SDK uses Newtonsoft.Json for deserialization. `[DataColumn("other_name")]` changes the select/PATCH key but does NOT change deserialization. If DB column name ≠ C# field name, also add `[JsonProperty("db_column_name")]`.

### Remote Config (Cold Start Pattern)

- No HTTP on app start. Config is lazy-loaded on first `RemoteConfig<T>.GetAsync()`/`CreateListener()` call.
- 캐시 유효 시간은 `maxStale`(0이면 그 키에 앞서 지정한 값, 없으면 300초). 지나면 `GetAsync`는 서버 응답을 기다려 새 값을 돌려준다. 낡은 값을 먼저 주고 뒤에서 갱신하는 경로는 리스너의 첫 조회만 쓴다.
- `RemoteConfigFacade`는 다른 파사드와 달리 로그인·로그아웃에도 버리지 않는다. 게임이 들고 있는 리스너의 구독을 쥐고 있어 버리면 리스너가 조용히 죽는다 — 받아 둔 값만 `ResetCache`로 비우고, 값이 같으면 리스너가 콜백을 부르지 않는다.
- Per-key background polling via `CreateListener(pollInterval)` (0 = no polling). `SupabaseRuntime` ticks polls in `Update`. 주기는 키마다 따로지만 요청은 하나다 — 만기된 키와 남은 시간이 주기의 절반 이하인 키를 모아 한 번에 묻는다.
- 게임 표면은 `RemoteConfig<T>` 둘뿐이다: `GetAsync()`(1회 읽기, `SupabaseResult<T>` 반환), `CreateListener()`(변경 시 콜백). 자주 읽어야 하면 게임이 리스너 콜백에서 자기 필드에 담아 두고 그 필드를 읽는다 — SDK가 값을 들고 있어 주는 경로(구 `CreateBinding`)는 없앴다. 첫 fetch 전에 `null`을 돌려줘 게임이 NRE를 맞는 구조였고, 리스너 + 필드 하나면 같은 일을 게임 기본값으로 안전하게 할 수 있기 때문이다.
- Design: group related settings into one key as a JSON object (`{"stamina":{...},"battle":{...}}`), not one key per scalar.

### Authentication Flows

파사드 메서드에는 `Try` 접두어가 없다. `SupabaseSDK`의 동명 `Try*`는 내부 구현이다.

- Anonymous sign-in: `Supabase.SignInAnonymouslyAsync()`
- Google OAuth (Android·iOS): `SignInWithGoogleAsync()` via `GoogleLoginBridge` — Android는 Play Services(`googleWebClientId`), iOS는 기본 로그인 창 + PKCE(`googleIosClientId`, Supabase Google Client IDs에 iOS ID 추가 필요)
- Google OAuth (iOS/custom): `SignInWithGoogleIdTokenAsync(idToken)`
- Apple OAuth (ID token): `SignInWithAppleIdTokenAsync(idToken, rawNonce)` — 외부 SDK 없이 토큰 직접 전달
- Guest → Google linking: `LinkGoogleToGuestAsync()` or `LinkGoogleToGuestWithIdTokenAsync()`. Must use these — calling plain `SignInWithGoogleAsync` from an anonymous session returns `anonymous_session_requires_explicit_link`.
- Guest → Apple linking: `LinkAppleToGuestWithIdTokenAsync(idToken, rawNonce)`
- Session restore (수동): `Supabase.TriggerAutoLoginAsync()` — 자동 실행 없음, 원하는 타이밍에 직접 호출. **세션 복원만 하고 UserSave 로드는 안 함**(수동 로그인과 동일하게 성공 후 `Supabase.LoadUserSaveAsync()` 직접 호출). 내부 orchestration은 `SupabaseSDK.TryTriggerAutoLoginAsync`(로그인+`OnAfterAutoLoginAsync` 훅), `SupabaseRuntime`이 훅 등록
- Sign-out: `SignOutFullyAsync()` (handles Android Google native logout + Supabase signout + anonymous recovery upsert).

### Table Names

All REST table names are configurable in `SupabaseSettings` and default in `SupabaseOptions`. Columns and query shape within each table are currently fixed in service code. Schema: `public` by default; use `schema.table` form for other schemas.

## Database Schema

스키마 전체가 `Samples~/DatabaseSetup/SQL/player/install.sql` 한 파일에 있습니다. Supabase SQL Editor에 붙여넣고 한 번 실행하면 설치가 끝납니다. `verify.sql`은 설치 검증용입니다.

절 구성은 다음과 같습니다. 1~23은 기능별 스키마이고 **24는 반드시 마지막**입니다.

1. 게임 서버 — game_servers + ts_default_server_id + ts_server_now + game_settings(게임 시간대 1행, 운영 콘솔 "설정 › 일반". **날짜를 자르는 곳은 전부 ts_game_time_zone()·ts_game_today() 를 쓴다** — 통계·대시보드 오늘·탈퇴 자정·콘솔 날짜 검색·새 우편 예약·새 리더보드 회차. `'Asia/Seoul'` 을 직접 쓰지 않는다. 날짜별 기록은 쌓을 때 날짜가 정해지므로 바꾸면 그 뒤부터 새 기준. 같은 행의 default_language 는 기본 언어 — 우편·푸시 문구·자주 묻는 질문의 언어 표시 없는 제목·본문의 언어로, 콘솔 입력 화면 표시 전용이다. 보낸 우편은 그때의 값을 mails.base_language 에 남기고, SDK(우편·점검 안내)와 push-send 는 기기 언어 글이 없고 기기 언어가 이 언어가 아니면 영어 글 → 기본 칸 순으로 고른다 — 점검 안내는 ts_app_status, 푸시는 ts_push_claim 이 default_language 를 함께 돌려준다. 같은 행의 playnanoo 는 플레이나누 병행 여부 — 콘솔 마스터만 바꾸고(admin-api), 켜면 고객센터 웹 계정 삭제와 게스트 자동 정리를 하지 않는다)
2. 플레이어 프로필 — user_profiles(플레이어는 직접 못 쓴다 — 쓰기는 전부 SECURITY DEFINER 함수. 읽기는 칸 단위 `id·user_id·account_id·server_id·withdrawn_at` 만, 누적 결제액·가입 플랫폼은 안 보인다. 칸을 새로 읽게 하면 2절·24절 grant 와 verify.sql 에 함께 더한다) + display_names + user_sessions(중복 로그인 토큰 + 동시접속자용 생존 신호 last_seen_at — SDK 접속 신호(60초 고정, ts_session_heartbeat)와 세이브 저장(4절 ts_user_data_session_guard)이 찍는다. 저장이 이어지는 동안 SDK 는 신호를 미룬다) + user_daily_activity(계정마다 하루 한 줄, 신규·복귀 표시, 영구 보관 — 로그인 ts_after_sign_in 과 날짜가 바뀐 뒤 첫 접속 신호가 ts_record_daily_activity 로 남긴다. 콘솔 "통계"가 ts_admin_activity_stats 로 일일 사용자·복귀·리텐션을 센다. 가입 플랫폼 signup_platform 은 프로필을 처음 만들 때 한 번만 적고 일별 줄에도 같이 둔다 — 그 칸이 생기기 전 계정은 7절에서 남은 흔적(첫 접속·첫 결제 스토어·지금 플랫폼)으로 추정해 채운다, 통계는 이 값으로 거른다) + 금칙어(banned_words: 채팅은 ts_mask_banned_words 로 가리고 닉네임은 display_names 트리거로 거절, 운영 콘솔 "금칙어"에서 관리) + 운영 계정(operator_accounts: 유저 ID 마다 점검 통과·버전 통과·순위와 통계 제외·원격 설정 운영 계정 값·우편 시험 발송 권한, 콘솔 "설정 › 접속" ts_admin_operator_account_*. 판정은 ts_operator_has, 통계·순위에서 뺄 계정은 ts_stats_hidden_accounts — 새로 사용자 수를 세는 통계도 이걸로 거른다. 매출·사용량 MAU 는 그대로 센다)
3. 익명 계정 복구 — recovery tokens + auth triggers
4. 유저 데이터 — save infra (set_updated_at, ts_ensure_my_row) + user_data + field protection + 리스트·딕셔너리 필드 타입(칸 설명 첫 줄 `@type AutoDict<K, V>`, 열거형·클래스 자리는 이름 없이 `enum`·`class` — 이름은 생성기가 CSV·기존 클래스 파일에서 채운다. 콘솔 필드 추가·수정 게시가 admin_set_user_data_field_type 으로 적고, 클래스 생성기는 테이블 구조의 칸 설명으로, 6절 ts_mail_collection_kind 는 ts_user_data_field_type 으로 읽는다. 꼴 검사 ts_schema_field_type_norm) + 저장 전 중복 로그인 거절(트리거 ts_user_data_session_guard — SDK 가 저장 요청 머리글 x-session-token 에 싣는 기기 토큰이 user_sessions 와 다르면 duplicate_login_detected 로 거절, 머리글이 없으면(옛 빌드·콘솔·서버 함수) 통과. 새 저장 표를 만들면 이 트리거도 건다)
5. 계정 관리 — server transfer RPCs + withdrawal RPCs(예약 삭제 시각 = 유예 N일 뒤 게임 시간대(1절 game_settings) 자정) + 탈퇴 취소 토큰 서명 비밀값(설치 때 Vault `withdrawal_cancel_secret` 에 무작위 생성, ts_withdrawal_cancel_secret 로 읽음. 엣지 함수는 공통 구간 `cancel-secret` 로 Secrets 의 CANCEL_TOKEN_SECRET 을 **먼저** 쓴다 — 이미 넣어 둔 게임은 바꾸면 발급된 토큰이 무효) + apple_auth_tokens(탈퇴 시 Sign in with Apple 철회용 refresh token, `apple-token` Edge Function 전용)
6. 우편함 — mails + RPCs + 본인에게 우편(ts_mail_send_to_self — 게임이 플레이어 자신에게 보냄, sender_type 'self'. 조작한 앱도 부를 수 있어 4절 보호 필드에 더하는 아이템은 거절·24시간 50통·p_once_key 를 주면 계정마다 한 번(mail_self_once)) + mail_settings(1행, 만료 우편을 목록에 남겨 두는 일수 — 목록 RLS·정리 크론이 같은 값을 쓴다. 클라이언트는 ts_mail_client_settings로 읽고 운영 콘솔 "설정"에서 바꾼다 — 친구·매치 로비 제한값도 같은 화면). 받기·전체 받기·배지 개수는 보관 기간과 무관하게 만료 우편을 뺀다. 받기(ts_claim_mail_items·ts_claim_all_mail_items)는 SDK 가 보내는 처리기 키(p_client_keys) 밖의 보상을 받음 표시와 같은 처리 안에서 user_data 의 같은 이름 숫자 칸이나 리스트·딕셔너리 칸의 원소(키 `칸[번호]`·`칸.키` — 리스트는 있는 칸에만, 딕셔너리는 없는 키를 만든다)에 서버가 더한다(ts_mail_grant_items, 응답 줄에 granted. 원소는 SDK 가 보내는 원소 표 p_element_spec(DataSchema.GetElementGrantSpec — 원소가 숫자인 칸·키 종류·숫자 종류)에 맞는 것만 지급한다 — 서버는 C# 타입을 몰라 표 없이 쓰면 값이 클래스인 칸이 다음 로드에서 깨진다. 표가 없는 옛 빌드는 원소 지급 안 함. 전체 받기는 원소 때문에 못 받는 우편만 건너뛴다. 판정은 숫자 칸 ts_mail_grantable_columns·원소 ts_mail_element_key, 둘을 합친 ts_mail_grantable_key 를 콘솔 아이템 카탈로그가 쓴다. 게임 안 값은 SDK 가 같은 꼴로 맞춘다 — DataSchema.TryAddServerGrant). 더할 곳도 처리기도 없는 키가 있으면 받기 전체를 되돌린다. p_client_keys 를 안 보내는 옛 빌드는 지급을 게임 처리기에 맡긴다
7. 인앱 결제 — purchases + 테스트·무료 결제 표시(is_test: 애플 Sandbox·구글 purchaseType=0, is_free: 구글 purchaseType 1·2 — 프로모션·광고 보상. 검증 함수가 기록. 매출·대시보드·total_paid_krw 에서 뺀다 — 새로 매출을 세는 곳도 `is_test is not true and is_free is not true` 로 거른다. is_test null = 모르는 것이라 실제로 센다 — 옛 구글 결제는 refund-sync 가 하루 50건씩 다시 물어 채우고 물은 시각을 test_checked_at 에 남긴다. total_paid_krw 는 결제 한 건의 몫 ts_purchase_paid_share 하나로 계산하고, 환불·테스트·무료·금액이 바뀌면 트리거 tr_after_purchase_paid_change 가 "새 몫 − 옛 몫"만 더한다. 콘솔은 구매 내역의 결제 종류 "라이브 · 테스트" 전환으로 나눠 본다) + 원화 환산(fx_rates: 원화 기준 환율표, 9절 cron → `purchase-price-sync` 가 하루 한 번 받음. 결제 확인 함수는 공통 구간 `krw-rate` 로 결제 날짜 이전 4일 안의 값을 쓰고 없으면 그 날짜를 물어 표에 남긴다. 빈 원화 값과 옛 방식 iOS 결제의 빈 금액(공통 구간 `apple-transaction` — App Store Server API, 키 APPLE_IAP_* 3종)은 price-sync 가 채운다. 실행 상태는 purchase_refund_sync('price_sync'). 금액 모르는 결제 수는 ts_admin_revenue_by_country 의 unknown_amount) + 환불 기록(refunded_at, total_paid_krw 에서 차감. 애플은 `purchase-notify-apple` 알림, 구글은 9절 cron → pg_net → `purchase-refund-sync-google`. 마지막 확인 상태는 purchase_refund_sync. 결제 기록보다 먼저 온 애플 환불은 purchase_refund_events 에 남았다가 결제가 기록될 때 붙고, 알림의 서명 시각으로 늦게 온 옛 알림을 버린다. cron 은 Vault 의 `project_url` 이 있어야 돈다 — 프로젝트마다 손으로 등록) + 서버 연결값(바깥 서비스 키 18종을 운영 콘솔 "설정"에서 넣어 Vault `ts_cfg:<키>` 에 암호화 저장. ts_server_config_get·ts_admin_server_config_status·ts_admin_server_config_set, service_role 전용. 엣지 함수는 공통 구간 `server-config` 로 콘솔 값 → Edge Function Secrets 순으로 읽고 1분 캐시. 키 목록 네 곳의 일치는 SdkAudit R16 이 본다. 묶음별 사용 켜기/끄기는 server_config_services — 콘솔 화면 표시 전용이라 엣지 함수는 안 본다)
8. 원격 설정 — remote_config + 운영 계정 값 remote_config_operator_values(키마다 맨 위 항목 단위로 덮음, 게시 단계 없음 — 콘솔 ts_admin_remote_config_operator_*). SDK 는 표 대신 ts_remote_config_get 으로 읽는다(표와 같은 칸·범위 + 원격 설정 권한 운영 계정에 덮은 값). 옛 빌드는 표를 직접 읽어 운영 계정 값을 안 받는다
9. 크론 잡 — 만료 우편 정리 + 탈퇴 유예 지난 계정 삭제(30분마다 ts_withdrawal_sweep_kick → `withdrawal-sweep` Edge Function. 삭제 시각은 5절 ts_withdrawal_deadline 이 게임 시간대(1절 game_settings)의 자정으로 맞춘다. 2시간 넘게 남은 계정이 있으면 ts_withdrawal_overdue_check 가 실패로 끝낸다) + 오래 접속하지 않은 게스트 계정 정리(매시 20분 ts_guest_inactive_sweep — game_settings.guest_inactive_days(기본 365, 0 이면 끔) 동안 접속이 없는 게스트에 삭제 시각을 지금으로 적어 위 탈퇴 정리가 지운다. 게스트는 웹에서 본인 확인이 안 돼 고객센터 웹 「계정 삭제」가 이 일수를 안내한다. 플레이나누 병행 게임(1절 playnanoo)은 정리도 웹 계정 삭제도 하지 않고 안내도 없다) + 구글 환불 확인 + 환율표·빈 결제 금액 채우기(매일 UTC 4시 30분 — pg_cron 시각은 UTC ts_purchase_price_sync_kick → `purchase-price-sync`) + 로그인 설정 반영(매주 월요일 UTC 5시 15분 ts_auth_config_sync_kick → `auth-config-sync`. 콘솔 "서비스 연결"의 구글·애플 값을 Supabase 관리 API 로 로그인 설정에 넣고 애플 Secret Key 를 새로 만든다 — 관리 열쇠 SUPABASE_MANAGEMENT_TOKEN(이 프로젝트 하나, Auth Config·Project Settings 읽기·쓰기)이 없으면 아무것도 안 바꾼다. 값을 바꾸면 admin-api 가 같은 공통 구간 `auth-sync` 로 바로 반영한다. 반영은 더하기만 한다 — 대시보드에서 넣어 둔 값을 지우지 않게. 결과는 purchase_refund_sync('auth_sync'), 매일 ts_auth_config_sync_check(cron 'auth-config-sync-check')가 실패·8일 멈춤을 자동 작업 실패로 드러낸다) + 실행 기록(cron.job_run_details) 7일 정리 + 동시접속자 기록(5분마다 ts_ccu_snapshot → ccu_snapshots 90일 + ccu_daily 일별 요약 영구, 접속 중 판정은 ts_ccu_now 한 곳, 콘솔 대시보드가 ts_admin_ccu 로 읽음) + Supabase 사용량 기록(매시 5분 ts_usage_collect. 요청 수는 DB 가 쿼리마다 세는 실행 횟수(pg_stat_statements)의 누계 차이를 플레이어 역할(anon·authenticated)만 표·DB 함수별로 usage_hourly 에(서버 함수·콘솔이 안에서 부른 service_role 몫은 그 함수 호출로 이미 잡혀 뺀다, 영구, 직전 누계는 usage_stmt_last — 한 번도 성공한 적 없으면 기준만 저장). 통계 초기화(pg_stat_statements_info 의 stats_reset 을 상태 행에 남겨 대조)·쿼리 기록 밀림(직전에 세던 쿼리가 사라졌거나 누계가 줄었음)과 수집이 밀린 시간은 usage_hour_gaps 에 사유를 남겨 화면이 "일부 빠졌을 수 있음"으로 보이고, 여러 시간 밀린 몫은 그 시간들에 고르게 나눈다(일주일까지 — 그 앞은 "기록 없음"). 세던 쿼리가 하나도 안 보이면 0건으로 성공하지 않고 실패로 남긴다. 수집 함수는 실패를 삼켜 상태 행에 적으므로 매시 15분 ts_usage_check(cron 'usage-sync-check')가 실패·멈춤을 자동 작업 실패로 드러낸다. 저장 용량 기록·표 크기 재기가 실패해도 요청 수는 쌓는다. PostgREST 를 거치는 'WITH pgrst_' 쿼리만 세므로 로그인·파일 저장소 요청은 빠진다. 서버 함수 호출 수는 함수마다 맨 앞 공통 구간 `usage-count` 가 ts_usage_count_call 로 1 씩 더한다(OPTIONS 제외) — 새 엣지 함수에도 넣는다. 전송량은 쌓을 때 어림한다: 모든 요청(쓰기·서버 함수 포함)에 응답 머리글 ts_usage_header_bytes(1,000바이트 — 2026-11-03 실측 900~1,060, 게임 요청 전송량의 대부분이 이것이고 더하자 Supabase 사용량 화면과 맞았다) + 본문 어림. 본문은 표 읽기 = 건수 × 그 쿼리가 고른 칸만의 한 줄 JSON 크기(ts_usage_row_size, 다른 표를 붙여 읽으면 한 줄 전체 — 여러 줄을 돌려주는 읽기는 한 줄로 잡혀 작게 나온다), "바뀐 것만 받기"(updated_at > …) = 빈 목록 2바이트, 쓰기·값 없는(returns void) DB 함수 = 0, 그 밖의 DB 함수·서버 함수 = 건수 × usage_target_size 의 잰 크기, 모르면 unsized 로 따로 센다. 기능 묶음 이름은 ts_usage_feature 한 곳. **Supabase 기록(로그) 조회는 쓰지 않는다** — 1시간 범위 한 번에 0.17~0.34GB 를 읽어 매시간이면 무료 한도를 넘긴다, 서버 지표(Metrics API) 송신 바이트는 접속자 0명에도 시간당 수 MB 인 DB 서버 자체 송신이라 쓰지 않는다(둘 다 2026-11-02 실측). 저장 용량(DB 크기·파일 저장 공간)은 같은 실행이 ts_usage_record_size 로 usage_size_daily 에 그날 값을 남긴다(영구). 콘솔 "서버 상태"가 ts_admin_usage 로 읽고 요금이 붙는 항목마다 탭을 나눠 보인다(전송량·서버 함수 호출·월간 활성 사용자·저장 용량). 금액 추정·청구값 보정은 두지 않는다(2026-11-02 사용자 결정). 월간 활성 사용자는 user_daily_activity 의 고유 계정 수(게임 시간대 달력 기준)) (pg_cron·pg_net required, Vault `project_url` 필요)
10. 계정 차단 — user_ban_messages + ban RPCs + TrueBase.Admin 전용 플레이어 조회 RPC(auth.users 포함, service_role만) + 게임 서버 관리 RPC(ts_admin_game_servers_list·ts_admin_game_server_upsert, 코드는 추가 때만·삭제 없음) + 요청 제한(콘솔 "설정 › 접속", 기본 꺼짐. 모든 데이터 요청 앞에서 ts_request_limit_check 가 돈다 — `alter role authenticator set pgrst.db_pre_request`. 로그인한 계정 단위로 쓰기·함수 호출만 세고 로그인 전 요청은 세지 않는다. 읽기·읽기 전용 함수·예외로 끝난 요청은 못 센다(트랜잭션째 되돌려진다) — 쿠폰만 실패를 상태 400 + 오류 꼴 본문의 값으로 돌려줘 센다. 제한 중이면 읽기까지 429(사유 `request_limited` → `SupabaseReason.RequestLimited`). 로그인한 사용자가 부르는 엣지 함수 6개(닉네임·애플 토큰·탈퇴)는 공통 구간 `request-limit` 이 ts_request_limit_ping 을 사용자 로그인으로 불러 같은 검사를 태운다 — 결제 확인 3종은 뺐다(막아도 결제가 대기로 남을 뿐 얻는 게 없고, 스토어 확인이 이미 남용을 막는다). **검사 함수는 anon·authenticated·service_role 실행 권한이 하나라도 빠지면 그 역할의 요청이 전부 실패한다** — 24절 허용 목록·verify.sql 에도 있다) + 다른 기기 로그인 거절(같은 요청 앞 검사가 제한 설정과 상관없이 늘 돈다. SDK 가 데이터 요청마다 싣는 x-session-token 이 user_sessions 토큰과 다르면 읽기·쓰기 모두 409 duplicate_login_detected. 머리글이 없거나 user_sessions·접속 신호·결제 지급 기록 요청이면 통과) + 점검·최소 버전(콘솔 "설정 › 접속", app_gate_settings 1행. 게임은 로그인 전에 ts_app_status(anon 가능)로 최소 판·점검을 읽고 판 비교는 SDK 가 한다. 같은 요청 앞 검사가 로그인한 요청을 중복 로그인 → 최소 판 미만 426 update_required(SDK 가 싣는 x-app-version·x-app-platform 머리글을 ts_version_lower 로 비교, 머리글 없는 옛 빌드는 통과) → 점검 중 503 maintenance_in_progress(켜짐 + 시작 시각 지남, 예상 종료 시각은 안내용) 순으로 거절 — 그 권한의 운영 계정·ts_app_status·결제 지급 기록·로그인 전 요청은 통과. SDK 는 그 응답에서 세션만 끊고(저장된 로그인은 남김) OnUpdateRequired·OnMaintenanceStarted 를 올린다 → `SupabaseReason.UpdateRequired`·`Maintenance`)
11. 유저 데이터 로그 — user_data_logs + change-diff trigger + 운영 콘솔 세이브 되돌리기(ts_admin_user_data_restore_preview·ts_admin_user_data_restore — 로그는 바뀌기 전 값만 남기므로 최신부터 그 로그까지 거꾸로 덧씌워 그 변경 직전 상태를 만든다. 로그 보관 7일이 되돌릴 수 있는 범위) + 운영 콘솔 저장 데이터 초기화(ts_admin_user_data_reset — 게임 칸 전부를 표의 기본값으로. 행을 지우지 않는다: 지우면 플레이나누 병행 게임이 다음 로그인에 옛 데이터를 다시 가져온다. 초기화 시각을 user_data_resets 에 남기고 SDK 가 로드 때 ts_user_data_reset_pending 으로 묻는다 — 그 행의 updated_at 과 같으면(초기화 뒤 저장이 없으면) 나누 비교를 건너뛰어 나누를 초기값으로 덮고 IsNewUser 를 켠다. 저장이 한 번이라도 일어나면 저절로 효력을 잃어 지우는 곳이 없다) + 플레이어 전체 초기화(ts_admin_reset_all_players — 베타 종료용. 모든 계정과 플레이어 데이터 표를 지우고 결제·문의·통계·쿠폰 사용 기록·운영 계정·콘솔 설정은 남긴다(늦은 우편 배달은 멈춤). 운영 계정 판정 ts_operator_has 는 프로필 없이도 계정 번호·연동 계정 번호로 맞춘다 — 초기화 뒤 점검 중 새로 가입한 운영자가 통과하게. 점검 중 + 확인 글자 'DELETE ALL PLAYERS' 일 때만, 콘솔은 마스터 전용. **계정에 딸린 표를 새로 만들면 그 함수의 지울 표 목록에도 더한다**)
12. 어드민 우편 — game_items(등록 방식 source: save = 숫자 데이터 필드 이름, manual = 그 밖. 숫자가 아닌 데이터 필드 이름은 새 코드로 못 쓴다. 지급 여부는 등록 방식이 아니라 그때의 필드로 정해지고 ts_admin_list_game_items 가 grant_mode auto·game·missing·blocked 로 돌려준다) + mail_batches + ts_admin_send_mail(대상 all·server·players·operators — operators 는 우편 시험 발송 권한 운영 계정. "나중에 들어온 플레이어도 받기"는 mail_batches.open_until 까지 ts_deliver_open_mail_batches 크론이 매분 배달. 발송 실수는 ts_admin_mail_batch_recall(안 받은 우편 지움 + 배달 멈춤)·ts_admin_mail_batch_close(배달만 멈춤)) + TrueBase.Admin 전용 조회 RPC(배치·개별 우편, service_role만)
13. 우편 예약 — mail_schedules + cron 기반 예약·반복 발송 + TrueBase.Admin 전용 관리 RPC(등록·목록·on/off·삭제, service_role만)
14. 우편 분류 — mail_categories
15. 리더보드 — 정의·기록·컬럼 등록 + 순위 RPC
16. 운영자 스키마 버전관리 — 스테이징 → 게시 → 롤백. service_role 전용, 클라이언트 grant 없음. 운영자 계정(ts_admin_operators — 비밀번호는 프로젝트가 아니라 트루베이스 저장소 `Admin~/hub` 에 있다)과 콘솔 첫 화면 숫자(ts_admin_dashboard_stats, 매출은 환불 제외)와 자동 작업 상태(ts_admin_cron_jobs — cron.job_run_details 는 저절로 안 지워지고 색인이 runid 뿐이라 최근 5만 건만 본다)와 운영 기록(ts_admin_audit_logs — admin-api 가 성공한 변경 요청마다 남김, 지우는 함수 없음), 프로젝트 정보(콘솔 "설정 › 일반", ts_admin_console_settings — 이 게임의 콘솔 색·이름·아이콘(128px data URL), null 이면 콘솔 코드의 기본값. admin-api `auth.consoleLook` 으로 로그인 전에도 읽힌다)도 여기
17. 쿠폰 — coupons + coupon_codes + coupon_redemptions + ts_coupon_redeem + ts_admin_player_coupons(플레이어별 사용 이력)
18. 채팅 — chat_channels + chat_messages + chat_mutes + ts_chat_send·ts_chat_fetch_many + chat_daily_stats(게임 시간대 날짜·채널 종류별 메시지 수, 영구 보관. chat_messages INSERT 트리거 ts_chat_count_daily 가 세고 공지는 뺀다 — 메시지는 지워져도 숫자는 남는다. 콘솔은 ts_admin_chat_stats)
19. 매치 결과 신고 — **기록 전용, 보상 없음**(고객 응대·전적용). match_reward_configs(게임 코드와 확인 방식 mode 만 쓴다 — 표 이름·보상 칸은 옛 호환으로 남음) + match_results + ts_match_report_result(신고·교차검증 한 번에. 확인된 판의 상태 이름 'paid'·응답 rewarded 는 깔린 게임이 읽는 모양이라 그대로, rewarded 는 늘 false) + ts_match_report_solo_result(상대 없는 판 기록, status='solo') + ts_match_stats(내 승·패·점수 최대·최소, verified·pending·solo 별) + ts_match_history(내 기록 최근 순). 판마다 선택 점수(score) — 상대와 맞춰 보지 않음. 랭킹·시즌은 15절 리더보드 몫. 무효(mismatch)는 예외가 아니라 상태로 돌려준다 — raise 하면 무효 표시까지 되돌려진다. rewarded_at 은 보상을 보내던 때의 흔적 칸이라 새로 채워지지 않는다. 운영 RPC는 ts_admin_match_reward_config_*(upsert 는 p_create_only 로 추가 시 덮어쓰기 차단)·ts_admin_match_reward_overview·ts_admin_match_player_records
20. 친구 — friend_requests(요청/친구 관계 단일 테이블) + friend_settings(제한값 1행) + ts_friend_search·ts_friend_request_send·ts_friend_requests_list·ts_friend_request_respond·ts_friend_request_cancel·ts_friends_list·ts_friend_remove·ts_friend_limits(제한값 읽기, 클라이언트용) + ts_friend_request_cleanup(cron, 30일 방치 요청 취소). 18절 채팅 인프라를 재사용해 친구 1:1 채팅(ts_chat_send_direct·ts_chat_fetch_direct, kind='direct' 채널)도 여기서 구현. 운영 RPC는 ts_admin_friend_overview·ts_admin_friend_settings_get/update. 플레이어 차단 player_blocks(ts_player_block·unblock·blocks_list·blocked_among — 효과는 서버가 지킨다: 친구 요청·수락과 로비 초대·수락은 ts_player_block_guard 로 거절, 차단하면 친구 관계·대기 요청·대기 초대를 정리, 채팅 조회 3종이 차단한 사람의 메시지를 빼고, 나를 차단한 사람은 닉네임 검색에 안 나옴. 새로 플레이어끼리 닿는 경로를 만들면 이 검사를 함께 건다)와 신고 player_reports(ts_player_report — 사유는 게임이 정한 코드, 채팅 메시지 id 를 주면 내용을 남김, 같은 상대 24시간 1회·하루 20건, 증거라 탈퇴·전체 초기화에도 안 지움. 콘솔은 ts_admin_player_reports_list·report_targets·report_set_status·safety_summary) + 공개 데이터 player_public_data(플레이어가 자기 몫만 게임이 정한 JSON 객체로 통째로 쓰고 다른 플레이어가 계정 번호로 읽음 — ts_public_data_set(16KB)·ts_public_data_get(나를 차단한 사람·없는 계정은 player_not_found))
21. 매치 로비(초대) — match_lobbies + match_lobby_members + match_lobby_settings(초대 제한값·만료 분 1행) + ts_match_lobby_create·invite·respond·leave·set_member_meta·start·cancel·list_my(폴링용) + ts_match_lobby_cleanup(cron) + 운영 RPC ts_admin_match_lobby_list·ts_admin_match_lobby_settings_get/update. 로비 id를 그대로 19절 session_id로 재사용. 방 이름(name)과 자유 칸(metadata, 로비·참가자 양쪽)은 서버가 해석하지 않는다 — 프로젝트마다 다른 값은 컬럼을 늘리지 말고 metadata에 넣는다. **초대는 친구가 아니어도 가능**하고 도배는 match_lobby_settings(받는 쪽 대기 초대 상한·보내는 쪽 쿨다운)로 막는다. 18절 채팅 인프라를 재사용해 로비 대화(ts_chat_send_lobby·ts_chat_fetch_lobby, kind='group' code='lobby' 채널, 범위 키=로비 id)도 여기서 구현
22. 고객센터 — support_categories(분류, 지우지 않고 끄기만) + support_faqs(자주 묻는 질문, 분류 연결은 선택, 언어별 문구 localized, 공개라 창이 접속 표 없이 읽음) + support_tickets(문의, 상태 open·answered·closed, 연 순간 차단 여부 was_banned, 기기 정보 meta, 새 답변 표시 player_unread) + support_messages(대화, 플레이어 첨부 그림 경로) + 비공개 저장소 `support-attachments`(그림 5MB·3장, `<계정>/<무작위>.<확장자>`) + 문의 보관 3년(답변 완료·종료 문의는 마지막 대화·상태 변경 뒤 3년이면 그림째 삭제, 답변 대기는 안 지움 — 각 게임 방침에 적힌 기간이라 바꾸면 방침도 바꿀 일. 그림은 DB 에서 못 지워 매일 cron 'support-retention' → support-api `retention.sweep` 이 지우고, 'support-retention-check' 가 사흘 넘게 남으면 실패로 드러낸다) + 접속 표 서명 비밀값(Vault `support_token_secret`, 설치 때 자동 생성). 게임은 SDK 고객센터 창(웹 페이지)만 띄우고 화면이 `support-api` 엣지 함수를 부른다. 브라우저로 연 창(게임 밖)은 구글·애플로 로그인한다 — `web.login` 이 게임에 연결된 계정만 받고 새 계정은 만들지 않으며, 게스트는 게임 안 창만 쓴다. 로그인 단추 ID 는 서버 연결값 `GOOGLE_WEB_CLIENT_ID`(콘솔 묶음 Google 로그인)·`APPLE_SERVICES_ID`(Sign in with Apple) — ts_support_* 는 그 함수 전용(service_role), 게임이 직접 부르는 건 새 답변 수 ts_support_unread_count 하나. **스토어에 적는 계정 삭제 요청 주소도 이 웹의 「계정 삭제」 화면이다** — 브라우저로 구글·애플 로그인한 플레이어가 7일 유예 탈퇴를 예약·취소한다(ts_support_withdrawal_status·request, 취소는 ts_withdrawal_cancel_redeem. 게임 안 탈퇴와 같은 user_profiles.withdrawn_at 이라 게임의 탈퇴 취소 흐름도 그대로 돈다). 화면의 「남는 데이터」 문구는 탈퇴 때 지우지 않는 표(결제·문의·우편·채팅·접속 기록 등)와 맞아야 한다 — 탈퇴가 지우는 범위를 바꾸면 그 문구도 고친다. **개인정보처리방침·이용약관도 이 웹이 보인다**(view=privacy·terms) — 본문은 legal_documents 에 판(version)으로 쌓고 콘솔에서 쓰고 게시한다(ts_admin_legal_*, 게시한 판은 못 고침, 시행일 지난 판은 지난 판으로 남음). 웹은 support-api 공개 action legal(ts_support_legal). 수집 항목·맡기는 곳(외부 서비스)·탈퇴 처리가 바뀌면 각 게임의 방침 본문도 바꿀 일이다 — 사용자에게 알린다. **차단된 계정도 문의한다** — 세션이 없어 support-api 가 기기의 갱신 토큰(ts_support_account_from_refresh_token, 인증 서버가 토큰을 표에 그대로 적는 동안만)·마지막 접속 토큰 서명·차단으로 거절된 구글·애플 ID 토큰(ts_support_account_from_identity)으로 본인을 확인한다. 콘솔은 ts_admin_support_*. **약관 동의 기록** legal_consents(게임 첫 실행 동의 — 약관·방침 판·만 14세 확인. 유저 ID 로 묶고 동의 증거라 탈퇴·전체 초기화에도 안 지움, 같은 동의는 안 쌓음): 게임은 ts_legal_versions(anon 가능)·ts_legal_consent_get·ts_legal_consent_save, 콘솔은 ts_admin_legal_consents. 다시 묻는 기준은 동의한 판 ≠ 지금 시행 중인 판(needs_consent)
23. 푸시 알림 — push_devices(기기 토큰 — 안드로이드는 FCM 설치 ID, 아이폰은 APNs 토큰, 계정당 10대) + push_preferences(user_id 별 알림 전체·상황별 켜기 — 칸 이름이 push_triggers.code 와 같아 to_jsonb 로 읽는다 — 와 광고 수신 동의·야간 동의와 그 시각. **상황별 켜고 끄기는 플레이어가 SDK 로 한다**, 운영자 스위치는 없다) + push_triggers(상황 4종 mail·support_reply·friend_request·lobby_invite 의 문구·언어별 문구) + push_ad_settings(광고성 제목 앞 표시·수신 거부 안내) + push_outbox(받는 사람마다 한 줄, 30일 보관). 넣는 곳은 기존 함수를 고치지 않고 트리거로 붙였다 — support_messages(운영자 답변)·friend_requests(새 요청)·match_lobby_members(초대) 행이 생기면(기기를 등록한 플레이어만 — 푸시를 안 쓰는 게임엔 줄이 안 쌓인다), 우편은 운영자가 보낼 때 "푸시 알림"을 고르면 콘솔이 ts_admin_send_mail 다음 ts_push_enqueue_mail_batch 를 부르고(예약 러너도) "나중에 들어온 플레이어도 받기"의 늦은 배달은 mails 묶음 트리거가 넣는다. 넣으면 ts_push_kick 이 pg_net 으로 엣지 함수 `push-send`(Verify JWT 끔)를 깨우고, cron `push-send` 가 매분 남은 줄을 깨운다. **푸시 쪽 실패는 원래 동작(친구 요청·우편 발송 등)을 막지 않는다** — 넣는 함수·트리거는 예외를 삼킨다. 광고성은 ts_push_claim 이 미동의자를 건너뛰고 밤(게임 시간대 21~8시)에는 야간 미동의자를 아침 8시로 미룬다. 키는 서버 연결값 FCM_SERVICE_ACCOUNT_JSON·APNS_KEY_ID·APNS_PRIVATE_KEY(+ APPLE_TEAM_ID·APPLE_BUNDLE_ID). 게임이 부르는 것은 ts_push_register·unregister·preferences_get·preferences_set 넷
24. 클라이언트 권한 최소화 — anon·authenticated 테이블·함수 권한 회수 후 허용 목록만 부여

**24절은 앞 절에서 만든 함수를 이름으로 grant 하므로 순서를 바꾸면 "함수가 없다"며 실패합니다.** 또 Supabase 기본 권한은 새 테이블마다 anon·authenticated에 ALL(TRUNCATE 포함)을 부여하고 TRUNCATE는 RLS를 우회하므로, 이 절이 `ALTER DEFAULT PRIVILEGES`로 **기본 권한 자체를 차단**합니다.

**새 테이블·함수를 추가할 때**는 권한이 없는 상태로 생성되므로, 클라이언트 접근이 필요하면 해당 절에서 `grant select ... to authenticated` / `grant execute on function ... to authenticated`처럼 필요한 권한만 명시합니다. RLS 정책만 만들고 grant를 빠뜨리면 PostgREST가 권한 오류를 냅니다. 클라이언트에 여는 함수라면 24절의 허용 목록에도 추가하세요.

**DB를 고칠 때는 MCP 적용과 `install.sql` 수정을 항상 한 세트로** 합니다. 파일을 "최초 설치 전용"으로 취급해 갱신을 미루면 파일과 라이브 DB가 갈라지고, 그 차이는 다음 신규 프로젝트에서야 드러납니다(실제로 `mails.localized`·`ts_coupon_redeem`에서 두 번 발생).

**옛 빌드 호환.** 서버는 적용 즉시 전원에게 바뀌지만 깔린 게임은 그대로라, 클라이언트가 부르는 함수를 지우거나 인자를 바꾸면 그 빌드만 조용히 실패한다. 인자는 기본값을 붙여 더하고, 바꿀 일이면 옛 판을 남긴다. 지켜야 할 호출은 `Tools~/SdkAudit/client-contract.txt`에 있고 R23이 대조한다. 라이브에 SQL을 적용하기 직전에도 훅(`.claude/hooks/check-live-sql-compat.mjs`)이 같은 대조로 막는다 — 함수 안쪽 동작과 응답 내용의 변화는 못 본다. SDK에 새 호출을 넣으면 `dotnet run --project Tools~/SdkAudit -- --update-contract`로 더한다. 정말 그 빌드가 없을 때만 줄을 `retired … # 날짜 이유`로 바꾼다.

::: warning revoke 대상에 anon·authenticated를 반드시 포함
`revoke all on function x from public`만 쓰면 PUBLIC 유사롤만 회수되고, Supabase 기본 권한이 anon·authenticated에 **직접 부여한** EXECUTE는 그대로 남습니다. 이 때문에 SECURITY DEFINER 관리 함수가 anon에 노출돼 있었습니다. 항상 `from public, anon, authenticated`로 회수하세요.
:::

`Samples~/DatabaseSetup/EdgeFunctions/` — Deno Edge Function source for: `admin-ban-user`, `admin-displayname-set`, `apple-token`, `auth-config-sync`, `displayname-get`, `displayname-set`, `get-ban-info`, `purchase-notify-apple`, `purchase-price-sync`, `purchase-refund-sync-google`, `purchase-verify-apple`, `purchase-verify-apple-legacy`, `purchase-verify-google`, `push-send`, `support-api`, `withdrawal-cancel-issue`, `withdrawal-cancel-redeem`, `withdrawal-guard`, `withdrawal-now`, `withdrawal-sweep`.

고객센터 창은 웹 페이지(`Admin~/support`, 콘솔과 따로 Cloudflare Pages `truebase-support`에 배포)를 SDK가 게임 안 창으로 띄운다 — `Supabase.OpenCustomerCenterAsync()` → `Runtime/Unity/CustomerCenter/CustomerCenterWebView.cs` → Android `Runtime/Plugins/Android/TrueSoftCustomerCenter.java`·iOS `Runtime/Plugins/iOS/TrueSoftCustomerCenter.mm`(WebKit 링크·카메라 문구는 `Editor/CustomerCenterBuildPostProcessor.cs`). 페이지 주소는 `SupabaseSettings.customerCenterUrl`. 접속 표는 주소의 `#t=` 로 넘기고 페이지가 읽자마자 지운다. 가짜 데이터로 띄우기: 미리보기 설정 `support-mock`(http://localhost:4175/?mock=1, `&banned=1`·`&lang=en`·`&app=1`).

## Samples

`Samples~/Examples/` — full feature showcase. Import via Package Manager > Samples tab. Key file: `ExampleSupabaseScenarios.cs` with keyboard-shortcut-driven test flows. Samples are not compiled until imported.

`Runtime/Unity/PlayNanoo/`(어셈블리 `TrueBase.Unity.PlayNanoo`) — PlayNANOO + SDK 병행 운영 런타임. 샘플이 아니라 패키지 안에 있다 — 샘플은 가져올 때마다 파일 번호(GUID)가 새로 생겨 판을 올리면 씬의 컴포넌트가 `Missing` 이 됐다(2026-11-25 DevilSlayer). `.cs.meta` 의 GUID 는 DevilSlayer 가 쓰던 0.5.1 샘플 값 그대로라 **바꾸지 않는다**. `defineConstraints: TRUEBASE_PLAYNANOO` 라 PlayNANOO 가 없는 게임에서는 통째로 빠지고, 이 심볼은 `Editor/IAPDefineSync.cs` 가 프로젝트의 DLL 목록(`PlayNANOO*`)으로 켜고 끈다. SDK Host 에는 PlayNANOO 가 없어 에디터 컴파일에서 빠지니 컴파일 확인은 PlayerCompileCheck 로 한다. `PlayNanooRuntime`은 구체 클래스(`SupabaseRuntime` 상속)로 씬에 직접 배치. `SupabaseBridge.GetNanooSaveBridge()`를 통해 `StaticUserSave<TRow>`(`INanooSaveSyncable` 구현)와 자동 연결, 서브클래스 파일 불필요. **인터셉터·브리지 등록은 `Supabase` 파사드가 아니라 `SupabaseBridge`를 부른다** — 게임에 공개하는 API가 아니다. Awake 시 인터셉터를 등록해 `Supabase.*` 호출이 PlayNanoo를 자동 경유. 게스트·구글·애플 로그인, 익명→구글·애플 연동(`LinkGoogleToGuestWithIdTokenAsync`·`LinkAppleToGuestWithIdTokenAsync`), 로그아웃, 탈퇴 예약·취소 포함 — 취소는 별도 메서드 없이 표준 `Supabase.RedeemWithdrawalCancelAsync()`를 인터셉터로 감싸 나누 복구(`WithDrawalRestore`)까지 자동 처리하고, `TrueBaseNanoo.OnWithdrawalPending`(파라미터 없음) 이벤트로 감지 시점을 알린다. 게임이 부르는 나누 API는 정적 진입점 `TrueBaseNanoo`(UserId·OpenId·OnWithdrawalPending·SaveNow) 하나로 모았다. Android 애플 로그인도 게임은 `Supabase.SignInWithAppleAsync()`를 그대로 부르고, 런타임이 `SupabaseBridge.RegisterNanooAppleAndroidIdToken`으로 등록한 나누 웹뷰가 브라우저 대신 토큰을 받는다(브라우저 로그인은 토큰이 앱을 거치지 않아 나누를 함께 로그인시킬 수 없다). `updated_at` 기반 데이터 동기화 포함(수동·자동 로그인 모두) — **나누 쓰기는 이번 로그인의 동기화가 성공했을 때만 열린다**(기본은 차단, 나누 원본을 기본값으로 덮는 사고 방지). 비교 필드는 `PlayerSave.UseNanooConverters(map => map.CompareBy(...))`로 커스터마이징 가능(기본값 `updated_at`, 시간대 정보 없는 값은 `fallbackUtcOffsetHours`로 보정). PlayNanoo 제거 시 게임은 씬 컴포넌트를 `SupabaseRuntime` 으로 바꾸고 `TrueBaseNanoo.*` 호출을 지운 뒤 PlayNANOO 를 지운다 — 런타임은 저절로 꺼진다.

## Debug Logs

Temporary debug/session log files (e.g., `debug-*.log`) go at the **workspace root** (`d:\Project\TrueSoft.Supabase`), never under `Runtime/` or `Samples~/`. Do not commit them.

## 문서

기능을 추가·변경·삭제하면 **같은 작업 안에서** `docs~/guide/`의 해당 페이지를 고친다 — 새 API·동작은 페이지 추가·갱신, 지운 API·파일·Secret 키는 모든 문서에서 언급 제거, 바뀐 파라미터·시그니처는 문서 예제까지 갱신. (문서 작성 형식은 아래 `docs.md`가 정한다. 이 항목만 여기 둔 이유는 코드를 고칠 때 보여야 해서다.)

## 게시 — 이 저장소의 커밋·푸시

**이 저장소의 커밋·푸시는 전부 미리보기의 [게시] 버튼으로 한다**(2026-10-27 사용자 결정). 채팅으로 "커밋하고 푸시할까요?"를 묻지 않는다 — 일단락되면 커밋 요약을 적어 두고 "게시 묶음이 준비됐다"고 한 줄 알린다. 버튼이 승인이다. **게시 시점은 사용자가 정한다** — 게시를 질문·답 버튼·대기 상태로 만들지 않고, 게시를 기다려야 하는 다음 일(다른 세션에 판 번호 알리기 등)은 "게시하시면 이어서 하겠다"고만 적는다(2026-11-25 사용자 지적 "응답 창을 띄우니까 해야하는것 같잖아"). 메모리 저장소(`~/.claude`)는 다른 저장소라 여기 해당하지 않는다 — 전역 규칙대로 채팅으로 묻는다.

- 일단락되면 **게시 묶음**을 적는다 — 올릴 파일 목록(한 줄에 저장소 기준 경로 하나)과 요약 둘(콘솔 `Admin~` · 그 밖 SDK·DB·문서). 역할 없는 세션은 `Admin~/.publish-files`·`.publish-message`·`.publish-message-sdk`, 역할을 맡은 세션은 `Admin~/.publish/<역할>/` 의 `files`·`message`·`message-sdk`(어느 쪽에 쓸지는 훅이 막아서 지킨다). 버튼은 사용자가 고른 묶음만 묶음마다 콘솔·그 밖 커밋으로 나눠 한 번에 푸시하고, 묶음에 없는 변경은 그대로 둔다. 다른 역할도 고친 파일이 묶음에 있으면 그 역할의 묶음과 함께 골라야 게시된다 — 그때는 사용자에게 어느 세션과 함께 올려야 하는지 알린다. 요약은 게시 후 지워진다. **요약은 비개발자인 사용자가 확인 창에서 읽는 글이다** — 첫 줄은 짧은 제목, 다음 줄부터 `- ` 항목. **제목과 항목 모두 "~한다·~합니다"로 풀어 쓰지 말고 명사로 끝맺는다** — "실제 반영 여부 확인", "로그인 실패 문제 수정"처럼. 제목에 두 가지면 가운뎃점(`·`)으로 잇는다. 이 요약이 곧 커밋 메시지다. 메모리 저장소(`~/.claude`)에 이 세션이 만드는 커밋 메시지도 같은 꼴로 쓴다. 파일 이름·함수 이름·검사 번호(R9 등)를 쓰지 말고 "무엇이 달라지는지"를 쉬운 말로 적는다(2026-10-28 사용자 지적 "가독성이 너무 구려").
- **콘솔 화면이 바뀌는 게시면 「새 기능」(`Admin~/src/changelog.ts`) 맨 위에 오늘 날짜 항목을 더하고 그 파일을 묶음에 넣는다**(2026-11-27 사용자 결정 — 업데이트 내역은 SDK 몫이라 운영자가 볼 곳이 없었다). 운영자가 화면에서 알아챌 변화만, 「무엇이 달라졌는지」를 운영자 말로 쓴다 — 내부 정리·검사·가짜 데이터·글자 다듬기는 뺀다. 같은 날 두 번 게시하면 그날 항목에 더한다. 빠지면 게시 창이 알리기만 하고 막지는 않는다. 화면에서 보이는 변화면 그 부분 그림도 붙인다 — `Admin~/scripts/changelog-shots.mjs` 의 SHOTS 에 한 줄 더해 찍고(가짜 데이터 미리보기가 떠 있어야 한다) 항목을 `{ text, image }` 꼴로 적는다(2026-11-27 사용자 지적 "이미지를 통해 이해하기 쉽게").
- 목록에는 이 세션이 고친 파일만 넣는다. 다른 세션이 하던 변경은 넣지 않는다 — 넣으면 그 하다 만 변경이 이 요약을 달고 올라간다(2026-11-06 실제로 섞였다).
- 콘솔 파일이 푸시되면 GitHub Actions(`admin-deploy.yml`)가 실제 콘솔에 배포한다. **SDK 변경은 게임이 판을 올리고 새 빌드를 내야 플레이어에게 닿는다**(`packages-lock.json` 이 커밋을 못박는다) — 리뷰어는 저절로 돌리지 않는다. 리뷰가 필요한 양이면 게시를 안내할 때 돌릴지 묻는다(2026-11-02 사용자 지시).
- 띠의 실제 반영 표시는 배포 작업 상태(`gh`)와 실제 콘솔의 `version.json`(배포 때 커밋 값이 박힌다)으로 본다.
- **게임이 받아 쓰는 SDK 코드(`Runtime/`·`Editor/`·`Samples~/` 중 `DatabaseSetup` 밖)를 바꾸면 `package.json` 의 `version` 을 올린다**(2026-11-12 사용자 결정). **게시 한 번에 한 단계만** 오른다 — 이미 올려 둔 판이 아직 게시 전이면 그 뒤 변경도 같은 판에 담고 다시 올리지 않는다(마지막 게시 판 기준). 안 올렸거나 두 단계 이상 뛰면 버튼이 게시를 멈춘다. 게임 코드를 고쳐야 받을 수 있는 변경이면 가운데 자리(0.1.x → 0.2.0), 그 밖(고침·게임이 골라 쓰는 기능 추가)은 끝자리(0.1.0 → 0.1.1) — 2026-12-04 사용자 결정, 기능이 늘 때마다 가운데가 올라 「고쳐야 하나」를 번호로 알 수 없었다 — 끝자리로 올려 둔 판에 가운데 자리감 변경이 더해지면 올린 자리를 바꾼다(0.1.1 → 0.2.0, 마지막 게시가 0.1.0 일 때). 게시 요약에도 새 판 번호를 적는다. **판을 올리면 같은 작업 안에서 [업데이트 내역](docs~/guide/updates.md) 맨 위에 그 판의 절을 더한다**(2026-11-23 사용자 결정 — 절이 없으면 게시 버튼이 멈춘다) — 항목은 `- **짧은 제목**` 한 줄 다음 빈 줄, 그 아래 두 칸 들여 쓴 설명으로(문서 검사가 본다), 게임 개발자가 알 것만(달라지는 동작·새 실패 사유·고칠 게임 코드), 게임 코드를 고쳐야 하면 `::: warning` 상자로. 콘솔·DB만 바뀐 것은 적지 않는다. 게시를 안내할 때 그 판 절의 항목을 마지막 게시 뒤 커밋·변경과 대조해 빠지거나 틀린 것이 없는지 본다 — 버튼은 절이 고쳐졌는지만 보지 내용은 못 본다. 1.0.0 은 정해 둔 조건이 끝난 뒤 사용자와 정한다. 게시 창은 내가 적어 둔 판을 먼저 골라 보이고 사용자가 바꿀 수 있다(고른 판이 `package.json` 에 적힌다). 게시하면 그 판의 SDK 커밋에 이름표 `v<판>` 을 달아 올린다 — 게임은 주소 끝 `#v0.1.1` 로 판을 골라 받는다. 한 번 쓴 판 번호는 다시 못 쓴다.

## 여러 세션으로 나눠 일하기

운영 콘솔(`Admin~`)만 「콘솔 담당」 세션이 맡고, SDK·DB·문서·규칙은 총괄 세션이 직접 고친다(2026-11-20 사용자 결정 — 역할을 더 나눠도 처리량이 같아 코드가 확실히 따로 도는 콘솔만 남겼다). 두 세션이 같은 폴더에서 일한다. 구역·사용자 안내는 `.claude/zones/`(`zones.json`·README), 판정은 공통 훅(`~/.claude/hooks/zone-*.mjs`)이다. **사용자는 총괄 세션 「트루베이스」(역할 없음)와만 이야기하고 담당 세션 창은 보지 않는다**(2026-11-18 사용자 요청). 담당 세션은 질문·승인 요청·결과를 총괄에 보낸다 — 역할을 정한 세션이면 공통 훅이 늘 그렇게 시킨다(확인이 필요한 수정은 확인창 대신 멈추고, 직접 질문·커밋은 막힌다). 총괄은 `zones.json` 의 `orchestrator` 이름으로 찾는다.

총괄 세션이 하는 일:

1. **나눠 주기.** 콘솔 화면·콘솔 서버 일은 「콘솔 담당」에 `send_message` 로 보내고, 그 밖은 직접 한다. **콘솔 화면 파일(`Admin~/src`·`Admin~/scripts`)은 한 줄이어도 보낸다**(2026-11-23 사용자 지적 "네가 아니라 콘솔담당에게 보내야 하지 않아?" — "몇 줄짜리는 직접"으로 읽고 화면 글자를 직접 고쳤다). 보낼 때는 목표·고칠 곳·끝났다고 볼 기준을 적는다.
2. **승인 대신 받기.** 담당이 승인을 요청하면 사용자에게 무엇을 왜 고치려는지 그대로 묻는다. 허락이면 `node "$HOME/.claude/scripts/zone.mjs" allow <세션ID 앞 8자> <경로>`(30분 통과)를 돌리고 담당에 답장한다. 거절도 답장한다.
3. **모아 알리기.** 담당의 결과는 보고만 믿지 말고 바뀐 파일을 보고 확인한 뒤 사용자에게 한 번에 알린다. 게시도 묶음이 다 모였을 때 한 번 안내한다 — 담당은 사용자에게 게시를 안내하지 않는다.

## 운영 콘솔 화면 수정

콘솔(`Admin~/src`)을 고치면 **가짜 데이터 모드로 띄워 직접 확인한 뒤 사용자가 게시한다.** 실제 콘솔은 로그인이 필요해 에이전트가 볼 수 없고, 운영 서버 로그인에 비밀번호를 넣을 수도 없다.

- 띄우기: 미리보기 설정 `admin-mock`(http://localhost:4174) → "가짜 데이터로 들어가기". 밝은·어두운 화면을 둘 다 본다.
  이 미리보기는 앱이 띄우지 않고 늘 떠 있다 — 로그인 때 시작 프로그램(`Startup\TrueBasePreview.vbs` — 저장소 밖이라 PC마다 등록한다)이 `Admin~/scripts/preview-service.mjs` 를 부르고, 화면 코드를 고치면 저절로 다시 빌드한다(새로고침하면 보인다). 응답이 없으면 `npm run preview:service`(Admin~)를 창 없이 띄운다 — 앱이 띄운 미리보기는 앱이 정리할 때 함께 꺼진다. 기록은 저장소 맨 위 `debug-preview-service.log`.
- 가짜 응답은 `Admin~/src/mock/mockAdmin.ts` 의 HANDLERS. 새 화면을 만들면 그 화면의 action 도 여기 더한다(없으면 빈 목록). 가짜 데이터도 규칙(같은 날짜는 기간과 무관하게 같은 값, 나눈 값의 합 = 전체, 화면끼리 같은 숫자)을 지킨다 — 파일 맨 위에 적혀 있고 `npm run check:mock` 이 검사한다. 가짜 데이터를 고치면 돌린다.
- 게시는 위 「게시」 절. **배포되는 건 화면뿐이다** — 화면이 새로 부르는 서버 쪽(`admin-api` 엣지 함수·`install.sql` 의 DB 함수)은 게시 전에 두 게임에 직접 올려 둔다. 안 올리면 새 화면에 "알 수 없는 action" 오류가 뜬다. 서버 쪽에서 옛 화면이 쓰던 것을 없애면 게시 전까지 실제 콘솔의 그 화면이 깨진다 — 그런 변경은 안내할 때 밝힌다.
- 화면 꼴은 `.claude/rules/console.md` 가 정한다. 그중 기계가 가를 수 있는 것은 `npm run check:ui` 가 작업 끝마다(콘솔 파일이 바뀌었을 때) 검사해 새 어긋남을 막는다 — 이미 있는 어긋남은 기준선(`scripts/check-ui-baseline.json`)으로 남아 정리를 기다린다.
- 가짜 데이터 코드는 `__MOCK__` 상수로 일반 빌드에서 통째로 빠진다 — 일반 빌드 결과에 `__publish`·`가짜 데이터` 글자가 없는지로 확인한다.

## 경로별 규칙

아래 규칙은 해당 파일을 읽을 때만 로드된다. 이 파일이 길수록 지시 준수율이 떨어지므로 분리했다.

| 파일 | 적용 시점 | 내용 |
|------|-----------|------|
| `.claude/rules/docs.md` | `docs~` 를 읽을 때 | 문서 작성 규칙(페이지 꼴·용어·형식) |
| `.claude/rules/iap.md` | `Runtime/Unity/IAP` 를 읽을 때 | LogTag 명명·로그 형식·로그 레벨 |
| `.claude/rules/console.md` | `Admin~/src` 를 읽을 때 | 운영 콘솔 화면 꼴(공용 부품·배치·버튼·설명 글·외부 서비스 이름·색)과 자동 검사 `check:ui` |

**문서를 새로 만들 때는 기존 파일을 읽지 않아 규칙이 자동 로드되지 않는다.** `docs~`에 새 페이지를 추가하기 전에 `.claude/rules/docs.md`를 직접 읽는다.

## 자동 메모리

자동 메모리는 기본 위치인 **`~/.claude/projects/D--Project-TrueSoft-Supabase/memory/`**에 둔다. 리포지토리 안(`.claude/memory/`)에 두고 `autoMemoryDirectory`로 가리키던 방식은 폐기했다 — 그 설정을 **다시 넣지 않는다**.

이 리포지토리에는 안 들어가지만 **`claude-config` 저장소(`~/.claude`)가 그 폴더를 추적한다.** 커밋·푸시하면 다른 PC에 그대로 따라오므로 **손으로 복사하지 않는다** — 복사하면 오히려 덮어쓴다. 메모리를 고쳤으면 일단락 때 사용자 승인을 받아 이 세션이 그 저장소에 커밋·푸시한다(전역 규칙 「자기 메모리 커밋」).

