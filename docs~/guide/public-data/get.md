# 공개 데이터 읽기

```csharp
Task<SupabaseResult<PlayerPublicData<T>>> Supabase.GetPublicDataAsync<T>(string accountId)
```

플레이어의 공개 데이터와 닉네임을 읽습니다. 써 둔 것이 없으면 빈 객체로 만든 `T`가 옵니다. 그 플레이어가 나를 차단했거나 탈퇴했으면 실패합니다.

```csharp
var r = await Supabase.GetPublicDataAsync<MyPublicData>(friend.AccountId);
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `accountId` | 읽을 플레이어의 계정 ID. 친구 목록·채팅 메시지의 `AccountId` |

**반환**

`.Data`는 `PlayerPublicData<T>`입니다.

| 프로퍼티 | 타입 | 설명 |
|---------|------|------|
| `AccountId` | `string` | 계정 ID |
| `Name` | `string` | 닉네임. 없으면 빈 문자열 |
| `Data` | `T` | 그 플레이어가 써 둔 값 |
| `UpdatedAt` | `DateTimeOffset?` | 마지막으로 써 둔 시각. 써 둔 적이 없으면 `null` |

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.PlayerTargetRequired` | 대상 계정이 지정되지 않았습니다 |
| `SupabaseReason.PlayerNotFound` | 대상 계정이 없거나 나를 차단했습니다 |

**실사용 예시**

친구 목록에서 줄을 누르면 정보 팝업을 띄우고, 불러오는 동안 로딩을 보입니다.

```csharp
public async void OnClickPlayer(string accountId)
{
    var popup = OpenPlayerInfoPopup();
    popup.ShowLoading();

    var result = await Supabase.GetPublicDataAsync<MyPublicData>(accountId);
    if (!result.IsSuccess)
    {
        popup.Close();
        ShowToast("플레이어 정보를 볼 수 없습니다");
        return;
    }
    popup.Show(result.Data.Name, result.Data.Data.Heroes, result.Data.Data.BestWave);
}
```
