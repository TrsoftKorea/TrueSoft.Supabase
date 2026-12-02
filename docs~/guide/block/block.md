# 플레이어 차단

```csharp
Task<SupabaseResult> Supabase.BlockPlayerAsync(string accountId)
```

플레이어를 차단합니다. 친구 관계·오가던 친구 요청·받아 둔 로비 초대가 함께 정리되고, 그 뒤로 서로 친구 요청·초대를 할 수 없으며 그 플레이어의 채팅이 내려오지 않습니다. 이미 차단한 플레이어면 그대로 성공합니다.

```csharp
var r = await Supabase.BlockPlayerAsync(player.AccountId);
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `accountId` | 차단할 플레이어의 계정 ID. 친구 목록·검색 결과·채팅 메시지의 `AccountId` |

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.PlayerTargetRequired` | 대상 계정이 지정되지 않았습니다 |
| `SupabaseReason.PlayerTargetSelf` | 자기 자신을 차단하려 했습니다 |
| `SupabaseReason.PlayerNotFound` | 대상 계정이 없습니다. 탈퇴한 플레이어일 수 있습니다 |
| `SupabaseReason.PlayerBlockLimitReached` | 차단할 수 있는 수 500명을 넘었습니다 |

**실사용 예시**

다른 플레이어 정보 팝업의 차단 버튼에서 확인 창을 거쳐 차단하고, 열려 있는 친구 목록과 채팅을 다시 불러옵니다.

```csharp
public async void OnClickBlock(string accountId, string name)
{
    if (!await ShowConfirmPopup($"{name}님을 차단할까요?")) return;

    var result = await Supabase.BlockPlayerAsync(accountId);
    if (result.IsSuccess)
    {
        ShowToast("차단했습니다");
        RemoveFromFriendList(accountId);
        HideChatFrom(accountId);   // 이미 받은 말풍선은 게임이 지웁니다
        return;
    }
    if (result.Reason == SupabaseReason.PlayerBlockLimitReached)
        ShowToast("더 차단할 수 없습니다. 차단 목록을 정리해 주세요");
}
```

::: tip 이미 받은 채팅은 게임이 지웁니다
차단 뒤로 새로 받는 채팅에서는 서버가 그 플레이어의 메시지를 뺍니다. 화면에 이미 떠 있는 말풍선은 게임이 `AccountId`로 걸러 지우세요.
:::
