using System;

namespace TrueBase.Core.Models
{
    /// <summary>Google Play 결제 검증 요청. Google 결제 검증 Edge Function에 전송합니다.</summary>
    [Serializable]
    public sealed class GooglePlayPurchaseRequest
    {
        public string purchase_token;
        public string product_id;
        public string package_name;
        public long   price_amount;   // 클라이언트 ProductDetails.localizedPrice (정수, 0 = 미제공)
        public string price_currency; // ISO 4217 통화 코드 (예: "KRW", "USD"). null = 미제공
        /// <summary>결제 상품 우편을 받을 줄 안다는 표시. 서버는 이 값이 있을 때만 우편으로 지급한다.</summary>
        public bool   mail = true;
    }

    /// <summary>Google Play 결제 검증 응답.</summary>
    [Serializable]
    public sealed class GooglePlayPurchaseResponse
    {
        public bool ok;
        /// <summary>동일 purchase_token으로 이미 검증된 경우 true.</summary>
        public bool already_verified;
        /// <summary>이 주문을 게임이 이미 지급 완료로 표시한 경우 true. 소모품 중복 지급 판단용.</summary>
        public bool already_granted;
        /// <summary>서버가 결제 상품 우편을 넣었으면 true. 게임이 바로 지급하지 않는다.</summary>
        public bool mailed;
        public string order_id;
        public string reason;
    }

}
