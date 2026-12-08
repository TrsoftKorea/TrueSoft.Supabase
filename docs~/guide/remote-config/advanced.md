# 더 알아보기

더 복잡한 JSON 구조나 타입이 필요할 때 참고하세요.

## 설정 클래스 작성

DB에 저장된 JSON 구조에 맞게 클래스를 작성합니다. 지원하는 타입은 다음과 같습니다.

```csharp
using System.Collections.Generic;
using Newtonsoft.Json;
using TrueBase.Unity;

[RemoteConfigKey("gameplay_v1")]
public class GameplayConfig
{
    // ── 기본 타입 ────────────────────────────────────────────────────────────
    public bool   enabled;          // JSON: "enabled"
    public int    maxLevel;         // JSON: "maxLevel"
    public float  spawnInterval;    // JSON: "spawnInterval"
    public string announcement;     // JSON: "announcement"

    // ── JSON 키와 필드명이 다를 때 ────────────────────────────────────────────
    [JsonProperty("max_stamina")]
    public int MaxStamina;          // JSON: "max_stamina" → C#: MaxStamina

    // ── nullable (JSON에 키가 없을 때 null로 남겨두고 싶을 때) ────────────────
    public int?   bonusLevel;       // null이면 기본값 적용
    public float? eventMultiplier;

    // ── 컬렉션 ────────────────────────────────────────────────────────────────
    public List<string>            bannedWords;    // JSON: ["word1", "word2"]
    public int[]                   stageClearExp;  // JSON: [100, 200, 400]
    public Dictionary<string, int> itemDropRate;   // JSON: {"sword": 10, "shield": 5}

    // ── 중첩 클래스 ───────────────────────────────────────────────────────────
    public StaminaConfig stamina;   // JSON: "stamina": { ... }
    public BattleConfig  battle;    // JSON: "battle":  { ... }

    public class StaminaConfig
    {
        public int   max;
        public int   regenSec;
        public float regenAmount;
    }

    public class BattleConfig
    {
        public float playerDmg;
        public float enemyHpScale;

        // 중첩 안의 중첩도 가능
        public BossConfig boss;

        public class BossConfig
        {
            public float hpMultiplier;
            public int   spawnFloor;
        }
    }
}
```

중첩 클래스를 포함한 설정 클래스는 매개변수 없는 생성자로 역직렬화됩니다. 생성자를 직접 정의했다면 기본 생성자도 함께 두면 됩니다. 생성기로 만들면 자동으로 처리됩니다.

중첩 객체는 `?.`로 접근합니다. JSON에 해당 키가 없으면 `null`이므로 null 체크를 함께 합니다. 아래 `cfg`는 읽어 온 설정 객체입니다.

```csharp
float dmg    = cfg?.battle?.playerDmg ?? 1f;
float bossHp = cfg?.battle?.boss?.hpMultiplier ?? 1f;
int   maxSt  = cfg?.stamina?.max ?? 100;
```

## 클래스 생성기

JSON 구조를 보고 C# 클래스를 직접 작성하는 대신 자동으로 생성할 수 있습니다.

1. 메뉴 **TrueSoft > Supabase > 클래스 생성 > 원격 설정** 열기. [생성기 토큰](/guide/start/project#connection)는 창 상단에서 바로 입력합니다
2. **키 목록 가져오기**를 누릅니다. `remote_config` 테이블의 키 목록이 드롭다운으로 표시됩니다
3. 키를 선택하고 **필드 목록 가져오기**를 누릅니다. DB의 JSON 구조가 필드 목록으로 표시됩니다
4. 타입을 바꾸려면 **CSV로 저장하기**로 받은 파일을 편집한 뒤 **CSV 불러오기**로 반영합니다. `int`를 `long`으로, `string`을 `List<string>`으로 바꾸는 식입니다
5. 클래스명 확인 (키 이름에서 자동 유도, 수정 가능)
6. **소스 생성**을 누른 뒤 **저장**으로 `.cs` 파일을 프로젝트에 저장합니다

CSV의 열은 `필드` · `타입` · `포함`입니다. `필드`는 필드 경로로, 매칭 키이므로 수정하면 안 됩니다. `포함`은 `1`이 포함, `0`이 제외입니다. 중첩 객체 행의 `타입`은 `(중첩 객체)`로 표시되며 수정할 수 없습니다. [유저 데이터 클래스의 CSV 편집](/guide/user-data/class-gen#csv-edit)과 같은 방식입니다.

생성된 클래스는 `[RemoteConfigKey]` 어트리뷰트가 포함되어 있어 바로 사용할 수 있습니다. 운영 콘솔에서 필드마다 적은 설명은 필드 주석으로 들어가고, 필드는 콘솔에서 정한 순서대로, 순서를 정하지 않은 필드는 콘솔 표와 같은 이름순으로 생성됩니다. 콘솔에서 바꾼 뒤에는 다시 생성해야 반영됩니다.

```csharp
// 생성된 클래스는 두 패턴 모두 그대로 사용 가능
var result   = await RemoteConfig<GameplayV1Config>.GetAsync();
var listener = RemoteConfig<GameplayV1Config>.CreateListener(cfg => Apply(cfg), pollInterval: 60f);
```

::: tip
같은 JSON 키 이름이 중첩 객체에서 반복되면 기존 파일 타입 복원이 해당 키에 대해 스킵됩니다. JSON 키 이름이 겹치지 않도록 설계하세요.
:::
