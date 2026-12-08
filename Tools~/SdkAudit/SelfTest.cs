using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace SdkAudit
{
    /// <summary>
    /// 검사기 자신의 회귀 테스트. 위반만 모아둔 임시 리포지토리를 만들어 돌리고,
    /// **각 규칙이 실제로 발동하는지** 확인한다.
    /// <para>
    /// 검사기가 커지면 규칙을 고치다 다른 규칙의 탐지를 조용히 망가뜨릴 수 있다.
    /// 실제로 소비 게임 검사(R12)를 처음 붙였을 때 경로 필터가 너무 넓어 아무것도 잡지 못했는데,
    /// "통과"만 보고는 알 수 없었다. 통과가 곧 동작을 뜻하지는 않는다.
    /// </para>
    /// </summary>
    public static class SelfTest
    {
        /// <summary>각 규칙이 픽스처에서 최소 한 번은 나와야 한다.</summary>
        private static readonly string[] ExpectedTags =
        {
            "[R1 internal]", "[R1 Try접두어]", "[R1 반환타입]",
            "[R2 리셋누락]",
            "[R3 없는API]",
            "[R4 시그니처]",
            "[R5 알림문법]", "[R5 헤딩괄호]", "[R5 매달린구분선]", "[R5 표뒤빈줄]",
            "[R6 샘플]",
            "[R8 없는사유]", "[R8 internal노출]", "[R8 공통사유]",
            "[R9 설치순서]",
            "[R10 코드우선]",
            "[R11 시각타입]", "[R11 별칭]",
            "[R12 소비게임]",
            "[R13 크론미등록]",
            "[R14 구조누락]",
            "[R15 코드우선]",
            "[R16 공통구간]", "[R16 연결값키]", "[R16 호출세기]", "[R16 기능설명]",
            "[R17 설치누락]", "[R17 검증목록]", "[R17 검증표]",
            "[R19 시간대고정]",
            "[R20 빈응답]",
            "[R21 원문사유]",
            "[R23 옛빌드호환]", "[R23 기준누락]", "[R23 이유없음]", "[R23 뽑기고장]",
            "[R22 제목]", "[R22 예제순서]", "[R22 예제없음]", "[R22 에러표]", "[R22 프로퍼티표]", "[R22 반환]",
            "[R22 표줄표]", "[R22 링크]", "[R22 용어]", "[R22 라벨쌍점]", "[R22 설명길이]", "[R22 실사용없음]", "[R22 실사용순서]",
            "[R22 상자위치]", "[R22 반환없음]", "[R22 개요메서드]", "[R22 내역제목]", "[R22 반환빠짐]", "[R22 부호이음]",
        };

        /// <summary>변경 게이트의 줄 파싱. 여기가 틀리면 훅이 조용히 아무것도 검사하지 않는다.</summary>
        private static readonly (string Line, bool Expected)[] GateCases =
        {
            (" M Runtime/Unity/Supabase.cs", true),
            ("?? docs~/guide/new.md", true),
            (" M CLAUDE.md", true),
            (" M .claude/rules/docs.md", true),
            ("R  old.cs -> Runtime/Core/New.cs", true),
            (" M Sources/Other.cs", false),
            (" M README.md", false),
            ("", false),
        };

        public static int Run()
        {
            var gateFailures = GateCases
                .Where(c => ChangeGate.IsWatchedStatusLine(c.Line) != c.Expected)
                .Select(c => $"  오류: 변경 게이트가 \"{c.Line}\" 를 {(c.Expected ? "검사 대상으로 보지 못했습니다" : "검사 대상으로 잘못 봤습니다")}.")
                .ToList();

            var dir = Path.Combine(Path.GetTempPath(), "sdkaudit-selftest-" + Guid.NewGuid().ToString("N"));
            try
            {
                Build(dir);

                var ctx = new AuditContext(dir);
                AuditPipeline.Run(ctx);

                var found = ctx.Report.Errors.Concat(ctx.Report.Warnings).ToList();
                var missing = ExpectedTags.Where(tag => !found.Any(f => f.StartsWith(tag, StringComparison.Ordinal))).ToList();
                // 같은 태그를 다른 경로도 내므로 태그만으로는 SQL 본문 검사가 살아 있는지 모른다 — 함수 이름으로 본다.
                // plpgsql 본문은 설치 때 해석되지 않으므로 잡히면 오탐이다.
                if (!found.Any(f => f.Contains("ts_early_sql ")))
                    missing.Add("[R9 설치순서] language sql 본문(ts_early_sql)");
                if (!found.Any(f => f.Contains("ts_early_sql_bare ")))
                    missing.Add("[R9 설치순서] public. 없이 쓴 참조(ts_early_sql_bare)");
                if (!found.Any(f => f.Contains("Buenos_Aires")))
                    missing.Add("[R19 시간대고정] 여러 마디 시간대 이름");
                if (found.Any(f => f.Contains("late_cte")))
                    missing.Add("[R9 설치순서] with 절 이름 오탐(late_cte)");
                // unlogged 표도 표로 세야 한다 — 못 세면 표 목록에서 빠진 것을 놓친다.
                if (!found.Any(f => f.StartsWith("[R17 검증표]", StringComparison.Ordinal) && f.Contains("unlogged_missing")))
                    missing.Add("[R17 검증표] unlogged 표(unlogged_missing)");
                if (found.Any(f => f.StartsWith("[R16 호출세기]", StringComparison.Ordinal) && f.Contains("/counted/")))
                    missing.Add("[R16 호출세기] 맞게 넣은 함수 오탐(counted)");
                if (!found.Any(f => f.StartsWith("[R16 호출세기]", StringComparison.Ordinal) && f.Contains("/miscounted/") && f.Contains("다른 이름")))
                    missing.Add("[R16 호출세기] 다른 이름으로 센 함수(miscounted)");
                if (!found.Any(f => f.StartsWith("[R16 호출세기]", StringComparison.Ordinal) && f.Contains("/latecount/") && f.Contains("첫 줄")))
                    missing.Add("[R16 호출세기] 첫 줄이 아닌 곳에서 센 함수(latecount)");
                if (!found.Any(f => f.StartsWith("[R16 호출세기]", StringComparison.Ordinal) && f.Contains("/a/") && f.Contains("구간 usage-count 가 없습니다")))
                    missing.Add("[R16 호출세기] 구간이 없는 함수(a)");
                if (found.Any(f => f.Contains("ts_early_plpgsql")))
                    missing.Add("[R9 설치순서] plpgsql 본문 오탐(ts_early_plpgsql)");
                // game_settings 의 기본값은 허용 — 이게 잡히면 오탐이다.
                if (found.Any(f => f.StartsWith("[R19", StringComparison.Ordinal) && f.Contains("'Asia/Seoul'")))
                    missing.Add("[R19 시간대고정] game_settings 기본값 오탐");
                // 옵션을 넘긴 호출·값을 돌려주는 함수는 잡으면 오탐이다.
                if (found.Any(f => f.StartsWith("[R20", StringComparison.Ordinal) && (f.Contains("ts_properly_scheduled") || f.Contains("ts_early_sql "))))
                    missing.Add("[R20 빈응답] 옵션 있는 호출·값 있는 함수 오탐");
                // 빠진 값 B 만 잡고, 표에 있는 A 는 잡지 않아야 한다.
                if (!found.Any(f => f.StartsWith("[R22 반환빠짐]", StringComparison.Ordinal) && f.Contains("return-table.md") && f.EndsWith(": B", StringComparison.Ordinal)))
                    missing.Add("[R22 반환빠짐] 표에서 빠진 값(FixtureModel.B)");
                if (found.Count(f => f.StartsWith("[R5 표뒤빈줄]", StringComparison.Ordinal) && f.Contains("table-glued.md")) != 1)
                    missing.Add("[R5 표뒤빈줄] 상자를 닫는 ::: 오탐 또는 미탐");
                // R23 — 옛 빌드가 부를 수 없게 된 경우마다 잡고, 문제없는 줄은 잡지 않는다.
                foreach (var part in new[] { "rpc ts_contract_gone", "rpc ts_contract_renamed_arg", "rpc ts_contract_new_required", "rpc ts_contract_no_grant", "rpc ts_contract_dropped_old", "edge contract-gone", "table contract_table" })
                    if (!found.Any(f => f.StartsWith("[R23 옛빌드호환]", StringComparison.Ordinal) && f.Contains(part)))
                        missing.Add($"[R23 옛빌드호환] {part}");
                foreach (var part in new[] { "rpc ts_contract_ok", "rpc ts_contract_with_default", "rpc ts_contract_two_versions", "ts_contract_retired" })
                    if (found.Any(f => f.StartsWith("[R23", StringComparison.Ordinal) && f.Contains(part)))
                        missing.Add($"[R23] 오탐 {part}");
                if (found.Any(f => f.StartsWith("[R22", StringComparison.Ordinal) && f.Contains("style/good.md")))
                    missing.Add("[R22] 잘 쓴 페이지 오탐: " + found.First(f => f.StartsWith("[R22", StringComparison.Ordinal) && f.Contains("style/good.md")));
                if (found.Any(f => f.StartsWith("[R22 에러표]", StringComparison.Ordinal) && f.Contains("fail-reasons.md") && f.Contains("첫 칸")))
                    missing.Add("[R22 에러표] 카탈로그 첫 칸 오탐");
                // 이름표 하나에 묶인 세부 판정을 따로 증명한다 — 하나가 망가져도 다른 하나 덕에 통과하지 않게.
                var late = found.Where(f => f.Contains("style/late-example.md")).ToList();
                foreach (var (tag, part) in new[]
                {
                    ("[R22 에러표]", "첫 칸"), ("[R22 에러표]", "문장으로"),
                    ("[R22 프로퍼티표]", "점을"), ("[R22 프로퍼티표]", "타입 칸"),
                    ("[R22 용어]", "'Retool'"), ("[R22 용어]", "'어드민'"), ("[R22 용어]", "'유저'"), ("[R22 용어]", "'메일'"), ("[R22 용어]", "'새 판'"), ("[R22 용어]", "'생성기 열쇠'"), ("[R22 용어]", "'쿠폰 번호'"), ("[R22 용어]", "'다음 쪽'"), ("[R22 용어]", "'내려받'"), ("[R22 용어]", "'그림을 붙'"),
                    ("[R22 서버작업]", "'install.sql'"), ("[R22 서버작업]", "'SQL Editor'"),
                })
                    if (!late.Any(f => f.StartsWith(tag, StringComparison.Ordinal) && f.Contains(part)))
                        missing.Add($"{tag} 세부 판정 '{part}'");
                if (!found.Any(f => f.StartsWith("[R22 표줄표]", StringComparison.Ordinal) && f.Contains("style/indented.md")))
                    missing.Add("[R22 표줄표] 들여 쓴 표");
                if (!found.Any(f => f.StartsWith("[R22 예제순서]", StringComparison.Ordinal) && f.Contains("style/box-first.md")))
                    missing.Add("[R22 예제순서] 제목 뒤 ::: 상자가 먼저인 함수 페이지");
                if (!found.Any(f => f.StartsWith("[R22 제목]", StringComparison.Ordinal) && f.Contains("style/indented.md") && f.Contains("사이드바에 없습니다")))
                    missing.Add("[R22 제목] 사이드바에 없는 페이지");
                missing.AddRange(SidebarUnreadable());
                missing.AddRange(SidebarGroups());
                if (found.Any(f => f.StartsWith("[R8 공통사유]", StringComparison.Ordinal) && f.Contains("fail-reasons.md")))
                    missing.Add("[R8 공통사유] 카탈로그 자신 오탐");
                // ExtractRpcErrorCode 안에서 쓴 원문은 잡으면 오탐이다.
                if (found.Count(f => f.StartsWith("[R21", StringComparison.Ordinal) && f.Contains("FixtureRpc.cs")) != 1)
                    missing.Add("[R21 원문사유] ExtractRpcErrorCode 안 원문 오탐");

                Console.WriteLine($"검사기 자체 테스트 — 기대 규칙 {ExpectedTags.Length}개 · 발동 {ExpectedTags.Length - missing.Count}개 · 변경 게이트 {GateCases.Length}건");
                Console.WriteLine();

                if (missing.Count == 0 && gateFailures.Count == 0)
                {
                    Console.WriteLine("  ✔ 모든 규칙이 픽스처에서 발동하고, 변경 게이트도 정확합니다.");
                    Console.WriteLine();
                    Console.WriteLine("결과: OK");
                    return 0;
                }

                foreach (var tag in missing)
                    Console.WriteLine($"  오류: {tag} 이 픽스처에서 발동하지 않았습니다. 탐지가 깨졌거나 픽스처가 규칙과 어긋납니다.");
                foreach (var f in gateFailures)
                    Console.WriteLine(f);

                Console.WriteLine();
                Console.WriteLine($"결과: 실패 — 미발동 {missing.Count}건, 게이트 오판 {gateFailures.Count}건");
                return 1;
            }
            finally
            {
                try { Directory.Delete(dir, recursive: true); } catch { }
            }
        }

        /// <summary>위반만 모아둔 최소 리포지토리를 만든다.</summary>
        private static void Build(string root)
        {
            // Core — 사유 카탈로그. R8 이 여기 있는 이름과 대조한다.
            Write(root, "Runtime/Core/Models/SupabaseReason.cs", @"
namespace TrueBase.Core.Common
{
    internal enum SupabaseReason { None, Unknown, RealReason }
}");

            // 파사드 — R1(internal·Try 접두어·bare value)·R11(DateTime) 위반을 모아 둔다.
            Write(root, "Runtime/Unity/Supabase.cs", @"
using System;
using System.Threading.Tasks;

namespace TrueBase.Unity
{
    public static class Supabase
    {
        internal static void Wiring() { }
        public static SupabaseResult TryDoAsync() => null;
        public static string GetNameAsync() => null;
        public static DateTime GetWhen() => default;
        public static SupabaseResult RealApiAsync() => null;
    }
}");

            // 리셋 블록에서 한 파사드를 빠뜨린다 → R2.
            Write(root, "Runtime/Unity/SupabaseSDK.cs", @"
namespace TrueBase.Unity
{
    internal static class SupabaseSDK
    {
        private static ChatFacade _chat;
        private static MailFacade _mail;

        public static void Initialize()
        {
            _chat = null;
        }
    }
}");
            Write(root, "Runtime/Unity/ChatFacade.cs", "namespace TrueBase.Unity { internal sealed class ChatFacade { } }");

            // R20 — returns void 함수를 빈 응답 허용 없이 부른다. 옵션을 넘긴 호출·값 있는 함수는 안 잡혀야 한다.
            Write(root, "Runtime/Core/Data/FixtureRpc.cs", @"
class FixtureRpc
{
    async void M()
    {
        await SupabaseRestHelpers.CallRpcAsync(h, u, k, t, ""ts_never_scheduled"", ""{}"");
        await SupabaseRestHelpers.CallRpcAsync(h, u, k, t, ""ts_properly_scheduled"", ""{}"", allowEmptyBody: true);
        await SupabaseRestHelpers.CallRpcAsync(h, u, k, t, ""ts_early_sql"", ""{}"");
        var bad = SupabaseResult<bool>.Fail(response.ErrorMessage ?? response.Body ?? ""x_failed"");
        var ok = SupabaseResult<bool>.Fail(SupabaseRestHelpers.ExtractRpcErrorCode(response.Body, response.ErrorMessage, ""x""));
    }
}");
            Write(root, "Runtime/Unity/MailFacade.cs", "namespace TrueBase.Unity { internal sealed class MailFacade { } }");

            // 샘플 — R6(없는 멤버)·R11(별칭).
            Write(root, "Samples~/Example.cs", @"
using Sb = TrueBase.Unity.Supabase;

class Example { void M() { Supabase.NoSuchMemberAsync(); } }");

            // 문서 — R3·R4·R5·R8·R10 위반.
            // R8 공통사유 — 카탈로그의 「공통 · 세션」에 있는 사유를 함수 표에 다시 적는다. 카탈로그 자신은 안 잡혀야 한다.
            Write(root, "docs~/guide/api/fail-reasons.md", "# 실패 사유\n\n## 공통 · 세션\n\n| Reason | 설명 |\n|--------|------|\n| `RealReason` | 공통 |\n\n## 그 밖\n");
            Write(root, "docs~/guide/common-row.md", "# 공통 사유 페이지\n\n**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n| `SupabaseReason.RealReason` | 공통 |\n");
            // R5 표뒤빈줄 — 표 다음 줄에 문장이 붙는다. 상자를 닫는 ::: 는 잡히면 오탐이다.
            Write(root, "docs~/guide/table-glued.md", "# 붙은 표\n\n| 이름 | 설명 |\n|------|------|\n| a | b |\n붙어 버린 문장\n\n::: info 상자\n| 이름 | 설명 |\n|------|------|\n| a | b |\n:::\n");

            // R22 — 사이드바 이름과 다른 제목, 예제가 표 뒤, 꼴이 어긋난 표들. good.md 는 하나도 안 걸려야 한다.
            Write(root, "docs~/.vitepress/config.ts", "export default { themeConfig: { sidebar: [\n"
                + "{ text: '보상 수령', link: '/guide/style/late-example' },\n{ text: '예제 없는 함수', link: '/guide/style/no-example' },\n"
                + "{ text: '잘 쓴 페이지', link: '/guide/style/good' } ] } }\n");
            Write(root, "docs~/guide/style/late-example.md", "# 다른 제목\n\n```csharp\nTask<SupabaseResult<int>> Supabase.RealApiAsync()\n```\n\n"
                + "하나입니다. 둘입니다. 셋입니다. 넷입니다.\n\n**반환**\n\n`.Data`에 개수가 담깁니다.\n\n**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n"
                + "| `mail_not_found` | 없는 우편 |\n\n| 프로퍼티 | 타입 | 설명 |\n|---|---|---|\n| `.Count` | int | 개수 — 설명 |\n\n"
                + "```csharp\nvar r = await Supabase.RealApiAsync();\nDebug.LogError(\"install.sql 설치를 확인하세요\");\n```\n\n**사전 준비:** [다른 곳](./other)을 보세요. SQL Editor 에서 보냅니다. 유저가 메일을 Retool 에서 받고 어드민이 보냅니다. 새 판이 나오면 이긴 판을 셉니다. 생성기 열쇠로 쿠폰 번호를 다음 쪽에서 내려받고 그림을 붙입니다.\n");
            // 목록 안에 들여 쓴 표, 제목 뒤에 ::: 상자가 먼저 오는 함수 페이지(예제가 표 뒤).
            Write(root, "docs~/guide/style/indented.md", "# 들여 쓴 표\n\n1. 단계\n\n   | 열 | 내용 |\n   |----|------|\n   | a | 줄표 — 남음 |\n");
            Write(root, "docs~/guide/style/box-first.md", "# 상자 먼저\n\n::: info 먼저\n안내\n:::\n\n```csharp\nTask<SupabaseResult> Supabase.RealApiAsync()\n```\n\n설명입니다.\n\n"
                + "**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n| `SupabaseReason.RealReason` | 없습니다 |\n\n```csharp\nvar r = await Supabase.RealApiAsync();\n```\n");
            Write(root, "docs~/guide/style/practical-early.md", "# 실사용 먼저\n\n```csharp\nTask<SupabaseResult> Supabase.RealApiAsync()\n```\n\n설명입니다.\n\n"
                + "```csharp\nvar r = await Supabase.RealApiAsync();\n```\n\n**실사용 예시**\n\n```csharp\nawait Supabase.RealApiAsync();\n```\n\n"
                + "**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n| `SupabaseReason.RealReason` | 없습니다 |\n");
            Write(root, "docs~/guide/style/no-example.md", "# 예제 없는 함수\n\n```csharp\nTask<SupabaseResult> Supabase.RealApiAsync()\n```\n\n설명입니다.\n");
            // 상자가 표 앞 · 값을 돌려주는데 반환 없음 · 기능 개요 끝이 메서드 표가 아님
            Write(root, "docs~/guide/style/box-middle.md", "# 상자 중간\n\n```csharp\nTask<SupabaseResult> Supabase.RealApiAsync()\n```\n\n설명입니다.\n\n"
                + "```csharp\nvar r = await Supabase.RealApiAsync();\n```\n\n::: info 중간\n안내\n:::\n\n**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n| `SupabaseReason.RealReason` | 없습니다 |\n\n"
                + "**실사용 예시**\n\n```csharp\nawait Supabase.RealApiAsync();\n```\n");
            Write(root, "docs~/guide/style/no-return.md", "# 반환 없음\n\n```csharp\nTask<SupabaseResult<int>> Supabase.RealApiAsync()\n```\n\n설명입니다.\n\n"
                + "```csharp\nvar r = await Supabase.RealApiAsync();\n```\n\n**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n| `SupabaseReason.RealReason` | 없습니다 |\n\n"
                + "**실사용 예시**\n\n```csharp\nawait Supabase.RealApiAsync();\n```\n");
            Write(root, "docs~/guide/overview/index.md", "# 개요\n\n소개입니다.\n\n## 메서드\n\n| 메서드 | 설명 |\n|---|---|\n| [`A`](/guide/overview/a) | 가 |\n\n## 뒤에 붙은 절\n\n글.\n");
            Write(root, "docs~/guide/overview/a.md", "# 가\n");
            Write(root, "docs~/guide/updates.md", "# 업데이트 내역\n\n## 0.1.0 {#v0-1-0}\n\n- **제목 있음**\n\n  설명입니다.\n- 제목 없는 항목입니다.\n- **부호로 이음** — 설명입니다.\n");
            // 반환 표에 코드의 공개 값(B)이 빠짐
            Write(root, "Runtime/Core/Data/FixtureModel.cs", "namespace TrueBase.Core { public sealed class FixtureModel { public string A { get; set; } public int B { get; set; } } }");
            Write(root, "docs~/guide/style/return-table.md", "# 반환 표\n\n**반환**\n\n`.Data`는 `FixtureModel`입니다.\n\n| 프로퍼티 | 타입 | 설명 |\n|---|---|---|\n| `A` | `string` | 가 |\n");
            Write(root, "docs~/guide/style/good.md", "# 잘 쓴 페이지\n\n```csharp\nTask<SupabaseResult<int>> Supabase.RealApiAsync()\n```\n\n"
                + "개수를 읽습니다.\n\n```csharp\nvar r = await Supabase.RealApiAsync();\n```\n\n**반환**\n\n`.Data`는 `int`입니다.\n\n"
                + "| 프로퍼티 | 타입 | 설명 |\n|---|---|---|\n| `Count` | `int` | 개수 |\n\n**에러 코드**\n\n| Reason | 설명 |\n|--------|------|\n"
                + "| `SupabaseReason.RealReason` | 없는 우편입니다 |\n\n**실사용 예시**\n\n버튼에서 부릅니다.\n\n```csharp\npublic async void OnClick() => await Supabase.RealApiAsync();\n```\n\n유저 데이터·유저 ID·`유저`와 이메일, [같은 곳](#a)·[다른 곳](/guide/x)·[밖](https://x.y)·![그림](./a.png)은 괜찮습니다.\n");

            Write(root, "docs~/guide/broken.md", @"# 깨진 페이지 (부연 괄호)

설명이 코드보다 먼저 온다.

```csharp
SupabaseResult Supabase.RealApiAsync(int wrongParam)
```

`Supabase.GhostApiAsync()` 는 없는 API다.
`SupabaseReason.GhostReason` 은 없는 사유다.
`SupabaseErrorCode` 는 게임 문서에 노출하면 안 된다.

> [!NOTE]
> 알림 문법은 렌더되지 않는다.

---");

            // SQL — R9(앞 절이 뒤 절 객체를 참조), R13(주석은 cron 인데 스케줄 없음).
            // 제대로 스케줄된 함수도 같이 둬서 R13 이 그건 안 잡는지 본다.
            Write(root, "Samples~/DatabaseSetup/SQL/player/install.sql", @"
create index if not exists early_idx on public.late_table (id);

create or replace function public.ts_early_sql()
returns bigint language sql stable as $$ select count(*) from public.late_sql_table; $$;
create or replace function public.ts_early_sql_bare()
returns bigint language sql stable as $$ with late_cte as (select 1) select count(*) from late_sql_table, late_cte; $$;
create or replace function public.ts_nested_tz()
returns date language sql stable as $$ select (now() at time zone 'America/Argentina/Buenos_Aires')::date; $$;
create or replace function public.ts_early_plpgsql()
returns void language plpgsql as $$ begin perform 1 from public.late_sql_table; end; $$;
create table if not exists public.late_sql_table (id int);

create table if not exists public.game_settings (time_zone text not null default 'Asia/Seoul');
create or replace function public.ts_fixed_tz()
returns date language plpgsql as $$ begin return (now() at time zone 'Asia/Tokyo')::date; end; $$;

create table if not exists public.late_table (
  id uuid primary key
);

create or replace function public.ts_never_scheduled()
returns void language plpgsql as $$ begin end; $$;
comment on function public.ts_never_scheduled() is '만료 정리. cron 이 매일 부른다.';

create or replace function public.ts_properly_scheduled()
returns void language plpgsql as $$ begin end; $$;
comment on function public.ts_properly_scheduled() is '정리. cron 전용.';
select cron.schedule('ts_properly_scheduled', '0 3 * * *', $cron$ select public.ts_properly_scheduled(); $cron$);

create or replace function public.ts_server_config_keys()
returns text[] language sql immutable as $$ select array['ONLY_KEY']; $$;");

            // 구조 열거 — R14(어셈블리가 CLAUDE.md 목록에 없음).
            Write(root, "Runtime/Core/TrueBase.Core.asmdef", "{ \"name\": \"TrueBase.Core\" }");
            Write(root, "CLAUDE.md", "# 픽스처\n\n어셈블리를 하나도 나열하지 않아 R14 가 걸린다.\n");

            // 엣지 함수 공통 구간 — R16(두 사본이 한 줄 다름).
            Write(root, "Samples~/DatabaseSetup/EdgeFunctions/a/index.ts", "// ═══ BEGIN shared ═══\nconst x = 1;\n// ═══ END shared ═══\n");
            Write(root, "Samples~/DatabaseSetup/EdgeFunctions/b/index.ts", "// ═══ BEGIN shared ═══\nconst x = 2;\n// ═══ END shared ═══\nawait serverConfig(\"NOT_IN_DB\");\n");
            // 호출 세기 — R16(counted 는 맞게 넣음, miscounted 는 다른 이름으로 셈, a·b·admin-api 는 구간이 없음).
            const string usageBlock = "// ═══ BEGIN usage-count ═══\nfunction countCall(name: string, req: Request): void {}\n// ═══ END usage-count ═══\n";
            Write(root, "Samples~/DatabaseSetup/EdgeFunctions/counted/index.ts", usageBlock + "Deno.serve(async (req) => {\n  countCall(\"counted\", req);\n});\n");
            Write(root, "Samples~/DatabaseSetup/EdgeFunctions/miscounted/index.ts", usageBlock + "Deno.serve(async (req) => {\n  countCall(\"other\", req);\n});\n");
            Write(root, "Samples~/DatabaseSetup/EdgeFunctions/latecount/index.ts", usageBlock + "Deno.serve(async (req) => {\n  if (req.method === \"OPTIONS\") return new Response(null);\n  countCall(\"latecount\", req);\n});\n");

            // 사용량 기능 설명 — R16(묶음 하나는 설명이 없고, 설명 하나는 없는 묶음을 가리킨다).
            Write(root, "Admin~/src/pages/ServerStatus.tsx", "const FEATURE_INFO: Record<string, string> = {\n  '있음': '설명',\n  '없는묶음': '설명',\n}\n");
            File.AppendAllText(Path.Combine(root, "Samples~", "DatabaseSetup", "SQL", "player", "install.sql"),
                "\ncreate or replace function public.ts_usage_feature(p_kind text, p_target text)\nreturns text language sql immutable as $$ select case when p_kind = 'a' then '있음' else '설명없음' end; $$;\n");

            // R23 — 옛 빌드가 부르던 것이 사라지거나 바뀐 경우. _ok·_with_default·_two_versions 는 잡으면 오탐이다.
            File.AppendAllText(Path.Combine(root, "Samples~", "DatabaseSetup", "SQL", "player", "install.sql"), @"
create or replace function public.ts_contract_ok(p_a text) returns void language sql as $$ select 1; $$;
grant execute on function public.ts_contract_ok(text) to authenticated;
create or replace function public.ts_contract_with_default(p_a text, p_new text default null) returns void language sql as $$ select 1; $$;
grant execute on function public.ts_contract_with_default(text, text) to anon, authenticated;
create or replace function public.ts_contract_two_versions(p_a text) returns void language sql as $$ select 1; $$;
create or replace function public.ts_contract_two_versions(p_a text, p_b int, p_c jsonb default '{""x"": [1, 2]}'::jsonb) returns void language sql as $$ select 1; $$;
grant execute on function public.ts_contract_two_versions(text) to authenticated;
create or replace function public.ts_contract_renamed_arg(p_renamed text) returns void language sql as $$ select 1; $$;
grant execute on function public.ts_contract_renamed_arg(text) to authenticated;
create or replace function public.ts_contract_new_required(p_a text, p_need int) returns void language sql as $$ select 1; $$;
grant execute on function public.ts_contract_new_required(text, int) to authenticated;
create or replace function public.ts_contract_no_grant(p_a text) returns void language sql as $$ select 1; $$;
create or replace function public.ts_contract_dropped_old(p_a text) returns void language sql as $$ select 1; $$;
create or replace function public.ts_contract_dropped_old(p_a text, p_b int) returns void language sql as $$ select 1; $$;
drop function if exists public.ts_contract_dropped_old(text);
grant execute on function public.ts_contract_dropped_old(text, int) to authenticated;
create table if not exists public.contract_table (id int, kept text);
");
            Write(root, "Tools~/SdkAudit/client-contract.txt", @"# 자체 테스트 기준 목록
rpc ts_contract_ok p_a
rpc ts_contract_with_default p_a
rpc ts_contract_two_versions p_a
rpc ts_contract_two_versions p_a,p_b
rpc ts_contract_gone p_a
rpc ts_contract_renamed_arg p_a
rpc ts_contract_new_required p_a
rpc ts_contract_no_grant p_a
rpc ts_contract_dropped_old p_a
edge contract-gone
table contract_table gone_col,kept
retired rpc ts_contract_retired p_a # 2026-01-01 옛 빌드 없음
retired rpc ts_contract_no_reason p_a
");

            // R17 — 없는 함수·표를 부르고, 있는 것(late_table·ts_never_scheduled)은 안 잡는지 본다.
            // 대문자 CREATE TABLE 도 인식해야 한다(install.sql 에 섞여 있다).
            Write(root, "Admin~/supabase/functions/admin-api/index.ts",
                "await db.rpc(\"ts_ghost_fn\");\nawait db.rpc(\"ts_never_scheduled\");\nawait db.from(\"ghost_table\").select();\nawait db.from(\"late_table\").select();\nawait db.from(\"UPPER_TABLE\").select();\nawait db.storage.from(\"bucket\");\n");
            File.AppendAllText(Path.Combine(root, "Samples~", "DatabaseSetup", "SQL", "player", "install.sql"),
                "\nCREATE TABLE IF NOT EXISTS public.UPPER_TABLE (id int);\ncreate unlogged table if not exists public.unlogged_missing (id int);\ngrant execute on function public.ts_properly_scheduled() to authenticated;\n");
            // 표 목록 — late_table·UPPER_TABLE 은 빠졌고 ghost_listed 는 install.sql 에 없다(양쪽 방향 다 걸려야 한다).
            Write(root, "Samples~/DatabaseSetup/SQL/player/verify.sql",
                "select 'table+rls'::text from (values ('late_sql_table'), ('game_settings'), ('ghost_listed')) as exp(name)\n"
                + "select 'grant:function'::text where p.proname not in ('ts_not_granted')");

            // 소비 게임 — R12.
            Write(root, "consumer/Assets/Scripts/Game.cs", "class Game { void M() { Supabase.GhostForGameAsync(); } }");
            Write(root, "Tools~/SdkAudit/consumers.txt", "consumer");
        }

        /// <summary>하위가 있는 항목의 클릭·접힘을 하나씩 가르는지 본다. 하위 항목의 link 를 상위 것으로 착각하면 '링크없음'이 통과한다.</summary>
        private static IEnumerable<string> SidebarGroups()
        {
            var dir = Path.Combine(Path.GetTempPath(), "sdkaudit-selftest-groups-" + Guid.NewGuid().ToString("N"));
            try
            {
                const string leaves = "items: [ { text: '잎', link: '/guide/leaf' }, { text: '잎둘', link: '/guide/leaf2' } ]";
                Write(dir, "docs~/.vitepress/config.ts", "export default { themeConfig: { sidebar: [\n"
                    + $"{{ text: '링크없음', collapsed: true, {leaves} }},\n"
                    + $"{{ text: '못접음', link: '/guide/a/', {leaves} }},\n"
                    + $"{{ text: '펼침', link: '/guide/b/', collapsed: false, {leaves} }},\n"
                    + "{ text: '하나뿐', link: '/guide/e/', collapsed: true, items: [ { text: '잎셋', link: '/guide/leaf3' } ] },\n"
                    + "{ text: '개요묶음', link: '/guide/f/', collapsed: true, items: [ { text: '개요', link: '/guide/f/how' }, { text: '잎넷', link: '/guide/leaf4' } ] },\n"
                    + $"{{ text: '정상', link: '/guide/c/', collapsed: true, items: [ {{ text: '안쪽정상', link: '/guide/d/', collapsed: true, {leaves} }}, {{ text: '잎다섯', link: '/guide/leaf5' }} ] }}\n"
                    + "], socialLinks: [ { icon: 'github', link: 'https://x' } ] } }\n");
                Write(dir, "docs~/guide/cards.md", "# 카드\n\n- [**다른이름**<br><small>설명</small>](/guide/c/)\n- [**정상**<br><small>설명</small>](/guide/c/)\n");
                var ctx = new AuditContext(dir);
                DocStyleRules.Run(ctx);
                var errors = ctx.Report.Errors.Where(e => e.StartsWith("[R22 사이드바]", StringComparison.Ordinal)).ToList();
                var missing = new List<string>();
                foreach (var (name, part) in new[] { ("'링크없음'", "link"), ("'못접음'", "collapsed"), ("'펼침'", "collapsed"), ("'하나뿐'", "하나뿐"), ("'개요'", "합칩니다") })
                    if (!errors.Any(e => e.Contains(name) && e.Contains(part)))
                        missing.Add($"[R22 사이드바] {name} 못 잡음");
                if (errors.Count != 5)
                    missing.Add($"[R22 사이드바] 오류 {errors.Count}건(5건이어야 함 — 정상 항목 오탐)");
                var cards = ctx.Report.Errors.Where(e => e.StartsWith("[R22 카드이름]", StringComparison.Ordinal)).ToList();
                if (cards.Count != 1 || !cards[0].Contains("'다른이름'"))
                    missing.Add($"[R22 카드이름] 다른 이름 1건만 잡아야 하는데 {cards.Count}건");
                return missing;
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch { }
            }
        }

        /// <summary>사이드바 항목을 하나도 못 읽는 꼴(큰따옴표)이면 R22 제목 검사가 꺼졌다고 알리는지 본다.</summary>
        private static IEnumerable<string> SidebarUnreadable()
        {
            var dir = Path.Combine(Path.GetTempPath(), "sdkaudit-selftest-sidebar-" + Guid.NewGuid().ToString("N"));
            try
            {
                Write(dir, "docs~/.vitepress/config.ts", "export default { themeConfig: { sidebar: [ { text: \"이름\", link: \"/guide/a\" } ] } }\n");
                Write(dir, "docs~/guide/a.md", "# 전혀 다른 제목\n");
                var ctx = new AuditContext(dir);
                DocStyleRules.Run(ctx);
                return ctx.Report.Errors.Any(e => e.StartsWith("[R22 제목]", StringComparison.Ordinal) && e.Contains("하나도"))
                    ? Enumerable.Empty<string>()
                    : new[] { "[R22 제목] 사이드바 0개 읽음" };
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch { }
            }
        }

        private static void Write(string root, string relative, string content)
        {
            var path = Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(path, content.TrimStart('\n'));
        }
    }
}
