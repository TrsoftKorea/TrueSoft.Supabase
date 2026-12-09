# 에러 코드

`SupabaseResult.Reason`이 가질 수 있는 모든 `SupabaseReason` 값을 분류별로 모았습니다. 각 함수 가이드의 **에러 코드** 표는 그 호출이 반환할 수 있는 사유만 추린 것이고, 이 페이지는 카탈로그 전체 레퍼런스입니다.

## 분기 방법

`Reason`은 enum이라 타입 안전하게 분기하고, 원문 문자열이 필요하면 `ErrorCode`를 씁니다.

```csharp
var result = await Supabase.SignInAnonymouslyAsync();
if (!result.IsSuccess)
{
    if (result.Reason == SupabaseReason.NetworkError) ShowRetry();
    else ShowError(result.ErrorCode);
}
```

아래 `Reason` 열은 `SupabaseReason` enum 멤버입니다. `result.Reason`과 비교해 분기하세요(예: `result.Reason == SupabaseReason.UserBanned`). 실패 원문 문자열이 필요하면 `result.ErrorCode`를 읽습니다.

::: info None과 Unknown
`None`은 성공했거나 실패 사유가 없는 경우(`ErrorCode`가 비어 있음)이고, `Unknown`은 사유는 있으나 카탈로그에 없는 동적·서버·네이티브 문자열입니다. 이때 원문은 `ErrorCode`에서 확인하세요.
:::

::: info 오류가 아닌 사유도 실패로 옵니다
사유가 있는 결과는 항상 `IsSuccess`가 false입니다. 그래야 호출자가 `Reason`을 확인할 수 있기 때문입니다. 예를 들어 저장할 변경분이 없어 전송을 건너뛴 경우도 `UserSaveNoChanges` 사유의 실패로 돌아옵니다. 실패라고 해서 모두 오류인 것은 아니므로, 이런 사유는 `Reason`으로 걸러 정상 흐름으로 처리하세요.
:::

## 공통 · 세션

아래 사유는 여러 호출에 두루 생길 수 있어 함수별 **에러 코드** 표에 다시 적지 않습니다. 로그인·세션 사유는 로그인이 필요한 호출에서, 네트워크·요청 제한 사유는 모든 호출에서 생깁니다.

| Reason | 설명 |
|--------|------|
| `NotInitialized` | SDK가 초기화되지 않았습니다 |
| `NotSignedIn` | 로그인 상태가 아닙니다 |
| `NotAuthenticated` | 서버가 인증 토큰을 거부했습니다. 토큰이 만료·무효일 때로, 재로그인이 필요합니다 |
| `SessionRequired` | 로그인 세션이 필요합니다 |
| `AccessTokenEmpty` | 액세스 토큰이 비어있습니다 |
| `NetworkError` | 네트워크 오류이거나 시간 안에 응답이 없었습니다 |
| `RequestLimited` | 짧은 시간에 요청을 너무 많이 보내 서버가 잠시 막았습니다. 운영 콘솔 **설정 › 접속**에서 정한 시간이 지나면 풀립니다 |

### 세션 만료 {#세션-만료}

`NotSignedIn`은 로그인 전에 호출한 경우이고, `NotAuthenticated`는 로그인은 했지만 서버가 토큰을 거부한 경우입니다. SDK가 토큰을 자동 갱신하므로 그 뒤에도 거부되면 다시 로그인해야 합니다.

세션 만료는 특정 기능이 아니라 모든 호출에 걸리므로, 기능마다 분기하지 말고 결과를 검사하는 한 곳에 모아 두세요.

```csharp
bool Handle(SupabaseResult result)
{
    if (result.IsSuccess) return true;

    if (result.Reason == SupabaseReason.NotAuthenticated ||
        result.Reason == SupabaseReason.NotSignedIn)
        GoToLoginScreen();

    return false;
}
```

## 로그인 · 세션 복원

| Reason | 설명 |
|--------|------|
| `UserBanned` | 계정이 차단되었습니다. 자세한 내용은 `BanInfo`에 있습니다 |
| `DuplicateLogin` | 다른 기기에서 같은 계정으로 로그인해 현재 세션이 무효가 되었습니다 |
| `Maintenance` | 서버 점검 중입니다. 운영 콘솔 **설정 › 접속**에서 점검 통과를 켠 계정만 들어갈 수 있습니다 |
| `UpdateRequired` | 앱 버전이 운영 콘솔 **설정 › 접속**의 최소 버전보다 낮습니다. **설정 › 접속**에서 버전 통과를 켠 계정만 들어갈 수 있습니다 |
| `IdentityAlreadyLinked` | 연동하려는 소셜 계정이 이미 다른 게임 계정에 연결되어 있습니다 |
| `IdTokenInvalid` | 인증 서버가 구글·애플 ID 토큰을 받지 않았습니다. 토큰이 깨졌거나 만료됐거나, 다른 앱(클라이언트 ID)용이거나 nonce 가 맞지 않습니다 |
| `SignedInNonAnonymous` | 비익명 계정으로 로그인 중입니다. 먼저 `SignOutFullyAsync`를 호출하세요 |
| `AnonymousRequired` | 익명 세션이 필요한 작업입니다 |
| `AnonymousRequiresLink` | 익명 세션에서는 `Link*` 메서드를 사용해야 합니다 |
| `AnonymousSessionTokenMissing` | 익명 세션 토큰이 없습니다. 다시 로그인해야 합니다 |
| `RestoreSessionFailed` | 저장된 세션 복원에 실패했습니다 |
| `AutoLoginNoToken` | 자동 로그인이 차단되었거나 저장된 토큰이 없습니다 |
| `AutoLoginFailed` | 앱 시작 자동 로그인에 실패했습니다 |
| `AfterAutoLoginFailed` | 자동 로그인 후처리 훅이 실패를 반환했습니다 |
| `InvalidSignInMethod` | 지원하지 않는 로그인 방식입니다 |

## 연동 해제

| Reason | 설명 |
|--------|------|
| `IdentityNotLinked` | 해제하려는 provider가 현재 계정에 연동되어 있지 않습니다 |
| `CannotUnlinkLastIdentity` | 마지막 남은 연동은 해제할 수 없습니다 |
| `UnlinkFailed` | 연동 해제에 실패했습니다 |

## Google 로그인

| Reason | 설명 |
|--------|------|
| `GoogleSignInCancelled` | 플레이어가 Google 로그인 화면을 직접 닫았습니다 |
| `GoogleWebClientIdEmpty` | `SupabaseSettings.googleWebClientId`가 설정되지 않았습니다 |
| `GoogleIosClientIdInvalid` | `SupabaseSettings.googleIosClientId`가 비어 있거나, iOS 클라이언트 ID 형식이 아니거나, 웹 클라이언트 ID와 같습니다 |
| `GoogleRevokeNoToken` | iOS에서 이번 실행 중 Google 로그인으로 받은 토큰이 없어 접근 권한을 회수하지 못했습니다 |
| `GoogleSignInFailed` | Google 로그인 처리 중 오류가 났습니다 |
| `GoogleIdTokenEmpty` | Google ID 토큰을 획득하지 못했습니다 |
| `GoogleLinkFailed` | Supabase Google identity 연동에 실패했습니다 |
| `GoogleLinkNotCleared` | Google 연동 후 익명 플래그가 해제되지 않았습니다 |
| `GoogleProviderNull` | Google 로그인 프로바이더가 null입니다 |
| `GoogleResultNull` | Google 로그인 결과가 null입니다 |

## Apple 로그인

| Reason | 설명 |
|--------|------|
| `AppleIdTokenEmpty` | 전달된 Apple ID 토큰이 비어있습니다 |
| `AppleSignInCancelled` | 플레이어가 Apple 로그인 화면을 직접 닫았습니다. Android는 로그인을 마치지 않고 브라우저에서 게임으로 돌아온 경우입니다 |
| `AppleSignInIosOnly` | 에디터처럼 Apple 연동을 지원하지 않는 환경입니다. iOS·Android 실기기 빌드에서 동작합니다 |
| `AppleSignInUnsupportedPlatform` | 현재 플랫폼에서는 Apple 로그인을 지원하지 않습니다 |
| `AppleLinkFailed` | Supabase Apple identity 연동에 실패했습니다 |
| `AppleLinkNotCleared` | Apple 연동 후 익명 플래그가 해제되지 않았습니다 |
| `PlayNanooBrowserAppleUnsupported` | PlayNANOO 연동 중인데 플레이나누 샘플이 오래돼 Android Apple 로그인 창을 열 수 없습니다. 샘플을 다시 가져오세요 |

## 웹 OAuth

| Reason | 설명 |
|--------|------|
| `OAuthRefreshTokenMissing` | 웹 OAuth 리다이렉트에 로그인 코드(`code`)가 없습니다 |
| `OAuthRedirectSchemeEmpty` | OAuth 리다이렉트 스킴이 비어있습니다 |
| `OAuthLoginInProgress` | 다른 로그인 창이 이미 진행 중입니다. Apple 웹 로그인은 새 요청이 앞 요청을 대신하고, iOS Google 로그인은 새 요청을 돌려보냅니다. 플레이나누 Android Apple 로그인은 창을 여는 중이거나 로그인 처리 중에 다시 누를 때 돌려보냅니다 |

## 닉네임

| Reason | 설명 |
|--------|------|
| `NameTaken` | 이미 사용 중인 닉네임입니다 |
| `NameForbidden` | 금칙어가 들어 있거나 금지된 닉네임입니다 |
| `NameTooLong` | 닉네임이 허용 길이를 초과합니다 |

## 서버

| Reason | 설명 |
|--------|------|
| `ServerCodeEmpty` | 서버 코드가 비어 있습니다 |
| `ServerTimeNotSynced` | 아직 서버 시각 기준점이 없습니다. 이 호출이 동기화를 시작하므로 잠시 뒤부터 성공합니다 |

## 탈퇴

| Reason | 설명 |
|--------|------|
| `WithdrawalDeleted` | 계정이 탈퇴 처리되어 재로그인이 필요합니다 |
| `WithdrawalGateBlocked` | 탈퇴 예약 게이트에 의해 로그인이 차단되었습니다 |
| `WithdrawalCancelTokenEmpty` | 탈퇴 취소 토큰이 비어있습니다 |
| `WithdrawalCancelJwtVerifyMustBeOff` | 서버 설정 문제로 취소 요청이 거절됐습니다. 게임 코드로는 고칠 수 없으니 SDK 제공 측에 알려 주세요 |
| `WithdrawalCancelIssueFailed` | 탈퇴 취소 토큰 발급에 실패했습니다 |
| `WithdrawalDeletedRecreateFailed` | 탈퇴 계정 재가입에 실패했습니다 |
| `AccountDeleteFailed` | 즉시 탈퇴로 계정을 삭제하지 못했습니다. 계정은 그대로이며 다시 시도할 수 있습니다 |
| `WithdrawalStatusUnconfirmed` | 탈퇴 예약 상태를 확인하지 못했거나, 유예가 끝난 계정을 삭제하지 못해 로그인을 멈췄습니다. 통신 실패면 다시 로그인할 때 이어서 처리합니다. 계속 반복되면 콘솔의 Error 로그와 함께 SDK 제공 측에 알려 주세요 |

## 유저 데이터

| Reason | 설명 |
|--------|------|
| `SelectColumnsEmpty` | SELECT 컬럼이 지정되지 않았습니다 |
| `UserSaveNotReady` | 세이브 클래스가 아직 초기화되지 않았습니다. 로그인·로드 전에 호출하면 이렇게 됩니다 |
| `UserSaveNoChanges` | 변경된 값이 없어 전송을 건너뛰었습니다. 오류가 아니라 보낼 것이 없었다는 뜻입니다 |
| `UserSaveSerializeFailed` | 세이브 값을 전송 형식으로 변환하지 못했습니다. 직렬화할 수 없는 타입이 섞이면 이렇게 됩니다 |
| `UserSaveFlushFailed` | 서버가 전송을 거부했거나 네트워크 오류입니다. 원문은 `ErrorCode`에 있습니다 |
| `TableNameEmpty` | 유저 데이터 테이블 이름이 지정되지 않았습니다 |
| `UserIdNotOwned` | 넘긴 플레이어 번호가 로그인한 계정의 것이 아니라 서버가 프로필·세이브 행 만들기를 거절했습니다 |
| `UserSaveTimeout` | 전송 완료를 기다리다 제한 시간을 넘겼습니다. 전송 자체는 계속 진행될 수 있습니다 |
| `UserSaveLoadFailed` | 유저 데이터 로드에 실패했습니다 |
| `UserSaveDeleteFailed` | 유저 데이터 삭제에 실패했습니다 |

## 우편함

| Reason | 설명 |
|--------|------|
| `MailItemHandlerInvalid` | 우편 아이템 핸들러 목록이 비었거나, 키가 빈 줄·함수가 null인 줄·키가 같은 줄이 있습니다 |
| `MailItemHandlerMissing` | 우편 아이템 key에 핸들러도 없고 서버가 더할 데이터 필드·원소도 없어 우편이 수령되지 않았습니다. 리스트에 없는 칸이나 숫자가 아닌 원소를 가리켜도 같습니다. `ErrorCode`는 `mail_item_handler_missing:<key>`입니다 |
| `MailItemHandlerFailed` | 우편 아이템 핸들러가 예외를 던졌습니다. 우편은 이미 수령됐고 그 뒤 순서의 보상은 핸들러에 넘어가지 않습니다. `ErrorCode`는 `mail_item_handler_failed:<key>:<예외>`입니다 |
| `MailNotFound` | 해당 우편이 없습니다. 이미 삭제됐거나 기간이 지나 정리된 경우입니다 |
| `MailDeleted` | 이미 삭제한 우편입니다 |
| `MailExpired` | 수령 기간이 지난 우편입니다 |
| `MailSettingsMissing` | 우편 설정이 DB에 없습니다. 설치가 깨진 상태로, 우편 목록 조회도 함께 실패합니다 |
| `MailAlreadySent` | 같은 키로 이미 본인에게 보낸 우편이 있습니다 |
| `MailItemProtected` | 본인 우편의 아이템이 보호한 데이터 필드에 더하는 것입니다 |
| `MailSendLimited` | 24시간 동안 본인에게 보낸 우편이 50통을 넘었습니다 |
| `MailInvalid` | 본인 우편의 제목·본문·아이템·기한 형식이 올바르지 않습니다 |
| `AlreadyClaimed` | 이미 보상을 수령한 우편입니다 |
| `CannotDeleteUnclaimed` | 기한 안의 보상을 수령하지 않은 우편은 삭제할 수 없습니다 |
| `Forbidden` | 내 우편이 아닙니다 |
| `ForbiddenServer` | 지금 접속한 서버의 우편이 아닙니다 |
| `InvalidItemsPayload` | 우편의 보상 아이템 형식이 올바르지 않습니다 |

## IAP

| Reason | 설명 |
|--------|------|
| `IapProductIdsEmpty` | IAP 초기화에 전달된 상품 ID 목록이 비어 있습니다 |
| `IapDisposed` | 이미 Dispose된 IAP 파사드입니다 |
| `IapServicesInitFailed` | Unity Services 초기화에 실패했습니다 |
| `IapInitTimeout` | IAP 초기화가 제한 시간 내에 완료되지 않았습니다 |
| `IapStoreConnectFailed` | Google Play에 연결하지 못했습니다. 기기에 스토어 계정이 없거나 네트워크가 끊긴 경우입니다 |
| `IapOrderIdEmpty` | 지급 완료 기록에 전달된 주문 ID가 비어 있습니다. SDK 내부용이라 게임 코드에서 직접 만날 일은 없습니다 |

## 리더보드

| Reason | 설명 |
|--------|------|
| `LeaderboardTableNotFound` | 해당 코드의 리더보드가 없습니다 |
| `LeaderboardEnded` | 종료·비활성 리더보드라 기록할 수 없습니다. 순위 조회는 계속 가능합니다 |
| `LeaderboardRotationNotFound` | 존재하지 않는 회차입니다 |
| `LeaderboardRotationClosed` | 이미 지난 회차라 기록을 고치거나 지울 수 없습니다 |
| `LeaderboardScoreNotFound` | 그 회차에 해당 플레이어의 기록이 없습니다 |
| `LeaderboardScoreRequired` | 기록할 점수가 전달되지 않았습니다 |
| `LeaderboardScoreInvalid` | 점수가 NaN이거나 무한대입니다 |
| `LeaderboardColumnNotAllowed` | 이 리더보드에 등록되지 않은 플레이어 데이터 필드입니다 |
| `LeaderboardRowRequired` | 리더보드 행 객체가 null입니다. 생성한 행 타입 인스턴스를 넘겨야 합니다 |
| `LeaderboardRowNotLoaded` | 조회에서 만들지 않은 행입니다. `Supabase.ToRow`로 현재 값을 받아 고쳐서 넘기세요 |

## 매치 기록

| Reason | 설명 |
|--------|------|
| `MatchSessionIdEmpty` | 매치 세션 ID가 비어 있습니다 |
| `MatchGameCodeEmpty` | 게임 코드가 비어 있습니다 |
| `MatchOpponentRequired` | 상대 계정이 지정되지 않았습니다 |
| `MatchOpponentInvalid` | 상대 계정으로 본인을 지목했습니다 |
| `MatchRewardConfigNotFound` | 해당 게임 코드가 운영 콘솔에 등록돼 있지 않습니다. 운영이 먼저 등록해야 합니다 |
| `MatchResultMismatch` | 양쪽이 신고한 결과가 서로 맞지 않아 그 판이 무효가 됐습니다. 같은 세션을 다른 상대·게임 코드·종류로 이미 신고했을 때도 나옵니다 |
| `MatchScoreInvalid` | 점수가 NaN이거나 무한대입니다 |
| `MatchResultStatusUnknown` | 서버가 이 SDK가 모르는 신고 결과를 돌려줬습니다. SDK를 갱신해야 하며, 다시 시도해도 같습니다 |

## 친구

| Reason | 설명 |
|--------|------|
| `FriendNicknameEmpty` | 검색할 닉네임이 비어 있습니다 |
| `FriendNicknameNotFound` | 해당 닉네임의 플레이어가 없습니다 |
| `FriendSelfRequest` | 자기 자신에게 요청을 보내려 했습니다 |
| `FriendTargetRequired` | 요청 대상 계정이 지정되지 않았습니다 |
| `FriendAlreadyFriends` | 이미 친구인 상대에게 다시 요청했습니다 |
| `FriendRequestAlreadySent` | 이미 보낸 요청이 대기 중입니다 |
| `FriendDirectionInvalid` | 요청 목록 조회 방향이 올바르지 않습니다 |
| `FriendRequestNotFound` | 해당 요청이 없거나 본인 것이 아닙니다 |
| `FriendRequestNotPending` | 이미 처리된 요청입니다 |
| `FriendNotFound` | 해당 계정과 친구 관계가 아닙니다 |
| `FriendLimitReached` | 내 친구 수가 상한에 도달했습니다 |
| `FriendTargetLimitReached` | 상대의 친구 수가 상한에 도달했습니다 |
| `FriendPendingLimitReached` | 보낸 뒤 응답을 기다리는 요청이 상한에 도달했습니다 |
| `FriendRequestTooFast` | 연속 요청 최소 간격을 지키지 않았습니다 |
| `FriendSettingsMissing` | 제한값 설정이 DB에 없습니다. 설치가 깨진 상태입니다 |

## 차단 · 신고

| Reason | 설명 |
|--------|------|
| `PlayerTargetRequired` | 차단·신고 대상 계정이 지정되지 않았습니다 |
| `PlayerTargetSelf` | 자기 자신을 차단·신고하려 했습니다 |
| `PlayerNotFound` | 대상 계정이 없습니다. 탈퇴한 플레이어일 수 있습니다 |
| `PlayerBlocked` | 내가 차단한 플레이어라 친구 요청·초대를 할 수 없습니다 |
| `BlockedByPlayer` | 상대가 나를 차단해 친구 요청·초대를 할 수 없습니다 |
| `PlayerBlockLimitReached` | 차단할 수 있는 수 500명을 넘었습니다 |
| `PlayerBlockNotFound` | 차단하지 않은 플레이어의 차단을 풀려 했습니다 |
| `PlayerIdsTooMany` | 한 번에 확인할 수 있는 계정 수 200개를 넘었습니다 |
| `PlayerReportReasonInvalid` | 신고 사유가 없거나, 10개를 넘거나, 40자를 넘는 사유가 있습니다 |
| `PlayerReportMemoTooLong` | 신고 메모가 500자를 넘습니다 |
| `PlayerReportTooSoon` | 같은 플레이어를 24시간 안에 이미 신고했습니다 |
| `PlayerReportLimitReached` | 24시간 동안 보낼 수 있는 신고 20건을 넘었습니다 |
| `PlayerReportMessageInvalid` | 함께 넘긴 채팅 메시지가 없거나 신고 대상이 보낸 메시지가 아닙니다 |

## 공개 데이터

| Reason | 설명 |
|--------|------|
| `PublicDataInvalid` | 공개 데이터가 비었거나 JSON 객체가 아닙니다 |
| `PublicDataTooLarge` | 공개 데이터가 16KB를 넘습니다 |

## 매치 로비

| Reason | 설명 |
|--------|------|
| `MatchLobbyInviteLimitReached` | 상대가 떠안고 있는 대기 초대가 상한에 도달했습니다 |
| `MatchLobbyInviteTooFast` | 연속 초대 최소 간격을 지키지 않았습니다 |
| `MatchLobbySettingsMissing` | 로비 초대 제한값 설정이 DB에 없습니다. 설치가 깨진 상태입니다 |
| `MatchLobbyNotFound` | 해당 로비가 없거나 호스트가 아닙니다 |
| `MatchLobbyNotOpen` | 로비가 이미 시작됐거나 취소·만료되었습니다 |
| `MatchLobbyFull` | 로비 정원이 가득 찼습니다 |
| `MatchLobbyInviteNotFound` | 응답할 초대가 없습니다 |
| `MatchLobbyMemberNotFound` | 참가자 칸을 지정하려는 멤버가 로비에 없습니다 |
| `MatchLobbyMaxMembersInvalid` | 정원이 2~64를 벗어났습니다 |
| `MatchLobbyNameTooLong` | 방 이름이 40자를 넘었습니다 |

## 쿠폰

| Reason | 설명 |
|--------|------|
| `CouponNotFound` | 존재하지 않는 쿠폰 코드입니다 |
| `CouponInactive` | 운영이 사용을 중지한 쿠폰입니다 |
| `CouponExpired` | 사용 기한이 지난 쿠폰입니다 |
| `CouponAlreadyUsed` | 일반 쿠폰은 그 코드가 이미 쓰였고, 키워드 쿠폰은 본인이 이미 썼습니다 |
| `CouponExhausted` | 키워드 쿠폰의 최대 사용 횟수가 소진되었습니다 |

## 채팅

| Reason | 설명 |
|--------|------|
| `ChatChannelNotFound` | 존재하지 않는 채널 코드입니다 |
| `ChatChannelInactive` | 운영이 채팅을 중지한 채널입니다. 읽기는 계속 가능합니다 |
| `ChatMessageEmpty` | 보낼 내용이 비어 있습니다 |
| `ChatMessageTooLong` | 채널에 설정된 최대 글자 수를 넘었습니다 |
| `ChatMuted` | 채팅이 차단된 계정입니다 |
| `ChatTooFast` | 채널에 설정된 연속 채팅 간격을 지키지 않았습니다 |
| `ChatScopeUnavailable` | 프로필에 서버가 없어 서버 채팅을 쓸 수 없습니다 |
| `ChatChannelsEmpty` | 구독할 채널 코드가 하나도 없습니다 |
| `ChatCursorsInvalid` | 조회 커서 형식이 올바르지 않습니다 |
| `ChatKindUnsupported` | 지원하지 않는 채널 종류입니다 |

## 고객센터

| Reason | 설명 |
|--------|------|
| `CustomerCenterLoginRequired` | 고객센터를 열 수 없습니다. 로그인 상태가 아니고, 차단된 계정이 이 기기에 남긴 로그인 기록도 없습니다. 로그인한 뒤 다시 엽니다 |
| `CustomerCenterNotShown` | 기기가 6초 안에 고객센터 창을 띄우지 못했습니다. 다른 화면이 이미 떠 있을 때 주로 생깁니다. 잠시 뒤 다시 엽니다 |
| `LegalVersionNotPublished` | 약관 동의에 넘긴 버전이 운영 콘솔에서 게시한 버전이 아닙니다. 약관 버전 조회로 받은 값을 넘깁니다 |

## 푸시 알림

| Reason | 설명 |
|--------|------|
| `PushUnsupportedPlatform` | 에디터·PC처럼 푸시를 쓸 수 없는 환경입니다. Android·iOS 기기에서만 됩니다 |
| `PushNotConfigured` | `SupabaseSettings`의 푸시 알림 사용이나 Firebase 값이 비어 있거나, 빌드에 푸시 부품이 들어가지 않았습니다 |
| `PushPermissionDenied` | 플레이어가 기기의 알림 권한을 허용하지 않았습니다 |
| `PushTokenUnavailable` | 기기에서 푸시 주소를 받지 못했습니다. 네트워크·Google Play 서비스·애플 등록 실패일 수 있습니다 |
| `PushTokenInvalid` | 서버가 기기 푸시 주소의 형식을 거절했습니다. SDK 쪽 오류입니다 |
| `PushNightRequiresAdConsent` | 광고 수신에 동의하지 않은 플레이어의 야간 수신 동의만 켜려 했습니다. 광고 수신 동의와 함께 받습니다 |
| `ProfileNotFound` | 로그인한 계정의 플레이어 프로필이 없습니다. 로그인 후처리가 끝난 뒤 다시 부릅니다 |
