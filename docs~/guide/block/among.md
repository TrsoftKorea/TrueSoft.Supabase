# 차단 확인

```csharp
Task<SupabaseResult<IReadOnlyList<string>>> Supabase.GetBlockedAmongAsync(IEnumerable<string> accountIds)
```

넘긴 계정 중 나와 어느 쪽이든 차단이 걸린 계정만 돌려줍니다. 게임이 직접 짝을 고르는 매칭에서 후보를 거를 때 씁니다. 누가 누구를 차단했는지는 알려 주지 않습니다.

```csharp
var r = await Supabase.GetBlockedAmongAsync(candidateIds);
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `accountIds` | 확인할 계정 ID들. 200개까지, 빈 값은 건너뜁니다 |

**반환**

`.Data`는 차단이 걸린 계정 ID 목록입니다. 없으면 빈 목록입니다.

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.PlayerIdsTooMany` | 한 번에 확인할 수 있는 계정 수 200개를 넘었습니다 |

**실사용 예시**

매칭 후보를 받은 뒤 차단이 걸린 사람을 빼고 짝을 고릅니다.

```csharp
public async Task<string> PickOpponent(List<string> candidates)
{
    var blocked = await Supabase.GetBlockedAmongAsync(candidates);
    if (blocked.IsSuccess)
        candidates.RemoveAll(id => blocked.Data.Contains(id));

    return candidates.Count > 0 ? candidates[Random.Range(0, candidates.Count)] : null;
}
```
