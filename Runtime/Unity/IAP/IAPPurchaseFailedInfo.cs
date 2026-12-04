namespace TrueBase.Unity
{
    /// <summary>
    /// IAP 구매 실패 정보. <see cref="BaseIAPFacade.OnPurchaseFailed"/>에 사용됩니다.
    /// </summary>
    public sealed class IAPPurchaseFailedInfo
    {
        /// <summary>실패한 상품 ID.</summary>
        public string ProductId;
        /// <summary>실패 사유 문자열.</summary>
        public string FailureReason;
    }

    /// <summary>결제 한 건이 끝난 방식. <see cref="IAPPurchaseEndInfo.Status"/>.</summary>
    public enum IAPPurchaseStatus
    {
        /// <summary>지급하고 결제를 확정했습니다.</summary>
        Granted,
        /// <summary>지급 콜백이 false 를 돌려줬거나 예외를 던졌거나 없습니다. 결제는 대기로 남아 다음 초기화 때 다시 옵니다.</summary>
        NotGranted,
        /// <summary>서버 확인에 실패했습니다(네트워크 등). 결제는 대기로 남아 다음 초기화 때 다시 옵니다.</summary>
        VerifyFailed,
        /// <summary>서버가 영수증을 거부했습니다.</summary>
        Rejected,
        /// <summary>영수증을 읽지 못했습니다.</summary>
        InvalidReceipt,
        /// <summary>스토어 결제가 끝나지 않았습니다(취소 포함). <see cref="BaseIAPFacade.OnPurchaseFailed"/>도 함께 옵니다.</summary>
        StoreFailed,
    }

    /// <summary>
    /// 결제 한 건이 끝났음을 알리는 정보. <see cref="BaseIAPFacade.OnPurchaseEnded"/>에 사용됩니다.
    /// </summary>
    public sealed class IAPPurchaseEndInfo
    {
        /// <summary>상품 ID. 알 수 없으면 <c>"unknown"</c>.</summary>
        public string ProductId;
        /// <summary>끝난 방식.</summary>
        public IAPPurchaseStatus Status;
        /// <summary>서버가 이 주문을 이미 지급 완료로 기록해 뒀으면 true.</summary>
        public bool AlreadyGranted;
        /// <summary>서버가 우편함에 넣었으면 true. 이때 지급 콜백은 불리지 않고, 플레이어가 우편을 받을 때 지급된다.</summary>
        public bool Mailed;
        /// <summary>실패 사유 원문(로그용). 성공이면 null.</summary>
        public string Reason;

        internal static IAPPurchaseEndInfo Of(string productId, IAPPurchaseStatus status, string reason = null, bool alreadyGranted = false)
            => new IAPPurchaseEndInfo { ProductId = productId ?? "unknown", Status = status, Reason = reason, AlreadyGranted = alreadyGranted };
    }
}
