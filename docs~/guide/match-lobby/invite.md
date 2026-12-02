# 추가 초대

```csharp
Task<SupabaseResult> Supabase.InviteToMatchLobbyAsync(string lobbyId, string accountId)
```

진행 중인 로비에 사람을 더 초대합니다. 호스트만 부를 수 있고, **친구가 아니어도 됩니다**.

```csharp
var r = await Supabase.InviteToMatchLobbyAsync(_currentLobbyId, anotherFriend.AccountId);
if (r.IsSuccess)
    AddPendingMemberRow(anotherFriend);
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `lobbyId` | [로비 생성](/guide/match-lobby/create)이 돌려준 `LobbyId` |
| `accountId` | 초대할 친구의 계정 ID |

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.MatchLobbyNotFound` | 해당 로비가 없거나 호스트가 아닙니다 |
| `SupabaseReason.MatchLobbyNotOpen` | 로비가 이미 시작됐거나 취소·만료되었습니다 |
| `SupabaseReason.MatchLobbyInviteLimitReached` | 상대가 떠안고 있는 대기 초대가 상한에 도달했습니다 |
| `SupabaseReason.PlayerBlocked` | 내가 차단한 플레이어입니다. [차단 해제](/guide/block/unblock) 뒤에 할 수 있습니다 |
| `SupabaseReason.BlockedByPlayer` | 상대가 나를 차단했습니다 |
| `SupabaseReason.MatchLobbyInviteTooFast` | 연속 초대 최소 간격을 지키지 않았습니다 |
| `SupabaseReason.MatchLobbyFull` | 로비 정원이 가득 찼습니다 |

**실사용 예시**

대기실의 초대 창에서 닉네임으로 찾은 플레이어를 초대하고, 자리가 없거나 닫힌 방이면 알려 줍니다.

```csharp
public async void OnClickInvite(FriendSearchResult target)
{
    var result = await Supabase.InviteToMatchLobbyAsync(_currentLobbyId, target.AccountId);
    if (result.IsSuccess) { AddPendingMemberRow(target.Name); return; }

    switch (result.Reason)
    {
        case SupabaseReason.MatchLobbyFull:    ShowToast("방이 가득 찼습니다"); break;
        case SupabaseReason.MatchLobbyNotOpen: ShowToast("이미 시작했거나 닫힌 방입니다"); CloseWaitingRoom(); break;
        default:                               ShowToast("초대하지 못했습니다"); break;
    }
}
```
