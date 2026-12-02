using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace TrueBase.Core.Data
{
    /// <summary>닉네임 검색·친구 목록 조회에서 상대와의 관계.</summary>
    public enum FriendRelation
    {
        /// <summary>친구도 아니고 대기 중 요청도 없습니다.</summary>
        None,

        /// <summary>이미 친구입니다.</summary>
        Friends,

        /// <summary>내가 보낸 요청이 대기 중입니다.</summary>
        RequestSent,

        /// <summary>상대가 보낸 요청이 대기 중입니다(내가 수락·거절 가능).</summary>
        RequestReceived,

        /// <summary>내가 차단한 플레이어입니다. 차단을 풀어야 친구 요청·초대를 할 수 있습니다.</summary>
        Blocked,

        /// <summary>이 SDK가 모르는 관계입니다. 서버가 SDK보다 새로울 때 나옵니다.</summary>
        Unknown,
    }

    /// <summary><c>ts_friend_search</c> 결과.</summary>
    public sealed class FriendSearchResult
    {
        [JsonProperty("account_id")]
        public string AccountId { get; set; }

        [JsonProperty("display_name")]
        public string Name { get; set; }

        [JsonProperty("status")]
        public string RelationRaw { get; set; }

        /// <summary>그 유저가 마지막으로 게임에 접속하거나 데이터를 저장한 시각. 기록이 없으면 null.</summary>
        [JsonProperty("last_activity_at")]
        public DateTimeOffset? LastActivityAt { get; set; }

        public FriendRelation Relation => RelationRaw switch
        {
            "friends" => FriendRelation.Friends,
            "request_sent" => FriendRelation.RequestSent,
            "request_received" => FriendRelation.RequestReceived,
            "blocked" => FriendRelation.Blocked,
            "none" => FriendRelation.None,
            _ => FriendRelation.Unknown,
        };
    }

    /// <summary><c>ts_friend_request_send</c> 결과. 상대가 이미 나에게 보낸 요청이 있었으면 즉시 <see cref="FriendRequestSendOutcome.Accepted"/>가 true입니다.</summary>
    public sealed class FriendRequestSendOutcome
    {
        [JsonProperty("request_id")]
        public string RequestId { get; set; }

        [JsonProperty("status")]
        public string StatusRaw { get; set; }

        /// <summary>true면 상호 요청이 즉시 친구로 성립된 것입니다. false면 상대 응답 대기(pending).</summary>
        public bool Accepted => StatusRaw == "accepted";
    }

    /// <summary>대기 중인 친구 요청 하나(받은 것 또는 보낸 것).</summary>
    public sealed class FriendRequestSummary
    {
        [JsonProperty("request_id")]
        public string RequestId { get; set; }

        /// <summary>상대 계정 ID — 받은 요청이면 보낸 사람, 보낸 요청이면 받는 사람.</summary>
        [JsonProperty("account_id")]
        public string AccountId { get; set; }

        [JsonProperty("display_name")]
        public string Name { get; set; }

        [JsonProperty("created_at")]
        public DateTimeOffset CreatedAt { get; set; }

        /// <summary>상대가 마지막으로 게임에 접속하거나 데이터를 저장한 시각. 기록이 없으면 null.</summary>
        [JsonProperty("last_activity_at")]
        public DateTimeOffset? LastActivityAt { get; set; }
    }

    /// <summary>친구 한 명.</summary>
    public sealed class FriendSummary
    {
        [JsonProperty("account_id")]
        public string AccountId { get; set; }

        [JsonProperty("display_name")]
        public string Name { get; set; }

        /// <summary>친구가 된 시각.</summary>
        [JsonProperty("since")]
        public DateTimeOffset Since { get; set; }

        /// <summary>그 친구가 마지막으로 게임에 접속하거나 데이터를 저장한 시각. 기록이 없으면 null.</summary>
        [JsonProperty("last_activity_at")]
        public DateTimeOffset? LastActivityAt { get; set; }
    }

    /// <summary>친구 기능 제한값. 운영 콘솔에서 바뀌므로 게임에 박아 두지 말고 이 값을 쓴다.</summary>
    public sealed class FriendLimits
    {
        /// <summary>한 계정이 가질 수 있는 친구 수 상한.</summary>
        [JsonProperty("max_friends")]
        public int MaxFriends { get; set; }

        /// <summary>보낸 뒤 응답을 기다리는 요청의 개수 상한.</summary>
        [JsonProperty("max_pending_sent")]
        public int MaxPendingSent { get; set; }

        /// <summary>연속 요청 최소 간격(초). 0이면 제한 없음.</summary>
        [JsonProperty("request_cooldown_seconds")]
        public int RequestCooldownSeconds { get; set; }
    }

    /// <summary>내가 차단한 플레이어 한 명.</summary>
    public sealed class BlockedPlayer
    {
        [JsonProperty("account_id")]
        public string AccountId { get; set; }

        [JsonProperty("display_name")]
        public string Name { get; set; }

        /// <summary>차단한 시각.</summary>
        [JsonProperty("blocked_at")]
        public DateTimeOffset BlockedAt { get; set; }
    }

    /// <summary>다른 플레이어의 공개 데이터. <typeparamref name="T"/>는 게임이 정한 공개 데이터 꼴.</summary>
    public sealed class PlayerPublicData<T>
    {
        public string AccountId { get; set; }

        public string Name { get; set; }

        /// <summary>게임이 써 둔 값. 아직 써 둔 것이 없으면 빈 객체에서 만든 <typeparamref name="T"/>(필드는 기본값).</summary>
        public T Data { get; set; }

        /// <summary>마지막으로 써 둔 시각. 써 둔 적이 없으면 null.</summary>
        public DateTimeOffset? UpdatedAt { get; set; }
    }

    /// <summary><see cref="SupabaseFriendService.ListRequestsAsync"/>의 조회 방향.</summary>
    public enum FriendRequestDirection
    {
        /// <summary>내가 받은 요청.</summary>
        Incoming,

        /// <summary>내가 보낸 요청.</summary>
        Outgoing,
    }
}
