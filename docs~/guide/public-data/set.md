# 공개 데이터 쓰기

```csharp
Task<SupabaseResult> Supabase.SetPublicDataAsync<T>(T data)
```

다른 플레이어에게 보여 줄 내 공개 데이터를 통째로 바꿉니다. `T`는 게임이 정한 클래스이고 JSON 객체로 바뀌어야 합니다. 16KB까지 저장합니다.

```csharp
var r = await Supabase.SetPublicDataAsync(myPublicData);
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `data` | 저장할 값. 클래스·딕셔너리처럼 JSON 객체가 되는 값 |

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.PublicDataInvalid` | 값이 비었거나 JSON 객체가 아닙니다 |
| `SupabaseReason.PublicDataTooLarge` | 공개 데이터가 16KB를 넘습니다 |

**실사용 예시**

판이 끝나 최고 기록이 바뀌었을 때 지금 공개할 값 전체를 다시 써 둡니다.

```csharp
public async void OnStageCleared(string mode, int wave)
{
    if (wave <= publicData.BestWave.GetValueOrDefault(mode)) return;

    publicData.BestWave[mode] = wave;
    var result = await Supabase.SetPublicDataAsync(publicData);
    if (!result.IsSuccess)
        Debug.LogWarning($"공개 기록 저장 실패: {result.Reason}");   // 다음 갱신 때 다시 써 둡니다
}
```
