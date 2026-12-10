# 사용법

## 초기화

```csharp
Task<SupabaseResult<IAPFacade>> SupabaseIAP.CreateIAPAsync(
    string[]                       productIds,
    Func<string, bool, Task<bool>> onGrant,
    Action<IAPPurchaseFailedInfo>  onFailed  = null,
    int                            timeoutMs = 10_000,
    Action<IAPPurchaseEndInfo>     onEnded   = null)
```

Unity IAP를 초기화하고 서버 영수증 검증 파이프라인을 연결합니다. Android/iOS를 자동 감지하므로 대부분의 게임은 이 메서드 하나면 됩니다.

```csharp
var result = await SupabaseIAP.CreateIAPAsync(productIds, async (productId, alreadyGranted) =>
{
    if (alreadyGranted) return true;   // 이미 지급된 결제의 재처리는 소비만 완료합니다
    await MyInventory.GiveItemAsync(productId);
    return true;
});
if (!result.IsSuccess) return;
var iap = result.Data;
```

**파라미터**

| 파라미터 | 설명 |
|----------|------|
| `productIds` | 등록할 소모품 ID 목록 |
| `onGrant` | 서버 검증 완료 후 아이템 지급 콜백. `(productId, alreadyGranted)`를 받고, `true`를 반환하면 SDK가 결제를 소비 처리. [자세히](#duplicate-grant) |
| `onFailed` | 구매 실패 콜백. `IAPPurchaseFailedInfo.ProductId`·`.FailureReason` (기본값: `null`) |
| `timeoutMs` | 초기화 대기 최대 시간 ms (기본값: `10_000`) |
| `onEnded` | 결제 한 건이 끝날 때마다 한 번 오는 콜백. [자세히](#purchase-end) (기본값: `null`) |

**반환**

`.Data`는 `IAPFacade`입니다. 이후 `iap.Purchase(productId)`로 결제창을 엽니다.

**에러 코드**

| Reason | 설명 |
|--------|------|
| `SupabaseReason.IapProductIdsEmpty` | `productIds`가 비어 있습니다 |
| `SupabaseReason.IapServicesInitFailed` | Unity Services 초기화에 실패했습니다 |
| `SupabaseReason.IapInitTimeout` | 제한 시간 안에 초기화가 끝나지 않았습니다 |
| `SupabaseReason.IapStoreConnectFailed` | Google Play에 연결하지 못했습니다. 기기에 스토어 계정이 없거나 네트워크가 끊긴 경우입니다. App Store는 연결 단계에서 실패를 알리지 않아 `IapInitTimeout`으로 옵니다 |

**실사용 예시**

로그인이 끝난 뒤 상점을 준비하고, 상품 버튼에서 결제창을 엽니다.

```csharp
async Task OnSignedInAsync()
{
    var result = await SupabaseIAP.CreateIAPAsync(ShopCatalog.ProductIds, GrantAsync,
        onFailed: info => ShowToast("결제가 완료되지 않았습니다"));
    if (!result.IsSuccess) { ShowToast("상점을 불러오지 못했습니다"); return; }

    iap = result.Data;
}

public void OnClickBuy(string productId)
{
    if (iap == null || !iap.Purchase(productId))
        ShowToast("지금은 구매할 수 없습니다");
}
```

::: warning 로그인 완료 후 호출
`CreateIAPAsync`는 로그인 완료 후에 호출하세요. 자동 로그인 경로에서도 동일합니다. 초기화 도중 스토어에 남아있는 미처리 주문이 있으면 [구매 처리 흐름](#purchase-flow)이 곧바로 재시작되는데, 이때 세션이 없으면 서버 검증이 실패해 불필요한 재시도가 한 번 낍니다.
:::

## 구매 처리 흐름 {#purchase-flow}

`iap.Purchase(productId)`로 결제창을 연 뒤, 실제 지급까지는 이런 순서로 진행됩니다.

```
결제 완료
  └─ 서버 영수증 검증
       ├─ 실패 → 종료. 주문은 Pending 유지 → 다음 CreateIAPAsync(재초기화)에서 재시도
       └─ 성공 → onGrant 호출
            ├─ true 반환 → 소비(Confirm) 처리 → 완료
            └─ false 반환 또는 예외 → 소비 안 함. 주문은 Pending 유지 → 다음 재초기화에서 재시도
```

**소비 처리는 항상 `onGrant`가 끝난 뒤에만 일어납니다.** 지급이 확실히 됐다고 게임 코드가 `true`로 확인해 준 다음에야 SDK가 스토어에 "이 결제 끝났다"고 알립니다. 순서가 반대라면 소비 처리부터 해버린 뒤 지급이 실패했을 때 그 결제 기록을 되돌릴 방법이 없습니다.

서버 검증이 실패하거나 `onGrant`가 `false`를 반환한 주문은 스토어에 **Pending 상태로 남아** 다음 `CreateIAPAsync` 호출 때 자동으로 다시 처리됩니다. 보통 다음 앱 실행 때입니다.

## 우편으로 지급 {#mail-delivery}

운영 콘솔 「결제 상품」에 상품을 등록하면 그 상품은 바로 지급하지 않고 우편함으로 보냅니다. 결제 확인이 통과하는 순간 서버가 우편을 넣으므로, 앱이 꺼져도 우편은 남습니다. 이때 `onGrant`는 불리지 않고 `onEnded`의 `IAPPurchaseEndInfo.Mailed`가 `true`입니다. 우편 아이템은 [우편 아이템 처리](/guide/mailbox/item-handler)와 같은 방식으로 받는 순간 지급됩니다.

```csharp
void OnPurchaseEnded(IAPPurchaseEndInfo info)
{
    HideLoading();
    if (info.Mailed) ShowToast("우편함에서 받아 주세요");
}
```

결제 우편은 분류 `purchase`로 들어갑니다. 우편함에 결제 탭을 따로 두려면 `Supabase.GetMailsAsync(category: "purchase")`로 불러옵니다. 콘솔에 등록하지 않은 상품은 지금처럼 `onGrant`로 바로 지급합니다.

## 결제 중 로딩 {#purchase-end}

결제 한 건은 위 흐름의 어느 길로 끝나든 `onEnded`가 **정확히 한 번** 옵니다. 결제창이 닫히고 서버 확인을 시작할 때는 `iap.OnPurchaseVerifying`이 상품 ID와 함께 옵니다. 서버 확인 동안 로딩을 띄우고 `onEnded`에서 걷으면 됩니다.

```csharp
iap.OnPurchaseVerifying += productId => ShowLoading();

void OnPurchaseEnded(IAPPurchaseEndInfo info)
{
    HideLoading();
    if (info.Status == IAPPurchaseStatus.Granted) ShowToast("구매가 완료되었습니다");
    else if (info.Status != IAPPurchaseStatus.StoreFailed) ShowToast("구매를 확인하지 못했습니다. 다시 실행하면 이어서 처리됩니다");
}
```

| 프로퍼티 | 타입 | 설명 |
|---------|------|------|
| `ProductId` | `string` | 상품 ID. 알 수 없으면 `"unknown"` |
| `Status` | `IAPPurchaseStatus` | 끝난 방식 |
| `AlreadyGranted` | `bool` | 서버가 이미 지급 완료로 기록해 둔 주문이면 `true` |
| `Mailed` | `bool` | 우편함으로 보냈으면 `true`. 이때 `onGrant`는 불리지 않음 |
| `Reason` | `string` | 실패 사유 원문. 로그용이며 성공이면 `null` |

| `Status` | 뜻 | 결제 |
|---|---|---|
| `Granted` | 지급하고 결제를 확정함 | 끝 |
| `NotGranted` | `onGrant`가 `false`를 돌려주거나 예외를 던짐 | 다음 실행 때 다시 옴 |
| `VerifyFailed` | 서버 확인 실패. 네트워크 등 | 다음 실행 때 다시 옴 |
| `Rejected` | 서버가 영수증을 거부함 | 끝 |
| `InvalidReceipt` | 영수증을 읽지 못함 | 끝 |
| `StoreFailed` | 스토어 결제가 끝나지 않음. 취소 포함, `onFailed`도 함께 옴 | 끝 |

::: info 초기화 때 다시 처리되는 결제
남아 있던 주문을 초기화 중에 다시 처리할 때도 `OnPurchaseVerifying`과 `onEnded`가 옵니다. 플레이어가 누른 결제가 아니니 로딩을 띄우지 않으려면 `Purchase`를 부른 상품인지 확인하세요. `OnPurchaseVerifying`은 파사드를 받은 뒤에 등록하므로 초기화 중의 첫 처리는 놓칠 수 있습니다. `onEnded`는 초기화 전에 등록되어 놓치지 않습니다.
:::

## 중복 지급 방지 {#duplicate-grant}

`alreadyGranted`는 이 주문을 **서버**가 이미 지급 완료로 기록해 뒀는지를 나타냅니다. `onGrant`가 `true`를 반환하면 SDK가 소비 처리 직전에 서버에 자동으로 기록하므로, 게임이 직접 기록을 관리할 필요는 없습니다.

이전 결제가 지급까지는 성공했는데 그 직후 앱이 꺼져서 소비 처리가 안 된 경우, 재처리 시 `alreadyGranted = true`로 옵니다. 소모품은 "이미 가지고 있는지"로 판단할 수 없으므로(골드처럼 쌓이는 재화는 항상 가지고 있음) 이 값만 보고 재지급 여부를 정합니다.

```csharp
onGrant: async (productId, alreadyGranted) =>
{
    if (alreadyGranted)
        return true;  // 이미 지급됨 → 소비만 완료

    await MyInventory.GiveItemAsync(productId);
    return true;
}
```

::: warning 지급한 뒤에는 false를 돌려주지 마세요
`false`를 돌려준 주문은 지급 완료로 기록되지 않아 다음 처리 때 `alreadyGranted = false`로 다시 옵니다. 세이브에 지급한 뒤 `Supabase.SaveNowAsync()`가 실패했다고 `false`를 돌려주면, 그 변경분은 자동 저장이 이어서 보내므로 같은 결제가 두 번 지급될 수 있습니다. 저장 결과와 상관없이 `true`를 돌려주거나, 지급을 되돌린 뒤 `false`를 돌려주세요.
:::

::: info 다른 계정의 영수증
다른 계정이 검증한 영수증을 보내면 `alreadyGranted`가 아니라 검증 자체가 거부됩니다. 이 플래그는 항상 "내 계정이 이미 지급한 것"만을 뜻합니다.

Google Play는 결제 시점의 계정도 서버가 대조합니다. 결제는 됐지만 아직 한 번도 검증되지 않은 주문을 다른 계정으로 검증하려 해도 거부됩니다. 결제 시점 계정을 스토어에 심어 대조하기 때문입니다. Apple도 StoreKit 2에서는 같은 방식으로 계정을 심어두지만, 이 값을 갱신하는 플랫폼 API에 알려진 버그가 있어 신뢰성이 확인될 때까지는 서버가 거부하지 않고 감사 로그만 남깁니다. StoreKit 1 폴백 경로는 레거시 영수증만 사용해 이 계정 바인딩 자체를 지원하지 않습니다. 두 경우 모두 앱이 강제 종료되는 등으로 검증 전에 계정을 바꾸면 미처리 주문이 새 계정으로 넘어갈 수 있습니다.
:::

구매창을 열기 전에 가격을 표시하려면 [상품 정보 조회](/guide/iap/product-info)를 참고하세요.

## 에디터에서 구매 {#editor-purchase}

유니티 에디터에서는 Unity IAP의 가짜 상점 창이 뜨고, 구매를 누르면 서버 확인 없이 `onGrant`까지 이어집니다. `alreadyGranted`는 늘 `false`이고 운영 콘솔의 결제 기록에는 남지 않습니다. 운영 콘솔에서 우편으로 받게 정한 상품도 에디터에서는 `onGrant`로 지급됩니다. 우편 지급은 기기에서 확인합니다. 게임 빌드에는 이 처리가 들어가지 않습니다.

창 없이 바로 구매가 끝나게 하려면 Player Settings의 Scripting Define Symbols에 `IAP_FAKE_STORE_DEFAULT`를 더합니다. 자동 시험에 씁니다.

## 정리 {#cleanup}

`OnDestroy`에서 `Dispose()`를 호출해 이벤트 핸들러를 정리합니다.

::: tip 계정을 바꿀 때
로그아웃하거나 다른 계정으로 로그인하면 SDK가 등록된 IAP 파사드를 자동으로 `Dispose()`합니다. 이전 파사드가 남긴 이벤트 핸들러가 다음 계정 세션으로 미처리 주문을 처리하는 것을 막기 위해서입니다. 다시 로그인한 뒤에는 `CreateIAPAsync` 등으로 새로 만드세요.
:::
