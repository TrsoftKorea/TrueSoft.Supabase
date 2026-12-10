using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using TrueBase.Core.Common;
using Unity.Services.Core;
using UnityEngine;
using UnityEngine.Purchasing;

namespace TrueBase.Unity
{
    /// <summary>
    /// IAP 파사드 공통 기반 클래스.
    /// Unity IAP v5 인프라(초기화·이벤트·소비)를 담당합니다.
    /// 플랫폼별 토큰 추출 및 서버 검증은 <see cref="ProcessPendingOrderAsync"/>에서 구현합니다.
    /// </summary>
    /// <remarks>
    /// 직접 사용하지 말고 <see cref="SupabaseIAP"/>를 통해 생성하세요.
    /// </remarks>
    public abstract class BaseIAPFacade : IDisposable
    {

        private StoreController _storeController;
        private bool _isInitialized;
        private bool _disposed;
        private StoreConnectionFailureDescription _connectFailure;


        /// <summary>
        /// 아이템 지급 콜백 (필수 설정).
        /// <list type="bullet">
        ///   <item>인자 1: <c>string productId</c> — 구매된 상품 ID</item>
        ///   <item>인자 2: <c>bool alreadyGranted</c> — 서버가 이 주문을 이미 지급 완료로 표시했으면 true. 소모품 중복 지급 판단용</item>
        ///   <item>반환: <c>true</c> → SDK가 ConfirmPurchase 호출 / <c>false</c> → Pending 유지</item>
        /// </list>
        /// </summary>
        public Func<string, bool, Task<bool>> OnGrantItemAsync { get; set; }

        /// <summary>구매 실패 알림 (선택). UI 표시 등에 사용.</summary>
        public event Action<IAPPurchaseFailedInfo> OnPurchaseFailed;

        /// <summary>
        /// 스토어 결제가 끝나 서버 확인을 시작할 때 알립니다(인자: 상품 ID). 확인 중 로딩을 띄우는 데 씁니다.
        /// 초기화 때 다시 처리되는 대기 결제에도 옵니다.
        /// </summary>
        public event Action<string> OnPurchaseVerifying;

        /// <summary>
        /// 결제 한 건이 어떤 길로 끝나든 정확히 한 번 알립니다. 로딩을 걷는 데 씁니다.
        /// 초기화 때 다시 처리되는 대기 결제에도 옵니다. <see cref="Purchase"/>가 false 를 돌려준 요청에는 오지 않습니다.
        /// </summary>
        public event Action<IAPPurchaseEndInfo> OnPurchaseEnded;

        /// <summary>SDK IAP 초기화 완료 여부.</summary>
        public bool IsInitialized => _isInitialized;


        /// <summary>
        /// Unity IAP를 초기화합니다.
        /// 스토어 연결 → 상품 조회 → 미처리 구매 자동 재검증까지 수행합니다.
        /// <see cref="OnGrantItemAsync"/>를 설정한 뒤 호출하세요.
        /// </summary>
        /// <param name="productIds">등록할 소모품(Consumable) 상품 ID 목록.</param>
        /// <param name="timeoutMs">초기화 완료 대기 최대 시간(ms). 기본 10초.</param>
        public async Task<SupabaseResult> InitializeAsync(string[] productIds, int timeoutMs = 10_000)
        {
            if (_disposed)
            {
                Debug.LogWarning($"{LogTag} Disposed 상태에서 InitializeAsync를 호출했습니다.");
                return SupabaseResult.Fail(SupabaseErrorCode.IapDisposed);
            }

            if (productIds == null || productIds.Length == 0)
            {
                Debug.LogWarning($"{LogTag} productIds가 비어 있습니다.");
                return SupabaseResult.Fail(SupabaseErrorCode.IapProductIdsEmpty);
            }

            if (UnityServices.State != ServicesInitializationState.Initialized)
            {
                try
                {
                    await UnityServices.InitializeAsync();
                }
                catch (Exception e)
                {
                    Debug.LogWarning($"{LogTag} Unity Services 초기화 실패: {e.Message}");
                    return SupabaseResult.Fail(SupabaseErrorCode.IapServicesInitFailed);
                }
            }

            _isInitialized   = false;
            _connectFailure  = null;

            _storeController = UnityIAPServices.StoreController();

            _storeController.OnProductsFetched      += OnProductsFetchedHandler;
            _storeController.OnProductsFetchFailed  += OnProductsFetchFailedHandler;
            _storeController.OnPurchasesFetched     += OnPurchasesFetchedHandler;
            _storeController.OnPurchasesFetchFailed += OnPurchasesFetchFailedHandler;
            _storeController.OnPurchasePending      += OnPurchasePendingHandler;
            _storeController.OnPurchaseConfirmed    += OnPurchaseConfirmedHandler;
            _storeController.OnPurchaseFailed       += OnPurchaseFailedHandler;
            _storeController.OnStoreDisconnected    += OnStoreDisconnectedHandler;
#if UNITY_IAP_V5_2
            _storeController.OnStoreConnected       += OnStoreConnectedHandler;
#endif

            // 연결이 끝내 실패해도 Connect()는 예외 없이 끝나고 실패는 OnStoreDisconnected 로만 온다.
            await _storeController.Connect();
            if (_connectFailure != null)
            {
                Debug.LogWarning($"{LogTag} 스토어 연결 실패: {_connectFailure.message}");
                return SupabaseResult.Fail(SupabaseErrorCode.IapStoreConnectFailed);
            }
            // Dispose()가 await 도중 _storeController를 지웠을 수 있으니 지역 변수로 한 번만 읽는다.
            var connectedController = _storeController;
            if (connectedController != null)
                OnStoreConnected(connectedController);

            var defs = productIds
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => new ProductDefinition(id, ProductType.Consumable))
                .ToList();

            _storeController.FetchProducts(defs);

            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (!_isInitialized && _connectFailure == null && sw.ElapsedMilliseconds < timeoutMs)
                await Task.Delay(50);

            if (_connectFailure != null)
            {
                Debug.LogWarning($"{LogTag} 스토어 연결 실패: {_connectFailure.message}");
                return SupabaseResult.Fail(SupabaseErrorCode.IapStoreConnectFailed);
            }

            if (!_isInitialized)
            {
                Debug.LogWarning($"{LogTag} 초기화 타임아웃.");
                return SupabaseResult.Fail(SupabaseErrorCode.IapInitTimeout);
            }

            return SupabaseResult.Ok;
        }

        /// <summary>
        /// 결제창을 표시합니다.
        /// 결제 완료 후 <see cref="OnGrantItemAsync"/>가 자동 호출됩니다.
        /// </summary>
        public bool Purchase(string productId)
        {
            if (_disposed)
            {
                Debug.LogWarning($"{LogTag} Disposed 상태에서 Purchase를 호출했습니다.");
                return false;
            }

            if (!_isInitialized || _storeController == null)
            {
                Debug.LogWarning($"{LogTag} IAP가 초기화되지 않았습니다. InitializeAsync를 먼저 호출하세요.");
                return false;
            }

            if (string.IsNullOrWhiteSpace(productId))
            {
                Debug.LogWarning($"{LogTag} productId가 비어 있습니다.");
                return false;
            }

            _storeController.PurchaseProduct(productId);
            return true;
        }

        /// <summary>
        /// 스토어 카탈로그에서 상품 정보를 조회합니다. 네트워크 호출 없이 <see cref="InitializeAsync"/>가
        /// 이미 받아온 정보를 그대로 읽습니다.
        /// </summary>
        /// <param name="productId">조회할 상품 ID.</param>
        /// <returns>카탈로그에 있으면 정보, 없으면(초기화 전이거나 잘못된 ID) <c>null</c>.</returns>
        public IAPProductInfo GetProductInfo(string productId)
        {
            var product = _storeController?.GetProductById(productId);
            if (product == null) return null;

            return new IAPProductInfo
            {
                ProductId     = product.definition.id,
                Title         = product.metadata.localizedTitle,
                Description   = product.metadata.localizedDescription,
                PriceString   = product.metadata.localizedPriceString,
                Price         = product.metadata.localizedPrice,
                CurrencyCode  = product.metadata.isoCurrencyCode,
                IsAvailable   = product.availableToPurchase,
            };
        }

        /// <summary>이벤트 핸들러를 해제합니다. 씬 언로드 시 반드시 호출하세요.</summary>
        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;

            if (_storeController != null)
            {
                _storeController.OnProductsFetched      -= OnProductsFetchedHandler;
                _storeController.OnProductsFetchFailed  -= OnProductsFetchFailedHandler;
                _storeController.OnPurchasesFetched     -= OnPurchasesFetchedHandler;
                _storeController.OnPurchasesFetchFailed -= OnPurchasesFetchFailedHandler;
                _storeController.OnPurchasePending      -= OnPurchasePendingHandler;
                _storeController.OnPurchaseConfirmed    -= OnPurchaseConfirmedHandler;
                _storeController.OnPurchaseFailed       -= OnPurchaseFailedHandler;
                _storeController.OnStoreDisconnected    -= OnStoreDisconnectedHandler;
#if UNITY_IAP_V5_2
                _storeController.OnStoreConnected       -= OnStoreConnectedHandler;
#endif
                _storeController = null;
            }

            OnGrantItemAsync    = null;
            OnPurchaseFailed    = null;
            OnPurchaseVerifying = null;
            OnPurchaseEnded     = null;
        }


        /// <summary>
        /// 플랫폼별 토큰 추출 → 서버 검증 → 아이템 지급을 수행합니다.
        /// 검증이 통과하면 <see cref="GrantAndConfirmAsync"/>의 결과를, 아니면 끝난 방식을 돌려주세요.
        /// </summary>
        /// <param name="pendingOrder">Unity IAP가 전달한 미확정 주문. 영수증·상품 정보가 들어 있습니다.</param>
        protected abstract Task<IAPPurchaseEndInfo> ProcessPendingOrderAsync(PendingOrder pendingOrder);

        /// <summary>로그 접두사. 서브클래스에서 재정의하세요.</summary>
        protected virtual string LogTag => "[Supabase.IAP]";

        /// <summary>
        /// 스토어 연결 직후 호출됩니다. Google Play 파사드는 이 시점에 현재 계정을
        /// <c>SetObfuscatedAccountId</c>로 심어, 결제 시점 계정과 검증 시점 계정이 달라지는 것을
        /// 서버가 감지하게 합니다(계정 전환 중 미처리 주문이 다른 계정으로 넘어가 오지급되는 것을 방지).
        /// </summary>
        protected virtual void OnStoreConnected(StoreController controller) { }


        /// <summary>
        /// 아이템 지급 콜백을 호출하고, 성공 시 소모품을 소비합니다.
        /// 콜백이 false를 반환하거나 예외를 던지면 Pending 상태로 남겨 다음 초기화 때 재처리됩니다.
        /// </summary>
        /// <param name="productId">구매된 상품 ID.</param>
        /// <param name="orderId">주문 고유 ID(Google은 orderId, Apple은 transaction_id). 지급 완료 기록에만 내부적으로 사용.</param>
        /// <param name="alreadyGranted">서버가 이 주문을 이미 지급 완료로 표시했으면 true. 중복 지급 방지 판단용.</param>
        /// <param name="pendingOrder">소비(<c>ConfirmPurchase</c>) 대상 주문.</param>
        protected async Task<IAPPurchaseEndInfo> GrantAndConfirmAsync(
            string productId, string orderId, bool alreadyGranted, PendingOrder pendingOrder, bool mailed = false)
        {
            if (mailed)
            {
                // 서버가 결제 상품 우편을 넣었다 — 플레이어가 우편함에서 받는다. 게임 지급 콜백은 부르지 않는다.
                var c = _storeController;
                if (c != null)
                {
                    c.ConfirmPurchase(pendingOrder);
                    Debug.Log($"{LogTag} 우편으로 보냄·결제 확정 완료. product={productId}, order={orderId}");
                }
                else
                    Debug.LogWarning($"{LogTag} 우편은 보냈지만 스토어 연결이 없어 결제를 확정하지 못했습니다. product={productId}, order={orderId}");
                var end = IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.Granted, alreadyGranted: alreadyGranted);
                end.Mailed = true;
                return end;
            }

            if (OnGrantItemAsync == null)
            {
                Debug.LogWarning($"{LogTag} OnGrantItemAsync가 설정되지 않았습니다. 구매가 Pending 상태로 남습니다. product={productId}, order={orderId}");
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.NotGranted, "no_grant_callback", alreadyGranted);
            }

            // Dispose()가 콜백 대기 중 _storeController를 지워도 소비 처리를 놓치지 않도록 미리 붙잡아 둔다.
            var controller = _storeController;

            bool granted;
            try
            {
                granted = await OnGrantItemAsync(productId, alreadyGranted);
            }
            catch (Exception e)
            {
                Debug.LogError($"{LogTag} OnGrantItemAsync 예외: {e.Message}, product={productId}, order={orderId}");
                granted = false;
            }

            if (granted)
            {
                // 지급 완료 기록은 결과를 기다리지 않는다 — 실패해도(네트워크 등) 지급·소비 자체는 막지 않는다.
                if (!string.IsNullOrEmpty(orderId))
                    _ = SupabaseSDK.TryMarkPurchaseGrantedAsync(orderId);
                // 결제 한 건의 끝을 알리는 줄. 이 줄이 없으면 그 결제는 스토어에 대기로 남아 다음 실행 때 다시 온다.
                if (controller != null)
                {
                    controller.ConfirmPurchase(pendingOrder);
                    Debug.Log($"{LogTag} 지급·결제 확정 완료. product={productId}, order={orderId}, alreadyGranted={alreadyGranted}");
                }
                else
                    Debug.LogWarning($"{LogTag} 지급은 했지만 스토어 연결이 없어 결제를 확정하지 못했습니다. product={productId}, order={orderId}");
                // 확정을 못 했어도 게임은 지급을 마쳤다 — 다음 처리 때 alreadyGranted=true 로 다시 와 소비만 한다.
                return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.Granted, alreadyGranted: alreadyGranted);
            }

            Debug.LogWarning($"{LogTag} 아이템 지급 실패 또는 생략(OnGrantItemAsync 가 false). product={productId}, order={orderId}, alreadyGranted={alreadyGranted} — Pending 유지.");
            return IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.NotGranted, "grant_declined", alreadyGranted);
        }

        private async Task RunPendingOrderAsync(PendingOrder pendingOrder)
        {
            string productId;
            try   { productId = pendingOrder?.CartOrdered?.Items()?[0]?.Product?.definition?.id; }
            catch { productId = null; }

            IAPPurchaseEndInfo end;
            try
            {
                Raise(OnPurchaseVerifying, productId ?? "unknown");
#if UNITY_EDITOR
                // 에디터는 늘 Unity IAP 가짜 상점이라 영수증이 가짜다 — 서버 확인은 반드시 거절되므로 건너뛰고 지급한다.
                // 결제 기록·누적 결제액은 남지 않는다. 플레이어 빌드에는 이 줄이 컴파일되지 않는다.
                if (string.IsNullOrEmpty(productId))
                {
                    Debug.LogWarning($"{LogTag} 에디터 가짜 상점 결제에서 상품 ID 를 읽지 못했습니다.");
                    end = IAPPurchaseEndInfo.Of(null, IAPPurchaseStatus.InvalidReceipt, "no_cart");
                }
                else
                {
                    Debug.Log($"{LogTag} 에디터 가짜 상점 결제 — 서버 확인 없이 지급합니다. product={productId}");
                    end = await GrantAndConfirmAsync(productId, null, false, pendingOrder);
                }
#else
                end = await ProcessPendingOrderAsync(pendingOrder)
                      ?? IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, "no_result");
#endif
            }
            catch (Exception e)
            {
                Debug.LogError($"{LogTag} 결제 처리 중 예외: {e.Message}, product={productId}");
                end = IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.VerifyFailed, e.Message);
            }
            Raise(OnPurchaseEnded, end);
        }

        // 게임 콜백의 예외가 결제 처리 흐름을 끊지 않게 한다.
        private void Raise<T>(Action<T> handler, T arg)
        {
            if (handler == null) return;
            try { handler(arg); }
            catch (Exception e) { Debug.LogError($"{LogTag} 게임 콜백 예외: {e.Message}"); }
        }

        // Unity IAP v5 이벤트 핸들러 (공통)

        private void OnProductsFetchedHandler(List<Product> products)
            => _storeController.FetchPurchases();

        private void OnProductsFetchFailedHandler(ProductFetchFailed failure)
            => Debug.LogWarning($"{LogTag} 상품 조회 실패: {failure.FailureReason}");

        private void OnPurchasesFetchedHandler(Orders orders)
            => _isInitialized = true;

        private void OnPurchasesFetchFailedHandler(PurchasesFetchFailureDescription failure)
        {
            Debug.LogWarning($"{LogTag} 구매 이력 조회 실패: {failure.FailureReason} — {failure.Message}");
            _isInitialized = true; // 실패해도 초기화 완료 처리 (신규 구매는 가능)
        }

        private void OnPurchasePendingHandler(PendingOrder pendingOrder)
            => _ = RunPendingOrderAsync(pendingOrder);

        private void OnPurchaseConfirmedHandler(Order _) { }

        // 연결 완료는 InitializeAsync 가 Connect() 를 기다려 처리한다. 구독자가 없으면 Unity IAP 5.2+ 가 경고를 내서 둔다.
        private void OnStoreConnectedHandler() { }

        private void OnStoreDisconnectedHandler(StoreConnectionFailureDescription failure)
        {
            if (_isInitialized)
            {
                // 준비가 끝난 뒤의 끊김은 상태를 바꾸지 않는다 — 이때 결제하면 Unity IAP 가 StoreNotConnected 실패를
                // OnPurchaseFailed 로 보내 게임의 실패 콜백이 불린다.
                Debug.LogWarning($"{LogTag} 스토어 연결이 끊겼습니다: {failure?.message}");
                return;
            }
            _connectFailure = failure ?? new StoreConnectionFailureDescription("unknown"); // InitializeAsync 가 실패로 돌려준다
        }

        private void OnPurchaseFailedHandler(FailedOrder order)
        {
            string productId;
            try   { productId = order.CartOrdered.Items()[0].Product.definition.id; }
            catch { productId = "unknown"; }
            var info = new IAPPurchaseFailedInfo { ProductId = productId, FailureReason = order.ToString() };
            Debug.LogWarning($"{LogTag} 구매 실패: product={info.ProductId}, reason={info.FailureReason}");
            Raise(OnPurchaseFailed, info);
            Raise(OnPurchaseEnded, IAPPurchaseEndInfo.Of(productId, IAPPurchaseStatus.StoreFailed, info.FailureReason));
        }
    }
}
