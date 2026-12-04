using System;

namespace TrueBase.Core.Models
{
    /// <summary>StoreKit 2 영수증 검증 요청. Apple 결제 검증 Edge Function에 전송합니다.</summary>
    [Serializable]
    public sealed class AppleIAPPurchaseRequest
    {
        public string jws_token;  // StoreKit 2: jwsRepresentation (iOS 15+)
        public string product_id; // 기대하는 상품 ID
        public string bundle_id;  // 앱 Bundle ID (null이면 Application.identifier 사용)
        /// <summary>결제 상품 우편을 받을 줄 안다는 표시. 서버는 이 값이 있을 때만 우편으로 지급한다.</summary>
        public bool   mail = true;
    }

    /// <summary>StoreKit 1 영수증 검증 요청. base64 영수증 blob으로 검증합니다.</summary>
    [Serializable]
    public sealed class AppleIAPLegacyPurchaseRequest
    {
        public string receipt;    // SK1: base64 encoded receipt blob (Unity IAP receipt의 Payload 필드)
        public string product_id; // 기대하는 상품 ID
        public string bundle_id;  // 앱 Bundle ID (null이면 Application.identifier 사용)
        /// <summary>결제 상품 우편을 받을 줄 안다는 표시. 서버는 이 값이 있을 때만 우편으로 지급한다.</summary>
        public bool   mail = true;
    }

    /// <summary>Apple 결제 검증 응답.</summary>
    [Serializable]
    public sealed class AppleIAPPurchaseResponse
    {
        public bool ok;
        /// <summary>동일 transaction_id로 이미 검증된 경우 true.</summary>
        public bool already_verified;
        /// <summary>이 주문을 게임이 이미 지급 완료로 표시한 경우 true. 소모품 중복 지급 판단용.</summary>
        public bool already_granted;
        /// <summary>서버가 결제 상품 우편을 넣었으면 true. 게임이 바로 지급하지 않는다.</summary>
        public bool mailed;
        public string transaction_id;
        public string product_id;
        public string reason;
    }
}
