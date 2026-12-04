#if TRUESOFT_IAP_AVAILABLE
using System.Threading.Tasks;
using TrueBase.Unity;
using UnityEngine;

/// <summary>
/// Supabase IAP 서버 검증 예제 컴포넌트.
/// SupabaseRuntime이 씬에 있어야 하며, 로그인(수동 또는 세션 복원) 후 IAP를 자동 초기화합니다.
///
/// 샘플을 여러 개 함께 쓰면 단축키가 겹칩니다. 그때는 <b>Tab</b> 으로 키를 받을 샘플을 고르세요.
/// 씬에 샘플이 하나뿐이면 그냥 눌러도 됩니다.
///
/// 키보드 단축키 (Play Mode):
///   M — 아이템 구매 (IAP 초기화 완료 후 동작)
///
/// 사전 준비:
///   1. Window > Package Manager > com.unity.purchasing 설치 (최신 권장, 최소 5.0.0)
///   2. Google Service Account / Apple Shared Secret → Supabase Secrets 등록
///   3. supabase functions deploy purchase-verify-google (또는 purchase-verify-apple)
///   4. SQL/player/install.sql 실행 (인앱 결제 절 포함)
///   5. Inspector에서 productId 입력
/// </summary>
public sealed class SampleIAPScenarios : MonoBehaviour
{
    [SerializeField] private string productId = "com.mygame.item_1000";

    // ─── IAP 파사드 ──────────────────────────────────────────────────────────

    // 플랫폼 자동 감지 (Android → Google Play, iOS → Apple App Store)
    private IAPFacade _iapFacade;

    // 플랫폼별로 직접 지정할 경우:
    // private GooglePlayIAPFacade _iapFacade;
    // private AppleIAPFacade      _iapFacade;

    private bool _initializationAttempted;

    private void OnDestroy()
    {
        _iapFacade?.Dispose(); // 씬 언로드 시 반드시 호출
    }

    // ─── 자동 초기화 ─────────────────────────────────────────────────────────
    // Update에서 로그인 상태를 감지해 초기화합니다.
    // - 수동 로그인:  SignInAnonymouslyAsync() 완료 → 다음 프레임에서 감지
    // - 세션 복원:    SupabaseRuntime이 Awake에서 복원 → Start 이후 프레임에서 감지
    // 실제 게임에서는 로그인 완료 콜백(OnLoginComplete 등) 안에서 직접 호출하는 것이 더 명확합니다.

    private void Update()
    {
        // 로그인 감지 → IAP 자동 초기화 (중복 방지)
        if (!_initializationAttempted && Supabase.IsLoggedIn)
        {
            _initializationAttempted = true;
            _ = InitializeIAPAsync();
        }

        // 자동 초기화는 위에서 이미 끝냈다. 키 입력만 포커스 대상일 때 받는다.
        // 여러 샘플을 한 씬에 놓으면 단축키가 겹치기 때문이다.
        if (!SampleFocus.IsActive(this)) return;

        if (Input.GetKeyDown(KeyCode.M)) StartPurchase();
    }

    // ─── 초기화 ──────────────────────────────────────────────────────────────

    private async Task InitializeIAPAsync()
    {
        var result = await SupabaseIAP.CreateIAPAsync(
            productIds: new[] { productId },
            onGrant:    OnGrantItemAsync,
            onFailed:   OnPurchaseFailed,
            onEnded:    OnPurchaseEnded);

        if (!result.IsSuccess)
        {
            _iapFacade = null;
            Debug.LogWarning($"[Supabase.IAP] 초기화 실패: {result.ErrorCode}. 네트워크 상태를 확인하세요.");
            return;
        }

        _iapFacade = result.Data;
        _iapFacade.OnPurchaseVerifying += id => Debug.Log($"[Supabase.IAP] 서버 확인 중: {id}");
        Debug.Log("[Supabase.IAP] 초기화 완료.");
    }

    // ─── 구매 ────────────────────────────────────────────────────────────────

    /// <summary>M — 결제창을 표시합니다.</summary>
    private void StartPurchase()
    {
        if (_iapFacade == null)
        {
            Debug.LogWarning("[Supabase.IAP] IAP가 아직 초기화되지 않았습니다. 로그인 여부를 확인하세요.");
            return;
        }

        _iapFacade.Purchase(productId);
    }

    // ─── 콜백 ────────────────────────────────────────────────────────────────

    /// <summary>
    /// 서버 검증 성공 후 호출됩니다.
    ///
    /// alreadyGranted=true: 서버가 이 주문을 이미 지급 완료로 기록해 둔 상태
    ///   → 아이템 지급 후 ConfirmPurchase 전에 크래시된 경우 재처리 시 true로 옴
    ///   → 소모품은 보유 여부로 중복 지급을 판단할 수 없으므로, 이 값이 true면 소비만 하고 재지급하지 않는다
    ///
    /// true 반환 → SDK가 서버에 지급 완료를 기록하고 ConfirmPurchase(소모품 소비) 호출
    /// false 반환 → Pending 유지 → 다음 InitializeAsync에서 재처리
    /// </summary>
    private async Task<bool> OnGrantItemAsync(string grantedProductId, bool alreadyGranted)
    {
        if (alreadyGranted)
            return true; // 이미 지급됨 → 소비만 완료

        // ── 실제 아이템 지급 로직을 여기에 작성하세요 ──
        Debug.Log($"[Supabase.IAP] 아이템 지급: {grantedProductId}");
        // await MyInventory.GiveItemAsync(grantedProductId);

        await Task.CompletedTask; // 위 주석 해제 시 제거
        return true;
    }

    /// <summary>결제 실패 시 호출됩니다 (사용자 취소 포함).</summary>
    private void OnPurchaseFailed(IAPPurchaseFailedInfo info)
    {
        Debug.LogWarning($"[Supabase.IAP] 구매 실패: product={info.ProductId}, reason={info.FailureReason}");
        // TODO: UI 피드백 표시
    }

    /// <summary>결제 한 건이 어떤 길로 끝나든 한 번 호출됩니다. 결제 중 띄운 로딩을 여기서 걷습니다.</summary>
    private void OnPurchaseEnded(IAPPurchaseEndInfo info)
    {
        Debug.Log($"[Supabase.IAP] 결제 끝: product={info.ProductId}, status={info.Status}, reason={info.Reason}");
    }
}
#endif // TRUESOFT_IAP_AVAILABLE
