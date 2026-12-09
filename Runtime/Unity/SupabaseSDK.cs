using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using TrueBase.Core.Auth;
using TrueBase.Core.Common;
using TrueBase.Core.Data;
using TrueBase.Core.Models;
using TrueBase.Unity.Auth.Anonymous;
using TrueBase.Unity.Auth;
using TrueBase.Unity.Auth.Apple;
using TrueBase.Unity.Auth.Google;
using TrueBase.Unity.Config;
using TrueBase.Unity.CustomerCenter;
using UnityEngine;

namespace TrueBase.Unity
{
    /// <summary>
    /// Unity용 Supabase 정적 진입점. 초기화·인증·유저 데이터·공개 닉네임·Remote Config·Edge Functions·채팅 API를 한 곳에 둡니다.
    /// </summary>
    /// <remarks>
    /// <b>구글 로그인 두 가지</b><br/>
    /// • <see cref="SignInWithGoogleAsync()"/> — Android·iOS 네이티브 로그인 창으로 계정 선택·ID 토큰 획득까지 포함한 끝단 흐름.<br/>
    /// • <see cref="SignInWithGoogleIdTokenAsync"/> — 이미 가진 Google ID 토큰 문자열만 넘겨 Supabase에만 맞출 때(iOS, 커스텀 OAuth, 테스트 등). 입력 형태가 달라 둘 다 유지합니다.
    /// </remarks>
    internal static class SupabaseSDK
    {
        private const string RefreshTokenKey = "TrueBase.RefreshToken";
        // 마지막 접속 토큰. 차단되면 로그인이 막혀 세션이 없으므로, 고객센터가 이 토큰의 서명으로 본인을 확인한다.
        private const string LastAccessTokenKey = "TrueBase.LastAccessToken";
        private const string AccountIdPlayerPrefsKey = "TrueBase.AccountId";
        private const string LastSignInMethodKey = "TrueBase.LastSignInMethod";
        private const string AutoLoginBlockedKey = "TrueBase.AutoLoginBlocked";
        private const string KeepAnonymousRecoveryNoteKey = "TrueBase.KeepAnonymousRecoveryNote";
        private const string CurrentServerCodeKey = "TrueBase.CurrentServerCode";
        private const string WithdrawalCancelTokenKey = "TrueBase.WithdrawalCancelToken";
        private const string WithdrawalCancelTokenExpiresAtKey = "TrueBase.WithdrawalCancelTokenExpiresAt";
        private const string WithdrawalGateNameKey = "TrueBase.WithdrawalGateDisplayName";
        private const string WithdrawalGateWithdrawnAtKey = "TrueBase.WithdrawalGateWithdrawnAt";
        private const string WithdrawalGateServerNowKey = "TrueBase.WithdrawalGateServerNow";
        private const string WithdrawalGateSecondsRemainingKey = "TrueBase.WithdrawalGateSecondsRemaining";
        private const string WithdrawalCancelIssueFunctionName = "withdrawal-cancel-issue";
        private const string WithdrawalCancelRedeemFunctionName = "withdrawal-cancel-redeem";

        /// <summary>계정별 로컬 세션 토큰 저장 키 접두어. <c>PlayerPrefs</c> 키는 <c>{접두어}{account_id}</c> 입니다.</summary>
        internal const string SessionTokenPlayerPrefsKeyPrefix = "TrueBase.SessionToken.";

        /// <summary>아직 서버에 등록하지 못한 이 기기의 세션 토큰 키 접두어. 등록에 성공하면 위 키로 옮기고 지웁니다.</summary>
        internal const string SessionTokenPendingPlayerPrefsKeyPrefix = "TrueBase.SessionTokenPending.";

        private static SupabaseUnityBootstrap _bootstrap;
        private static SupabaseSession _currentSession;
        // 로그인이 조회한 내 프로필의 일회성 전달 슬롯. 세션 지속 캐시가 아니라 로그인→결과 구성 사이에만 값이 있고 ConsumePendingSignInProfile()가 소비 시 비운다.
        private static PublicProfile _pendingSignInProfile = PublicProfile.Empty;
        private static UserSavesFacade _userSaves;
        private static MailboxFacade _mailbox;
        private static LeaderboardFacade _leaderboard;
        private static MatchResultFacade _matchResult;
        private static CouponFacade _coupon;
        private static ChatFacade _chat;
        private static FriendFacade _friend;
        private static MatchLobbyFacade _matchLobby;
        private static Task _chatTickTask;
        private static RemoteConfigFacade _remoteConfig;
        private static ServerFunctionsFacade _functions;
        private static string _initializedProjectUrl;
        private static bool _enableApiResultLogs = true;

        private static Task _remoteConfigKeyPollTickTask;

        private const string _withdrawalGuardFunctionName = "withdrawal-guard";
        private const string _withdrawalNowFunctionName = "withdrawal-now";
        private static bool _isRecreatingAfterWithdrawalDelete;
        private const string _purchaseVerifyGoogleFunctionName       = "purchase-verify-google";
        private const string _purchaseVerifyAppleFunctionName        = "purchase-verify-apple";
        private const string _purchaseVerifyAppleLegacyFunctionName  = "purchase-verify-apple-legacy";
        private const string _appleTokenFunctionName                 = "apple-token";
        private const string _getBanInfoFunctionName = "get-ban-info";

        // StaticUserSave<TRow> 생성 시 자동 등록됩니다. PlayNanooRuntime이 세이브 동기화에 사용합니다.
        internal static INanooSaveSyncable _nanooSaveBridge;

        /// <summary>
        /// PlayNanooRuntime 전용. 현재 등록된 <see cref="StaticUserSave{TRow}"/> 인스턴스를 반환합니다.
        /// 생성 시 자동 등록되므로 게임 코드에서 호출할 일이 없습니다.
        /// </summary>
        public static INanooSaveSyncable GetNanooSaveBridge() => _nanooSaveBridge;

        /// <summary>등록된 유일한 <see cref="StaticUserSave{TRow}"/> 인스턴스. 생성자에서 스스로 등록합니다.</summary>
        internal static IUserSaveOperations _userSave;

        // 브릿지가 씬에 있을 때만 설정됩니다. null이면 기본 SDK 흐름으로 동작합니다.
        internal static Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         _interceptSignInAnonymously;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptSignInWithGoogleIdToken;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptSignInWithAppleIdToken;
        internal static Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         _interceptSignOutFully;
        internal static Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         _interceptRequestWithdrawal;
        internal static Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         _interceptDeleteAccountNow;
        internal static Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         _interceptRedeemWithdrawalCancel;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptLinkGoogleToGuestWithIdToken;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptLinkAppleToGuestWithIdToken;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptLinkGoogleWithIdToken;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptLinkAppleWithIdToken;
        internal static Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> _interceptSetName;

        /// <summary>
        /// 유저 세이브 삭제 시 PlayNANOO 스토리지를 초기값으로 되돌리는 훅. PlayNanooRuntime이 등록합니다.
        /// 인자는 저장할 JSON(초기값 + <c>updated_at</c>). null이면(병행 운영 아님) 아무 일도 하지 않습니다.
        /// </summary>
        internal static Func<string, Task> _nanooResetStorage;

        /// <summary>PlayNANOO Apple 로그인 인터셉터가 등록되어 있는지 여부. 브라우저 기반 Apple 로그인 가드에 사용합니다.</summary>
        internal static bool IsPlayNanooAppleInterceptionActive => _interceptSignInWithAppleIdToken != null;

        /// <summary>
        /// PlayNANOO 웹뷰로 Android Apple ID 토큰을 받아 오는 훅. 등록돼 있으면 Android 의 <see cref="TrySignInWithAppleAsync"/>가
        /// 브라우저 대신 이것으로 토큰을 받아 ID 토큰 로그인 경로(나누 인터셉터 포함)로 넘긴다.
        /// </summary>
        internal static Func<Task<SupabaseResult<string>>> _nanooAppleAndroidIdToken;

        // PlayNanooRuntime이 씬에 있을 때만 설정됩니다. null이면 SDK 직접 검증으로 동작합니다.
        // 인자 순서: receipt(SK1 base64 Payload), productId, rawReceipt(유니티 영수증 원문), sdkVerify.
        // PlayNANOO iOS 검증(/iap/.../unity/ios)은 Payload 가 아니라 원문을 받는다 — Payload 만 넘기면 20004 로 거절된다.
        internal static Func<string, string, string, Func<Task<SupabaseResult<AppleIAPPurchaseResponse>>>, Task<SupabaseResult<AppleIAPPurchaseResponse>>> _interceptIAPApple;
        // 인자 순서: purchaseToken, productId, priceAmount, priceCurrency, rawReceipt, sdkVerify.
        // rawReceipt(유니티 영수증 원문)까지 주는 이유는, 외부 결제 서버가 토큰이 아니라 영수증 전체를
        // 받는 경우가 있기 때문이다 — PlayNANOO 가 그렇다. 토큰만 넘기면 "영수증을 못 찾았다"로 거절된다.
        internal static Func<string, string, long, string, string, Func<Task<SupabaseResult<GooglePlayPurchaseResponse>>>, Task<SupabaseResult<GooglePlayPurchaseResponse>>> _interceptIAPGoogle;

        /// <summary>PlayNANOO IAP 인터셉터를 등록합니다. PlayNANOO 이관 브릿지 전용.</summary>
        public static void RegisterIAPAppleInterceptor(
            Func<string, string, string, Func<Task<SupabaseResult<AppleIAPPurchaseResponse>>>, Task<SupabaseResult<AppleIAPPurchaseResponse>>> interceptor)
            => _interceptIAPApple = interceptor;

        /// <summary>PlayNANOO IAP 인터셉터를 등록합니다. PlayNANOO 이관 브릿지 전용.</summary>
        public static void RegisterIAPGoogleInterceptor(
            Func<string, string, long, string, string, Func<Task<SupabaseResult<GooglePlayPurchaseResponse>>>, Task<SupabaseResult<GooglePlayPurchaseResponse>>> interceptor)
            => _interceptIAPGoogle = interceptor;

        /// <summary>PlayNANOO 이관 브릿지 전용. 게임 코드에서 직접 호출하지 마세요.</summary>
        public static void RegisterPlayNanooInterceptors(
            Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         signInAnonymously,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> signInWithGoogleIdToken,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> signInWithAppleIdToken,
            Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         signOutFully,
            Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         requestMyWithdrawal,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> linkGoogleToGuestWithIdToken = null,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> linkAppleToGuestWithIdToken  = null,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> setMyName                       = null,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> linkGoogleWithIdToken                  = null,
            Func<string, Func<Task<SupabaseResult>>, Task<SupabaseResult>> linkAppleWithIdToken                   = null,
            Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         redeemWithdrawalCancel                 = null,
            Func<Func<Task<SupabaseResult>>, Task<SupabaseResult>>         deleteAccountNow                       = null)
        {
            _interceptDeleteAccountNow                      = deleteAccountNow;
            _interceptSignInAnonymously                       = signInAnonymously;
            _interceptSignInWithGoogleIdToken                 = signInWithGoogleIdToken;
            _interceptSignInWithAppleIdToken                  = signInWithAppleIdToken;
            _interceptSignOutFully                            = signOutFully;
            _interceptRequestWithdrawal                     = requestMyWithdrawal;
            _interceptRedeemWithdrawalCancel                = redeemWithdrawalCancel;
            _interceptLinkGoogleToGuestWithIdToken = linkGoogleToGuestWithIdToken;
            _interceptLinkAppleToGuestWithIdToken  = linkAppleToGuestWithIdToken;
            _interceptSetName                        = setMyName;
            _interceptLinkGoogleWithIdToken                   = linkGoogleWithIdToken;
            _interceptLinkAppleWithIdToken                    = linkAppleWithIdToken;
        }

        /// <summary>PlayNANOO 이관 브릿지 전용. 게임 코드에서 직접 호출하지 마세요.</summary>
        public static void UnregisterPlayNanooInterceptors()
        {
            _interceptSignInAnonymously                       = null;
            _interceptSignInWithGoogleIdToken                 = null;
            _interceptSignInWithAppleIdToken                  = null;
            _interceptSignOutFully                            = null;
            _interceptRequestWithdrawal                     = null;
            _interceptDeleteAccountNow                      = null;
            _interceptRedeemWithdrawalCancel                = null;
            _interceptLinkGoogleToGuestWithIdToken = null;
            _interceptLinkAppleToGuestWithIdToken  = null;
            _interceptSetName                        = null;
            _interceptLinkGoogleWithIdToken                   = null;
            _interceptLinkAppleWithIdToken                    = null;
            _interceptIAPApple  = null;
            _interceptIAPGoogle = null;
            _nanooResetStorage  = null;
            _nanooAppleAndroidIdToken = null;
        }

        /// <summary>
        /// Android 에서 Apple ID 토큰을 받아 오는 방법을 등록합니다. PlayNANOO 이관 브릿지 전용.
        /// <para>등록하면 Android 의 <c>Supabase.SignInWithAppleAsync()</c>가 브라우저 로그인 대신 이 방법으로 토큰을 받습니다.
        /// 브라우저 로그인은 토큰이 앱을 거치지 않아 PlayNANOO 를 함께 로그인시킬 수 없기 때문입니다.</para>
        /// </summary>
        /// <param name="provider">토큰을 돌려주거나, 취소면 <c>apple_signin_cancelled</c> 등의 사유로 실패합니다.</param>
        public static void RegisterNanooAppleAndroidIdToken(Func<Task<SupabaseResult<string>>> provider)
        {
            _nanooAppleAndroidIdToken = provider;
        }

        /// <summary>
        /// 유저 세이브 삭제 시 PlayNANOO 스토리지를 초기값으로 되돌리도록 훅을 등록합니다. PlayNANOO 이관 브릿지 전용.
        /// <para>등록하지 않으면 <c>Supabase.DeleteUserSaveAsync()</c>가 Supabase 행만 지우므로,
        /// 다음 로그인에서 PlayNANOO 데이터가 그대로 다시 밀려 들어옵니다.</para>
        /// </summary>
        /// <param name="reset">저장할 JSON을 받아 PlayNANOO 스토리지에 기록합니다.</param>
        public static void RegisterNanooStorageReset(Func<string, Task> reset)
        {
            _nanooResetStorage = reset;
        }

        private enum SignInMethodKind
        {
            Unknown = 0,
            Anonymous = 1,
            Google = 2,
            Apple = 3
        }

        /// <summary>익명 복구 RPC 경로 결과. GateBlocked/GuardFailed/Banned 시 새 익명 가입을 하면 안 된다.</summary>
        private enum AnonymousRecoveryKind
        {
            None,
            Restored,
            GateBlocked,
            GuardFailed,
            Banned
        }

        private readonly struct AnonymousRecoveryResult
        {
            public AnonymousRecoveryResult(AnonymousRecoveryKind kind, string errorCode = null, SupabaseBanInfo banInfo = null)
            {
                Kind = kind;
                ErrorCode = errorCode;
                BanInfo = banInfo;
            }

            public AnonymousRecoveryKind Kind { get; }
            public string ErrorCode { get; }
            public SupabaseBanInfo BanInfo { get; }
        }

        /// <summary>
        /// 다른 기기에서 같은 계정으로 로그인해 서버 세션 토큰이 바뀐 경우 호출됩니다(이미 <see cref="ClearSession"/> 후).
        /// UI에서 팝업을 띄우세요.
        /// </summary>
        public static event Action OnDuplicateLoginDetected;

        /// <summary>
        /// 점검이 시작돼 서버가 이 계정의 요청을 거절한 경우 호출됩니다(이미 세션을 끊은 뒤, 저장된 로그인은 남김).
        /// 게임은 타이틀로 돌아가 <see cref="TryGetAppStatusAsync"/> 로 점검 안내를 띄우세요.
        /// </summary>
        public static event Action OnMaintenanceStarted;

        /// <summary>
        /// 이 앱의 판이 운영 콘솔에서 정한 최소 판보다 낮아 서버가 이 계정의 요청을 거절한 경우 호출됩니다(이미 세션을 끊은 뒤,
        /// 저장된 로그인은 남김). 게임은 타이틀로 돌아가 업데이트 안내를 띄우세요.
        /// </summary>
        public static event Action OnUpdateRequired;

        /// <summary>
        /// 서버에 예약될 탈퇴 유예 일수(운영 콘솔 값). PlayNANOO 탈퇴도 이 값을 써야 두 계정의 삭제일이 맞는다.
        /// 실패하면 그 사유(네트워크·중복 로그인·요청 제한 등)를 그대로 돌려준다 — 탈퇴 결과의 Reason 으로 이어진다.
        /// </summary>
        internal static async Task<SupabaseResult<int>> GetWithdrawalDelayDaysAsync()
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<int>.Fail(ready.ErrorCode ?? "auth_not_signed_in");
            if (_bootstrap?.PublicProfileService == null)
                return SupabaseResult<int>.Fail(SupabaseErrorCode.NotInitialized);
            return await _bootstrap.PublicProfileService.GetWithdrawalDelayDaysAsync(_currentSession.AccessToken);
        }

        /// <summary>중복 로그인 감지용 <c>user_sessions</c> REST 서비스. 미초기화 시 null.</summary>
        public static SupabaseUserSessionService UserSessionService => _bootstrap?.UserSessionService;

        /// <summary>기기 지문 기반 익명 계정 복구 토큰 서비스. 미초기화 시 null.</summary>
        public static SupabaseAnonymousRecoveryService AnonymousRecoveryService => _bootstrap?.AnonymousRecoveryService;

        /// <summary>서버 기준 시각 RPC. 로그인 없이 호출 가능합니다.</summary>
        public static SupabaseServerTimeService ServerTimeService => _bootstrap?.ServerTimeService;

        /// <summary>Try* API 결과 로그 접두어. API마다 고정이며 호출자가 넘기지 않습니다.</summary>
        private static class ApiLogTags
        {
            public const string AuthGoogleSettings = "Supabase.Auth.Google.Settings";
            public const string AuthGoogleIdToken = "Supabase.Auth.Google.IdToken";
            public const string AuthAppleIdToken = "Supabase.Auth.Apple.IdToken";
            public const string AuthAnonymous = "Supabase.Auth.Anonymous";
            public const string AuthSignOut = "Supabase.Auth.SignOut";
            public const string AuthGoogleRevoke  = "Supabase.Auth.Google.Revoke";
            public const string AuthGoogleUnlink  = "Supabase.Auth.Google.Unlink";
            public const string AuthAppleUnlink   = "Supabase.Auth.Apple.Unlink";
            public const string AuthRefreshSession = "Supabase.Auth.RefreshSession";
            public const string UserDataLoadAttributedRowState = "Supabase.UserData.LoadAttributed.RowState";
            public const string UserDataPatchDiff = "Supabase.UserData.PatchDiff";
            public const string UserDataSaveSummary = "Supabase.UserData.SaveSummary";
            public const string UserDataDelete = "Supabase.UserData.Delete";
            public const string AuthRestoreSession = "Supabase.Auth.RestoreSession";
            public const string ProfilePublicNameGet = "Supabase.Profile.Name.Get";
            public const string ProfileMyNameSet = "Supabase.Profile.Name.Set";
            public const string ProfileNameAvailable = "Supabase.Profile.Name.Available";
            public const string ProfileMyServerGet = "Supabase.Profile.Server.Get";
            public const string ProfileServerSelect = "Supabase.Profile.Server.Select";
            public const string ProfileSnapshotGet = "Supabase.Profile.Snapshot.Get";
            public const string ProfileWithdrawnRequest = "Supabase.Profile.Withdrawn.Request";
            public const string ProfileDeleteNow = "Supabase.Profile.DeleteNow";
            public const string ProfileWithdrawalCancelRedeem = "Supabase.Profile.Withdrawal.Cancel.Redeem";
            public const string ServerTime = "Supabase.Server.Time";
            public const string MailboxList = "Supabase.Mailbox.List";
            public const string MailboxDetail = "Supabase.Mailbox.Detail";
            public const string MailboxClaimOne = "Supabase.Mailbox.Claim.One";
            public const string MailboxClaimAll = "Supabase.Mailbox.Claim.All";
            public const string MailboxDelete = "Supabase.Mailbox.Delete";
            public const string MailboxDeleteClaimedBulk = "Supabase.Mailbox.Delete.ClaimedBulk";
            public const string MailboxSendToSelf = "Supabase.Mailbox.SendToSelf";
            public const string MailboxUnclaimedCount = "Supabase.Mailbox.UnclaimedCount";
            public const string MailboxCountsDetail = "Supabase.Mailbox.Counts.Detail";
            public const string MailboxSettings = "Supabase.Mailbox.Settings";
            public const string LeaderboardTables = "Supabase.Leaderboard.Tables";
            public const string LeaderboardTable = "Supabase.Leaderboard.Table";
            public const string LeaderboardSubmit = "Supabase.Leaderboard.Submit";
            public const string LeaderboardRange = "Supabase.Leaderboard.Range";
            public const string LeaderboardPlayer = "Supabase.Leaderboard.Player";
            public const string LeaderboardSetPlayerData = "Supabase.Leaderboard.SetPlayerData";
            public const string LeaderboardDeleteMyScore = "Supabase.Leaderboard.DeleteMyScore";
            public const string MatchResultReport = "Supabase.MatchResult.Report";
            public const string MatchResultReportSolo = "Supabase.MatchResult.ReportSolo";
            public const string MatchResultStats = "Supabase.MatchResult.Stats";
            public const string MatchResultHistory = "Supabase.MatchResult.History";
            public const string CouponRedeem = "Supabase.Coupon.Redeem";
            public const string ChatChannels = "Supabase.Chat.Channels";
            public const string ChatSend = "Supabase.Chat.Send";
            public const string ChatSendDirect = "Supabase.Chat.SendDirect";
            public const string ChatFetchDirect = "Supabase.Chat.FetchDirect";
            public const string ChatSendLobby = "Supabase.Chat.SendLobby";
            public const string ChatFetchLobby = "Supabase.Chat.FetchLobby";
            public const string FriendSearch = "Supabase.Friend.Search";
            public const string FriendRequestSend = "Supabase.Friend.RequestSend";
            public const string FriendRequestsList = "Supabase.Friend.RequestsList";
            public const string FriendRequestRespond = "Supabase.Friend.RequestRespond";
            public const string FriendRequestCancel = "Supabase.Friend.RequestCancel";
            public const string FriendsList = "Supabase.Friend.List";
            public const string FriendRemove = "Supabase.Friend.Remove";
            public const string FriendLimits = "Supabase.Friend.Limits";
            public const string PlayerBlock = "Supabase.Player.Block";
            public const string PlayerUnblock = "Supabase.Player.Unblock";
            public const string PlayerBlocksList = "Supabase.Player.BlocksList";
            public const string PlayerBlockedAmong = "Supabase.Player.BlockedAmong";
            public const string PlayerReport = "Supabase.Player.Report";
            public const string PublicDataSet = "Supabase.Player.PublicDataSet";
            public const string PublicDataGet = "Supabase.Player.PublicDataGet";
            public const string MatchLobbyCreate = "Supabase.MatchLobby.Create";
            public const string MatchLobbyInvite = "Supabase.MatchLobby.Invite";
            public const string MatchLobbyRespond = "Supabase.MatchLobby.Respond";
            public const string MatchLobbyLeave = "Supabase.MatchLobby.Leave";
            public const string MatchLobbySetMemberMeta = "Supabase.MatchLobby.SetMemberMeta";
            public const string MatchLobbyStart = "Supabase.MatchLobby.Start";
            public const string MatchLobbyCancel = "Supabase.MatchLobby.Cancel";
            public const string MatchLobbyListMy = "Supabase.MatchLobby.ListMy";
            public const string CustomerCenterOpen = "Supabase.CustomerCenter.Open";
            public const string CustomerCenterCoupon = "Supabase.CustomerCenter.Coupon";
            public const string CustomerCenterUnreadCount = "Supabase.CustomerCenter.UnreadCount";
            public const string CustomerCenterPrivacyPolicy = "Supabase.CustomerCenter.PrivacyPolicy";
            public const string CustomerCenterTerms = "Supabase.CustomerCenter.Terms";
            public const string LegalVersions = "Supabase.Legal.Versions";
            public const string LegalConsentGet = "Supabase.Legal.ConsentGet";
            public const string LegalConsentSave = "Supabase.Legal.ConsentSave";
            public const string AppStatus = "Supabase.AppStatus";
            public const string PushRegister = "Supabase.Push.Register";
            public const string PushGetPreferences = "Supabase.Push.GetPreferences";
            public const string PushSetPreferences = "Supabase.Push.SetPreferences";
        }

        /// <summary>
        /// 설정된 폴링 주기에 따라 만기된 키만 폴링합니다. <see cref="SupabaseRuntime.Update"/> 등에서 호출하세요.
        /// </summary>
        public static void TickRemoteConfigKeyPolls(float realtimeSinceStartup)
        {
            if (!IsInitialized)
                return;

            if (_remoteConfigKeyPollTickTask != null && !_remoteConfigKeyPollTickTask.IsCompleted)
                return;

            // 만기된 키가 없으면 async 메서드를 시작하지 않는다 — 매 프레임 Task 할당을 피한다.
            if (!RemoteConfig.HasDuePoll(realtimeSinceStartup))
                return;

            _remoteConfigKeyPollTickTask = RemoteConfig.TickKeyPollsAsync(realtimeSinceStartup);
        }

        /// <summary>
        /// 만기된 채팅 구독만 조회합니다. <see cref="SupabaseRuntime.Update"/> 등에서 호출하세요.
        /// 구독이 없으면 아무 일도 하지 않습니다.
        /// </summary>
        public static void TickChatPolls(float realtimeSinceStartup)
        {
            if (!IsInitialized || _chat == null)
                return;

            if (_chatTickTask != null && !_chatTickTask.IsCompleted)
                return;

            // 만기된 구독이 없으면 async 메서드를 시작하지 않는다 — 매 프레임 Task 할당을 피한다.
            if (!_chat.HasDueSubscription(realtimeSinceStartup))
                return;

            _chatTickTask = _chat.TickAsync(realtimeSinceStartup);
        }

        private static bool  _isRefreshingSession;
        private static float _lastSessionRefreshCheckTime = float.MinValue;
        private const  float SessionRefreshCheckIntervalSeconds = 30f;
        private const  long  SessionRefreshLeadSeconds = 90L;

        /// <summary>
        /// JWT 만료 직전에 자동으로 세션을 갱신합니다. SupabaseRuntime.Update에서 매 프레임 호출합니다.
        /// </summary>
        internal static void TickSessionRefresh(float realtimeSinceStartup)
        {
            if (_currentSession == null) return;
            if (string.IsNullOrEmpty(_currentSession.refresh_token)) return;
            if (_isRefreshingSession) return;
            if (realtimeSinceStartup - _lastSessionRefreshCheckTime < SessionRefreshCheckIntervalSeconds) return;

            _lastSessionRefreshCheckTime = realtimeSinceStartup;

            var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (_currentSession.expires_at - nowUnix > SessionRefreshLeadSeconds) return;

            _isRefreshingSession = true;
            _ = RefreshIfNearExpiryAsync().ContinueWith(_ => _isRefreshingSession = false);
        }

        private static Task<SupabaseResult> _refreshInFlight;
        private static DateTimeOffset       _gateRefreshDoneAt;
        private static bool                 _gateRefreshFailed;
        // 실패가 일시적(네트워크·인증 서버 과부하)이었는지 — 서버가 갱신을 거절한 것과 가른다.
        private static bool                 _gateRefreshTransient;
        private static int                  _gateGeneration;
        // 실패 뒤 다시 시도할 때까지 — 오프라인에서 호출마다 갱신을 기다리면 그만큼 매번 느려진다.
        private const  int  GateRefreshRetrySeconds = 15;
        // 성공 뒤에도 이만큼은 다시 안 한다 — 기기 시계가 앞선 기기는 새 토큰도 늘 "곧 만료"로 보여 호출마다 갱신하게 된다.
        private const  int  GateRefreshMinIntervalSeconds = 60;
        // 남은 시간이 이보다 길면 갱신을 띄워만 두고 지금 토큰으로 진행한다(일시정지 직전 저장이 갱신을 기다리지 않게).
        private const  long GateRefreshWaitSeconds = 10;
        private const  int  SignOutRefreshWaitMs = 10_000;

        /// <summary>
        /// 곧 끝날 토큰이면 먼저 갱신합니다. 백그라운드에서 오래 있다 돌아온 직후처럼 자동 갱신이 아직 안 돈 사이에
        /// 만료된 토큰을 보내면 로그인한 플레이어가 "다시 로그인"(<c>NotAuthenticated</c>)을 받기 때문입니다.
        /// 여러 호출이 동시에 와도 갱신은 한 번만 보냅니다 — 서버는 갱신 토큰을 한 번 쓰면 폐기해 둘째 요청이 실패합니다.
        /// </summary>
        /// <returns>
        /// 본 요청을 보내면 안 될 때의 사유. 토큰이 이미 만료됐는데 갱신이 일시적으로 실패하면(네트워크·인증 서버 429·5xx)
        /// <c>NetworkError</c> 입니다 — 그대로 보내면 401 이 나 게임이 로그인 화면을 띄운다.
        /// 서버가 갱신 토큰을 거절했으면(차단·이미 쓴 토큰) null 로 진행시켜 본 요청이 <c>NotAuthenticated</c> 를 받게 합니다.
        /// 기다리는 사이 로그아웃·계정 전환이 있었으면 <c>NotSignedIn</c> 입니다.
        /// </returns>
        internal static async Task<string> RefreshIfNearExpiryAsync()
        {
            var session = _currentSession;
            if (session == null || string.IsNullOrEmpty(session.refresh_token)) return null;
            if (SecondsLeft(session) > SessionRefreshLeadSeconds) return null;
            var accountId = session.User?.Id;

            var inFlight = _refreshInFlight;
            if (inFlight == null || inFlight.IsCompleted)
            {
                var since = DateTimeOffset.UtcNow - _gateRefreshDoneAt;
                var wait  = TimeSpan.FromSeconds(_gateRefreshFailed ? GateRefreshRetrySeconds : GateRefreshMinIntervalSeconds);
                // 시계를 앞으로 돌렸다 되돌린 기기는 경과가 음수다 — 지난 것으로 본다(아니면 그만큼 갱신이 멈춘다).
                if (_gateRefreshDoneAt != default && since >= TimeSpan.Zero && since < wait)
                    return _gateRefreshTransient && SecondsLeft(session) <= 0 ? SupabaseErrorCode.NetworkError : null;

                _refreshInFlight = inFlight = RefreshForGateAsync(session);
            }

            if (SecondsLeft(session) > GateRefreshWaitSeconds) return null;

            var r = await inFlight;
            // 기다리는 사이 로그아웃·계정 전환이 있었으면 이 호출은 옛 계정 몫이다 — 새 계정 토큰으로 보내지 않는다.
            var current = _currentSession;
            if (current == null || current.User?.Id != accountId)
                return SupabaseErrorCode.NotSignedIn;
            // 서버가 갱신을 거절한 것(차단·폐기된 토큰 등)이면 진행시켜 본 요청이 NotAuthenticated 를 받게 한다.
            if (r.IsSuccess || r.ErrorCode != SupabaseErrorCode.NetworkError)
                return null;
            // 남은 시간은 기다린 뒤 다시 잰다 — 느린 갱신 사이에 끝났을 수 있다.
            return SecondsLeft(current) <= 0 ? SupabaseErrorCode.NetworkError : null;
        }

        private static long SecondsLeft(SupabaseSession s) => s.expires_at - DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        private static async Task<SupabaseResult> RefreshForGateAsync(SupabaseSession session)
        {
            var generation = _gateGeneration;
            var cutBefore = _sessionCutCount;
            SupabaseResult<SupabaseSession> r;
            try
            {
                r = Auth == null
                    ? SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized)
                    : await Auth.RefreshSessionAsync(session.refresh_token);
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                r = SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NetworkError);
            }

            // 기다리는 사이 로그아웃·중복 로그인 퇴출·계정 전환이 있었으면 옛 세션을 되살리지 않는다.
            if (r.IsSuccess && r.Data != null && ReferenceEquals(_currentSession, session))
            {
                SetSession(r.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
                SaveSessionToStorage();
            }
            // 점검으로 끊겼으면 세션은 되살리지 않되 새 토큰은 저장한다 — 점검 끊김은 저장된 로그인을 남기는데,
            // 그 옛 토큰은 방금 갱신에 써서 서버가 폐기했다. 안 바꾸면 점검 뒤 자동 로그인이 거절되고 게스트는 계정을 잃는다.
            else if (r.IsSuccess && r.Data != null && _currentSession == null
                     && _sessionCutCount != cutBefore && KeepsStoredLogin(_sessionCutReason)
                     && !string.IsNullOrWhiteSpace(r.Data.RefreshToken))
            {
                PlayerPrefs.SetString(RefreshTokenKey, r.Data.RefreshToken);
                if (!string.IsNullOrWhiteSpace(r.Data.AccessToken))
                    PlayerPrefs.SetString(LastAccessTokenKey, r.Data.AccessToken);
                PlayerPrefs.Save();
                if (IsAnonymousSession(r.Data))
                    _ = TryUpsertAnonymousRecoveryTokenAsync(r.Data, detached: true);
            }

            // 시작이 아니라 끝난 시각부터 센다 — 느린 네트워크에서 갱신 하나가 수십 초 걸린다.
            // 로그아웃·계정 전환으로 놓아 버린 갱신이면 새 세션의 상태를 덮지 않는다.
            if (generation == _gateGeneration)
            {
                _gateRefreshDoneAt    = DateTimeOffset.UtcNow;
                _gateRefreshFailed    = !r.IsSuccess;
                _gateRefreshTransient = r.ErrorCode == SupabaseErrorCode.NetworkError;
            }
            return LogAndReturn(ApiLogTags.AuthRefreshSession, r);
        }

        private static void ResetGateRefresh()
        {
            _gateGeneration++;
            _refreshInFlight      = null;
            _gateRefreshDoneAt    = default;
            _gateRefreshFailed    = false;
            _gateRefreshTransient = false;
        }

        /// <summary><see cref="EnsureInitializedAsync"/> 기본 대기 시간(ms). 씬의 <c>SupabaseRuntime</c> Awake를 기다립니다.</summary>
        public const int DefaultEnsureInitTimeoutMs = 30000;

        /// <summary>SDK가 초기화되었는지 여부.</summary>
        public static bool IsInitialized => _bootstrap != null;

        /// <summary>현재 로그인된 세션. 로그인 후 SetSession으로 설정하세요.</summary>
        public static SupabaseSession Session => _currentSession;

        /// <summary>직전 로그인이 조회한 내 프로필을 1회 반환하고 즉시 비웁니다(세션 지속 캐시 아님). 로그인 파사드가 <see cref="Common.SupabaseSignInResult.Profile"/> 구성 시 소비합니다.</summary>
        internal static PublicProfile ConsumePendingSignInProfile()
        {
            var p = _pendingSignInProfile;
            _pendingSignInProfile = PublicProfile.Empty;
            return p;
        }

        /// <summary>현재 로그인 계정의 ID(<c>auth.users.id</c>). 비로그인 시 빈 문자열.</summary>
        public static string UserId => _currentSession?.User?.Id ?? string.Empty;

        /// <summary>현재 세션이 익명 로그인이면 true. 비로그인 시 false.</summary>
        public static bool IsAnonymous => _currentSession?.User?.IsAnonymous ?? false;

        /// <summary>현재 계정에 Google이 연동되어 있으면 true.</summary>
        public static bool IsLinkedWithGoogle => _currentSession?.User?.IsLinkedWithGoogle ?? false;

        /// <summary>현재 계정에 Apple이 연동되어 있으면 true.</summary>
        public static bool IsLinkedWithApple => _currentSession?.User?.IsLinkedWithApple ?? false;

        /// <summary>현재 로그인 여부 (세션이 있고 유효한 토큰이 있는지).</summary>
        public static bool IsLoggedIn =>
            _currentSession != null
            && string.IsNullOrWhiteSpace(_currentSession.AccessToken) == false
            && _currentSession.User != null
            && string.IsNullOrWhiteSpace(_currentSession.User.Id) == false;

        /// <summary>
        /// 씬의 <c>SupabaseRuntime</c> 등으로 초기화될 때까지 대기한 뒤, 실패 시 <c>Resources/SupabaseSettings</c>로 부트스트랩을 시도합니다.
        /// Unity 메인 스레드에서 호출하는 것을 권장합니다.
        /// </summary>
        public static async Task<bool> EnsureInitializedAsync(int timeoutMs = DefaultEnsureInitTimeoutMs)
        {
            if (IsInitialized)
                return true;

            // SupabaseRuntime(Awake) 쪽 초기화를 잠시 기다립니다.
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (!IsInitialized && sw.ElapsedMilliseconds < timeoutMs)
                await Task.Delay(16);

            if (IsInitialized)
                return true;

            return TryBootstrapFromResources();
        }

        /// <summary>
        /// 동기 API에서만 사용. <see cref="EnsureInitializedAsync"/> 없이 호출할 때 Resources에 설정이 있으면 초기화합니다.
        /// </summary>
        private static void EnsureInitializedOrBootstrapSync()
        {
            if (IsInitialized)
                return;
            TryBootstrapFromResources();
        }

        /// <summary>
        /// <c>Resources/SupabaseSettings</c>를 로드해 <see cref="SupabaseUnityBootstrap.Initialize"/>를 호출합니다.
        /// 씬에 <c>SupabaseRuntime</c>이 없을 때의 보조 경로입니다.
        /// </summary>
        private static bool TryBootstrapFromResources()
        {
            if (IsInitialized)
                return true;

            // 씬에 Runtime이 없어도 동작하도록 Resources의 기본 설정으로 직접 부트스트랩합니다.
            var settings = Resources.Load<SupabaseSettings>("SupabaseSettings");
            if (settings == null)
            {
                Debug.LogWarning(
                    "[Supabase] SupabaseSettings를 Resources에서 찾을 수 없습니다. "
                    + "씬에 SupabaseRuntime을 두거나 Resources/SupabaseSettings 에셋을 추가하세요.");
                return false;
            }

            var bootstrap = new SupabaseUnityBootstrap();
            bootstrap.Initialize(settings);
            return IsInitialized;
        }

        /// <summary>인증 서비스. 가능하면 Resources 부트스트랩 후 반환합니다.</summary>
        public static SupabaseAuthService Auth
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                return _bootstrap?.AuthService;
            }
        }

        /// <summary>이미 가진 Google ID 토큰 문자열로 Supabase에 로그인하고 SDK 세션을 맞춥니다.</summary>
        /// <remarks>
        /// 네이티브 <see cref="SignInWithGoogleAsync"/>와 달리 «토큰 획득»은 호출자 책임입니다(외부 플러그인, 웹 OAuth, 수동 입력 등).
        /// 익명(게스트) 세션에서는 자동 연동을 수행하지 않습니다. 연동은 <see cref="LinkGoogleToGuestWithIdTokenAsync"/>를 사용하세요.
        /// </remarks>
        public static async Task<SupabaseResult<SupabaseSession>> SignInWithGoogleIdTokenAsync(string idToken)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (IsAnonymousSession(_currentSession))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequiresLink);

            var result = await Auth.SignInWithGoogleIdTokenAsync(idToken);
            if (result.IsSuccess && result.Data != null)
            {
                SetSession(result.Data, SupabaseSessionChangeKind.NewSignIn);
                SaveSessionToStorage();

                RememberLastSignInMethod(SignInMethodKind.Google);
                // 탈퇴 유예가 지난 계정이면 아래 게이트가 계정을 지우고 새로 만든다 — 그때 이 토큰을 다시 쓴다.
                // 이 로그인 안에서만 쓰고 비운다. 남겨 두면 나중 다른 경로의 재생성이 옛 계정으로 들어간다.
                _recreateGoogleIdToken = idToken;
                try
                {
                    if (_currentSession.likely_brand_new_google_signup)
                    {
                        // 신규 가입은 닉네임을 덮어쓴 뒤에 프로필을 만들어야 로그인 결과에 바뀐 닉네임이 실린다 — 묶음 호출은 덮어쓰기 뒤에 한다.
                        // 게이트를 먼저 타는 건 신규 가입 판정이 틀렸을 때(예약 중인 기존 계정)를 대비한 것이다.
                        var gated = await RunWithdrawalGatesAfterSignInAsync(SignInMethodKind.Google);
                        if (gated != null)
                            return gated;

                        await TryApplyAnonymousNameAfterNewGoogleSignUpAsync();
                        var ensured = await EnsureProfileAfterSignInAsync();
                        if (ensured != null)
                            return ensured;
                    }
                    else
                    {
                        var gated = await RunPostSignInStepsAsync(SignInMethodKind.Google);
                        if (gated != null)
                            return gated;
                    }
                }
                finally
                {
                    _recreateGoogleIdToken = null;
                }
            }

            return await WithBanInfoAsync(result, "google", idToken, null);
        }

        /// <summary>
        /// 현재 익명 세션에 Google identity를 연동합니다(ID 토큰 직접 전달).
        /// 성공 시 같은 <c>auth.users.id</c>를 유지한 채 갱신된 세션을 받으며, 익명 플래그가 해제되어야 합니다.
        /// </summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkGoogleToGuestWithIdTokenAsync(
            string idToken,
            string googleAccessToken = null)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (string.IsNullOrWhiteSpace(idToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.GoogleIdTokenEmpty);

            var s = _currentSession;
            if (!IsAnonymousSession(s))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequired);

            if (string.IsNullOrWhiteSpace(s.AccessToken) || string.IsNullOrWhiteSpace(s.RefreshToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousSessionTokenMissing);

            return await PerformLinkGoogleAsync(s, idToken, googleAccessToken, deleteAnonymousRecovery: true);
        }

        /// <summary>현재 세션(익명 여부 무관)에 Google identity를 추가 연동합니다(ID 토큰 직접 전달).</summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkGoogleWithIdTokenAsync(
            string idToken,
            string googleAccessToken = null)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (string.IsNullOrWhiteSpace(idToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.GoogleIdTokenEmpty);

            var s = _currentSession;
            if (s == null || string.IsNullOrWhiteSpace(s.AccessToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.SessionRequired);

            return await PerformLinkGoogleAsync(s, idToken, googleAccessToken, deleteAnonymousRecovery: false);
        }

        /// <summary>Google identity 연동 공통 처리. 연동 성공 후 세션 저장·탈퇴 가드·프로필 보장까지 수행합니다.</summary>
        /// <param name="session">연동 대상 세션. AccessToken이 유효해야 합니다(검증은 호출자 책임).</param>
        /// <param name="idToken">Google ID 토큰. 앞뒤 공백은 내부에서 제거합니다.</param>
        /// <param name="googleAccessToken">Google OAuth access token. null이면 미전달(일부 GoTrue 설정에서 필요).</param>
        /// <param name="deleteAnonymousRecovery">true면 연동 성공 후 이 기기의 익명 복구 토큰을 삭제합니다. 익명→Google 연동 경로에서만 true.</param>
        private static async Task<SupabaseResult<SupabaseSession>> PerformLinkGoogleAsync(
            SupabaseSession session,
            string idToken,
            string googleAccessToken,
            bool deleteAnonymousRecovery)
        {
            var linked = await Auth.LinkIdentityWithIdTokenAsync(
                session.AccessToken,
                "google",
                idToken.Trim(),
                nonce: null,
                oauthAccessToken: googleAccessToken);
            if (linked == null || !linked.IsSuccess || linked.Data == null)
                return await LinkFailedAsync(session, linked?.ErrorCode ?? "google_link_failed");

            if (linked.Data.User == null || linked.Data.User.IsAnonymous)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.GoogleLinkNotCleared);

            SetSession(linked.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
            SaveSessionToStorage();

            RememberLastSignInMethod(SignInMethodKind.Google);
            if (deleteAnonymousRecovery)
                await TryDeleteAnonymousRecoveryForCurrentDeviceAsync();
            var gated = await RunPostSignInStepsAsync(SignInMethodKind.Google);
            if (gated != null)
                return gated;

            return SupabaseResult<SupabaseSession>.Success(_currentSession);
        }

        /// <summary>
        /// <c>Resources/SupabaseSettings</c>에 입력한 클라이언트 ID로 네이티브 Google 로그인을 수행합니다
        /// (Android는 <c>googleWebClientId</c>, iOS는 <c>googleIosClientId</c>).
        /// </summary>
        /// <remarks>
        /// 인스펙터에 Web Client ID를 저장해 두고, 게임 코드에서는 인자 없이 호출할 때 쓰는 오버로드입니다.
        /// </remarks>
        public static async Task<SupabaseResult<SupabaseSession>> SignInWithGoogleAsync()
        {
            var ready = await EnsureGoogleNativeReadyAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<SupabaseSession>.Fail(ready.ErrorCode);

            // 계정 선택 창을 띄우기 전에 걸러야 한다. 띄운 뒤 실패시키면 유저가 고른 계정이 버려진다.
            if (IsAnonymousSession(_currentSession))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequiresLink);

            var loginResult = await RequestNativeGoogleLoginAsync(ready.Data);
            if (!loginResult.IsSuccess)
                return SupabaseResult<SupabaseSession>.Fail(loginResult.ErrorCode);

            if (string.IsNullOrWhiteSpace(loginResult.Data.IdToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.GoogleIdTokenEmpty);

            // TrySignInWithGoogleIdTokenAsync를 경유해 인터셉터(PlayNanoo 브릿지 등)를 지원합니다.
            var idToken = loginResult.Data.IdToken.Trim();
            var ok = await TrySignInWithGoogleIdTokenAsync(idToken);
            return ok
                ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? "google_signin_failed", ok.BanInfo);
        }

        /// <summary>
        /// 현재 익명 세션에 Google identity를 연동합니다(네이티브 Google 로그인 사용).
        /// </summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkGoogleToGuestAsync()
        {
            var ready = await EnsureGoogleNativeReadyAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<SupabaseSession>.Fail(ready.ErrorCode);

            var loginResult = await RequestNativeGoogleLoginAsync(ready.Data);
            if (!loginResult.IsSuccess)
                return SupabaseResult<SupabaseSession>.Fail(loginResult.ErrorCode);

            var google = loginResult.Data;
            var ok = await TryLinkGoogleToGuestWithIdTokenAsync(google.IdToken, google.AccessToken);
            return ok
                ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? SupabaseErrorCode.GoogleLinkFailed, ok.BanInfo);
        }

        /// <summary>현재 세션(익명 여부 무관)에 Google identity를 추가 연동합니다(네이티브 Google 로그인 사용).</summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkGoogleNativeAsync()
        {
            var ready = await EnsureGoogleNativeReadyAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<SupabaseSession>.Fail(ready.ErrorCode);

            var loginResult = await RequestNativeGoogleLoginAsync(ready.Data);
            if (!loginResult.IsSuccess)
                return SupabaseResult<SupabaseSession>.Fail(loginResult.ErrorCode);

            var google = loginResult.Data;
            var ok = await TryLinkGoogleWithIdTokenAsync(google.IdToken, google.AccessToken);
            return ok
                ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? "google_link_failed", ok.BanInfo);
        }

        /// <summary><see cref="SignInWithGoogleAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TrySignInWithGoogleAsync()
        {
            var r = await SignInWithGoogleAsync();
            return LogAndReturn(ApiLogTags.AuthGoogleSettings, r);
        }

        /// <summary><see cref="SignInWithGoogleIdTokenAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TrySignInWithGoogleIdTokenAsync(string idToken)
        {
            if (_interceptSignInWithGoogleIdToken != null)
                return await _interceptSignInWithGoogleIdToken(idToken, async () => {
                    var r = await SignInWithGoogleIdTokenAsync(idToken);
                    return LogAndReturn(ApiLogTags.AuthGoogleIdToken, r);
                });
            var r2 = await SignInWithGoogleIdTokenAsync(idToken);
            return LogAndReturn(ApiLogTags.AuthGoogleIdToken, r2);
        }

        /// <summary><see cref="LinkGoogleToGuestAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryLinkGoogleToGuestAsync()
        {
            var r = await LinkGoogleToGuestAsync();
            return LogAndReturn(ApiLogTags.AuthGoogleSettings, r);
        }

        /// <summary><see cref="LinkGoogleToGuestWithIdTokenAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryLinkGoogleToGuestWithIdTokenAsync(
            string idToken,
            string googleAccessToken = null)
        {
            if (_interceptLinkGoogleToGuestWithIdToken != null)
                return await _interceptLinkGoogleToGuestWithIdToken(idToken, async () => {
                    var r = await LinkGoogleToGuestWithIdTokenAsync(idToken, googleAccessToken);
                    return LogAndReturn(ApiLogTags.AuthGoogleIdToken, r);
                });
            var r2 = await LinkGoogleToGuestWithIdTokenAsync(idToken, googleAccessToken);
            return LogAndReturn(ApiLogTags.AuthGoogleIdToken, r2);
        }

        /// <summary><see cref="LinkGoogleWithIdTokenAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryLinkGoogleWithIdTokenAsync(
            string idToken,
            string googleAccessToken = null)
        {
            if (_interceptLinkGoogleWithIdToken != null)
                return await _interceptLinkGoogleWithIdToken(idToken, async () => {
                    var r = await LinkGoogleWithIdTokenAsync(idToken, googleAccessToken);
                    return LogAndReturn(ApiLogTags.AuthGoogleIdToken, r);
                });
            var r2 = await LinkGoogleWithIdTokenAsync(idToken, googleAccessToken);
            return LogAndReturn(ApiLogTags.AuthGoogleIdToken, r2);
        }

        /// <summary><see cref="LinkGoogleNativeAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryLinkGoogleNativeAsync()
        {
            var r = await LinkGoogleNativeAsync();
            return LogAndReturn(ApiLogTags.AuthGoogleSettings, r);
        }

        /// <summary>
        /// 현재 계정에서 지정 provider 연동을 해제합니다. 해제 성공 시 세션을 갱신해 <see cref="IsLinkedWithGoogle"/>/<see cref="IsLinkedWithApple"/>에 반영합니다.
        /// 마지막 남은 연동은 해제할 수 없습니다(GoTrue 제약).
        /// </summary>
        public static async Task<SupabaseResult<bool>> UnlinkProviderAsync(string provider)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            var s = _currentSession;
            if (s == null || string.IsNullOrWhiteSpace(s.AccessToken))
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotSignedIn);

            var r = await Auth.UnlinkIdentityByProviderAsync(s.AccessToken, provider);
            if (r == null || !r.IsSuccess)
                return SupabaseResult<bool>.Fail(r?.ErrorCode ?? SupabaseErrorCode.UnlinkFailed);

            // identity 변경을 세션(linked_providers)에 반영하기 위해 갱신합니다.
            if (!string.IsNullOrWhiteSpace(s.RefreshToken))
            {
                var refreshed = await Auth.RefreshSessionAsync(s.RefreshToken);
                if (refreshed != null && refreshed.IsSuccess && refreshed.Data != null)
                {
                    SetSession(refreshed.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
                    SaveSessionToStorage();
                }
            }

            return SupabaseResult<bool>.Success(true);
        }

        /// <summary>
        /// 현재 계정에서 Google 연동을 해제합니다.
        /// 해제 성공 시 네이티브 Google credential 상태도 정리해, 다음 Google 연동 때 계정 선택창이 다시 뜨도록 합니다.
        /// </summary>
        public static async Task<SupabaseResult<bool>> UnlinkGoogleAsync()
        {
            var r = await UnlinkProviderAsync("google");
            if (r != null && r.IsSuccess)
            {
                // 다음 Google 연동 시 계정 선택창이 다시 나타나도록 네이티브 credential 상태를 정리합니다(베스트 에포트).
                // Android·iOS 외 플랫폼에서는 네이티브 상태가 없어 실패할 수 있으나, 해제 자체는 이미 성공이므로 무시합니다.
                _ = await SignOutFromGoogleAsync();
            }
            return r;
        }

        /// <summary>현재 계정에서 Apple 연동을 해제합니다. 해제에 성공하면 보관한 애플 토큰으로 애플 쪽 연결도 끊습니다.</summary>
        public static async Task<SupabaseResult<bool>> UnlinkAppleAsync()
        {
            var r = await UnlinkProviderAsync("apple");
            // 토큰을 남겨 두면, 이 애플 ID 가 나중에 다른 계정에 연동된 뒤 이 계정이 탈퇴할 때 그 토큰으로 철회해
            // 다른 계정의 애플 연결까지 끊는다.
            if (r.IsSuccess)
                await TryRevokeAppleTokenAsync("보관한 토큰이 이 계정에 남습니다");
            return r;
        }

        /// <summary><see cref="UnlinkGoogleAsync"/>를 값 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryUnlinkGoogleAsync()
        {
            var r = await UnlinkGoogleAsync();
            return LogAndReturn(ApiLogTags.AuthGoogleUnlink, r);
        }

        /// <summary><see cref="UnlinkAppleAsync"/>를 값 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryUnlinkAppleAsync()
        {
            var r = await UnlinkAppleAsync();
            return LogAndReturn(ApiLogTags.AuthAppleUnlink, r);
        }

        /// <summary>
        /// Apple ID 토큰 문자열로 Supabase에 로그인하고 SDK 세션을 맞춥니다.
        /// 익명(게스트) 세션에서는 자동 연동을 수행하지 않습니다. 연동은 <see cref="LinkAppleToGuestWithIdTokenAsync"/>를 사용하세요.
        /// </summary>
        public static async Task<SupabaseResult<SupabaseSession>> SignInWithAppleIdTokenAsync(
            string idToken,
            string rawNonce = null,
            string authorizationCode = null)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (IsAnonymousSession(_currentSession))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequiresLink);

            var result = await Auth.SignInWithAppleIdTokenAsync(idToken, rawNonce);
            if (result.IsSuccess && result.Data != null)
            {
                SetSession(result.Data, SupabaseSessionChangeKind.NewSignIn);
                SaveSessionToStorage();

                // 탈퇴 게이트보다 먼저 — 게이트가 계정을 지우거나 세션을 정리하면 그 뒤로는 보관할 수 없다.
                await StoreAppleAuthorizationCodeAsync(authorizationCode);

                RememberLastSignInMethod(SignInMethodKind.Apple);
                // 구글 쪽과 같다 — 유예 지난 계정을 지운 뒤 같은 토큰으로 새 계정을 만든다. 이 로그인 안에서만 쓴다.
                _recreateAppleIdToken = idToken;
                _recreateAppleRawNonce = rawNonce;
                try
                {
                    var gated = await RunPostSignInStepsAsync(SignInMethodKind.Apple);
                    if (gated != null)
                        return gated;
                }
                finally
                {
                    _recreateAppleIdToken = null;
                    _recreateAppleRawNonce = null;
                }
            }

            return await WithBanInfoAsync(result, "apple", idToken, rawNonce);
        }

        /// <summary>현재 익명 세션에 Apple identity를 연동합니다(ID 토큰 직접 전달).</summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkAppleToGuestWithIdTokenAsync(
            string idToken,
            string rawNonce = null,
            string authorizationCode = null)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (string.IsNullOrWhiteSpace(idToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleIdTokenEmpty);

            var s = _currentSession;
            if (!IsAnonymousSession(s))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequired);

            if (string.IsNullOrWhiteSpace(s.AccessToken) || string.IsNullOrWhiteSpace(s.RefreshToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousSessionTokenMissing);

            return await PerformLinkAppleAsync(s, idToken, rawNonce, authorizationCode, deleteAnonymousRecovery: true);
        }

        /// <summary>현재 세션(익명 여부 무관)에 Apple identity를 추가 연동합니다(ID 토큰 직접 전달).</summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkAppleWithIdTokenAsync(
            string idToken,
            string rawNonce = null,
            string authorizationCode = null)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (string.IsNullOrWhiteSpace(idToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleIdTokenEmpty);

            var s = _currentSession;
            if (s == null || string.IsNullOrWhiteSpace(s.AccessToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.SessionRequired);

            return await PerformLinkAppleAsync(s, idToken, rawNonce, authorizationCode, deleteAnonymousRecovery: false);
        }

        /// <summary>Apple identity 연동 공통 처리. 연동 성공 후 세션 저장·탈퇴 가드·프로필 보장까지 수행합니다.</summary>
        /// <param name="session">연동 대상 세션. AccessToken이 유효해야 합니다(검증은 호출자 책임).</param>
        /// <param name="idToken">Apple ID 토큰. 앞뒤 공백은 내부에서 제거합니다.</param>
        /// <param name="rawNonce">토큰 발급 시 사용한 raw nonce. nonce 없이 발급된 토큰이면 null.</param>
        /// <param name="authorizationCode">Sign in with Apple 일회용 인증 코드. 탈퇴 때 애플 연결을 끊는 데 쓴다. 없으면 null.</param>
        /// <param name="deleteAnonymousRecovery">true면 연동 성공 후 이 기기의 익명 복구 토큰을 삭제합니다. 익명→Apple 연동 경로에서만 true.</param>
        private static async Task<SupabaseResult<SupabaseSession>> PerformLinkAppleAsync(
            SupabaseSession session,
            string idToken,
            string rawNonce,
            string authorizationCode,
            bool deleteAnonymousRecovery)
        {
            var linked = await Auth.LinkIdentityWithIdTokenAsync(session.AccessToken, "apple", idToken.Trim(), rawNonce, null);
            return await FinishLinkAppleAsync(session, linked, authorizationCode, deleteAnonymousRecovery);
        }

        /// <summary>Apple 연동 요청의 결과로 세션을 바꾸고 뒤처리(애플 토큰 보관·익명 복구 정리·탈퇴 게이트·프로필)를 한다.</summary>
        private static async Task<SupabaseResult<SupabaseSession>> FinishLinkAppleAsync(
            SupabaseSession session,
            SupabaseResult<SupabaseSession> linked,
            string authorizationCode,
            bool deleteAnonymousRecovery)
        {
            if (linked == null || !linked.IsSuccess || linked.Data == null)
                return await LinkFailedAsync(session, linked?.ErrorCode ?? SupabaseErrorCode.AppleLinkFailed);

            if (linked.Data.User == null || linked.Data.User.IsAnonymous)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleLinkNotCleared);

            SetSession(linked.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
            SaveSessionToStorage();

            // 탈퇴 게이트보다 먼저 — 게이트가 계정을 지우거나 세션을 정리하면 그 뒤로는 보관할 수 없다.
            await StoreAppleAuthorizationCodeAsync(authorizationCode);

            RememberLastSignInMethod(SignInMethodKind.Apple);
            if (deleteAnonymousRecovery)
                await TryDeleteAnonymousRecoveryForCurrentDeviceAsync();
            var gated = await RunPostSignInStepsAsync(SignInMethodKind.Apple);
            if (gated != null)
                return gated;

            return SupabaseResult<SupabaseSession>.Success(_currentSession);
        }

        /// <summary><see cref="SignInWithAppleIdTokenAsync"/>를 bool 기반으로 호출합니다.</summary>
        /// <param name="idToken">Sign in with Apple 이 준 identityToken.</param>
        /// <param name="rawNonce">요청에 해시해 넣은 nonce 의 원래 값. 안 썼으면 null.</param>
        /// <param name="authorizationCode">
        /// Sign in with Apple 이 함께 준 일회용 인증 코드. 넘기면 탈퇴할 때 SDK 가 애플 연결을 끊습니다(애플 심사 기준).
        /// 외부 애플 로그인 플러그인을 쓴다면 그 플러그인이 주는 값을 넘기세요.
        /// </param>
        public static async Task<SupabaseResult> TrySignInWithAppleIdTokenAsync(
            string idToken,
            string rawNonce = null,
            string authorizationCode = null)
        {
            if (_interceptSignInWithAppleIdToken != null)
                return await _interceptSignInWithAppleIdToken(idToken, async () => {
                    var r = await SignInWithAppleIdTokenAsync(idToken, rawNonce, authorizationCode);
                    return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
                });
            var r2 = await SignInWithAppleIdTokenAsync(idToken, rawNonce, authorizationCode);
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r2);
        }

        /// <summary><see cref="LinkAppleToGuestWithIdTokenAsync"/>를 bool 기반으로 호출합니다.</summary>
        /// <param name="idToken">Sign in with Apple 이 준 identityToken.</param>
        /// <param name="rawNonce">요청에 해시해 넣은 nonce 의 원래 값. 안 썼으면 null.</param>
        /// <param name="authorizationCode"><inheritdoc cref="TrySignInWithAppleIdTokenAsync" path="/param[@name='authorizationCode']"/></param>
        public static async Task<SupabaseResult> TryLinkAppleToGuestWithIdTokenAsync(
            string idToken,
            string rawNonce = null,
            string authorizationCode = null)
        {
            if (_interceptLinkAppleToGuestWithIdToken != null)
                return await _interceptLinkAppleToGuestWithIdToken(idToken, async () => {
                    var r = await LinkAppleToGuestWithIdTokenAsync(idToken, rawNonce, authorizationCode);
                    return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
                });
            var r2 = await LinkAppleToGuestWithIdTokenAsync(idToken, rawNonce, authorizationCode);
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r2);
        }

        /// <summary><see cref="LinkAppleWithIdTokenAsync"/>를 bool 기반으로 호출합니다.</summary>
        /// <param name="idToken">Sign in with Apple 이 준 identityToken.</param>
        /// <param name="rawNonce">요청에 해시해 넣은 nonce 의 원래 값. 안 썼으면 null.</param>
        /// <param name="authorizationCode"><inheritdoc cref="TrySignInWithAppleIdTokenAsync" path="/param[@name='authorizationCode']"/></param>
        public static async Task<SupabaseResult> TryLinkAppleWithIdTokenAsync(
            string idToken,
            string rawNonce = null,
            string authorizationCode = null)
        {
            if (_interceptLinkAppleWithIdToken != null)
                return await _interceptLinkAppleWithIdToken(idToken, async () => {
                    var r = await LinkAppleWithIdTokenAsync(idToken, rawNonce, authorizationCode);
                    return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
                });
            var r2 = await LinkAppleWithIdTokenAsync(idToken, rawNonce, authorizationCode);
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r2);
        }

        /// <summary>
        /// 애플 로그인 코드를 서버(<c>apple-token</c>)에 보내 철회용 토큰으로 바꿔 두게 합니다. 탈퇴 때 애플 연결을
        /// 끊으려면(애플 심사 기준) 이 토큰이 있어야 합니다. 코드는 5분만 유효해 로그인 직후에 보낸다.
        /// </summary>
        /// <remarks>
        /// 세션이 생긴 직후, 탈퇴 게이트보다 먼저 기다려 부른다. 유예 중 재로그인은 게이트가 세션을 정리하고,
        /// 유예가 끝난 계정은 게이트가 지운다 — 그 뒤에 보내면 보관할 수 없고, 그 로그인이 애플에 다시 만든
        /// 연결이 삭제 뒤에도 남는다. 애플 서버 왕복만큼 애플 로그인이 늦어지는 것은 감수한다.
        /// 실패해도 로그인은 막지 않고 경고로 남긴다: 그 계정은 탈퇴해도 애플 연결이 남는다.
        /// </remarks>
        private static async Task StoreAppleAuthorizationCodeAsync(string authorizationCode)
        {
            if (string.IsNullOrWhiteSpace(authorizationCode))
                return;

            try
            {
                var req = new AppleAuthTokenRequest
                {
                    action = "store",
                    authorization_code = authorizationCode.Trim(),
                    client_id = Application.identifier,
                };
                var r = await Functions.InvokeAsync<AppleAuthTokenResponse>(_appleTokenFunctionName, req, requireAuth: true);
                if (r == null || !r.IsSuccess || r.Data == null || !r.Data.ok)
                    Debug.LogWarning($"[Supabase.Auth.AppleToken] 애플 연결 해제용 토큰을 보관하지 못했습니다 — 이 계정은 탈퇴해도 애플 연결이 남습니다: {r?.Data?.reason ?? r?.ErrorCode ?? "unknown"}");
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[Supabase.Auth.AppleToken] 애플 연결 해제용 토큰 보관 중 예외: {e.Message}");
            }
        }

        /// <summary>
        /// 서버에 보관한 애플 토큰으로 Sign in with Apple 연결을 끊습니다(애플 심사 기준 — 계정 삭제 시 철회).
        /// 탈퇴 신청 직후 부릅니다. 실패해도 탈퇴는 진행하고, 계정 최종 삭제 때(<c>withdrawal-sweep</c> 자정 정리 또는 그 전 재로그인의 <c>withdrawal-guard</c>) 한 번 더 시도합니다.
        /// </summary>
        /// <param name="onFailure">실패 경고에 덧붙일 다음 조치 안내.</param>
        private static async Task TryRevokeAppleTokenAsync(string onFailure)
        {
            try
            {
                var req = new AppleAuthTokenRequest { action = "revoke" };
                var r = await Functions.InvokeAsync<AppleAuthTokenResponse>(_appleTokenFunctionName, req, requireAuth: true);
                if (r == null || !r.IsSuccess || r.Data == null || !r.Data.ok)
                    Debug.LogWarning($"[Supabase.Auth.AppleToken] 애플 연결을 끊지 못했습니다 — {onFailure}: {r?.Data?.reason ?? r?.ErrorCode ?? "unknown"}");
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[Supabase.Auth.AppleToken] 애플 연결 해제 중 예외: {e.Message}");
            }
        }

        // Apple 네이티브 로그인 (iOS Sign in with Apple)

        /// <summary>
        /// iOS 네이티브 Sign in with Apple로 ID 토큰을 받아 Supabase에 로그인합니다.
        /// 익명(게스트) 세션에서는 자동 연동을 수행하지 않습니다. 연동은 <see cref="LinkAppleToGuestAsync"/>를 사용하세요.
        /// </summary>
        public static async Task<SupabaseResult<SupabaseSession>> SignInWithAppleAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (IsAnonymousSession(_currentSession))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequiresLink);

            var rawNonce = GenerateRawNonce();
            var login = await RequestAppleLoginResultAsync(rawNonce);
            if (login == null || !login.IsSuccess || login.Data == null)
                return SupabaseResult<SupabaseSession>.Fail(login?.ErrorCode ?? "apple_signin_failed");

            if (string.IsNullOrWhiteSpace(login.Data.IdToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleIdTokenEmpty);

            var ok = await TrySignInWithAppleIdTokenAsync(login.Data.IdToken.Trim(), rawNonce, login.Data.AuthorizationCode);
            return ok
                ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? "apple_signin_failed", ok.BanInfo);
        }

        /// <summary>현재 익명 세션에 Apple identity를 연동합니다(iOS 네이티브 Sign in with Apple, Android 브라우저 또는 플레이나누 창).</summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkAppleToGuestAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

#if UNITY_ANDROID && !UNITY_EDITOR
            return await LinkAppleAndroidAsync(toGuest: true);
#else

            var rawNonce = GenerateRawNonce();
            var login = await RequestAppleLoginResultAsync(rawNonce);
            if (login == null || !login.IsSuccess || login.Data == null)
                return SupabaseResult<SupabaseSession>.Fail(login?.ErrorCode ?? "apple_signin_failed");

            if (string.IsNullOrWhiteSpace(login.Data.IdToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleIdTokenEmpty);

            var ok = await TryLinkAppleToGuestWithIdTokenAsync(login.Data.IdToken.Trim(), rawNonce, login.Data.AuthorizationCode);
            return ok
                ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? SupabaseErrorCode.AppleLinkFailed, ok.BanInfo);
#endif
        }

        /// <summary>현재 세션(익명 여부 무관)에 Apple identity를 추가 연동합니다(iOS 네이티브 Sign in with Apple, Android 브라우저 또는 플레이나누 창).</summary>
        public static async Task<SupabaseResult<SupabaseSession>> LinkAppleNativeAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

#if UNITY_ANDROID && !UNITY_EDITOR
            return await LinkAppleAndroidAsync(toGuest: false);
#else

            var rawNonce = GenerateRawNonce();
            var login = await RequestAppleLoginResultAsync(rawNonce);
            if (login == null || !login.IsSuccess || login.Data == null)
                return SupabaseResult<SupabaseSession>.Fail(login?.ErrorCode ?? "apple_signin_failed");

            if (string.IsNullOrWhiteSpace(login.Data.IdToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleIdTokenEmpty);

            var ok = await TryLinkAppleWithIdTokenAsync(login.Data.IdToken.Trim(), rawNonce, login.Data.AuthorizationCode);
            return ok
                ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? SupabaseErrorCode.AppleLinkFailed, ok.BanInfo);
#endif
        }

#if UNITY_ANDROID && !UNITY_EDITOR
        /// <summary>
        /// Android 애플 연동. 플레이나누 창이 등록돼 있으면 그 창으로 받은 토큰으로(나누도 함께 연동되게),
        /// 아니면 브라우저로 Supabase 연동 주소를 열어 돌아온 code 를 같은 계정의 세션으로 바꾼다.
        /// 브라우저 경로는 애플 인증 코드가 앱에 오지 않아 탈퇴 때 애플 연결을 끊지 못한다(로그인과 같다).
        /// </summary>
        private static async Task<SupabaseResult<SupabaseSession>> LinkAppleAndroidAsync(bool toGuest)
        {
            var s = _currentSession;
            if (toGuest)
            {
                if (!IsAnonymousSession(s))
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousRequired);
                if (string.IsNullOrWhiteSpace(s.AccessToken) || string.IsNullOrWhiteSpace(s.RefreshToken))
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AnonymousSessionTokenMissing);
            }
            else if (s == null || string.IsNullOrWhiteSpace(s.AccessToken))
            {
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.SessionRequired);
            }

            if (_nanooAppleAndroidIdToken != null)
            {
                SupabaseResult<string> token;
                try
                {
                    token = await _nanooAppleAndroidIdToken();
                }
                catch (Exception e)
                {
                    Debug.LogException(e);
                    return SupabaseResult<SupabaseSession>.Fail("apple_token_provider_exception");
                }
                if (token == null || !token.IsSuccess || string.IsNullOrWhiteSpace(token.Data))
                    return SupabaseResult<SupabaseSession>.Fail(
                        token != null && !token.IsSuccess && !string.IsNullOrEmpty(token.ErrorCode) ? token.ErrorCode : SupabaseErrorCode.AppleIdTokenEmpty);

                var ok = toGuest
                    ? await TryLinkAppleToGuestWithIdTokenAsync(token.Data.Trim())
                    : await TryLinkAppleWithIdTokenAsync(token.Data.Trim());
                return ok
                    ? SupabaseResult<SupabaseSession>.Success(_currentSession)
                    : SupabaseResult<SupabaseSession>.Fail(ok.ErrorCode ?? SupabaseErrorCode.AppleLinkFailed, ok.BanInfo);
            }

            var redirect = await AppleWebLogin.OpenLinkAsync(Application.identifier, AppleAndroidRedirectHost, s.AccessToken);
            if (!redirect.IsSuccess)
                return await LinkFailedAsync(s, redirect.ErrorCode);

            var linked = await ExchangeOAuthRedirectAsync(redirect.Data.Url, redirect.Data.CodeVerifier);
            // 브라우저에서 다른 계정 창이 섞여도 이 계정이 바뀌면 안 된다 — 돌아온 세션이 같은 사람인지 본다.
            if (linked.IsSuccess && linked.Data?.User?.Id != s.User?.Id)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AppleLinkFailed);

            return await FinishLinkAppleAsync(s, linked, null, deleteAnonymousRecovery: toGuest);
        }
#endif

        /// <summary>
        /// 플랫폼에 맞는 Apple 로그인을 자동으로 수행합니다.
        /// iOS는 네이티브 Sign in with Apple, Android는 브라우저 기반 OAuth(설정의 딥링크 스킴 사용)로 분기합니다.
        /// PlayNANOO 병행 중인 Android는 PlayNANOO 웹뷰로 토큰을 받아 ID 토큰 로그인으로 이어집니다.
        /// </summary>
        public static async Task<SupabaseResult> TrySignInWithAppleAsync()
        {
#if UNITY_IOS && !UNITY_EDITOR
            var r = await SignInWithAppleAsync();
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
#elif UNITY_ANDROID && !UNITY_EDITOR
            if (_nanooAppleAndroidIdToken != null)
                return await TrySignInWithNanooAppleAndroidAsync();

            // 딥링크 스킴은 앱 패키지 이름을 그대로 사용합니다(전역 고유 → 충돌 없음). 매니페스트도 같은 값으로 자동 주입됩니다.
            return await AppleWebLogin.TrySignInAsync(Application.identifier, AppleAndroidRedirectHost);
#else
            await Task.CompletedTask;
            LogApiResult(ApiLogTags.AuthAppleIdToken, false, SupabaseErrorCode.AppleSignInUnsupportedPlatform);
            return SupabaseResult.Fail(SupabaseErrorCode.AppleSignInUnsupportedPlatform);
#endif
        }

        // 토큰을 받아 로그인(나누 포함)이 도는 동안만 켠다. 창 단계는 막지 않는다 — 닫힘을 놓친 창을 새로 여는 건 런타임이 정한다.
        private static bool _nanooAppleSignInRunning;

        /// <summary>PlayNANOO 웹뷰로 받은 Apple ID 토큰으로 로그인합니다(Android 전용 경로).</summary>
        private static async Task<SupabaseResult> TrySignInWithNanooAppleAndroidAsync()
        {
            // 창을 띄우기 전에 거른다. 띄운 뒤 거절하면 유저가 마친 애플 로그인이 버려진다.
            if (!await EnsureInitializedAsync())
                return FailApple(SupabaseErrorCode.NotInitialized);
            if (IsAnonymousSession(_currentSession))
                return FailApple(SupabaseErrorCode.AnonymousRequiresLink);
            // 로그인 중 재호출이 새 창을 열면 로그인이 두 번 겹쳐 세션·나누 동기화가 두 번 돈다.
            if (_nanooAppleSignInRunning)
                return FailApple(SupabaseErrorCode.OAuthLoginInProgress);

            SupabaseResult<string> token;
            try
            {
                token = await _nanooAppleAndroidIdToken();
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                return FailApple("apple_token_provider_exception");
            }

            if (token == null || !token.IsSuccess || string.IsNullOrWhiteSpace(token.Data))
            {
                var reason = token != null && !token.IsSuccess && !string.IsNullOrEmpty(token.ErrorCode)
                    ? token.ErrorCode
                    : SupabaseErrorCode.AppleIdTokenEmpty;
                return FailApple(reason);
            }

            // 창이 닫힌 뒤 토큰이 오기까지의 사이에 다른 호출이 먼저 로그인을 시작했을 수 있다.
            if (_nanooAppleSignInRunning)
                return FailApple(SupabaseErrorCode.OAuthLoginInProgress);

            _nanooAppleSignInRunning = true;
            try
            {
                return await TrySignInWithAppleIdTokenAsync(token.Data.Trim());
            }
            finally
            {
                _nanooAppleSignInRunning = false;
            }
        }

        /// <summary>애플 로그인 실패를 남기고 돌려준다. 취소처럼 플레이어 탓인 사유는 일반 로그로.</summary>
        internal static SupabaseResult FailApple(string reason)
        {
            LogApiResult(ApiLogTags.AuthAppleIdToken, false, reason, errorOnFail: !IsExpectedFailureReason(reason));
            return SupabaseResult.Fail(reason);
        }

        /// <summary>브라우저 기반 Apple 로그인 딥링크의 호스트(스킴은 앱 패키지 이름을 사용). 매니페스트 자동 주입·런타임이 공유합니다.</summary>
        public const string AppleAndroidRedirectHost = "login-callback";

        /// <summary><see cref="LinkAppleToGuestAsync"/>를 값 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryLinkAppleToGuestAsync()
        {
            var r = await LinkAppleToGuestAsync();
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
        }

        /// <summary><see cref="LinkAppleNativeAsync"/>를 값 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryLinkAppleNativeAsync()
        {
            var r = await LinkAppleNativeAsync();
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
        }

        /// <summary>iOS 네이티브 Sign in with Apple 창을 띄우고 결과를 기다립니다.</summary>
        /// <param name="rawNonce">해시 전 nonce. 내부에서 SHA256 후 요청에 사용하며, 반환된 ID 토큰 검증 시 같은 raw 값을 넘겨야 합니다.</param>
        private static async Task<SupabaseResult<AppleLoginResult>> RequestAppleLoginResultAsync(string rawNonce)
        {
            var bridge = EnsureAppleLoginBridge();
            var hashedNonce = Sha256Hex(rawNonce);

            var tcs = new TaskCompletionSource<SupabaseResult<AppleLoginResult>>(TaskCreationOptions.RunContinuationsAsynchronously);
            bridge.SignIn(
                hashedNonce,
                result => tcs.TrySetResult(result == null
                    ? SupabaseResult<AppleLoginResult>.Fail("apple_result_null")
                    : SupabaseResult<AppleLoginResult>.Success(result)),
                err =>
                {
                    // ASAuthorizationErrorCanceled = 1001 (사용자가 직접 취소)
                    var reason = err == "1001" ? SupabaseErrorCode.AppleSignInCancelled
                               : string.IsNullOrWhiteSpace(err) ? "apple_signin_failed"
                               : err;
                    tcs.TrySetResult(SupabaseResult<AppleLoginResult>.Fail(reason));
                });

            return await tcs.Task;
        }

        /// <summary>AppleLoginBridge가 씬에 없으면 생성합니다.</summary>
        private static AppleLoginBridge EnsureAppleLoginBridge()
        {
            var existing = UnityEngine.Object.FindFirstObjectByType<AppleLoginBridge>();
            if (existing != null)
                return existing;

            var go = new GameObject("TruesoftAppleLoginBridge");
            UnityEngine.Object.DontDestroyOnLoad(go);
            return go.AddComponent<AppleLoginBridge>();
        }

        /// <summary>Sign in with Apple용 raw nonce를 생성합니다(URL-safe 문자).</summary>
        private static string GenerateRawNonce(int length = 32)
        {
            const string charset = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._";
            var bytes = new byte[length];
            using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create())
                rng.GetBytes(bytes);

            var sb = new System.Text.StringBuilder(length);
            foreach (var b in bytes)
                sb.Append(charset[b % charset.Length]);
            return sb.ToString();
        }

        /// <summary>문자열의 SHA256을 소문자 16진 문자열로 반환합니다(Apple <c>request.nonce</c>용).</summary>
        private static string Sha256Hex(string input)
        {
            using var sha = System.Security.Cryptography.SHA256.Create();
            var hash = sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(input ?? string.Empty));
            var sb = new System.Text.StringBuilder(hash.Length * 2);
            foreach (var b in hash)
                sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        // 웹 OAuth 리다이렉트 (Android Apple 로그인 등)

        /// <summary>
        /// Supabase 호스팅 OAuth authorize URL을 PKCE 방식으로 만듭니다. 브라우저/Custom Tab으로 열면 됩니다.
        /// 로그인 완료 후 Supabase가 <paramref name="redirectTo"/>(앱 딥링크)로 일회용 <c>code</c>를 붙여 돌려보냅니다.
        /// </summary>
        /// <param name="codeChallenge">로그인을 시작하는 기기가 만든 원래 값의 SHA-256 해시(base64url). 필수.</param>
        public static string BuildOAuthAuthorizeUrl(string provider, string redirectTo, string codeChallenge)
        {
            var baseUrl = (_initializedProjectUrl ?? string.Empty).TrimEnd('/');
            return $"{baseUrl}/auth/v1/authorize"
                 + $"?provider={Uri.EscapeDataString(provider ?? string.Empty)}"
                 + $"&redirect_to={Uri.EscapeDataString(redirectTo ?? string.Empty)}"
                 + $"&code_challenge={Uri.EscapeDataString(codeChallenge ?? string.Empty)}"
                 + "&code_challenge_method=s256";
        }

        /// <summary>
        /// 웹 OAuth 리다이렉트(딥링크) URL의 일회용 <c>code</c>를 세션으로 바꿔 로그인을 완료하고 로그인 후처리(차단·탈퇴 게이트·프로필 보장)를 수행합니다.
        /// 주소에 실린 토큰은 받지 않는다 — 같은 딥링크 스킴은 다른 앱도 등록할 수 있어, 주소만 믿으면 남이 넣은 계정으로 로그인되거나 토큰이 새어 나간다.
        /// </summary>
        /// <param name="codeVerifier">로그인을 시작할 때 만든 원래 값. 이 기기에만 있어 가로챈 코드로는 세션을 못 받는다.</param>
        public static async Task<SupabaseResult<SupabaseSession>> CompleteOAuthRedirectAsync(string redirectUrl, string codeVerifier)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            var result = await ExchangeOAuthRedirectAsync(redirectUrl, codeVerifier);
            if (result.IsSuccess && result.Data != null)
            {
                SetSession(result.Data, SupabaseSessionChangeKind.NewSignIn);
                SaveSessionToStorage();

                var gated = await RunPostSignInStepsAsync(SignInMethodKind.Apple);
                if (gated != null)
                    return gated;
            }

            return result;
        }

        /// <summary>딥링크의 일회용 code 를 세션으로 바꾼다. 세션을 SDK 에 넣지는 않는다.</summary>
        private static async Task<SupabaseResult<SupabaseSession>> ExchangeOAuthRedirectAsync(string redirectUrl, string codeVerifier)
        {
            if (string.IsNullOrWhiteSpace(redirectUrl))
                return SupabaseResult<SupabaseSession>.Fail("oauth_redirect_url_empty");

            var values = ParseUrlParams(redirectUrl);
            if (values.TryGetValue("error", out var err) && !string.IsNullOrWhiteSpace(err))
            {
                // 이미 다른 계정에 연동된 애플 ID 는 error_code 로 온다 — 사유로 바꿔야 게임이 안내를 가른다.
                values.TryGetValue("error_code", out var code);
                if (code == "identity_already_exists")
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.IdentityAlreadyLinked);
                values.TryGetValue("error_description", out var desc);
                return SupabaseResult<SupabaseSession>.Fail(string.IsNullOrWhiteSpace(desc) ? err : desc);
            }

            if (!values.TryGetValue("code", out var authCode) || string.IsNullOrWhiteSpace(authCode))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.OAuthRefreshTokenMissing);

            return await Auth.ExchangeCodeForSessionAsync(authCode, codeVerifier);
        }

        /// <summary><see cref="CompleteOAuthRedirectAsync"/>를 값 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryCompleteOAuthRedirectAsync(string redirectUrl, string codeVerifier)
        {
            var r = await CompleteOAuthRedirectAsync(redirectUrl, codeVerifier);
            return LogAndReturn(ApiLogTags.AuthAppleIdToken, r);
        }

        /// <summary>URL의 fragment(<c>#</c>) 또는 query(<c>?</c>)에서 key=value 쌍을 파싱합니다.</summary>
        private static System.Collections.Generic.Dictionary<string, string> ParseUrlParams(string url)
        {
            var dict = new System.Collections.Generic.Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(url))
                return dict;

            var hash = url.IndexOf('#');
            var query = url.IndexOf('?');
            var start = hash >= 0 ? hash + 1 : (query >= 0 ? query + 1 : -1);
            if (start < 0 || start >= url.Length)
                return dict;

            foreach (var pair in url.Substring(start).Split('&'))
            {
                if (pair.Length == 0)
                    continue;
                var eq = pair.IndexOf('=');
                if (eq <= 0)
                    continue;
                var key = Uri.UnescapeDataString(pair.Substring(0, eq));
                var value = Uri.UnescapeDataString(pair.Substring(eq + 1));
                dict[key] = value;
            }
            return dict;
        }

        /// <summary><see cref="SignInAnonymouslyAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TrySignInAnonymouslyAsync()
        {
            if (_interceptSignInAnonymously != null)
                return await _interceptSignInAnonymously(async () => {
                    var r = await SignInAnonymouslyAsync();
                    return LogAndReturn(ApiLogTags.AuthAnonymous, r);
                });
            var r2 = await SignInAnonymouslyAsync();
            return LogAndReturn(ApiLogTags.AuthAnonymous, r2);
        }

        /// <summary>
        /// Google 앱 접근 권한을 revoke합니다. 계정 삭제 시 호출하세요.
        /// iOS는 이번 실행에서 로그인해 받은 토큰이 있을 때만 회수할 수 있고, 없으면 <c>GoogleRevokeNoToken</c>으로 실패합니다.
        /// </summary>
        public static async Task<SupabaseResult<bool>> RevokeGoogleAccessAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            var bridge = EnsureGoogleLoginBridge();
            var tcs = new TaskCompletionSource<SupabaseResult<bool>>(TaskCreationOptions.RunContinuationsAsynchronously);
            bridge.RevokeAccess(
                () => tcs.TrySetResult(SupabaseResult<bool>.Success(true)),
                err => tcs.TrySetResult(SupabaseResult<bool>.Fail(string.IsNullOrWhiteSpace(err) ? "google_revoke_failed" : err)));
            return await tcs.Task;
        }

        /// <inheritdoc cref="RevokeGoogleAccessAsync"/>
        public static async Task<SupabaseResult> TryRevokeGoogleAccessAsync()
        {
            var r = await RevokeGoogleAccessAsync();
            return LogAndReturn(ApiLogTags.AuthGoogleRevoke, r);
        }

        /// <summary><see cref="RefreshSessionAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TryRefreshSessionAsync(string refreshToken)
        {
            var r = await RefreshSessionAsync(refreshToken);
            return LogAndReturn(ApiLogTags.AuthRefreshSession, r);
        }

        /// <summary>
        /// <see cref="DataColumnAttribute"/> 기반 로드 결과에 <b>본인 행 존재 여부</b>(HTTP 200·빈 배열이면 <c>HasRow == false</c>)를 포함합니다.
        /// 인증/HTTP/파싱 실패는 <see cref="SupabaseResult{T}.IsSuccess"/>가 <c>false</c>입니다.
        /// </summary>
        public static async Task<SupabaseResult<DataColumnsLoadResult<T>>> LoadUserDataAttributedWithRowStateAsync<T>(
            bool includeUpdatedAt = true) where T : class, new()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<DataColumnsLoadResult<T>>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await UserSaves.LoadAttributedWithRowStateAsync<T>(includeUpdatedAt);
        }

        /// <summary>
        /// <see cref="LoadUserDataAttributedWithRowStateAsync{T}(bool)"/>의 Try 형태. 실패 시 <c>success == false</c>, <c>hasRow</c>는 의미 없음.
        /// </summary>
        public static async Task<(bool success, bool hasRow, T row)> TryLoadUserDataAttributedWithRowStateAsync<T>(
            T defaultWhenFailed = default,
            bool includeUpdatedAt = true) where T : class, new()
        {
            var r = await LoadUserDataAttributedWithRowStateAsync<T>(includeUpdatedAt);
            var ok = r != null && r.IsSuccess;
            LogApiResult(ApiLogTags.UserDataLoadAttributedRowState, ok, ok ? null : r?.ErrorCode, errorOnFail: !IsExpectedFailureReason(r?.ErrorCode));
            if (!ok)
            {
                var d = defaultWhenFailed ?? new T();
                return (false, false, d);
            }

            return (true, r.Data.HasRow, r.Data.Row);
        }

        /// <inheritdoc cref="PatchUserDataDiffAsync{T}(T, T, bool, bool, ICollection{string})"/>
        /// <returns>성공이면 <c>Data</c>가 실제로 보냈는지입니다(false = 변경이 없어 요청 안 함).</returns>
        public static async Task<SupabaseResult<bool>> TryPatchUserDataDiffAsync<T>(
            T previous,
            T current,
            bool ensureRow = true,
            bool setUpdatedAtIsoUtc = true,
            ICollection<string> sentColumns = null)
        {
            var r = await PatchUserDataDiffAsync(previous, current, ensureRow, setUpdatedAtIsoUtc, sentColumns);
            // 자동 저장이 쿨다운마다 부르는 길이라 성공·변경 없음은 남기지 않는다(콘솔이 저장 줄로 덮인다). 실패만 남긴다.
            // 성공은 1분 요약(UserSaveStaticSyncRegistry)으로 모아 본다.
            if (r != null && r.IsSuccess)
                return r;
            return LogAndReturnResult(ApiLogTags.UserDataPatchDiff, r);
        }

        /// <summary>저장 요약 로그를 모을지 정합니다. 끄면 세는 비용도 쓰지 않습니다.</summary>
        internal static bool ApiResultLogsEnabled => _enableApiResultLogs;

        /// <summary>1분치 저장 요약 한 줄을 남깁니다.</summary>
        internal static void LogUserSaveSummary(string message) =>
            LogApiResult(ApiLogTags.UserDataSaveSummary, true, message);

        /// <summary>본인 세이브 행을 삭제합니다. 테이블은 <typeparamref name="T"/>에서 해석합니다.</summary>
        public static async Task<SupabaseResult<bool>> DeleteUserDataAsync<T>()
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await UserSaves.DeleteMyRowAsync<T>();
        }

        /// <inheritdoc cref="DeleteUserDataAsync{T}()"/>
        public static async Task<SupabaseResult> TryDeleteUserDataAsync<T>()
        {
            var r = await DeleteUserDataAsync<T>();
            return LogAndReturn(ApiLogTags.UserDataDelete, r);
        }

        /// <summary>세이브 전송이 실패 상태로 들어가거나 벗어날 때. 게임 쪽 설명은 <see cref="Supabase.OnSaveStatusChanged"/>.</summary>
        public static event Action<SupabaseResult> OnSaveStatusChanged;

        internal static void RaiseSaveStatusChanged(SupabaseResult status) => OnSaveStatusChanged?.Invoke(status);

        /// <summary>
        /// 우선순위별 유저 세이브 쿨다운(초)을 전역으로 설정합니다.
        /// <see cref="SupabaseSettings"/>에서 읽은 값을 <see cref="Config.SupabaseRuntime"/>이 자동으로 적용합니다.
        /// </summary>
        public static void ConfigureUserSavePriorityCooldowns(float urgent, float normal, float lazy)
        {
            UserSaveStaticSyncRegistry.ConfigurePriorityCooldowns(urgent, normal, lazy);
        }

        /// <summary>생성된 정적 세이브 타입을 자동 동기화 레지스트리에 등록합니다.</summary>
        public static void RegisterUserSaveStaticSync(
            string key,
            Func<bool> hasDirty,
            Func<UserSaveSendCause?, Task<SupabaseResult>> flushAsync,
            Action resetLocalState = null,
            Func<float> getDirtyCooldown = null,
            Func<bool> hasFreshDirty = null)
        {
            UserSaveStaticSyncRegistry.Register(key, hasDirty, flushAsync, resetLocalState, getDirtyCooldown, hasFreshDirty);
        }

        /// <summary>정적 세이브에 변경이 생겼음을 알립니다(쿨타임 스케줄).</summary>
        public static void MarkUserSaveStaticDirty(string key)
        {
            UserSaveStaticSyncRegistry.MarkDirty(key);
        }

        /// <summary>특정 정적 세이브를 즉시 전송 시도합니다. 전송 중이면 완료 후 1회 재시도됩니다.</summary>
        public static bool RequestImmediateUserSaveStaticFlush(string key)
        {
            return UserSaveStaticSyncRegistry.RequestImmediateFlush(key);
        }

        /// <summary>특정 정적 세이브를 즉시 전송하고 완료까지 대기합니다. 전송 중이면 완료 후 1회까지 반영 대기하고, 전송이 실패하면 그 사유를 돌려줍니다.</summary>
        public static Task<SupabaseResult> TryFlushUserSaveImmediateAsync(string key, int timeoutMs = 5000)
        {
            return UserSaveStaticSyncRegistry.RequestImmediateFlushAsync(key, timeoutMs);
        }

        /// <summary>등록된 모든 정적 세이브에 즉시 전송을 요청합니다.</summary>
        public static void RequestImmediateUserSaveStaticFlushAll()
        {
            UserSaveStaticSyncRegistry.RequestImmediateFlushAll();
        }

        /// <summary>등록된 모든 정적 세이브를 즉시 전송하고 완료까지 대기합니다. 시간을 넘기거나 전송이 실패하면 false입니다.</summary>
        public static Task<bool> TrySaveAllAsync(int timeoutMs = 5000)
        {
            return UserSaveStaticSyncRegistry.RequestImmediateFlushAllAsync(timeoutMs);
        }

        /// <summary>정적 세이브 자동 동기화 타이머를 진행합니다. (보통 SupabaseRuntime.Update에서 호출)</summary>
        internal static void TickUserSaveAutoSync(float realtimeNow)
        {
            UserSaveStaticSyncRegistry.Tick(realtimeNow);
        }

        /// <summary><see cref="RestoreSessionAsync"/>를 result 로 호출합니다. 복원 단계가 정한 실패 사유는 그대로 넘깁니다.</summary>
        public static async Task<SupabaseResult> TryRestoreSessionAsync()
        {
            var restored = await RestoreSessionAsyncCore(allowRecreateOnDeletion: false);
            return ToRestoreFacadeResult(restored, SupabaseErrorCode.RestoreSessionFailed);
        }

        /// <summary>
        /// 앱 시작 자동 로그인 정책을 적용해 자동 로그인을 시도합니다.
        /// 로그아웃으로 자동 로그인이 차단되었거나, 저장된 이전 계정 정보(refresh token)가 없으면 아무 동작도 하지 않습니다.
        /// </summary>
        public static async Task<SupabaseResult> TryAutoLoginOnStartAsync()
        {
            if (IsAutoLoginBlocked() || HasStoredRefreshToken() == false)
                return SupabaseResult.Fail(SupabaseErrorCode.AutoLoginNoToken);

            var restored = await RestoreSessionAsyncCore(allowRecreateOnDeletion: false);
            return ToRestoreFacadeResult(restored, SupabaseErrorCode.AutoLoginFailed);
        }

        /// <summary>
        /// 복원 결과를 파사드 결과로 바꿉니다. 복원 단계(탈퇴 게이트 등)가 정한 사유는 그대로 넘기고,
        /// 토큰이 없거나 갱신에 실패해 사유가 없을 때만 <paramref name="fallbackCode"/> 를 씁니다.
        /// 예전엔 전부 fallback 하나로 뭉쳐 탈퇴 예약 안내(WithdrawalGateBlocked)를 자동 로그인에서 띄울 수 없었다.
        /// </summary>
        private static SupabaseResult ToRestoreFacadeResult(SupabaseResult<SupabaseSession> restored, string fallbackCode)
        {
            var ok = restored != null && restored.IsSuccess;
            var code = ok ? null
                : string.IsNullOrEmpty(restored?.ErrorCode) ? fallbackCode : restored.ErrorCode;
            LogApiResult(ApiLogTags.AuthRestoreSession, ok, code, errorOnFail: !IsExpectedFailureReason(code));
            return ok ? SupabaseResult.Ok : SupabaseResult.Fail(code, restored?.BanInfo);
        }

        /// <summary>
        /// 자동 로그인 성공 후 호출되는 후처리 훅입니다.
        /// <see cref="TrueBase.Unity.Config.SupabaseRuntime"/>가 자신의 인스턴스 훅(<c>OnAfterAutoLoginAsync</c>)을 등록합니다(서브클래스 확장점).
        /// </summary>
        internal static System.Func<bool, Task<bool>> AfterAutoLoginHook;

        /// <summary>
        /// 저장된 세션으로 자동 로그인 → 등록된 후처리 훅을 수행합니다. <b>UserSave 로드는 포함하지 않습니다</b>
        /// — 성공 후 <c>Supabase.LoadUserSaveAsync()</c>를 직접 호출하세요(수동 로그인과 동일한 2단계).
        /// 훅이 false를 반환하면 <c>after_auto_login_failed</c>로 실패 처리합니다.
        /// </summary>
        public static async Task<SupabaseResult> TryTriggerAutoLoginAsync()
        {
            var ok = await TryAutoLoginOnStartAsync();

            var hook = AfterAutoLoginHook;
            if (ok && hook != null)
                if (!await hook(ok))
                    ok = SupabaseResult.Fail(SupabaseErrorCode.AfterAutoLoginFailed);

            return ok;
        }

        /// <summary>
        /// Postgres RPC <c>ts_server_now</c>로 서버 시각(UTC)을 가져옵니다. 로그인 세션 없이 Publishable 키로 호출합니다.
        /// </summary>
        public static Task<SupabaseResult<DateTimeOffset>> GetServerNowAsync()
        {
            if (TryReadCachedServerNow(out var cached))
                return Task.FromResult(SupabaseResult<DateTimeOffset>.Success(cached));

            // 진행 중인 동기화가 있으면 그것을 함께 기다린다. 동기 조회가 시작한 요청이든
            // 다른 호출자가 시작한 요청이든 하나만 나가야 한다.
            if (_serverTimeSyncTask == null || _serverTimeSyncTask.IsCompleted)
                _serverTimeSyncTask = SyncServerTimeAsync();

            return _serverTimeSyncTask;
        }

        private static Task<SupabaseResult<DateTimeOffset>> _serverTimeSyncTask;

        /// <summary>서버에 실제로 물어 기준점을 갱신합니다. 중복 방지는 <see cref="GetServerNowAsync"/>가 합니다.</summary>
        private static async Task<SupabaseResult<DateTimeOffset>> SyncServerTimeAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<DateTimeOffset>.Fail(SupabaseErrorCode.NotInitialized);

            var svc = ServerTimeService;
            if (svc == null)
                return SupabaseResult<DateTimeOffset>.Fail(SupabaseErrorCode.NotInitialized);

            // 왕복 지연을 보정한다. 응답에 담긴 시각은 요청과 응답 사이 어딘가의 값이므로
            // 왕복의 절반을 더해 "응답을 받은 지금"에 해당하는 시각으로 맞춘다.
            var sentAt = _serverTimeClock.Elapsed;
            var r = await svc.GetServerNowAsync();
            var receivedAt = _serverTimeClock.Elapsed;

            if (!r.IsSuccess)
            {
                // 갱신에 실패해도 한 번이라도 맞춰 둔 값이 있으면 그걸로 답한다.
                // 기준점이 단조 시계라 오프라인에서도 계속 정확하다.
                if (TryReadCachedServerNow(out var stale, ignoreAge: true))
                    return SupabaseResult<DateTimeOffset>.Success(stale);

                return r;
            }

            var half = TimeSpan.FromTicks((receivedAt - sentAt).Ticks / 2);
            _serverTimeAnchor = r.Data + half;
            _serverTimeAnchorAt = receivedAt;
            _hasServerTimeAnchor = true;
            _serverTimeStale = false;

            return SupabaseResult<DateTimeOffset>.Success(_serverTimeAnchor);
        }

        /// <summary>
        /// 최소 판·점검 상태를 조회합니다. 로그인하지 않아도 됩니다. 로그인 중이면 점검 중 통과 계정인지도 반영합니다.
        /// 게임은 로그인 전에 불러 <see cref="SupabaseAppStatus.UpdateRequired"/> 면 업데이트 안내,
        /// <see cref="SupabaseAppStatus.InMaintenance"/> 면 점검 안내를 띄웁니다.
        /// </summary>
        /// <param name="language">점검 문구 언어. 비우면 기기 언어.</param>
        public static async Task<SupabaseResult<SupabaseAppStatus>> TryGetAppStatusAsync(string language = null)
        {
            const string tag = ApiLogTags.AppStatus;
            if (!await EnsureInitializedAsync() || _bootstrap?.AppStatusService == null)
                return LogAndReturnResult(tag, SupabaseResult<SupabaseAppStatus>.Fail(SupabaseErrorCode.NotInitialized));

            // 로그인 중이면 그 계정으로 묻는다(점검 중 통과 계정 판정). 토큰을 못 갱신하면 로그인 전처럼 묻는다.
            string token = null;
            if (IsLoggedIn && await RefreshIfNearExpiryAsync() == null)
                token = _currentSession?.AccessToken;

#if UNITY_ANDROID
            var defaultStoreUrl = "https://play.google.com/store/apps/details?id=" + Uri.EscapeDataString(UnityEngine.Application.identifier);
#else
            string defaultStoreUrl = null;
#endif
            var r = await _bootstrap.AppStatusService.GetAsync(token, AppPlatform, UnityEngine.Application.version, language, defaultStoreUrl);
            return LogAndReturnResult(tag, r);
        }

        /// <summary>최소 판을 정하는 플랫폼 이름(<c>android</c>·<c>ios</c>). 그 밖이면 null — 최소 판을 보지 않는다.</summary>
        internal static string AppPlatform =>
#if UNITY_ANDROID
            "android";
#elif UNITY_IOS
            "ios";
#else
            null;
#endif

        /// <summary><see cref="GetServerNowAsync"/>를 값 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult<DateTimeOffset>> TryGetServerNowAsync()
        {
            var r = await GetServerNowAsync();
            // 대개 네트워크 없이 기준점에서 계산해 돌려준다 — 성공까지 남기면 게임이 부를 때마다 줄이 쌓인다. 실패만 남긴다.
            if (r != null && r.IsSuccess)
                return r;
            return LogAndReturnResult(ApiLogTags.ServerTime, r);
        }

        /// <summary>
        /// 캐시된 기준점으로 서버 시각을 즉시 계산합니다. 네트워크를 타지 않아 <c>Update</c>에서 매 프레임 불러도 됩니다.
        /// 아직 맞추지 못했으면 기기 시계를 대신 주지 않고 <c>ServerTimeNotSynced</c>로 실패하며,
        /// 그때 백그라운드 동기화를 시작하므로 잠시 뒤부터 성공합니다.
        /// </summary>
        /// <remarks>매 프레임 호출되므로 로그를 남기지 않습니다. 실패가 반복되면 콘솔이 묻힙니다.</remarks>
        public static SupabaseResult<DateTimeOffset> GetServerNow()
        {
            if (TryReadCachedServerNow(out var now))
                return SupabaseResult<DateTimeOffset>.Success(now);

            // 중복 방지는 GetServerNowAsync 가 한다. 매 프레임 불러도 요청은 하나만 나간다.
            _ = GetServerNowAsync();
            return SupabaseResult<DateTimeOffset>.Fail(SupabaseErrorCode.ServerTimeNotSynced);
        }

        // ── 서버 시각 캐시 ────────────────────────────────────────────────────
        //
        // 기기 시계(DateTime.UtcNow)가 아니라 단조 시계(Stopwatch)를 기준으로 흐르게 한다.
        // 기기 시계를 기준으로 잡으면 유저가 시간을 바꾸는 순간 캐시가 그대로 어긋난다.

        private static readonly System.Diagnostics.Stopwatch _serverTimeClock = System.Diagnostics.Stopwatch.StartNew();
        private static DateTimeOffset _serverTimeAnchor;
        private static TimeSpan _serverTimeAnchorAt;
        private static bool _hasServerTimeAnchor;
        private static bool _serverTimeStale;

        /// <summary>이 시간이 지나면 다음 호출에서 서버에 다시 물어 오차 누적을 끊습니다.</summary>
        private const double ServerTimeCacheSeconds = 1800d;

        /// <param name="ignoreAge">갱신 실패 시 오래된 기준점이라도 쓰기 위한 우회.</param>
        private static bool TryReadCachedServerNow(out DateTimeOffset now, bool ignoreAge = false)
        {
            now = default;
            if (!_hasServerTimeAnchor)
                return false;

            var elapsed = _serverTimeClock.Elapsed - _serverTimeAnchorAt;
            if (!ignoreAge && (_serverTimeStale || elapsed.TotalSeconds > ServerTimeCacheSeconds))
                return false;

            now = _serverTimeAnchor + elapsed;
            return true;
        }

        /// <summary>프로젝트가 바뀌면 기준점을 버립니다. 같은 프로젝트 재초기화에서는 유지합니다.</summary>
        private static void ResetServerTimeCache()
        {
            _hasServerTimeAnchor = false;
            _serverTimeStale = false;
        }

        /// <summary>
        /// 앱이 백그라운드에서 돌아왔을 때 호출합니다. 플랫폼에 따라 절전 중 단조 시계가 멈춰
        /// 캐시된 시각이 실제보다 뒤처질 수 있으므로, 다음 호출에서 다시 맞추게 표시합니다.
        /// 기준점 자체는 버리지 않습니다 — 재동기화가 네트워크 오류로 실패하면 그 값으로 답해야 합니다.
        /// </summary>
        public static void InvalidateServerTimeCache()
        {
            if (_hasServerTimeAnchor)
                _serverTimeStale = true;
        }

        /// <summary><see cref="SupabaseResult{T}"/>를 성공/실패 로그로 남기고 <see cref="SupabaseResult"/>로 변환합니다(BanInfo 전달 포함).</summary>
        private static SupabaseResult LogAndReturn<T>(string logTag, SupabaseResult<T> result)
        {
            var ok = result != null && result.IsSuccess;
            LogApiResult(logTag, ok, ok ? null : result?.ErrorCode, errorOnFail: !IsExpectedFailureReason(result?.ErrorCode));
            return ok ? SupabaseResult.Ok
                      : SupabaseResult.Fail(result?.ErrorCode, result?.BanInfo);
        }

        /// <summary>결과를 성공/실패 로그로 남기고, 성공이면 <c>Data</c>를, 실패면 <paramref name="defaultValue"/>를 반환합니다.</summary>
        private static T LogAndReturnData<T>(string logTag, SupabaseResult<T> result, T defaultValue)
        {
            var ok = result != null && result.IsSuccess;
            LogApiResult(logTag, ok, ok ? null : result?.ErrorCode, errorOnFail: !IsExpectedFailureReason(result?.ErrorCode));
            return ok ? result.Data : defaultValue;
        }

        /// <summary>결과를 성공/실패 로그로 남기고, 그 결과(<see cref="SupabaseResult{T}"/>)를 값으로 벗기지 않고 그대로 반환합니다.</summary>
        private static SupabaseResult<T> LogAndReturnResult<T>(string logTag, SupabaseResult<T> result)
        {
            var ok = result != null && result.IsSuccess;
            LogApiResult(logTag, ok, ok ? null : result?.ErrorCode, errorOnFail: !IsExpectedFailureReason(result?.ErrorCode));
            return result ?? SupabaseResult<T>.Fail("null_result");
        }

        /// <summary>값 없는 결과(<see cref="SupabaseResult"/>)판 <see cref="LogAndReturnResult{T}"/>.</summary>
        private static SupabaseResult LogAndReturnResult(string logTag, SupabaseResult result)
        {
            var ok = result != null && result.IsSuccess;
            LogApiResult(logTag, ok, ok ? null : result?.ErrorCode, errorOnFail: !IsExpectedFailureReason(result?.ErrorCode));
            return result ?? SupabaseResult.Fail("null_result");
        }

        /// <summary>
        /// 코드 오류가 아니라 기대된 분기인지 판별합니다. 서버가 유저 입력이나 상태를 보고 정상적으로
        /// 거절한 경우가 여기 해당하며, <see cref="Debug.LogError"/> 대신 일반 로그로 남깁니다.
        /// 게임이 문구로 안내할 사유를 콘솔에 빨갛게 띄우면 진짜 오류가 묻힙니다.
        /// </summary>
        private static bool IsExpectedFailureReason(string errorCode)
        {
            switch (errorCode)
            {
                // 로그인 흐름의 정상 분기 — 유저가 취소했거나, 저장된 세션이 없거나, 연타로 중복 호출된 경우
                case SupabaseErrorCode.GoogleSignInCancelled:
                case SupabaseErrorCode.AppleSignInCancelled:
                case SupabaseErrorCode.OAuthLoginInProgress:
                case SupabaseErrorCode.RestoreSessionFailed:
                case SupabaseErrorCode.AutoLoginNoToken:
                case SupabaseErrorCode.AutoLoginFailed:

                // iOS에서 앱을 다시 켠 뒤라 회수할 Google 토큰이 없는 경우 — 플랫폼 한계라 게임이 고칠 것이 없다
                case SupabaseErrorCode.GoogleRevokeNoToken:

                // 유저 계정 상태 — 게임이 문구로 안내할 사유
                case SupabaseErrorCode.UserBanned:
                case SupabaseErrorCode.DuplicateLogin:
                case SupabaseErrorCode.Maintenance:
                case SupabaseErrorCode.UpdateRequired:
                case SupabaseErrorCode.CannotUnlinkLastIdentity:
                case SupabaseErrorCode.IdentityAlreadyLinked:

                // 유저가 입력한 닉네임이 거절된 경우
                case SupabaseErrorCode.NameTaken:
                case SupabaseErrorCode.NameForbidden:
                case SupabaseErrorCode.NameTooLong:

                // 보낼 변경분이 없어 건너뛴 경우 — 오류가 아니다
                case SupabaseErrorCode.UserSaveNoChanges:

                // 리더보드 — 기간이 끝났거나 아직 기록이 없는 경우
                case SupabaseErrorCode.LeaderboardEnded:
                case SupabaseErrorCode.LeaderboardScoreNotFound:

                // 서버 시각을 아직 한 번도 받지 못한 경우 — 다음 호출부터 성공한다
                case SupabaseErrorCode.ServerTimeNotSynced:

                // 우편 — 목록이 낡아 이미 없거나·받았거나·기간이 지난 우편을 건드린 경우
                case SupabaseErrorCode.MailNotFound:
                case SupabaseErrorCode.MailDeleted:
                case SupabaseErrorCode.MailExpired:
                case SupabaseErrorCode.AlreadyClaimed:
                case SupabaseErrorCode.CannotDeleteUnclaimed:
                case SupabaseErrorCode.ForbiddenServer:
                // 본인 우편 — 같은 키로 이미 보냄(한 번만 보내는 우편의 정상 분기)
                case SupabaseErrorCode.MailAlreadySent:

                // 탈퇴 라이프사이클 — 예약 게이트 차단·탈퇴 완료로 재로그인 필요
                case SupabaseErrorCode.WithdrawalGateBlocked:
                case SupabaseErrorCode.WithdrawalDeleted:

                // 채팅 — 유저가 입력·상태 때문에 거절당한 경우
                case SupabaseErrorCode.ChatMessageEmpty:
                case SupabaseErrorCode.ChatMessageTooLong:
                case SupabaseErrorCode.ChatTooFast:
                case SupabaseErrorCode.ChatMuted:
                case SupabaseErrorCode.ChatChannelInactive:

                // 쿠폰 — 코드가 틀렸거나 이미 썼거나 기한이 지난 경우
                case SupabaseErrorCode.CouponNotFound:
                case SupabaseErrorCode.CouponInactive:
                case SupabaseErrorCode.CouponExpired:
                case SupabaseErrorCode.CouponAlreadyUsed:
                case SupabaseErrorCode.CouponExhausted:

                // 매치 결과 — 상대가 다르게 신고했거나 상호 지목이 어긋난 경우. 부정 신고 시도일 수도 있지만
                // 정상적인 통신 유실로도 발생하므로 코드 오류로 취급하지 않는다.
                case SupabaseErrorCode.MatchResultMismatch:

                // 친구 — 유저 상태·레이스로 정상 발생(닉네임 오타, 이미 친구, 상대가 먼저 처리·취소한 경우 등)
                case SupabaseErrorCode.FriendNicknameEmpty:
                case SupabaseErrorCode.FriendNicknameNotFound:
                case SupabaseErrorCode.FriendSelfRequest:
                case SupabaseErrorCode.FriendAlreadyFriends:
                case SupabaseErrorCode.FriendRequestAlreadySent:
                case SupabaseErrorCode.FriendRequestNotFound:
                case SupabaseErrorCode.FriendRequestNotPending:
                case SupabaseErrorCode.FriendNotFound:
                case SupabaseErrorCode.FriendLimitReached:
                case SupabaseErrorCode.FriendTargetLimitReached:
                case SupabaseErrorCode.FriendPendingLimitReached:
                case SupabaseErrorCode.FriendRequestTooFast:

                // 차단·신고 — 상대나 내가 차단한 사이, 이미 신고함, 하루 한도, 탈퇴한 상대 등 플레이어 상태로 정상 발생.
                // 사유 목록·대상 계정·채팅 메시지 id 가 틀린 것은 게임이 넘기는 값이라 여기 넣지 않는다.
                case SupabaseErrorCode.PlayerNotFound:
                case SupabaseErrorCode.PlayerBlocked:
                case SupabaseErrorCode.BlockedByPlayer:
                case SupabaseErrorCode.PlayerBlockLimitReached:
                case SupabaseErrorCode.PlayerBlockNotFound:
                case SupabaseErrorCode.PlayerReportMemoTooLong:
                case SupabaseErrorCode.PlayerReportTooSoon:
                case SupabaseErrorCode.PlayerReportLimitReached:

                // 매치 로비 — 정원 초과·이미 시작/취소됨·응답할 초대가 없어짐 등 레이스로 정상 발생
                case SupabaseErrorCode.MatchLobbyInviteLimitReached:
                case SupabaseErrorCode.MatchLobbyInviteTooFast:
                case SupabaseErrorCode.MatchLobbyNotFound:
                case SupabaseErrorCode.MatchLobbyNotOpen:
                case SupabaseErrorCode.MatchLobbyFull:
                case SupabaseErrorCode.MatchLobbyInviteNotFound:
                case SupabaseErrorCode.MatchLobbyMemberNotFound:

                // 유저가 입력한 방 이름이 너무 긴 경우. 정원 값(MatchLobbyMaxMembersInvalid)은 게임이
                // 넘기는 값이라 여기 넣지 않는다 — 그건 고쳐야 할 코드 오류다.
                case SupabaseErrorCode.MatchLobbyNameTooLong:

                // 고객센터 — 로그인하지 않은 상태에서 연 경우. 게임이 "로그인 후 이용" 안내를 띄우면 된다.
                case SupabaseErrorCode.CustomerCenterLoginRequired:
                // 다른 화면이 떠 있어 창이 못 뜬 경우 — 코드 오류가 아니라 그 순간의 화면 상태다.
                case SupabaseErrorCode.CustomerCenterNotShown:

                // 푸시 — 플레이어가 알림 권한을 거절했거나, 에디터에서 불렀다. 게임이 안내만 하면 된다.
                case SupabaseErrorCode.PushPermissionDenied:
                case SupabaseErrorCode.PushUnsupportedPlatform:
                    return true;

                // 요청 제한 — 막힌 동안 모든 호출이 실패하므로 빨갛게 찍으면 콘솔이 덮인다. 게임은 "잠시 후" 안내만 하면 된다.
                // 엣지 함수 경로는 "http_429:{본문}" 꼴이라 문자열 case 로 안 잡혀 Reason 으로 본다.
                default:
                    return SupabaseReasonMap.FromErrorCode(errorCode) == SupabaseReason.RequestLimited;
            }
        }

        /// <summary>Try* API 결과를 <c>[logTag]</c> 접두어로 로그에 남깁니다. <see cref="_enableApiResultLogs"/>가 꺼져 있으면 무시합니다.</summary>
        /// <param name="message">성공 시 부가 메시지(없으면 "Success"), 실패 시 사유 식별자.</param>
        /// <param name="errorOnFail">true(기본)면 실패를 <c>Debug.LogError</c>로, false면 일반 로그로 남깁니다. 자동 로그인 미시도처럼 정상 범주의 실패에 false를 사용합니다.</param>
        private static void LogApiResult(string logTag, bool isSuccess, string message = null, bool errorOnFail = true)
        {
            if (!_enableApiResultLogs)
                return;

            var prefix = $"[{logTag}]";
            if (isSuccess)
            {
                Debug.Log(string.IsNullOrEmpty(message) ? $"{prefix} Success" : $"{prefix} {message}");
                return;
            }

            var detail = string.IsNullOrWhiteSpace(message) ? "unknown_error" : message.Trim();
            if (errorOnFail)
                Debug.LogError($"{prefix} Failed: {FormatLogDetail(detail)}");
            else
                Debug.Log($"{prefix} Failed: {FormatLogDetail(detail)}");
        }

        /// <summary>
        /// 단순 snake_case 식별자를 Title Case로 변환합니다.
        /// 예: "display_name_taken" → "Display Name Taken", "not_found" → "Not Found"
        /// 공백·특수문자가 포함된 문자열(HTTP 오류 등)은 그대로 반환합니다.
        /// </summary>
        private static string FormatLogDetail(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return raw ?? string.Empty;
            // 단순 snake_case 식별자인지 확인 (영문자·숫자·밑줄만)
            bool isSimple = true;
            foreach (char c in raw)
            {
                if (!char.IsLetterOrDigit(c) && c != '_') { isSimple = false; break; }
            }
            if (!isSimple) return raw;
            // 각 세그먼트를 대문자 시작으로 변환
            var parts = raw.Split('_');
            for (int i = 0; i < parts.Length; i++)
            {
                if (parts[i].Length == 0) continue;
                parts[i] = char.ToUpperInvariant(parts[i][0]) + parts[i].Substring(1);
            }
            return string.Join(" ", parts);
        }

        /// <summary>
        /// Edge Function 오류 응답 문자열(<c>http_NNN:body=...{"reason":"..."}</c>)에서
        /// <c>reason</c> 값만 추출합니다. 없으면 null.
        /// </summary>
        private static string ExtractEdgeFunctionReason(string errorMessage)
        {
            if (string.IsNullOrWhiteSpace(errorMessage)) return null;
            const string key = "\"reason\":\"";
            var idx = errorMessage.IndexOf(key, StringComparison.Ordinal);
            if (idx < 0) return null;
            var start = idx + key.Length;
            var end = errorMessage.IndexOf('"', start);
            return end > start ? errorMessage.Substring(start, end - start) : null;
        }

        /// <summary>
        /// 네이티브 Google 계정에서 로그아웃합니다. iOS는 앱이 들고 있는 계정 상태가 없어 바로 성공합니다. (Supabase 세션은 그대로이므로 필요하면 <see cref="ClearSession"/> 호출)
        /// </summary>
        public static async Task<SupabaseResult<bool>> SignOutFromGoogleAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            var bridge = EnsureGoogleLoginBridge();
            var tcs = new TaskCompletionSource<SupabaseResult<bool>>(TaskCreationOptions.RunContinuationsAsynchronously);

            bridge.SignOut(
                () => tcs.TrySetResult(SupabaseResult<bool>.Success(true)),
                err => tcs.TrySetResult(
                    SupabaseResult<bool>.Fail(string.IsNullOrWhiteSpace(err) ? "google_signout_failed" : err)));

            return await tcs.Task;
        }

        /// <summary>게스트(익명)로 로그인하고 SDK 세션을 자동 설정합니다.</summary>
        /// <remarks>
        /// 저장된 refresh_token이 있으면 먼저 <see cref="RestoreSessionAsync"/>를 시도해 동일 계정을 이어갑니다(수동 로그인 버튼 흐름).<br/>
        /// 이미 Google 등 <b>비익명</b>으로 로그인 중이면 실패(<c>signed_in_non_anonymous_sign_out_first</c>) — 먼저 로그아웃한 뒤 호출하세요.
        /// </remarks>
        public static async Task<SupabaseResult<SupabaseSession>> SignInAnonymouslyAsync()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (IsLoggedIn && !IsAnonymousSession(_currentSession))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.SignedInNonAnonymous);

            var cutAtEntry = _sessionCutCount;
            var forceFreshAnonymous = false;
            var lastMethod = ReadLastSignInMethod();
            if (!IsLoggedIn && lastMethod == SignInMethodKind.Google)
            {
                // 직전 소셜 연동 계정을 복원하지 않도록, 익명 시작을 명시적으로 새 가입으로 강제합니다.
                forceFreshAnonymous = true;
                PlayerPrefs.DeleteKey(RefreshTokenKey);
                PlayerPrefs.DeleteKey(LastAccessTokenKey);
                SetAutoLoginBlocked(true);
                PlayerPrefs.Save();
            }

            // RestoreSessionOnStart가 꺼져 있어도, 저장된 refresh_token이 있으면 동일 계정을 이어갑니다.
            // 복원이 로그인 후처리(탈퇴 게이트·프로필 보장)까지 끝냈으면 아래에서 다시 하지 않는다.
            var postSignInDone = false;
            if (!forceFreshAnonymous && !_isRecreatingAfterWithdrawalDelete && !IsLoggedIn)
            {
                var restored = await RestoreSessionAsyncCore(allowRecreateOnDeletion: true);
                // 탈퇴 예약 확인을 못 끝내 멈췄거나 차단된 계정, 점검 중, 낮은 앱 판 — 아래 복구·신규 가입으로 넘어가면 그 계정을 두고 새 계정이 생긴다.
                if (restored != null
                    && (restored.ErrorCode == SupabaseErrorCode.WithdrawalStatusUnconfirmed
                        || restored.ErrorCode == SupabaseErrorCode.UserBanned
                        || restored.ErrorCode == SupabaseErrorCode.Maintenance
                        || restored.ErrorCode == SupabaseErrorCode.UpdateRequired))
                    return restored;
                postSignInDone = restored != null && restored.IsSuccess && IsLoggedIn;
            }

            // 로컬 토큰이 사라진(재설치/로그아웃/탈퇴 예약 후 ClearSession) 경우를 위해 서버의 best-effort 복구 토큰을 1회 시도합니다.
            if (!forceFreshAnonymous && !_isRecreatingAfterWithdrawalDelete && !IsLoggedIn)
            {
                var recovery = await TryRestoreSessionFromAnonymousRecoveryAsync();
                if (recovery.Kind == AnonymousRecoveryKind.GateBlocked)
                    return SupabaseResult<SupabaseSession>.Fail(recovery.ErrorCode ?? SupabaseErrorCode.WithdrawalGateBlocked);
                if (recovery.Kind == AnonymousRecoveryKind.GuardFailed)
                    return SupabaseResult<SupabaseSession>.Fail(
                        string.IsNullOrWhiteSpace(recovery.ErrorCode) ? "withdrawal_guard_failed" : recovery.ErrorCode);
                if (recovery.Kind == AnonymousRecoveryKind.Banned)
                    return SupabaseResult<SupabaseSession>.Fail("user_banned", recovery.BanInfo);
                if (recovery.Kind == AnonymousRecoveryKind.Restored && IsLoggedIn)
                {
                    if (!IsAnonymousSession(_currentSession))
                    {
                        // 연동 등으로 더 이상 익명이 아닌 계정의 refresh가 복구 테이블에 남은 경우 — 게스트 버튼은 새 익명을 의미함.
                        await TryDeleteAnonymousRecoveryForCurrentDeviceAsync();
                        await SignOutAsync();
                        RememberLastSignInMethod(SignInMethodKind.Google);
                        PlayerPrefs.Save();
                    }
                    else
                    {
                        RememberLastSignInMethod(SignInMethodKind.Anonymous);

                        // 복구로 들어온 것도 로그인이다 — 아래 일반 경로와 같은 뒷정리를 해야 한다.
                        // 빠뜨리면 last_activity_at 이 안 찍히고(재설치 복구가 "접속"으로 안 잡힌다),
                        // _pendingSignInProfile 이 비어 로그인 결과의 닉네임·서버 코드가 빈 채로 나간다.
                        var ensured = await EnsureProfileAfterSignInAsync();
                        if (ensured != null)
                            return ensured;

                        SaveSessionToStorage();
                        return SupabaseResult<SupabaseSession>.Success(_currentSession);
                    }
                }
            }

            if (IsLoggedIn)
            {
                if (IsAnonymousSession(_currentSession))
                {
                    RememberLastSignInMethod(SignInMethodKind.Anonymous);

                    if (!postSignInDone)
                    {
                        // 예약 게이트만 부르면 유예가 지난 계정을 지우지 못한 채 "가드 설정 확인" 오류로 멈춘다 — 가드부터 태운다.
                        var gated = await RunWithdrawalGatesAfterSignInAsync(SignInMethodKind.Anonymous);
                        if (gated != null)
                            return gated;

                        var ensured = await EnsureProfileAfterSignInAsync();
                        if (ensured != null)
                            return ensured;
                    }

                    SaveSessionToStorage();
                    return SupabaseResult<SupabaseSession>.Success(_currentSession);
                }

                // 저장된 refresh 복원 등으로 비익명 세션이 잡힌 경우 — 익명 로그인 의도에 맞게 끊고 신규 익명 가입으로 진행
                await SignOutAsync();
                RememberLastSignInMethod(SignInMethodKind.Google);
                PlayerPrefs.Save();
            }

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            // 점검 중이거나 앱 판이 최소 판보다 낮으면 새 게스트 계정을 만들지 않는다 — 만들어도 로그인 후처리가 막혀 빈 계정만 남는다
            // (새 게스트는 테스트 플레이어일 수 없다). 위 복원·복구가 그 사유로 끊겼으면 묻지 않고 멈춘다(그 계정을 두고 새 계정이 생기면 안 된다).
            // 상태를 못 읽으면(옛 DB·통신 실패) 지금처럼 진행한다. 낮은 판을 점검보다 먼저 본다 — 서버의 요청 앞 검사와 같은 순서.
            if (_sessionCutCount != cutAtEntry && KeepsStoredLogin(_sessionCutReason))
                return SupabaseResult<SupabaseSession>.Fail(_sessionCutReason);
            var appStatusService = _bootstrap?.AppStatusService;
            if (appStatusService != null)
            {
                var gate = await appStatusService.GetAsync(null, AppPlatform, UnityEngine.Application.version, null, null);
                if (gate != null && gate.IsSuccess && gate.Data.UpdateRequired)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.UpdateRequired);
                if (gate != null && gate.IsSuccess && gate.Data.InMaintenance)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.Maintenance);
            }

            var result = await Auth.SignInAnonymouslyAsync();

            if (result.IsSuccess && result.Data != null)
            {
                SetSession(result.Data, SupabaseSessionChangeKind.NewSignIn);
                PlayerPrefs.DeleteKey(RefreshTokenKey);
                SaveSessionToStorage();
                RememberLastSignInMethod(SignInMethodKind.Anonymous);

                // 익명 복구 토큰 정리·저장(best-effort, 기기 지문 기반)은 프로필 보장과 독립적이라
                // 크리티컬 패스에서 순차 대기하지 않고 병렬로 실행한 뒤 반환 전에 함께 완료를 기다린다.
                var recoveryTask = RunAnonymousRecoveryWritesAsync(result.Data);

                // 방금 생성한 신규 익명 계정은 탈퇴 예약·삭제 대상일 수 없다(계정 복구·세션 복원은 이 지점 이전에 처리됨).
                // 따라서 withdrawal-guard(Edge Function)·예약 게이트(RPC) 호출은 항상 no-op이므로 생략해 로그인 지연을 줄인다.
                // 남아 있는 탈퇴 게이트 상태·취소 토큰은 직전 계정 것이라 지운다(탈퇴 삭제 뒤 재생성 중이어도 삭제된 계정 것이다).
                ClearStoredWithdrawalGateStatus();
                ClearStoredWithdrawalCancelToken();

                var ensured = await EnsureProfileAfterSignInAsync();
                await recoveryTask;
                if (ensured != null)
                    return ensured;
            }

            return result;
        }

        /// <summary>
        /// 네이티브 Google 로그인 전 공통 준비. 성공이면 <c>.Data</c>에 이 플랫폼의 클라이언트 ID가 담깁니다
        /// (Android는 Web Client ID, iOS는 iOS Client ID).
        /// </summary>
        private static async Task<SupabaseResult<string>> EnsureGoogleNativeReadyAsync()
        {
#if UNITY_IOS && !UNITY_EDITOR
            // 웹 클라이언트 ID도 같은 접미사로 끝나 형식만으로는 못 거른다. 웹 ID를 넣으면 구글이 창 안에 오류를 띄우고
            // 앱으로 돌아오지 않아, 유저가 창을 닫으면 "취소"로 보고된다 — 설정 실수가 취소로 숨지 않게 여기서 막는다.
            var clientId = TryGetGoogleIosClientIdFromSettings();
            if (!GoogleIosOAuth.IsValidClientId(clientId) ||
                string.Equals(clientId, TryGetGoogleWebClientIdFromSettings(), StringComparison.Ordinal))
                return SupabaseResult<string>.Fail(SupabaseErrorCode.GoogleIosClientIdInvalid);
#else
            var clientId = TryGetGoogleWebClientIdFromSettings();
            if (string.IsNullOrWhiteSpace(clientId))
                return SupabaseResult<string>.Fail(SupabaseErrorCode.GoogleWebClientIdEmpty);
#endif

            if (!await EnsureInitializedAsync())
                return SupabaseResult<string>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<string>.Fail(SupabaseErrorCode.NotInitialized);

            return SupabaseResult<string>.Success(clientId.Trim());
        }

        /// <summary>준비된 클라이언트 ID로 네이티브 계정 선택 창을 띄우고 결과를 검증해 돌려줍니다.</summary>
        private static async Task<SupabaseResult<GoogleLoginResult>> RequestNativeGoogleLoginAsync(string clientId)
        {
            var provider = new NativeGoogleLoginProvider(EnsureGoogleLoginBridge(), clientId);
            var loginResult = await RequestGoogleLoginResultAsync(provider);
            if (loginResult == null || !loginResult.IsSuccess || loginResult.Data == null)
                return SupabaseResult<GoogleLoginResult>.Fail(loginResult?.ErrorCode ?? "google_signin_failed");

            return SupabaseResult<GoogleLoginResult>.Success(loginResult.Data);
        }

        /// <summary>네이티브 Google 계정 선택 창을 띄우고 결과(ID 토큰 등)를 기다립니다.</summary>
        /// <param name="provider">Web Client ID가 주입된 네이티브 로그인 프로바이더. null이면 즉시 실패.</param>
        private static async Task<SupabaseResult<GoogleLoginResult>> RequestGoogleLoginResultAsync(NativeGoogleLoginProvider provider)
        {
            if (provider == null)
                return SupabaseResult<GoogleLoginResult>.Fail(SupabaseErrorCode.GoogleProviderNull);

            var tcs = new TaskCompletionSource<SupabaseResult<GoogleLoginResult>>(TaskCreationOptions.RunContinuationsAsynchronously);
            provider.SignIn(
                result =>
                {
                    if (result == null)
                    {
                        tcs.TrySetResult(SupabaseResult<GoogleLoginResult>.Fail(SupabaseErrorCode.GoogleResultNull));
                        return;
                    }

                    tcs.TrySetResult(SupabaseResult<GoogleLoginResult>.Success(result));
                },
                err =>
                {
                    // Play Services 12501 = SIGN_IN_CANCELLED (사용자가 직접 취소)
                    var reason = err == "12501" ? "google_signin_cancelled"
                               : string.IsNullOrWhiteSpace(err) ? "google_signin_failed"
                               : err;
                    tcs.TrySetResult(SupabaseResult<GoogleLoginResult>.Fail(reason));
                });
            return await tcs.Task;
        }

        /// <summary>
        /// 초기화 후 로그인 세션이 준비되었는지 확인합니다.
        /// 미로그인 상태면 실패를 반환하며, 자동 익명 로그인은 수행하지 않습니다.
        /// 데이터를 바꾸는 호출의 관문입니다 — 다른 기기에서 로그인했으면 <c>DuplicateLogin</c>으로 막습니다.
        /// 다른 기기 로그인은 따로 묻지 않고 요청에 실은 이 기기의 세션 토큰으로 서버가 가립니다(<see cref="SessionTokenHttpClient"/>) —
        /// 이 기기에 토큰이 아직 없을 때만 서버가 가를 수 없어 먼저 맞춰 봅니다(맞춰 보면서 토큰이 채워집니다).
        /// </summary>
        public static Task<SupabaseResult<SupabaseSession>> EnsureReadySessionAsync() =>
            EnsureReadySessionCoreAsync(checkDuplicateLogin: true);

        /// <summary>
        /// 데이터를 바꾸지 않는 조회의 관문입니다. <see cref="EnsureReadySessionAsync"/>와 같되 토큰이 없어도 먼저 맞춰 보지 않습니다 —
        /// 잠깐 더 읽어도 잃는 것이 없습니다. 토큰이 있으면 조회도 서버가 가립니다.
        /// </summary>
        public static Task<SupabaseResult<SupabaseSession>> EnsureReadySessionForReadAsync() =>
            EnsureReadySessionCoreAsync(checkDuplicateLogin: false);

        /// <summary>세이브 저장의 관문입니다. 서버의 거절은 <see cref="AfterSave"/>가 중복 로그인으로 처리합니다.</summary>
        private static Task<SupabaseResult<SupabaseSession>> EnsureReadySessionForSaveAsync() =>
            EnsureReadySessionCoreAsync(checkDuplicateLogin: true);

        /// <summary>이 기기의 세션 토큰. 없으면 null입니다.</summary>
        internal static string LocalSessionTokenFor(string accountId)
        {
            if (string.IsNullOrWhiteSpace(accountId))
                return null;

            var token = PlayerPrefs.GetString(SessionTokenPlayerPrefsKeyPrefix + accountId, "");
            return string.IsNullOrWhiteSpace(token) ? null : token.Trim();
        }

        /// <summary>
        /// 저장 결과를 중복 로그인 감지에 반영합니다. 토큰을 실은 저장이 실제로 나가 성공했으면 서버가 토큰을 확인하고 접속 기록도 남긴 것이라
        /// 접속 신호를 미룹니다. 그사이 로그아웃·계정 전환이 있었으면 건드리지 않습니다. 서버의 다른 기기 로그인 거절은
        /// <see cref="SessionTokenHttpClient"/>가 그 요청을 보낸 로그인일 때만 처리합니다 — 여기서 계정만 보고 끊으면 같은 계정으로
        /// 다시 로그인한 직후 앞 로그인의 늦은 거절이 새 로그인을 끊습니다.
        /// </summary>
        /// <param name="tokenSent">저장 요청에 이 기기의 세션 토큰을 실었는지.</param>
        private static SupabaseResult<bool> AfterSave(SupabaseResult<bool> result, string accountAtCall, bool tokenSent)
        {
            if (result == null || accountAtCall == null || _currentSession?.User?.Id != accountAtCall)
                return result;

            // Data 가 false 면 변경이 없어 요청을 보내지 않은 것이다.
            if (result.IsSuccess && tokenSent && result.Data)
                SupabaseDuplicateSessionCoordinator.OnSaveAccepted(accountAtCall);

            return result;
        }

        private static async Task<SupabaseResult<SupabaseSession>> EnsureReadySessionCoreAsync(bool checkDuplicateLogin)
        {
            var accountAtCall = _currentSession?.User?.Id;

            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            // 이미 로그인되어 있으면 재로그인 없이 현재 세션을 그대로 사용합니다.
            if (IsLoggedIn)
            {
                var gate = await RefreshIfNearExpiryAsync();
                if (gate != null)
                    return SupabaseResult<SupabaseSession>.Fail(gate);

                if (checkDuplicateLogin
                    && LocalSessionTokenFor(_currentSession?.User?.Id) == null
                    && await SupabaseDuplicateSessionCoordinator.VerifyCurrentSessionForActionAsync() == false)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.DuplicateLogin);

                // 기다리는 사이 계정이 바뀌었으면 이 호출은 앞 계정 몫이다 — 앞 계정의 저장·삭제가 새 계정 줄에 닿으면 안 된다.
                if (accountAtCall != null && _currentSession?.User?.Id != accountAtCall)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotSignedIn);

                return SupabaseResult<SupabaseSession>.Success(_currentSession);
            }

            return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotSignedIn);
        }

        /// <summary>refresh_token 문자열로 세션을 갱신하고 SDK에 반영합니다(직접 보유한 토큰용).</summary>
        /// <remarks>
        /// 앱 재실행 시 저장된 토큰 복원은 <see cref="RestoreSessionAsync"/>를 쓰는 편이 일반적입니다.
        /// </remarks>
        public static async Task<SupabaseResult<SupabaseSession>> RefreshSessionAsync(string refreshToken)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            if (Auth == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NotInitialized);

            var result = await Auth.RefreshSessionAsync(refreshToken);
            if (result.IsSuccess && result.Data != null)
            {
                SetSession(result.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
                SaveSessionToStorage();
            }

            return result;
        }

        /// <summary>유저 세이브/로드 퍼사드. 초기화 후에만 사용하세요.</summary>
        internal static UserSavesFacade UserSaves
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _userSaves ??= new UserSavesFacade(_bootstrap.UserDataService, () => _currentSession, LocalSessionTokenFor);
            }
        }

        /// <summary>우편함(<c>mails</c> + 수령·삭제 RPC).</summary>
        internal static MailboxFacade Mailbox
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _mailbox ??= new MailboxFacade(_bootstrap.MailboxService, () => _currentSession);
            }
        }

        /// <summary>리더보드(순위 조회·점수 기록 RPC). 리더보드 정의·컬럼 관리는 운영 전용입니다.</summary>
        internal static LeaderboardFacade Leaderboard
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _leaderboard ??= new LeaderboardFacade(_bootstrap.LeaderboardService, () => _currentSession);
            }
        }

        /// <summary>매치 결과 신고(신고·교차검증·보상 지급 RPC). 보상 설정 등록·수정은 운영 전용입니다.</summary>
        internal static MatchResultFacade MatchResult
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _matchResult ??= new MatchResultFacade(_bootstrap.MatchResultService, () => _currentSession);
            }
        }

        /// <summary>쿠폰(코드 사용 RPC). 쿠폰 정의·발급은 운영 전용입니다.</summary>
        internal static CouponFacade Coupon
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _coupon ??= new CouponFacade(_bootstrap.CouponService, () => _currentSession);
            }
        }

        /// <summary>채팅(발송·구독 RPC). 채널 관리와 메시지 숨김·차단은 운영 전용입니다.</summary>
        internal static ChatFacade Chat
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _chat ??= new ChatFacade(_bootstrap.ChatService, () => _currentSession);
            }
        }

        /// <summary>친구(검색·요청·수락/거절·목록 RPC).</summary>
        internal static FriendFacade Friend
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _friend ??= new FriendFacade(_bootstrap.FriendService, () => _currentSession);
            }
        }

        /// <summary>매치 로비(친구 초대·수락·시작 RPC). 폴링(<see cref="TryListMatchLobbiesAsync"/>)으로 상태 변화를 감지합니다.</summary>
        internal static MatchLobbyFacade MatchLobby
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _matchLobby ??= new MatchLobbyFacade(_bootstrap.MatchLobbyService, () => _currentSession);
            }
        }

        /// <summary>
        /// 우편함 목록(현재 프로필 서버). 숨긴 우편은 빠지고, 기한이 지난 우편은 보관 기간 동안 함께 온다 —
        /// <see cref="Mail.IsExpired"/> 로 가른다. <paramref name="category"/> 지정 시 그 분류만.
        /// </summary>
        public static async Task<SupabaseResult<IReadOnlyList<Mail>>> GetMailsAsync(int limit = 50, int offset = 0, string category = null)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<Mail>>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            // Mail.IsExpired 가 서버 시각으로 판정하도록 기준점을 목록과 같이 받아 온다(이미 있으면 요청 없음).
            // 목록 조회와 동시에 보내고 반환 전에 기다리므로, 대개 지연이 더 붙지 않는다. 실패하면 기기 시계로 판정된다.
            var timeSync = TryReadCachedServerNow(out _) ? null : GetServerNowAsync();
            var mails = await Mailbox.GetMailsAsync(limit, offset, category);
            if (timeSync != null)
                await timeSync;
            return mails;
        }

        /// <summary><c>ts_mail_client_settings</c> — 우편 설정(만료 우편 보관 일수)을 읽습니다.</summary>
        public static async Task<SupabaseResult<MailSettings>> GetMailSettingsAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<MailSettings>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.GetSettingsAsync();
        }

        /// <inheritdoc cref="GetMailSettingsAsync"/>
        public static async Task<SupabaseResult<MailSettings>> TryGetMailSettingsAsync()
        {
            var r = await GetMailSettingsAsync();
            return LogAndReturnResult(ApiLogTags.MailboxSettings, r);
        }

        /// <summary>우편함 메일 한 건(<c>ts_view_mail_for_user</c>: 보상 items 없으면 조회 시 읽음).</summary>
        public static async Task<SupabaseResult<Mail>> GetMailAsync(string mailId)
        {
            // 첨부 없는 우편은 조회가 곧 수령이라(ts_view_mail_for_user) 쓰기 관문을 지난다.
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<Mail>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.GetMailAsync(mailId);
        }

        /// <summary><c>ts_claim_mail_items</c>(DB에서 수령과 동시에 읽음 처리) 후 등록된 지급 함수(<see cref="MailItemHandlers"/>) 순서 실행.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<ClaimResult>>> ClaimMailItemsAsync(string mailId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<ClaimResult>>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.ClaimMailItemsAsync(mailId);
        }

        /// <summary><c>ts_claim_all_mail_items</c>(DB에서 수령과 동시에 각 메일 읽음 처리) 후 메일·원소 순서대로 핸들러 실행. <paramref name="category"/> 지정 시 그 분류만.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<ClaimResult>>> ClaimAllMailItemsAsync(string category = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<ClaimResult>>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.ClaimAllMailItemsAsync(category);
        }

        /// <summary><c>ts_delete_mail_for_user</c> 소프트 삭제(미수령 보상 있으면 서버 거부).</summary>
        public static async Task<SupabaseResult<bool>> DeleteMailAsync(string mailId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.DeleteMailAsync(mailId);
        }

        /// <summary><c>ts_delete_claimed_mails_for_user</c> — 수령한 메일만 일괄 숨김. 성공 시 데이터는 삭제한 행 수. <paramref name="category"/> 지정 시 그 분류만.</summary>
        public static async Task<SupabaseResult<int>> DeleteClaimedMailsAsync(string category = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<int>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.DeleteClaimedMailsAsync(category);
        }

        /// <summary><c>ts_mail_inbox_counts</c> 전체 응답(전체 집계 + 분류별 세부 내역).</summary>
        public static async Task<SupabaseResult<MailInboxCounts>> GetMailInboxCountsAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<MailInboxCounts>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.GetInboxCountsAsync();
        }

        /// <summary><c>ts_mail_inbox_counts</c>의 미수령 메일 수. <paramref name="category"/> 지정 시 그 분류만.</summary>
        public static async Task<SupabaseResult<int>> GetUnclaimedMailCountAsync(string category = null)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<int>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Mailbox.GetUnclaimedMailCountAsync(category);
        }

        /// <inheritdoc cref="GetMailsAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<Mail>>> TryGetMailsAsync(int limit = 50, int offset = 0, string category = null)
        {
            var r = await GetMailsAsync(limit, offset, category);
            return LogAndReturnResult(ApiLogTags.MailboxList, r);
        }

        /// <inheritdoc cref="GetMailAsync"/>
        public static async Task<SupabaseResult<Mail>> TryGetMailAsync(string mailId)
        {
            var r = await GetMailAsync(mailId);
            return LogAndReturnResult(ApiLogTags.MailboxDetail, r);
        }

        /// <inheritdoc cref="ClaimMailItemsAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<ClaimResult>>> TryClaimMailItemsAsync(string mailId)
        {
            var r = await ClaimMailItemsAsync(mailId);
            return LogAndReturnResult(ApiLogTags.MailboxClaimOne, r);
        }

        /// <inheritdoc cref="ClaimAllMailItemsAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<ClaimResult>>> TryClaimAllMailItemsAsync(string category = null)
        {
            var r = await ClaimAllMailItemsAsync(category);
            return LogAndReturnResult(ApiLogTags.MailboxClaimAll, r);
        }

        /// <inheritdoc cref="DeleteMailAsync"/>
        public static async Task<SupabaseResult> TryDeleteMailAsync(string mailId)
        {
            var r = await DeleteMailAsync(mailId);
            LogApiResult(ApiLogTags.MailboxDelete, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r.IsSuccess ? SupabaseResult.Ok : SupabaseResult.Fail(r.ErrorCode);
        }

        /// <summary>
        /// 플레이어 자신에게 우편을 보냅니다(접속 때 소급 보상 등). 성공하면 <c>.Data</c> 는 새 우편 ID 입니다.
        /// 받는 것은 다른 우편과 같습니다. <paramref name="onceKey"/> 를 주면 계정마다 그 키로 한 번만 보냅니다.
        /// </summary>
        public static async Task<SupabaseResult<string>> TrySendMailToSelfAsync(
            string title, string content = "", IReadOnlyList<MailItemPayload> items = null,
            int expiresDays = 30, string category = null, string onceKey = null)
        {
            const string tag = ApiLogTags.MailboxSendToSelf;
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return LogAndReturnResult(tag, SupabaseResult<string>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn));
            var svc = _bootstrap?.MailboxService;
            if (svc == null)
                return LogAndReturnResult(tag, SupabaseResult<string>.Fail(SupabaseErrorCode.NotInitialized));
            return LogAndReturnResult(tag, await svc.SendToSelfAsync(
                _currentSession?.AccessToken, title, content, items, expiresDays, category, onceKey));
        }

        /// <inheritdoc cref="DeleteClaimedMailsAsync"/>
        public static async Task<SupabaseResult<int>> TryDeleteClaimedMailsAsync(string category = null)
        {
            var r = await DeleteClaimedMailsAsync(category);
            return LogAndReturnResult(ApiLogTags.MailboxDeleteClaimedBulk, r);
        }

        /// <inheritdoc cref="GetMailInboxCountsAsync"/>
        public static async Task<SupabaseResult<MailInboxCounts>> TryGetMailInboxCountsAsync()
        {
            var r = await GetMailInboxCountsAsync();
            return LogAndReturnResult(ApiLogTags.MailboxCountsDetail, r);
        }

        /// <summary><c>ts_leaderboard_tables</c> — 사용 가능한 리더보드 목록(비활성·종료 제외).</summary>
        public static async Task<SupabaseResult<IReadOnlyList<LeaderboardTable>>> GetLeaderboardTablesAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<LeaderboardTable>>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.GetTablesAsync();
        }

        /// <summary><c>ts_leaderboard_table</c> — 리더보드 정의·현재 회차 상태.</summary>
        public static async Task<SupabaseResult<LeaderboardTable>> GetLeaderboardTableAsync(string code)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<LeaderboardTable>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.GetTableAsync(code);
        }

        /// <summary><c>ts_leaderboard_submit_score</c> — 본인 점수 기록. 기록 방식은 서버 설정을 따릅니다.</summary>
        public static async Task<SupabaseResult<LeaderboardSubmitResult>> SubmitLeaderboardScoreAsync(
            string code, double score, IReadOnlyDictionary<string, object> data = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<LeaderboardSubmitResult>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.SubmitScoreAsync(code, score, data);
        }

        /// <summary><c>ts_leaderboard_range</c> — 순위 범위 조회(최대 100건). <paramref name="rotationCount"/>=null이면 현재 회차.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<LeaderboardEntry>>> GetLeaderboardRangeAsync(
            string code, int start = 1, int end = 100, int? rotationCount = null)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<LeaderboardEntry>>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.GetRangeAsync(code, start, end, rotationCount);
        }

        /// <summary><c>ts_leaderboard_player</c> — 플레이어 순위. <paramref name="accountId"/>=null이면 본인.</summary>
        public static async Task<SupabaseResult<LeaderboardPlayerEntry>> GetLeaderboardPlayerAsync(
            string code, string accountId = null, int? rotationCount = null)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<LeaderboardPlayerEntry>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.GetPlayerAsync(code, accountId, rotationCount);
        }

        /// <summary><c>ts_leaderboard_set_player_data</c> — 본인 등록 컬럼 수정. 점수는 그대로.</summary>
        public static async Task<SupabaseResult> SetLeaderboardPlayerDataAsync(
            string code, IReadOnlyDictionary<string, object> data = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.SetPlayerDataAsync(code, data);
        }

        /// <summary><c>ts_leaderboard_delete_my_score</c> — 본인 기록 삭제. 없으면 no-op.</summary>
        public static async Task<SupabaseResult> DeleteMyLeaderboardScoreAsync(string code)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await Leaderboard.DeleteMyScoreAsync(code);
        }

        /// <summary>
        /// <c>ts_match_report_result</c> — 본인이 겪은 매치 결과를 기록합니다(보상 없음). 상대의 신고와 맞춰 보고
        /// 확인 상태를 남깁니다. 상대가 아직 신고 전이면 <see cref="MatchResultStatus.Pending"/>으로 성공(오류 아님).
        /// 같은 (세션 ID, 본인 계정) 재신고는 멱등입니다.
        /// </summary>
        /// <param name="sessionId">게임이 부여한 매치 세션 식별자(예: Photon 룸 이름).</param>
        /// <param name="gameCode">게임 모드를 구분하는 코드. 운영이 미리 등록해야 합니다.</param>
        /// <param name="isWin">본인 기준 승패.</param>
        /// <param name="opponentAccountId">상대로 지목하는 계정 ID.</param>
        /// <param name="score">게임이 정하는 판 점수. 상대와 맞춰 보지 않으며, 재신고하면 처음 값이 남습니다.</param>
        public static async Task<SupabaseResult<MatchResultReportOutcome>> ReportMatchResultAsync(
            string sessionId, string gameCode, bool isWin, string opponentAccountId, double? score = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<MatchResultReportOutcome>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchResult.ReportResultAsync(sessionId, gameCode, isWin, opponentAccountId, score);
        }

        /// <summary>
        /// <c>ts_match_report_solo_result</c> — 상대 없는 판(봇·혼자)을 기록합니다. 맞춰 볼 상대 신고가 없어 교차검증 없이,
        /// <see cref="GetMatchStatsAsync"/>의 <see cref="MatchStats.Solo"/>에만 셉니다. 같은 세션 재신고는 멱등입니다.
        /// </summary>
        /// <param name="sessionId">게임이 부여한 매치 세션 식별자. 판마다 새로 만들어야 합니다.</param>
        /// <param name="gameCode">운영이 콘솔 "매치 기록"에 등록한 코드.</param>
        /// <param name="isWin">본인 기준 승패.</param>
        /// <param name="score">게임이 정하는 판 점수.</param>
        public static async Task<SupabaseResult> ReportSoloMatchResultAsync(
            string sessionId, string gameCode, bool isWin, double? score = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchResult.ReportSoloResultAsync(sessionId, gameCode, isWin, score);
        }

        /// <summary><c>ts_match_stats</c> — 본인의 승·패 수와 점수 최댓값·최솟값을 확인 단계별로 돌려줍니다. 무효 판은 세지 않습니다.</summary>
        /// <param name="gameCode">셀 게임 코드.</param>
        public static async Task<SupabaseResult<MatchStats>> GetMatchStatsAsync(string gameCode)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<MatchStats>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchResult.GetStatsAsync(gameCode);
        }

        /// <summary><c>ts_match_history</c> — 본인의 매치 기록을 최근 순으로 돌려줍니다. 무효 판도 상태와 함께 들어 있습니다.</summary>
        /// <param name="gameCode">게임 코드. null이면 모든 게임 코드.</param>
        /// <param name="limit">한 번에 받을 개수. 서버가 1~100으로 자릅니다.</param>
        /// <param name="before">다음 쪽을 받을 때 앞 쪽 마지막 기록의 <see cref="MatchRecord.ReportedAt"/>.</param>
        public static async Task<SupabaseResult<IReadOnlyList<MatchRecord>>> GetMatchHistoryAsync(
            string gameCode = null, int limit = 20, DateTimeOffset? before = null)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<MatchRecord>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchResult.GetHistoryAsync(gameCode, limit, before);
        }

        /// <inheritdoc cref="GetLeaderboardTablesAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<LeaderboardTable>>> TryGetLeaderboardTablesAsync()
        {
            var r = await GetLeaderboardTablesAsync();
            return LogAndReturnResult(ApiLogTags.LeaderboardTables, r);
        }

        /// <inheritdoc cref="GetLeaderboardTableAsync"/>
        public static async Task<SupabaseResult<LeaderboardTable>> TryGetLeaderboardTableAsync(string code)
        {
            var r = await GetLeaderboardTableAsync(code);
            return LogAndReturnResult(ApiLogTags.LeaderboardTable, r);
        }

        /// <inheritdoc cref="SubmitLeaderboardScoreAsync"/>
        public static async Task<SupabaseResult<LeaderboardSubmitResult>> TrySubmitLeaderboardScoreAsync(
            string code, double score, IReadOnlyDictionary<string, object> data = null)
        {
            var r = await SubmitLeaderboardScoreAsync(code, score, data);
            return LogAndReturnResult(ApiLogTags.LeaderboardSubmit, r);
        }

        /// <inheritdoc cref="GetLeaderboardRangeAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<LeaderboardEntry>>> TryGetLeaderboardRangeAsync(
            string code, int start = 1, int end = 100, int? rotationCount = null)
        {
            var r = await GetLeaderboardRangeAsync(code, start, end, rotationCount);
            return LogAndReturnResult(ApiLogTags.LeaderboardRange, r);
        }

        /// <inheritdoc cref="GetLeaderboardPlayerAsync"/>
        public static async Task<SupabaseResult<LeaderboardPlayerEntry>> TryGetLeaderboardPlayerAsync(
            string code, string accountId = null, int? rotationCount = null)
        {
            var r = await GetLeaderboardPlayerAsync(code, accountId, rotationCount);
            return LogAndReturnResult(ApiLogTags.LeaderboardPlayer, r);
        }

        /// <inheritdoc cref="SetLeaderboardPlayerDataAsync"/>
        public static async Task<SupabaseResult> TrySetLeaderboardPlayerDataAsync(
            string code, IReadOnlyDictionary<string, object> data = null)
        {
            var r = await SetLeaderboardPlayerDataAsync(code, data);
            LogApiResult(ApiLogTags.LeaderboardSetPlayerData, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <inheritdoc cref="DeleteMyLeaderboardScoreAsync"/>
        public static async Task<SupabaseResult> TryDeleteMyLeaderboardScoreAsync(string code)
        {
            var r = await DeleteMyLeaderboardScoreAsync(code);
            LogApiResult(ApiLogTags.LeaderboardDeleteMyScore, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <inheritdoc cref="ReportMatchResultAsync"/>
        public static async Task<SupabaseResult<MatchResultReportOutcome>> TryReportMatchResultAsync(
            string sessionId, string gameCode, bool isWin, string opponentAccountId, double? score = null)
        {
            var r = await ReportMatchResultAsync(sessionId, gameCode, isWin, opponentAccountId, score);
            return LogAndReturnResult(ApiLogTags.MatchResultReport, r);
        }

        /// <inheritdoc cref="ReportSoloMatchResultAsync"/>
        public static async Task<SupabaseResult> TryReportSoloMatchResultAsync(
            string sessionId, string gameCode, bool isWin, double? score = null)
        {
            var r = await ReportSoloMatchResultAsync(sessionId, gameCode, isWin, score);
            LogApiResult(ApiLogTags.MatchResultReportSolo, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <inheritdoc cref="GetMatchStatsAsync"/>
        public static async Task<SupabaseResult<MatchStats>> TryGetMatchStatsAsync(string gameCode)
        {
            var r = await GetMatchStatsAsync(gameCode);
            return LogAndReturnResult(ApiLogTags.MatchResultStats, r);
        }

        /// <inheritdoc cref="GetMatchHistoryAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<MatchRecord>>> TryGetMatchHistoryAsync(
            string gameCode = null, int limit = 20, DateTimeOffset? before = null)
        {
            var r = await GetMatchHistoryAsync(gameCode, limit, before);
            return LogAndReturnResult(ApiLogTags.MatchResultHistory, r);
        }

        /// <summary><c>ts_coupon_redeem</c> — 쿠폰 사용. 보상은 우편으로 지급됩니다.</summary>
        public static async Task<SupabaseResult> RedeemCouponAsync(string code)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Coupon.RedeemAsync(code);
        }

        /// <inheritdoc cref="RedeemCouponAsync"/>
        public static async Task<SupabaseResult> TryRedeemCouponAsync(string code)
        {
            var r = await RedeemCouponAsync(code);
            LogApiResult(ApiLogTags.CouponRedeem, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_chat_channels</c> — 사용 가능한 채팅 채널. 기본은 캐시에서 돌려줍니다.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<ChatChannelInfo>>> GetChatChannelsAsync(bool forceRefresh = false)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<ChatChannelInfo>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Chat.GetChannelsAsync(forceRefresh);
        }

        /// <summary><c>ts_chat_send</c> — 메시지 발송. 길이·차단·연속 채팅는 서버가 검사합니다.</summary>
        public static async Task<SupabaseResult<ChatSendResult>> SendChatAsync(string channelCode, string content)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<ChatSendResult>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Chat.SendAsync(channelCode, content);
        }

        /// <inheritdoc cref="GetChatChannelsAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<ChatChannelInfo>>> TryGetChatChannelsAsync(bool forceRefresh = false)
        {
            var r = await GetChatChannelsAsync(forceRefresh);
            return LogAndReturnResult(ApiLogTags.ChatChannels, r);
        }

        /// <inheritdoc cref="SendChatAsync"/>
        public static async Task<SupabaseResult<ChatSendResult>> TrySendChatAsync(string channelCode, string content)
        {
            var r = await SendChatAsync(channelCode, content);
            return LogAndReturnResult(ApiLogTags.ChatSend, r);
        }

        /// <summary><c>ts_chat_send_lobby</c> — 로비 참가자끼리 보는 대화에 발송. 수락해 들어온 멤버만 가능합니다.</summary>
        public static async Task<SupabaseResult<ChatSendResult>> SendLobbyChatAsync(string lobbyId, string content)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<ChatSendResult>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Chat.SendLobbyAsync(lobbyId, content);
        }

        /// <inheritdoc cref="SendLobbyChatAsync"/>
        public static async Task<SupabaseResult<ChatSendResult>> TrySendLobbyChatAsync(string lobbyId, string content)
        {
            var r = await SendLobbyChatAsync(lobbyId, content);
            return LogAndReturnResult(ApiLogTags.ChatSendLobby, r);
        }

        /// <summary><c>ts_chat_fetch_lobby</c> — 로비 대화 커서 조회. <paramref name="afterId"/>가 0 이하면 최근 <paramref name="limit"/>개.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<ChatMessage>>> GetLobbyChatAsync(string lobbyId, long afterId = 0, int limit = 50)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<ChatMessage>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Chat.FetchLobbyAsync(lobbyId, afterId, limit);
        }

        /// <inheritdoc cref="GetLobbyChatAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<ChatMessage>>> TryGetLobbyChatAsync(string lobbyId, long afterId = 0, int limit = 50)
        {
            var r = await GetLobbyChatAsync(lobbyId, afterId, limit);
            return LogAndReturnResult(ApiLogTags.ChatFetchLobby, r);
        }

        /// <summary><c>ts_chat_send_direct</c> — 친구에게 귓속말 발송. 친구가 아니면 실패합니다.</summary>
        public static async Task<SupabaseResult<ChatSendResult>> SendDirectChatAsync(string targetAccountId, string content)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<ChatSendResult>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Chat.SendDirectAsync(targetAccountId, content);
        }

        /// <inheritdoc cref="SendDirectChatAsync"/>
        public static async Task<SupabaseResult<ChatSendResult>> TrySendDirectChatAsync(string targetAccountId, string content)
        {
            var r = await SendDirectChatAsync(targetAccountId, content);
            return LogAndReturnResult(ApiLogTags.ChatSendDirect, r);
        }

        /// <summary><c>ts_chat_fetch_direct</c> — 특정 친구와의 대화 커서 조회. <paramref name="afterId"/>가 0 이하면 최근 <paramref name="limit"/>개.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<ChatMessage>>> GetDirectChatAsync(string targetAccountId, long afterId = 0, int limit = 50)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<ChatMessage>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Chat.FetchDirectAsync(targetAccountId, afterId, limit);
        }

        /// <inheritdoc cref="GetDirectChatAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<ChatMessage>>> TryGetDirectChatAsync(string targetAccountId, long afterId = 0, int limit = 50)
        {
            var r = await GetDirectChatAsync(targetAccountId, afterId, limit);
            return LogAndReturnResult(ApiLogTags.ChatFetchDirect, r);
        }

        /// <summary><c>ts_friend_search</c> — 닉네임 정확 일치(대소문자 무시) 검색. 친구·요청 상태도 같이 돌아옵니다.</summary>
        public static async Task<SupabaseResult<FriendSearchResult>> SearchFriendAsync(string nickname)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<FriendSearchResult>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.SearchAsync(nickname);
        }

        /// <inheritdoc cref="SearchFriendAsync"/>
        public static async Task<SupabaseResult<FriendSearchResult>> TrySearchFriendAsync(string nickname)
        {
            var r = await SearchFriendAsync(nickname);
            return LogAndReturnResult(ApiLogTags.FriendSearch, r);
        }

        /// <summary>
        /// <c>ts_friend_request_send</c> — 친구 요청 전송. 상대가 이미 나에게 보낸 요청이 있으면
        /// 즉시 상호 수락되어 <see cref="FriendRequestSendOutcome.Accepted"/>가 true로 돌아옵니다.
        /// </summary>
        public static async Task<SupabaseResult<FriendRequestSendOutcome>> SendFriendRequestAsync(string targetAccountId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<FriendRequestSendOutcome>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.SendRequestAsync(targetAccountId);
        }

        /// <inheritdoc cref="SendFriendRequestAsync"/>
        public static async Task<SupabaseResult<FriendRequestSendOutcome>> TrySendFriendRequestAsync(string targetAccountId)
        {
            var r = await SendFriendRequestAsync(targetAccountId);
            return LogAndReturnResult(ApiLogTags.FriendRequestSend, r);
        }

        /// <summary><c>ts_friend_requests_list</c> — 대기 중인 친구 요청 목록(받은 것 또는 보낸 것).</summary>
        public static async Task<SupabaseResult<IReadOnlyList<FriendRequestSummary>>> GetFriendRequestsAsync(
            FriendRequestDirection direction = FriendRequestDirection.Incoming)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<FriendRequestSummary>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.ListRequestsAsync(direction);
        }

        /// <inheritdoc cref="GetFriendRequestsAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<FriendRequestSummary>>> TryGetFriendRequestsAsync(
            FriendRequestDirection direction = FriendRequestDirection.Incoming)
        {
            var r = await GetFriendRequestsAsync(direction);
            return LogAndReturnResult(ApiLogTags.FriendRequestsList, r);
        }

        /// <summary><c>ts_friend_request_respond</c> — 받은 친구 요청을 수락하거나 거절합니다.</summary>
        public static async Task<SupabaseResult> RespondFriendRequestAsync(string requestId, bool accept)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.RespondAsync(requestId, accept);
        }

        /// <inheritdoc cref="RespondFriendRequestAsync"/>
        public static async Task<SupabaseResult> TryRespondFriendRequestAsync(string requestId, bool accept)
        {
            var r = await RespondFriendRequestAsync(requestId, accept);
            LogApiResult(ApiLogTags.FriendRequestRespond, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_friend_request_cancel</c> — 내가 보낸 대기 중 요청을 취소합니다.</summary>
        public static async Task<SupabaseResult> CancelFriendRequestAsync(string requestId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.CancelRequestAsync(requestId);
        }

        /// <inheritdoc cref="CancelFriendRequestAsync"/>
        public static async Task<SupabaseResult> TryCancelFriendRequestAsync(string requestId)
        {
            var r = await CancelFriendRequestAsync(requestId);
            LogApiResult(ApiLogTags.FriendRequestCancel, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_friends_list</c> — 내 친구 목록.</summary>
        public static async Task<SupabaseResult<IReadOnlyList<FriendSummary>>> GetFriendsAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<FriendSummary>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.ListFriendsAsync();
        }

        /// <inheritdoc cref="GetFriendsAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<FriendSummary>>> TryGetFriendsAsync()
        {
            var r = await GetFriendsAsync();
            return LogAndReturnResult(ApiLogTags.FriendsList, r);
        }

        /// <summary><c>ts_friend_limits</c> — 친구 기능 제한값(상한·간격)을 읽습니다.</summary>
        public static async Task<SupabaseResult<FriendLimits>> GetFriendLimitsAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<FriendLimits>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.GetLimitsAsync();
        }

        /// <inheritdoc cref="GetFriendLimitsAsync"/>
        public static async Task<SupabaseResult<FriendLimits>> TryGetFriendLimitsAsync()
        {
            var r = await GetFriendLimitsAsync();
            return LogAndReturnResult(ApiLogTags.FriendLimits, r);
        }

        /// <summary><c>ts_friend_remove</c> — 친구를 삭제합니다. 이후 다시 요청을 보낼 수 있습니다.</summary>
        public static async Task<SupabaseResult> RemoveFriendAsync(string friendAccountId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.RemoveAsync(friendAccountId);
        }

        /// <inheritdoc cref="RemoveFriendAsync"/>
        public static async Task<SupabaseResult> TryRemoveFriendAsync(string friendAccountId)
        {
            var r = await RemoveFriendAsync(friendAccountId);
            LogApiResult(ApiLogTags.FriendRemove, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary>
        /// <c>ts_player_block</c> — 플레이어를 차단합니다. 친구 관계·오가던 친구 요청·대기 중인 로비 초대가 함께 정리되고,
        /// 그 뒤로 서로 친구 요청·초대를 할 수 없으며 그 플레이어의 채팅이 내려오지 않습니다. 이미 차단했으면 그대로 성공.
        /// </summary>
        public static async Task<SupabaseResult> BlockPlayerAsync(string accountId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.BlockAsync(accountId);
        }

        /// <inheritdoc cref="BlockPlayerAsync"/>
        public static async Task<SupabaseResult> TryBlockPlayerAsync(string accountId)
        {
            var r = await BlockPlayerAsync(accountId);
            LogApiResult(ApiLogTags.PlayerBlock, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_player_unblock</c> — 차단을 풉니다. 차단 때 끊긴 친구 관계는 되살아나지 않습니다.</summary>
        public static async Task<SupabaseResult> UnblockPlayerAsync(string accountId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.UnblockAsync(accountId);
        }

        /// <inheritdoc cref="UnblockPlayerAsync"/>
        public static async Task<SupabaseResult> TryUnblockPlayerAsync(string accountId)
        {
            var r = await UnblockPlayerAsync(accountId);
            LogApiResult(ApiLogTags.PlayerUnblock, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_player_blocks_list</c> — 내가 차단한 플레이어 목록(최근 차단 순).</summary>
        public static async Task<SupabaseResult<IReadOnlyList<BlockedPlayer>>> GetBlockedPlayersAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<BlockedPlayer>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.ListBlocksAsync();
        }

        /// <inheritdoc cref="GetBlockedPlayersAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<BlockedPlayer>>> TryGetBlockedPlayersAsync()
        {
            var r = await GetBlockedPlayersAsync();
            return LogAndReturnResult(ApiLogTags.PlayerBlocksList, r);
        }

        /// <summary>
        /// <c>ts_player_blocked_among</c> — 넘긴 계정 중 나와 어느 쪽이든 차단이 걸린 계정만 돌려줍니다.
        /// 게임이 자체 매칭에서 짝을 고를 때 씁니다. 누가 누구를 차단했는지는 알려 주지 않습니다. 한 번에 200개까지.
        /// </summary>
        public static async Task<SupabaseResult<IReadOnlyList<string>>> GetBlockedAmongAsync(IEnumerable<string> accountIds)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<string>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.GetBlockedAmongAsync(accountIds);
        }

        /// <inheritdoc cref="GetBlockedAmongAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<string>>> TryGetBlockedAmongAsync(IEnumerable<string> accountIds)
        {
            var r = await GetBlockedAmongAsync(accountIds);
            return LogAndReturnResult(ApiLogTags.PlayerBlockedAmong, r);
        }

        /// <summary>
        /// <c>ts_player_report</c> — 플레이어를 신고합니다. 사유는 게임이 정한 짧은 코드(1~10개, 각 40자)이고 운영 콘솔에 그대로 보입니다.
        /// 채팅 메시지 id 를 넘기면 그 메시지 내용이 신고와 함께 남습니다. 같은 상대는 24시간에 한 번, 하루 20건까지.
        /// </summary>
        public static async Task<SupabaseResult> ReportPlayerAsync(
            string accountId, IEnumerable<string> reasons, string memo = null, long? chatMessageId = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.ReportAsync(accountId, reasons, memo, chatMessageId);
        }

        /// <inheritdoc cref="ReportPlayerAsync"/>
        public static async Task<SupabaseResult> TryReportPlayerAsync(
            string accountId, IEnumerable<string> reasons, string memo = null, long? chatMessageId = null)
        {
            var r = await ReportPlayerAsync(accountId, reasons, memo, chatMessageId);
            LogApiResult(ApiLogTags.PlayerReport, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary>
        /// <c>ts_public_data_set</c> — 다른 플레이어에게 보여 줄 내 공개 데이터를 통째로 바꿉니다. <typeparamref name="T"/>는 게임이 정한
        /// 꼴이고 JSON 객체로 바뀌어야 합니다. 16KB 까지. 나를 차단한 플레이어에게는 보이지 않습니다.
        /// </summary>
        public static async Task<SupabaseResult> SetPublicDataAsync<T>(T data)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.SetPublicDataAsync(data);
        }

        /// <inheritdoc cref="SetPublicDataAsync{T}"/>
        public static async Task<SupabaseResult> TrySetPublicDataAsync<T>(T data)
        {
            var r = await SetPublicDataAsync(data);
            LogApiResult(ApiLogTags.PublicDataSet, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary>
        /// <c>ts_public_data_get</c> — 플레이어의 공개 데이터와 닉네임을 읽습니다. 써 둔 것이 없으면 빈 객체로 만든 <typeparamref name="T"/>.
        /// 그 플레이어가 나를 차단했거나 탈퇴했으면 <see cref="SupabaseReason.PlayerNotFound"/>로 실패합니다.
        /// </summary>
        public static async Task<SupabaseResult<PlayerPublicData<T>>> GetPublicDataAsync<T>(string accountId)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<PlayerPublicData<T>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await Friend.GetPublicDataAsync<T>(accountId);
        }

        /// <inheritdoc cref="GetPublicDataAsync{T}"/>
        public static async Task<SupabaseResult<PlayerPublicData<T>>> TryGetPublicDataAsync<T>(string accountId)
        {
            var r = await GetPublicDataAsync<T>(accountId);
            return LogAndReturnResult(ApiLogTags.PublicDataGet, r);
        }

        /// <summary>
        /// <c>ts_match_lobby_create</c> — 매치 로비를 만들고 지정한 계정들을 초대합니다.
        /// 초대 대상은 친구가 아니어도 됩니다. 반환된 <c>SessionId</c>는 <see cref="ReportMatchResultAsync"/>의
        /// sessionId로 그대로 쓸 수 있습니다.
        /// </summary>
        public static async Task<SupabaseResult<MatchLobbyCreateOutcome>> CreateMatchLobbyAsync(
            string gameCode, IEnumerable<string> invitedAccountIds = null,
            string name = null, int? maxMembers = null, IReadOnlyDictionary<string, object> metadata = null)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<MatchLobbyCreateOutcome>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.CreateAsync(gameCode, invitedAccountIds, name, maxMembers, metadata);
        }

        /// <inheritdoc cref="CreateMatchLobbyAsync"/>
        public static async Task<SupabaseResult<MatchLobbyCreateOutcome>> TryCreateMatchLobbyAsync(
            string gameCode, IEnumerable<string> invitedAccountIds = null,
            string name = null, int? maxMembers = null, IReadOnlyDictionary<string, object> metadata = null)
        {
            var r = await CreateMatchLobbyAsync(gameCode, invitedAccountIds, name, maxMembers, metadata);
            return LogAndReturnResult(ApiLogTags.MatchLobbyCreate, r);
        }

        /// <summary><c>ts_match_lobby_invite</c> — 열려 있는 로비에 한 명을 추가 초대합니다(호스트 전용).</summary>
        public static async Task<SupabaseResult> InviteToMatchLobbyAsync(string lobbyId, string accountId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.InviteAsync(lobbyId, accountId);
        }

        /// <inheritdoc cref="InviteToMatchLobbyAsync"/>
        public static async Task<SupabaseResult> TryInviteToMatchLobbyAsync(string lobbyId, string accountId)
        {
            var r = await InviteToMatchLobbyAsync(lobbyId, accountId);
            LogApiResult(ApiLogTags.MatchLobbyInvite, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_match_lobby_respond</c> — 로비 초대에 응답합니다.</summary>
        public static async Task<SupabaseResult> RespondMatchLobbyAsync(string lobbyId, bool accept)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.RespondAsync(lobbyId, accept);
        }

        /// <inheritdoc cref="RespondMatchLobbyAsync"/>
        public static async Task<SupabaseResult> TryRespondMatchLobbyAsync(string lobbyId, bool accept)
        {
            var r = await RespondMatchLobbyAsync(lobbyId, accept);
            LogApiResult(ApiLogTags.MatchLobbyRespond, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_match_lobby_leave</c> — 로비를 나갑니다. 호스트가 나가면 로비 전체가 취소됩니다.</summary>
        public static async Task<SupabaseResult> LeaveMatchLobbyAsync(string lobbyId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.LeaveAsync(lobbyId);
        }

        /// <inheritdoc cref="LeaveMatchLobbyAsync"/>
        public static async Task<SupabaseResult> TryLeaveMatchLobbyAsync(string lobbyId)
        {
            var r = await LeaveMatchLobbyAsync(lobbyId);
            LogApiResult(ApiLogTags.MatchLobbyLeave, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary>
        /// <c>ts_match_lobby_set_member_meta</c> — 참가자 칸을 통째로 바꿉니다. 호스트는 누구 것이든,
        /// 참가자는 자기 것만. 팀·진영·준비 상태 등 의미는 게임이 정합니다.
        /// </summary>
        public static async Task<SupabaseResult> SetMatchLobbyMemberMetaAsync(
            string lobbyId, string accountId, IReadOnlyDictionary<string, object> metadata)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.SetMemberMetaAsync(lobbyId, accountId, metadata);
        }

        /// <inheritdoc cref="SetMatchLobbyMemberMetaAsync"/>
        public static async Task<SupabaseResult> TrySetMatchLobbyMemberMetaAsync(
            string lobbyId, string accountId, IReadOnlyDictionary<string, object> metadata)
        {
            var r = await SetMatchLobbyMemberMetaAsync(lobbyId, accountId, metadata);
            LogApiResult(ApiLogTags.MatchLobbySetMemberMeta, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_match_lobby_start</c> — 로비 시작을 알립니다(호스트 전용). 실제 접속·연결은 게임이 처리합니다.</summary>
        public static async Task<SupabaseResult> StartMatchLobbyAsync(string lobbyId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.StartAsync(lobbyId);
        }

        /// <inheritdoc cref="StartMatchLobbyAsync"/>
        public static async Task<SupabaseResult> TryStartMatchLobbyAsync(string lobbyId)
        {
            var r = await StartMatchLobbyAsync(lobbyId);
            LogApiResult(ApiLogTags.MatchLobbyStart, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary><c>ts_match_lobby_cancel</c> — 로비를 취소합니다(호스트 전용).</summary>
        public static async Task<SupabaseResult> CancelMatchLobbyAsync(string lobbyId)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.CancelAsync(lobbyId);
        }

        /// <inheritdoc cref="CancelMatchLobbyAsync"/>
        public static async Task<SupabaseResult> TryCancelMatchLobbyAsync(string lobbyId)
        {
            var r = await CancelMatchLobbyAsync(lobbyId);
            LogApiResult(ApiLogTags.MatchLobbyCancel, r.IsSuccess, r.ErrorCode, errorOnFail: !IsExpectedFailureReason(r.ErrorCode));
            return r;
        }

        /// <summary>
        /// <c>ts_match_lobby_list_my</c> — 내가 호스트거나 멤버인 진행 중 로비 목록. 알림이 폴링 전제이므로
        /// 주기적으로 호출해 초대 수락·시작·취소 등 상태 변화를 감지하세요.
        /// </summary>
        public static async Task<SupabaseResult<IReadOnlyList<MatchLobbySummary>>> ListMatchLobbiesAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<IReadOnlyList<MatchLobbySummary>>.Fail(ready.ErrorCode ?? SupabaseErrorCode.NotSignedIn);

            return await MatchLobby.ListMyAsync();
        }

        /// <inheritdoc cref="ListMatchLobbiesAsync"/>
        public static async Task<SupabaseResult<IReadOnlyList<MatchLobbySummary>>> TryListMatchLobbiesAsync()
        {
            var r = await ListMatchLobbiesAsync();
            return LogAndReturnResult(ApiLogTags.MatchLobbyListMy, r);
        }

        /// <inheritdoc cref="GetUnclaimedMailCountAsync"/>
        public static async Task<SupabaseResult<int>> TryGetUnclaimedMailCountAsync(string category = null)
        {
            var r = await GetUnclaimedMailCountAsync(category);
            return LogAndReturnResult(ApiLogTags.MailboxUnclaimedCount, r);
        }

        /// <summary>
        /// 로그인 직후 <c>user_data</c> 테이블에 본인 행이 존재하도록 보장합니다.
        /// DB RPC: <c>ts_ensure_my_row(table, user_id)</c>.
        /// </summary>
        public static async Task<SupabaseResult<bool>> EnsureMyRowAsync<T>()
        {
            var ready = await EnsureReadySessionForSaveAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            var accountId = ready.Data?.User?.Id;
            var tokenSent = LocalSessionTokenFor(accountId) != null;
            return AfterSave(await UserSaves.EnsureMyRowAsync<T>(), accountId, tokenSent);
        }

        /// <summary>운영 콘솔이 내 저장 데이터를 초기화한 뒤 아직 아무 저장도 없으면 그 초기화 시각을, 아니면 null을 돌려줍니다.</summary>
        public static async Task<SupabaseResult<string>> TryGetUserDataPendingResetAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<string>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await UserSaves.GetPendingResetAsync();
        }

        /// <summary>
        /// 변경된 컬럼만 부분 저장(PATCH)합니다. <paramref name="tableName"/>은 대상 테이블을 명시합니다.
        /// </summary>
        public static async Task<SupabaseResult<bool>> PatchUserDataAsync(
            string tableName,
            Dictionary<string, object> patch,
            bool ensureRow = true,
            bool setUpdatedAtIsoUtc = true)
        {
            var ready = await EnsureReadySessionForSaveAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            var accountId = ready.Data?.User?.Id;
            var tokenSent = LocalSessionTokenFor(accountId) != null;
            return AfterSave(await UserSaves.PatchAsync(tableName, patch, ensureRow, setUpdatedAtIsoUtc), accountId, tokenSent);
        }

        /// <summary>
        /// 이전 스냅샷과 비교해 변경된 컬럼만 PATCH합니다.
        /// </summary>
        /// <param name="sentColumns">null이 아니면 이번 요청에 담는 칸 이름을 채웁니다.</param>
        public static async Task<SupabaseResult<bool>> PatchUserDataDiffAsync<T>(
            T previous,
            T current,
            bool ensureRow = true,
            bool setUpdatedAtIsoUtc = true,
            ICollection<string> sentColumns = null)
        {
            var ready = await EnsureReadySessionForSaveAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            var accountId = ready.Data?.User?.Id;
            var tokenSent = LocalSessionTokenFor(accountId) != null;
            return AfterSave(await UserSaves.PatchDiffAsync(previous, current, ensureRow, setUpdatedAtIsoUtc, sentColumns), accountId, tokenSent);
        }

        /// <summary>
        /// 다른 사용자의 공개 displayName을 조회합니다. <paramref name="userId"/>는 DB <c>profiles.user_id</c>(OAuth <c>sub</c> 등 안정 id)입니다.
        /// 서버 단절 정책상 로그인 세션이 필요합니다.
        /// </summary>
        public static async Task<SupabaseResult<string>> GetPublicNameAsync(string userId)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<string>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await _bootstrap.PublicProfileService.GetNameAsync(_currentSession?.AccessToken ?? "", userId);
        }

        /// <summary>현재 로그인 사용자의 displayName을 설정합니다(유니크 강제 + auth metadata 동기화).</summary>
        public static async Task<SupabaseResult<bool>> SetNameAsync(string displayName)
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            if (_bootstrap?.EdgeFunctionsService == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            var norm = string.IsNullOrWhiteSpace(displayName) ? string.Empty : displayName.Trim();

            // 현재 닉네임과 동일하면 네트워크 없이 바로 성공(no_change)
            var current = _currentSession?.User?.Name;
            if (!string.IsNullOrEmpty(current) && string.Equals(current, norm, StringComparison.OrdinalIgnoreCase))
                return SupabaseResult<bool>.Success(false); // false = no_change (변경 없음)

            var userId = _currentSession?.User?.PlayerUserId;
            var request = new NameSetRequest
            {
                display_name = norm,
                user_id = string.IsNullOrWhiteSpace(userId) ? null : userId.Trim()
            };

            var result = await _bootstrap.EdgeFunctionsService.InvokeAsync<NameSetResponse>(
                "displayname-set",
                _currentSession?.AccessToken ?? "",
                request);

            if (result == null || !result.IsSuccess || result.Data == null)
                return SupabaseResult<bool>.Fail(
                    ExtractEdgeFunctionReason(result?.ErrorCode) ?? result?.ErrorCode ?? "display_name_set_failed");

            if (!result.Data.ok)
                return SupabaseResult<bool>.Fail(string.IsNullOrWhiteSpace(result.Data.reason) ? "display_name_set_failed" : result.Data.reason);

            // 세션 캐시 갱신 — 다음 호출에서 동일 닉네임 재설정 시 네트워크 생략
            if (_currentSession?.User != null)
            {
                if (_currentSession.User.user_metadata == null)
                    _currentSession.User.user_metadata = new SupabaseUserMetadata();
                _currentSession.User.user_metadata.displayName = norm;
            }

            // 로그인 도중(결과를 게임에 넘기기 전) 바꾼 경우 — 나누 런타임이 로그인 직후 나누 닉네임으로 덮어쓴다.
            // 로그인 결과의 프로필은 그보다 먼저 담겨 있어, 고치지 않으면 게임이 옛 이름을 받는다.
            if (!ReferenceEquals(_pendingSignInProfile, PublicProfile.Empty))
                _pendingSignInProfile = new PublicProfile(
                    _pendingSignInProfile.ProfileRowId, _pendingSignInProfile.PlayerUserId, norm,
                    _pendingSignInProfile.WithdrawnAtIso, _pendingSignInProfile.ServerCode);

            return SupabaseResult<bool>.Success(true); // true = 실제 변경됨
        }

        /// <inheritdoc cref="GetPublicNameAsync"/>
        public static async Task<SupabaseResult<string>> TryGetPublicNameAsync(string userId)
        {
            var r = await GetPublicNameAsync(userId);
            return LogAndReturnResult(ApiLogTags.ProfilePublicNameGet, r);
        }

        /// <inheritdoc cref="SetNameAsync"/>
        public static async Task<SupabaseResult<string>> TrySetNameAsync(string displayName)
        {
            var r = _interceptSetName != null
                ? await _interceptSetName(displayName, () => TrySetNameSdkOnlyAsync(displayName))
                : await TrySetNameSdkOnlyAsync(displayName);

            // 성공 시 적용된(정규화) 닉네임을 실어 반환한다(게임이 보관 프로필의 이름을 교체).
            var norm = string.IsNullOrWhiteSpace(displayName) ? string.Empty : displayName.Trim();
            return r.IsSuccess
                ? SupabaseResult<string>.Success(norm)
                : SupabaseResult<string>.Fail(r.ErrorCode, r.BanInfo);
        }

        /// <summary><see cref="SetNameAsync"/>의 인터셉터 미경유 본체. 변경/no_change를 구분해 로그를 남깁니다.</summary>
        private static async Task<SupabaseResult> TrySetNameSdkOnlyAsync(string displayName)
        {
            var norm = string.IsNullOrWhiteSpace(displayName) ? string.Empty : displayName.Trim();
            var r = await SetNameAsync(displayName);
            if (!r.IsSuccess)
            {
                var code = r.ErrorCode?.Trim() ?? "unknown_error";
                LogApiResult(ApiLogTags.ProfileMyNameSet, false, code, errorOnFail: !IsExpectedFailureReason(code));
                return SupabaseResult.Fail(r.ErrorCode);
            }
            if (_enableApiResultLogs)
            {
                // r.Data == false  → no_change (현재 닉네임과 동일, 네트워크 생략)
                // r.Data == true   → 실제 변경 성공
                if (r.Data)
                    Debug.Log($"[{ApiLogTags.ProfileMyNameSet}] Success: \"{norm}\"");
                else
                    Debug.Log($"[{ApiLogTags.ProfileMyNameSet}] No Change: \"{norm}\"");
            }
            return SupabaseResult.Ok;
        }

        /// <summary>displayName이 사용 가능한지 조회합니다(유니크 체크). 로그인 중이면 현재 계정이 이미 쓰는 이름은 사용 가능으로 처리합니다.</summary>
        public static async Task<SupabaseResult<bool>> IsNameAvailableAsync(string displayName)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            var selfAccountId = _currentSession?.User?.Id;
            var accessToken = _currentSession?.AccessToken ?? "";

            return await _bootstrap.PublicProfileService.IsNameAvailableAsync(accessToken, displayName, selfAccountId);
        }

        /// <inheritdoc cref="IsNameAvailableAsync"/>
        public static async Task<SupabaseResult> TryIsNameAvailableAsync(string displayName)
        {
            var norm = string.IsNullOrWhiteSpace(displayName) ? string.Empty : displayName.Trim();

            // 현재 닉네임과 동일하면 API 생략 — Set 단계에서 no_change 처리되므로 로그도 생략
            var current = _currentSession?.User?.Name;
            if (!string.IsNullOrEmpty(current) && string.Equals(current, norm, StringComparison.OrdinalIgnoreCase))
                return SupabaseResult.Ok;

            var r = await IsNameAvailableAsync(displayName);
            if (r == null || !r.IsSuccess)
            {
                var code = r?.ErrorCode ?? "unknown";
                LogApiResult(ApiLogTags.ProfileNameAvailable, false, code, errorOnFail: !IsExpectedFailureReason(code));
                return SupabaseResult.Fail(code);
            }

            if (!r.Data)
            {
                if (_enableApiResultLogs)
                    Debug.LogWarning($"[{ApiLogTags.ProfileNameAvailable}] Taken: \"{norm}\"");
                return SupabaseResult.Fail(SupabaseErrorCode.NameTaken);
            }

            if (_enableApiResultLogs)
                Debug.Log($"[{ApiLogTags.ProfileNameAvailable}] Available: \"{norm}\"");
            return SupabaseResult.Ok;
        }

        /// <summary>
        /// 이 기기에서 접속할 서버 코드를 저장합니다. 로그인 시 DB 서버가 이 코드와 다르면 SDK가 이주시킵니다.
        /// 이미 로그인한 상태에서 바꾸면 다음 로그인부터 적용됩니다.
        /// </summary>
        public static SupabaseResult TrySetServerCode(string serverCode)
        {
            if (string.IsNullOrWhiteSpace(serverCode))
            {
                LogApiResult(ApiLogTags.ProfileServerSelect, false, SupabaseErrorCode.ServerCodeEmpty);
                return SupabaseResult.Fail(SupabaseErrorCode.ServerCodeEmpty);
            }

            SetCurrentServerCode(serverCode);
            LogApiResult(ApiLogTags.ProfileServerSelect, true, serverCode.Trim());
            return SupabaseResult.Ok;
        }

        /// <summary>로컬에 선택된 서버 코드를 저장합니다(예: GLOBAL, KR1). 다음 로그인/복구 흐름에서 사용됩니다.</summary>
        private static void SetCurrentServerCode(string serverCode)
        {
            if (string.IsNullOrWhiteSpace(serverCode))
                return;

            PlayerPrefs.SetString(CurrentServerCodeKey, serverCode.Trim());
            PlayerPrefs.Save();
        }

        /// <summary>현재 로컬에 선택된 서버 코드. 없으면 설정 기본값(<c>SupabaseSettings.defaultServerCode</c>)을 반환합니다.</summary>
        public static string GetCurrentServerCode()
        {
            var local = PlayerPrefs.GetString(CurrentServerCodeKey, null);
            if (string.IsNullOrWhiteSpace(local) == false)
                return local.Trim();

            var fromSettings = _bootstrap?.DefaultServerCode;
            return string.IsNullOrWhiteSpace(fromSettings) ? "GLOBAL" : fromSettings.Trim();
        }

        /// <summary>DB에 기록된 내 <c>profiles.server_id</c>에 대응하는 서버 코드를 조회합니다(RPC <c>ts_my_server_id</c>).</summary>
        public static async Task<SupabaseResult<ServerInfo>> GetServerInfoAsync()
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<ServerInfo>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            var svc = _bootstrap?.PublicProfileService;
            if (svc == null)
                return SupabaseResult<ServerInfo>.Fail(SupabaseErrorCode.NotInitialized);

            return await svc.GetMyServerIdAsync(_currentSession.AccessToken);
        }

        /// <inheritdoc cref="GetServerInfoAsync"/>
        public static async Task<SupabaseResult<ServerInfo>> TryGetServerInfoAsync()
        {
            var r = await GetServerInfoAsync();
            return LogAndReturnResult(ApiLogTags.ProfileMyServerGet, r);
        }

        /// <summary>공개 프로필(닉네임·탈퇴 시각)을 한 번에 조회합니다. <paramref name="userId"/>는 <c>profiles.user_id</c>(안정 플레이어 id)입니다.</summary>
        public static async Task<SupabaseResult<PublicProfile>> GetPublicProfileAsync(string userId)
        {
            var ready = await EnsureReadySessionForReadAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<PublicProfile>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            return await _bootstrap.PublicProfileService.GetProfileAsync(_currentSession.AccessToken, userId);
        }

        /// <inheritdoc cref="GetPublicProfileAsync"/>
        public static async Task<SupabaseResult<PublicProfile>> TryGetPublicProfileAsync(string userId)
        {
            var r = await GetPublicProfileAsync(userId);
            return LogAndReturnResult(ApiLogTags.ProfileSnapshotGet, r);
        }

        /// <summary>
        /// 운영 콘솔에서 정한 탈퇴 유예 기간으로 <c>withdrawn_at</c>을 서버에서 예약합니다.
        /// 삭제 시각은 유예가 끝난 다음 자정(운영 콘솔에서 정한 시간대)이고, 서버가 그 직후 지웁니다.
        /// 요청이 성공하면 앱에서도 즉시 로그아웃 상태로 전환합니다(자동 로그인 방지).
        /// 철회용 <c>cancel_token</c>은 여기서 발급하지 않습니다. <b>탈퇴 예약(유예) 중인 계정으로 로그인</b>하면 SDK가 Edge Function으로 토큰을 발급·로컬에 저장한 뒤 세션을 정리합니다(게이트).
        /// 그 다음 <see cref="RedeemWithdrawalCancelAsync"/>로 철회할 수 있습니다. 다른 기기에서 로그인해도 그 기기에 토큰이 저장됩니다.
        /// 바로 지우려면 <see cref="DeleteAccountNowAsync"/>를 씁니다.
        /// </summary>
        public static async Task<SupabaseResult<bool>> RequestWithdrawalAsync()
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            if (_bootstrap?.PublicProfileService == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            var request = await _bootstrap.PublicProfileService.RequestWithdrawalAsync(_currentSession.AccessToken);

            if (request == null || !request.IsSuccess)
                return SupabaseResult<bool>.Fail(request?.ErrorCode ?? "withdrawal_request_failed");

            // 로컬 refresh_token을 지우기 전에 서버에 복구용 refresh를 남겨, 다음 익명 로그인 시 동일 auth 계정으로 복구되게 합니다.
            await TryUpsertAnonymousRecoveryTokenAsync(_currentSession);

            // 애플은 탈퇴를 누른 그 자리에서 애플 연결이 끊기길 요구한다(심사자는 탈퇴 직후 설정 앱의 "Apple로 로그인"
            // 목록을 본다). 유예 끝까지 미루지 않는다 — 탈퇴를 취소하려 애플로 다시 로그인하면 같은 계정으로 돌아온다.
            // 세션을 지우기 전에 불러야 한다(서버가 누구의 토큰인지 JWT 로 안다).
            // 로컬 세션의 연동 정보로 거르지 않는다 — 다른 기기에서 애플을 연동했으면 이 기기 정보가 낡았다.
            // 보관한 토큰이 없으면 서버가 바로 no_token 으로 끝낸다.
            await TryRevokeAppleTokenAsync("계정 최종 삭제 때 다시 시도합니다");

            // 유예 여부와 무관하게, "탈퇴 예약을 건 계정"은 항상 수동 로그인 UX를 타도록 즉시 로그아웃 처리합니다.
            ClearSession(clearStorage: true, deleteUserSessionRow: true);

            return SupabaseResult<bool>.Success(true);
        }

        /// <inheritdoc cref="RequestWithdrawalAsync"/>
        public static async Task<SupabaseResult> TryRequestWithdrawalAsync()
        {
            if (_interceptRequestWithdrawal != null)
                return await _interceptRequestWithdrawal(async () => {
                    var r = await RequestWithdrawalAsync();
                    return LogAndReturn(ApiLogTags.ProfileWithdrawnRequest, r);
                });
            var r2 = await RequestWithdrawalAsync();
            return LogAndReturn(ApiLogTags.ProfileWithdrawnRequest, r2);
        }

        /// <summary>
        /// 로그인한 계정을 그 자리에서 삭제합니다(즉시 탈퇴). 유예·취소가 없어 되돌릴 수 없습니다.
        /// 서버(<c>withdrawal-now</c>)가 Sign in with Apple 연결을 끊고 계정을 지운 뒤, 앱도 로그아웃 상태로 바꿉니다.
        /// 유예를 두는 탈퇴는 <see cref="RequestWithdrawalAsync"/>를 씁니다.
        /// </summary>
        public static async Task<SupabaseResult<bool>> DeleteAccountNowAsync()
        {
            var ready = await EnsureReadySessionAsync();
            if (!ready.IsSuccess)
                return SupabaseResult<bool>.Fail(ready.ErrorCode ?? "auth_not_signed_in");

            if (_bootstrap?.EdgeFunctionsService == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            // 게스트면 이 기기의 복구 쪽지가 지금 계정 것이다 — 남기면 다음 게스트 로그인이 지워진 계정으로 복구를 시도한다.
            // 게스트가 아니면 지우지 않는다: 이 함수는 기기 단위라, 같은 기기의 다른 게스트 쪽지까지 지운다.
            // 직전 복구가 실패해 쪽지를 지키는 중이면 그 쪽지는 이전 게스트 것이라 손대지 않는다.
            var removedRecoveryNote = false;
            if (IsAnonymousSession(_currentSession) && !KeepExistingAnonymousRecoveryNote)
            {
                await TryDeleteAnonymousRecoveryForCurrentDeviceAsync();
                removedRecoveryNote = true;
            }

            var result = await _bootstrap.EdgeFunctionsService.InvokeAsync<WithdrawalNowResponse>(
                _withdrawalNowFunctionName,
                _currentSession.AccessToken,
                new WithdrawalNowRequest());

            if (result == null || !result.IsSuccess || result.Data == null || !result.Data.deleted)
            {
                Debug.LogWarning("[Supabase] 즉시 탈퇴 실패: " + (result?.Data?.reason ?? result?.ErrorCode ?? "unknown"));
                // 계정이 그대로 남았다 — 지운 복구 쪽지를 바로 되살린다(안 그러면 다음 토큰 갱신까지 이 게스트를 복구할 수 없다).
                if (removedRecoveryNote)
                    await TryUpsertAnonymousRecoveryTokenAsync(_currentSession);
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.AccountDeleteFailed);
            }

            // 계정이 이미 없다 — 서버 세션 행·로그아웃 요청은 보내지 않고 로컬만 정리한다.
            ClearStoredWithdrawalGateStatus();
            ClearStoredWithdrawalCancelToken();
            ClearSession(clearStorage: true, deleteUserSessionRow: false);
            return SupabaseResult<bool>.Success(true);
        }

        /// <inheritdoc cref="DeleteAccountNowAsync"/>
        public static async Task<SupabaseResult> TryDeleteAccountNowAsync()
        {
            if (_interceptDeleteAccountNow != null)
                return await _interceptDeleteAccountNow(async () => {
                    var r = await DeleteAccountNowAsync();
                    return LogAndReturn(ApiLogTags.ProfileDeleteNow, r);
                });
            var r2 = await DeleteAccountNowAsync();
            return LogAndReturn(ApiLogTags.ProfileDeleteNow, r2);
        }


        /// <summary>
        /// 철회 전용 토큰으로 탈퇴 예약을 해제합니다.
        /// 토큰을 넘기지 않으면 로컬에 저장된 토큰을 사용합니다.
        /// </summary>
        public static async Task<SupabaseResult<bool>> RedeemWithdrawalCancelAsync(string cancelToken = null)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            if (_bootstrap?.EdgeFunctionsService == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized);

            var token = string.IsNullOrWhiteSpace(cancelToken)
                ? ReadStoredWithdrawalCancelToken()
                : cancelToken.Trim();
            if (string.IsNullOrWhiteSpace(token))
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.WithdrawalCancelTokenEmpty);

            var result = await _bootstrap.EdgeFunctionsService.InvokeAsync<WithdrawalCancelRedeemResponse>(
                WithdrawalCancelRedeemFunctionName,
                accessToken: null,
                requestBody: new WithdrawalCancelRedeemRequest { cancel_token = token });

            if (result == null || !result.IsSuccess || result.Data == null)
            {
                var err = result?.ErrorCode ?? "withdrawal_cancel_redeem_failed";
                if (err.IndexOf("Missing authorization header", StringComparison.OrdinalIgnoreCase) >= 0)
                    return SupabaseResult<bool>.Fail(SupabaseErrorCode.WithdrawalCancelJwtVerifyMustBeOff);

                return SupabaseResult<bool>.Fail(result?.ErrorCode ?? "withdrawal_cancel_redeem_failed");
            }

            if (!result.Data.ok)
                return SupabaseResult<bool>.Fail(string.IsNullOrWhiteSpace(result.Data.reason) ? "withdrawal_cancel_redeem_failed" : result.Data.reason);

            ClearStoredWithdrawalCancelToken();
            ClearStoredWithdrawalGateStatus();
            return SupabaseResult<bool>.Success(true);
        }

        /// <inheritdoc cref="RedeemWithdrawalCancelAsync"/>
        public static async Task<SupabaseResult> TryRedeemWithdrawalCancelAsync(string cancelToken = null)
        {
            // 취소할 토큰이 없으면 인터셉터(나누 복구)도 부르지 않는다. 먼저 부르면 나누만 취소되고
            // Supabase 예약은 WithdrawalCancelTokenEmpty 로 남아 양쪽이 갈라진다(로그인을 멈춘 경로는 토큰을 발급하지 않는다).
            if (string.IsNullOrWhiteSpace(cancelToken) && string.IsNullOrWhiteSpace(ReadStoredWithdrawalCancelToken()))
                return LogAndReturn(ApiLogTags.ProfileWithdrawalCancelRedeem,
                    SupabaseResult<bool>.Fail(SupabaseErrorCode.WithdrawalCancelTokenEmpty));

            if (_interceptRedeemWithdrawalCancel != null)
                return await _interceptRedeemWithdrawalCancel(async () => {
                    var r = await RedeemWithdrawalCancelAsync(cancelToken);
                    return LogAndReturn(ApiLogTags.ProfileWithdrawalCancelRedeem, r);
                });
            var r2 = await RedeemWithdrawalCancelAsync(cancelToken);
            return LogAndReturn(ApiLogTags.ProfileWithdrawalCancelRedeem, r2);
        }

        /// <summary>
        /// 로컬에 저장된 탈퇴 게이트 상태를 반환합니다(로그아웃 이후 안내 UI용).
        /// </summary>
        public static WithdrawalStatus GetStoredWithdrawalGateStatus()
        {
            var displayName = PlayerPrefs.GetString(WithdrawalGateNameKey, string.Empty);
            var withdrawnAt = PlayerPrefs.GetString(WithdrawalGateWithdrawnAtKey, null);
            var serverNow = PlayerPrefs.GetString(WithdrawalGateServerNowKey, null);
            var seconds = PlayerPrefs.GetString(WithdrawalGateSecondsRemainingKey, "0");
            if (!long.TryParse(seconds, out var remaining))
                remaining = 0;

            var scheduled = string.IsNullOrWhiteSpace(withdrawnAt) == false && remaining > 0;
            return new WithdrawalStatus(displayName, withdrawnAt, serverNow, scheduled, remaining);
        }

        /// <summary>Remote Config 캐시·구독·서버 동기화 퍼사드.</summary>
        /// <remarks>
        /// 서버 요청 시 액세스 토큰이 있으면 전달됩니다(정책에 따라 익명/로그인 모두 가능한 경우가 많음).
        /// </remarks>
        internal static RemoteConfigFacade RemoteConfig
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                // 리스너가 물려 있어 로그인·재초기화에도 새로 만들지 않는다. 그래서 서비스도 그때그때 읽는다.
                return _remoteConfig ??= new RemoteConfigFacade(
                    () => _bootstrap.RemoteConfigService,
                    () => _currentSession?.AccessToken);
            }
        }

        /// <summary>
        /// Remote Config를 서버와 맞춘 뒤 역직렬화합니다.
        /// 폴링이 활성화된 키는 폴링이 갱신을 담당하며, 그 외 키는 <paramref name="maxStale"/> 초과 시 읽기 시점에 백그라운드 갱신이 트리거됩니다(기본 300초).
        /// 폴링 설정은 <see cref="SetRemoteConfigKeyPolling"/>을 사용합니다.
        /// </summary>
        public static async Task<SupabaseResult<T>> GetRemoteConfigAsync<T>(string key, int maxStale = 0) where T : class, new()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<T>.Fail(SupabaseErrorCode.NotInitialized);

            return await RemoteConfig.GetTypedAsync<T>(key, maxStale);
        }

        /// <summary>
        /// Remote Config를 가져옵니다. 캐시가 없거나 만료된 경우 서버에서 직접 기다린 후 신선한 값을 반환합니다.
        /// </summary>
        internal static async Task<SupabaseResult<T>> GetRemoteConfigFreshAsync<T>(string key, int maxStale = 0) where T : class, new()
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<T>.Fail(SupabaseErrorCode.NotInitialized);

            return await RemoteConfig.GetTypedFreshAsync<T>(key, maxStale);
        }

        /// <summary>
        /// 폴링 기반 반응형 RemoteConfig 구독을 생성합니다. 값이 갱신될 때마다 onChange가 호출됩니다.
        /// </summary>
        /// <param name="key">remote_config 테이블의 key 값.</param>
        /// <param name="pollInterval">폴링 주기(초).</param>
        /// <param name="onChange">값이 갱신될 때 호출되는 콜백.</param>
        /// <param name="invokeIfCached">생성 시 캐시에 값이 있으면 즉시 콜백 호출 여부.</param>
        public static RemoteConfigListener<T> CreateRemoteConfigListener<T>(
            string key, float pollInterval, Action<T> onChange, bool invokeIfCached = true)
            where T : class, new()
        {
            return new RemoteConfigListener<T>(key, pollInterval, onChange, invokeIfCached);
        }

        /// <summary>특정 key의 폴링 주기를 코드에서 덮어씁니다.</summary>
        /// <param name="key"><c>remote_config</c> 테이블의 key 값.</param>
        /// <param name="interval">폴링 주기(초). 0 이하면 해당 key의 폴링을 중지합니다.</param>
        internal static void SetRemoteConfigKeyPolling(string key, float interval)
        {
            if (IsInitialized)
                RemoteConfig.SetKeyPollIntervalOverride(key, interval);
        }

        /// <summary>특정 key 값이 바뀔 때마다 콜백을 호출합니다(캐시에 객체 루트 JSON이 있을 때).</summary>
        public static void SubscribeRemoteConfig(string key, Action<string> onValueChanged, bool invokeIfCached = true)
        {
            RemoteConfig.Subscribe(key, onValueChanged, invokeIfCached);
        }

        /// <summary><see cref="SubscribeRemoteConfig"/>에서 등록한 콜백을 제거합니다.</summary>
        public static void UnsubscribeRemoteConfig(string key, Action<string> onValueChanged)
        {
            RemoteConfig.Unsubscribe(key, onValueChanged);
        }

        /// <summary>Supabase Edge Functions 호출 퍼사드(로그인 세션의 액세스 토큰 사용).</summary>
        internal static ServerFunctionsFacade Functions
        {
            get
            {
                EnsureInitializedOrBootstrapSync();
                if (_bootstrap == null)
                    throw new InvalidOperationException("SupabaseSDK is not initialized. Call SupabaseUnityBootstrap.Initialize first.");

                return _functions ??= new ServerFunctionsFacade(
                    _bootstrap.EdgeFunctionsService,
                    () => _currentSession);
            }
        }

        /// <summary>구글 플레이 인앱 상품 영수증을 서버에서 검증합니다.</summary>
        /// <param name="purchaseToken">Google Play 구매 토큰.</param>
        /// <param name="productId">상품 ID.</param>
        /// <param name="packageName">앱 패키지명. <c>null</c>이면 <see cref="UnityEngine.Application.identifier"/>를 사용합니다.</param>
        /// <param name="priceAmount">결제 금액 정수. Unity IAP <c>Product.metadata.localizedPrice</c>를 long으로 변환한 값. 0이면 미제공.</param>
        /// <param name="priceCurrency">ISO 4217 통화 코드 (예: "KRW", "USD"). Unity IAP <c>Product.metadata.isoCurrencyCode</c>. null이면 미제공.</param>
        /// <param name="rawReceipt">Unity IAP 영수증 원문. SDK 검증에는 쓰지 않고 외부 결제 서버 인터셉터에만 전달합니다.</param>
        public static async Task<SupabaseResult<GooglePlayPurchaseResponse>> VerifyGooglePlayPurchaseAsync(
            string purchaseToken,
            string productId,
            string packageName    = null,
            long   priceAmount    = 0,
            string priceCurrency  = null,
            string rawReceipt     = null)
        {
            var finalPackageName = packageName ?? UnityEngine.Application.identifier;
            var req = new GooglePlayPurchaseRequest
            {
                purchase_token = purchaseToken,
                product_id     = productId,
                package_name   = finalPackageName,
                price_amount   = priceAmount,
                price_currency = priceCurrency,
            };

            if (_interceptIAPGoogle != null)
                return await _interceptIAPGoogle(purchaseToken, productId, priceAmount, priceCurrency, rawReceipt,
                    () => Functions.InvokeAsync<GooglePlayPurchaseResponse>(_purchaseVerifyGoogleFunctionName, req, requireAuth: true));

            return await Functions.InvokeAsync<GooglePlayPurchaseResponse>(
                _purchaseVerifyGoogleFunctionName, req, requireAuth: true);
        }

        /// <summary><see cref="VerifyGooglePlayPurchaseAsync"/>를 호출하고 성공 시 응답을 반환, 실패 시 <c>default</c>를 반환합니다.</summary>
        public static async Task<(bool success, GooglePlayPurchaseResponse value)> TryVerifyGooglePlayPurchaseAsync(
            string purchaseToken,
            string productId,
            string packageName    = null,
            long   priceAmount    = 0,
            string priceCurrency  = null,
            string rawReceipt     = null)
        {
            const string tag = "[Supabase.Purchase.VerifyGoogle]";
            var result = await VerifyGooglePlayPurchaseAsync(purchaseToken, productId, packageName, priceAmount, priceCurrency, rawReceipt);
            if (!result.IsSuccess)
            {
                if (_enableApiResultLogs)
                    Debug.LogWarning($"{tag} {result.ErrorCode}");
                return (false, default);
            }
            return (true, result.Data);
        }

        /// <summary>Apple App Store JWS(StoreKit 2, iOS 15+)를 서버에서 검증합니다.</summary>
        /// <param name="jwsToken">StoreKit 2 jwsRepresentation 토큰.</param>
        /// <param name="productId">상품 ID.</param>
        /// <param name="bundleId">앱 Bundle ID. <c>null</c>이면 <see cref="UnityEngine.Application.identifier"/>를 사용합니다.</param>
        public static async Task<SupabaseResult<AppleIAPPurchaseResponse>> VerifyApplePurchaseAsync(
            string jwsToken,
            string productId,
            string bundleId = null)
        {
            var req = new AppleIAPPurchaseRequest
            {
                jws_token  = jwsToken,
                product_id = productId,
                bundle_id  = bundleId ?? UnityEngine.Application.identifier,
            };

            return await Functions.InvokeAsync<AppleIAPPurchaseResponse>(
                _purchaseVerifyAppleFunctionName, req, requireAuth: true);
        }

        /// <summary><see cref="VerifyApplePurchaseAsync"/>를 호출하고 성공 시 응답을 반환, 실패 시 <c>default</c>를 반환합니다.</summary>
        public static async Task<(bool success, AppleIAPPurchaseResponse value)> TryVerifyApplePurchaseAsync(
            string jwsToken,
            string productId,
            string bundleId = null)
        {
            const string tag = "[Supabase.Purchase.VerifyApple]";
            var result = await VerifyApplePurchaseAsync(jwsToken, productId, bundleId);
            if (!result.IsSuccess)
            {
                if (_enableApiResultLogs)
                    Debug.LogWarning($"{tag} {result.ErrorCode}");
                return (false, default);
            }
            return (true, result.Data);
        }

        /// <summary>Apple App Store SK1 영수증(verifyReceipt)을 서버에서 검증합니다. iOS 14 이하 또는 forceStoreKit1 경로에서 사용합니다.</summary>
        /// <param name="receipt">SK1 base64 encoded receipt blob (Unity IAP 영수증의 Payload 필드).</param>
        /// <param name="productId">상품 ID.</param>
        /// <param name="bundleId">앱 Bundle ID. <c>null</c>이면 <see cref="UnityEngine.Application.identifier"/>를 사용합니다.</param>
        /// <param name="rawReceipt">Unity IAP 영수증 원문. 외부 검증 인터셉터(PlayNANOO)에만 넘기며, 서버 검증은 <paramref name="receipt"/>를 쓴다.</param>
        public static async Task<SupabaseResult<AppleIAPPurchaseResponse>> VerifyApplePurchaseLegacyAsync(
            string receipt,
            string productId,
            string bundleId = null,
            string rawReceipt = null)
        {
            var req = new AppleIAPLegacyPurchaseRequest
            {
                receipt    = receipt,
                product_id = productId,
                bundle_id  = bundleId ?? UnityEngine.Application.identifier,
            };

            if (_interceptIAPApple != null)
                return await _interceptIAPApple(receipt, productId, rawReceipt,
                    () => Functions.InvokeAsync<AppleIAPPurchaseResponse>(_purchaseVerifyAppleLegacyFunctionName, req, requireAuth: true));

            return await Functions.InvokeAsync<AppleIAPPurchaseResponse>(
                _purchaseVerifyAppleLegacyFunctionName, req, requireAuth: true);
        }

        /// <summary><see cref="VerifyApplePurchaseLegacyAsync"/>를 호출하고 성공 시 응답을 반환, 실패 시 <c>default</c>를 반환합니다.</summary>
        public static async Task<(bool success, AppleIAPPurchaseResponse value)> TryVerifyApplePurchaseLegacyAsync(
            string receipt,
            string productId,
            string bundleId = null,
            string rawReceipt = null)
        {
            const string tag = "[Supabase.Purchase.VerifyAppleLegacy]";
            var result = await VerifyApplePurchaseLegacyAsync(receipt, productId, bundleId, rawReceipt);
            if (!result.IsSuccess)
            {
                if (_enableApiResultLogs)
                    Debug.LogWarning($"{tag} {result.ErrorCode}");
                return (false, default);
            }
            return (true, result.Data);
        }

        /// <summary>
        /// 주문을 지급 완료로 표시합니다. IAP 파사드가 <c>onGrant</c>의 true 반환 직후 내부적으로 호출합니다.
        /// 게임이 직접 부르는 API가 아닙니다.
        /// </summary>
        /// <param name="orderId">주문 고유 ID(Google은 orderId, Apple은 transaction_id).</param>
        public static async Task<bool> TryMarkPurchaseGrantedAsync(string orderId)
        {
            const string tag = "[Supabase.Purchase.MarkGranted]";
            EnsureInitializedOrBootstrapSync();
            if (_bootstrap == null || _currentSession == null)
                return false;
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null || _currentSession == null)
            {
                if (_enableApiResultLogs) Debug.LogWarning($"{tag} {gate ?? SupabaseErrorCode.NotSignedIn}");
                return false;
            }

            var result = await _bootstrap.IAPService.MarkGrantedAsync(_currentSession.AccessToken, orderId);
            if (!result.IsSuccess && _enableApiResultLogs)
                Debug.LogWarning($"{tag} {result.ErrorCode}");
            return result.IsSuccess;
        }

        /// <summary>내부: 현재 로그인된 계정의 account_id. 세션이 없으면 null.</summary>
        internal static string CurrentAccountId => _currentSession?.User?.Id;

        private static IDisposable _activeIapFacade;

        /// <summary>
        /// 내부: IAP 파사드가 자신을 등록합니다(<c>SupabaseIAP.CreateXxxAsync</c>에서 호출).
        /// 계정 전환·로그아웃 시 자동으로 Dispose되어, 이전 파사드가 등록한 이벤트 핸들러가 남아있다가
        /// 다음 계정의 세션으로 미처리 주문을 처리하는 것을 막는다.
        /// </summary>
        internal static void RegisterActiveIapFacade(IDisposable facade)
        {
            if (!ReferenceEquals(_activeIapFacade, facade))
                _activeIapFacade?.Dispose();
            _activeIapFacade = facade;
        }

        private static void DisposeActiveIapFacade()
        {
            _activeIapFacade?.Dispose();
            _activeIapFacade = null;
        }

        /// <summary>
        /// 세션을 설정합니다. <paramref name="kind"/>가 <see cref="SupabaseSessionChangeKind.NewSignIn"/>이면 서버에 새 세션 토큰을 등록합니다(중복 로그인 감지).
        /// </summary>
        public static void SetSession(SupabaseSession session, SupabaseSessionChangeKind kind)
        {
            // 로그아웃 없이 다른 계정으로 바로 로그인할 수 있다. 그때 계정에 묶인 상태를 끊지 않으면
            // 이전 계정의 채팅 커서·구독과 원격 설정 캐시를 새 계정이 물려받는다.
            if (kind == SupabaseSessionChangeKind.NewSignIn)
            {
                _chat?.Reset();
                _chat = null;
                DisposeActiveIapFacade();
                ResetGateRefresh();
                Push.PushNative.ClearReceived();

                // 앞 계정 값이 새 계정 줄에 저장되지 않게 세이브를 비운다. 같은 계정으로 다시 로그인한 것이면 그대로 둔다.
                var previousAccountId = _currentSession?.User?.Id;
                if (!string.IsNullOrEmpty(previousAccountId) && previousAccountId != session?.User?.Id)
                    UserSaveStaticSyncRegistry.ResetAll();
            }

            var accountBefore = _currentSession?.User?.Id;
            _currentSession = session;

            // 로그인 전에 받아 둔 원격 설정은 테스트 플레이어 값·인증 필요 키가 빠진 값이다 — 저장된 로그인 복원(RestoredOrRefreshed)으로
            // 세션이 생기거나 계정이 바뀌어도 다시 받는다. 같은 계정의 토큰 갱신은 값이 같아 건너뛴다.
            var accountAfter = session?.User?.Id;
            if (kind == SupabaseSessionChangeKind.NewSignIn
                || (!string.IsNullOrEmpty(accountAfter) && accountAfter != accountBefore))
                _remoteConfig?.ResetCache(refetchSubscribed: true);

            if (session == null || session.User == null || string.IsNullOrWhiteSpace(session.User.Id))
                return;

            // ban 감지 시 account_id 조회에 사용하기 위해 저장 (PlayerPrefs.Save는 이후 흐름에서 처리)
            PlayerPrefs.SetString(AccountIdPlayerPrefsKey, session.User.Id);

            // 갱신으로 새 refresh 를 받았으면 복구 쪽지도 같이 바꾼다. 서버는 refresh 를 한 번 쓰면
            // 폐기하므로, 로그인 시점에 적어 둔 쪽지는 앱을 한 번만 껐다 켜도 죽는다. 그 상태로
            // 재설치하면 복구가 refresh_token_already_used 로 실패해 새 계정이 생기고, 직전 계정의
            // 세이브는 영영 닿을 수 없게 된다(쪽지가 새 계정으로 덮어써지기 때문).
            // NewSignIn 은 RunAnonymousRecoveryWritesAsync 가 삭제→저장 순으로 따로 처리하므로 제외한다.
            if (kind == SupabaseSessionChangeKind.RestoredOrRefreshed && IsAnonymousSession(session))
                _ = TryUpsertAnonymousRecoveryTokenAsync(session);

            // 새 로그인은 곧 새 토큰을 등록한다. 그 전에 남아 있던 옛 토큰이 요청에 실리면, 그사이 다른 기기가 서버 토큰을 바꿔 놓은 경우
            // 방금 로그인한 이 기기가 중복 로그인으로 거절된다 — 등록이 끝날 때까지는 싣지 않는다.
            if (kind == SupabaseSessionChangeKind.NewSignIn)
            {
                PlayerPrefs.DeleteKey(SessionTokenPlayerPrefsKeyPrefix + session.User.Id);
                PlayerPrefs.DeleteKey(SessionTokenPendingPlayerPrefsKeyPrefix + session.User.Id);
            }

            SupabaseDuplicateSessionCoordinator.ScheduleSyncAfterSessionChange(kind);
        }

        /// <summary>
        /// 로그아웃. 익명 세션이면 로컬 refresh를 지우기 전에 지문 기반 복구용 refresh를 서버에 남깁니다.
        /// 동일 기기에서 다시 익명 로그인할 때 같은 <c>auth.users</c> 계정으로 이어집니다.
        /// </summary>
        public static async Task SignOutAsync()
        {
            // 진행 중인 갱신이 있으면 끝까지 기다린다 — 서버는 이미 옛 갱신 토큰을 폐기했는데 쪽지에 그 토큰을 적고
            // 갱신 결과는 로그아웃으로 버려지면, 다음 게스트 로그인이 이 계정으로 못 돌아온다.
            // 망이 나쁘면 갱신이 1분 넘게 걸린다 — 로그아웃 버튼이 그만큼 멈추지 않게 10초까지만 기다린다.
            var inFlight = _refreshInFlight;
            if (inFlight != null && !inFlight.IsCompleted)
                await Task.WhenAny(inFlight, Task.Delay(SignOutRefreshWaitMs));

            if (IsAnonymousSession(_currentSession))
                await TryUpsertAnonymousRecoveryTokenAsync(_currentSession);

            ClearSession(true, true);
        }

        /// <summary>
        /// 네이티브 Google 계정 로그아웃을 시도한 뒤 <see cref="SignOutAsync"/>로 Supabase 세션을 정리합니다.
        /// 에디터 등 네이티브 로그인이 없는 플랫폼에서는 Google 단계가 실패해도 Supabase 로그아웃은 진행합니다.
        /// 로그아웃 전 미전송 세이브를 자동으로 flush합니다.
        /// </summary>
        public static async Task SignOutFullyAsync()
        {
            if (await EnsureInitializedAsync())
            {
                await TrySaveAllAsync();
                await UnregisterPushQuietlyAsync();
                _ = await SignOutFromGoogleAsync();
            }

            await SignOutAsync();
        }

        /// <summary><see cref="SignOutFullyAsync"/>를 bool 기반으로 호출합니다.</summary>
        public static async Task<SupabaseResult> TrySignOutFullyAsync()
        {
            if (_interceptSignOutFully != null)
                return await _interceptSignOutFully(async () => {
                    await SignOutFullyAsync();
                    LogApiResult(ApiLogTags.AuthSignOut, true, null);
                    return SupabaseResult.Ok;
                });
            await SignOutFullyAsync();
            LogApiResult(ApiLogTags.AuthSignOut, true, null);
            return SupabaseResult.Ok;
        }

        /// <summary>로그아웃 시 호출. clearStorage가 true면 PlayerPrefs에 저장된 refresh_token도 삭제합니다.</summary>
        /// <remarks>
        /// 익명 계정을 같은 기기에서 다시 이어가려면 <see cref="SignOutAsync"/>를 사용하세요(로컬 삭제 전 서버 복구 토큰 upsert).
        /// </remarks>
        /// <param name="clearStorage">저장된 refresh_token 삭제 여부.</param>
        /// <param name="deleteUserSessionRow">true면 <c>user_sessions</c>에서 본인 행을 삭제합니다. 다른 기기에 의해 세션이 무효화된 경우 false로 두세요.</param>
        /// <param name="saveResetReason">저장이 끝나길 기다리던 호출에 돌려줄 실패 사유. 비우면 <c>UserSaveFlushFailed</c>.</param>
        public static void ClearSession(bool clearStorage = true, bool deleteUserSessionRow = true, string saveResetReason = null)
        {
            var accessToken = _currentSession?.AccessToken;
            var accountId = _currentSession?.User?.Id;

            SupabaseDuplicateSessionCoordinator.StopPolling();

            UserSaveStaticSyncRegistry.ResetAll(saveResetReason);

            _currentSession = null;
            ResetGateRefresh();
            // 기기에 쌓인 앞 계정 몫 알림이 다음 계정에게 가지 않게.
            Push.PushNative.ClearReceived();
            _remoteConfig?.ResetCache(refetchSubscribed: false);
            // 구독·커서·채널 캐시는 계정에 묶인 상태다. 남겨두면 다음 계정이 물려받는다.
            _chat?.Reset();
            _chat           = null;
            DisposeActiveIapFacade();
            _pendingSignInProfile      = PublicProfile.Empty;
            SetAutoLoginBlocked(true);
            if (clearStorage)
            {
                PlayerPrefs.DeleteKey(RefreshTokenKey);
                PlayerPrefs.DeleteKey(LastAccessTokenKey);
                _bannedIdProvider = _bannedIdToken = _bannedIdNonce = null;
            }

            if (string.IsNullOrWhiteSpace(accountId) == false)
            {
                PlayerPrefs.DeleteKey(SessionTokenPlayerPrefsKeyPrefix + accountId);
                PlayerPrefs.DeleteKey(SessionTokenPendingPlayerPrefsKeyPrefix + accountId);
            }

            PlayerPrefs.Save();

            if (deleteUserSessionRow
                && string.IsNullOrWhiteSpace(accessToken) == false
                && string.IsNullOrWhiteSpace(accountId) == false)
            {
                var svc = _bootstrap?.UserSessionService;
                if (svc != null)
                    _ = svc.DeleteMySessionRowAsync(accessToken, accountId);
            }
        }

        /// <summary>내부: 점검이 시작돼 서버가 요청을 거절한 경우 세션을 끊고 이벤트를 올립니다.</summary>
        internal static void RaiseMaintenanceDetected()
        {
            _sessionCutCount++;
            _sessionCutReason = SupabaseErrorCode.Maintenance;
            // 저장된 로그인은 남긴다 — 점검이 끝나면 자동 로그인으로 그대로 들어온다(게스트는 지우면 계정을 잃는다).
            ClearSession(clearStorage: false, deleteUserSessionRow: false, saveResetReason: SupabaseErrorCode.Maintenance);
            SetAutoLoginBlocked(false);
            PlayerPrefs.Save();

            // 로그인·연동 도중이면 그 결과가 Maintenance 로 알린다 — 이벤트까지 내면 게임이 안내를 두 번 띄운다.
            if (_signInCallDepth > 0)
                return;
            try
            {
                OnMaintenanceStarted?.Invoke();
            }
            catch (Exception e)
            {
                Debug.LogException(e);
            }
        }

        /// <summary>내부: 앱 판이 최소 판보다 낮아 서버가 요청을 거절한 경우 세션을 끊고 이벤트를 올립니다(점검과 같은 방식).</summary>
        internal static void RaiseUpdateRequiredDetected()
        {
            _sessionCutCount++;
            _sessionCutReason = SupabaseErrorCode.UpdateRequired;
            // 저장된 로그인은 남긴다 — 업데이트한 앱이 자동 로그인으로 그대로 들어온다(게스트는 지우면 계정을 잃는다).
            ClearSession(clearStorage: false, deleteUserSessionRow: false, saveResetReason: SupabaseErrorCode.UpdateRequired);
            SetAutoLoginBlocked(false);
            PlayerPrefs.Save();

            // 로그인·연동 도중이면 그 결과가 UpdateRequired 로 알린다 — 이벤트까지 내면 게임이 안내를 두 번 띄운다.
            if (_signInCallDepth > 0)
                return;
            try
            {
                OnUpdateRequired?.Invoke();
            }
            catch (Exception e)
            {
                Debug.LogException(e);
            }
        }

        /// <summary>점검·업데이트 필요처럼 저장된 로그인을 남기고 끊은 사유면 true.</summary>
        private static bool KeepsStoredLogin(string cutReason) =>
            cutReason == SupabaseErrorCode.Maintenance || cutReason == SupabaseErrorCode.UpdateRequired;

        /// <summary>내부: 다른 기기 로그인으로 서버 토큰이 바뀐 경우 세션을 끊고 이벤트를 올립니다.</summary>
        internal static void RaiseDuplicateLoginDetected()
        {
            _sessionCutCount++;
            _sessionCutReason = SupabaseErrorCode.DuplicateLogin;
            ClearSession(clearStorage: true, deleteUserSessionRow: false, saveResetReason: SupabaseErrorCode.DuplicateLogin);

            // HTTP 응답을 받는 자리에서도 불린다 — 게임 처리기의 예외가 요청 결과 대신 밖으로 새지 않게 한다.
            try
            {
                OnDuplicateLoginDetected?.Invoke();
            }
            catch (Exception e)
            {
                Debug.LogException(e);
            }
        }

        // 서버가 세션을 끊은(다른 기기 로그인·점검) 횟수와 마지막 사유. 로그인 처리 도중 끊겼는지 가르는 데 쓴다(SessionCutSince).
        private static int _sessionCutCount;
        private static string _sessionCutReason;
        // 파사드의 로그인·연동이 도는 중인 수. 그 사이 점검 끊김은 결과(Reason)로 알리고 이벤트를 내지 않는다.
        private static int _signInCallDepth;

        /// <summary>파사드 로그인·연동 시작. 지금까지의 끊김 횟수를 돌려준다(<see cref="SessionCutReasonSince"/> 에 넘긴다).</summary>
        internal static int BeginSignInCall()
        {
            _signInCallDepth++;
            return _sessionCutCount;
        }

        internal static void EndSignInCall() => _signInCallDepth = Math.Max(0, _signInCallDepth - 1);

        /// <summary>그 뒤 세션이 끊겼으면 마지막 사유, 아니면 null.</summary>
        internal static string SessionCutReasonSince(int countBefore) =>
            _sessionCutCount != countBefore ? _sessionCutReason ?? SupabaseErrorCode.DuplicateLogin : null;

        /// <summary>내부: 현재 세션의 refresh_token을 PlayerPrefs에 저장. 로그인/연동/세션 갱신 성공 시 SDK가 자동 호출합니다.</summary>
        internal static void SaveSessionToStorage()
        {
            if (_currentSession == null || string.IsNullOrWhiteSpace(_currentSession.RefreshToken))
                return;
            PlayerPrefs.SetString(RefreshTokenKey, _currentSession.RefreshToken);
            if (!string.IsNullOrWhiteSpace(_currentSession.AccessToken))
                PlayerPrefs.SetString(LastAccessTokenKey, _currentSession.AccessToken);
            SetAutoLoginBlocked(false);
            PlayerPrefs.Save();
        }

        /// <summary>PlayerPrefs에 저장된 refresh_token으로 세션을 복원합니다.</summary>
        /// <remarks>
        /// 자동 로그인 정책(로그아웃 상태 여부)과 무관하게 "명시적으로" 복원을 시도할 때 사용합니다.
        /// 앱 시작 자동 복원은 <see cref="TryAutoLoginOnStartAsync"/>를 사용하세요.
        /// </remarks>
        public static async Task<bool> RestoreSessionAsync() =>
            (await RestoreSessionAsyncCore(allowRecreateOnDeletion: false))?.IsSuccess == true;

        /// <summary>저장된 refresh_token으로 세션 복원 후 탈퇴 가드·예약 게이트·프로필 보장을 수행합니다. 갱신 실패 시 저장 토큰을 삭제합니다.</summary>
        /// <param name="allowRecreateOnDeletion">탈퇴 유예 만료로 계정이 삭제 대상일 때 같은 방식으로 새 계정을 자동 생성할지 여부.
        /// 사용자가 직접 누른 로그인 흐름에서만 true, 앱 시작 자동 복원에서는 false(자동 재가입 방지).</param>
        /// <returns>복원할 토큰이 없거나 토큰 갱신에 실패하면 null. 복원했으면 후처리 결과(게이트가 막았으면 그 실패).</returns>
        private static async Task<SupabaseResult<SupabaseSession>> RestoreSessionAsyncCore(bool allowRecreateOnDeletion)
        {
            if (!await EnsureInitializedAsync())
                return null;

            if (_bootstrap?.AuthService == null)
                return null;

            var refreshToken = PlayerPrefs.GetString(RefreshTokenKey, null);

            if (string.IsNullOrWhiteSpace(refreshToken))
                return null;

            var result = await _bootstrap.AuthService.RefreshSessionAsync(refreshToken);
            if (result.IsSuccess && result.Data != null)
            {
                SetSession(result.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
                // 갱신으로 받은 새 refresh 를 곧바로 저장한다. 안 하면 다음 실행이 이미 쓴 토큰으로 복원하는데,
                // 토큰 회전(Supabase 기본값)을 켠 프로젝트는 그걸 거절해 자동 로그인이 실패하고 저장 토큰까지 지운다.
                // 게이트가 막으면 그쪽 ClearSession 이 다시 지운다.
                SaveSessionToStorage();

                // 복원 경로는 SignIn* 를 거치지 않으므로 탈퇴 게이트·프로필 보장을 여기서 함께 한다(빠지면 ts_my_server_id 가 빈다).
                var method = ReadLastSignInMethod();
                var gated = await RunPostSignInStepsAsync(
                    method == SignInMethodKind.Unknown ? SignInMethodKind.Anonymous : method,
                    allowRecreateOnDeletion);
                return gated ?? SupabaseResult<SupabaseSession>.Success(_currentSession);
            }

            // 차단된 계정은 차단 정보를 실어 돌려준다 — 뭉개면 게임이 자동 로그인에서 차단 안내를 못 띄운다.
            if (result.ErrorCode?.IndexOf("banned", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                var accountId = PlayerPrefs.GetString(AccountIdPlayerPrefsKey, null);
                var banInfo = string.IsNullOrWhiteSpace(accountId) ? null : await FetchBanInfoAsync(accountId);
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.UserBanned, banInfo);
            }

            // 서버가 토큰을 거절했다고 확정될 때만 지운다. 네트워크 오류에 지우면 다음 실행도 자동 로그인을 못 하고,
            // 복구 쪽지가 없는 게스트는 계정을 잃는다.
            if (IsRefreshRejectedByServer(result.ErrorCode))
            {
                PlayerPrefs.DeleteKey(RefreshTokenKey);
                PlayerPrefs.DeleteKey(LastAccessTokenKey);
            }
            return null;
        }

        /// <summary><see cref="SupabaseUnityBootstrap.Initialize"/>에서 호출합니다. 서비스 인스턴스를 묶고 캐시를 초기화합니다.</summary>
        /// <remarks>
        /// 동일 프로젝트 URL로 재초기화되고 이미 로그인 중이면 세션을 유지합니다(Resources 부트스트랩 후 Runtime Awake 등).
        /// </remarks>
        internal static void Initialize(SupabaseUnityBootstrap bootstrap)
        {
            _ = bootstrap ?? throw new ArgumentNullException(nameof(bootstrap));

            var newUrl = bootstrap.ProjectUrl ?? string.Empty;

            var sameProject = _bootstrap != null
                && _initializedProjectUrl != null
                && string.Equals(_initializedProjectUrl, newUrl, StringComparison.OrdinalIgnoreCase);

            // 동일 프로젝트 재초기화(예: Resources 부트스트랩 후 Runtime Awake)면 로그인 세션을 유지합니다.
            var preserveSession = sameProject && IsLoggedIn;

            // 프로젝트가 바뀌면 서버 시각 기준점을 버린다. 같은 프로젝트 재초기화에서는 유지해
            // Resources 부트스트랩 뒤 Runtime Awake 로 이어질 때 불필요한 재조회를 하지 않는다.
            if (!sameProject)
            {
                ResetServerTimeCache();
                _afterSignInRpcMissing = false;
            }

            // 우편 만료 판정(Mail.IsExpired)을 서버 시각 기준으로. 기준점이 없거나 낡았으면(앱 복귀 직후 등) 기기 시계로 대신한다 —
            // 절전 중 단조 시계가 멈춘 낡은 기준점은 실제보다 뒤처져 만료 우편을 "받기 가능"으로 그리게 한다.
            MailClock.UtcNow = () => TryReadCachedServerNow(out var serverNow) ? serverNow : DateTimeOffset.UtcNow;

            // 우편 Title·Content 의 언어. 기기 언어는 메인 스레드에서 한 번 읽어 둔다(우편은 어느 스레드에서든 읽힌다).
            MailLanguage.Device = LanguageCodeOf(Application.systemLanguage);
            MailLanguage.Normalize = NormalizeLanguageCode;

            _bootstrap = bootstrap;
            _initializedProjectUrl = newUrl;
            _enableApiResultLogs = bootstrap.EnableApiResultLogs;

            if (!preserveSession)
            {
                _currentSession = null;
                ResetGateRefresh();
            }

            _userSaves = null;
            _mailbox = null;
            _leaderboard = null;
            _matchResult = null;
            _coupon = null;
            _friend = null;
            _matchLobby = null;
            _chat?.Reset();
            _chat = null;
            if (!sameProject)
                _remoteConfig?.ResetCache(refetchSubscribed: true);
            _functions = null;
            DisposeActiveIapFacade();

            if (!preserveSession)
                UserSaveStaticSyncRegistry.ResetAll();

            if (preserveSession && IsLoggedIn)
                SupabaseDuplicateSessionCoordinator.ScheduleSyncAfterSessionChange(SupabaseSessionChangeKind.RestoredOrRefreshed);
        }

        /// <summary>GoogleLoginBridge가 씬에 없으면 생성합니다.</summary>
        private static GoogleLoginBridge EnsureGoogleLoginBridge()
        {
            var existing = UnityEngine.Object.FindFirstObjectByType<GoogleLoginBridge>();
            if (existing != null)
                return existing;

            var go = new GameObject("TruesoftGoogleLoginBridge");
            UnityEngine.Object.DontDestroyOnLoad(go);
            return go.AddComponent<GoogleLoginBridge>();
        }

        /// <summary><c>Resources/SupabaseSettings</c>에서 Google Web Client ID를 읽습니다.</summary>
        private static string TryGetGoogleWebClientIdFromSettings()
        {
            var settings = Resources.Load<SupabaseSettings>("SupabaseSettings");
            if (settings == null)
                return null;

            return string.IsNullOrWhiteSpace(settings.googleWebClientId) ? null : settings.googleWebClientId.Trim();
        }

        /// <summary><c>Resources/SupabaseSettings</c>에서 Google iOS Client ID를 읽습니다.</summary>
        private static string TryGetGoogleIosClientIdFromSettings()
        {
            var settings = Resources.Load<SupabaseSettings>("SupabaseSettings");
            if (settings == null)
                return null;

            return string.IsNullOrWhiteSpace(settings.googleIosClientId) ? null : settings.googleIosClientId.Trim();
        }

        /// <summary>토큰이 유효한 익명 세션인지 판별합니다. null 세션·토큰 없는 세션은 false.</summary>
        private static bool IsAnonymousSession(SupabaseSession session)
        {
            if (session == null || session.User == null)
                return false;

            if (string.IsNullOrWhiteSpace(session.AccessToken))
                return false;

            return session.User.IsAnonymous;
        }

        private static void RememberLastSignInMethod(SignInMethodKind kind)
        {
            if (kind == SignInMethodKind.Unknown)
                return;

            PlayerPrefs.SetInt(LastSignInMethodKey, (int)kind);
            PlayerPrefs.Save();
        }

        /// <summary>저장된 마지막 로그인 방식을 읽습니다. Google·Anonymous만 구분하며 그 외 값(Apple 포함)은 Unknown을 반환합니다.</summary>
        private static SignInMethodKind ReadLastSignInMethod()
        {
            var raw = PlayerPrefs.GetInt(LastSignInMethodKey, (int)SignInMethodKind.Unknown);
            if (raw == (int)SignInMethodKind.Google)
                return SignInMethodKind.Google;
            if (raw == (int)SignInMethodKind.Anonymous)
                return SignInMethodKind.Anonymous;
            return SignInMethodKind.Unknown;
        }

        private static bool HasStoredRefreshToken()
        {
            var token = PlayerPrefs.GetString(RefreshTokenKey, null);
            return string.IsNullOrWhiteSpace(token) == false;
        }

        private static bool IsAutoLoginBlocked()
        {
            return PlayerPrefs.GetInt(AutoLoginBlockedKey, 0) == 1;
        }

        private static void SetAutoLoginBlocked(bool blocked)
        {
            PlayerPrefs.SetInt(AutoLoginBlockedKey, blocked ? 1 : 0);
            PlayerPrefs.Save();
        }

        /// <summary>Edge Function <c>withdrawal-cancel-issue</c>로 철회 토큰을 발급받아 로컬에 저장합니다.</summary>
        /// <param name="accessToken">발급 대상 계정의 로그인 access token. 비어 있으면 실패.</param>
        /// <param name="issueTrigger">서버 감사 로그용 발급 사유 문자열. null·공백이면 <c>"withdrawal_gate"</c>로 대체.</param>
        private static async Task<SupabaseResult<WithdrawalCancelIssueInfo>> RequestWithdrawalCancelTokenCoreAsync(
            string accessToken,
            string issueTrigger = "withdrawal_gate")
        {
            if (_bootstrap?.EdgeFunctionsService == null)
                return SupabaseResult<WithdrawalCancelIssueInfo>.Fail(SupabaseErrorCode.NotInitialized);

            if (string.IsNullOrWhiteSpace(accessToken))
                return SupabaseResult<WithdrawalCancelIssueInfo>.Fail(SupabaseErrorCode.AccessTokenEmpty);

            var trigger = string.IsNullOrWhiteSpace(issueTrigger) ? "withdrawal_gate" : issueTrigger.Trim();
            var result = await _bootstrap.EdgeFunctionsService.InvokeAsync<WithdrawalCancelIssueResponse>(
                WithdrawalCancelIssueFunctionName,
                accessToken,
                new WithdrawalCancelIssueRequest { trigger = trigger });

            if (result == null || !result.IsSuccess || result.Data == null)
            {
                return SupabaseResult<WithdrawalCancelIssueInfo>.Fail(result?.ErrorCode ?? "withdrawal_cancel_issue_failed");
            }

            if (!result.Data.ok)
            {
                return SupabaseResult<WithdrawalCancelIssueInfo>.Fail(
                    string.IsNullOrWhiteSpace(result.Data.reason) ? "withdrawal_cancel_issue_failed" : result.Data.reason);
            }

            if (string.IsNullOrWhiteSpace(result.Data.cancel_token))
            {
                return SupabaseResult<WithdrawalCancelIssueInfo>.Fail(SupabaseErrorCode.WithdrawalCancelTokenEmpty);
            }

            var info = new WithdrawalCancelIssueInfo(
                result.Data.cancel_token.Trim(),
                string.IsNullOrWhiteSpace(result.Data.expires_at) ? null : result.Data.expires_at.Trim());

            SaveStoredWithdrawalCancelToken(info.CancelToken, info.ExpiresAtIso);
            return SupabaseResult<WithdrawalCancelIssueInfo>.Success(info);
        }

        /// <summary>
        /// 로그인 직후 탈퇴 예약(유예) 게이트를 처리합니다.
        /// 예약 중이면 게이트 상태 저장 → 철회 토큰 발급 → 복구 토큰 upsert → 세션 정리 후 실패 결과를 반환합니다.
        /// </summary>
        /// <returns>
        /// 탈퇴 예약이 없음을 <b>확인했을 때만</b> null — 호출자는 로그인 흐름을 계속 진행하면 됩니다.
        /// 상태를 모르거나(조회 실패) 유예가 지났는데 삭제되지 않은 계정이면 로그인을 멈춘 결과를 돌려줍니다.
        /// </returns>
        private static async Task<SupabaseResult<SupabaseSession>> HandleWithdrawalReservationGateAfterSignInAsync()
        {
            if (_bootstrap?.PublicProfileService == null)
                return null;

            if (_currentSession == null || string.IsNullOrWhiteSpace(_currentSession.AccessToken))
                return null;

            // 조회 실패를 "예약 없음"으로 읽지 않는다. 통과시키면 예약 중인 계정이 안내 없이 본편에 들어간다.
            var statusResult = await _bootstrap.PublicProfileService.GetWithdrawalStatusAsync(_currentSession.AccessToken);
            if (statusResult == null || !statusResult.IsSuccess || statusResult.Data == null)
                return StopSignInWithdrawalUnconfirmed(
                    "탈퇴 예약 상태 조회 실패: " + (statusResult?.ErrorCode ?? "unknown"), configProblem: false);

            var status = statusResult.Data;
            if (!status.IsScheduled)
            {
                // is_scheduled 는 유예 기간 안일 때만 참이다. 유예가 지났는데 withdrawn_at 이 남았으면
                // 앞의 탈퇴 가드가 지우지 못한 것(호출 실패·미배포·시크릿 오류) — 통과시키면 삭제를 요청한 계정으로 들어간다.
                if (!string.IsNullOrEmpty(status.WithdrawnAtIso))
                    return StopSignInWithdrawalUnconfirmed(
                        "탈퇴 유예가 지난 계정을 삭제하지 못했습니다. withdrawal-guard 엣지 함수 배포와 시크릿을 확인하세요.",
                        configProblem: true);

                ClearStoredWithdrawalGateStatus();
                ClearStoredWithdrawalCancelToken();
                return null;
            }

            SaveStoredWithdrawalGateStatus(status);
            var issue = await RequestWithdrawalCancelTokenCoreAsync(_currentSession.AccessToken);

            // 로컬 refresh 삭제 전에 지문 복구용으로 서버에 남겨, 다음 익명 로그인 시 동일 auth 계정으로 복구되게 합니다.
            await TryUpsertAnonymousRecoveryTokenAsync(_currentSession);

            // 예약 중 계정은 본편 진입을 막기 위해 세션을 즉시 정리합니다.
            ClearSession(clearStorage: true, deleteUserSessionRow: true);

            if (issue == null || !issue.IsSuccess || issue.Data == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.WithdrawalCancelIssueFailed);

            return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.WithdrawalGateBlocked);
        }

        private static void SaveStoredWithdrawalGateStatus(WithdrawalStatus status)
        {
            if (status == null)
                return;

            PlayerPrefs.SetString(WithdrawalGateNameKey, status.Name ?? string.Empty);
            if (string.IsNullOrWhiteSpace(status.WithdrawnAtIso))
                PlayerPrefs.DeleteKey(WithdrawalGateWithdrawnAtKey);
            else
                PlayerPrefs.SetString(WithdrawalGateWithdrawnAtKey, status.WithdrawnAtIso);

            if (string.IsNullOrWhiteSpace(status.ServerNowIso))
                PlayerPrefs.DeleteKey(WithdrawalGateServerNowKey);
            else
                PlayerPrefs.SetString(WithdrawalGateServerNowKey, status.ServerNowIso);

            PlayerPrefs.SetString(WithdrawalGateSecondsRemainingKey, status.SecondsRemaining.ToString());
            PlayerPrefs.Save();
        }

        private static void ClearStoredWithdrawalGateStatus()
        {
            PlayerPrefs.DeleteKey(WithdrawalGateNameKey);
            PlayerPrefs.DeleteKey(WithdrawalGateWithdrawnAtKey);
            PlayerPrefs.DeleteKey(WithdrawalGateServerNowKey);
            PlayerPrefs.DeleteKey(WithdrawalGateSecondsRemainingKey);
            PlayerPrefs.Save();
        }

        private static void SaveStoredWithdrawalCancelToken(string token, string expiresAtIso)
        {
            if (string.IsNullOrWhiteSpace(token))
                return;

            PlayerPrefs.SetString(WithdrawalCancelTokenKey, token.Trim());
            if (string.IsNullOrWhiteSpace(expiresAtIso))
                PlayerPrefs.DeleteKey(WithdrawalCancelTokenExpiresAtKey);
            else
                PlayerPrefs.SetString(WithdrawalCancelTokenExpiresAtKey, expiresAtIso.Trim());
            PlayerPrefs.Save();
        }

        internal static string ReadStoredWithdrawalCancelToken()
        {
            var token = PlayerPrefs.GetString(WithdrawalCancelTokenKey, null);
            return string.IsNullOrWhiteSpace(token) ? null : token.Trim();
        }

        private static void ClearStoredWithdrawalCancelToken()
        {
            PlayerPrefs.DeleteKey(WithdrawalCancelTokenKey);
            PlayerPrefs.DeleteKey(WithdrawalCancelTokenExpiresAtKey);
            PlayerPrefs.Save();
        }

        /// <summary>
        /// 로그인 직후 탈퇴 가드와 예약 게이트를 차례로 통과시킵니다.
        /// 게이트가 하나라도 걸리면 그 결과를, 모두 통과했거나 삭제 후 재생성 중(예약을 이미 알면 제외)이면 null 을 돌려줍니다.
        /// <para>
        /// 로그인 경로마다 이 순서를 손으로 적으면 한 곳을 빠뜨렸을 때 그 경로만 가드를 건너뛴다.
        /// 순서를 한 곳에 모아 둔다.
        /// </para>
        /// </summary>
        private static async Task<SupabaseResult<SupabaseSession>> RunWithdrawalGatesAfterSignInAsync(
            SignInMethodKind method,
            bool allowRecreateOnDeletion = true,
            bool knownScheduled = false)
        {
            // 재생성 중 예외는 가드의 재귀 삭제를 막으려는 것이다. 예약이 보인 계정까지 통과시키면 예약 계정으로 본편에 들어간다.
            // 가드는 재생성 중이라 스스로 건너뛰고, 예약 게이트가 막는다.
            if (_isRecreatingAfterWithdrawalDelete && !knownScheduled)
                return null;

            // 탈퇴 예약이 아예 없으면 가드도 게이트도 no-op 이다. 상태 조회 한 번으로 갈라
            // 로그인마다 withdrawal-guard(Edge Function)를 부르지 않는다. 예약이 있다고 이미 알면 묻지 않는다.
            if (!knownScheduled && await HasNoWithdrawalScheduleAsync())
            {
                ClearStoredWithdrawalGateStatus();
                ClearStoredWithdrawalCancelToken();
                return null;
            }

            var guarded = await HandleWithdrawalGuardAfterSignInAsync(method, allowRecreateOnDeletion);
            if (guarded != null)
                return guarded;

            return await HandleWithdrawalReservationGateAfterSignInAsync();
        }

        /// <summary>
        /// 탈퇴 예약이 하나도 없음이 <b>확실할 때만</b> true. 조회에 실패하면 false 를 돌려 가드를 그대로 태웁니다.
        /// <para>
        /// <c>is_scheduled</c> 가 아니라 <c>withdrawn_at</c> 으로 가릅니다 — 유예가 지난 계정은
        /// <c>is_scheduled=false</c> 인데도 삭제 대상이라, is_scheduled 로 가르면 삭제가 영영 실행되지 않습니다.
        /// </para>
        /// </summary>
        private static async Task<bool> HasNoWithdrawalScheduleAsync()
        {
            if (_bootstrap?.PublicProfileService == null)
                return false;

            if (_currentSession == null || string.IsNullOrWhiteSpace(_currentSession.AccessToken))
                return false;

            var status = await _bootstrap.PublicProfileService.GetWithdrawalStatusAsync(_currentSession.AccessToken);
            return status != null
                   && status.IsSuccess
                   && status.Data != null
                   && string.IsNullOrEmpty(status.Data.WithdrawnAtIso);
        }

        /// <summary>로그인 직후 탈퇴 가드(유예 만료 삭제)를 처리합니다. 삭제 대상이면 세션을 정리합니다.</summary>
        /// <param name="method">삭제 후 재생성 시 사용할 로그인 방식. 재생성은 Google·Apple(방금 받은 ID 토큰 재사용)·Anonymous만 지원.</param>
        /// <param name="allowRecreateOnDeletion">true면 삭제 감지 시 <paramref name="method"/>로 새 계정을 자동 생성해 로그인합니다(수동 로그인 흐름).
        /// false면 <c>WithdrawalDeleted</c> 실패만 반환합니다(앱 시작 자동 복원 흐름).</param>
        /// <returns>가드 미해당(삭제 대상 아님)이면 null — 호출자는 로그인 흐름을 계속 진행하면 됩니다.</returns>
        private static async Task<SupabaseResult<SupabaseSession>> HandleWithdrawalGuardAfterSignInAsync(
            SignInMethodKind method,
            bool allowRecreateOnDeletion)
        {
            if (_isRecreatingAfterWithdrawalDelete)
                return null;

            var shouldDelete = await ShouldDeleteCurrentAccountByWithdrawalGuardAsync();
            if (!shouldDelete)
                return null;

            ClearSession(clearStorage: true, deleteUserSessionRow: true);

            if (!allowRecreateOnDeletion)
            {
                // 앱 시작(버튼 없이) 자동 복원 흐름에서는 자동 재로그인을 막습니다.
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.WithdrawalDeleted);
            }

            // 수동 로그인 흐름에서는 삭제 감지 시 자동으로 새 계정을 만들어 로그인시킵니다.
            _isRecreatingAfterWithdrawalDelete = true;
            try
            {
                var recreated = await RecreateSessionByMethodAsync(method);
                if (recreated == null || !recreated.IsSuccess || recreated.Data == null)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.WithdrawalDeletedRecreateFailed);

                return recreated;
            }
            finally
            {
                _isRecreatingAfterWithdrawalDelete = false;
            }
        }

        // 방금 로그인에 쓴 토큰. 탈퇴 유예가 지난 계정을 지운 뒤 같은 토큰으로 새 계정을 만들어
        // 로그인 창을 두 번 띄우지 않으려고 둔다. 재생성이 끝나면(성공·실패 모두) 비운다.
        private static string _recreateGoogleIdToken;
        private static string _recreateAppleIdToken;
        private static string _recreateAppleRawNonce;

        /// <summary>탈퇴 삭제 감지 후 재로그인용. <paramref name="method"/>에 따라 새 로그인을 수행합니다.</summary>
        /// <remarks>
        /// 나누 인터셉터를 거치지 않는 직접 경로를 쓴다 — 바깥 로그인 호출이 이미 인터셉터 안이고,
        /// 인터셉터가 재가입을 보고 나누 재로그인까지 맡는다(<c>RetryNanooSignInAfterRecreateAsync</c>).
        /// </remarks>
        private static async Task<SupabaseResult<SupabaseSession>> RecreateSessionByMethodAsync(
            SignInMethodKind method)
        {
            var googleToken = _recreateGoogleIdToken;
            var appleToken = _recreateAppleIdToken;
            var appleNonce = _recreateAppleRawNonce;
            _recreateGoogleIdToken = _recreateAppleIdToken = _recreateAppleRawNonce = null;

            switch (method)
            {
                case SignInMethodKind.Google:
                    if (!string.IsNullOrWhiteSpace(googleToken))
                    {
                        var reused = await SignInWithGoogleIdTokenAsync(googleToken);
                        // 새 계정은 만들어졌고 그 뒤 단계에서 실패했다 — 창을 다시 띄우면 한 번 더 로그인시킬 뿐이다.
                        if (reused.IsSuccess || IsLoggedIn)
                            return reused;
                        // 같은 토큰을 서버가 다시 받아 주지 않으면(만료 등) 예전처럼 로그인 창을 다시 띄운다.
                        Debug.Log("[Supabase] 탈퇴 계정 정리 후 같은 구글 토큰으로 새 계정을 만들지 못해 로그인 창을 다시 엽니다: " + reused.ErrorCode);
                    }
                    {
                        // SignInWithGoogleAsync 는 나누 인터셉터를 거친다 — 위 remarks 대로 직접 경로로 받는다.
                        var ready = await EnsureGoogleNativeReadyAsync();
                        if (!ready.IsSuccess)
                            return SupabaseResult<SupabaseSession>.Fail(ready.ErrorCode);
                        var picked = await RequestNativeGoogleLoginAsync(ready.Data);
                        if (!picked.IsSuccess)
                            return SupabaseResult<SupabaseSession>.Fail(picked.ErrorCode);
                        if (string.IsNullOrWhiteSpace(picked.Data.IdToken))
                            return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.GoogleIdTokenEmpty);
                        // 창에서 다른 구글 계정을 고르면 탈퇴한 사람이 아닌 계정으로 들어가게 된다 — 이 흐름은 "같은 사람의 재가입"이다.
                        var originalSub = GoogleIdTokenSub(googleToken);
                        if (originalSub != null && originalSub != GoogleIdTokenSub(picked.Data.IdToken))
                        {
                            Debug.Log("[Supabase] 탈퇴 계정 정리 후 다른 구글 계정이 선택되어 재가입을 멈춥니다.");
                            return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.WithdrawalDeletedRecreateFailed);
                        }
                        return await SignInWithGoogleIdTokenAsync(picked.Data.IdToken.Trim());
                    }

                case SignInMethodKind.Apple:
                    if (string.IsNullOrWhiteSpace(appleToken))
                        return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.InvalidSignInMethod);
                    // 애플 authorization code 는 일회용이라 옛 계정 몫으로 이미 썼다 — 새 계정에는 연결 해제용 토큰이 남지 않는다.
                    // 옛 계정을 지울 때 연결은 이미 끊었으므로, 다음 애플 로그인에서 동의 화면이 다시 뜰 수 있다(추정).
                    return await SignInWithAppleIdTokenAsync(appleToken, appleNonce);

                case SignInMethodKind.Anonymous:
                    return await SignInAnonymouslyAsync();

                default:
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.InvalidSignInMethod);
            }
        }

        /// <summary>ID 토큰 본문의 sub(구글 계정 ID). 서명은 Supabase 가 검증하므로 여기서는 읽기만 한다. 못 읽으면 null.</summary>
        private static string GoogleIdTokenSub(string idToken)
        {
            if (string.IsNullOrWhiteSpace(idToken))
                return null;
            try
            {
                var parts = idToken.Trim().Split('.');
                if (parts.Length < 2)
                    return null;
                var b64 = parts[1].Replace('-', '+').Replace('_', '/');
                b64 += new string('=', (4 - b64.Length % 4) % 4);
                var claims = Newtonsoft.Json.Linq.JObject.Parse(System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(b64)));
                return (string)claims["sub"];
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>Edge Function <c>withdrawal-guard</c>로 현재 계정이 유예 만료 삭제 대상인지 확인합니다. 호출 실패는 false(삭제 안 함)로 처리합니다.</summary>
        private static async Task<bool> ShouldDeleteCurrentAccountByWithdrawalGuardAsync()
        {
            if (_bootstrap?.EdgeFunctionsService == null)
                return false;

            if (_currentSession == null || string.IsNullOrWhiteSpace(_currentSession.AccessToken))
                return false;

            if (string.IsNullOrWhiteSpace(_withdrawalGuardFunctionName))
                return false;

            var result = await _bootstrap.EdgeFunctionsService.InvokeAsync<WithdrawalGuardResponse>(
                _withdrawalGuardFunctionName,
                _currentSession.AccessToken,
                new WithdrawalGuardRequest { trigger = "post_login" });

            if (result == null || !result.IsSuccess)
            {
                Debug.LogWarning("[Supabase] withdrawal guard 호출 실패: " + (result?.ErrorCode ?? "unknown"));
                return false;
            }

            var data = result.Data;
            if (data == null)
                return false;

            return data.deleted
                   || data.should_delete
                   || string.Equals(data.action, "deleted", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 사유를 확정하지 못한 복구 실패를 연속 몇 번까지 "쪽지를 지키는" 쪽으로 볼지. 이 횟수를
        /// 넘으면 포기하고 덮어쓰기를 허용한다.
        /// </summary>
        /// <remarks>
        /// 상한이 없으면 분류 못 하는 실패가 반복될 때 이 기기는 영영 복구 쪽지를 못 쓰게 된다 —
        /// 재설치할 때마다 새 계정만 생기고 아무도 그걸 눈치채지 못한다. 넉넉하게 잡는다: 잘못
        /// 포기하면 계정 하나를 잃지만, 늦게 포기하면 쓸모없는 계정이 몇 개 더 생길 뿐이다.
        /// </remarks>
        private const int MaxKeepAnonymousRecoveryNoteAttempts = 3;

        /// <summary>사유를 확정 못 해 쪽지를 지킨 연속 횟수. 0이면 보호가 걸려 있지 않다.</summary>
        /// <remarks>
        /// 기기에 저장한다. 메모리에만 두면 이번 실행에서만 지켜지고, 다음 실행에서 새 계정 세션이
        /// 갱신되는 순간 쪽지가 그 계정으로 덮어써져 결국 같은 손실이 난다.
        /// </remarks>
        private static int KeptAnonymousRecoveryNoteAttempts
        {
            get => PlayerPrefs.GetInt(KeepAnonymousRecoveryNoteKey, 0);
            set
            {
                PlayerPrefs.SetInt(KeepAnonymousRecoveryNoteKey, value);
                PlayerPrefs.Save();
            }
        }

        /// <summary>
        /// 서버에 남아 있는 복구 쪽지를 덮어쓰지 말아야 하는지. 복구가 실패했는데 그 사유가
        /// "서버가 토큰을 거절함"이라고 확정되지 않았을 때(네트워크 단절 등) 켜집니다.
        /// </summary>
        private static bool KeepExistingAnonymousRecoveryNote => KeptAnonymousRecoveryNoteAttempts > 0;

        /// <summary>쪽지 보호를 푼다. 복구가 성공했거나, 쪽지가 확실히 죽었거나, 아예 없을 때.</summary>
        private static void ClearAnonymousRecoveryNoteProtection()
        {
            if (KeptAnonymousRecoveryNoteAttempts != 0)
                KeptAnonymousRecoveryNoteAttempts = 0;
        }

        /// <summary>쪽지 보호를 한 번 더 건다. 상한을 넘으면 포기하고 덮어쓰기를 허용한다.</summary>
        private static void ProtectAnonymousRecoveryNote(string reason)
        {
            var attempts = KeptAnonymousRecoveryNoteAttempts + 1;
            if (attempts > MaxKeepAnonymousRecoveryNoteAttempts)
            {
                KeptAnonymousRecoveryNoteAttempts = 0;
                Debug.LogWarning(
                    $"[Supabase.AnonymousRecovery] 복구 실패 사유를 {MaxKeepAnonymousRecoveryNoteAttempts}번 연속 확정하지 못해 "
                    + $"기존 복구 토큰 보호를 풉니다(다음 로그인부터 이 기기의 쪽지를 새로 씁니다): {reason}");
                return;
            }

            KeptAnonymousRecoveryNoteAttempts = attempts;
            Debug.LogWarning(
                $"[Supabase.AnonymousRecovery] 복구 실패 사유를 확정하지 못해 기존 복구 토큰을 유지합니다"
                + $"({attempts}/{MaxKeepAnonymousRecoveryNoteAttempts}): {reason}");
        }

        /// <summary>복구용 refresh 갱신 실패가 "서버가 거절함"으로 확정되는지. 확정 못 하면 false.</summary>
        private static bool IsRefreshRejectedByServer(string errorCode)
        {
            if (string.IsNullOrWhiteSpace(errorCode))
                return false;

            // GoTrue가 죽은 refresh에 돌려주는 문구들. 하나라도 걸리면 이 쪽지는 다시 쓸 수 없다.
            return errorCode.IndexOf("already used", StringComparison.OrdinalIgnoreCase) >= 0
                   || errorCode.IndexOf("invalid refresh token", StringComparison.OrdinalIgnoreCase) >= 0
                   || errorCode.IndexOf("refresh_token_not_found", StringComparison.OrdinalIgnoreCase) >= 0
                   || errorCode.IndexOf("invalid_grant", StringComparison.OrdinalIgnoreCase) >= 0
                   || errorCode.IndexOf("revoked", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        /// <summary>
        /// 기기 지문으로 서버의 익명 복구 refresh_token을 찾아 세션 복원을 시도합니다(best-effort).
        /// 복원 후 탈퇴 가드·예약 게이트를 통과해야 <see cref="AnonymousRecoveryKind.Restored"/>가 됩니다.
        /// </summary>
        private static async Task<AnonymousRecoveryResult> TryRestoreSessionFromAnonymousRecoveryAsync()
        {
            var svc = AnonymousRecoveryService;
            if (svc == null)
                return new AnonymousRecoveryResult(AnonymousRecoveryKind.None);

            var fingerprintHash = DeviceFingerprintProvider.TryCreateHashedFingerprint(_initializedProjectUrl);
            if (string.IsNullOrWhiteSpace(fingerprintHash))
                return new AnonymousRecoveryResult(AnonymousRecoveryKind.None);

            var serverCode = GetCurrentServerCode();
            var tokenResult = await svc.TryGetRefreshTokenByFingerprintAsync(fingerprintHash, serverCode);
            if (tokenResult == null || tokenResult.IsSuccess == false)
            {
                // 조회 자체가 실패했다 — 쪽지가 있는지조차 모르는 상태라 건드리지 않는다.
                ProtectAnonymousRecoveryNote("복구 토큰 조회 실패: " + (tokenResult?.ErrorCode ?? "unknown"));
                return new AnonymousRecoveryResult(AnonymousRecoveryKind.None);
            }

            if (string.IsNullOrWhiteSpace(tokenResult.Data))
            {
                // 이 기기 몫의 쪽지가 없다. 지킬 것이 없으므로 새로 쓰도록 둔다.
                ClearAnonymousRecoveryNoteProtection();
                return new AnonymousRecoveryResult(AnonymousRecoveryKind.None);
            }

            var refreshResult = await RefreshSessionAsync(tokenResult.Data);
            if (refreshResult == null || refreshResult.IsSuccess == false || refreshResult.Data == null)
            {
                if (refreshResult?.ErrorCode?.IndexOf("banned", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    var accountId = PlayerPrefs.GetString(AccountIdPlayerPrefsKey, null);
                    var banInfo = string.IsNullOrWhiteSpace(accountId) ? null : await FetchBanInfoAsync(accountId);
                    return new AnonymousRecoveryResult(AnonymousRecoveryKind.Banned, banInfo: banInfo);
                }

                // 쪽지는 있었는데 못 썼다. 서버가 거절했다고 확정될 때만 덮어쓰기를 허용한다.
                if (IsRefreshRejectedByServer(refreshResult?.ErrorCode))
                    ClearAnonymousRecoveryNoteProtection();
                else
                    ProtectAnonymousRecoveryNote(refreshResult?.ErrorCode ?? "unknown");

                return new AnonymousRecoveryResult(AnonymousRecoveryKind.None);
            }

            // 쪽지로 실제 로그인이 됐다 — 이 기기의 주인이 확인됐으므로 보호를 풀고, 방금 받은
            // 새 refresh 로 쪽지를 갱신한다(방금 쓴 것은 이미 폐기돼 그대로 두면 다음에 또 실패한다).
            ClearAnonymousRecoveryNoteProtection();
            await TryUpsertAnonymousRecoveryTokenAsync(refreshResult.Data);

            // 사용자가 "익명 로그인 버튼"을 눌렀다고 가정하고, 만료(삭제 필요) 계정이면
            // allowRecreate=true 로 처리합니다(자동 복원 경로와 분리 목적).
            var guarded = await HandleWithdrawalGuardAfterSignInAsync(
                SignInMethodKind.Anonymous,
                allowRecreateOnDeletion: true);

            if (guarded != null)
            {
                if (!guarded.IsSuccess)
                    return new AnonymousRecoveryResult(AnonymousRecoveryKind.GuardFailed, guarded.ErrorCode);
                // 재생성 등으로 세션이 바뀐 경우에도 복구 경로는 완료된 것으로 본다.
            }

            var reserved = await HandleWithdrawalReservationGateAfterSignInAsync();
            if (reserved != null)
                // 게이트의 실제 사유(WithdrawalGateBlocked·WithdrawalCancelIssueFailed 등)를 보존한다.
                // 무조건 GateBlocked로 덮으면 발급 실패가 "게이트 차단"으로 위장돼 원인 추적이 막힌다.
                return new AnonymousRecoveryResult(AnonymousRecoveryKind.GateBlocked, reserved.ErrorCode);

            return new AnonymousRecoveryResult(AnonymousRecoveryKind.Restored);
        }

        /// <summary>기기 지문 키로 <paramref name="session"/>의 refresh_token을 복구 테이블에 upsert합니다(best-effort, 실패는 경고 로그만).</summary>
        /// <param name="session">복구 대상 세션. null이거나 refresh_token이 없으면 아무 것도 하지 않습니다.</param>
        /// <param name="detached">점검으로 세션을 끊은 뒤 받은 새 토큰을 적을 때 true — 지금 세션이 없어도 쓴다.</param>
        private static async Task TryUpsertAnonymousRecoveryTokenAsync(SupabaseSession session, bool detached = false)
        {
            // SetSession 에서 await 없이 부르는 경로가 있어 전체를 감싼다 — 여기서 예외가 새면
            // 아무도 관측하지 않는 Task 예외가 되어 조용히 묻힌다.
            try
            {
                // 지켜야 할 남의 쪽지가 있으면 어느 경로로 들어왔든 쓰지 않는다. 호출부가 여럿이라
                // (로그인·로그아웃·탈퇴·세션 갱신) 각자 검사하게 두면 한 곳이 빠진다.
                if (KeepExistingAnonymousRecoveryNote)
                    return;

                var svc = AnonymousRecoveryService;
                if (svc == null)
                    return;

                if (session == null || session.User == null || string.IsNullOrWhiteSpace(session.RefreshToken))
                    return;

                var fingerprintHash = DeviceFingerprintProvider.TryCreateHashedFingerprint(_initializedProjectUrl);
                if (string.IsNullOrWhiteSpace(fingerprintHash))
                    return;

                // 부를 때의 계정이 아직 현재 계정인지 마지막으로 확인한다. SetSession 이 await 없이
                // 부르는 경로가 있어, 그사이 다른 계정으로 갈아탔으면(탈퇴 삭제 후 재생성 등) 늦게
                // 도착한 이 쓰기가 새 계정의 쪽지를 옛 계정 것으로 덮어쓴다.
                var live = _currentSession;
                if (detached ? live != null
                             : live == null || live.User == null
                               || !string.Equals(live.User.Id, session.User.Id, StringComparison.Ordinal))
                    return;

                _ = await svc.UpsertRefreshTokenByFingerprintAsync(
                    fingerprintHash,
                    session.RefreshToken,
                    session.User?.Id,
                    GetCurrentServerCode());
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[Supabase.AnonymousRecovery] 익명 복구 토큰 저장 실패: {e.Message}");
            }
        }

        /// <summary>
        /// 차단된 계정의 차단 정보를 조회합니다. 차단 상태가 아니거나 조회 실패 시 <see langword="null"/> 반환.
        /// </summary>
        public static async Task<SupabaseResult<SupabaseBanInfo>> TryGetBanInfoAsync(string accountId)
        {
            if (!await EnsureInitializedAsync())
                return SupabaseResult<SupabaseBanInfo>.Fail(SupabaseErrorCode.NotInitialized);
            return SupabaseResult<SupabaseBanInfo>.Success(await FetchBanInfoAsync(accountId));
        }

        // ── 고객센터 ──────────────────────────────────────────────────────────────
        // 차단으로 거절된 구글·애플 로그인의 ID 토큰. 고객센터가 이걸로 본인을 확인한다(다른 기기에서도 되는 길).
        // ID 토큰은 곧 끝나고(구글 1시간, 애플은 더 짧을 수 있다 — 확인 안 함) 이번 실행에서만 쓰므로 저장하지 않는다.
        private static string _bannedIdProvider;
        private static string _bannedIdToken;
        private static string _bannedIdNonce;

        private static void RememberBannedIdToken(SupabaseResult<SupabaseSession> result, string provider, string idToken, string rawNonce)
        {
            if (result == null || result.IsSuccess || string.IsNullOrWhiteSpace(idToken))
                return;
            if (result.Reason != SupabaseReason.UserBanned
                && (result.ErrorCode?.IndexOf("banned", StringComparison.OrdinalIgnoreCase) ?? -1) < 0)
                return;
            _bannedIdProvider = provider;
            _bannedIdToken = idToken;
            _bannedIdNonce = rawNonce;
        }

        /// <summary>
        /// 계정 연동 실패를 돌려준다. 차단으로 거절됐으면 연동하려던 지금 계정의 차단 정보를 싣는다 — 새 신원은 계정에 붙지 않았으므로
        /// <see cref="WithBanInfoAsync"/>처럼 ID 토큰으로 묻지 않고 계정 ID로 묻는다.
        /// </summary>
        private static async Task<SupabaseResult<SupabaseSession>> LinkFailedAsync(SupabaseSession session, string errorCode)
        {
            if (errorCode != SupabaseErrorCode.UserBanned)
                return SupabaseResult<SupabaseSession>.Fail(errorCode);
            return SupabaseResult<SupabaseSession>.Fail(errorCode, await FetchBanInfoAsync(session?.User?.Id));
        }

        /// <summary>
        /// 구글·애플 로그인이 차단으로 거절되면 그 ID 토큰을 기억하고(고객센터 본인 확인용), 정지 기한·사유를 채워 돌려준다.
        /// 이 경로는 계정 번호를 몰라 차단 정보를 못 가져오므로, 본인 확인을 마친 고객센터 서버 함수에 묻는다 — 비어 있으면
        /// 게임이 기간 정지를 영구 정지로 안내한다(2026-10-29 리뷰). 물어보지 못하면 원래 결과 그대로.
        /// </summary>
        private static async Task<SupabaseResult<SupabaseSession>> WithBanInfoAsync(
            SupabaseResult<SupabaseSession> result, string provider, string idToken, string rawNonce)
        {
            RememberBannedIdToken(result, provider, idToken, rawNonce);
            if (result == null || result.IsSuccess || result.Reason != SupabaseReason.UserBanned || result.BanInfo != null
                || _bootstrap?.CustomerCenterService == null)
                return result;
            try
            {
                var proofs = new Dictionary<string, string> { ["id_token"] = idToken, ["provider"] = provider, ["nonce"] = rawNonce };
                var session = await _bootstrap.CustomerCenterService.StartSessionAsync(proofs, null);
                if (session.IsSuccess && session.Data?.BanInfo != null)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.UserBanned, session.Data.BanInfo);
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[Supabase.BanInfo] 차단 정보 조회 실패: {e.Message}");
            }
            return result;
        }

        /// <summary>
        /// 고객센터 창을 엽니다. 로그인 중이면 그 계정으로, 차단돼 로그인이 막혔으면 이 기기에 남은 로그인 기록이나
        /// 방금 차단으로 거절된 구글·애플 로그인으로 본인을 확인합니다. 게임 안 창이면 닫힐 때까지 기다립니다.
        /// </summary>
        /// <param name="language">창 언어(ko·en·ja·zh-CN·zh-TW 등). 비우면 기기 언어. 플레이어가 창에서 고른 언어는 이 값이 바뀌기 전까지만 유지된다.</param>
        public static Task<SupabaseResult> TryOpenCustomerCenterAsync(string language = null) =>
            OpenCustomerCenterWindowAsync(language, null, ApiLogTags.CustomerCenterOpen);

        /// <summary>고객센터 창을 쿠폰 등록 화면으로 엽니다. 본인 확인은 <see cref="TryOpenCustomerCenterAsync"/>와 같습니다.</summary>
        public static Task<SupabaseResult> TryOpenCouponAsync(string language = null) =>
            OpenCustomerCenterWindowAsync(language, "coupon", ApiLogTags.CustomerCenterCoupon);

        // view 는 고객센터 웹이 첫 화면 대신 띄울 화면(?view=). null 이면 첫 화면.
        private static async Task<SupabaseResult> OpenCustomerCenterWindowAsync(string language, string view, string tag)
        {
            if (!await EnsureInitializedAsync() || _bootstrap?.CustomerCenterService == null)
                return LogAndReturn(tag, SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized));

            // 이 창은 차단된 계정도 열어야 해서 EnsureReadySessionAsync 를 거치지 않는다 — 갱신만 따로 태운다.
            // 갱신이 안 돼도 창은 연다 — 그때는 서버가 기기에 남은 다른 증명으로 본인을 확인한다.
            if (IsLoggedIn)
                await RefreshIfNearExpiryAsync();

            // 로그인 중이어도 기기에 남은 증명을 함께 보낸다 — 게임 중에 차단되면 지금 토큰은 갱신이 막혀 끝나 가고,
            // 서버는 지금 토큰을 먼저 보고 안 되면 나머지를 본다(나머지는 차단된 계정일 때만 받는다).
            var proofs = new Dictionary<string, string>
            {
                ["saved_access_token"] = PlayerPrefs.GetString(LastAccessTokenKey, null),
                ["refresh_token"] = PlayerPrefs.GetString(RefreshTokenKey, null),
            };
            if (IsLoggedIn && !string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                proofs["access_token"] = _currentSession.AccessToken;
            if (!string.IsNullOrWhiteSpace(_bannedIdToken))
            {
                proofs["id_token"] = _bannedIdToken;
                proofs["provider"] = _bannedIdProvider;
                proofs["nonce"] = _bannedIdNonce;
            }

            language = ResolveWindowLanguage(language, tag);
            var meta = new Dictionary<string, string>
            {
                ["platform"] = GetPlatformString(),
                ["app_version"] = Application.version,
                ["os"] = SystemInfo.operatingSystem,
                ["device"] = SystemInfo.deviceModel,
                ["language"] = language,
            };

            var started = await _bootstrap.CustomerCenterService.StartSessionAsync(proofs, meta);
            if (!started.IsSuccess)
                return LogAndReturn(tag, started);

            var baseUrl = (_bootstrap.CustomerCenterUrl ?? string.Empty).Trim().TrimEnd('/');
            var projectRef = ProjectRefFromUrl(_initializedProjectUrl);
            if (string.IsNullOrEmpty(baseUrl) || string.IsNullOrEmpty(projectRef))
                return LogAndReturn(tag, SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized));

            // 접속 표는 # 뒤에 둔다 — 서버로 가는 주소·기록에 남지 않고 페이지가 읽자마자 지운다.
            var query = $"?p={projectRef}&lang={Uri.EscapeDataString(language)}";
            if (view != null)
                query += $"&view={view}";
            var fragment = $"#t={Uri.EscapeDataString(started.Data.Token)}";
            var shown = await CustomerCenterWebView.OpenAsync($"{baseUrl}/{query}&app=1{fragment}", $"{baseUrl}/{query}{fragment}");
            return LogAndReturn(tag, shown
                ? SupabaseResult<bool>.Success(true)
                : SupabaseResult<bool>.Fail(SupabaseErrorCode.CustomerCenterNotShown));
        }

        /// <summary>
        /// 게임 안 언어 옵션이 기기 언어와 다를 수 있어 게임이 넘긴 값을 먼저 쓴다.
        /// 못 읽는 값은 조용히 영어 창이 되지 않게 알리고 기기 언어로 연다.
        /// </summary>
        private static string ResolveWindowLanguage(string language, string tag)
        {
            if (string.IsNullOrWhiteSpace(language))
                return DeviceLanguageCode();
            var normalized = NormalizeLanguageCode(language);
            if (normalized == null)
                Debug.LogWarning($"[{tag}] 고객센터가 지원하지 않는 언어라 기기 언어로 엽니다: {language}");
            return normalized ?? DeviceLanguageCode();
        }

        /// <summary>개인정보처리방침 창을 엽니다. 로그인하지 않아도 열립니다. 게임 안 창이면 닫힐 때까지 기다립니다.</summary>
        public static Task<SupabaseResult> TryOpenPrivacyPolicyAsync(string language = null) =>
            OpenLegalWindowAsync("privacy", language, ApiLogTags.CustomerCenterPrivacyPolicy);

        /// <summary>이용약관 창을 엽니다. 로그인하지 않아도 열립니다. 게임 안 창이면 닫힐 때까지 기다립니다.</summary>
        public static Task<SupabaseResult> TryOpenTermsAsync(string language = null) =>
            OpenLegalWindowAsync("terms", language, ApiLogTags.CustomerCenterTerms);

        // 본문은 고객센터 웹이 운영 콘솔 「고객센터 › 약관·방침」에서 게시한 판을 읽어 보인다 — 공개 문서라 접속 표가 없다.
        private static async Task<SupabaseResult> OpenLegalWindowAsync(string view, string language, string tag)
        {
            if (!await EnsureInitializedAsync())
                return LogAndReturn(tag, SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized));

            var baseUrl = (_bootstrap?.CustomerCenterUrl ?? string.Empty).Trim().TrimEnd('/');
            var projectRef = ProjectRefFromUrl(_initializedProjectUrl);
            if (string.IsNullOrEmpty(baseUrl) || string.IsNullOrEmpty(projectRef))
                return LogAndReturn(tag, SupabaseResult<bool>.Fail(SupabaseErrorCode.NotInitialized));

            var query = $"?p={projectRef}&lang={Uri.EscapeDataString(ResolveWindowLanguage(language, tag))}&view={view}";
            var shown = await CustomerCenterWebView.OpenAsync($"{baseUrl}/{query}&app=1", $"{baseUrl}/{query}");
            return LogAndReturn(tag, shown
                ? SupabaseResult<bool>.Success(true)
                : SupabaseResult<bool>.Fail(SupabaseErrorCode.CustomerCenterNotShown));
        }

        /// <summary>운영자 답을 아직 안 읽은 내 문의 수. 로그인 상태에서만.</summary>
        public static async Task<SupabaseResult<int>> TryGetCustomerCenterUnreadCountAsync()
        {
            const string tag = ApiLogTags.CustomerCenterUnreadCount;
            if (!await EnsureInitializedAsync() || _bootstrap?.CustomerCenterService == null)
                return LogAndReturnResult(tag, SupabaseResult<int>.Fail(SupabaseErrorCode.NotInitialized));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult<int>.Fail(SupabaseErrorCode.NotSignedIn));
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null)
                return LogAndReturnResult(tag, SupabaseResult<int>.Fail(gate));
            return LogAndReturnResult(tag, await _bootstrap.CustomerCenterService.GetUnreadCountAsync(_currentSession.AccessToken));
        }

        /// <summary>지금 시행 중인 이용약관·개인정보처리방침 판. 로그인하지 않아도 됩니다.</summary>
        public static async Task<SupabaseResult<SupabaseLegalVersions>> TryGetLegalVersionsAsync()
        {
            const string tag = ApiLogTags.LegalVersions;
            if (!await EnsureInitializedAsync() || _bootstrap?.CustomerCenterService == null)
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalVersions>.Fail(SupabaseErrorCode.NotInitialized));
            // 로그인 중이면 그 계정으로 묻는다. 토큰을 못 갱신하면 로그인 전처럼 묻는다 — 공개 정보라 결과는 같다.
            string token = null;
            if (IsLoggedIn && await RefreshIfNearExpiryAsync() == null)
                token = _currentSession?.AccessToken;
            return LogAndReturnResult(tag, await _bootstrap.CustomerCenterService.GetLegalVersionsAsync(token));
        }

        /// <summary>내 마지막 약관 동의와 동의 화면을 다시 띄워야 하는지. 로그인 상태에서만.</summary>
        public static async Task<SupabaseResult<SupabaseLegalConsent>> TryGetLegalConsentAsync()
        {
            const string tag = ApiLogTags.LegalConsentGet;
            if (!await EnsureInitializedAsync() || _bootstrap?.CustomerCenterService == null)
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalConsent>.Fail(SupabaseErrorCode.NotInitialized));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalConsent>.Fail(SupabaseErrorCode.NotSignedIn));
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null)
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalConsent>.Fail(gate));
            return LogAndReturnResult(tag, await _bootstrap.CustomerCenterService.GetLegalConsentAsync(_currentSession.AccessToken));
        }

        /// <summary>약관 동의를 남깁니다. 판은 <see cref="TryGetLegalVersionsAsync"/> 로 받은 값을 넘깁니다. 로그인 상태에서만.</summary>
        public static async Task<SupabaseResult<SupabaseLegalConsent>> TrySaveLegalConsentAsync(
            int termsVersion, int privacyVersion, bool ageConfirmed)
        {
            const string tag = ApiLogTags.LegalConsentSave;
            if (!await EnsureInitializedAsync() || _bootstrap?.CustomerCenterService == null)
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalConsent>.Fail(SupabaseErrorCode.NotInitialized));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalConsent>.Fail(SupabaseErrorCode.NotSignedIn));
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null)
                return LogAndReturnResult(tag, SupabaseResult<SupabaseLegalConsent>.Fail(gate));
            return LogAndReturnResult(tag, await _bootstrap.CustomerCenterService.SaveLegalConsentAsync(
                _currentSession.AccessToken, termsVersion, privacyVersion, ageConfirmed));
        }

        // ── 푸시 알림 ────────────────────────────────────────────────────────────
        // 마지막으로 등록한 기기 토큰. 로그아웃할 때 서버에서 지운다 — 남겨 두면 다음 계정으로 로그인하기 전까지
        // 앞 계정의 알림이 이 기기로 온다.
        private const string PushTokenKey = "truesoft_supabase_push_token";

        /// <summary>
        /// 알림 권한을 (필요하면) 묻고 이 기기의 푸시 주소를 서버에 등록합니다. 로그인한 뒤, 실행할 때마다 부릅니다
        /// (기기 주소는 바뀔 수 있다 — 애플도 매번 다시 받으라고 한다).
        /// </summary>
        public static async Task<SupabaseResult> TryRegisterPushAsync()
        {
            const string tag = ApiLogTags.PushRegister;
            if (!await EnsureInitializedAsync() || _bootstrap?.PushService == null)
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.NotInitialized));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.NotSignedIn));
            // 플랫폼을 설정보다 먼저 본다 — 푸시를 아직 안 켠 게임도 에디터에서는 "지원 안 함"(일반 로그)으로 끝나게.
            if (!Push.PushNative.IsSupportedPlatform)
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.PushUnsupportedPlatform));
            if (_bootstrap.PushSettings == null || !_bootstrap.PushSettings.pushEnabled)
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.PushNotConfigured));

            var native = await Push.PushNative.GetTokenAsync();
            if (native.ErrorCode != null)
            {
                if (!string.IsNullOrEmpty(native.Detail))
                    Debug.Log($"[{tag}] {native.ErrorCode}: {native.Detail}");
                return LogAndReturnResult(tag, SupabaseResult.Fail(native.ErrorCode));
            }
            if (string.IsNullOrWhiteSpace(native.Token))
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.PushTokenUnavailable));

            // 기다리는 사이(권한 창) 로그아웃했을 수 있다. 권한 창이 길었으면 토큰도 끝나 간다.
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.NotSignedIn));
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null)
                return LogAndReturnResult(tag, SupabaseResult.Fail(gate));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult.Fail(SupabaseErrorCode.NotSignedIn));
            var r = await _bootstrap.PushService.RegisterAsync(
                _currentSession.AccessToken, native.Token, native.Platform, DeviceLanguageCode(), Application.version);
            if (r.IsSuccess)
            {
                PlayerPrefs.SetString(PushTokenKey, native.Token);
                PlayerPrefs.Save();
            }
            return LogAndReturnResult(tag, r);
        }

        /// <summary>내 푸시 수신 설정(알림·광고 동의·야간 동의와 그 시각)을 읽습니다.</summary>
        public static async Task<SupabaseResult<SupabasePushPreferences>> TryGetPushPreferencesAsync()
        {
            const string tag = ApiLogTags.PushGetPreferences;
            if (!await EnsureInitializedAsync() || _bootstrap?.PushService == null)
                return LogAndReturnResult(tag, SupabaseResult<SupabasePushPreferences>.Fail(SupabaseErrorCode.NotInitialized));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult<SupabasePushPreferences>.Fail(SupabaseErrorCode.NotSignedIn));
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null)
                return LogAndReturnResult(tag, SupabaseResult<SupabasePushPreferences>.Fail(gate));
            return LogAndReturnResult(tag, await _bootstrap.PushService.GetPreferencesAsync(_currentSession.AccessToken));
        }

        /// <summary>내 푸시 수신 설정을 바꿉니다. null 인 값은 그대로 둡니다. 광고 동의를 철회하면 야간 동의도 철회됩니다.</summary>
        public static async Task<SupabaseResult<SupabasePushPreferences>> TrySetPushPreferencesAsync(
            bool? enabled, bool? adConsent, bool? nightConsent,
            bool? mail, bool? supportReply, bool? friendRequest, bool? lobbyInvite)
        {
            const string tag = ApiLogTags.PushSetPreferences;
            if (!await EnsureInitializedAsync() || _bootstrap?.PushService == null)
                return LogAndReturnResult(tag, SupabaseResult<SupabasePushPreferences>.Fail(SupabaseErrorCode.NotInitialized));
            if (!IsLoggedIn || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return LogAndReturnResult(tag, SupabaseResult<SupabasePushPreferences>.Fail(SupabaseErrorCode.NotSignedIn));
            var gate = await RefreshIfNearExpiryAsync();
            if (gate != null)
                return LogAndReturnResult(tag, SupabaseResult<SupabasePushPreferences>.Fail(gate));
            return LogAndReturnResult(tag, await _bootstrap.PushService.SetPreferencesAsync(
                _currentSession.AccessToken, enabled, adConsent, nightConsent, mail, supportReply, friendRequest, lobbyInvite));
        }

        /// <summary>게임이 화면에 떠 있는 동안 푸시 알림이 오면 발행됩니다. 기기에는 띄우지 않습니다.</summary>
        public static event Action<SupabasePushMessage> OnPushReceived;

        private static float _lastPushPollTime = float.MinValue;
        private const  float PushPollIntervalSeconds = 0.5f;
        // 한 프레임에 꺼내는 최대 개수 — 대량 우편 뒤에 몰려 와도 한 프레임을 붙잡지 않게.
        private const  int   PushPollMaxPerTick = 5;
        private const  long  PushReceivedMaxAgeMs = 60_000;

        /// <summary>기기에 쌓인 알림을 꺼내 <see cref="OnPushReceived"/> 로 넘깁니다. SupabaseRuntime.Update 에서 부릅니다.</summary>
        internal static void TickPushReceived(float realtimeSinceStartup)
        {
            // 받는 쪽이 없으면 기기에 묻지 않는다(기기 쪽 줄은 개수 상한이 있어 쌓이지 않는다).
            if (OnPushReceived == null || !Push.PushNative.IsSupportedPlatform) return;
            if (realtimeSinceStartup - _lastPushPollTime < PushPollIntervalSeconds) return;
            _lastPushPollTime = realtimeSinceStartup;

            for (var i = 0; i < PushPollMaxPerTick; i++)
            {
                var json = Push.PushNative.PollReceived();
                if (json == null) return;
                var message = SupabasePushMessage.FromNativeJson(json);
                if (message == null)
                {
                    Debug.LogWarning($"[Supabase.Push.Received] 받은 알림을 읽지 못했습니다: {json}");
                    continue;
                }
                // 게임이 한참 뒤에 구독하면 지난 알림이 "방금 온 알림"으로 나간다 — 받은 지 오래된 것은 버린다.
                // 받은 시각과 지금은 같은 기기 시계라 시계가 틀려도 차이는 맞다.
                if (message.ReceivedAtMs > 0
                    && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - message.ReceivedAtMs > PushReceivedMaxAgeMs)
                    continue;
                try { OnPushReceived?.Invoke(message); }
                catch (Exception e) { Debug.LogException(e); }
            }
        }

        /// <summary>로그아웃 직전에 이 기기 토큰을 서버에서 지운다. 실패해도 로그아웃은 막지 않는다(다음 로그인 때 등록이 주인을 바꾼다).</summary>
        private static async Task UnregisterPushQuietlyAsync()
        {
            var token = PlayerPrefs.GetString(PushTokenKey, "");
            if (string.IsNullOrEmpty(token) || _bootstrap?.PushService == null || string.IsNullOrWhiteSpace(_currentSession?.AccessToken))
                return;
            var r = await _bootstrap.PushService.UnregisterAsync(_currentSession.AccessToken, token);
            if (r.IsSuccess)
            {
                PlayerPrefs.DeleteKey(PushTokenKey);
                PlayerPrefs.Save();
            }
            else
            {
                Debug.Log($"[{ApiLogTags.PushRegister}] 로그아웃 중 기기 등록 해제 실패(다음 로그인 때 바뀜): {r.ErrorCode}");
            }
        }

        /// <summary>https://abcd.supabase.co → abcd. 고객센터 페이지가 이 값으로 어느 게임의 서버를 부를지 정한다.</summary>
        private static string ProjectRefFromUrl(string url)
        {
            if (!Uri.TryCreate(url ?? string.Empty, UriKind.Absolute, out var uri))
                return null;
            var host = uri.Host;
            var dot = host.IndexOf('.');
            return dot > 0 ? host.Substring(0, dot) : null;
        }

        /// <summary>
        /// 기기 언어 → 언어 코드. 푸시 문구와 고객센터 창 언어에 쓴다(우편은 지원 밖 언어면 영어가 아니라 기본 언어 글이라 LanguageCodeOf 를 직접 쓴다). 우편·콘솔의 언어 코드와 같게
        /// 중국어만 간체(zh-CN)·번체(zh-TW)를 가르고 나머지는 두 글자다.
        /// </summary>
        private static string DeviceLanguageCode() => LanguageCodeOf(Application.systemLanguage) ?? "en";

        private static readonly string[] SupportedLanguageCodes =
            { "en", "ja", "ko", "zh-CN", "zh-TW", "de", "fr", "es", "pt", "ru", "id", "th", "vi" };

        /// <summary>
        /// 게임이 넘긴 언어를 언어 코드로 맞춘다. "ko"·"zh-TW"·"zh_Hant" 같은 코드와 "Korean"·"Chinese_Traditional" 같은
        /// 유니티 언어 이름(번역 도구가 흔히 쓴다)을 읽는다. 지원하는 13개 언어가 아니면 null.
        /// </summary>
        private static string NormalizeLanguageCode(string raw)
        {
            var v = (raw ?? string.Empty).Trim().Replace('_', '-');
            if (v.Length == 0) return null;

            var compact = v.Replace("-", string.Empty);
            if (Enum.TryParse<SystemLanguage>(compact, true, out var named) && !int.TryParse(compact, out _))
                return LanguageCodeOf(named);

            var lower = v.ToLowerInvariant();
            if (lower.StartsWith("zh"))
                return lower.Contains("hans") ? "zh-CN"
                     : lower.Contains("hant") || lower.Contains("tw") || lower.Contains("hk") || lower.Contains("mo") ? "zh-TW"
                     : "zh-CN";
            var two = lower.Length >= 2 ? lower.Substring(0, 2) : lower;
            return Array.IndexOf(SupportedLanguageCodes, two) >= 0 ? two : null;
        }

        private static string LanguageCodeOf(SystemLanguage language)
        {
            switch (language)
            {
                case SystemLanguage.English: return "en";
                case SystemLanguage.Korean: return "ko";
                case SystemLanguage.Japanese: return "ja";
                case SystemLanguage.ChineseTraditional: return "zh-TW";
                case SystemLanguage.Chinese:
                case SystemLanguage.ChineseSimplified: return "zh-CN";
                case SystemLanguage.German: return "de";
                case SystemLanguage.French: return "fr";
                case SystemLanguage.Spanish: return "es";
                case SystemLanguage.Portuguese: return "pt";
                case SystemLanguage.Russian: return "ru";
                case SystemLanguage.Thai: return "th";
                case SystemLanguage.Vietnamese: return "vi";
                case SystemLanguage.Indonesian: return "id";
                default: return null;
            }
        }

        [Serializable]
        private sealed class BanInfoRequest
        {
            public string account_id;
        }

        [Serializable]
        private sealed class BanInfoResponse
        {
            public bool ok;
            public bool is_banned;
            public string banned_until;
            public string ban_message;
            public string reason;
        }

        /// <summary>Edge Function <c>get-ban-info</c>로 차단 정보를 조회합니다. 미차단·조회 실패는 null.</summary>
        /// <param name="accountId">조회 대상 <c>auth.users.id</c>. 비어 있으면 null 반환.</param>
        private static async Task<SupabaseBanInfo> FetchBanInfoAsync(string accountId)
        {
            if (string.IsNullOrWhiteSpace(accountId) || _bootstrap?.EdgeFunctionsService == null)
                return null;

            try
            {
                var result = await _bootstrap.EdgeFunctionsService.InvokeAsync<BanInfoResponse>(
                    _getBanInfoFunctionName,
                    accessToken: null,
                    requestBody: new BanInfoRequest { account_id = accountId });

                if (result == null || !result.IsSuccess || result.Data == null || !result.Data.ok || !result.Data.is_banned)
                    return null;

                DateTimeOffset? bannedUntil = null;
                if (!string.IsNullOrWhiteSpace(result.Data.banned_until)
                    && DateTimeOffset.TryParse(result.Data.banned_until, null, System.Globalization.DateTimeStyles.RoundtripKind, out var parsed))
                    bannedUntil = parsed;

                return new SupabaseBanInfo(accountId, bannedUntil, result.Data.ban_message);
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[Supabase.BanInfo] 차단 정보 조회 실패: {e.Message}");
                return null;
            }
        }

        /// <summary>이 기기 지문의 익명 복구 토큰 행을 삭제합니다(best-effort, 실패 무시).</summary>
        private static async Task TryDeleteAnonymousRecoveryForCurrentDeviceAsync()
        {
            var svc = AnonymousRecoveryService;
            if (svc == null)
                return;

            var fingerprintHash = DeviceFingerprintProvider.TryCreateHashedFingerprint(_initializedProjectUrl);
            if (string.IsNullOrWhiteSpace(fingerprintHash))
                return;

            try
            {
                var deleted = await svc.DeleteByFingerprintAsync(fingerprintHash, GetCurrentServerCode());

                // 실제로 지워졌을 때만 보호를 푼다. 안 풀면 계정 연동 등으로 쪽지를 지운 뒤에도
                // 플래그가 남아 이 기기에서 다시는 복구 쪽지를 못 쓰게 되고, 반대로 실패했는데 풀면
                // 서버에 그대로 남은 지킬 쪽지가 다음 쓰기에 덮인다.
                if (deleted != null && deleted.IsSuccess)
                    ClearAnonymousRecoveryNoteProtection();
            }
            catch
            {
                // best-effort
            }
        }

        /// <summary>익명 복구 토큰 정리(삭제)→저장(upsert)을 순서대로 수행합니다. 로그인 크리티컬 패스와 병렬 실행하도록 별도 Task로 분리했습니다(best-effort, 실패 무시).</summary>
        private static async Task RunAnonymousRecoveryWritesAsync(SupabaseSession session)
        {
            // 직전 복구 시도가 "서버가 거절함"으로 확정되지 않았으면 기존 쪽지를 그대로 둔다.
            // 여기서 덮어쓰면 방금 만든 새 계정이 그 기기의 주인이 되어, 잠깐 끊겼을 뿐인
            // 직전 계정의 세이브에 다시 닿을 길이 사라진다.
            if (KeepExistingAnonymousRecoveryNote)
                return;

            await TryDeleteAnonymousRecoveryForCurrentDeviceAsync();
            await TryUpsertAnonymousRecoveryTokenAsync(session);
        }

        /// <summary>
        /// 로그인 직후 <c>profiles</c> 본인 행을 보장하고 로그인 파사드가 <see cref="Common.SupabaseSignInResult.Profile"/>로 반환할 프로필을 일회성 전달 슬롯(<c>_pendingSignInProfile</c>)에 채웁니다.
        /// DB 서버 코드가 로컬 선택 서버와 다르면 자동 이주까지 수행합니다(best-effort, 실패는 경고 로그만).
        /// </summary>
        private static async Task TryEnsureProfileRowAfterSignInAsync()
        {
            var svc = _bootstrap?.PublicProfileService;
            if (svc == null)
                return;

            var s = _currentSession;
            if (s == null || s.User == null)
                return;

            if (string.IsNullOrWhiteSpace(s.AccessToken) || string.IsNullOrWhiteSpace(s.User.Id))
                return;

            try
            {
                var r = await svc.EnsureMyProfileRowAsync(s.AccessToken, s.User.Id, s.User.PlayerUserId, GetPlatformString());
                if (r == null || !r.IsSuccess)
                {
                    Debug.LogWarning("[Supabase] 프로필 행 생성 실패: " + (r?.ErrorCode ?? "unknown"));
                    return;
                }

                // 프로필 조회(내부에 displayname-get Edge Function 포함)와 서버 코드 조회는
                // 같은 세션의 독립적인 읽기라 병렬로 실행해 왕복 지연을 줄인다.
                var profileTask = svc.GetProfileAsync(s.AccessToken, s.User.PlayerUserId);
                var serverTask  = svc.GetMyServerIdAsync(s.AccessToken);
                await Task.WhenAll(profileTask, serverTask);

                var profileResult = profileTask.Result;
                if (profileResult?.IsSuccess == true)
                    _pendingSignInProfile = profileResult.Data;

                var mine = serverTask.Result;
                if (mine == null || !mine.IsSuccess || mine.Data.ServerCode.Length == 0)
                    return;

                // _pendingSignInProfile에 DB 서버 코드 반영
                _pendingSignInProfile = new PublicProfile(
                    _pendingSignInProfile.ProfileRowId, _pendingSignInProfile.PlayerUserId, _pendingSignInProfile.Name,
                    _pendingSignInProfile.WithdrawnAtIso, mine.Data.ServerCode);

                await SyncSelectedServerAfterSignInAsync(svc, s.AccessToken, mine.Data.ServerCode);
            }
            catch (Exception e)
            {
                Debug.LogWarning("[Supabase] 프로필 행 생성 중 예외: " + e.Message);
            }
        }

        /// <summary>DB 서버 코드가 로컬에서 고른 서버와 다르면 이주시키고 전달 슬롯의 서버 코드를 맞춥니다(best-effort).</summary>
        private static async Task SyncSelectedServerAfterSignInAsync(
            SupabasePublicProfileService svc, string accessToken, string dbServerCode)
        {
            var selectedCode = GetCurrentServerCode();
            if (string.IsNullOrWhiteSpace(selectedCode) ||
                string.Equals(dbServerCode, selectedCode, StringComparison.OrdinalIgnoreCase))
                return;

            var moved = await svc.TransferServerAsync(accessToken, selectedCode, "sdk_signin_server_sync");
            if (moved == null || !moved.IsSuccess)
                Debug.LogWarning("[Supabase] 로그인 후 서버 이주 실패: " + (moved?.ErrorCode ?? "unknown"));
            else if (_pendingSignInProfile != null)
                _pendingSignInProfile = new PublicProfile(
                    _pendingSignInProfile.ProfileRowId, _pendingSignInProfile.PlayerUserId, _pendingSignInProfile.Name,
                    _pendingSignInProfile.WithdrawnAtIso, selectedCode);
        }

        private enum OneCallSignInOutcome
        {
            /// <summary>탈퇴 예약 없음 — 프로필 보장·조회까지 끝났다.</summary>
            Completed,

            /// <summary>탈퇴 예약이 있다 — 서버는 아무것도 바꾸지 않았다. 탈퇴 가드·예약 게이트로 넘긴다.</summary>
            WithdrawalScheduled,

            /// <summary>호출 자체가 실패해 아무것도 모른다 — 단계별 순서로 처음부터 처리한다.</summary>
            Failed,
        }

        /// <summary>이 프로젝트 DB 에 <c>ts_after_sign_in</c> 이 없음을 확인했다. 이번 실행 동안 묶음 호출을 건너뛴다.</summary>
        private static bool _afterSignInRpcMissing;

        /// <summary>
        /// 로그인 직후 단계(탈퇴 예약 확인·프로필 보장·프로필·닉네임·서버 코드)를 <c>ts_after_sign_in</c> 한 번으로 끝냅니다.
        /// <see cref="OneCallSignInOutcome.Completed"/> 가 아니면 호출자가 기존 순서(탈퇴 가드·예약 게이트 → 프로필 보장)로
        /// 처리합니다. 서버 쪽 처리가 반영된 뒤 응답만 유실돼도 기존 순서가 같은 일을 다시 할 뿐이라 결과는 같습니다.
        /// <para>
        /// 단계마다 따로 부르면 앞 단계 답을 기다리는 왕복이 서너 번 쌓이고, 서버가 쉬다 깨면 왕복마다 첫 연결
        /// 지연이 붙어 자동 로그인이 10초를 넘겼다(2026-10-16 DefenceR 실측).
        /// </para>
        /// </summary>
        private static async Task<OneCallSignInOutcome> TryCompleteSignInInOneCallAsync()
        {
            if (_afterSignInRpcMissing)
                return OneCallSignInOutcome.Failed;

            var svc = _bootstrap?.PublicProfileService;
            var s = _currentSession;
            if (svc == null || s == null || s.User == null)
                return OneCallSignInOutcome.Failed;
            if (string.IsNullOrWhiteSpace(s.AccessToken) || string.IsNullOrWhiteSpace(s.User.Id))
                return OneCallSignInOutcome.Failed;

            SupabaseResult<AfterSignInSnapshot> r;
            try
            {
                r = await svc.AfterSignInAsync(s.AccessToken, s.User.Id, s.User.PlayerUserId, GetPlatformString());
            }
            catch (Exception e)
            {
                Debug.LogWarning("[Supabase] 로그인 후처리 묶음 호출 중 예외 — 단계별로 다시 처리합니다: " + e.Message);
                return OneCallSignInOutcome.Failed;
            }

            if (r == null || !r.IsSuccess || r.Data == null)
            {
                if (r?.ErrorCode == SupabasePublicProfileService.AfterSignInRpcMissing)
                {
                    _afterSignInRpcMissing = true;
                    Debug.LogWarning("[Supabase] DB 에 ts_after_sign_in 이 없어 로그인 후처리를 단계별로 합니다(느림). install.sql 을 다시 적용하세요.");
                }
                else
                {
                    Debug.LogWarning("[Supabase] 로그인 후처리 묶음 호출 실패 — 단계별로 다시 처리합니다: " + (r?.ErrorCode ?? "unknown"));
                }
                return OneCallSignInOutcome.Failed;
            }

            if (!string.IsNullOrEmpty(r.Data.WithdrawnAtIso))
                return OneCallSignInOutcome.WithdrawalScheduled;
            if (r.Data.Profile == null)
                return OneCallSignInOutcome.Failed;

            // 탈퇴 예약이 없음이 확인됐다 — 예약 게이트가 not-scheduled 일 때 하던 로컬 정리와 같다.
            ClearStoredWithdrawalGateStatus();
            ClearStoredWithdrawalCancelToken();

            _pendingSignInProfile = r.Data.Profile;

            // 서버 이주는 덤이다(best-effort). 여기서 실패해도 후처리는 끝난 것이다.
            if (r.Data.Profile.ServerCode.Length > 0)
            {
                try
                {
                    await SyncSelectedServerAfterSignInAsync(svc, s.AccessToken, r.Data.Profile.ServerCode);
                }
                catch (Exception e)
                {
                    Debug.LogWarning("[Supabase] 로그인 후 서버 이주 중 예외: " + e.Message);
                }
            }

            return OneCallSignInOutcome.Completed;
        }

        /// <summary>
        /// 로그인 직후 공통 단계. 탈퇴 게이트가 걸리면 그 결과를, 통과했으면 null 을 돌려줍니다.
        /// 보통은 <see cref="TryCompleteSignInInOneCallAsync"/> 한 번으로 끝나고, 탈퇴 예약이 있는 계정만 기존 순서를 탑니다.
        /// </summary>
        private static async Task<SupabaseResult<SupabaseSession>> RunPostSignInStepsAsync(
            SignInMethodKind method,
            bool allowRecreateOnDeletion = true)
        {
            var before = _sessionCutCount;
            var gated = await RunPostSignInStepsCoreAsync(method, allowRecreateOnDeletion);
            return gated ?? SessionCutSince(before);
        }

        /// <summary>
        /// 로그인 처리 중 서버가 세션을 끊었으면(다른 기기 로그인·점검) 그 사유의 실패를, 아니면 null 을 돌려줍니다.
        /// 끊긴 뒤의 단계는 세션이 없어 조용히 건너뛰므로, 이걸 보지 않으면 로그인이 "성공"으로 끝난다.
        /// </summary>
        private static SupabaseResult<SupabaseSession> SessionCutSince(int countBefore) =>
            _sessionCutCount != countBefore && !IsLoggedIn
                ? SupabaseResult<SupabaseSession>.Fail(_sessionCutReason ?? SupabaseErrorCode.DuplicateLogin)
                : null;

        private static async Task<SupabaseResult<SupabaseSession>> RunPostSignInStepsCoreAsync(
            SignInMethodKind method,
            bool allowRecreateOnDeletion)
        {
            var outcome = await TryCompleteSignInInOneCallAsync();
            if (outcome == OneCallSignInOutcome.Completed)
                return null;

            // 게이트는 "예약 없음"을 확인했을 때만 null 을 돌려준다(모르면 스스로 로그인을 멈춘다).
            // 그래서 묶음 호출이 예약을 알렸어도, 그 사이 취소돼 게이트가 없음을 확인했으면 그대로 진행한다.
            var knownScheduled = outcome == OneCallSignInOutcome.WithdrawalScheduled;
            var gated = await RunWithdrawalGatesAfterSignInAsync(method, allowRecreateOnDeletion, knownScheduled);
            if (gated != null)
                return gated;

            await TryEnsureProfileRowAfterSignInAsync();
            return null;
        }

        /// <summary>
        /// 탈퇴 게이트를 이미 거친 경로의 프로필 보장. 한 번 왕복으로 끝내고, 안 되면 단계별로 처리합니다.
        /// 그런데도 탈퇴 예약이 보이면(게이트 뒤에 예약이 생긴 경합) 로그인을 멈춘 결과를, 아니면 null 을 돌려줍니다.
        /// </summary>
        private static async Task<SupabaseResult<SupabaseSession>> EnsureProfileAfterSignInAsync()
        {
            var before = _sessionCutCount;
            var outcome = await TryCompleteSignInInOneCallAsync();
            if (outcome == OneCallSignInOutcome.WithdrawalScheduled)
                return StopSignInWithdrawalUnconfirmed("게이트 통과 뒤 탈퇴 예약이 보임", configProblem: false);

            if (outcome != OneCallSignInOutcome.Completed)
                await TryEnsureProfileRowAfterSignInAsync();
            return SessionCutSince(before);
        }

        /// <summary>
        /// 탈퇴 예약 상태를 확인하지 못했거나(조회 실패), 예약 계정을 막지도 지우지도 못했을 때 로그인을 멈춥니다.
        /// 통과시키면 예약 중인 계정으로 본편에 들어가 버린다. 저장 토큰은 남겨 다음 로그인·자동 로그인에서 게이트를 다시 탄다.
        /// </summary>
        /// <param name="why">로그에 남길 원인.</param>
        /// <param name="configProblem">
        /// true 면 다시 로그인해도 풀리지 않는 설정 문제(유예가 지났는데 삭제 실패 등)라 Error 로 남긴다.
        /// false 면 통신 실패처럼 재시도로 풀리는 경우라 경고로 남긴다.
        /// </param>
        private static SupabaseResult<SupabaseSession> StopSignInWithdrawalUnconfirmed(string why, bool configProblem)
        {
            var message = "[Supabase] 탈퇴 예약 계정의 처리를 끝내지 못해 로그인을 멈춥니다: " + why;
            if (configProblem)
                Debug.LogError(message);
            else
                Debug.LogWarning(message + " — 다시 로그인하면 이어서 처리합니다.");
            SaveSessionToStorage();
            ClearSession(clearStorage: false, deleteUserSessionRow: false);
            SetAutoLoginBlocked(false);
            return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.WithdrawalStatusUnconfirmed);
        }

        /// <summary>현재 Unity 런타임 플랫폼을 소문자 문자열로 반환합니다 (android, ios, windows, macos, webgl 등).</summary>
        private static string GetPlatformString()
        {
            switch (UnityEngine.Application.platform)
            {
                case UnityEngine.RuntimePlatform.Android:         return "android";
                case UnityEngine.RuntimePlatform.IPhonePlayer:    return "ios";
                case UnityEngine.RuntimePlatform.WindowsPlayer:
                case UnityEngine.RuntimePlatform.WindowsEditor:   return "windows";
                case UnityEngine.RuntimePlatform.OSXPlayer:
                case UnityEngine.RuntimePlatform.OSXEditor:       return "macos";
                case UnityEngine.RuntimePlatform.WebGLPlayer:     return "webgl";
                case UnityEngine.RuntimePlatform.LinuxPlayer:
                case UnityEngine.RuntimePlatform.LinuxEditor:     return "linux";
                default: return UnityEngine.Application.platform.ToString().ToLowerInvariant();
            }
        }

        /// <summary>
        /// Google 신규 가입으로 판단되면 구글이 넣은 <c>user_metadata.displayName</c>을 <c>Player_xxxxxxxx</c>로 덮어쓰고 세션을 갱신합니다.
        /// </summary>
        private static async Task TryApplyAnonymousNameAfterNewGoogleSignUpAsync()
        {
            var s = _currentSession;
            if (s == null || s.User == null || s.likely_brand_new_google_signup == false)
                return;

            if (Auth == null)
                return;

            if (string.IsNullOrWhiteSpace(s.AccessToken) || string.IsNullOrWhiteSpace(s.RefreshToken))
                return;

            var def = SupabaseAuthService.BuildAnonymousDefaultNameFromAuthUserId(s.User.Id);
            var upd = await Auth.UpdateUserMetadataNameAsync(s.AccessToken, def);
            if (upd == null || !upd.IsSuccess)
            {
                Debug.LogWarning("[Supabase] Google 신규 유저: 닉네임 메타데이터 초기화 실패: " + (upd?.ErrorCode ?? "unknown"));
                return;
            }

            var refr = await Auth.RefreshSessionAsync(s.RefreshToken);
            if (refr == null || !refr.IsSuccess || refr.Data == null)
            {
                Debug.LogWarning("[Supabase] Google 신규 유저: 닉네임 업데이트 후 세션 갱신 실패: " + (refr?.ErrorCode ?? "unknown"));
                return;
            }

            refr.Data.likely_brand_new_google_signup = false;
            SetSession(refr.Data, SupabaseSessionChangeKind.RestoredOrRefreshed);
            SaveSessionToStorage();
        }

        [Serializable]
        private sealed class WithdrawalGuardRequest
        {
            public string trigger;
        }

        [Serializable]
        private sealed class WithdrawalNowRequest
        {
        }

        [Serializable]
        private sealed class WithdrawalNowResponse
        {
            public bool deleted;
            public string reason;
        }

        [Serializable]
        private sealed class WithdrawalGuardResponse
        {
            public bool deleted;
            public bool should_delete;
            public string action;
            public string reason;
        }

        [Serializable]
        private sealed class WithdrawalCancelIssueRequest
        {
            public string trigger;
        }

        [Serializable]
        private sealed class WithdrawalCancelIssueResponse
        {
            public bool ok;
            public string cancel_token;
            public string expires_at;
            public string reason;
        }

        [Serializable]
        private sealed class WithdrawalCancelRedeemRequest
        {
            public string cancel_token;
        }

        [Serializable]
        private sealed class WithdrawalCancelRedeemResponse
        {
            public bool ok;
            public string reason;
        }

        [Serializable]
        private sealed class NameSetRequest
        {
            public string display_name;
            public string user_id;
        }

        [Serializable]
        private sealed class NameSetResponse
        {
            public bool ok;
            public string reason;
        }

        private sealed class WithdrawalCancelIssueInfo
        {
            public WithdrawalCancelIssueInfo(string cancelToken, string expiresAtIso)
            {
                CancelToken = cancelToken;
                ExpiresAtIso = expiresAtIso;
            }

            public string CancelToken { get; }
            public string ExpiresAtIso { get; }
        }
    }
}

