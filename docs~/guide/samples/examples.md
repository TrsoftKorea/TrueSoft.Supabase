# 예제

`SupabaseRuntime`이 있는 씬에 `ExampleSupabaseScenarios` 컴포넌트를 추가하면  
Play Mode에서 키보드로 각 기능을 즉시 테스트할 수 있습니다.

## 샘플을 여러 개 함께 쓸 때 {#focus}

샘플 대부분이 `1`·`2`·`3`… 을 쓰기 때문에, 한 씬에 여러 개를 놓으면 키 하나에 여러 동작이 동시에 실행됩니다.

그래서 샘플이 둘 이상이면 **한 번에 하나만 키를 받습니다.** `Tab` 으로 대상을 넘기고, 바뀔 때마다 콘솔에 현재 대상이 찍힙니다. 씬에 샘플이 하나뿐이면 아무것도 누를 필요 없이 그대로 동작합니다.

## 키보드 단축키

| 키 | 동작 |
|----|------|
| `Q` | 익명 로그인 |
| `I` | Google 로그인 · Android 네이티브 |
| `P` | 익명 계정에 Google 연동 |
| `K` | Google 연동 해제 |
| `B` | Apple 로그인 · 플랫폼 자동 |
| `H` | 익명 계정에 Apple 연동 · iOS 네이티브 |
| `L` | Apple 연동 해제 |
| `W` | 로그아웃 |
| `O` | 세션 복원 |
| `R` | 유저 데이터 전체 로드 |
| `V` | 유저 데이터 즉시 저장 |
| `F` | 레벨 +1 · 자동 저장 시연 |
| `X` | 세이브 삭제 · 기본값 리셋 + 재로드 |
| `T` | RemoteConfig 값 읽기 |
| `E` | RemoteConfig Listener 시작/종료 토글 |
| `N` | 닉네임 설정 후 내 프로필 조회 |
| `A` | 현재 세션 상태 출력 · IsAnonymous, UserId, Name 등 |
| `J` | 서버 시간 조회 |
| `G` | 차단 정보 조회 |
| `D` | 탈퇴 신청 |

::: info
Apple 로그인 키 `B`·연동 키 `H`는 실기기 빌드에서만 동작하며 에디터는 지원하지 않습니다. 설정은 [Apple 로그인](/guide/social/apple/)을 참고하세요.
:::

## SamplePlayerSave

`StaticUserSave`를 상속해 DB 컬럼을 C# 프로퍼티에 연결하는 최소 예시 클래스로, 별도 파일 없이 `ExampleSupabaseScenarios.cs` 안에 함께 정의돼 있습니다. 실제 프로젝트에서는 [클래스 생성기](/guide/user-data/class-gen)로 만드세요.

샘플을 돌리기 전에 운영 콘솔 **데이터 필드**에서 아래 두 필드를 추가하고 게시합니다. 새 프로젝트에는 이 필드가 없어 그대로 실행하면 불러오기가 실패합니다.

| 필드 | 타입 | 기본값 |
|------|------|--------|
| `level` | `int` | 1 |
| `coins` | `int` | 0 |

```csharp
[Serializable]
[JsonObject(MemberSerialization.Fields)]   // Newtonsoft가 internal 필드 저장/로드
public sealed class Row
{
    [DataColumn("level")] internal int level;   // 필드는 internal — 프로퍼티로 접근
    [DataColumn("coins")] internal int coins;
}

public static int Level
{
    get => Instance.Current.level;
    set { if (Instance.Current.level == value) return;
          Instance.Current.level = value; Instance.MarkDirty(); }
}
```

프로퍼티에 값을 쓰면 `MarkDirty()`가 자동 호출되고, `SupabaseRuntime`이 쿨타임 주기로 자동 저장합니다.  
씬 전환·로그아웃 직전처럼 즉시 저장이 필요한 시점에는 명시적으로 호출합니다.

```csharp
SamplePlayerSave.Level += 1;                             // 변경 → 자동 저장 예약
await Supabase.SaveNowAsync(timeoutMs: 5000);        // 즉시 저장
```

## SampleIAPScenarios

`com.unity.purchasing` 최신 버전을 설치하면 자동으로 활성화됩니다. 최소 5.1 이상을 권장합니다.

**사전 준비**
1. `com.unity.purchasing` 설치
2. [프로젝트 생성](/guide/start/project) 완료
3. Inspector에서 `productId` 입력

**구매 흐름**

```csharp
// 1. 로그인 후 IAP 초기화
var result = await SupabaseIAP.CreateIAPAsync(
    productIds: new[] { productId },
    onGrant:    OnGrantItemAsync,
    onFailed:   OnPurchaseFailed,
    timeoutMs:  10_000);
if (!result.IsSuccess) return;
_iapFacade = result.Data;

// 2. 구매 시작
_iapFacade.Purchase(productId);

// 3. 서버 검증 성공 → 아이템 지급 콜백
private async Task<bool> OnGrantItemAsync(string productId, bool alreadyGranted)
{
    if (alreadyGranted) return true; // 이미 지급됨 → 소비만 완료
    await MyInventory.GiveItemAsync(productId);
    return true; // true 반환 시 SDK가 지급 완료를 기록하고 ConfirmPurchase(소비) 호출
}
```

::: tip
`alreadyGranted` 처리는 [중복 지급 방지](/guide/iap/usage#duplicate-grant)를 참고하세요.
:::

## SampleMailbox

`SupabaseRuntime`이 있는 씬에 `SampleMailbox` 컴포넌트를 붙이면 우편함 조회·수령·삭제를 [분류](/guide/mailbox/#category)별로 테스트할 수 있습니다.

**사전 준비**
1. [프로젝트 생성](/guide/start/project) 완료
2. Inspector에서 `Demo Category`·`Demo Item Key` 확인(기본값 `event`·`gold`)
3. 키 `1`로 로그인 후 출력된 `UserId` 계정에 운영 콘솔 **우편 발송**으로 테스트 우편 발송. 분류와 보상 키는 위 Inspector 값과 맞춥니다

| 키 | 동작 |
|----|------|
| `1` | 익명 로그인 + 발송 대상 `UserId` 출력 |
| `2` | 전체 목록 조회 |
| `3` | `Demo Category` 분류만 조회 |
| `4` | 분류별 현황 `ByCategory` 출력 |
| `5` | 첫 미수령 우편 보상 수령 |
| `6` | `Demo Category` 분류 일괄 수령 |
| `7` | `Demo Category` 읽은 우편 일괄 삭제 |
| `8` | 첫 삭제 가능 우편 삭제 |

::: tip
키 `5`·`6`의 보상 수령은 보상 키가 [서버가 지급하는 꼴](/guide/mailbox/#server-grant)이거나 [아이템 핸들러](/guide/mailbox/item-handler)가 등록된 키일 때 성공합니다. 샘플은 `Awake`에서 `Demo Item Key`에 로그만 남기는 데모 핸들러를 자동 등록합니다.
:::

## SampleFriend

`SupabaseRuntime`이 있는 씬에 `SampleFriend` 컴포넌트를 붙이면 [친구](/guide/friend/) 검색·요청·수락과 [귓속말](/guide/chat/#direct)을 테스트할 수 있습니다.

**사전 준비**
1. [프로젝트 생성](/guide/start/project) 완료
2. 상대가 될 계정을 따로 하나 만들고 [닉네임](/guide/display-name/nickname/set)을 정해 둡니다. 혼자서는 요청을 주고받을 수 없습니다.
3. Inspector의 `Target Nickname`에 그 닉네임을 넣습니다

| 키 | 동작 |
|----|------|
| `1` | 익명 로그인 |
| `2` | `Target Nickname` 으로 검색 |
| `3` | 검색된 상대에게 요청 전송 |
| `4` | 받은 요청 목록 출력 |
| `5` | 받은 요청 중 첫 번째 수락 |
| `6` | 친구 목록 출력 |
| `7` | 첫 친구에게 `Message` 귓속말 전송 |
| `8` | 그 친구와 주고받은 귓속말 출력 |

::: tip 두 기기로 번갈아 확인합니다
한 계정으로 `3`을 눌러 요청을 보내고, 다른 계정으로 로그인해 `4`·`5`로 받습니다. 에디터와 빌드를 같이 띄우면 편합니다.
:::

## SampleMatchLobby

`SupabaseRuntime`이 있는 씬에 `SampleMatchLobby` 컴포넌트를 붙이면 [매치 로비](/guide/match-lobby/)의 생성·초대·시작과 [로비 대화](/guide/chat/send-lobby)를 테스트할 수 있습니다. 초대는 친구가 아니어도 되므로 계정 ID만 있으면 됩니다.

**사전 준비**
1. 초대할 상대 계정을 하나 준비합니다. 친구가 아니어도 됩니다.
2. Inspector의 `Game Code` 확인(기본값 `arena_1v1`)
3. 추가 초대를 시험하려면 `Invite Account Id`에 대상 계정 ID를 넣습니다
4. 방 이름·정원을 바꿔 보려면 `Lobby Name`·`Max Members`를 고칩니다

| 키 | 동작 |
|----|------|
| `1` | 익명 로그인 |
| `2` | 이름·정원·맵 정보를 넣어 로비 생성 + 초대 |
| `3` | 내 로비 목록 출력 |
| `4` | 받은 초대 중 첫 번째 수락 |
| `5` | `Invite Account Id` 추가 초대 |
| `6` | 내 참가자 칸 지정 |
| `7` | 시작 알림 |
| `8` | 로비 취소 |
| `9` | 로비 나가기 |
| `0` | 로비 대화 보내기 |
| `-` | 로비 대화 읽기 |
