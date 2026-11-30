// withdrawal-sweep
// 탈퇴 유예가 지난 계정을 지운다(Sign in with Apple 연결을 먼저 끊고 auth 계정 삭제).
//
// 예전에는 그 계정이 다시 로그인할 때 withdrawal-guard 만 지웠다 — 다시 안 들어온 탈퇴자는 영영 남았다.
// 절차는 withdrawal-guard 와 같다: account_closures 기록 → 애플 철회(실패해도 삭제는 진행) → auth 계정 삭제.
//
// 부르는 곳: install.sql 9절 cron(30분마다, 지울 계정이 있을 때만, pg_net). 지우는 대상은 서버가 정하고(유예가 지난 계정만,
// 유예가 지나면 취소도 막힌다) 10분 안의 재호출은 건너뛰므로 인증 없이 받는다(verify_jwt 끔). cron 이 키 없이 부를 수 있게 하려는 것이다.
// 응답에는 성공 여부만 싣는다. 실패는 로그에 남기고, 2시간 뒤 ts_withdrawal_overdue_check 가 남은 계정을 보고 실패로 끝낸다.
//
// 본문에 { account_id } 가 있으면 그 계정 하나만 지운다 — 운영 콘솔의 「바로 삭제」(admin-api 가 삭제 시각을 지금으로 당긴 뒤 부른다).
// 이때도 유예가 지난 계정만 지우므로(ts_withdrawal_due_account) 인증 없이 받아도 일정보다 일찍 지워지는 계정은 없고,
// 콘솔이 기다리고 있으므로 10분 간격 검사는 건너뛴다.
//
// 필요한 값: APPLE_TEAM_ID·APPLE_KEY_ID·APPLE_PRIVATE_KEY (운영 콘솔 "설정" 또는 Edge Function Secrets, apple-token 과 같은 값).
// 없으면 애플 철회만 건너뛰고 삭제는 한다.

import { createClient } from "npm:@supabase/supabase-js@2";

// ═══ BEGIN server-config ═══ (Tools~/SdkAudit R16 이 엣지 함수마다 이 구간이 글자 그대로 같은지 대조한다)
// 스토어·애플 연동 값. 운영 콘솔 "설정"에서 넣은 값(DB Vault)을 먼저 쓰고, 없으면 Edge Function Secrets 를 쓴다.
// 1분 동안 기억해 둔다 — 콘솔에서 바꾼 값은 늦어도 1분 뒤부터 걸린다. 읽기에 실패하면 이미 기억해 둔 값을 계속 쓰고,
// 기억해 둔 값이 없을 때만(함수가 막 깨어났을 때) Secrets 로 넘어간다.
let serverConfigCache: { at: number; values: Record<string, string> } | null = null;

async function serverConfig(key: string): Promise<string> {
  if (!serverConfigCache || Date.now() - serverConfigCache.at > 60_000) {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!).default, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await db.rpc("ts_server_config_get");
    if (error) console.warn(`[server-config] 콘솔 설정값을 읽지 못해 Secrets 를 씁니다: ${error.message}`);
    else serverConfigCache = { at: Date.now(), values: (data ?? {}) as Record<string, string> };
  }
  const fromConsole = (serverConfigCache?.values[key] ?? "").trim();
  return fromConsole !== "" ? fromConsole : (Deno.env.get(key) ?? "").trim();
}

async function serverConfigList(key: string): Promise<string[]> {
  return (await serverConfig(key)).split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}
// ═══ END server-config ═══

// ═══ BEGIN apple-revoke ═══ (Tools~/SdkAudit R16 이 엣지 함수마다 이 구간이 글자 그대로 같은지 대조한다)
// Sign in with Apple 토큰 철회. apple-token(탈퇴 신청·계정 삭제 직전)과 withdrawal-sweep(유예 지난 계정 삭제)이 쓴다.
type AppleKeys = { teamId: string; keyId: string; privateKey: string };

const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const b64urlText = (text: string) => b64url(new TextEncoder().encode(text));

// 애플 문서 "Creating a client secret": ES256, kid=Key ID, iss=팀 ID, sub=client_id, aud=https://appleid.apple.com.
// 요청 한 번에 쓰고 버리므로 만료는 짧게 둔다(최대 6개월까지 허용된다).
async function createClientSecret(keys: AppleKeys, clientId: string): Promise<string> {
  // 대시보드에 붙여넣다 줄바꿈이 글자 그대로의 "\n" 으로 들어가는 경우가 있어 그것도 걷어 낸다.
  const pem = keys.privateKey.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);

  const now = Math.floor(Date.now() / 1000);
  const signingInput =
    b64urlText(JSON.stringify({ alg: "ES256", kid: keys.keyId })) + "." +
    b64urlText(JSON.stringify({ iss: keys.teamId, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: clientId }));

  // WebCrypto ECDSA 서명은 JWS 가 요구하는 r||s(64바이트) 형식 그대로다.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(signingInput)));
  return `${signingInput}.${b64url(sig)}`;
}

// 애플이 늦으면 SDK 쪽 호출(탈퇴 신청·로그인·withdrawal-guard)이 통째로 멈춘다. 짧게 끊는다.
async function postForm(url: string, form: Record<string, string>): Promise<Response> {
  return await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(8000),
  });
}

async function revokeRefreshToken(keys: AppleKeys, clientId: string, refreshToken: string): Promise<{ ok: boolean; detail?: string }> {
  const res = await postForm(APPLE_REVOKE_URL, {
    client_id: clientId,
    client_secret: await createClientSecret(keys, clientId),
    token: refreshToken,
    token_type_hint: "refresh_token",
  });
  // 200 = 철회됨 또는 이미 무효였음(애플 문서). 둘 다 더 할 일이 없다.
  if (res.ok) return { ok: true };
  return { ok: false, detail: `${res.status} ${await res.text()}` };
}
// ═══ END apple-revoke ═══

const SUPABASE_URL        = Deno.env.get("SUPABASE_URL")!;
const secretKeys          = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
const SUPABASE_SECRET_KEY = secretKeys.default;

// 같은 날 신청한 계정은 마감이 한 자정에 몰린다. 한 호출 안에서 시간이 허락하는 만큼 묶음을 이어 지우고,
// 남으면 30분 뒤 다음 호출이 이어 간다. 엣지 함수 실행 시간 한도보다 넉넉히 짧게 끊는다(애플 철회는 건당 최대 8초).
const BATCH = 50;
const TIME_BUDGET_MS = 90_000;
const MIN_GAP_SECONDS = 600;

// ═══ BEGIN usage-count ═══ (Tools~/SdkAudit 가 엣지 함수마다 이 구간이 글자 그대로 같은지 대조한다)
// 운영 콘솔 "서버 상태"의 서버 함수 호출 수에 1 을 더한다. 응답을 기다리지 않고, 실패해도 이 함수의 동작에는 영향이 없다.
// 미리 거치는 OPTIONS 요청은 Supabase 요금도 세지 않아 빼고 센다.
function countCall(name: string, req: Request): void {
  if (req.method === "OPTIONS") return;
  try {
    const key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ?? "";
    const done = fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/ts_usage_count_call`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_name: name }),
    }).then((r) => r.body?.cancel()).catch(() => {});
    // 응답을 돌려준 뒤에도 이 요청이 끝날 때까지 함수가 살아 있게 한다.
    (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(done);
  } catch {
    // 세기 실패는 무시한다.
  }
}
// ═══ END usage-count ═══

type Db = ReturnType<typeof createClient>;
type DueRow = { account_id: string; user_id: string };
type AppleCtx = { keys: AppleKeys | null; configured: boolean };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function appleCtx(): Promise<AppleCtx> {
  const keys = {
    teamId: await serverConfig("APPLE_TEAM_ID"),
    keyId: await serverConfig("APPLE_KEY_ID"),
    privateKey: await serverConfig("APPLE_PRIVATE_KEY"),
  };
  return { keys, configured: !!(keys.teamId && keys.keyId && keys.privateKey) };
}

// 한 계정 지우기 — 탈퇴 기록 → 애플 연결 끊기 → 계정 삭제. 정기 정리와 콘솔의 「바로 삭제」가 함께 쓴다.
async function closeAccount(db: Db, row: DueRow, apple: AppleCtx, note: string): Promise<"deleted" | "failed"> {
  try {
    await db.from("account_closures").upsert(
      { user_id: row.user_id, account_id: row.account_id, closed_at: new Date().toISOString(), note },
      { onConflict: "user_id" },
    );

    // 계정이 지워지면 보관한 애플 토큰도 함께 지워져 다시는 끊을 수 없다 — 여기가 마지막 기회다.
    // 그래서 토큰을 읽지 못했으면 이번에는 지우지 않는다("토큰 없음"으로 읽고 지우면 영영 못 끊는다).
    const { data: token, error: tokenError } = await db
      .from("apple_auth_tokens").select("client_id, refresh_token").eq("account_id", row.account_id).maybeSingle();
    if (tokenError) {
      console.error(`[withdrawal-sweep] 애플 토큰 조회 실패 — 다음 회차로 미룸: ${tokenError.message}, account=${row.account_id}`);
      return "failed";
    }
    if (token) {
      if (!apple.configured) {
        console.warn(`[withdrawal-sweep] APPLE_* 값이 없어 애플 연결을 끊지 못했습니다. account=${row.account_id}`);
      } else {
        // 철회는 이용자 요청인 삭제를 막지 않는다 — 키 형식 오류·시간 초과로 던져도 삭제는 진행한다(withdrawal-guard 와 같다).
        try {
          const r = await revokeRefreshToken(apple.keys!, token.client_id, token.refresh_token);
          if (!r.ok) console.warn(`[withdrawal-sweep] 애플 철회 실패(삭제는 진행): ${r.detail}, account=${row.account_id}`);
        } catch (e) {
          console.warn(`[withdrawal-sweep] 애플 철회 중 예외(삭제는 진행): ${e instanceof Error ? e.message : e}, account=${row.account_id}`);
        }
      }
    }

    const del = await db.auth.admin.deleteUser(row.account_id, false);
    // 그 사이 재로그인의 withdrawal-guard 가 먼저 지웠으면 결과는 같다.
    if (del.error && !/not.?found/i.test(del.error.message)) {
      console.error(`[withdrawal-sweep] 삭제 실패: ${del.error.message}, account=${row.account_id}`);
      return "failed";
    }
    return "deleted";
  } catch (e) {
    console.error(`[withdrawal-sweep] 처리 중 예외: ${e instanceof Error ? e.message : e}, account=${row.account_id}`);
    return "failed";
  }
}

Deno.serve(async (req) => {
  countCall("withdrawal-sweep", req);
  const reply = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 콘솔의 「바로 삭제」 — 그 계정 하나만.
  const body = await req.json().catch(() => null) as { account_id?: unknown } | null;
  const only = typeof body?.account_id === "string" ? body.account_id : null;
  if (only !== null) {
    if (!UUID_RE.test(only)) return reply(400, { ok: false });
    const { data: due, error: dueError } = await db.rpc("ts_withdrawal_due_account", { p_account: only });
    if (dueError) {
      console.error(`[withdrawal-sweep] 대상 조회 실패: ${dueError.message}`);
      return reply(500, { ok: false });
    }
    const row = ((due ?? []) as DueRow[])[0];
    if (!row) return reply(200, { ok: true, deleted: 0, failed: 0 });
    const result = await closeAccount(db, row, await appleCtx(), "admin_delete_now");
    console.log(`[withdrawal-sweep] 바로 삭제 ${result} account=${only}`);
    return reply(result === "deleted" ? 200 : 500, { ok: result === "deleted", deleted: result === "deleted" ? 1 : 0, failed: result === "failed" ? 1 : 0 });
  }

  // 동시에 여러 번 불리면 같은 목록을 두 번 처리해 애플 철회가 겹치고 두 번째 삭제가 실패로 남는다.
  const { data: started, error: startError } = await db.rpc("ts_withdrawal_sweep_try_start", { p_min_gap_seconds: MIN_GAP_SECONDS });
  if (startError) {
    console.error(`[withdrawal-sweep] 시작 기록 실패: ${startError.message}`);
    return reply(500, { ok: false });
  }
  if (!started) return reply(200, { ok: true, skipped: true });

  const startedAt = Date.now();
  // 이번 호출에서 실패한 계정은 다시 집지 않는다 — 앞자리에 남아 같은 계정만 되풀이하지 않게.
  const attempted = new Set<string>();
  let apple: AppleCtx | null = null;
  let deleted = 0;
  let failed = 0;

  while (Date.now() - startedAt < TIME_BUDGET_MS) {
    const { data: due, error: dueError } = await db.rpc("ts_withdrawal_due_accounts", {
      p_limit: Math.min(200, BATCH + attempted.size),
    });
    if (dueError) {
      console.error(`[withdrawal-sweep] 대상 조회 실패: ${dueError.message}`);
      return reply(500, { ok: false });
    }
    const rows = ((due ?? []) as DueRow[])
      .filter((r) => !attempted.has(r.account_id))
      .slice(0, BATCH);
    if (rows.length === 0) break;

    apple ??= await appleCtx();

    for (const row of rows) {
      if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
      attempted.add(row.account_id);
      if ((await closeAccount(db, row, apple, "withdrawal_sweep")) === "deleted") deleted++;
      else failed++;
    }
  }

  console.log(`[withdrawal-sweep] 시도 ${attempted.size} · 삭제 ${deleted} · 실패 ${failed} · ${Date.now() - startedAt}ms`);
  return reply(failed > 0 ? 500 : 200, { ok: failed === 0, deleted, failed });
});
