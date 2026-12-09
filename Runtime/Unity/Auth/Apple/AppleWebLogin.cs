using System;
using System.Collections;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using TrueBase.Core.Common;
using UnityEngine;

namespace TrueBase.Unity.Auth.Apple
{
    /// <summary>
    /// Android 등 네이티브 Sign in with Apple을 쓸 수 없는 플랫폼에서, Supabase 호스팅 OAuth(브라우저) +
    /// 딥링크로 Apple 로그인·연동을 수행하는 헬퍼입니다.
    ///
    /// 흐름: 시스템 브라우저로 Supabase 주소를 열고 → Apple 로그인 →
    /// Supabase가 앱 딥링크(<c>{scheme}://login-callback</c>)로 일회용 code를 붙여 돌려보내면 →
    /// 이 기기의 원래 값과 함께 세션으로 바꿉니다(PKCE).
    /// 딥링크 없이 앱으로 돌아오면(브라우저를 닫거나 뒤로 가기) 취소로 끝냅니다.
    ///
    /// 사전 준비: Supabase 대시보드 Apple provider 설정, Redirect URL 허용목록에 딥링크 등록,
    /// AndroidManifest에 해당 스킴의 deep link intent-filter 추가.
    /// </summary>
    internal static class AppleWebLogin
    {
        /// <summary>브라우저가 돌려보낸 딥링크와, 그 code 를 세션으로 바꿀 때 함께 낼 원래 값.</summary>
        internal readonly struct Redirect
        {
            public readonly string Url;
            public readonly string CodeVerifier;
            public Redirect(string url, string codeVerifier) { Url = url; CodeVerifier = codeVerifier; }
        }

        // 앱으로 돌아온 뒤 딥링크를 이만큼 기다린다. 딥링크는 돌아오는 순간과 거의 같이 오지만 기기마다 순서가 다르다.
        private const float CancelGraceSeconds = 2f;

        private static TaskCompletionSource<SupabaseResult<Redirect>> _pending;
        private static string _expectedScheme;
        // 로그인을 시작한 이 기기만 아는 값. 돌아온 code 는 이것과 함께여야 세션으로 바뀐다(PKCE).
        private static string _codeVerifier;
        private static ReturnWatcher _watcher;

        /// <summary>
        /// 브라우저로 Apple 로그인을 띄우고, 딥링크로 돌아온 세션으로 로그인을 완료합니다.
        /// </summary>
        /// <param name="redirectScheme">앱 딥링크 스킴(예: <c>mygame</c>). AndroidManifest에 등록된 값과 같아야 합니다.</param>
        /// <param name="redirectHost">딥링크 호스트(기본값: <c>login-callback</c>). Supabase Redirect URL 허용목록과 일치해야 합니다.</param>
        public static async Task<SupabaseResult> TrySignInAsync(string redirectScheme, string redirectHost = "login-callback")
        {
            var redirect = await OpenAsync(redirectScheme, redirectHost,
                (redirectTo, challenge) => Task.FromResult(
                    SupabaseResult<string>.Success(SupabaseSDK.BuildOAuthAuthorizeUrl("apple", redirectTo, challenge))));
            if (!redirect.IsSuccess)
                return SupabaseSDK.FailApple(redirect.ErrorCode);

            return await SupabaseSDK.TryCompleteOAuthRedirectAsync(redirect.Data.Url, redirect.Data.CodeVerifier);
        }

        /// <summary>
        /// 브라우저로 Apple 로그인을 띄워 지금 계정에 Apple 을 연동하고, 돌아온 딥링크를 돌려줍니다.
        /// code 를 세션으로 바꾸고 뒤처리하는 것은 호출자 몫입니다.
        /// </summary>
        /// <param name="accessToken">연동할 계정의 현재 access token.</param>
        public static Task<SupabaseResult<Redirect>> OpenLinkAsync(string redirectScheme, string redirectHost, string accessToken) =>
            OpenAsync(redirectScheme, redirectHost,
                (redirectTo, challenge) => SupabaseSDK.Auth.GetLinkIdentityUrlAsync(accessToken, "apple", redirectTo, challenge));

        private static async Task<SupabaseResult<Redirect>> OpenAsync(
            string redirectScheme,
            string redirectHost,
            Func<string, string, Task<SupabaseResult<string>>> buildUrl)
        {
            if (string.IsNullOrWhiteSpace(redirectScheme))
                return SupabaseResult<Redirect>.Fail(SupabaseErrorCode.OAuthRedirectSchemeEmpty);

            // PlayNANOO 연동 중에는 브라우저 흐름이 PlayNANOO를 태우지 못합니다(Apple id_token이 앱에 없음).
            // 데이터 분기를 막기 위해 조용히 진행하지 않고 실패시킵니다. 정상이라면 PlayNANOO 런타임이 토큰 훅을 등록해 여기까지 오지 않습니다.
            if (SupabaseSDK.IsPlayNanooAppleInterceptionActive)
            {
                Debug.LogError("[Supabase.Auth.Apple] PlayNANOO 연동 중인데 Android Apple 토큰을 받아 올 방법이 등록되지 않았습니다. " +
                               "PlayNANOO 런타임이 SupabaseBridge.RegisterNanooAppleAndroidIdToken 을 부르는지 확인하세요(샘플을 최신으로 다시 가져오기).");
                return SupabaseResult<Redirect>.Fail(SupabaseErrorCode.PlayNanooBrowserAppleUnsupported);
            }

            var codeVerifier = RandomBase64Url(32);
            string challenge;
            using (var sha = SHA256.Create())
                challenge = Base64Url(sha.ComputeHash(Encoding.ASCII.GetBytes(codeVerifier)));

            var scheme = redirectScheme.Trim();
            var url = await buildUrl($"{scheme}://{redirectHost}", challenge);
            if (url == null || !url.IsSuccess || string.IsNullOrWhiteSpace(url.Data))
                return SupabaseResult<Redirect>.Fail(url?.ErrorCode ?? SupabaseErrorCode.AppleLinkFailed);

            // 진행 중이던 흐름이 있으면(사용자가 브라우저에서 취소 후 재시도 등) 교체합니다.
            if (_pending != null && !_pending.Task.IsCompleted)
            {
                Application.deepLinkActivated -= OnDeepLink;
                _pending.TrySetResult(SupabaseResult<Redirect>.Fail(SupabaseErrorCode.OAuthLoginInProgress));
            }

            _expectedScheme = scheme;
            _codeVerifier = codeVerifier;
            var pending = new TaskCompletionSource<SupabaseResult<Redirect>>(TaskCreationOptions.RunContinuationsAsynchronously);
            _pending = pending;

            EnsureWatcher().Arm(pending);
            Application.deepLinkActivated += OnDeepLink;
            Application.OpenURL(url.Data);

            return await pending.Task;
        }

        /// <summary>
        /// 딥링크 콜백. 기대한 스킴(<see cref="_expectedScheme"/>)이 아니면 무시하고 리스너를 유지합니다.
        /// </summary>
        /// <param name="url">OS가 전달한 딥링크 전체 URL. Supabase 세션 파라미터가 붙어 있습니다.</param>
        private static void OnDeepLink(string url)
        {
            if (string.IsNullOrEmpty(url))
                return;

            if (!string.IsNullOrEmpty(_expectedScheme) &&
                !url.StartsWith(_expectedScheme + "://", StringComparison.OrdinalIgnoreCase))
                return;

            var tcs = _pending;
            var verifier = _codeVerifier;
            Clear();
            tcs?.TrySetResult(SupabaseResult<Redirect>.Success(new Redirect(url, verifier)));
        }

        /// <summary>딥링크 없이 앱으로 돌아왔다 — 브라우저를 닫았거나 뒤로 가기로 나왔다.</summary>
        private static void OnReturnedWithoutRedirect(TaskCompletionSource<SupabaseResult<Redirect>> armed)
        {
            if (!ReferenceEquals(_pending, armed))
                return;
            Clear();
            armed.TrySetResult(SupabaseResult<Redirect>.Fail(SupabaseErrorCode.AppleSignInCancelled));
        }

        private static void Clear()
        {
            Application.deepLinkActivated -= OnDeepLink;
            _pending = null;
            _codeVerifier = null;
            if (_watcher != null)
                _watcher.Disarm();
        }

        private static ReturnWatcher EnsureWatcher()
        {
            if (_watcher != null)
                return _watcher;
            var go = new GameObject("TruesoftAppleWebLogin");
            UnityEngine.Object.DontDestroyOnLoad(go);
            _watcher = go.AddComponent<ReturnWatcher>();
            return _watcher;
        }

        private static string RandomBase64Url(int byteCount)
        {
            var bytes = new byte[byteCount];
            using (var rng = RandomNumberGenerator.Create())
                rng.GetBytes(bytes);
            return Base64Url(bytes);
        }

        private static string Base64Url(byte[] bytes) =>
            Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

        /// <summary>
        /// 브라우저를 띄운 뒤 앱이 다시 앞으로 오면, 잠시 딥링크를 기다렸다가 안 오면 취소로 끝낸다.
        /// 한 번도 뒤로 가지 않았으면(브라우저가 안 열림) 기다리지 않는다 — 그때는 다음 시도가 교체한다.
        /// </summary>
        private sealed class ReturnWatcher : MonoBehaviour
        {
            private TaskCompletionSource<SupabaseResult<Redirect>> _armed;
            private bool _wentAway;

            public void Arm(TaskCompletionSource<SupabaseResult<Redirect>> pending)
            {
                StopAllCoroutines();
                _armed = pending;
                _wentAway = false;
            }

            public void Disarm()
            {
                StopAllCoroutines();
                _armed = null;
                _wentAway = false;
            }

            private void OnApplicationPause(bool paused)
            {
                if (_armed == null)
                    return;
                if (paused)
                {
                    StopAllCoroutines();
                    _wentAway = true;
                }
                else if (_wentAway)
                {
                    StartCoroutine(WaitForRedirect(_armed));
                }
            }

            private static IEnumerator WaitForRedirect(TaskCompletionSource<SupabaseResult<Redirect>> armed)
            {
                yield return new WaitForSecondsRealtime(CancelGraceSeconds);
                OnReturnedWithoutRedirect(armed);
            }
        }
    }
}
