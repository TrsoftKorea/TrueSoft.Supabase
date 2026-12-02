# 플레이어 신고

```csharp
Task<SupabaseResult> Supabase.ReportPlayerAsync(
    string              accountId,
    IEnumerable<string> reasons,
    string              memo          = null,
    long?               chatMessageId = null)
```

플레이어를 운영자에게 신고합니다. 운영 콘솔에 신고받은 플레이어마다 사유별 횟수가 모여 보이고, 운영자가 처리합니다. 같은 플레이어는 24시간에 한 번, 하루에 20건까지 보낼 수 있습니다.

```csharp
var r = await Supabase.ReportPlayerAsync(player.AccountId, new[] { "abuse", "grief" });
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `accountId` | 신고할 플레이어의 계정 ID |
| `reasons` | 게임이 정한 사유 코드. 1~10개, 각 40자까지, 같은 코드는 하나로 셉니다 |
| `memo` | 플레이어가 적은 설명. 500자까지 (기본값: `null`) |
| `chatMessageId` | 신고할 채팅 메시지의 `Id`. 넘기면 그 메시지 내용이 신고와 함께 남습니다 (기본값: `null`) |

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.PlayerTargetRequired` | 대상 계정이 지정되지 않았습니다 |
| `SupabaseReason.PlayerTargetSelf` | 자기 자신을 신고하려 했습니다 |
| `SupabaseReason.PlayerNotFound` | 대상 계정이 없습니다. 탈퇴한 플레이어일 수 있습니다 |
| `SupabaseReason.PlayerReportReasonInvalid` | 사유가 없거나, 10개를 넘거나, 40자를 넘는 사유가 있습니다 |
| `SupabaseReason.PlayerReportMemoTooLong` | 메모가 500자를 넘습니다 |
| `SupabaseReason.PlayerReportMessageInvalid` | 채팅 메시지가 없거나 신고 대상이 보낸 메시지가 아닙니다 |
| `SupabaseReason.PlayerReportTooSoon` | 같은 플레이어를 24시간 안에 이미 신고했습니다 |
| `SupabaseReason.PlayerReportLimitReached` | 24시간 동안 보낼 수 있는 신고 20건을 넘었습니다 |

**실사용 예시**

신고 창에서 고른 사유를 코드로 바꿔 보냅니다. 채팅 말풍선에서 연 신고면 그 메시지 `Id`도 넘깁니다.

```csharp
public async void OnSubmitReport(string accountId, List<string> checkedReasons, string memo, long? chatMessageId)
{
    var result = await Supabase.ReportPlayerAsync(accountId, checkedReasons, memo, chatMessageId);
    if (result.IsSuccess) { ShowToast("신고했습니다"); CloseReportPopup(); return; }

    ShowToast(result.Reason switch
    {
        SupabaseReason.PlayerReportTooSoon      => "이미 신고한 플레이어입니다",
        SupabaseReason.PlayerReportLimitReached => "오늘은 더 신고할 수 없습니다",
        SupabaseReason.PlayerReportMemoTooLong  => "설명은 500자까지 적을 수 있습니다",
        _                                       => "신고하지 못했습니다",
    });
}
```

::: tip 사유 코드는 바꾸지 마세요
운영 콘솔은 같은 코드끼리 횟수를 모읍니다. 화면 문구는 바꿔도 되지만 보내는 코드는 한 번 정하면 그대로 두세요.
:::
