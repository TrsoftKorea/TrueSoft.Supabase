# 차단 해제

```csharp
Task<SupabaseResult> Supabase.UnblockPlayerAsync(string accountId)
```

차단을 풉니다. 다시 친구 요청·초대를 주고받을 수 있고 채팅도 보입니다. 차단 때 끊긴 친구 관계는 되살아나지 않습니다.

```csharp
var r = await Supabase.UnblockPlayerAsync(blocked.AccountId);
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `accountId` | [차단 목록](/guide/block/list)의 `AccountId` |

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.PlayerTargetRequired` | 대상 계정이 지정되지 않았습니다 |
| `SupabaseReason.PlayerBlockNotFound` | 차단하지 않은 플레이어의 차단을 풀려 했습니다 |

**실사용 예시**

차단 목록 화면의 해제 버튼입니다. 이미 풀려 있었어도 목록에서 뺍니다.

```csharp
public async void OnClickUnblock(BlockedPlayer blocked)
{
    var result = await Supabase.UnblockPlayerAsync(blocked.AccountId);
    if (result.IsSuccess || result.Reason == SupabaseReason.PlayerBlockNotFound)
    {
        RemoveFromBlockList(blocked);
        return;
    }
    ShowToast("차단을 풀지 못했습니다");
}
```
