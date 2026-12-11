using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using UnityEngine.Networking;
using static TrueBase.Editor.GeneratorTypeCatalog;

namespace TrueBase.Editor
{
    /// <summary>PostgREST OpenAPI(JSON)에서 세이브 테이블 컬럼을 읽고 DataColumn이 붙은 C# 클래스 소스를 만듭니다.</summary>
    internal static class PostgrestOpenApiUserSaveClass
    {
        /// <summary>붙여넣기 오류로 섞인 공백·줄바꿈을 정리합니다.</summary>
        public static string NormalizeApiKey(string apiKey)
        {
            if (string.IsNullOrEmpty(apiKey))
                return apiKey;

            var s = apiKey.Trim().TrimStart('\uFEFF');
            s = s.Replace("\r", string.Empty).Replace("\n", string.Empty).Replace("\t", string.Empty);
            if (s.Length > 0 && s.StartsWith("eyJ", StringComparison.Ordinal))
            {
                var sb = new StringBuilder(s.Length);
                foreach (var ch in s)
                {
                    if (!char.IsWhiteSpace(ch))
                        sb.Append(ch);
                }

                s = sb.ToString();
            }

            return s.Trim();
        }

        /// <summary>프로젝트 루트만 남김. <c>…/rest/v1</c> 까지 붙여 넣은 경우 제거.</summary>
        public static string NormalizeProjectUrl(string projectUrl)
        {
            if (string.IsNullOrWhiteSpace(projectUrl))
                return projectUrl?.Trim() ?? string.Empty;

            var u = projectUrl.Trim().TrimStart('\uFEFF');
            const string marker = "/rest/v1";
            var idx = u.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
                u = u.Substring(0, idx);

            return u.TrimEnd('/');
        }

        /// <summary>프로젝트 URL에서 PostgREST 루트(<c>…/rest/v1/</c>) URL을 만듭니다.</summary>
        public static string BuildRestRootUrl(string projectUrl)
        {
            var baseUrl = NormalizeProjectUrl(projectUrl);
            if (string.IsNullOrWhiteSpace(baseUrl))
                throw new ArgumentException("프로젝트 URL이 비어 있습니다.", nameof(projectUrl));
            return baseUrl.TrimEnd('/') + "/rest/v1/";
        }

        /// <summary>
        /// 운영 콘솔 서버 함수(<c>admin-api</c>)에 생성기 토큰으로 요청하고 응답의 <c>data</c>를 돌려줍니다.
        /// 프로젝트 Secret key 를 개발 PC 에 두지 않으려고 콘솔 서버가 대신 읽는다 — 토큰은 콘솔 "서비스 연결 › Supabase"에서 발급한다.
        /// 에디터 UI에서 쓰는 동기 호출이라 완료까지 블로킹합니다. 실패 시 서버 안내를 담은 <c>IOException</c>.
        /// </summary>
        public static JToken CallConsole(string projectUrl, string generatorToken, string action, int timeoutSeconds)
        {
            var token = NormalizeApiKey(generatorToken);
            if (string.IsNullOrWhiteSpace(token))
                throw new ArgumentException("생성기 토큰이 비어 있습니다.", nameof(generatorToken));
            var baseUrl = NormalizeProjectUrl(projectUrl);
            if (string.IsNullOrWhiteSpace(baseUrl))
                throw new ArgumentException("프로젝트 URL이 비어 있습니다.", nameof(projectUrl));

            var payload = new JObject { ["action"] = action, ["params"] = new JObject() }.ToString(Newtonsoft.Json.Formatting.None);
            using var req = new UnityWebRequest(baseUrl + "/functions/v1/admin-api", "POST")
            {
                uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(payload)),
                downloadHandler = new DownloadHandlerBuffer(),
                timeout = Math.Max(5, timeoutSeconds),
            };
            req.SetRequestHeader("Content-Type", "application/json");
            req.SetRequestHeader("Authorization", "Bearer " + token);

            var op = req.SendWebRequest();
            while (op.isDone == false)
                System.Threading.Thread.Sleep(16);

            var body = req.downloadHandler?.text ?? string.Empty;
            JObject parsed = null;
            try { parsed = JObject.Parse(body); } catch (Exception) { /* 아래에서 원문으로 알린다 */ }
            if (parsed != null && parsed.Value<bool?>("ok") == true)
                return parsed["data"];

            var message = parsed?.Value<string>("error");
            if (string.IsNullOrWhiteSpace(message))
                message = body.Length > 800 ? body.Substring(0, 800) + "…" : (string.IsNullOrWhiteSpace(body) ? "(no response body)" : body);
            throw new IOException($"{req.error} (HTTP {req.responseCode})\n{message}");
        }

        /// <summary>user_data 등 테이블 구조가 담긴 PostgREST OpenAPI JSON을 콘솔 서버에서 받습니다.</summary>
        public static string FetchOpenApiJson(string projectUrl, string generatorToken, int timeoutSeconds)
        {
            var data = CallConsole(projectUrl, generatorToken, "generator.getOpenApi", timeoutSeconds);
            var json = data?["openApi"]?.Value<string>();
            if (string.IsNullOrWhiteSpace(json))
                throw new IOException("콘솔 서버가 테이블 구조를 돌려주지 않았습니다.");
            return json;
        }

        /// <summary>
        /// OpenAPI JSON에서 테이블 스키마를 찾아 컬럼 목록으로 변환합니다.
        /// Swagger 2.0(<c>definitions</c>)·OpenAPI 3(<c>components.schemas</c>) 모두 지원하고 <c>$ref</c>는 로컬 포인터만 해석합니다.
        /// </summary>
        /// <param name="tableName">테이블 이름. <c>schema.table</c> 형식이면 짧은 이름과 <c>_</c> 치환형 둘 다 시도합니다.</param>
        /// <param name="skipColumns">생성에서 제외할 컬럼명 집합(id·user_id 등 인프라 컬럼). null 허용.</param>
        /// <param name="onlyColumns">
        /// 지정하면 이 집합에 있는 컬럼만 생성합니다. 리더보드처럼 여러 용도가 물리 테이블 하나를 공유할 때,
        /// 해당 리더보드에 등록된 컬럼만 뽑아 별도 클래스를 만들기 위해 사용합니다. null이면 전체 대상.
        /// </param>
        public static ParseTableResult ParseTableColumns(
            string openApiJson,
            string tableName,
            HashSet<string> skipColumns,
            HashSet<string> onlyColumns = null)
        {
            var warnings = new List<string>();
            var root = JObject.Parse(openApiJson);
            var schemaToken = FindTableSchemaToken(root, tableName);
            if (schemaToken == null)
            {
                return ParseTableResult.Fail($"테이블 '{tableName}' 스키마를 OpenAPI에서 찾지 못했습니다.");
            }

            var schemaObj = ResolveSchema(root, schemaToken as JObject);
            if (schemaObj == null)
            {
                return ParseTableResult.Fail("스키마를 해석할 수 없습니다.");
            }

            var props = schemaObj["properties"] as JObject;
            if (props == null)
                return ParseTableResult.Fail("스키마에 properties가 없습니다.");

            var list = new List<OpenApiColumn>();
            foreach (var p in props.Properties())
            {
                var colName = p.Name;
                if (skipColumns != null && skipColumns.Contains(colName))
                    continue;

                if (onlyColumns != null && onlyColumns.Contains(colName) == false)
                    continue;

                if (IsValidCSharpIdentifierChars(colName) == false)
                {
                    warnings.Add(
                        $"컬럼 '{colName}' 건너뜀: C# 식별자가 아닙니다.");
                    continue;
                }

                var propObj = p.Value as JObject ?? new JObject();
                propObj = ResolveSchema(root, propObj);
                if (propObj == null)
                {
                    warnings.Add($"컬럼 '{colName}' 건너뜀: 속성 스키마를 해석하지 못했습니다.");
                    continue;
                }

                var desc = propObj["description"]?.Value<string>();
                if (string.IsNullOrWhiteSpace(desc))
                    desc = propObj["title"]?.Value<string>();

                var declaredType = TakeDeclaredType(ref desc);
                var clr = declaredType ?? MapToClr(propObj);
                list.Add(new OpenApiColumn(colName, clr, desc, defaultValue: ExtractDbDefaultRaw(propObj, clr),
                    typeFromConsole: declaredType != null));
            }

            return ParseTableResult.Ok(list, warnings);
        }

        /// <summary>
        /// 운영 콘솔이 리스트·딕셔너리 데이터 필드에 정한 타입(칸 설명 첫 줄 <c>@type AutoDict&lt;K, V&gt;</c>)을 떼어 냅니다.
        /// 나머지 줄은 설명으로 남깁니다. 서버가 꼴을 걸러 적으므로 여기서는 첫 줄만 봅니다.
        /// </summary>
        internal static string TakeDeclaredType(ref string description)
        {
            const string marker = "@type ";
            if (string.IsNullOrEmpty(description) || !description.StartsWith(marker, StringComparison.Ordinal))
                return null;

            var newline = description.IndexOf('\n');
            var type = (newline < 0 ? description.Substring(marker.Length) : description.Substring(marker.Length, newline - marker.Length)).Trim();
            var rest = newline < 0 ? string.Empty : description.Substring(newline + 1).Trim();
            description = rest.Length == 0 ? null : rest;
            return type.Length == 0 ? null : type;
        }

        /// <summary>
        /// 컬럼 목록으로 <c>StaticUserSave&lt;Row&gt;</c> 기반 유저 세이브 클래스 C# 소스를 생성합니다.
        /// <c>namespaceName</c>이 비어 있으면 네임스페이스 없이 생성합니다.
        /// </summary>
        public static string GenerateSource(
            IReadOnlyList<OpenApiColumn> columns,
            string className,
            string namespaceName,
            string tableLabel)
        {
            if (columns == null || columns.Count == 0)
                throw new InvalidOperationException("생성할 컬럼이 없습니다.");

            var sb = new StringBuilder();
            sb.AppendLine("// <auto-generated>");
            sb.AppendLine("// PostgREST OpenAPI → C# 클래스");
            sb.AppendLine("// Generated (UTC): " + DateTime.UtcNow.ToString("O"));
            sb.AppendLine("// Menu: TrueSoft/Supabase/유저 데이터 클래스 생성");
            sb.AppendLine("// </auto-generated>");
            sb.AppendLine();
            sb.AppendLine("using System;");
            sb.AppendLine("using System.Collections.Generic;");
            sb.AppendLine("using UnityEngine;");
            sb.AppendLine("using Newtonsoft.Json;");
            sb.AppendLine("using TrueBase.Core.Data;");
            sb.AppendLine("using TrueBase.Unity;");
            sb.AppendLine();

            var useNs = string.IsNullOrWhiteSpace(namespaceName) == false;
            var indent = useNs ? "    " : "";

            if (useNs)
            {
                sb.AppendLine("namespace " + namespaceName.Trim());
                sb.AppendLine("{");
            }

            AppendStaticUserSaveClass(sb, indent, className.Trim(), tableLabel, columns);

            if (useNs)
                sb.AppendLine("}");

            return sb.ToString();
        }

        private static void AppendStaticUserSaveClass(
            StringBuilder sb,
            string indent,
            string className,
            string tableLabel,
            IReadOnlyList<OpenApiColumn> columns)
        {
            // 단순 값 요소 컬렉션을 자동 확장 타입(AutoList/AutoDict/2D)으로 치환. 튜플·struct·클래스 요소는 그대로.
            columns = MapColumnsToAutoTypes(columns);

            sb.AppendLine(indent + "/// <summary>유저 세이브 클래스.</summary>");
            sb.AppendLine(indent + "public sealed partial class " + className + " : StaticUserSave<" + className + ".Row>");
            sb.AppendLine(indent + "{");
            sb.AppendLine(indent + "    public static readonly " + className + " Instance = new();");
            sb.AppendLine(indent + "    private " + className + "() : base() { }");
            sb.AppendLine();
            sb.AppendLine(indent + "    // 로드·저장·삭제는 Supabase 파사드에 있습니다 — Supabase.LoadUserSaveAsync() / SaveNowAsync() / RequestSave() 등.");
            sb.AppendLine(indent + "    // 이 파일에는 컬럼 접근만 두어, DB 컬럼이 바뀔 때만 다시 생성하면 되도록 합니다.");
            sb.AppendLine();
            sb.AppendLine(indent + "    // 필드는 internal — 반드시 아래 정적 프로퍼티(MarkDirty 포함)로만 접근하세요.");
            sb.AppendLine(indent + "    // [JsonObject(Fields)]로 Newtonsoft가 internal 필드를 직렬화/역직렬화합니다.");
            sb.AppendLine(indent + "    [Serializable]");
            sb.AppendLine(indent + "    [JsonObject(MemberSerialization.Fields)]");
            sb.AppendLine(indent + "    public sealed class Row");
            sb.AppendLine(indent + "    {");
            // 필드는 리플렉션(Newtonsoft 역직렬화) / 정적 프로퍼티로만 접근 → '미사용/미할당' 경고 억제
            sb.AppendLine(indent + "#pragma warning disable CS0169, CS0649");
            var seedHookColumns = new List<OpenApiColumn>();
            foreach (var c in columns)
            {
                var fieldName     = LegalFieldName(MemberSourceOf(c));
                var priorityParam = c.Priority == 1 /* Normal */ ? string.Empty : ", DataSavePriority." + PriorityName(c.Priority);
                if (string.IsNullOrWhiteSpace(c.Comment) == false)
                    sb.AppendLine(indent + "        /// <summary>" + EscapeXml(c.Comment.Trim()) + "</summary>");

                // 기본값: 스칼라면 필드 초기화식(= 리터럴), Auto 컬렉션이면 [AutoDefault(...)]로 분기.
                // 둘 다 아니면(요소 타입을 해석할 수 없어 위에서 Auto로 승격되지 못한 경우) SeedDefault_* 훅으로 넘긴다.
                var autoDefaultAttr = string.Empty;
                string scalarInit = null;
                if (!string.IsNullOrWhiteSpace(c.DefaultValue))
                {
                    if (GeneratorTypeCatalog.IsAutoDefaultableType(c.ClrType, out var elemType))
                        autoDefaultAttr = "[AutoDefault(" + GeneratorTypeCatalog.FormatAutoDefaultArgs(elemType, c.DefaultValue) + ")] ";
                    else if (GeneratorTypeCatalog.IsScalarTypeName(c.ClrType)
                             && GeneratorTypeCatalog.TryFormatScalarLiteral(c.ClrType, c.DefaultValue, out var lit))
                        scalarInit = " = " + lit;
                    else
                        seedHookColumns.Add(c);
                }

                // 컬렉션(List·배열·Dictionary 등)은 null 방지를 위해 빈 인스턴스로 초기화(읽기만 해도 변경으로 오인되지 않게).
                // 스칼라 기본값이 있으면 그 초기화식을 우선(스칼라는 컬렉션 init 대상이 아님).
                // 필드는 internal — 정적 프로퍼티로 접근. (private는 중첩 Row라 바깥 클래스에서 접근 불가)
                var fieldInit = scalarInit ?? (TryGetCollectionInit(c.ClrType, out var fieldInitExpr) ? " = " + fieldInitExpr : string.Empty);
                // 정리된 필드명이 컬럼명과 다르면 JSON 키를 컬럼명으로 보존(직렬화 자동 보장).
                var jsonProp = MemberNameOf(fieldName) != c.Name
                    ? "[JsonProperty(\"" + EscapeCSharpString(c.Name) + "\")] "
                    : string.Empty;
                sb.AppendLine(indent + "        [DataColumn(\"" + EscapeCSharpString(c.Name) + "\"" + priorityParam + ")] " + autoDefaultAttr + jsonProp + "internal " + c.ClrType + " " + fieldName + fieldInit + ";");
            }

            sb.AppendLine(indent + "#pragma warning restore CS0169, CS0649");
            sb.AppendLine(indent + "    }");

            // updated_at은 DB 트리거가 자동 설정 — 개발자가 실수로 set하지 않도록 정적 프로퍼티 제외
            foreach (var c in columns.Where(c => c.Name != "updated_at"))
            {
                var memberSource = MemberSourceOf(c);
                var fieldName = LegalFieldName(memberSource);
                var propName = ToPascalCase(memberSource);
                // 게임 코드는 필드가 아니라 이 프로퍼티를 쓰므로 콘솔의 필드 설명을 여기에도 붙인다(마우스를 올리면 보인다).
                var hasComment = string.IsNullOrWhiteSpace(c.Comment) == false;
                sb.AppendLine();

                if (TryGetCollectionInit(c.ClrType, out var propInitExpr))
                {
                    // 컬렉션(List·배열·Dictionary 등): 일반 컬렉션처럼 그대로 사용하세요.
                    // Add/[key]=/[i]= 같은 제자리 수정도 자동 동기화가 값 비교로 감지해 저장합니다(MarkDirty 수동 불필요).
                    // 필드가 빈 인스턴스로 초기화돼 있어 null 걱정 없이 바로 쓸 수 있습니다.
                    const string collectionNote = "일반 컬렉션처럼 사용하세요. 직접 수정(Add/[key]=/[i]=)해도 자동 저장에 반영됩니다.";
                    if (hasComment)
                    {
                        sb.AppendLine(indent + "    /// <summary>" + EscapeXml(c.Comment.Trim()) + "</summary>");
                        sb.AppendLine(indent + "    /// <remarks>" + collectionNote + "</remarks>");
                    }
                    else
                    {
                        sb.AppendLine(indent + "    /// <summary>" + collectionNote + "</summary>");
                    }
                    sb.AppendLine(indent + "    public static " + c.ClrType + " " + propName);
                    sb.AppendLine(indent + "    {");
                    sb.AppendLine(indent + "        get => Instance.Current." + fieldName + ";");
                    sb.AppendLine(indent + "        set { Instance.Current." + fieldName + " = value ?? " + propInitExpr + "; Instance.MarkDirty(DataSavePriority." + PriorityName(c.Priority) + "); }");
                    sb.AppendLine(indent + "    }");
                    continue;
                }

                if (hasComment)
                    sb.AppendLine(indent + "    /// <summary>" + EscapeXml(c.Comment.Trim()) + "</summary>");
                sb.AppendLine(indent + "    public static " + c.ClrType + " " + propName);
                sb.AppendLine(indent + "    {");
                sb.AppendLine(indent + "        get => Instance.Current." + fieldName + ";");
                sb.AppendLine(indent + "        set { if (EqualityComparer<" + c.ClrType + ">.Default.Equals(Instance.Current." + fieldName + ", value)) return; Instance.Current." + fieldName + " = value; Instance.MarkDirty(DataSavePriority." + PriorityName(c.Priority) + "); }");
                sb.AppendLine(indent + "    }");
            }

            AppendSeedDefaultHooks(sb, indent, className, seedHookColumns);

            sb.AppendLine(indent + "}");
        }

        /// <summary>
        /// [AutoDefault]나 스칼라 초기화식으로 표현할 수 없는 기본값(요소 타입을 해석하지 못한 컬렉션 등)을 위한 훅.
        /// 로드 시마다 호출되는 partial 메서드를 선언만 하고, 구현은 별도 partial 파일에 맡깁니다.
        /// 구현하지 않으면 컴파일러가 선언·호출을 통째로 제거하므로 항상 안전합니다(호출 여부를 신경 쓸 필요 없음).
        /// </summary>
        private static void AppendSeedDefaultHooks(StringBuilder sb, string indent, string className, List<OpenApiColumn> seedHookColumns)
        {
            if (seedHookColumns.Count == 0) return;

            sb.AppendLine();
            sb.AppendLine(indent + "    // 아래 필드는 기본값을 [AutoDefault]/초기화식으로 표현할 수 없어 코드로 채워야 합니다.");
            sb.AppendLine(indent + "    // 별도 partial 파일에 SeedDefault_* 메서드를 구현하세요. 이미 값이 있으면 덮어쓰지 않도록 방어하세요(예: ContainsKey 확인).");
            sb.AppendLine(indent + "    // Current에 Row가 적용될 때마다(로드·PlayNANOO 주입) 호출됩니다.");
            sb.AppendLine(indent + "    protected override void OnCurrentApplied()");
            sb.AppendLine(indent + "    {");
            foreach (var c in seedHookColumns)
                sb.AppendLine(indent + "        SeedDefault_" + ToPascalCase(MemberSourceOf(c)) + "(Current);");
            sb.AppendLine(indent + "    }");
            sb.AppendLine();
            foreach (var c in seedHookColumns)
            {
                var propName = ToPascalCase(MemberSourceOf(c));
                sb.AppendLine(indent + "    /// <summary>`" + EscapeXml(c.Name) + "` 기본값 시딩. 미구현이어도 컴파일됩니다(호출이 자동 제거됨).</summary>");
                sb.AppendLine(indent + "    static partial void SeedDefault_" + propName + "(Row row);");
            }
        }

        private static JToken FindTableSchemaToken(JObject root, string tableName)
        {
            if (string.IsNullOrWhiteSpace(tableName))
                throw new ArgumentException("테이블 이름이 비어 있습니다.", nameof(tableName));

            var shortName = tableName.Contains(".", StringComparison.Ordinal)
                ? tableName.Substring(tableName.LastIndexOf('.') + 1)
                : tableName;

            var variants = new HashSet<string>(StringComparer.Ordinal)
            {
                shortName,
                tableName.Replace(".", "_")
            };

            if (root["definitions"] is JObject defs)
            {
                foreach (var k in variants)
                {
                    if (defs[k] != null)
                        return defs[k];
                }
            }

            if (root["components"]?["schemas"] is JObject schemas)
            {
                foreach (var k in variants)
                {
                    if (schemas[k] != null)
                        return schemas[k];
                }
            }

            return null;
        }

        private static JObject ResolveSchema(JObject root, JObject node)
        {
            if (node == null)
                return null;
            if (node["$ref"] is JValue refVal)
            {
                var resolved = ResolveJsonPointer(root, refVal.Value<string>());
                return resolved ?? node;
            }

            return node;
        }

        private static JObject ResolveJsonPointer(JObject root, string pointer)
        {
            if (string.IsNullOrEmpty(pointer) || pointer[0] != '#')
                return null;

            var parts = pointer.TrimStart('#').TrimStart('/').Split('/');
            JToken cur = root;
            foreach (var part in parts)
            {
                var unescaped = part.Replace("~1", "/", StringComparison.Ordinal).Replace("~0", "~", StringComparison.Ordinal);
                cur = cur?[unescaped];
            }

            return cur as JObject;
        }

        /// <summary>
        /// OpenAPI 속성의 <c>default</c>를 UI 기본값 원본 문자열로 변환합니다.
        /// 스칼라 컬럼의 리터럴만 반환합니다. 캐스트(<c>::type</c>)는 벗겨 리터럴을 추출하고(<c>'guest'::text</c>→<c>guest</c>, <c>100::numeric(10,2)</c>→<c>100</c>),
        /// 함수(<c>now()</c>·<c>gen_random_uuid()</c>·<c>nextval(...)</c>)·<c>NULL</c>·jsonb·컬렉션 기본값은 null.
        /// PostgREST는 숫자/bool을 네이티브 JSON, 문자열/날짜를 문자열로 노출합니다.
        /// </summary>
        private static string ExtractDbDefaultRaw(JObject prop, string clrType)
        {
            if (!IsScalarTypeName(clrType)) return null; // 스칼라 컬럼만 (jsonb/배열/미해결 제외)
            var token = prop["default"];
            if (token == null || token.Type == JTokenType.Null) return null;

            switch (token.Type)
            {
                case JTokenType.Boolean:
                    return token.Value<bool>() ? "true" : "false";
                case JTokenType.Integer:
                case JTokenType.Float:
                    return ((JValue)token).ToString(CultureInfo.InvariantCulture);
                case JTokenType.String:
                {
                    var isString = clrType.Trim() == "string";
                    var s = token.Value<string>()?.Trim();
                    // PostgREST 는 따옴표를 벗겨 주므로 빈 글자 기본값('')이 빈 문자열로 온다 — 값 없음이 아니다.
                    if (string.IsNullOrEmpty(s)) return isString ? "\"\"" : null;

                    // 캐스트(::type) 제거 — Postgres는 스칼라 리터럴도 캐스트를 붙여 노출한다('guest'::text, 100::numeric(10,2)).
                    // 첫 '::' 앞부분이 리터럴이고, 뒤의 타입명·모디파이어(괄호 포함)는 버린다.
                    var castIdx = s.IndexOf("::", StringComparison.Ordinal);
                    if (castIdx >= 0) s = s.Substring(0, castIdx).Trim();
                    if (string.IsNullOrEmpty(s)) return null;

                    // 문자열 리터럴('...')은 따옴표를 벗겨 원문만 반환한다(이스케이프된 '' → ' 복원).
                    // 값 안에 괄호가 있어도 리터럴이므로 허용한다.
                    if (s.Length >= 2 && s[0] == '\'' && s[s.Length - 1] == '\'')
                    {
                        var inner = s.Substring(1, s.Length - 2).Replace("''", "'");
                        return inner.Length == 0 && isString ? "\"\"" : inner;
                    }

                    // 따옴표 없는 값: 함수·표현식(now()·gen_random_uuid()·nextval(...))은 리터럴이 아니므로 제외.
                    if (s.IndexOf('(') >= 0) return null;
                    // NULL 기본값은 값 없음으로 취급.
                    if (string.Equals(s, "NULL", StringComparison.OrdinalIgnoreCase)) return null;
                    return s;
                }
                default:
                    return null; // object/array(jsonb 기본값) 등
            }
        }

        /// <summary>
        /// OpenAPI 속성 스키마(<c>type</c>/<c>format</c>)를 CLR 타입명으로 매핑합니다.
        /// 자동 매핑이 불가능한 타입(jsonb 객체·$ref·allOf·복합 배열 등)은
        /// <c>string /* … refine manually */</c> 플레이스홀더를 반환해 사용자 정제를 유도합니다.
        /// </summary>
        private static string MapToClr(JObject prop)
        {
            var typeStr = PrimaryType(prop["type"]);

            var format = prop["format"]?.Value<string>();

            if (typeStr == null && prop["allOf"] != null)
                return "string /* allOf: refine manually */";

            if (prop["$ref"] != null && typeStr == null)
                return "string /* $ref: refine manually */";

            if (typeStr == "array")
            {
                var elem = MapArrayElementClr(prop);
                return elem != null
                    ? "List<" + elem + ">"
                    : "string /* array of objects/composite — refine manually */";
            }

            if (typeStr == "object")
                return "string /* json/jsonb — refine manually */";

            if (typeStr == "boolean")
                return "bool";

            if (typeStr == "integer")
            {
                // PostgREST 는 format 에 칸의 PostgreSQL 형식 이름(bigint·smallint)을 싣는다. 리더보드 생성기와 같은 규칙.
                if (string.Equals(format, "bigint", StringComparison.OrdinalIgnoreCase)) return "long";
                if (string.Equals(format, "smallint", StringComparison.OrdinalIgnoreCase)) return "short";
                if (string.Equals(format, "int8", StringComparison.OrdinalIgnoreCase)) return "long";
                if (string.Equals(format, "int64", StringComparison.OrdinalIgnoreCase)) return "long";
                if (string.Equals(format, "uint64", StringComparison.OrdinalIgnoreCase)) return "ulong";
                if (string.Equals(format, "int16", StringComparison.OrdinalIgnoreCase)) return "short";
                return "int";
            }

            if (typeStr == "number")
            {
                if (string.Equals(format, "real", StringComparison.OrdinalIgnoreCase)) return "float";
                if (string.Equals(format, "float", StringComparison.OrdinalIgnoreCase)) return "float";
                return "double";
            }

            if (typeStr == "string")
                return "string";

            return "string /* unknown type — refine manually */";
        }

        /// <summary>
        /// 배열 컬럼(<c>int[]</c>·<c>text[]</c> 등)의 요소 CLR 타입을 구합니다. <c>items</c> 스키마를
        /// <see cref="MapToClr"/>로 재매핑하며, 요소가 미해결(주석 포함: object/$ref 등)이면 null을 반환해
        /// 호출부가 수동 정제 플레이스홀더로 떨어지게 합니다. (스칼라 요소만 자동 <c>List&lt;T&gt;</c>로 매핑)
        /// </summary>
        private static string MapArrayElementClr(JObject prop)
        {
            if (!(prop["items"] is JObject items))
                return null;
            var itemClr = MapToClr(items);
            return itemClr.IndexOf("/*", StringComparison.Ordinal) >= 0 ? null : itemClr;
        }

        private static string PrimaryType(JToken typeToken)
        {
            if (typeToken == null)
                return null;
            if (typeToken.Type == JTokenType.String)
                return typeToken.Value<string>();
            if (typeToken is JArray arr)
            {
                foreach (var x in arr)
                {
                    if (x.Type == JTokenType.String && string.Equals(x.Value<string>(), "null", StringComparison.Ordinal) == false)
                        return x.Value<string>();
                }
            }

            return null;
        }

        private static bool IsValidCSharpIdentifierChars(string s)
        {
            if (string.IsNullOrEmpty(s))
                return false;
            var first = s[0];
            if (char.IsLetter(first) == false && first != '_')
                return false;
            for (var i = 1; i < s.Length; i++)
            {
                var c = s[i];
                if (char.IsLetterOrDigit(c) == false && c != '_')
                    return false;
            }

            return true;
        }

        /// <summary>필드 토큰에서 실제 멤버 이름(JSON 키로 쓰임)을 구합니다 — '@' 접두만 제거.</summary>
        private static string MemberNameOf(string fieldToken) =>
            fieldToken.StartsWith("@", StringComparison.Ordinal) ? fieldToken.Substring(1) : fieldToken;

        /// <summary>필드·프로퍼티 이름의 원천 — 커스텀 FieldName이 있으면 그것을, 없으면 컬럼명을 사용합니다.</summary>
        private static string MemberSourceOf(OpenApiColumn c) =>
            string.IsNullOrWhiteSpace(c.FieldName) ? c.Name : c.FieldName.Trim();

        private static string PriorityName(int priority) => priority switch
        {
            0 => "Urgent",
            2 => "Lazy",
            _ => "Normal"
        };

        // new 가능한(파라미터 없는 생성자) 컬렉션 타입 prefix 목록.
        private static readonly string[] s_newableCollectionPrefixes =
        {
            "List<", "Dictionary<", "HashSet<", "SortedList<", "SortedDictionary<",
            "SortedSet<", "Queue<", "Stack<", "LinkedList<", "ObservableCollection<",
            "AutoList<", "AutoList2D<", "AutoDict<", "AutoDict2D<"
        };

        /// <summary>
        /// ClrType이 컬렉션(List·Dictionary·HashSet·배열 등)이면 true와 null 방지용 초기화식을 반환합니다.
        /// 예: <c>List&lt;int&gt;</c>→<c>new List&lt;int&gt;()</c>, <c>int[]</c>→<c>System.Array.Empty&lt;int&gt;()</c>.
        /// 컬렉션 컬럼은 필드를 빈 인스턴스로 초기화하고 일반 mutable 프로퍼티로 노출하기 위해 분기합니다.
        /// </summary>
        private static bool TryGetCollectionInit(string clrType, out string initExpr)
        {
            initExpr = null;
            if (string.IsNullOrWhiteSpace(clrType))
                return false;

            var t = clrType.Trim();
            // 주석(예: "string /* json */")이 붙은 경우 타입 부분만 사용
            var commentIdx = t.IndexOf("/*", StringComparison.Ordinal);
            if (commentIdx >= 0)
                t = t.Substring(0, commentIdx).Trim();

            // 배열 T[] → new T[]() 는 불가하므로 System.Array.Empty<T>() 사용
            if (t.EndsWith("[]", StringComparison.Ordinal))
            {
                var elem = t.Substring(0, t.Length - 2).Trim();
                if (elem.Length == 0) return false;
                initExpr = "System.Array.Empty<" + elem + ">()";
                return true;
            }

            // new 가능한 제네릭 컬렉션 → new TYPE()
            foreach (var prefix in s_newableCollectionPrefixes)
            {
                if (t.StartsWith(prefix, StringComparison.Ordinal) && t.EndsWith(">", StringComparison.Ordinal))
                {
                    initExpr = "new " + t + "()";
                    return true;
                }
            }

            return false;
        }

        private static IReadOnlyList<OpenApiColumn> MapColumnsToAutoTypes(IReadOnlyList<OpenApiColumn> columns)
        {
            var list = new List<OpenApiColumn>(columns.Count);
            foreach (var c in columns)
            {
                var clr = GeneratorTypeCatalog.MapToAutoType(c.ClrType);
                // 스칼라 요소는 위에서 이미 Auto 치환됨. 그게 아니고 기본값이 지정된 컬럼이면
                // 클래스 등 비-리프 요소도 해석 가능한지 한 번 더 시도(해석되면 완전정규화 이름으로 승격).
                if (!IsAlreadyAutoType(clr) && !string.IsNullOrWhiteSpace(c.DefaultValue)
                    && GeneratorTypeCatalog.TryUpgradeClassElementCollection(c.ClrType, out var upgraded))
                    clr = upgraded;
                clr = FallbackUnrefinedJsonType(clr);
                list.Add(new OpenApiColumn(c.Name, clr, c.Comment, c.Priority, c.FieldName, c.DefaultValue));
            }
            return list;
        }

        private static bool IsAlreadyAutoType(string clrType)
        {
            var t = clrType?.Trim() ?? string.Empty;
            return t.StartsWith("AutoList2D<", StringComparison.Ordinal) || t.StartsWith("AutoList<", StringComparison.Ordinal)
                || t.StartsWith("AutoDict2D<", StringComparison.Ordinal) || t.StartsWith("AutoDict<", StringComparison.Ordinal);
        }

        /// <summary>
        /// 사용자가 정제하지 않은 jsonb(객체) 플레이스홀더(<c>string /* json/jsonb … */</c>)를
        /// 안전한 <c>Dictionary&lt;string, object&gt;</c>로 떨굽니다. (string 필드로 굳으면 object→string 역직렬화가 깨짐)
        /// $ref·allOf·unknown 등 구조를 알 수 없는 플레이스홀더는 그대로 둬 수동 정제를 유도합니다.
        /// </summary>
        private static string FallbackUnrefinedJsonType(string clrType)
        {
            if (string.IsNullOrWhiteSpace(clrType)) return clrType;
            if (clrType.IndexOf("/*", StringComparison.Ordinal) >= 0 &&
                clrType.IndexOf("json", StringComparison.OrdinalIgnoreCase) >= 0)
                return "Dictionary<string, object>";
            return clrType;
        }

        /// <summary>
        /// 재생성된 소스(<paramref name="newSource"/>)에 기존 파일(<paramref name="existingSource"/>)의
        /// 필드별 <c>[AutoDefault(...)]</c>를 컬럼명 기준으로 병합해 보존합니다.
        /// (생성기는 커스텀 기본값을 모르므로, 수동으로 붙인 기본값이 재생성에 사라지지 않게 합니다.)
        /// 같은 컬럼 필드에 이미 AutoDefault가 있으면 건너뜁니다.
        /// </summary>
        public static string MergePreservedAutoDefaults(string newSource, string existingSource)
        {
            if (string.IsNullOrEmpty(newSource) || string.IsNullOrEmpty(existingSource))
                return newSource;

            var preserved = ExtractAutoDefaultsByColumn(existingSource);
            if (preserved.Count == 0)
                return newSource;

            var lines = newSource.Split('\n');
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                if (line.IndexOf("[DataColumn(", StringComparison.Ordinal) < 0)
                    continue;
                if (line.IndexOf("[AutoDefault(", StringComparison.Ordinal) >= 0)
                    continue;

                var col = ExtractDataColumnName(line);
                if (col == null || !preserved.TryGetValue(col, out var attr))
                    continue;

                var dcIdx = line.IndexOf("[DataColumn(", StringComparison.Ordinal);
                var closeIdx = line.IndexOf(']', dcIdx);
                if (closeIdx < 0)
                    continue;

                // [DataColumn(...)] 뒤에 보존 [AutoDefault(...)] 삽입 (줄 끝 '\r' 등은 그대로 유지)
                lines[i] = line.Substring(0, closeIdx + 1) + " " + attr + line.Substring(closeIdx + 1);
            }

            return string.Join("\n", lines);
        }

        private static Dictionary<string, string> ExtractAutoDefaultsByColumn(string source)
        {
            var map = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var line in source.Split('\n'))
            {
                if (line.IndexOf("[AutoDefault(", StringComparison.Ordinal) < 0)
                    continue;
                if (line.IndexOf("[DataColumn(", StringComparison.Ordinal) < 0)
                    continue;

                var col = ExtractDataColumnName(line);
                if (col == null)
                    continue;
                var attr = ExtractBracketedAttribute(line, "[AutoDefault(");
                if (!string.IsNullOrEmpty(attr))
                    map[col] = attr;
            }

            return map;
        }

        /// <summary>
        /// 생성된 소스에서 컬럼별 "기본값 원본 입력"을 복원합니다(재생성 시 UI 복원용).
        /// <c>[AutoDefault(args)]</c>→ args 그대로. 스칼라 <c>= expr</c>→ 따옴표·Parse 해제값. 컬렉션 init(<c>new …</c>)은 무시.
        /// </summary>
        public static Dictionary<string, string> ExtractDefaultsByColumn(string source)
        {
            var map = new Dictionary<string, string>(StringComparer.Ordinal);
            if (string.IsNullOrEmpty(source)) return map;

            foreach (var line in source.Split('\n'))
            {
                if (line.IndexOf("[DataColumn(", StringComparison.Ordinal) < 0) continue;
                var col = ExtractDataColumnName(line);
                if (col == null) continue;

                // 1) [AutoDefault(args)] → args 그대로
                var adIdx = line.IndexOf("[AutoDefault(", StringComparison.Ordinal);
                if (adIdx >= 0)
                {
                    var open  = adIdx + "[AutoDefault(".Length;
                    var close = line.IndexOf(")]", open, StringComparison.Ordinal);
                    if (close > open)
                    {
                        map[col] = line.Substring(open, close - open).Trim();
                        continue;
                    }
                }

                // 2) 스칼라 초기화식
                var raw = ExtractScalarInitRaw(line);
                if (raw != null) map[col] = raw;
            }

            return map;
        }

        /// <summary>필드 줄에서 스칼라 초기화식(<c>= expr;</c>)의 원본 입력을 복원합니다. 컬렉션 init(<c>new …</c>/Array.Empty)이면 null.</summary>
        private static string ExtractScalarInitRaw(string line)
        {
            var semi = line.LastIndexOf(';');
            if (semi < 0) return null;
            var internalIdx = line.IndexOf("internal ", StringComparison.Ordinal);
            if (internalIdx < 0) return null;
            var eq = line.IndexOf('=', internalIdx);
            if (eq < 0 || eq > semi) return null;

            var expr = line.Substring(eq + 1, semi - eq - 1).Trim();
            if (expr.Length == 0) return null;
            if (expr.StartsWith("new ", StringComparison.Ordinal) || expr.IndexOf("Array.Empty", StringComparison.Ordinal) >= 0)
                return null; // 컬렉션 인스턴스 init — 기본값 아님

            // TYPE.Parse("X") → X
            var parse = Regex.Match(expr, @"^\w[\w.]*\.Parse\(""(.*)""\)$");
            if (parse.Success) return parse.Groups[1].Value;

            // "문자열" → 따옴표 제거. 빈 글자("")는 값 없음과 구분되게 따옴표째 둔다(ExtractDbDefaultRaw 와 같은 꼴).
            if (expr.Length >= 2 && expr[0] == '"' && expr[expr.Length - 1] == '"')
                return expr.Length == 2 ? "\"\"" : expr.Substring(1, expr.Length - 2);

            return expr; // 숫자/bool 등 — 멱등 포매터가 재변환
        }

        /// <summary>필드 줄에서 <c>[DataColumn("name"…)]</c>의 컬럼명(첫 문자열 인자)을 추출합니다.</summary>
        private static string ExtractDataColumnName(string line)
        {
            var i = line.IndexOf("[DataColumn(", StringComparison.Ordinal);
            if (i < 0) return null;
            var q1 = line.IndexOf('"', i);
            if (q1 < 0) return null;
            var q2 = line.IndexOf('"', q1 + 1);
            if (q2 < 0) return null;
            return line.Substring(q1 + 1, q2 - q1 - 1);
        }

        /// <summary><paramref name="startToken"/>(예: <c>[AutoDefault(</c>)부터 첫 <c>]</c>까지의 어트리뷰트 문자열을 반환합니다.</summary>
        private static string ExtractBracketedAttribute(string line, string startToken)
        {
            var i = line.IndexOf(startToken, StringComparison.Ordinal);
            if (i < 0) return null;
            var end = line.IndexOf(']', i);
            if (end < 0) return null;
            return line.Substring(i, end - i + 1);
        }

    }

    internal readonly struct OpenApiColumn
    {
        /// <param name="priority">저장 우선순위. 0=Urgent, 1=Normal(기본), 2=Lazy.</param>
        /// <param name="fieldName">C# 필드명 커스터마이즈. null/빈 값이면 컬럼명(<paramref name="name"/>)을 사용.</param>
        /// <param name="defaultValue">기본값(원본 입력). 스칼라면 필드 초기화식으로, Auto 컬렉션이면 <c>[AutoDefault]</c>로 변환. null/빈 값이면 미지정.</param>
        /// <param name="typeFromConsole">타입을 운영 콘솔이 정했는지(칸 설명의 <c>@type</c>). 그러면 생성기 창이 다른 곳의 타입으로 덮지 않습니다.</param>
        public OpenApiColumn(string name, string clrType, string comment, int priority = 1, string fieldName = null, string defaultValue = null,
            bool typeFromConsole = false)
        {
            Name            = name;
            ClrType         = clrType;
            Comment         = comment;
            Priority        = priority;
            FieldName       = fieldName;
            DefaultValue    = defaultValue;
            TypeFromConsole = typeFromConsole;
        }

        public string Name    { get; }
        public string ClrType { get; }
        public string Comment { get; }
        /// <summary>저장 우선순위. 0=Urgent, 1=Normal, 2=Lazy.</summary>
        public int    Priority { get; }
        /// <summary>C# 필드명(커스텀). null/빈 값이면 컬럼명을 사용. DataColumn 매핑은 항상 컬럼명을 씁니다.</summary>
        public string FieldName { get; }
        /// <summary>기본값(원본 입력). 스칼라→필드 초기화식, Auto 컬렉션→<c>[AutoDefault]</c>. null/빈 값이면 미지정.</summary>
        public string DefaultValue { get; }
        /// <summary>운영 콘솔이 정한 리스트·딕셔너리 타입인지.</summary>
        public bool   TypeFromConsole { get; }
    }

    internal sealed class ParseTableResult
    {
        private ParseTableResult(IReadOnlyList<OpenApiColumn> columns, IReadOnlyList<string> warnings, string errorMessage)
        {
            Columns = columns;
            Warnings = warnings;
            ErrorMessage = errorMessage;
        }

        public IReadOnlyList<OpenApiColumn> Columns { get; }
        public IReadOnlyList<string> Warnings { get; }
        public string ErrorMessage { get; }
        public bool IsSuccess => string.IsNullOrEmpty(ErrorMessage);

        public static ParseTableResult Fail(string message) =>
            new ParseTableResult(Array.Empty<OpenApiColumn>(), Array.Empty<string>(), message);

        public static ParseTableResult Ok(List<OpenApiColumn> columns, List<string> warnings) =>
            new ParseTableResult(columns, warnings, null);
    }
}
