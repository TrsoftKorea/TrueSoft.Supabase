using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using TrueBase.Core.Common;
using TrueBase.Core.Http;

namespace TrueBase.Core.Auth
{
    /// <summary>
    /// Supabase Auth(GoTrue) REST 호출 서비스. 익명·OIDC ID 토큰 로그인, 세션 갱신, identity 연동/해제, user_metadata 갱신을 담당합니다.
    /// </summary>
    public sealed class SupabaseAuthService
    {
        private readonly string _supabaseUrl;
        private readonly string _publishableKey;
        private readonly ISupabaseHttpClient _httpClient;
        private readonly ISupabaseJsonSerializer _jsonSerializer;
        private readonly Dictionary<string, string> _defaultHeaders;

        public SupabaseAuthService(
            string supabaseUrl,
            string publishableKey,
            ISupabaseHttpClient httpClient,
            ISupabaseJsonSerializer jsonSerializer)
        {
            if (string.IsNullOrWhiteSpace(supabaseUrl))
                throw new ArgumentException("supabaseUrl is null or empty", nameof(supabaseUrl));

            if (string.IsNullOrWhiteSpace(publishableKey))
                throw new ArgumentException("publishableKey is null or empty", nameof(publishableKey));

            _supabaseUrl = supabaseUrl.TrimEnd('/');
            _publishableKey = publishableKey.Trim();
            _httpClient = httpClient ?? throw new ArgumentNullException(nameof(httpClient));
            _jsonSerializer = jsonSerializer ?? throw new ArgumentNullException(nameof(jsonSerializer));
            _defaultHeaders = new Dictionary<string, string>
            {
                { "apikey", _publishableKey },
                { "Content-Type", "application/json" }
            };
        }

        /// <summary>Google OAuth ID Token을 사용하여 로그인합니다.</summary>
        /// <param name="idToken">Google에서 발급한 ID Token(JWT). iOS/웹 클라이언트에서 사용.</param>
        /// <remarks>
        /// Android에서는 <c>GoogleLoginBridge</c>의 <c>TrySignInWithGoogleAsync()</c>를 사용하세요.
        /// ID Token은 반드시 현재 애플리케이션의 OAuth 2.0 클라이언트 ID로 발급되어야 합니다.
        /// </remarks>
        public async Task<SupabaseResult<SupabaseSession>> SignInWithGoogleIdTokenAsync(string idToken)
        {
            return await SignInWithIdTokenAsync("google", idToken);
        }

        /// <summary>Apple ID Token을 사용하여 로그인합니다.</summary>
        /// <param name="idToken">Apple에서 발급한 ID Token(JWT).</param>
        /// <param name="nonce">Sign In with Apple 요청 시 사용한 raw nonce. 토큰에 nonce가 포함돼 있으면 반드시 같은 값을 전달해야 검증에 성공합니다(기본값: null).</param>
        public async Task<SupabaseResult<SupabaseSession>> SignInWithAppleIdTokenAsync(string idToken, string nonce = null)
        {
            return await SignInWithIdTokenAsync("apple", idToken, nonce);
        }

        /// <summary>
        /// 게스트(익명) 로그인.
        /// Supabase Auth의 signInAnonymously()와 동일한 개념으로, 사용자가 입력 없이 가입만 수행합니다.
        /// </summary>
        public async Task<SupabaseResult<SupabaseSession>> SignInAnonymouslyAsync()
        {
            // Supabase Auth 익명 가입은 POST /auth/v1/signup 요청에 빈 JSON 바디({})를 보내는 방식으로 동작합니다.
            // 프로젝트 설정에서 "Anonymous sign-ins" 활성화가 필요합니다.
            var url = $"{_supabaseUrl}/auth/v1/signup";

            var bodyJson = _jsonSerializer.ToJson(new AnonymousSignupRequest());

            var response = await _httpClient.SendAsync(
                method: "POST",
                url: url,
                jsonBody: bodyJson,
                headers: _defaultHeaders);

            return HandleSessionResponse(response, "anonymous_signin_failed");
        }

        /// <summary>
        /// 현재 로그인된 사용자(게스트 포함)에 OIDC ID 토큰으로 identity를 링크합니다.
        /// 호스티드 GoTrue는 <c>POST /user/identities/link_token</c> 대신
        /// <c>POST /token?grant_type=id_token</c> 바디에 <c>link_identity: true</c>를 두고,
        /// <c>Authorization: Bearer</c>에 현재 세션 access token을 넣는 방식(supabase-js <c>linkIdentity</c>)을 사용합니다.
        /// </summary>
        /// <param name="accessToken">현재 로그인 세션의 access token. 이 세션의 계정에 identity가 연동됩니다. 필수.</param>
        /// <param name="provider">OIDC 프로바이더 이름(<c>"google"</c>·<c>"apple"</c> 등). 필수.</param>
        /// <param name="idToken">프로바이더가 발급한 ID Token(JWT). 필수.</param>
        /// <param name="nonce">토큰 발급 시 사용한 raw nonce. 토큰에 nonce가 없으면 생략(기본값: null).</param>
        /// <param name="oauthAccessToken">프로바이더의 OAuth access token. 일부 프로바이더 검증에 추가로 필요할 때만 전달(기본값: null).</param>
        public async Task<SupabaseResult<SupabaseSession>> LinkIdentityWithIdTokenAsync(
            string accessToken,
            string provider,
            string idToken,
            string nonce = null,
            string oauthAccessToken = null)
        {
            if (string.IsNullOrWhiteSpace(accessToken))
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AccessTokenEmpty);

            if (string.IsNullOrWhiteSpace(provider))
                return SupabaseResult<SupabaseSession>.Fail("provider_empty");

            if (string.IsNullOrWhiteSpace(idToken))
                return SupabaseResult<SupabaseSession>.Fail("id_token_empty");

            var url = $"{_supabaseUrl}/auth/v1/token?grant_type=id_token";
            var bodyJson = BuildIdTokenLinkIdentityJson(
                provider.Trim(),
                idToken.Trim(),
                nonce,
                string.IsNullOrWhiteSpace(oauthAccessToken) ? null : oauthAccessToken.Trim());

            var headers = new Dictionary<string, string>
            {
                { "apikey", _publishableKey },
                { "Authorization", "Bearer " + accessToken.Trim() },
                { "Content-Type", "application/json" }
            };

            var response = await _httpClient.SendAsync(
                method: "POST",
                url: url,
                jsonBody: bodyJson,
                headers: headers);

            return HandleSessionResponse(response, "link_identity_id_token_failed");
        }

        private static string BuildIdTokenLinkIdentityJson(
            string provider,
            string idToken,
            string nonce,
            string oauthAccessToken)
        {
            var sb = new StringBuilder(256);
            sb.Append("{\"provider\":\"").Append(SupabaseCoreHelper.EscapeJson(provider))
                .Append("\",\"id_token\":\"").Append(SupabaseCoreHelper.EscapeJson(idToken))
                .Append("\",\"link_identity\":true");
            if (string.IsNullOrWhiteSpace(nonce) == false)
                sb.Append(",\"nonce\":\"").Append(SupabaseCoreHelper.EscapeJson(nonce.Trim())).Append('"');
            if (string.IsNullOrWhiteSpace(oauthAccessToken) == false)
                sb.Append(",\"access_token\":\"").Append(SupabaseCoreHelper.EscapeJson(oauthAccessToken)).Append('"');
            sb.Append('}');
            return sb.ToString();
        }

        /// <summary>
        /// 현재 로그인된 사용자(게스트 포함)에 OAuth identity 를 브라우저로 연동할 주소를 받습니다
        /// (<c>GET /auth/v1/user/identities/authorize</c>, supabase-js <c>linkIdentity</c> 의 PKCE 흐름).
        /// 이 주소를 브라우저로 열어 로그인을 마치면 <paramref name="redirectTo"/> 로 일회용 code 가 돌아오고,
        /// <see cref="ExchangeCodeForSessionAsync"/> 가 그 code 를 연동된 같은 계정의 세션으로 바꾼다.
        /// </summary>
        /// <param name="accessToken">연동할 계정의 현재 access token. 필수.</param>
        /// <param name="provider">OAuth 프로바이더 이름(<c>"apple"</c> 등). 필수.</param>
        /// <param name="redirectTo">로그인을 마친 브라우저가 돌아올 앱 딥링크. 로그인 설정의 Redirect URL 허용 목록에 있어야 한다.</param>
        /// <param name="codeChallenge">이 기기가 만든 원래 값의 SHA-256 해시(base64url). 필수.</param>
        public async Task<SupabaseResult<string>> GetLinkIdentityUrlAsync(
            string accessToken,
            string provider,
            string redirectTo,
            string codeChallenge)
        {
            if (string.IsNullOrWhiteSpace(accessToken))
                return SupabaseResult<string>.Fail(SupabaseErrorCode.AccessTokenEmpty);

            if (string.IsNullOrWhiteSpace(provider))
                return SupabaseResult<string>.Fail("provider_empty");

            var url = $"{_supabaseUrl}/auth/v1/user/identities/authorize"
                    + $"?provider={Uri.EscapeDataString(provider.Trim())}"
                    + $"&redirect_to={Uri.EscapeDataString(redirectTo ?? string.Empty)}"
                    + $"&code_challenge={Uri.EscapeDataString(codeChallenge ?? string.Empty)}"
                    + "&code_challenge_method=s256"
                    + "&skip_http_redirect=true";

            var headers = new Dictionary<string, string>
            {
                { "apikey", _publishableKey },
                { "Authorization", "Bearer " + accessToken.Trim() }
            };

            var response = await _httpClient.SendAsync(method: "GET", url: url, jsonBody: null, headers: headers);

            if (response == null || response.StatusCode == 0 || response.StatusCode == 429 || response.StatusCode >= 500)
                return SupabaseResult<string>.Fail(SupabaseErrorCode.NetworkError);

            if (response.IsSuccess == false)
            {
                // 차단·이미 연동됨은 사유 코드로 바뀌어 온다(ExtractErrorMessage).
                var reason = ExtractErrorMessage(response.Body) ?? "link_identity_authorize_failed";
                return SupabaseResult<string>.Fail(reason);
            }

            try
            {
                var authorizeUrl = JObject.Parse(response.Body ?? "{}")["url"]?.Value<string>();
                return string.IsNullOrWhiteSpace(authorizeUrl)
                    ? SupabaseResult<string>.Fail("link_identity_authorize_failed")
                    : SupabaseResult<string>.Success(authorizeUrl);
            }
            catch (Exception)
            {
                return SupabaseResult<string>.Fail("link_identity_authorize_failed");
            }
        }

        /// <summary>
        /// 현재 사용자에 연동된 identity 중 지정 <paramref name="provider"/>를 해제합니다.
        /// <c>GET /auth/v1/user</c>로 identity_id를 찾은 뒤 <c>DELETE /auth/v1/user/identities/{identity_id}</c>를 호출합니다.
        /// GoTrue 제약상 마지막 남은 identity는 해제할 수 없습니다(해제 후 로그인 수단이 0개가 되는 경우 <c>cannot_unlink_last_identity</c> 실패).
        /// </summary>
        /// <param name="accessToken">현재 로그인 세션의 access token. 필수.</param>
        /// <param name="provider">해제할 프로바이더 이름(<c>"google"</c>·<c>"apple"</c> 등, 대소문자 무시). 연동돼 있지 않으면 <c>identity_not_linked</c> 실패.</param>
        public async Task<SupabaseResult<bool>> UnlinkIdentityByProviderAsync(string accessToken, string provider)
        {
            if (string.IsNullOrWhiteSpace(accessToken))
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.AccessTokenEmpty);

            if (string.IsNullOrWhiteSpace(provider))
                return SupabaseResult<bool>.Fail("provider_empty");

            var headers = new Dictionary<string, string>
            {
                { "apikey", _publishableKey },
                { "Authorization", "Bearer " + accessToken.Trim() },
                { "Content-Type", "application/json" }
            };

            // 1) 현재 사용자의 identity 목록을 조회해 해제할 identity_id를 찾습니다.
            var userResponse = await _httpClient.SendAsync(
                method: "GET",
                url: $"{_supabaseUrl}/auth/v1/user",
                jsonBody: null,
                headers: headers);

            if (userResponse == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NetworkError);

            if (userResponse.IsSuccess == false)
            {
                var msg = ExtractErrorMessage(userResponse.Body)
                          ?? userResponse.ErrorMessage ?? "unlink_user_fetch_failed";
                return SupabaseResult<bool>.Fail(msg);
            }

            string identityId;
            int identityCount;
            try
            {
                var jo = JObject.Parse(userResponse.Body);
                if (jo["identities"] is not JArray identities)
                    return SupabaseResult<bool>.Fail(SupabaseErrorCode.IdentityNotLinked);

                identityCount = identities.Count;
                identityId = null;
                foreach (var id in identities)
                {
                    var p = id?["provider"]?.Value<string>();
                    if (string.Equals(p, provider.Trim(), StringComparison.OrdinalIgnoreCase))
                    {
                        identityId = id?["identity_id"]?.Value<string>() ?? id?["id"]?.Value<string>();
                        break;
                    }
                }
            }
            catch (Exception e)
            {
                return SupabaseResult<bool>.Fail("unlink_identity_parse_failed:" + e.Message);
            }

            if (string.IsNullOrWhiteSpace(identityId))
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.IdentityNotLinked);

            if (identityCount <= 1)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.CannotUnlinkLastIdentity);

            // 2) identity 해제.
            var deleteResponse = await _httpClient.SendAsync(
                method: "DELETE",
                url: $"{_supabaseUrl}/auth/v1/user/identities/{identityId}",
                jsonBody: null,
                headers: headers);

            if (deleteResponse == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NetworkError);

            if (deleteResponse.IsSuccess == false)
            {
                var msg = ExtractErrorMessage(deleteResponse.Body)
                          ?? deleteResponse.ErrorMessage ?? "unlink_failed";
                return SupabaseResult<bool>.Fail(msg);
            }

            return SupabaseResult<bool>.Success(true);
        }

        /// <summary>OIDC ID 토큰으로 로그인합니다 (<c>POST /auth/v1/token?grant_type=id_token</c>).</summary>
        /// <param name="provider">OIDC 프로바이더 이름(<c>"google"</c>·<c>"apple"</c> 등). 필수.</param>
        /// <param name="idToken">프로바이더가 발급한 ID Token(JWT). 필수.</param>
        /// <param name="nonce">토큰 발급 시 사용한 raw nonce. 토큰에 nonce가 없으면 생략(기본값: null).</param>
        public async Task<SupabaseResult<SupabaseSession>> SignInWithIdTokenAsync(
            string provider,
            string idToken,
            string nonce = null)
        {
            if (string.IsNullOrWhiteSpace(provider))
                return SupabaseResult<SupabaseSession>.Fail("provider_empty");

            if (string.IsNullOrWhiteSpace(idToken))
                return SupabaseResult<SupabaseSession>.Fail("id_token_empty");

            var url = $"{_supabaseUrl}/auth/v1/token?grant_type=id_token";

            var body = new SignInWithIdTokenRequest
            {
                provider = provider,
                id_token = idToken,
                nonce = nonce
            };

            var bodyJson = _jsonSerializer.ToJson(body);

            var response = await _httpClient.SendAsync(
                method: "POST",
                url: url,
                jsonBody: bodyJson,
                headers: _defaultHeaders);

            return HandleSessionResponse(response, "supabase_auth_failed");
        }

        /// <summary>refresh token으로 세션을 갱신합니다 (<c>POST /auth/v1/token?grant_type=refresh_token</c>). 성공 시 새 access/refresh 토큰 쌍이 발급됩니다.</summary>
        /// <param name="refreshToken">저장해 둔 Supabase Auth refresh_token. 필수.</param>
        public async Task<SupabaseResult<SupabaseSession>> RefreshSessionAsync(string refreshToken)
        {
            if (string.IsNullOrWhiteSpace(refreshToken))
                return SupabaseResult<SupabaseSession>.Fail("refresh_token_empty");

            var url = $"{_supabaseUrl}/auth/v1/token?grant_type=refresh_token";

            var body = new RefreshTokenRequest
            {
                refresh_token = refreshToken
            };

            var bodyJson = _jsonSerializer.ToJson(body);

            var response = await _httpClient.SendAsync(
                method: "POST",
                url: url,
                jsonBody: bodyJson,
                headers: _defaultHeaders);

            return HandleSessionResponse(response, "refresh_failed");
        }

        /// <summary>
        /// 브라우저 로그인(PKCE)이 돌려준 일회용 코드를 세션으로 바꿉니다 (<c>POST /auth/v1/token?grant_type=pkce</c>).
        /// 로그인을 시작한 기기만 가진 <paramref name="codeVerifier"/>가 있어야 바뀌므로, 돌아오는 주소를 다른 앱이 가로채도 쓸 수 없습니다.
        /// </summary>
        /// <param name="authCode">돌아온 주소의 <c>code</c> 값. 필수.</param>
        /// <param name="codeVerifier">로그인을 시작할 때 만든 원래 값(해시를 <c>code_challenge</c>로 보낸 것). 필수.</param>
        public async Task<SupabaseResult<SupabaseSession>> ExchangeCodeForSessionAsync(string authCode, string codeVerifier)
        {
            if (string.IsNullOrWhiteSpace(authCode))
                return SupabaseResult<SupabaseSession>.Fail("auth_code_empty");

            if (string.IsNullOrWhiteSpace(codeVerifier))
                return SupabaseResult<SupabaseSession>.Fail("code_verifier_empty");

            var url = $"{_supabaseUrl}/auth/v1/token?grant_type=pkce";

            var bodyJson = _jsonSerializer.ToJson(new PkceExchangeRequest
            {
                auth_code = authCode.Trim(),
                code_verifier = codeVerifier
            });

            var response = await _httpClient.SendAsync(
                method: "POST",
                url: url,
                jsonBody: bodyJson,
                headers: _defaultHeaders);

            return HandleSessionResponse(response, "pkce_exchange_failed");
        }

        private SupabaseResult<SupabaseSession> HandleSessionResponse(SupabaseHttpResponse response, string defaultError)
        {
            if (response == null)
                return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NetworkError);

            if (response.IsSuccess == false)
            {
                // 응답을 못 받음·과부하·서버 오류는 잠깐 뒤 다시 하면 되는 실패다 — 토큰을 거절한 것과 가르도록
                // 사유를 네트워크로 모은다(세션 갱신 관문이 이 둘을 다르게 다룬다).
                if (response.StatusCode == 0 || response.StatusCode == 429 || response.StatusCode >= 500)
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.NetworkError);

                var errorMessage = ExtractErrorMessage(response.Body);
                if (string.IsNullOrWhiteSpace(errorMessage))
                    errorMessage = response.ErrorMessage ?? defaultError;

                return SupabaseResult<SupabaseSession>.Fail(errorMessage);
            }

            if (string.IsNullOrWhiteSpace(response.Body))
                return SupabaseResult<SupabaseSession>.Fail("response_body_empty");

            try
            {
                var session = _jsonSerializer.FromJson<SupabaseSession>(response.Body);

                if (session == null)
                    return SupabaseResult<SupabaseSession>.Fail("session_null");

                if (string.IsNullOrWhiteSpace(session.access_token))
                    return SupabaseResult<SupabaseSession>.Fail(SupabaseErrorCode.AccessTokenEmpty);

                // profiles.user_id / user_saves.user_id에 넣을 안정 id를 session에 반영합니다.
                ApplyStablePlayerUserId(session, response.Body);
                ApplyLinkedProviders(session, response.Body);
                session.likely_brand_new_google_signup = ComputeLikelyBrandNewGoogleSignUp(response.Body);

                return SupabaseResult<SupabaseSession>.Success(session);
            }
            catch (Exception e)
            {
                return SupabaseResult<SupabaseSession>.Fail("session_parse_exception:" + e.Message);
            }
        }

        /// <summary>
        /// 응답 JSON의 <c>user.identities[].provider</c>를 읽어 <see cref="SupabaseUser.linked_providers"/>에 저장합니다.
        /// </summary>
        private static void ApplyLinkedProviders(SupabaseSession session, string responseBody)
        {
            if (session?.user == null || string.IsNullOrWhiteSpace(responseBody))
                return;

            try
            {
                var jo = JObject.Parse(responseBody);
                if (jo["user"]?["identities"] is not JArray identities || identities.Count == 0)
                {
                    session.user.linked_providers = System.Array.Empty<string>();
                    return;
                }

                var providers = new System.Collections.Generic.List<string>(identities.Count);
                foreach (var identity in identities)
                {
                    var p = identity?["provider"]?.Value<string>();
                    if (!string.IsNullOrWhiteSpace(p))
                        providers.Add(p.ToLowerInvariant());
                }
                session.user.linked_providers = providers.ToArray();
            }
            catch
            {
                session.user.linked_providers = System.Array.Empty<string>();
            }
        }

        /// <summary>
        /// <c>profiles</c>/<c>user_saves</c>의 <c>user_id</c> 컬럼용. OAuth <c>identity_data.sub</c>가 있으면 사용하고, 없으면 auth user id.
        /// </summary>
        private static void ApplyStablePlayerUserId(SupabaseSession session, string responseBody)
        {
            if (session?.user == null || string.IsNullOrWhiteSpace(responseBody))
                return;

            try
            {
                var jo = JObject.Parse(responseBody);
                var userToken = jo["user"];
                var stable = ExtractStablePlayerUserId(userToken);
                if (string.IsNullOrWhiteSpace(stable) == false)
                    session.user.player_user_id = stable.Trim();
                else if (string.IsNullOrWhiteSpace(session.user.id) == false)
                    session.user.player_user_id = session.user.id.Trim();
            }
            catch
            {
                if (string.IsNullOrWhiteSpace(session.user.id) == false)
                    session.user.player_user_id = session.user.id.Trim();
            }
        }

        /// <summary>
        /// Google OAuth로 <b>방금</b> 생성된 Auth 사용자로 보이면 true (<c>created_at</c> ≈ <c>last_sign_in_at</c>).
        /// </summary>
        private static bool ComputeLikelyBrandNewGoogleSignUp(string responseBody)
        {
            if (string.IsNullOrWhiteSpace(responseBody))
                return false;

            try
            {
                var jo = JObject.Parse(responseBody);
                var user = jo["user"];
                if (user == null || UserHasGoogleIdentity(user) == false)
                    return false;

                return CreatedWithinSecondsOfLastSignIn(user, maxSeconds: 12d);
            }
            catch
            {
                return false;
            }
        }

        private static bool UserHasGoogleIdentity(JToken user)
        {
            if (user["identities"] is not JArray identities || identities.Count == 0)
                return false;

            foreach (var id in identities)
            {
                var p = id?["provider"]?.Value<string>();
                if (string.Equals(p, "google", StringComparison.OrdinalIgnoreCase))
                    return true;
            }

            return false;
        }

        private static bool CreatedWithinSecondsOfLastSignIn(JToken user, double maxSeconds)
        {
            var cStr = user["created_at"]?.Value<string>();
            var lStr = user["last_sign_in_at"]?.Value<string>();
            if (string.IsNullOrWhiteSpace(cStr) || string.IsNullOrWhiteSpace(lStr))
                return false;

            if (DateTime.TryParse(cStr, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var c) == false)
                return false;
            if (DateTime.TryParse(lStr, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var l) == false)
                return false;

            return Math.Abs((l - c).TotalSeconds) <= maxSeconds;
        }

        /// <summary>
        /// <c>auth.users.id</c>(UUID)로부터 규칙에 맞는 익명 기본 displayName을 만듭니다 (<c>Player_</c> + UUID 앞 8자, 소문자).
        /// </summary>
        public static string BuildAnonymousDefaultNameFromAuthUserId(string authUserId)
        {
            if (string.IsNullOrWhiteSpace(authUserId))
                return "Player_unknown";

            var compact = authUserId.Replace("-", "");
            if (compact.Length < 8)
                compact = compact.PadRight(8, '0');
            return "Player_" + compact.Substring(0, 8).ToLowerInvariant();
        }

        /// <summary>
        /// <c>PUT /auth/v1/user</c>로 <c>user_metadata</c>의 <c>displayName</c>, <c>full_name</c>, <c>name</c>을 같은 값으로 갱신합니다(Google OIDC·대시보드 표시와 맞춤).
        /// </summary>
        /// <param name="accessToken">현재 로그인 세션의 access token. 필수.</param>
        /// <param name="displayName">설정할 표시 이름. 필수 — 앞뒤 공백은 제거되어 전송됩니다.</param>
        public async Task<SupabaseResult<bool>> UpdateUserMetadataNameAsync(string accessToken, string displayName)
        {
            if (string.IsNullOrWhiteSpace(accessToken))
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.AccessTokenEmpty);

            if (string.IsNullOrWhiteSpace(displayName))
                return SupabaseResult<bool>.Fail("display_name_empty");

            var url = $"{_supabaseUrl}/auth/v1/user";
            var d = displayName.Trim();
            // Google 등은 full_name/name을 쓰고 Studio도 그걸 표시하는 경우가 있어 displayName과 같이 맞춥니다.
            var bodyJson = _jsonSerializer.ToJson(new UpdateUserMetadataBody
            {
                data = new UserMetadataNamePatch
                {
                    displayName = d,
                    full_name = d,
                    name = d
                }
            });

            var headers = new Dictionary<string, string>
            {
                { "apikey", _publishableKey },
                { "Authorization", "Bearer " + accessToken.Trim() },
                { "Content-Type", "application/json" }
            };

            var response = await _httpClient.SendAsync(
                method: "PUT",
                url: url,
                jsonBody: bodyJson,
                headers: headers);

            if (response == null)
                return SupabaseResult<bool>.Fail(SupabaseErrorCode.NetworkError);

            if (response.IsSuccess == false)
            {
                var msg = ExtractErrorMessage(response.Body);
                if (string.IsNullOrWhiteSpace(msg))
                    msg = response.ErrorMessage ?? response.Body ?? "auth_update_user_failed";
                return SupabaseResult<bool>.Fail(msg);
            }

            return SupabaseResult<bool>.Success(true);
        }

        private static string ExtractStablePlayerUserId(JToken userToken)
        {
            if (userToken == null)
                return null;

            if (userToken["identities"] is JArray identities && identities.Count > 0)
            {
                var idData = identities[0]?["identity_data"];
                if (idData != null)
                {
                    var sub = idData["sub"]?.Value<string>();
                    if (string.IsNullOrWhiteSpace(sub) == false)
                        return sub;
                }
            }

            return userToken["id"]?.Value<string>();
        }

        private static bool MentionsIdToken(string text) =>
            !string.IsNullOrEmpty(text)
            && (text.IndexOf("id token", StringComparison.OrdinalIgnoreCase) >= 0
                || text.IndexOf("id_token", StringComparison.OrdinalIgnoreCase) >= 0);

        private string ExtractErrorMessage(string body)
        {
            if (string.IsNullOrWhiteSpace(body))
                return null;

            try
            {
                var error = _jsonSerializer.FromJson<SupabaseErrorResponse>(body);

                if (error == null)
                    return null;

                // 차단은 사유 코드로 돌려준다 — msg("User is banned")를 그대로 넘기면 Reason 이 Unknown 이 되어
                // 게임이 구글·애플 로그인의 차단을 가르지 못한다(자동 로그인 경로는 "banned" 글자로 따로 잡는다).
                if (error.error_code == "user_banned"
                    || (error.msg?.IndexOf("banned", StringComparison.OrdinalIgnoreCase) ?? -1) >= 0)
                    return SupabaseErrorCode.UserBanned;

                if (error.error_code == "identity_already_exists"
                    || (error.msg?.IndexOf("already linked", StringComparison.OrdinalIgnoreCase) ?? -1) >= 0)
                    return SupabaseErrorCode.IdentityAlreadyLinked;

                // ID 토큰 거절은 코드가 없거나("Bad ID token" — 구글) 넓은 코드(validation_failed — 애플)로 와서 글자로 가른다
                // (2026-11-10 시험 프로젝트에서 잼).
                if (MentionsIdToken(error.msg) || MentionsIdToken(error.error_description))
                    return SupabaseErrorCode.IdTokenInvalid;

                if (string.IsNullOrWhiteSpace(error.msg) == false)
                    return error.msg;

                if (string.IsNullOrWhiteSpace(error.error_description) == false)
                    return error.error_description;

                if (string.IsNullOrWhiteSpace(error.error) == false)
                    return error.error;

                return null;
            }
            catch
            {
                return null;
            }
        }

        [Serializable]
        private sealed class SignInWithIdTokenRequest
        {
            public string provider;
            public string id_token;
            public string nonce;
        }

        [Serializable]
        private sealed class AnonymousSignupRequest
        {
            // JsonUtility로 "{}"를 만들기 위한 용도입니다.
        }

        [Serializable]
        private sealed class RefreshTokenRequest
        {
            public string refresh_token;
        }

        [Serializable]
        private sealed class PkceExchangeRequest
        {
            public string auth_code;
            public string code_verifier;
        }

        [Serializable]
        private sealed class SupabaseErrorResponse
        {
            public string error;
            public string error_description;
            public string msg;
            public string error_code;
            public int code;
        }

        [Serializable]
        private sealed class UpdateUserMetadataBody
        {
            public UserMetadataNamePatch data;
        }

        [Serializable]
        private sealed class UserMetadataNamePatch
        {
            public string displayName;
            public string full_name;
            public string name;
        }

    }
}