# 차단 목록

```csharp
Task<SupabaseResult<IReadOnlyList<BlockedPlayer>>> Supabase.GetBlockedPlayersAsync()
```

내가 차단한 플레이어 목록을 최근 차단 순으로 돌려줍니다.

```csharp
var r = await Supabase.GetBlockedPlayersAsync();
```

**반환**

`.Data`는 `IReadOnlyList<BlockedPlayer>`입니다.

| 프로퍼티 | 타입 | 설명 |
|---------|------|------|
| `AccountId` | `string` | 차단한 플레이어의 계정 ID |
| `Name` | `string` | 닉네임. 없으면 빈 문자열 |
| `BlockedAt` | `DateTimeOffset` | 차단한 시각 |

**실사용 예시**

설정의 차단 목록 화면을 열 때 불러와 줄마다 해제 버튼을 둡니다.

```csharp
public async void OnOpenBlockList()
{
    ShowLoading();
    var result = await Supabase.GetBlockedPlayersAsync();
    HideLoading();

    if (!result.IsSuccess) { ShowToast("목록을 불러오지 못했습니다"); return; }
    ShowBlockList(result.Data);   // 줄마다 UnblockPlayerAsync 버튼
}
```
