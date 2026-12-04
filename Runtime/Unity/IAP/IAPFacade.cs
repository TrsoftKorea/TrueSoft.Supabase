using System;
using System.Threading.Tasks;
using TrueBase.Core.Models;
using UnityEngine;
using UnityEngine.Purchasing;

namespace TrueBase.Unity
{
    /// <summary>
    /// Unity IAP v5 + Supabase Edge Function 영수증 서버 검증 통합 파사드.
    /// Android(Google Play)와 iOS(Apple App Store)를 플랫폼 자동 감지로 처리합니다.
    /// 게임 코드에서 #if UNITY_ANDROID / #elif UNITY_IOS 분기를 제거할 수 있습니다.
    /// </summary>
    /// <remarks>
    /// 사용 방법:
    /// <code>
    /// var result = await SupabaseIAP.CreateIAPAsync(
    ///     productIds: new[] { "com.mygame.item" },
    ///     onGrant: async (productId, alreadyGranted) =>
    ///     {
    ///         await MyInventory.GiveItemAsync(productId);
    ///         return true; // true → SDK가 ConfirmPurchase 호출 (소모품 소비)
    ///                      // false → Pending 유지 → 다음 InitializeAsync에서 재처리
    ///     });
    /// if (!result.IsSuccess) return;
    /// var iap = result.Data; // 이후 구매: iap.Purchase(productId)
    /// </code>
    /// 씬 언로드 시 반드시 <see cref="BaseIAPFacade.Dispose"/>를 호출하세요.
    /// </remarks>
    public sealed class IAPFacade : BaseIAPFacade
    {
        private readonly Func<string, string, long, string, string, Task<(bool success, IAPPurchaseResponse value)>> _verifyAsync;
        private readonly Func<string, string, string, Task<(bool success, IAPPurchaseResponse value)>> _verifyReceiptAsync;

        // 생성자 (internal — SupabaseIAP.CreateIAP()로만 생성)

        /// <param name="verifyAsync">
        /// 주 검증 함수. (token, productId, priceAmount, priceCurrency) → (success, response).
        /// token은 Android면 purchaseToken, iOS면 SK2 JWS. priceAmount는 micros(주 단위 ×1,000,000) 정수,
        /// priceCurrency는 ISO 4217 코드(iOS 경로는 0/null). 필수.
        /// </param>
        /// <param name="verifyReceiptAsync">
        /// iOS StoreKit 1 폴백 검증 함수. (base64 영수증 Payload, productId, 유니티 영수증 원문) → (success, response).
        /// null이면 SK1 폴백 미지원으로 동작.
        /// </param>
        internal IAPFacade(
            Func<string, string, long, string, string, Task<(bool success, IAPPurchaseResponse value)>> verifyAsync,
            Func<string, string, string, Task<(bool success, IAPPurchaseResponse value)>> verifyReceiptAsync = null)
        {
            _verifyAsync        = verifyAsync ?? throw new ArgumentNullException(nameof(verifyAsync));
            _verifyReceiptAsync = verifyReceiptAsync;
        }

        // 서버 검증 (플랫폼 자동 감지)

        protected override void OnStoreConnected(StoreController controller)
        {
#if UNITY_ANDROID
            var accountId = SupabaseSDK.CurrentAccountId;
            if (string.IsNullOrEmpty(accountId))
                Debug.LogWarning($"{LogTag} 로그인 전 초기화되어 계정 바인딩을 건너뜁니다 — 이 파사드로 처리되는 결제는 오지급 방어(계정 대조)가 적용되지 않습니다.");
            else
                controller.GooglePlayStoreExtendedService?.SetObfuscatedAccountId(accountId);
#elif UNITY_IOS
            // 감사 모드 — StoreKit 2의 SetAppAccountToken이 구매마다 값을 제대로 갱신하는지
            // 아직 확인 전이라(알려진 버그 보고 있음) 서버는 거부하지 않고 로그만 남긴다.
            var accountId = SupabaseSDK.CurrentAccountId;
            if (!string.IsNullOrEmpty(accountId) && Guid.TryParse(accountId, out var token))
                controller.AppleStoreExtendedService?.SetAppAccountToken(token);
#endif
        }

        protected override async Task<IAPPurchaseEndInfo> ProcessPendingOrderAsync(PendingOrder pendingOrder)
        {
            if (pendingOrder == null)
            {
                Debug.LogWarning($"{LogTag} PendingOrder가 null입니다.");
                return IAPPurchaseEndInfo.Of(null, IAPPurchaseStatus.InvalidReceipt, "no_order");
            }

            var cartItems = pendingOrder.CartOrdered?.Items();
            if (cartItems == null || cartItems.Count == 0)
            {
                Debug.LogWarning($"{LogTag} CartOrdered.Items()가 비어 있습니다.");
                return IAPPurchaseEndInfo.Of(null, IAPPurchaseStatus.InvalidReceipt, "no_cart");
            }

            var productId = cartItems[0].Product.definition.id;

            long   priceAmount;
            string priceCurrency;

#if UNITY_ANDROID
            var receipt = pendingOrder.Info?.Receipt;
            if (string.IsNullOrEmpty(receipt))
            {
                Debug.LogWarning($"{LogTag} Receipt가 비어 있습니다. product={productId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.InvalidReceipt, "no_receipt");
            }
            var token = GooglePlayReceiptParser.ExtractPurchaseToken(receipt);
            if (string.IsNullOrEmpty(token))
            {
                Debug.LogWarning($"{LogTag} purchaseToken 추출 실패. product={productId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.InvalidReceipt, "no_token");
            }
            // micros(주 단위 ×1,000,000, 정수)로 전송 — 소수점 통화($0.99 등)가 0으로 잘리지 않도록.
            priceAmount   = (long)decimal.Round(cartItems[0].Product.metadata.localizedPrice * 1000000m);
            priceCurrency = cartItems[0].Product.metadata.isoCurrencyCode;

            var (success, response) = await _verifyAsync(token, productId, priceAmount, priceCurrency, receipt);
            return await FinishVerifiedAsync(success, response, productId, pendingOrder, "");

#elif UNITY_IOS
            var appleInfo = pendingOrder.Info as IAppleOrderInfo;
            var jws = appleInfo?.jwsRepresentation;

            if (!string.IsNullOrEmpty(jws))
            {
                // StoreKit 2 경로 (iOS 15+)
                priceAmount   = 0;
                priceCurrency = null;
                var (success, response) = await _verifyAsync(jws, productId, priceAmount, priceCurrency, pendingOrder.Info?.Receipt);
                return await FinishVerifiedAsync(success, response, productId, pendingOrder, "");
            }
            else
            {
                // StoreKit 1 폴백 (iOS 14 이하, IAP 5.1+ forceStoreKit1 활성화 시)
                if (_verifyReceiptAsync == null)
                {
                    Debug.LogWarning($"{LogTag} JWS를 가져올 수 없고 SK1 검증 함수도 없습니다. product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "no_verifier");
                }
                var rawReceipt = pendingOrder.Info?.Receipt;
                var receiptPayload = ExtractAppleReceiptPayload(rawReceipt);
                if (string.IsNullOrEmpty(receiptPayload))
                {
                    Debug.LogWarning($"{LogTag} Apple 영수증 Payload를 추출할 수 없습니다. product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.InvalidReceipt, "no_receipt");
                }
                var (success, response) = await _verifyReceiptAsync(receiptPayload, productId, rawReceipt);
                return await FinishVerifiedAsync(success, response, productId, pendingOrder, "(SK1)");
            }
#else
            await Task.CompletedTask;
            Debug.LogWarning($"{LogTag} 지원되지 않는 플랫폼입니다. product={productId}");
            return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "unsupported_platform");
#endif
        }

        private async Task<IAPPurchaseEndInfo> FinishVerifiedAsync(
            bool success, IAPPurchaseResponse response, string productId, PendingOrder pendingOrder, string path)
        {
            if (!success || response == null)
            {
                Debug.LogWarning($"{LogTag} 서버 검증{path} 실패. product={productId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "verify_failed");
            }
            if (!response.ok)
            {
                Debug.LogWarning($"{LogTag} 구매를 거부했습니다{path}. reason={response.reason}, product={productId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.Rejected, response.reason);
            }
            return await GrantAndConfirmAsync(productId, response.order_id, response.already_granted, pendingOrder, response.mailed);
        }


        /// <summary>
        /// Unity IAP 통합 영수증 JSON(<c>{"Store":...,"Payload":...}</c>)에서 base64 SK1 영수증 Payload를 추출합니다.
        /// </summary>
        /// <param name="unityReceipt">Unity IAP가 제공한 영수증 원문. null/공백이거나 파싱 실패 시 null 반환.</param>
        private static string ExtractAppleReceiptPayload(string unityReceipt)
        {
            if (string.IsNullOrWhiteSpace(unityReceipt)) return null;
            try
            {
                var wrapper = UnityEngine.JsonUtility.FromJson<AppleReceiptWrapper>(unityReceipt);
                return wrapper?.Payload;
            }
            catch { return null; }
        }

        [System.Serializable]
        private sealed class AppleReceiptWrapper { public string Payload; }
    }
}
