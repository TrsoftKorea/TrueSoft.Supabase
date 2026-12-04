using System;
using System.Threading.Tasks;
using TrueBase.Core.Models;
using UnityEngine;
using UnityEngine.Purchasing;

namespace TrueBase.Unity
{
    /// <summary>
    /// Unity IAP v5 + Apple App Store 영수증 서버 검증 파사드.
    /// 초기화·영수증 파싱·Supabase 검증·ConfirmPurchase를 SDK 내부에서 처리합니다.
    /// StoreKit 2 (iOS 15+): JWS 토큰 검증. StoreKit 1 (iOS 14 이하, IAP 5.1+ forceStoreKit1): receipt 검증.
    /// </summary>
    /// <remarks>
    /// 사용 방법:
    /// <code>
    /// var result = await SupabaseIAP.CreateAppleIAPAsync(
    ///     productIds: new[] { "com.mygame.item" },
    ///     onGrant: async (productId, alreadyGranted) =>
    ///     {
    ///         await MyInventory.GiveItemAsync(productId);
    ///         return true;
    ///     });
    /// if (!result.IsSuccess) return;
    /// var iap = result.Data; // 이후 구매: iap.Purchase(productId)
    /// </code>
    /// 씬 언로드 시 반드시 <see cref="BaseIAPFacade.Dispose"/>를 호출하세요.
    /// </remarks>
    public sealed class AppleIAPFacade : BaseIAPFacade
    {
        private readonly Func<string, string, Task<(bool success, AppleIAPPurchaseResponse value)>> _verifyJwsAsync;
        private readonly Func<string, string, string, Task<(bool success, AppleIAPPurchaseResponse value)>> _verifyReceiptAsync;

        protected override string LogTag => "[Supabase.IAP.Apple]";

        // 생성자 (internal — SupabaseIAP.CreateAppleIAP()로만 생성)

        /// <param name="verifyJwsAsync">StoreKit 2 검증 함수. (JWS 토큰, productId) → (success, response).</param>
        /// <param name="verifyReceiptAsync">
        /// StoreKit 1 폴백 검증 함수. (base64 영수증 Payload, productId, 유니티 영수증 원문) → (success, response).
        /// null이면 SK1 폴백 미지원으로 동작.
        /// </param>
        internal AppleIAPFacade(
            Func<string, string, Task<(bool success, AppleIAPPurchaseResponse value)>> verifyJwsAsync,
            Func<string, string, string, Task<(bool success, AppleIAPPurchaseResponse value)>> verifyReceiptAsync = null)
        {
            _verifyJwsAsync     = verifyJwsAsync;
            _verifyReceiptAsync = verifyReceiptAsync;
        }


        protected override void OnStoreConnected(StoreController controller)
        {
            // 감사 모드 — StoreKit 2의 SetAppAccountToken이 구매마다 값을 제대로 갱신하는지
            // 아직 확인 전이라(알려진 버그 보고 있음) 서버는 거부하지 않고 로그만 남긴다.
            // 신뢰성이 확인되면 서버 쪽을 구글과 동일하게 거부로 전환한다.
            var accountId = SupabaseSDK.CurrentAccountId;
            if (string.IsNullOrEmpty(accountId) || !Guid.TryParse(accountId, out var token))
            {
                Debug.LogWarning($"{LogTag} 로그인 전 초기화되어 계정 바인딩을 건너뜁니다 — 이 파사드로 처리되는 결제는 감사 로그(계정 대조)가 남지 않습니다.");
                return;
            }
            controller.AppleStoreExtendedService?.SetAppAccountToken(token);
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

            // StoreKit 2 (iOS 15+): JWS 경로
            var appleInfo = pendingOrder.Info as IAppleOrderInfo;
            var jws = appleInfo?.jwsRepresentation;

            if (!string.IsNullOrEmpty(jws))
            {
                if (_verifyJwsAsync == null)
                {
                    Debug.LogWarning($"{LogTag} JWS 검증 함수가 설정되지 않았습니다. product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "no_verifier");
                }

                var (success, response) = await _verifyJwsAsync(jws, productId);
                if (!success || response == null)
                {
                    Debug.LogWarning($"{LogTag} 서버 검증 실패. product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "verify_failed");
                }
                if (!response.ok)
                {
                    Debug.LogWarning($"{LogTag} Apple이 구매를 거부했습니다. reason={response.reason}, product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.Rejected, response.reason);
                }
                return await GrantAndConfirmAsync(productId, response.transaction_id, response.already_granted, pendingOrder, response.mailed);
            }

            // StoreKit 1 폴백 (iOS 14 이하, IAP 5.1+ forceStoreKit1 활성화 시)
            if (_verifyReceiptAsync == null)
            {
                Debug.LogWarning($"{LogTag} JWS를 가져올 수 없고 SK1 검증 함수도 없습니다. product={productId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "no_verifier");
            }

            var rawReceipt = pendingOrder.Info?.Receipt;
            var receipt = ExtractAppleReceiptPayload(rawReceipt);
            if (string.IsNullOrEmpty(receipt))
            {
                Debug.LogWarning($"{LogTag} Apple 영수증 Payload를 추출할 수 없습니다. product={productId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.InvalidReceipt, "no_receipt");
            }

            {
                var (success, response) = await _verifyReceiptAsync(receipt, productId, rawReceipt);
                if (!success || response == null)
                {
                    Debug.LogWarning($"{LogTag} 서버 검증(SK1) 실패. product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "verify_failed");
                }
                if (!response.ok)
                {
                    Debug.LogWarning($"{LogTag} Apple이 구매를 거부했습니다(SK1). reason={response.reason}, product={productId}");
                    return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.Rejected, response.reason);
                }
                return await GrantAndConfirmAsync(productId, response.transaction_id, response.already_granted, pendingOrder, response.mailed);
            }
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

        [Serializable]
        private sealed class AppleReceiptWrapper { public string Payload; }
    }
}
