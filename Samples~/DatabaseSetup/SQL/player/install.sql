-- TrueBase SDK — 데이터베이스 설치 스크립트
--
-- Supabase SQL Editor 에 이 파일 전체를 붙여넣고 한 번 실행하면 스키마가 모두 설치됩니다.
-- 전부 멱등이라 다시 실행해도 안전합니다.
--
-- [권한 최소화는 반드시 맨 끝]
--   마지막 절은 public 스키마의 모든 테이블·함수 권한을 회수한 뒤 필요한 것만 되돌려 줍니다.
--   앞 절에서 만든 함수를 이름으로 grant 하므로, 순서를 바꾸면 "함수가 없다"며 실패합니다.
--
-- 설치 후 verify.sql 로 확인하세요.
-- =============================================================================



-- #############################################################################
-- 01. 게임 서버 목록
-- #############################################################################

-- 게임 서버 목록을 관리합니다.
-- 클라이언트는 서버 목록을 조회하고, SDK는 플레이어의 기본 서버를 자동 선택합니다.
--
-- =============================================================================
-- 플레이어 스키마 — game_servers + ts_default_server_id + ts_server_now
-- 선행: 없음
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 보안 하드닝 — public 스키마에 새 테이블 생성 시 RLS 자동 활성화
-- ---------------------------------------------------------------------------
-- 실수로 RLS 없이 테이블을 만들어 전면 노출되는 것을 막는 이벤트 트리거.
-- DDL(CREATE TABLE) 직후 해당 테이블에 enable row level security를 적용한다.
-- ---------------------------------------------------------------------------
create or replace function public.rls_auto_enable()
returns event_trigger language plpgsql security definer set search_path to 'pg_catalog' as $function$
declare cmd record;
begin
  for cmd in select * from pg_event_trigger_ddl_commands()
    where command_tag in ('CREATE TABLE','CREATE TABLE AS','SELECT INTO') and object_type in ('table','partitioned table')
  loop
    if cmd.schema_name is not null and cmd.schema_name in ('public') and cmd.schema_name not in ('pg_catalog','information_schema') and cmd.schema_name not like 'pg_toast%' and cmd.schema_name not like 'pg_temp%' then
      begin
        execute format('alter table if exists %s enable row level security', cmd.object_identity);
        raise log 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      exception when others then raise log 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      end;
    else raise log 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
    end if;
  end loop;
end; $function$;

drop event trigger if exists ensure_rls;
create event trigger ensure_rls on ddl_command_end execute function public.rls_auto_enable();

-- ---------------------------------------------------------------------------
-- game_servers (서버/월드 마스터)
-- ---------------------------------------------------------------------------
create table if not exists public.game_servers (
  id uuid primary key default gen_random_uuid(),
  server_code text not null,
  display_name text not null,
  allow_new_signups boolean not null default true,
  allow_transfers boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.game_servers add column if not exists id uuid;
alter table public.game_servers add column if not exists server_code text;
alter table public.game_servers add column if not exists display_name text;
alter table public.game_servers add column if not exists allow_new_signups boolean not null default true;
alter table public.game_servers add column if not exists allow_transfers boolean not null default true;
alter table public.game_servers add column if not exists created_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'game_servers'
      and c.conname = 'game_servers_server_code_key'
  ) then
    alter table public.game_servers
      add constraint game_servers_server_code_key unique (server_code);
  end if;
end $$;

insert into public.game_servers (server_code, display_name)
select 'GLOBAL', 'Global'
where not exists (
  select 1 from public.game_servers where server_code = 'GLOBAL'
);

create or replace function public.ts_default_server_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select gs.id
  from public.game_servers gs
  order by
    case when gs.server_code = 'GLOBAL' then 0 else 1 end,
    gs.created_at,
    gs.id
  limit 1;
$$;

comment on function public.ts_default_server_id() is
  '기본 game_servers 행 id. 클라이언트 프로필 upsert 시 server_id 채움·RLS 호환용으로 authenticated 에서 호출 가능.';

grant execute on function public.ts_default_server_id() to anon, authenticated;

comment on table public.game_servers is '게임 서버(월드) 마스터.';
comment on column public.game_servers.server_code is '클라이언트에서 선택/표시하는 고유 코드(예: GLOBAL, KR1).';

alter table public.game_servers enable row level security;
drop policy if exists "game_servers_select_public" on public.game_servers;
create policy "game_servers_select_public"
on public.game_servers for select
using (true);

-- ---------------------------------------------------------------------------
-- ts_server_now — 서버 현재 시각 반환
-- ---------------------------------------------------------------------------
-- 클라이언트 시각 조작 방지용. clock_timestamp()를 사용하여 트랜잭션 내에서도
-- 실제 현재 시각을 반환합니다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_server_now()
returns table(server_time timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select clock_timestamp() as server_time;
$$;

comment on function public.ts_server_now() is
  '서버 현재 시각 반환. 클라이언트 시각 조작 방지용.';

grant execute on function public.ts_server_now() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- game_settings — 게임 시간대(1행). 운영 콘솔 "설정 › 시간대·언어"에서 바꾼다.
-- 통계의 "하루"(일별 접속·채팅 수·동시접속 일별 요약), 대시보드 "오늘", 탈퇴 삭제 자정, 콘솔 날짜 검색,
-- 새로 만드는 우편 예약·리더보드 회차의 기본 시간대가 전부 이것을 따른다.
-- 날짜별 기록은 쌓을 때 날짜가 정해지므로, 바꾸면 그 뒤 기록부터 새 기준이다(지난 기록·이미 만든 예약은 그대로).
-- default_language — 기본 언어. 우편·푸시 문구·자주 묻는 질문의 언어 표시 없는 제목·본문이 이 언어이고,
-- 다른 언어는 언어별 칸(localized)에 더한다. 서버·SDK 는 이 값을 보지 않는다(기기 언어 글이 없으면 기본 칸을 보인다) —
-- 콘솔이 입력 화면의 이름표와 추가 언어 목록에 쓴다.
-- ---------------------------------------------------------------------------
create table if not exists public.game_settings (
  id         int primary key default 1 check (id = 1),
  time_zone  text not null default 'Asia/Seoul',
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table public.game_settings add column if not exists default_language text not null default 'ko';
-- withdrawal_delay_days — 탈퇴 유예 일수. 게임 안 탈퇴 예약(ts_request_withdrawal)과 고객센터 웹 계정 삭제가 같이 쓴다.
alter table public.game_settings add column if not exists withdrawal_delay_days int not null default 7
  check (withdrawal_delay_days between 1 and 90);
-- guest_inactive_days — 게스트 계정을 지우기까지 접속이 없는 일수(9절 ts_guest_inactive_sweep). 0 이면 지우지 않는다.
alter table public.game_settings add column if not exists guest_inactive_days int not null default 365;
-- web_withdrawal — 고객센터 웹 「계정 삭제」에서 예약·취소를 받는지. 끄면 그 화면은 게임 설정에서 지우라고만 안내한다.
-- 플레이나누 병행 게임(아래 playnanoo)은 이 값과 상관없이 받지 않는다 — 웹은 Supabase 쪽만 바꿔 나누 계정과 삭제·취소가 갈린다.
alter table public.game_settings add column if not exists web_withdrawal boolean not null default true;
-- playnanoo — 플레이나누 병행 게임인지. 켜면 운영 콘솔이 Supabase 쪽만 바꿔 나누와 갈리는 일을 막는다.
-- 탈퇴 취소(나누 탈퇴가 남아 유예 동안 로그인 못 함)·바로 삭제와 플레이어 전체 초기화(다음 로그인에 나누 데이터가 새 계정으로
-- 돌아옴)·닉네임 변경(로그인마다 나누 닉네임으로 다시 덮임)·오래 접속하지 않은 게스트 정리(같은 까닭으로 되돌아옴).
-- 게임 안 취소·탈퇴·닉네임 변경은 나누까지 함께 처리한다. 취소·닉네임은 admin-api 가, 삭제는 ts_admin_withdrawal_delete_now,
-- 전체 초기화는 ts_admin_reset_all_players, 게스트 정리는 ts_guest_inactive_sweep 이 막는다. 고객센터 웹 계정 삭제도 받지 않고
-- 게스트 자동 삭제를 안내하지 않는다(22절 ts_support_withdrawal_status·request). 바꾸는 것은 마스터만(admin-api).
alter table public.game_settings add column if not exists playnanoo boolean not null default false;
insert into public.game_settings (id) values (1) on conflict (id) do nothing;
alter table public.game_settings enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.game_settings from anon, authenticated;

-- 예전 판의 탈퇴 전용 시간대(withdrawal_settings)를 옮기고 지운다 — 그 값이 게임 시간대가 됐다.
do $$
begin
  if to_regclass('public.withdrawal_settings') is not null then
    execute $m$
      update public.game_settings g
         set time_zone = w.time_zone, updated_at = w.updated_at, updated_by = w.updated_by
        from public.withdrawal_settings w
       where g.id = 1 and w.id = 1 and g.updated_by is null and w.updated_by is not null
    $m$;
    drop function if exists public.ts_admin_withdrawal_settings_get();
    drop function if exists public.ts_admin_withdrawal_settings_update(text, text);
    drop table public.withdrawal_settings;
  end if;
end $$;

create or replace function public.ts_game_time_zone()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select time_zone from public.game_settings where id = 1), 'Asia/Seoul');
$$;

comment on function public.ts_game_time_zone() is '게임 시간대(game_settings). 날짜를 자르는 모든 곳이 이것을 쓴다.';
revoke all on function public.ts_game_time_zone() from public, anon, authenticated;

-- 기본 언어(game_settings). 언어 표시 없는 칸이 이 언어다 — 다른 언어 플레이어에게 영어 글을 먼저 보이는 곳(고객센터)이 쓴다.
create or replace function public.ts_game_default_language()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select default_language from public.game_settings where id = 1), 'ko');
$$;

revoke all on function public.ts_game_default_language() from public, anon, authenticated;

-- 게임 시간대의 오늘 날짜.
create or replace function public.ts_game_today()
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone public.ts_game_time_zone())::date;
$$;

revoke all on function public.ts_game_today() from public, anon, authenticated;

-- 콘솔 "설정 › 시간대·언어". example_deadline 은 5절 탈퇴 함수를 부르므로 plpgsql(실행할 때 해석)로 둔다.
create or replace function public.ts_admin_game_settings_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return (select jsonb_build_object('time_zone', s.time_zone, 'default_language', s.default_language,
                                    'withdrawal_delay_days', s.withdrawal_delay_days,
                                    'guest_inactive_days', s.guest_inactive_days, 'web_withdrawal', s.web_withdrawal,
                                    'playnanoo', s.playnanoo,
                                    'updated_at', s.updated_at, 'updated_by', s.updated_by,
                                    'example_deadline', public.ts_withdrawal_deadline(s.withdrawal_delay_days))
            from public.game_settings s where s.id = 1);
end;
$$;

-- 넘긴 값만 바꾼다(null 이면 그대로). 옛 콘솔은 p_time_zone·p_by 만 이름으로 넘긴다.
drop function if exists public.ts_admin_game_settings_update(text, text);
drop function if exists public.ts_admin_game_settings_update(text, text, text);
drop function if exists public.ts_admin_game_settings_update(text, text, text, int);
drop function if exists public.ts_admin_game_settings_update(text, text, text, int, int, boolean);
create or replace function public.ts_admin_game_settings_update(
  p_time_zone text default null, p_by text default null, p_default_language text default null,
  p_withdrawal_delay_days int default null, p_guest_inactive_days int default null, p_web_withdrawal boolean default null,
  p_playnanoo boolean default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tz   text := nullif(btrim(coalesce(p_time_zone, '')), '');
  v_lang text := nullif(btrim(coalesce(p_default_language, '')), '');
begin
  if v_tz is not null and not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'game_time_zone_invalid: %', v_tz;
  end if;
  -- 콘솔·SDK 가 쓰는 언어 코드 꼴(두 글자, 중국어만 zh-CN·zh-TW).
  if v_lang is not null and v_lang !~ '^[a-z]{2}(-[A-Z]{2})?$' then
    raise exception 'game_default_language_invalid: %', v_lang;
  end if;
  if p_withdrawal_delay_days is not null and p_withdrawal_delay_days not between 1 and 90 then
    raise exception 'game_withdrawal_delay_invalid: %', p_withdrawal_delay_days;
  end if;
  -- 0 = 끔. 켤 때는 30일 이상 — 너무 짧으면 잠깐 쉰 게스트까지 지운다.
  if p_guest_inactive_days is not null and p_guest_inactive_days <> 0 and p_guest_inactive_days not between 30 and 3650 then
    raise exception 'game_guest_inactive_days_invalid: %', p_guest_inactive_days;
  end if;
  update public.game_settings
     set time_zone = coalesce(v_tz, time_zone),
         default_language = coalesce(v_lang, default_language),
         withdrawal_delay_days = coalesce(p_withdrawal_delay_days, withdrawal_delay_days),
         guest_inactive_days = coalesce(p_guest_inactive_days, guest_inactive_days),
         web_withdrawal = coalesce(p_web_withdrawal, web_withdrawal),
         playnanoo = coalesce(p_playnanoo, playnanoo),
         updated_at = now(), updated_by = p_by
   where id = 1;
  return public.ts_admin_game_settings_get();
end;
$$;

comment on function public.ts_admin_game_settings_get() is '게임 시간대·기본 언어·탈퇴 설정 조회. service_role 전용.';
comment on function public.ts_admin_game_settings_update(text, text, text, int, int, boolean, boolean) is '게임 시간대·기본 언어·탈퇴 설정 변경(넘긴 값만). 바꿔도 지난 날짜별 기록·이미 예약된 탈퇴·이미 만든 예약은 그대로다. service_role 전용.';
revoke all on function public.ts_admin_game_settings_get() from public, anon, authenticated;
revoke all on function public.ts_admin_game_settings_update(text, text, text, int, int, boolean, boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_game_settings_get() to service_role;
grant execute on function public.ts_admin_game_settings_update(text, text, text, int, int, boolean, boolean) to service_role;


-- #############################################################################
-- 02. 플레이어 프로필 · 닉네임 · 세션
-- #############################################################################

-- 플레이어 공개 프로필, 표시 이름(닉네임), 세션을 관리합니다.
-- 로그인 시 자동으로 프로필 행을 생성하며, 모든 파생 테이블의 server_id 기준이 됩니다.
-- 서버별 유니크 닉네임과 중복 로그인 감지를 함께 제공합니다.
--
-- =============================================================================
-- 플레이어 스키마 — user_profiles + display_names + user_sessions + RLS
-- 선행: 01_servers.sql
-- =============================================================================


-- =============================================================================
-- user_profiles — 플레이어 공개 프로필
-- =============================================================================

create table if not exists public.user_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  -- account_id·server_id 의 unique·FK 는 아래 가드 블록이 profiles_* 이름으로 붙인다.
  -- 여기서 인라인으로 걸면 가드가 이름으로 못 찾아 신규 설치에서 같은 제약이 두 벌 생긴다.
  account_id uuid,
  server_id uuid,
  withdrawn_at timestamptz null,
  last_activity_at timestamptz default now(),
  country_code text null,
  platform     text null,
  signup_platform text null,
  total_paid_krw bigint not null default 0
);

-- 기존 DB에 컬럼만 없을 때 보강(신규 생성 테이블에서는 IF NOT EXISTS 로 무시됨)
alter table public.user_profiles add column if not exists user_id text;
alter table public.user_profiles add column if not exists account_id uuid;
alter table public.user_profiles add column if not exists server_id uuid;
alter table public.user_profiles add column if not exists withdrawn_at timestamptz;
-- 탈퇴 신청 시각·신청한 곳(콘솔 탈퇴 신청 목록 전용, 플레이어 읽기 grant 에 넣지 않는다). 이 칸이 생기기 전 신청은 null.
alter table public.user_profiles add column if not exists withdrawal_requested_at timestamptz;
alter table public.user_profiles add column if not exists withdrawal_source text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'user_profiles_withdrawal_source_check') then
    alter table public.user_profiles add constraint user_profiles_withdrawal_source_check
      check (withdrawal_source is null or withdrawal_source in ('game', 'web', 'guest_inactive', 'admin'));
  end if;
end $$;
alter table public.user_profiles add column if not exists last_activity_at timestamptz default now();
alter table public.user_profiles add column if not exists country_code text;
alter table public.user_profiles add column if not exists platform text;
alter table public.user_profiles add column if not exists signup_platform text;
alter table public.user_profiles add column if not exists total_paid_krw bigint not null default 0;

update public.user_profiles p
set server_id = public.ts_default_server_id()
where p.server_id is null;

alter table public.user_profiles
  alter column server_id set default public.ts_default_server_id();

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'user_profiles'
      and column_name = 'server_id'
      and is_nullable = 'YES'
  ) then
    alter table public.user_profiles
      alter column server_id set not null;
  end if;
exception
  when others then
    raise notice 'profiles.server_id SET NOT NULL skipped: %', sqlerrm;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'user_profiles'
      and c.conname = 'profiles_account_id_fkey'
  ) then
    alter table public.user_profiles
      add constraint profiles_account_id_fkey
      foreign key (account_id) references auth.users (id) on delete set null;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'user_profiles'
      and c.conname = 'profiles_account_id_key'
  ) then
    alter table public.user_profiles
      add constraint profiles_account_id_key unique (account_id);
  end if;
end $$;

-- Google 등 OAuth subject(sub)는 UUID 형식이 아닐 수 있어 user_id는 text로 통일합니다.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_profiles'
      and column_name = 'user_id' and udt_name = 'uuid'
  ) then
    alter table public.user_profiles alter column user_id type text using user_id::text;
  end if;
end $$;

comment on table public.user_profiles is '공개 프로필. 게임 RLS는 account_id. 운영 조회는 user_id.';
comment on column public.user_profiles.user_id is '플레이어 고유 id (동일 Google 등이면 재가입 후에도 동일 값 가능).';
comment on column public.user_profiles.account_id is 'auth.users.id. 탈퇴 시 NULL. 게임 조회·수정 기준.';
comment on column public.user_profiles.server_id is '플레이어가 속한 서버 id (public.game_servers.id).';
comment on column public.user_profiles.withdrawn_at is '탈퇴 표시 시각 (운영 정책에 따라 설정/해제 가능).';
comment on column public.user_profiles.last_activity_at is '마지막 게임 활동 시각. Retool 운영 대시보드용 활동 추적.';
comment on column public.user_profiles.country_code is '최초 가입 시 Cloudflare CF-IPCountry 헤더에서 기록한 ISO 3166-1 alpha-2 국가 코드. 운영 대시보드용.';
comment on column public.user_profiles.platform is '가장 최근 로그인 시 클라이언트가 전달한 플랫폼 (android, ios, windows, macos, webgl 등). 매 로그인마다 갱신.';
comment on column public.user_profiles.signup_platform is '계정을 만든 첫 로그인의 플랫폼. 한 번 적으면 바뀌지 않는다. 이 칸이 생기기 전 계정은 남은 흔적으로 추정해 채웠다(7절). null = 플랫폼을 보내지 않은 로그인으로 만든 계정.';
comment on column public.user_profiles.total_paid_krw is '누적 결제금액(KRW). purchases INSERT 트리거(07_purchases.sql)가 원자적으로 증분. Retool 운영 대시보드용.';

create index if not exists profiles_user_id_idx on public.user_profiles (user_id);
create index if not exists profiles_server_id_idx on public.user_profiles (server_id);

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'user_profiles'
      and c.conname = 'profiles_server_id_fkey'
  ) then
    alter table public.user_profiles
      add constraint profiles_server_id_fkey
      foreign key (server_id) references public.game_servers (id) on delete restrict;
  end if;
end $$;

create or replace function public.auth_user_server_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.server_id
  from public.user_profiles p
  where p.account_id = auth.uid()
    and p.account_id is not null
  limit 1;
$$;

create or replace function public.ts_my_server_id()
returns table(server_id uuid, server_code text)
language sql
stable
security definer
set search_path = public
as $$
  select p.server_id, gs.server_code
  from public.user_profiles p
  join public.game_servers gs on gs.id = p.server_id
  where p.account_id = auth.uid()
    and p.account_id is not null
  limit 1;
$$;

alter table public.user_profiles enable row level security;

drop policy if exists "profiles_select_public" on public.user_profiles;
drop policy if exists "profiles_insert_own" on public.user_profiles;
drop policy if exists "profiles_update_own" on public.user_profiles;

create policy "profiles_select_public"
on public.user_profiles for select
using (
  auth.uid() is not null
  and server_id is not null
  and server_id = public.auth_user_server_id()
);

-- 플레이어는 이 표에 직접 쓰지 않는다 — 만들기·고치기는 전부 SECURITY DEFINER 함수(ts_ensure_my_profile·
-- ts_after_sign_in·서버 이동·탈퇴)가 한다. 직접 쓰기를 열어 두면 가입 플랫폼·누적 결제액·서버·탈퇴 시각을
-- 플레이어가 마음대로 바꿀 수 있었다(2026-10-29). 위 drop 이 옛 insert·update 정책을 지운다.
-- 읽기도 게임·엣지 함수·다른 표의 정책이 실제로 쓰는 칸만 연다(누적 결제액·가입 플랫폼은 남에게 안 보인다):
--   SDK 공개 프로필 id·user_id·withdrawn_at(+거르기 account_id) · 엣지 함수 user_id·server_id·withdrawn_at ·
--   mails 읽기 정책 account_id·user_id·server_id · ts_my_withdrawal_status(호출자 권한) account_id·withdrawn_at
-- 칸을 새로 읽게 하면 여기와 24절 grant 에 함께 더한다 — 빠지면 그 요청이 권한 오류(42501)로 실패한다.
revoke all on public.user_profiles from anon, authenticated;
grant select (id, user_id, account_id, server_id, withdrawn_at) on public.user_profiles to authenticated;

-- PostgREST upsert(merge-duplicates) UPDATE 분기에서 기존 server_id가 NULL이면 WITH CHECK(server_id is not null)가 계속 실패(42501→403).
-- INSERT 시에도 JSON에 server_id가 없을 때 RLS/기본값 평가 순서에 따라 NULL로 남는 경우가 있어 BEFORE에서 보강.
create or replace function public.ts_profiles_coalesce_server_id()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.server_id is null then
    new.server_id := public.ts_default_server_id();
  end if;
  return new;
end;
$$;

comment on function public.ts_profiles_coalesce_server_id() is
  'profiles 행 INSERT·UPDATE 직전 server_id가 NULL이면 ts_default_server_id()로 채움. ensure-profile upsert·RLS 호환.';

drop trigger if exists trg_profiles_coalesce_server_id on public.user_profiles;
create trigger trg_profiles_coalesce_server_id
before insert or update on public.user_profiles
for each row
execute function public.ts_profiles_coalesce_server_id();

-- 플레이어 번호(user_id) 확인 — 로그인한 사람이 넘긴 번호가 자기 것인지 본다. 받는 값은 SDK 규칙과 같다:
-- 로그인 계정 번호(auth.uid) 또는 그 계정에 연동된 구글·애플 계정 번호(identity_data.sub). 비면 계정 번호.
-- 남의 번호를 받으면 그 사람의 우편·푸시 기기·수신 설정에 끼어들 수 있어 거절한다(user_id 는 같은 서버 플레이어끼리 보인다).
create or replace function public.ts_owned_user_id(p_user_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_want text := nullif(trim(p_user_id), '');
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if v_want is null or v_want = v_uid::text then return v_uid::text; end if;
  if exists (select 1 from auth.identities i where i.user_id = v_uid and i.identity_data->>'sub' = v_want) then
    return v_want;
  end if;
  raise exception 'user_id_not_owned';
end;
$$;
comment on function public.ts_owned_user_id(text) is
  '넘긴 플레이어 번호가 로그인한 계정의 것(계정 번호·연동 계정 번호)이면 그 값, 비면 계정 번호, 아니면 user_id_not_owned.';
revoke all on function public.ts_owned_user_id(text) from public, anon, authenticated;

-- 클라이언트 ensure-profile: PostgREST upsert만으로는 RLS/병합 순서에 따라 42501이 남을 수 있어 RPC로 통일.
-- account_id는 항상 auth.uid()만 사용(클라이언트 조작 불가). user_id는 p_user_id(ts_owned_user_id 로 확인) 또는 uid 문자열.
drop function if exists public.ts_ensure_my_profile(text);
create or replace function public.ts_ensure_my_profile(
  p_user_id  text default null,
  p_platform text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid;
  v_stable  text;
  v_server  uuid;
  v_country text;
  v_old_user text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  v_stable := public.ts_owned_user_id(p_user_id);
  select user_id into v_old_user from public.user_profiles where account_id = v_uid;
  v_server := public.ts_default_server_id();

  -- CF-IPCountry 헤더에서 국가 코드 추출 (PostgREST request context)
  -- 'XX' = Cloudflare 미판정, 없으면 NULL (로컬 개발 환경 등)
  begin
    v_country := nullif(trim(
      current_setting('request.headers', true)::jsonb->>'cf-ipcountry'
    ), '');
    if v_country = 'XX' then v_country := null; end if;
  exception when others then
    v_country := null;
  end;

  -- signup_platform 은 여기서 처음 만들 때만 적는다 — 아래 갱신 목록에 넣지 않는다(옛 계정에 지금 기기를 적지 않게).
  insert into public.user_profiles (user_id, account_id, withdrawn_at, server_id, country_code, platform, signup_platform, last_activity_at)
  values (v_stable, v_uid, null, v_server, v_country, nullif(trim(coalesce(p_platform, '')), ''),
          nullif(trim(coalesce(p_platform, '')), ''), now())
  -- withdrawn_at 은 갱신하지 않는다. 예전엔 null 로 지웠는데, SDK 의 탈퇴 확인이 통신 실패로 통과된 로그인이
  -- 여기 오면 이용자 모르게 탈퇴 예약이 사라졌다. 예약 취소는 취소 토큰(ts_withdrawal_cancel_redeem)으로만 한다.
  on conflict (account_id) do update set
    user_id          = excluded.user_id,
    server_id        = coalesce(user_profiles.server_id, excluded.server_id),
    country_code     = coalesce(user_profiles.country_code, excluded.country_code),
    platform         = excluded.platform,
    last_activity_at = now();  -- 로그인 시각도 활동으로 기록(데이터 저장 트리거와 별개)

  -- 게스트가 구글·애플을 연동하면 user_id 가 그 계정 번호로 바뀐다. 우편 보기·받기는 user_id 로 묶여 있어
  -- 함께 옮기지 않으면 연동 전에 받아 둔 우편이 안 보이고 받을 수도 없다(기간 우편은 같은 우편을 한 통 더 받는다).
  update public.mails set user_id = v_stable
   where account_id = v_uid and user_id is distinct from v_stable;

  -- 푸시(23절)도 user_id 로 묶여 있다 — 옮기지 않으면 연동 전에 끈 알림이 다시 오고 등록한 기기로 알림이 안 간다.
  -- 수신 설정은 연동하던 게스트 쪽이 최근 것이라 그것을 남긴다.
  if v_old_user is not null and v_old_user is distinct from v_stable then
    update public.push_devices set user_id = v_stable where account_id = v_uid;
    if exists (select 1 from public.push_preferences where user_id = v_old_user) then
      delete from public.push_preferences where user_id = v_stable;
      update public.push_preferences set user_id = v_stable where user_id = v_old_user;
    end if;
    update public.push_outbox set user_id = v_stable where user_id = v_old_user and status = 'pending';
    -- 콘솔에서 지운 늦은 배달 우편(12절 mail_batch_skips)도 user_id 로 막는다 — 옮기지 않으면 연동 뒤 다시 배달된다.
    insert into public.mail_batch_skips (batch_id, user_id, created_at)
    select batch_id, v_stable, created_at from public.mail_batch_skips where user_id = v_old_user
    on conflict do nothing;
    delete from public.mail_batch_skips where user_id = v_old_user;
  end if;
end;
$$;

comment on function public.ts_ensure_my_profile(text, text) is
  '로그인 직후 본인 profiles 행 보장(upsert). SECURITY DEFINER. SDK EnsureMyProfileRowAsync 가 호출.';

grant execute on function public.ts_ensure_my_profile(text, text) to authenticated;

-- nickname은 auth.user_metadata.displayName으로 이동했으므로 profiles에 두지 않습니다.


-- =============================================================================
-- display_names — 서버별 유니크 닉네임
-- =============================================================================

-- ---------------------------------------------------------------------------
-- display_names (닉네임 유니크/조회용)
-- - 닉네임 원본은 Auth user metadata(displayName)가 소스이며,
--   DB에서는 유니크 강제/가벼운 공개 조회를 위해 별도 테이블로 관리합니다.
-- ---------------------------------------------------------------------------
create table if not exists public.display_names (
  account_id uuid primary key references auth.users (id) on delete cascade,
  user_id text not null,
  server_id uuid references public.game_servers (id) on delete restrict,
  display_name text not null,
  updated_at timestamptz not null default now()
);

alter table public.display_names add column if not exists account_id uuid;
alter table public.display_names add column if not exists user_id text;
alter table public.display_names add column if not exists server_id uuid;
alter table public.display_names add column if not exists display_name text;
alter table public.display_names add column if not exists updated_at timestamptz not null default now();

update public.display_names d
set server_id = coalesce(p.server_id, public.ts_default_server_id())
from public.user_profiles p
where p.account_id = d.account_id
  and d.server_id is null;

update public.display_names d
set server_id = public.ts_default_server_id()
where d.server_id is null;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'display_names'
      and column_name = 'server_id'
      and is_nullable = 'YES'
  ) then
    alter table public.display_names
      alter column server_id set not null;
  end if;
exception
  when others then
    raise notice 'display_names.server_id SET NOT NULL skipped: %', sqlerrm;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'display_names'
      and c.conname = 'display_names_server_id_fkey'
  ) then
    alter table public.display_names
      add constraint display_names_server_id_fkey
      foreign key (server_id) references public.game_servers (id) on delete restrict;
  end if;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'display_names'
      and column_name = 'user_id' and udt_name = 'uuid'
  ) then
    alter table public.display_names alter column user_id type text using user_id::text;
  end if;
end $$;

comment on table public.display_names is '닉네임 전역 유니크/조회용. 정본은 auth.user_metadata.displayName, 이 테이블은 그 미러(seeding 트리거 + displayname-set).';
comment on column public.display_names.account_id is 'auth.users.id (RLS: auth.uid()).';
comment on column public.display_names.user_id is '플레이어 안정 id (profiles.user_id와 동일 값).';
comment on column public.display_names.server_id is '표시 이름이 속한 서버 id.';
comment on column public.display_names.display_name is '표시용 닉네임(원문). 유니크 인덱스는 lower(trim(...)) 기준.';

create index if not exists display_names_user_id_idx on public.display_names (user_id);
create index if not exists display_names_server_id_idx on public.display_names (server_id);

alter table public.display_names enable row level security;

drop policy if exists "display_names_select_public" on public.display_names;
drop policy if exists "display_names_select_own" on public.display_names;
drop policy if exists "display_names_insert_own" on public.display_names;
drop policy if exists "display_names_update_own" on public.display_names;

-- 직접 REST 조회는 본인 행만. 남의 닉네임은 displayname-get(service_role)으로만 노출한다.
create policy "display_names_select_own"
on public.display_names for select
using (account_id = auth.uid());

create policy "display_names_insert_own"
on public.display_names for insert
with check (
  account_id is not null
  and account_id = auth.uid()
  and server_id is not null
  and server_id = public.auth_user_server_id()
);

create policy "display_names_update_own"
on public.display_names for update
using (account_id is not null and account_id = auth.uid())
with check (
  account_id = auth.uid()
  and server_id is not null
  and server_id = public.auth_user_server_id()
);

-- 남의 닉네임 조회(displayname-get)는 user_id 로 찾는다. 플레이어가 자기 줄의 user_id 를 남의 값으로 바꾸면
-- 그 사람 이름 대신 자기 닉네임이 나올 수 있어, 프로필이 있으면 늘 프로필의 값으로 덮는다.
create or replace function public.ts_display_names_force_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id text;
begin
  select p.user_id into v_user_id from public.user_profiles p where p.account_id = new.account_id limit 1;
  if v_user_id is not null then
    new.user_id := v_user_id;
  end if;
  return new;
end;
$$;

revoke all on function public.ts_display_names_force_owner() from public, anon, authenticated;

drop trigger if exists trg_display_names_force_owner on public.display_names;
create trigger trg_display_names_force_owner
before insert or update on public.display_names
for each row execute function public.ts_display_names_force_owner();

-- 닉네임 길이는 displayname-set 이 64자로 막지만, 표를 직접 쓰는 길도 있어 표에도 건다.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'display_names_display_name_len') then
    alter table public.display_names
      add constraint display_names_display_name_len check (char_length(display_name) <= 64);
  end if;
end $$;

-- 닉네임 전역 고유(서버 무관).
create unique index if not exists display_names_display_name_unique
on public.display_names (lower(trim(display_name)))
where trim(display_name) <> '';

-- INSERT/UPDATE 시 server_id가 NULL이면 현재 유저의 server_id로 자동 보완 (profiles 패턴과 동일).
create or replace function public.ts_display_names_coalesce_server_id()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.server_id is null then
    new.server_id := public.auth_user_server_id();
  end if;
  if new.server_id is null then
    new.server_id := public.ts_default_server_id();
  end if;
  return new;
end;
$$;

comment on function public.ts_display_names_coalesce_server_id() is
  'display_names INSERT/UPDATE 전 server_id NULL 보완. RLS WITH CHECK(server_id is not null) 와 호환.';

drop trigger if exists trg_display_names_coalesce_server_id on public.display_names;
create trigger trg_display_names_coalesce_server_id
before insert or update on public.display_names
for each row
execute function public.ts_display_names_coalesce_server_id();

grant select, insert, update on public.display_names to authenticated;

-- displayname-get·displayname-set Edge Function은 service_role(secret key)로 RLS를 우회해
-- 남의 닉네임까지 조회·설정한다. 플랫폼 기본 권한이 누락된 프로젝트에서도 동작하도록 명시적으로 부여한다.
grant select, insert, update on public.display_names to service_role;

-- user_profiles 생성 시 display_names 자동 seeding: user_metadata.displayName, 없으면 Player_<account8>.
-- 익명(metadata 빈 경우) metadata도 같은 값으로 채워 본인화면=조회=집계를 일치시킨다.
create or replace function public.ts_seed_display_name_for_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meta_name text;
  v_default   text;
  v_name      text;
begin
  if new.server_id is null then
    return new;
  end if;

  if exists (select 1 from public.display_names where account_id = new.account_id) then
    return new;
  end if;

  select nullif(trim(u.raw_user_meta_data->>'displayName'), '')
    into v_meta_name
  from auth.users u
  where u.id = new.account_id;

  v_default := 'Player_' || lower(left(replace(new.account_id::text, '-', ''), 8));
  v_name := coalesce(v_meta_name, v_default);

  -- 이름 충돌·금칙어(구글·애플 계정 이름에 섞인 경우) 시 account_id 기반 기본값으로 폴백
  if exists (
    select 1 from public.display_names d
    where lower(trim(d.display_name)) = lower(trim(v_name))
  ) or public.ts_display_name_forbidden(v_name) then
    v_name := v_default;
  end if;

  insert into public.display_names (account_id, user_id, server_id, display_name, updated_at)
  values (new.account_id, new.user_id, new.server_id, v_name, now())
  on conflict (account_id) do nothing;

  -- metadata가 비면(익명) 같은 값으로 채움
  if v_meta_name is null then
    update auth.users
       set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
           || jsonb_build_object('displayName', v_name, 'full_name', v_name, 'name', v_name)
     where id = new.account_id;
  end if;

  return new;
exception when others then
  -- seeding 실패가 프로필 생성 자체를 막지 않도록 방어
  raise warning 'ts_seed_display_name_for_profile failed for %: %', new.account_id, sqlerrm;
  return new;
end;
$$;

comment on function public.ts_seed_display_name_for_profile() is
  'user_profiles INSERT 시 display_names 자동 seeding. 정본=user_metadata.displayName, 없으면 Player_<account8>. 익명은 metadata도 채움(기존 보존). SECURITY DEFINER.';

drop trigger if exists trg_seed_display_name on public.user_profiles;
create trigger trg_seed_display_name
after insert on public.user_profiles
for each row execute function public.ts_seed_display_name_for_profile();

-- 기존 설치본 1회 백필(신규 설치는 트리거가 처리 → 불필요). 필요 시 주석 해제.
-- insert into public.display_names (account_id, user_id, server_id, display_name, updated_at)
-- select p.account_id, p.user_id, p.server_id,
--        case when exists (select 1 from public.display_names d2
--                          where lower(trim(d2.display_name)) = lower(trim(nm.intended)))
--             then nm.default_name else nm.intended end,
--        now()
-- from public.user_profiles p
-- join auth.users u on u.id = p.account_id
-- left join public.display_names d on d.account_id = p.account_id
-- cross join lateral (
--   select coalesce(nullif(trim(u.raw_user_meta_data->>'displayName'),''),
--                   'Player_' || lower(left(replace(p.account_id::text,'-',''),8))) as intended,
--          'Player_' || lower(left(replace(p.account_id::text,'-',''),8)) as default_name
-- ) nm
-- where p.server_id is not null and d.account_id is null
-- on conflict (account_id) do nothing;
--
-- update auth.users u
--    set raw_user_meta_data = coalesce(u.raw_user_meta_data,'{}'::jsonb)
--        || jsonb_build_object('displayName', d.display_name, 'full_name', d.display_name, 'name', d.display_name)
-- from public.display_names d
-- where d.account_id = u.id
--   and nullif(trim(u.raw_user_meta_data->>'displayName'),'') is null;

-- ---------------------------------------------------------------------------
-- 금칙어 — 채팅은 가려서 보내고, 닉네임은 거절한다
-- ---------------------------------------------------------------------------
-- kind = 'word' : 금칙어. 채팅에 들어 있으면 그 부분을 * 로 가리고, 닉네임에 들어 있으면 거절한다.
-- kind = 'name' : 금지 닉네임. 닉네임 전체가 이것과 같을 때만 거절한다("운영자"·"GM" 등).
-- 비교는 소문자로 바꾸고 공백·기호를 뺀 글자로 한다 — "시 발"·"시.발" 같은 우회를 잡는다.
-- 그래서 word 는 그 꼴로 정규화해 저장한다(ts_filter_normalize). 운영자가 콘솔에서 관리한다(16절 운영 기록에 남는다).
-- 이미 쓰고 있는 닉네임은 소급하지 않는다 — 새로 정하거나 바꿀 때만 본다. 운영자의 닉네임 변경은 검사하지 않는다.
create table if not exists public.banned_words (
  kind       text        not null check (kind in ('word', 'name')),
  word       text        not null check (word <> ''),
  created_at timestamptz not null default now(),
  created_by text,
  primary key (kind, word)
);

alter table public.banned_words enable row level security;
-- [의도적] 정책 없음 — 클라이언트는 목록을 읽지 못한다(우회 단어를 찾는 데 쓰인다). 검사는 아래 함수가 서버에서 한다.
revoke all on table public.banned_words from anon, authenticated;

comment on table public.banned_words is
  '금칙어(word)·금지 닉네임(name). word 는 ts_filter_normalize 를 거친 값으로 저장한다.';

create or replace function public.ts_filter_normalize(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(lower(coalesce(p_text, '')), '[[:space:][:punct:]]+', '', 'g');
$$;

-- 금칙어가 걸린 글자를 * 로 바꾼다. 공백·기호를 건너뛰고 찾으므로 "시 발" 은 "* *" 가 된다(공백은 남긴다).
create or replace function public.ts_mask_banned_words(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_chars text[];
  v_map   int[] := '{}';
  v_norm  text  := '';
  v_mask  boolean[];
  v_word  text;
  v_from  int;
  v_pos   int;
  n       int;
  i       int;
begin
  if p_text is null or p_text = '' then
    return p_text;
  end if;
  if not exists (select 1 from public.banned_words where kind = 'word') then
    return p_text;
  end if;

  v_chars := regexp_split_to_array(p_text, '');
  n := array_length(v_chars, 1);
  -- 공백·기호를 뺀 글자열과, 그 글자가 원문 몇 번째였는지를 함께 만든다.
  for i in 1 .. n loop
    if v_chars[i] !~ '^[[:space:][:punct:]]$' then
      v_norm := v_norm || lower(v_chars[i]);
      v_map  := v_map || i;
    end if;
  end loop;
  v_mask := array_fill(false, array[n]);

  for v_word in select b.word from public.banned_words b where b.kind = 'word' loop
    v_from := 1;
    loop
      v_pos := strpos(substr(v_norm, v_from), v_word);
      exit when v_pos = 0;
      v_pos := v_from + v_pos - 1;
      for i in v_map[v_pos] .. v_map[v_pos + char_length(v_word) - 1] loop
        v_mask[i] := true;
      end loop;
      v_from := v_pos + 1;
    end loop;
  end loop;

  if not (true = any (v_mask)) then
    return p_text;
  end if;
  for i in 1 .. n loop
    if v_mask[i] and v_chars[i] !~ '^[[:space:]]$' then
      v_chars[i] := '*';
    end if;
  end loop;
  return array_to_string(v_chars, '');
end;
$$;

create or replace function public.ts_display_name_forbidden(p_display_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.banned_words b
     where (b.kind = 'word' and strpos(public.ts_filter_normalize(p_display_name), b.word) > 0)
        or (b.kind = 'name' and b.word = public.ts_filter_normalize(p_display_name))
  );
$$;

comment on function public.ts_mask_banned_words(text) is '채팅 본문의 금칙어를 * 로 가린다. 채팅 발송 RPC 가 내부에서 부른다.';
comment on function public.ts_display_name_forbidden(text) is '닉네임이 금칙어를 포함하거나 금지 닉네임과 같은지.';

revoke all on function public.ts_filter_normalize(text)       from public, anon, authenticated;
revoke all on function public.ts_mask_banned_words(text)      from public, anon, authenticated;
revoke all on function public.ts_display_name_forbidden(text) from public, anon, authenticated;
-- 닉네임 금칙어 검사는 아래 표 트리거가 한다. displayname-set Edge Function 은 유저 토큰으로 저장하므로
-- 트리거에 걸린다 — 저장을 secret key 로 바꾸면 트리거가 통과시켜 검사가 빠지니 주의.
grant execute on function public.ts_display_name_forbidden(text) to service_role;

-- 닉네임 표에서 직접 막는다 — 유저는 RLS 로 display_names 에 직접 쓸 수 있어 Edge Function 검사만으로는 우회된다.
-- 유저 요청(JWT role authenticated·anon)일 때만 본다. 운영 콘솔(service_role)·SQL 편집기는 통과시킨다.
create or replace function public.ts_display_names_block_forbidden()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon')
     and (tg_op = 'INSERT' or new.display_name is distinct from old.display_name)
     and public.ts_display_name_forbidden(new.display_name) then
    raise exception 'display_name_forbidden';
  end if;
  return new;
end;
$$;

revoke all on function public.ts_display_names_block_forbidden() from public, anon, authenticated;

drop trigger if exists trg_display_names_block_forbidden on public.display_names;
create trigger trg_display_names_block_forbidden
  before insert or update of display_name on public.display_names
  for each row execute function public.ts_display_names_block_forbidden();

-- 운영 콘솔 전용 — 목록·추가·삭제
create or replace function public.ts_admin_banned_words_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', b.kind, 'word', b.word, 'created_at', b.created_at, 'created_by', b.created_by
         ) order by b.kind, b.word), '[]'::jsonb)
    from public.banned_words b;
$$;

-- 정규화해서 비는 값(공백·기호뿐)은 버린다. 이미 있는 단어는 건너뛴다. 새로 들어간 개수를 돌려준다.
create or replace function public.ts_admin_banned_words_add(p_kind text, p_words text[], p_by text default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if p_kind not in ('word', 'name') then
    raise exception 'banned_word_kind_invalid';
  end if;
  insert into public.banned_words (kind, word, created_by)
  select distinct p_kind, public.ts_filter_normalize(w), p_by
    from unnest(coalesce(p_words, '{}'::text[])) w
   where public.ts_filter_normalize(w) <> ''
  on conflict (kind, word) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.ts_admin_banned_words_delete(p_kind text, p_words text[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  delete from public.banned_words
   where kind = p_kind
     and word = any (coalesce(p_words, '{}'::text[]));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.ts_admin_banned_words_list()                  from public, anon, authenticated;
revoke all on function public.ts_admin_banned_words_add(text, text[], text) from public, anon, authenticated;
revoke all on function public.ts_admin_banned_words_delete(text, text[])    from public, anon, authenticated;
grant execute on function public.ts_admin_banned_words_list()                  to service_role;
grant execute on function public.ts_admin_banned_words_add(text, text[], text) to service_role;
grant execute on function public.ts_admin_banned_words_delete(text, text[])    to service_role;

-- 기본 금칙어 — 표가 비어 있을 때만 넣는다(운영자가 지운 단어가 이 파일을 다시 돌려도 되살아나지 않게).
-- 출처: LDNOOBW "List of Dirty, Naughty, Obscene, and Otherwise Bad Words" ko·en
--       https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words (CC BY 4.0)
-- 검사가 "공백·기호를 뺀 글자 안에 들어 있으면" 걸리므로, 멀쩡한 말을 가리는 단어는 뺐다
-- (예: ass→class, butt→button, raping→scraping, smut→"is mutual", 보지→"보지 마", 미친→"이미 친구", 염병→전염병,
-- hardcore·domination 같은 게임 용어). 영어는 37만 단어 사전과 흔한 단어 두세 개를 붙인 꼴로 대조해 걸렀다.
do $$
begin
  if not exists (select 1 from public.banned_words) then
    insert into public.banned_words (kind, word, created_by)
    select 'word', public.ts_filter_normalize(w), '기본 목록'
      from unnest(array[
    '2g1c', '2girls1cup', 'acrotomophilia', 'alabamahotpocket', 'alaskanpipeline', 'anilingus', 'apeshit', 'arsehole', 'asshole', 'assmunch',
    'autoerotic', 'babeland', 'babybatter', 'babyjuice', 'ballgag', 'ballgravy', 'ballkicking', 'balllicking', 'ballsack', 'ballsucking',
    'bangbros', 'bangbus', 'barelylegal', 'bastard', 'bastardo', 'bbw', 'bdsm', 'beaner', 'beaners', 'beastiality',
    'beavercleaver', 'beaverlips', 'bestiality', 'bigbreasts', 'bigknockers', 'bigtits', 'bimbos', 'bitch', 'bitches', 'blackcock',
    'blondeaction', 'blondeonblondeaction', 'blowjob', 'blowyourload', 'bluewaffle', 'blumpkin', 'bollocks', 'boner', 'boob', 'boobs',
    'bootycall', 'brownshowers', 'brunetteaction', 'bukkake', 'bulldyke', 'bulletvibe', 'bullshit', 'bunghole', 'busty', 'buttcheeks',
    'butthole', 'cameltoe', 'camgirl', 'camslut', 'camwhore', 'carpetmuncher', 'chocolaterosebuds', 'circlejerk', 'clevelandsteamer', 'clit',
    'clitoris', 'cloverclamps', 'clusterfuck','coprolagnia', 'coprophilia', 'cornhole', 'creampie', 'cumming', 'cumshot',
    'cumshots', 'cunnilingus', 'cunt', 'darkie', 'daterape', 'deepthroat', 'dendrophilia','dildo', 'dingleberries',
    'dingleberry', 'dirtypillows', 'dirtysanchez', 'doggiestyle', 'doggystyle', 'dogstyle', 'dolcett', 'dominatrix', 'dommes', 'donkeypunch',
    'doubledong', 'doublepenetration', 'dpaction', 'dryhump', 'dvda', 'eatmyass', 'ecchi', 'ejaculation','erotism',
    'faggot', 'felch', 'fellatio', 'feltch', 'femalesquirting', 'femdom', 'figging', 'fingerbang', 'fisting', 'footfetish',
    'footjob', 'frotting', 'fuck', 'fuckbuttons', 'fuckin', 'fucking', 'fucktards', 'fudgepacker', 'futanari', 'gangbang',
    'gaysex', 'giantcock', 'girlontop', 'girlsgonewild', 'goatcx', 'goatse', 'goddamn', 'gokkun', 'goldenshower', 'googirl',
    'goregasm', 'gspot','handjob', 'hentai', 'homoerotic', 'honkey', 'hotcarl', 'hugefat',
    'jackoff', 'jailbait', 'jerkoff', 'jigaboo', 'jiggaboo', 'jiggerboo', 'jizz', 'juggs', 'kike', 'kinbaku',
    'kinkster', 'knobbing', 'leatherrestraint', 'leatherstraightjacket', 'lemonparty', 'livesex', 'makemecome', 'malesquirting', 'masturbate', 'masturbating',
    'masturbation', 'milf', 'missionaryposition', 'motherfucker', 'moundofvenus', 'mrhands', 'muffdiver', 'muffdiving', 'nambla', 'nawashi',
    'neonazi', 'nigga', 'nigger', 'nignog', 'nimphomania', 'nipple', 'nipples', 'nsfw', 'nsfwimages', 'nude',
    'nudity', 'nutten', 'nympho', 'nymphomania', 'omorashi', 'onecuptwogirls', 'oneguyonejar', 'orgasm','paedophile',
    'panties', 'pedobear', 'pedophile', 'pegging', 'phonesex', 'pieceofshit', 'pissing', 'pisspig', 'pleasurechest', 'polesmoker',
    'ponyplay', 'poontang', 'poopchute', 'porn', 'porno', 'pornography', 'princealbertpiercing', 'pthc', 'pubes', 'punany',
    'pussy', 'queaf', 'queef','raghead', 'ragingboner','reversecowgirl', 'rimjob',
    'rosypalmandher5sisters', 'rustytrombone', 'schlong', 'sexcam', 'sexo', 'shavedbeaver', 'shavedpussy', 'shemale', 'shibari', 'shitblimp',
    'shitty','slanteye', 'slut','sodomize', 'sodomy', 'splooge', 'sploogemoose', 'spooge',
    'spreadlegs','strapon', 'stripclub', 'styledoggy', 'suicidegirls', 'swastika', 'teabagging', 'throating', 'thumbzilla',
    'titties', 'titty', 'tosser', 'towelhead', 'tranny', 'tribadism', 'tubgirl', 'tushy', 'twogirlsonecup', 'upskirt',
    'urethraplay', 'urophilia', 'vagina', 'venusmound', 'viagra', 'vibrator', 'violetwand', 'vorarephilia', 'voyeur', 'voyeurweb',
    'voyuer', 'vulva','wetback', 'wetdream', 'worldsex', 'wrinkledstarfish', 'xxx', 'yaoi', 'yellowshowers',
    'yiffy', 'zoophilia', '개새끼', '개자식', '개좆', '개차반', '계집년', '니기미', '딸딸이', '때씹',
    '또라이', '뙤놈', '로리타', '몰카', '미친새끼', '바바리맨', '병신', '빠구리', '사까시', '섹스',
    '스와핑', '쌍놈', '씨발', '씨발놈', '씨팔', '씹물', '씹빨', '씹새끼', '씹알', '씹창',
    '씹팔', '암캐', '야애니', '엄창', '옘병', '육갑', '은꼴', '잡년', '종간나', '좆',
    '좆만', '죽일년', '쥐좆', '직촬', '짱깨', '쪽바리', '창녀', '포르노', '화냥년', '후레아들',
    '희쭈그리'
      ]) as w
    on conflict (kind, word) do nothing;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- ts_is_display_name_available
-- RLS를 우회(SECURITY DEFINER)하여 닉네임 사용 가능 여부를 전역 기준으로 확인합니다.
-- display_names SELECT RLS 에 의존하지 않으므로 RLS 설정과 무관하게 정확한 결과를 반환합니다.
-- p_display_name  : 확인할 닉네임
-- p_ignore_account_id : 본인 이름 수정 시 자신의 account_id를 넘기면 중복에서 제외합니다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_is_display_name_available(
  p_display_name      text,
  p_ignore_account_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1
    from public.display_names
    where lower(trim(display_name)) = lower(trim(p_display_name))
      and trim(display_name) <> ''
      and (p_ignore_account_id is null or account_id <> p_ignore_account_id)
  );
$$;

comment on function public.ts_is_display_name_available(text, uuid) is
  '닉네임 사용 가능 여부(전역 고유). SECURITY DEFINER로 RLS 우회, 대소문자 무시 비교.';

grant execute on function public.ts_is_display_name_available(text, uuid) to authenticated;

-- ts_display_name_check — 'available' · 'taken' · 'forbidden'.
-- 금지 닉네임을 중복과 구분해 알려준다. SDK 의 닉네임 확인이 이것을 쓴다(옛 SDK 는 위 함수를 계속 쓴다).
create or replace function public.ts_display_name_check(
  p_display_name      text,
  p_ignore_account_id uuid default null
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
           when public.ts_display_name_forbidden(p_display_name) then 'forbidden'
           when public.ts_is_display_name_available(p_display_name, p_ignore_account_id) then 'available'
           else 'taken'
         end;
$$;

grant execute on function public.ts_display_name_check(text, uuid) to authenticated;


-- =============================================================================
-- user_sessions — 중복 로그인 감지
-- =============================================================================

-- ---------------------------------------------------------------------------
-- user_sessions (중복 로그인 감지 — 계정당 하나의 활성 세션 토큰)
-- SDK가 로그인 시 새 토큰을 upsert하고, 다른 기기에서 로그인하면 토큰이 바뀌어 이전 기기에서 감지합니다.
-- ---------------------------------------------------------------------------
create table if not exists public.user_sessions (
  account_id uuid primary key references auth.users (id) on delete cascade,
  server_id uuid references public.game_servers (id) on delete restrict,
  session_token uuid not null,
  updated_at timestamptz not null default now()
);

alter table public.user_sessions add column if not exists account_id uuid;
alter table public.user_sessions add column if not exists server_id uuid;
alter table public.user_sessions add column if not exists session_token uuid;
alter table public.user_sessions add column if not exists updated_at timestamptz not null default now();

update public.user_sessions s
set server_id = coalesce(p.server_id, public.ts_default_server_id())
from public.user_profiles p
where p.account_id = s.account_id
  and s.server_id is null;

update public.user_sessions s
set server_id = public.ts_default_server_id()
where s.server_id is null;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'user_sessions'
      and column_name = 'server_id'
      and is_nullable = 'YES'
  ) then
    alter table public.user_sessions
      alter column server_id set not null;
  end if;
exception
  when others then
    raise notice 'user_sessions.server_id SET NOT NULL skipped: %', sqlerrm;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'user_sessions'
      and c.conname = 'user_sessions_server_id_fkey'
  ) then
    alter table public.user_sessions
      add constraint user_sessions_server_id_fkey
      foreign key (server_id) references public.game_servers (id) on delete restrict;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'user_sessions'
      and c.conname = 'user_sessions_account_id_fkey'
  ) then
    alter table public.user_sessions
      add constraint user_sessions_account_id_fkey
      foreign key (account_id) references auth.users (id) on delete cascade;
  end if;
end $$;

comment on table public.user_sessions is '기기별 세션 식별. 최신 로그인이 이 행의 session_token을 덮어씀.';
comment on column public.user_sessions.server_id is '세션 토큰이 속한 서버 id.';
comment on column public.user_sessions.session_token is '클라이언트가 생성한 UUID. 다른 기기에서 로그인하면 값이 바뀜.';

alter table public.user_sessions enable row level security;

drop policy if exists "user_sessions_select_own" on public.user_sessions;
drop policy if exists "user_sessions_insert_own" on public.user_sessions;
drop policy if exists "user_sessions_update_own" on public.user_sessions;
drop policy if exists "user_sessions_delete_own" on public.user_sessions;

create policy "user_sessions_select_own"
on public.user_sessions for select
using (account_id = auth.uid());

create policy "user_sessions_insert_own"
on public.user_sessions for insert
with check (
  account_id = auth.uid()
  and server_id is not null
  and server_id = public.auth_user_server_id()
);

create policy "user_sessions_update_own"
on public.user_sessions for update
using (account_id = auth.uid())
with check (
  server_id is not null
  and server_id = public.auth_user_server_id()
);

create policy "user_sessions_delete_own"
on public.user_sessions for delete
using (account_id = auth.uid());

grant select, insert, update, delete on public.user_sessions to authenticated;

-- 동시접속자 집계용 생존 신호. SDK 의 접속 신호가 ts_session_heartbeat 로, 세이브 저장이 4절 ts_user_data_session_guard 로 찍는다.
alter table public.user_sessions add column if not exists last_seen_at      timestamptz;
alter table public.user_sessions add column if not exists heartbeat_seconds integer;
comment on column public.user_sessions.last_seen_at is '마지막 생존 신호 시각. 동시접속자 집계(ts_ccu_snapshot)가 본다.';
comment on column public.user_sessions.heartbeat_seconds is '그 기기의 생존 신호 주기(초). 게임마다 달라 접속 중 판정 창을 이것으로 잡는다.';
create index if not exists user_sessions_last_seen_at_idx on public.user_sessions (last_seen_at);
create index if not exists user_sessions_updated_at_idx on public.user_sessions (updated_at);

-- 접속 중 판정. 신호는 2분에 한 번만 기록되므로(아래 heartbeat) 기록은 최대 "2분 + 신호 주기" 묵어 있다.
-- 그보다 넉넉히, 최소 5분으로 잡는다 — 요청 하나가 늦는 일로 숫자가 출렁이지 않게. 대신 앱을 끈 사람은 2~5분 뒤에 빠진다.
-- 로그인 직후 첫 신호 전에는 로그인 때 찍힌 updated_at 을 쓴다.
-- 미래 시각은 버린다 — 아래 트리거 전에 기기 시계로 찍힌 옛 행이 앱을 꺼도 접속 중으로 남지 않게.
create or replace function public.ts_session_is_online(p_last_seen timestamptz, p_updated timestamptz, p_heartbeat integer)
returns boolean
language sql
stable
set search_path = public
as $$
  select greatest(case when p_last_seen <= now() + interval '1 minute' then p_last_seen end,
                  case when p_updated   <= now() + interval '1 minute' then p_updated end)
         >= now() - make_interval(secs => greatest(300, coalesce(p_heartbeat, 60) * 2 + 150));
$$;

-- 게임이 표에 직접 쓸 때(로그인 시 토큰 저장): 시각은 기기 시계가 아니라 서버 시각으로, 생존 신호 칸은 못 바꾼다.
-- 생존 신호는 ts_session_heartbeat(security definer — current_user 가 소유자)만 쓴다.
create or replace function public.ts_user_sessions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.updated_at := now();
    if tg_op = 'INSERT' then
      new.last_seen_at := null;
      new.heartbeat_seconds := null;
    else
      new.last_seen_at := old.last_seen_at;
      new.heartbeat_seconds := old.heartbeat_seconds;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.ts_user_sessions_guard() from public, anon, authenticated;

drop trigger if exists trg_user_sessions_guard on public.user_sessions;
create trigger trg_user_sessions_guard
before insert or update on public.user_sessions
for each row execute function public.ts_user_sessions_guard();
revoke all on function public.ts_session_is_online(timestamptz, timestamptz, integer) from public, anon, authenticated;

-- 일별 접속 기록 — 계정마다 하루(게임 시간대 날짜) 한 줄. 일일 사용자·복귀 유저·리텐션을 여기서 센다. 지우지 않는다.
-- 계정이 지워져도 기록은 남긴다(외래 키 없음) — 지난 리텐션 숫자가 탈퇴로 바뀌면 안 된다.
-- is_new: 그날 가입한 계정. is_comeback: 직전 14일 동안 한 번도 접속하지 않았다가 들어온 계정.
create table if not exists public.user_daily_activity (
  day         date        not null,
  account_id  uuid        not null,
  signup_day  date,
  is_new      boolean     not null default false,
  is_comeback boolean     not null default false,
  server_id   uuid,
  platform    text,
  first_at    timestamptz not null default now(),
  primary key (day, account_id)
);
create index if not exists user_daily_activity_account_idx on public.user_daily_activity (account_id, day desc);
create index if not exists user_daily_activity_signup_idx on public.user_daily_activity (signup_day) where is_new;
alter table public.user_daily_activity enable row level security;
-- [의도적] 정책 없음 — 운영 콘솔이 ts_admin_activity_stats 로만 읽는다.
revoke all on table public.user_daily_activity from anon, authenticated;

-- 가입 플랫폼(user_profiles.signup_platform)을 줄마다 같이 둔다 — 계정이 탈퇴로 지워져 프로필이 없어도 지난 통계를
-- 가입 플랫폼별로 나눠 볼 수 있게. 통계 › 접속의 "가입 플랫폼" 거르기가 이 칸을 본다.
alter table public.user_daily_activity add column if not exists signup_platform text;

-- 이 칸이 생기기 전 계정: 가입한 날의 접속 기록이 있으면 그날 플랫폼이 가입 플랫폼이다(정확함). 그래도 남는 계정은
-- 7절(결제 표가 생긴 뒤)에서 남은 흔적으로 추정해 채운다.
update public.user_profiles p
   set signup_platform = a.platform
  from (select distinct on (account_id) account_id, platform
          from public.user_daily_activity
         where is_new and platform is not null
         order by account_id, day) a
 where p.account_id = a.account_id and p.signup_platform is null;
update public.user_daily_activity a
   set signup_platform = p.signup_platform
  from public.user_profiles p
 where p.account_id = a.account_id and a.signup_platform is null and p.signup_platform is not null;

-- 오늘 첫 접속이면 한 줄 남긴다. 이미 있으면 아무것도 하지 않는다(로그인·접속 신호가 여러 번 불러도 하루 한 줄).
-- 직전 접속일은 이 표에서 찾고, 표에 기록이 없던 시절의 계정은 프로필의 마지막 활동 시각으로 대신한다
-- — 그래서 ts_after_sign_in 은 프로필을 갱신하기 전에 이것부터 부른다.
create or replace function public.ts_record_daily_activity(p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day     date := (now() at time zone public.ts_game_time_zone())::date;
  v_signup  date;
  v_prev    date;
  v_profile public.user_profiles%rowtype;
begin
  if p_account_id is null then return; end if;
  if exists (select 1 from public.user_daily_activity where day = v_day and account_id = p_account_id) then
    return;
  end if;

  select (u.created_at at time zone public.ts_game_time_zone())::date into v_signup from auth.users u where u.id = p_account_id;
  select * into v_profile from public.user_profiles p where p.account_id = p_account_id;
  select max(day) into v_prev from public.user_daily_activity where account_id = p_account_id and day < v_day;
  if v_prev is null and v_profile.last_activity_at is not null then
    v_prev := (v_profile.last_activity_at at time zone public.ts_game_time_zone())::date;
    -- 프로필 시각이 이미 오늘이면(오늘 저장이 먼저 있었으면) 그 전 접속일을 알 수 없다 — 복귀로 세지 않는다.
    if v_prev >= v_day then v_prev := null; end if;
  end if;

  insert into public.user_daily_activity (day, account_id, signup_day, is_new, is_comeback, server_id, platform, signup_platform)
  values (v_day, p_account_id, v_signup, v_signup = v_day,
          v_signup is distinct from v_day and v_prev is not null and v_prev <= v_day - 15,
          v_profile.server_id, nullif(v_profile.platform, ''), nullif(v_profile.signup_platform, ''))
  on conflict (day, account_id) do nothing;
end;
$$;

comment on function public.ts_record_daily_activity(uuid) is
  '그 계정의 오늘(게임 시간대 날짜) 첫 접속을 일별 접속 기록에 남긴다. 로그인(ts_after_sign_in)·접속 신호(ts_session_heartbeat)·세이브 저장(ts_user_data_session_guard)이 부른다.';
revoke all on function public.ts_record_daily_activity(uuid) from public, anon, authenticated;

-- 생존 신호 + 현재 세션 토큰 조회를 요청 하나로. 행이 없으면(로그아웃 직후 등) null.
-- 집계는 5분 단위라 매 신호마다 쓸 필요가 없다 — 2분이 지났을 때만 쓰고 나머지는 읽기만 한다(쓰기·트리거 부담을 줄인다).
-- 날짜가 바뀐 뒤 첫 기록이면 일별 접속도 남긴다 — 로그인 없이 자정을 넘겨 계속 켜 둔 사람을 다음 날 사용자로 센다.
create or replace function public.ts_session_heartbeat(p_interval_seconds integer)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_token    uuid;
  v_last     timestamptz;
  v_interval integer := least(600, greatest(5, coalesce(p_interval_seconds, 60)));
begin
  select session_token, last_seen_at into v_token, v_last from public.user_sessions where account_id = v_uid;
  if v_token is null then return null; end if;

  update public.user_sessions
     set last_seen_at = now(), heartbeat_seconds = v_interval
   where account_id = v_uid
     and (last_seen_at is null
          or last_seen_at < now() - interval '2 minutes'
          or heartbeat_seconds is distinct from v_interval);

  if v_last is null or (v_last at time zone public.ts_game_time_zone())::date < (now() at time zone public.ts_game_time_zone())::date then
    perform public.ts_record_daily_activity(v_uid);
  end if;

  return v_token;
end;
$$;

comment on function public.ts_session_heartbeat(integer) is
  '접속 중 신호를 남기고 이 계정의 현재 세션 토큰을 돌려준다(중복 로그인 확인 겸용). SDK 가 주기마다 부른다.';
revoke all on function public.ts_session_heartbeat(integer) from public, anon, authenticated;
grant execute on function public.ts_session_heartbeat(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 운영 계정 — 운영 콘솔 "설정 › 운영 계정". 운영자·테스터의 유저 ID 를 등록하고 계정마다 권한을 따로 켠다.
--   maintenance_bypass 점검 중에도 들어간다(10절 요청 앞 검사·ts_app_status)
--   version_bypass     최소 버전보다 낮은 앱으로도 들어간다(10절 요청 앞 검사·ts_app_status)
--   hide_from_stats    리더보드 순위(15절)와 통계·대시보드·동시접속자(9절·16절)에서 뺀다. 매출·사용량은 그대로 센다
--   config_preview     원격 설정의 운영 계정 값을 받는다(8절 ts_remote_config_get)
--   test_recipient     우편 시험 발송(대상 'operators', 12절)을 받는다
-- 유저 ID(user_profiles.user_id)로 잡아 계정 전환·재로그인에도 이어진다.
-- ---------------------------------------------------------------------------
create table if not exists public.operator_accounts (
  user_id            text        primary key,
  note               text        not null default '',
  maintenance_bypass boolean     not null default false,
  version_bypass     boolean     not null default false,
  hide_from_stats    boolean     not null default false,
  config_preview     boolean     not null default false,
  test_recipient     boolean     not null default false,
  created_at         timestamptz not null default now(),
  created_by         text,
  updated_at         timestamptz not null default now()
);
alter table public.operator_accounts enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.operator_accounts from anon, authenticated;

-- 이 계정이 그 권한을 가진 운영 계정인지. p_flag 는 위 칸 이름.
-- 유저 ID 는 프로필이 없어도 맞춰 본다 — 계정 번호 자체거나 연동된 구글·애플 계정 번호(ts_owned_user_id 와 같은 규칙).
-- 프로필은 로그인 후처리에서 생기는데, 점검·낮은 판이면 그 후처리가 막혀 새로 가입한 운영 계정이 영영 통과하지 못한다
-- (플레이어 전체 초기화 뒤 운영자가 점검 중 확인할 때).
create or replace function public.ts_operator_has(p_account uuid, p_flag text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_account is not null and exists (
    select 1 from public.operator_accounts o
     where case p_flag
             when 'maintenance_bypass' then o.maintenance_bypass
             when 'version_bypass'     then o.version_bypass
             when 'hide_from_stats'    then o.hide_from_stats
             when 'config_preview'     then o.config_preview
             when 'test_recipient'     then o.test_recipient
             else false end
       and (o.user_id = p_account::text
            or exists (select 1 from public.user_profiles p where p.account_id = p_account and p.user_id = o.user_id)
            or exists (select 1 from auth.identities i
                        where i.user_id = p_account and i.identity_data ->> 'sub' = o.user_id)));
$$;

-- 그 권한을 가진 운영 계정의 계정 번호 전부 — ts_operator_has 와 같은 규칙(계정 번호 자체·프로필 유저 ID·연동된 구글·애플
-- 계정 번호). 게스트 때 유저 ID 로 등록한 뒤 연동해 프로필 유저 ID 가 바뀌어도 이어진다. 지금 있는 계정만 — 계정을 바꾸기 전
-- 기록은 그대로 센다.
create or replace function public.ts_operator_account_ids(p_flag text)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with o as (
    select o.user_id from public.operator_accounts o
     where case p_flag
             when 'maintenance_bypass' then o.maintenance_bypass
             when 'version_bypass'     then o.version_bypass
             when 'hide_from_stats'    then o.hide_from_stats
             when 'config_preview'     then o.config_preview
             when 'test_recipient'     then o.test_recipient
             else false end
  )
  -- 리더보드 조회마다 불린다 — 계정 표를 훑지 않게 계정 번호 꼴은 그대로 돌려주고(없는 번호가 섞여도 in·not in 결과는 같다),
  -- 연동 계정은 provider_id 색인을 탄다(구글·애플은 provider_id 가 sub 와 같다).
  select o.user_id::uuid from o
   where o.user_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  union
  select p.account_id from o join public.user_profiles p on p.user_id = o.user_id where p.account_id is not null
  union
  select i.user_id from o join auth.identities i on i.provider_id = o.user_id and i.identity_data ->> 'sub' = o.user_id;
$$;

-- 통계·순위에서 뺄 계정(hide_from_stats).
create or replace function public.ts_stats_hidden_accounts()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select public.ts_operator_account_ids('hide_from_stats');
$$;

-- 앱 판 비교 — SDK AppVersion.IsLower 와 같은 규칙. 점으로 나눈 마디마다 앞쪽 숫자(9자리까지)만 읽고, 없는 마디는 0.
-- 어느 쪽이든 못 읽으면 false(막지 않는다).
create or replace function public.ts_version_lower(p_current text, p_min text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  a text[]; b text[];
  x bigint; y bigint;
  i int;
  m text;
begin
  if nullif(btrim(coalesce(p_current, '')), '') is null or nullif(btrim(coalesce(p_min, '')), '') is null then
    return false;
  end if;
  a := string_to_array(btrim(p_current), '.');
  b := string_to_array(btrim(p_min), '.');
  foreach m in array a || b loop
    if substring(m from '^[0-9]{1,9}') is null then return false; end if;
  end loop;
  for i in 1 .. greatest(array_length(a, 1), array_length(b, 1)) loop
    x := coalesce(substring(a[i] from '^[0-9]{1,9}')::bigint, 0);
    y := coalesce(substring(b[i] from '^[0-9]{1,9}')::bigint, 0);
    if x <> y then return x < y; end if;
  end loop;
  return false;
end;
$$;

comment on table public.operator_accounts is '운영 계정(콘솔 이름 「테스트 플레이어」)과 계정별 권한. 운영 콘솔 "설정 › 접속".';
comment on function public.ts_operator_has(uuid, text) is '이 계정이 그 권한(operator_accounts 의 칸 이름)을 가진 운영 계정인지.';
comment on function public.ts_operator_account_ids(text) is '그 권한을 가진 운영 계정의 계정 번호 전부(ts_operator_has 와 같은 규칙).';
comment on function public.ts_stats_hidden_accounts() is '통계·순위에서 뺄 운영 계정(hide_from_stats)의 account_id.';
comment on function public.ts_version_lower(text, text) is '앱 판이 최소 판보다 낮은지(SDK AppVersion.IsLower 와 같은 규칙). 못 읽으면 false.';
revoke all on function public.ts_operator_has(uuid, text)    from public, anon, authenticated;
revoke all on function public.ts_operator_account_ids(text)  from public, anon, authenticated;
revoke all on function public.ts_stats_hidden_accounts()     from public, anon, authenticated;
revoke all on function public.ts_version_lower(text, text)   from public, anon, authenticated;

notify pgrst, 'reload schema';


-- #############################################################################
-- 03. 익명 계정 복구
-- #############################################################################

-- 기기 지문을 이용해 익명 계정의 refresh_token을 저장·복원합니다.
-- 앱 재설치 후에도 같은 기기라면 이전 익명 계정으로 자동 복구됩니다.
--
-- =============================================================================
-- 익명 로그인 복구 — anonymous_recovery_tokens + RPC + auth 트리거
-- 선행: 01_servers.sql, 02_profiles.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- anonymous_recovery_tokens (device-only best-effort 익명 복구)
-- 앱 재설치/로그아웃으로 로컬 refresh_token이 사라진 경우를 대비해
-- 디바이스 지문 해시 기준으로 refresh_token을 보관합니다.
-- ---------------------------------------------------------------------------
create table if not exists public.anonymous_recovery_tokens (
  fingerprint_hash text not null,
  server_id uuid not null references public.game_servers (id) on delete restrict,
  refresh_token text not null,
  account_id uuid null references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (fingerprint_hash, server_id)
);

alter table public.anonymous_recovery_tokens add column if not exists fingerprint_hash text;
alter table public.anonymous_recovery_tokens add column if not exists server_id uuid;
alter table public.anonymous_recovery_tokens add column if not exists refresh_token text;
alter table public.anonymous_recovery_tokens add column if not exists account_id uuid;
alter table public.anonymous_recovery_tokens add column if not exists updated_at timestamptz not null default now();

update public.anonymous_recovery_tokens t
set server_id = coalesce(p.server_id, public.ts_default_server_id())
from public.user_profiles p
where p.account_id = t.account_id
  and t.server_id is null;

update public.anonymous_recovery_tokens t
set server_id = public.ts_default_server_id()
where t.server_id is null;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'anonymous_recovery_tokens'
      and column_name = 'server_id'
      and is_nullable = 'YES'
  ) then
    alter table public.anonymous_recovery_tokens
      alter column server_id set not null;
  end if;
exception
  when others then
    raise notice 'anonymous_recovery_tokens.server_id SET NOT NULL skipped: %', sqlerrm;
end $$;

-- server_id FK 는 위 create table 인라인 정의라 기존 DB에는 붙지 않는다. 여기서 보강한다.
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'anonymous_recovery_tokens'
      and c.conname = 'anonymous_recovery_tokens_server_id_fkey'
  ) then
    alter table public.anonymous_recovery_tokens
      add constraint anonymous_recovery_tokens_server_id_fkey
      foreign key (server_id) references public.game_servers (id) on delete restrict;
  end if;
end $$;

do $$
begin
  if exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'anonymous_recovery_tokens'
      and c.contype = 'p'
      and c.conname <> 'anonymous_recovery_tokens_pkey'
  ) then
    -- no-op: custom PK name 환경은 건드리지 않습니다.
    null;
  end if;
end $$;

do $$
begin
  if exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'anonymous_recovery_tokens'
      and c.contype = 'p'
      and pg_get_constraintdef(c.oid) not ilike '%(fingerprint_hash, server_id)%'
  ) then
    alter table public.anonymous_recovery_tokens
      drop constraint if exists anonymous_recovery_tokens_pkey;
  end if;

  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'anonymous_recovery_tokens'
      and c.contype = 'p'
      and pg_get_constraintdef(c.oid) ilike '%(fingerprint_hash, server_id)%'
  ) then
    alter table public.anonymous_recovery_tokens
      add constraint anonymous_recovery_tokens_pkey primary key (fingerprint_hash, server_id);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'anonymous_recovery_tokens'
      and c.conname = 'anonymous_recovery_tokens_account_id_fkey'
  ) then
    alter table public.anonymous_recovery_tokens
      add constraint anonymous_recovery_tokens_account_id_fkey
      foreign key (account_id) references auth.users (id) on delete set null;
  end if;
end $$;

comment on table public.anonymous_recovery_tokens is
  'device-only 익명 복구용 refresh_token 저장소(best-effort). 탈퇴 요청(ts_request_withdrawal→ts_delete_my_anon_recovery_tokens), auth.users 삭제/익명해제, auth.identities에 비익명 provider 추가 시 해당 account 행 자동 삭제.';
comment on column public.anonymous_recovery_tokens.fingerprint_hash is '클라이언트가 만든 SHA-256 해시 지문.';
comment on column public.anonymous_recovery_tokens.server_id is '복구 토큰이 속한 서버 id.';
comment on column public.anonymous_recovery_tokens.refresh_token is '복구용 refresh_token.';

create index if not exists anonymous_recovery_tokens_account_id_idx
on public.anonymous_recovery_tokens (account_id)
where account_id is not null;

create index if not exists anonymous_recovery_tokens_server_id_idx
on public.anonymous_recovery_tokens (server_id);

alter table public.anonymous_recovery_tokens enable row level security;

-- 정책은 두지 않고 RPC(SECURITY DEFINER)로만 접근합니다.

-- p_server_code 추가 이전 구버전 오버로드 제거 (PostgREST 404 방지)
drop function if exists public.ts_anon_recovery_get_refresh_token(text);
drop function if exists public.ts_anon_recovery_upsert_refresh_token(text, text, uuid);
drop function if exists public.ts_anon_recovery_delete_by_fingerprint(text);

create or replace function public.ts_anon_recovery_get_refresh_token(
  p_fingerprint_hash text,
  p_server_code text default null
)
returns table(refresh_token text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_fingerprint_hash is null or length(trim(p_fingerprint_hash)) = 0 then
    return;
  end if;

  return query
  with target_server as (
    select gs.id
    from public.game_servers gs
    where
      case
        when p_server_code is null or length(trim(p_server_code)) = 0 then gs.id = public.ts_default_server_id()
        else gs.server_code = trim(p_server_code)
      end
    limit 1
  )
  select t.refresh_token
  from public.anonymous_recovery_tokens t
  join target_server s on s.id = t.server_id
  where t.fingerprint_hash = trim(p_fingerprint_hash)
  limit 1;
end;
$$;

create or replace function public.ts_anon_recovery_upsert_refresh_token(
  p_fingerprint_hash text,
  p_refresh_token text,
  p_account_id uuid default null,
  p_server_code text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_server_id uuid;
begin
  if p_fingerprint_hash is null or length(trim(p_fingerprint_hash)) = 0 then
    return;
  end if;

  if p_refresh_token is null or length(trim(p_refresh_token)) = 0 then
    return;
  end if;

  if p_account_id is not null then
    select p.server_id into v_server_id
    from public.user_profiles p
    where p.account_id = p_account_id
    limit 1;
  end if;

  if v_server_id is null and p_server_code is not null and length(trim(p_server_code)) > 0 then
    select gs.id into v_server_id
    from public.game_servers gs
    where gs.server_code = trim(p_server_code)
    limit 1;
  end if;

  if v_server_id is null then
    v_server_id := public.ts_default_server_id();
  end if;

  insert into public.anonymous_recovery_tokens (fingerprint_hash, server_id, refresh_token, account_id, updated_at)
  values (trim(p_fingerprint_hash), v_server_id, trim(p_refresh_token), p_account_id, now())
  on conflict (fingerprint_hash, server_id)
  do update set
    refresh_token = excluded.refresh_token,
    account_id = excluded.account_id,
    updated_at = now();
end;
$$;

create or replace function public.ts_anon_recovery_delete_by_fingerprint(
  p_fingerprint_hash text,
  p_server_code text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_server_id uuid;
begin
  if p_fingerprint_hash is null or length(trim(p_fingerprint_hash)) = 0 then
    return;
  end if;

  if p_server_code is not null and length(trim(p_server_code)) > 0 then
    select gs.id into v_server_id
    from public.game_servers gs
    where gs.server_code = trim(p_server_code)
    limit 1;
  else
    v_server_id := public.ts_default_server_id();
  end if;

  if v_server_id is null then
    return;
  end if;

  delete from public.anonymous_recovery_tokens
  where fingerprint_hash = trim(p_fingerprint_hash)
    and server_id = v_server_id;
end;
$$;

-- SDK 는 세 함수를 로그인 표 없이(anon) 부른다 — 재설치로 세션이 없는 기기에서 쓰는 것이 목적이라서다.
-- 그래서 지문(기기 ID 해시)이 곧 열쇠다. 기기 ID 는 그 게임(같은 서명 키의 앱)만 읽으므로 막을 수 있는 건 그 값이 밖으로 새는 경우뿐이다.
grant execute on function public.ts_anon_recovery_get_refresh_token(text, text) to anon, authenticated;
grant execute on function public.ts_anon_recovery_upsert_refresh_token(text, text, uuid, text) to anon, authenticated;
grant execute on function public.ts_anon_recovery_delete_by_fingerprint(text, text) to anon, authenticated;

-- 본인 account_id(auth.uid())에 매달린 익명 복구 행만 삭제. 탈퇴 RPC(ts_request_withdrawal) 등에서 호출.
create or replace function public.ts_delete_my_anon_recovery_tokens()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := auth.uid();
begin
  if v_id is null then
    return;
  end if;

  delete from public.anonymous_recovery_tokens
  where account_id = v_id;
end;
$$;

comment on function public.ts_delete_my_anon_recovery_tokens() is
  '현재 JWT 사용자에 대한 anonymous_recovery_tokens 행 삭제(로그아웃 정리·탈퇴 요청 등).';

grant execute on function public.ts_delete_my_anon_recovery_tokens() to authenticated;

-- 트리거 전용: 임의 account_id(검증은 호출부). PostgREST에 노출하지 않음.
create or replace function public._ts_delete_anon_recovery_tokens_by_account_id(p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_account_id is null then
    return;
  end if;

  delete from public.anonymous_recovery_tokens
  where account_id = p_account_id;
end;
$$;

revoke all on function public._ts_delete_anon_recovery_tokens_by_account_id(uuid) from public;
revoke all on function public._ts_delete_anon_recovery_tokens_by_account_id(uuid) from anon, authenticated;

-- auth.users: 익명→소셜 등 연동 시 is_anonymous true→false, 또는 계정 하드 삭제 시 복구 토큰 제거
create or replace function public.ts_auth_users_anon_recovery_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public._ts_delete_anon_recovery_tokens_by_account_id(old.id);
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if coalesce(old.is_anonymous, false) = true
      and coalesce(new.is_anonymous, false) = false then
      perform public._ts_delete_anon_recovery_tokens_by_account_id(new.id);
    end if;
    return new;
  end if;

  return new;
end;
$$;

do $$
begin
  if exists (
    select 1
    from information_schema.columns c
    where c.table_schema = 'auth'
      and c.table_name = 'users'
      and c.column_name = 'is_anonymous'
  ) then
    drop trigger if exists trg_auth_users_anon_recovery_cleanup_u on auth.users;
    create trigger trg_auth_users_anon_recovery_cleanup_u
      after update of is_anonymous on auth.users
      for each row
      execute function public.ts_auth_users_anon_recovery_cleanup();
  end if;
exception
  when others then
    raise notice 'trg_auth_users_anon_recovery_cleanup_u: skipped — %', sqlerrm;
end $$;

do $$
begin
  drop trigger if exists trg_auth_users_anon_recovery_cleanup_d on auth.users;
  create trigger trg_auth_users_anon_recovery_cleanup_d
    after delete on auth.users
    for each row
    execute function public.ts_auth_users_anon_recovery_cleanup();
exception
  when others then
    raise notice 'trg_auth_users_anon_recovery_cleanup_d: skipped — %', sqlerrm;
end $$;

-- 익명 계정에 Google 등 두 번째 identity 가 붙을 때(INSERT)에도 정리. is_anonymous 갱신 타이밍과 무관하게 동작.
create or replace function public.ts_auth_identities_anon_recovery_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.user_id is not null then
    perform public._ts_delete_anon_recovery_tokens_by_account_id(new.user_id);
  end if;
  return new;
end;
$$;

do $$
begin
  if exists (
    select 1
    from information_schema.tables t
    where t.table_schema = 'auth'
      and t.table_name = 'identities'
  )
  and exists (
    select 1
    from information_schema.columns c
    where c.table_schema = 'auth'
      and c.table_name = 'identities'
      and c.column_name = 'provider'
  )
  and exists (
    select 1
    from information_schema.columns c
    where c.table_schema = 'auth'
      and c.table_name = 'identities'
      and c.column_name = 'user_id'
  ) then
    drop trigger if exists trg_auth_identities_anon_recovery_cleanup on auth.identities;
    create trigger trg_auth_identities_anon_recovery_cleanup
      after insert on auth.identities
      for each row
      when (new.provider is distinct from 'anonymous')
      execute function public.ts_auth_identities_anon_recovery_cleanup();
  end if;
exception
  when others then
    raise notice 'trg_auth_identities_anon_recovery_cleanup: skipped — %', sqlerrm;
end $$;


-- #############################################################################
-- 04. 유저 데이터 저장
-- #############################################################################

-- 유저 세이브 공통 인프라, user_data 테이블, 선택적 필드 보호를 제공합니다.
-- ts_ensure_my_row RPC로 로그인 유저의 행 존재를 보장하고,
-- admin_add_user_data_column RPC로 컬럼을 무중단 추가합니다.
--
-- =============================================================================
-- 유저 세이브 — 공통 인프라 + user_data 테이블 + 필드 보호
-- 선행: 02_profiles.sql (user_profiles, auth_user_server_id, ts_default_server_id)
-- =============================================================================


-- =============================================================================
-- 공통 인프라 — 트리거 함수 + ts_ensure_my_row
-- =============================================================================

-- ---------------------------------------------------------------------------
-- set_updated_at — updated_at 자동 갱신 트리거 함수
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  'BEFORE UPDATE 트리거: new.updated_at을 now()로 갱신합니다.';

-- ---------------------------------------------------------------------------
-- ts_update_last_activity_at — user_data UPDATE 시 profiles.last_activity_at 갱신
-- ---------------------------------------------------------------------------
create or replace function public.ts_update_last_activity_at()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  update public.user_profiles
  set last_activity_at = now()
  where account_id = auth.uid();
  return new;
end;
$$;

comment on function public.ts_update_last_activity_at() is
  'user_data 테이블 UPDATE 시 user_profiles.last_activity_at을 갱신합니다.';

-- ---------------------------------------------------------------------------
-- ts_user_data_session_guard — 다른 기기에서 로그인된 기기의 저장을 거절
-- ---------------------------------------------------------------------------
-- SDK 는 저장(PATCH·ts_ensure_my_row)에 이 기기의 세션 토큰을 x-session-token 머리글로 싣는다.
-- user_sessions 의 토큰과 다르면 'duplicate_login_detected' 로 거절하고, SDK 는 이 글을 중복 로그인으로 처리한다.
-- 저장마다 user_sessions 를 따로 읽던 확인 요청이 전체 요청의 4할이었다(데빌 슬레이어 2026-11-17~19).
-- 머리글이 없으면(옛 빌드·운영 콘솔·서버 함수) 지금처럼 통과하고, 서버 토큰이 비어 있어도 통과한다.
-- 토큰이 맞으면 접속 신호(2절 ts_session_heartbeat)가 하던 기록도 대신 남기고, SDK 는 저장이 성공하면 신호를 미룬다 —
-- 저장이 이어지는 동안에는 신호가 나가지 않는다. 기록은 신호와 같게 2분에 한 번, 주기는 SDK 신호 주기(60초)로 적는다.
-- 기록이 실패해도 저장은 막지 않는다.
-- 새 저장 표를 만들면 이 트리거도 함께 건다.
create or replace function public.ts_user_data_session_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sent text;
  v_server text;
  v_last timestamptz;
begin
  begin
    v_sent := nullif(btrim(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-session-token'), '');
  exception when others then
    v_sent := null;
  end;

  if v_sent is null or new.account_id is null then
    return new;
  end if;

  select s.session_token::text, s.last_seen_at into v_server, v_last
  from public.user_sessions s
  where s.account_id = new.account_id;

  if v_server is null then
    return new;
  end if;

  if v_server <> lower(v_sent) then
    raise exception 'duplicate_login_detected';
  end if;

  begin
    update public.user_sessions
       set last_seen_at = now(), heartbeat_seconds = 60
     where account_id = new.account_id
       and (last_seen_at is null
            or last_seen_at < now() - interval '2 minutes'
            or heartbeat_seconds is distinct from 60);

    if v_last is null or (v_last at time zone public.ts_game_time_zone())::date < (now() at time zone public.ts_game_time_zone())::date then
      perform public.ts_record_daily_activity(new.account_id);
    end if;
  exception when others then
    null;
  end;

  return new;
end;
$$;

comment on function public.ts_user_data_session_guard() is
  'user_data 저장 전 트리거: 요청의 x-session-token 이 user_sessions 토큰과 다르면 duplicate_login_detected 로 거절합니다.';

revoke all on function public.ts_user_data_session_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_ensure_my_row — 유저 세이브 행 보장 RPC
-- ---------------------------------------------------------------------------
-- 지정 테이블에 본인 행이 없으면 INSERT, 있으면 user_id·updated_at만 갱신합니다.
-- p_table 식별자는 format('%I') 로 이스케이프되어 SQL 인젝션을 차단합니다.
-- 대상 테이블은 반드시 (user_id, account_id, server_id, updated_at) 컬럼과
-- account_id unique 제약을 가져야 합니다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_ensure_my_row(
  p_table text,
  p_user_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_stable text;
  v_server_id uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if p_table is null or trim(p_table) = '' then
    raise exception 'table_name_empty';
  end if;

  v_stable := public.ts_owned_user_id(p_user_id);
  v_server_id := public.ts_default_server_id();

  -- %I 로 식별자 이스케이프 → SQL 인젝션 안전. 테이블 부재 시 Postgres 런타임 오류 반환.
  execute format(
    'insert into public.%I (user_id, account_id, server_id, updated_at)
     values ($1, $2, $3, now())
     on conflict (account_id) do update set
       user_id = excluded.user_id,
       updated_at = excluded.updated_at',
    trim(p_table)
  ) using v_stable, v_uid, v_server_id;
end;
$$;

comment on function public.ts_ensure_my_row(text, text) is
  'user_data 테이블에 본인 행 보장(upsert). p_table: 대상 테이블명, p_user_id: 플레이어 고유 id.';

grant execute on function public.ts_ensure_my_row(text, text) to authenticated;


-- =============================================================================
-- user_data — 표준 유저 세이브 테이블 (단일 테이블 방식)
-- =============================================================================
-- 모든 게임 세이브 데이터를 하나의 테이블에 저장합니다.
-- 새 컬럼은 admin_add_user_data_column RPC로 추가합니다.
-- [append-only 정책] 컬럼 삭제·이름 변경은 금지합니다.

create table if not exists public.user_data (
  id         uuid        primary key default gen_random_uuid(),
  user_id    text        not null,
  account_id uuid        not null unique references auth.users(id) on delete cascade,
  server_id  uuid        not null references public.game_servers(id),
  updated_at timestamptz not null default now()

  -- ─── 게임 데이터 컬럼 ─────────────────────────────────────────────────────
  -- 게임마다 운영 콘솔 「데이터 필드」에서 더한다. 설치 때는 하나도 만들지 않는다.
);

comment on table public.user_data is
  '표준 유저 세이브 테이블. 모든 게임 데이터를 단일 테이블에 저장. Append-only 정책.';

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.user_data enable row level security;

drop policy if exists select_own_authenticated on public.user_data;
create policy select_own_authenticated on public.user_data
  for select to authenticated using (account_id = auth.uid());

drop policy if exists insert_own_authenticated on public.user_data;
create policy insert_own_authenticated on public.user_data
  for insert to authenticated with check (account_id = auth.uid());

drop policy if exists update_own_authenticated on public.user_data;
create policy update_own_authenticated on public.user_data
  for update to authenticated
  using  (account_id = auth.uid())
  with check (account_id = auth.uid());

drop policy if exists delete_own_authenticated on public.user_data;
create policy delete_own_authenticated on public.user_data
  for delete to authenticated using (account_id = auth.uid());

grant select, insert, update, delete on public.user_data to authenticated;

-- ---------------------------------------------------------------------------
-- 트리거
-- ---------------------------------------------------------------------------
drop trigger if exists set_updated_at on public.user_data;
create trigger set_updated_at
  before update on public.user_data
  for each row execute function public.set_updated_at();

drop trigger if exists update_last_activity_at on public.user_data;
create trigger update_last_activity_at
  after update on public.user_data
  for each row execute function public.ts_update_last_activity_at();

drop trigger if exists session_guard on public.user_data;
create trigger session_guard
  before insert or update on public.user_data
  for each row execute function public.ts_user_data_session_guard();

-- ---------------------------------------------------------------------------
-- ts_schema_type_ok · ts_schema_default_ok — 필드 추가·수정이 DB 명령에 그대로 붙이는 칸 종류·기본값 검사
-- ---------------------------------------------------------------------------
-- 칸 종류와 기본값은 식별자로 감쌀 수 없어 문장에 그대로 들어간다. 여기서 거르지 않으면 콘솔 요청을 직접 보내는
-- 운영자가 기본값 자리에 함수 호출(비밀값 읽기 등)이나 다른 명령을 끼워 넣을 수 있다.
-- 받는 꼴은 콘솔 화면이 보내는 값과, 되돌리기가 그대로 넘기는 DB 의 기존 기본값 꼴뿐이다.
create or replace function public.ts_schema_type_ok(p_type text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select lower(btrim(coalesce(p_type, ''))) = any (array[
    'text', 'varchar', 'character varying',
    'int2', 'smallint', 'int4', 'int', 'integer', 'int8', 'bigint',
    'float4', 'real', 'float8', 'double precision', 'numeric',
    'bool', 'boolean',
    'timestamptz', 'timestamp with time zone', 'timestamp', 'timestamp without time zone',
    'date', 'time', 'time without time zone',
    'jsonb', 'json'])
$$;

-- 숫자 · (음수) · 참거짓 · now()·current_date 같은 시각 · 따옴표 글자, 그 뒤에 형 변환(::타입) 하나만.
-- 형 변환 뒤는 타입 이름 목록으로만 받는다 — 아무 낱말이나 받으면 'x'::text references … on delete cascade 처럼
-- 제약을 덧붙일 수 있다.
create or replace function public.ts_schema_default_ok(p_default text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_default is null
      or btrim(p_default) = ''
      or p_default ~* '^\s*(-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?|\(-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?\)|true|false|null|now\(\)|current_date|current_timestamp|gen_random_uuid\(\)|''([^'']|'''')*'')(::(text|varchar|character varying|int2|smallint|int4|int|integer|int8|bigint|float4|real|float8|double precision|numeric|bool|boolean|timestamptz|timestamp with time zone|timestamp without time zone|timestamp|date|time without time zone|time|jsonb|json|uuid)(\[\])?)?\s*$'
$$;

revoke all on function public.ts_schema_type_ok(text)    from public, anon, authenticated;
revoke all on function public.ts_schema_default_ok(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 리스트·딕셔너리 데이터 필드의 타입 — 칸 설명(comment) 첫 줄 "@type AutoDict<K, V>"
-- ---------------------------------------------------------------------------
-- DB 칸은 jsonb 하나라 서버는 그 안에 무엇이 드는지 모른다. 운영 콘솔이 필드를 만들 때 고른 타입을 칸 설명에 적어 두면
-- 클래스 생성기(테이블 구조의 칸 설명으로 받음)와 우편 지급 판정(ts_mail_collection_kind)이 같은 값을 읽는다.
-- 받는 꼴은 AutoList<T> · AutoList2D<T> · AutoDict<K, V> · AutoDict2D<K1, K2, V> 이고, T·K·V 는 C# 타입 이름
-- (네임스페이스 포함, 제네릭 없음)이다. 생성 코드에 그대로 들어가므로 이 꼴 밖은 받지 않는다.
create or replace function public.ts_schema_field_type_norm(p_type text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v  text := regexp_replace(coalesce(p_type, ''), '\s+', '', 'g');
  id text := '[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*';
  m  text[];
begin
  if v = '' or length(v) > 300 then
    return null;
  end if;
  m := regexp_match(v, '^(AutoList|AutoList2D)<(' || id || ')>$');
  if m is not null then
    return m[1] || '<' || m[2] || '>';
  end if;
  m := regexp_match(v, '^AutoDict<(' || id || '),(' || id || ')>$');
  if m is not null then
    return 'AutoDict<' || m[1] || ', ' || m[2] || '>';
  end if;
  m := regexp_match(v, '^AutoDict2D<(' || id || '),(' || id || '),(' || id || ')>$');
  if m is not null then
    return 'AutoDict2D<' || m[1] || ', ' || m[2] || ', ' || m[3] || '>';
  end if;
  return null;
end;
$$;

create or replace function public.ts_user_data_field_type(p_col text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select substring(col_description(a.attrelid, a.attnum) from '^@type ([^\n]+)')
    from pg_attribute a
   where a.attrelid = 'public.user_data'::regclass and a.attname = p_col
     and a.attnum > 0 and not a.attisdropped;
$$;

-- 타입을 적거나(p_field_type) 지운다(null·빈 값). 칸 설명의 나머지 줄은 그대로 둔다.
create or replace function public.admin_set_user_data_field_type(p_colname text, p_field_type text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'
as $$
declare
  v_type    text := nullif(btrim(coalesce(p_field_type, '')), '');
  v_norm    text;
  v_typid   oid;
  v_attnum  int;
  v_rest    text;
  v_comment text;
begin
  -- 칸 설명은 타입 줄과 필드 설명이 나눠 쓴다. 읽고 다시 쓰는 사이 다른 쪽이 끼면 그 줄이 사라지므로 칸마다 줄을 세운다
  -- (ts_admin_user_data_set_description 과 같은 열쇠).
  perform pg_advisory_xact_lock(hashtext('ts_user_data_comment:' || coalesce(p_colname, '')));
  select a.atttypid, a.attnum into v_typid, v_attnum
    from pg_attribute a
   where a.attrelid = 'public.user_data'::regclass and a.attname = p_colname
     and a.attnum > 0 and not a.attisdropped;
  if v_attnum is null then
    raise exception 'Column does not exist: %', p_colname;
  end if;
  if v_type is not null then
    v_norm := public.ts_schema_field_type_norm(v_type);
    if v_norm is null then
      raise exception 'field_collection_type_invalid: %', v_type;
    end if;
    -- 지급·판정 함수가 jsonb 칸만 보므로 json 칸에는 적지 않는다(적으면 타입은 보이는데 지급은 늘 실패한다).
    if v_typid <> 'jsonb'::regtype then
      raise exception 'field_collection_type_needs_json: %', p_colname;
    end if;
  end if;

  v_rest := regexp_replace(coalesce(col_description('public.user_data'::regclass, v_attnum), ''), '^@type [^\n]*\n?', '');
  v_comment := nullif(concat_ws(E'\n', case when v_norm is not null then '@type ' || v_norm end, nullif(v_rest, '')), '');
  execute format('comment on column public.user_data.%I is %L', p_colname, v_comment);
end;
$$;

comment on function public.admin_set_user_data_field_type(text, text) is
  '리스트·딕셔너리 데이터 필드의 타입을 칸 설명 첫 줄(@type …)에 적거나 지운다. 운영 콘솔 필드 추가·수정 게시 전용.';

-- 필드 설명 — 칸 설명에서 타입 줄(@type …)을 뺀 나머지. 운영 콘솔 "데이터 필드"에서 적고, 클래스 생성기가 필드 주석으로 넣는다.
create or replace function public.ts_user_data_field_description(p_col text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(btrim(regexp_replace(coalesce(col_description(a.attrelid, a.attnum), ''), '^@type [^\n]*\n?', '')), '')
    from pg_attribute a
   where a.attrelid = 'public.user_data'::regclass and a.attname = p_col
     and a.attnum > 0 and not a.attisdropped;
$$;

-- 필드 설명을 적거나(p_description) 지운다(null·빈 값). 게임 동작과 무관해 게시 단계 없이 바로 바뀐다. 타입 줄은 그대로 둔다.
-- 생성 코드의 한 줄 주석으로 들어가므로 한 줄·200자까지, 타입 줄로 읽힐 '@type ' 시작은 받지 않는다.
create or replace function public.ts_admin_user_data_set_description(p_colname text, p_description text, p_by text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'
as $$
declare
  v_desc   text := nullif(btrim(coalesce(p_description, '')), '');
  v_attnum int;
  v_type   text;
begin
  if p_colname in ('id', 'account_id', 'user_id', 'server_id', 'updated_at') then
    raise exception 'field_name_reserved: %', p_colname;
  end if;
  select a.attnum into v_attnum
    from pg_attribute a
   where a.attrelid = 'public.user_data'::regclass and a.attname = p_colname
     and a.attnum > 0 and not a.attisdropped;
  if v_attnum is null then
    raise exception 'Column does not exist: %', p_colname;
  end if;
  -- 줄 끝으로 읽히는 글자(U+0085·U+2028·U+2029 포함)는 생성 코드의 한 줄 주석을 깬다.
  if v_desc is not null and (char_length(v_desc) > 200 or v_desc ~ ('[' || chr(13) || chr(10) || chr(133) || chr(8232) || chr(8233) || ']') or v_desc like '@type %') then
    raise exception 'field_description_invalid: %', p_colname;
  end if;

  perform pg_advisory_xact_lock(hashtext('ts_user_data_comment:' || p_colname));
  v_type := public.ts_user_data_field_type(p_colname);
  execute format('comment on column public.user_data.%I is %L', p_colname,
                 nullif(concat_ws(E'\n', case when v_type is not null then '@type ' || v_type end, v_desc), ''));
end;
$$;

comment on function public.ts_admin_user_data_set_description(text, text, text) is
  '데이터 필드 설명을 칸 설명(타입 줄 다음)에 바로 적거나 지운다. service_role 전용.';

revoke all on function public.ts_schema_field_type_norm(text)               from public, anon, authenticated;
revoke all on function public.ts_user_data_field_type(text)                 from public, anon, authenticated;
revoke all on function public.admin_set_user_data_field_type(text, text)    from public, anon, authenticated;
revoke all on function public.ts_user_data_field_description(text)          from public, anon, authenticated;
revoke all on function public.ts_admin_user_data_set_description(text, text, text) from public, anon, authenticated;
grant execute on function public.ts_admin_user_data_set_description(text, text, text) to service_role;

-- 컬럼 정의를 글자 하나로 받던 옛 판. 정의 전체가 문장에 그대로 들어가 위 검사를 걸 수 없어 없앴다 — 콘솔은 아래 구조화 인자판만 쓴다.
drop function if exists public.admin_add_user_data_column(text, text);


-- ---------------------------------------------------------------------------
-- admin_add_user_data_column (구조화 인자판) — Retool dataManager/addColumn.ts 전용
-- ---------------------------------------------------------------------------
-- 컬럼명·타입·nullable·default를 분리해 받습니다. 이미 존재하면 오류.
--   SELECT admin_add_user_data_column('exp', 'int', false, '0');
-- ---------------------------------------------------------------------------
create or replace function public.admin_add_user_data_column(
  p_colname     text,
  p_coltype     text,
  p_nullable    boolean,
  p_default_sql text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'   -- DDL은 ACCESS EXCLUSIVE 락. 오래 잡히면 게임 전체가 멈추므로 빨리 포기한다.
as $$
declare
  colname        text := nullif(btrim(p_colname), '');
  coltype        text := nullif(btrim(p_coltype), '');
  default_sql    text := nullif(btrim(p_default_sql), '');
  notnull_sql    text;
  default_clause text;
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if coltype is null then
    raise exception 'Column type is required';
  end if;
  if colname !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
    raise exception 'Invalid column name: %', colname;
  end if;
  if colname in ('id','user_id','account_id','server_id','updated_at') then
    raise exception 'Reserved column name: %', colname;
  end if;
  if not public.ts_schema_type_ok(coltype) then
    raise exception 'Invalid column type: %', coltype;
  end if;
  if not public.ts_schema_default_ok(default_sql) then
    raise exception 'Invalid default: %', default_sql;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_data' and column_name = colname
  ) then
    raise exception 'Column already exists: %', colname;
  end if;

  notnull_sql    := case when p_nullable then '' else 'not null' end;
  default_clause := case when default_sql is null then '' else 'default ' || default_sql end;

  execute format(
    'alter table public.user_data add column %I %s %s %s',
    colname, coltype, notnull_sql, default_clause
  );
end;
$$;

comment on function public.admin_add_user_data_column(text, text, boolean, text) is
  'user_data 컬럼 추가(구조화 인자판, Retool 전용). 이미 존재하면 오류.';
-- [의도적] grant 없음 — service_role 전용.


-- ---------------------------------------------------------------------------
-- admin_update_user_data_column — user_data 컬럼의 NOT NULL/DEFAULT 변경 (어드민/Retool 전용)
-- ---------------------------------------------------------------------------
-- 예약 컬럼은 거부, 존재하지 않으면 오류. default_sql 에 세미콜론 금지(인젝션 차단).
--   SELECT admin_update_user_data_column('exp', true,  null);   -- NULL 허용 + default 제거
--   SELECT admin_update_user_data_column('exp', false, '0');    -- NOT NULL + default 0
-- ---------------------------------------------------------------------------
create or replace function public.admin_update_user_data_column(
  p_colname     text,
  p_nullable    boolean,
  p_default_sql text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'   -- DDL은 ACCESS EXCLUSIVE 락. 오래 잡히면 게임 전체가 멈추므로 빨리 포기한다.
as $$
declare
  colname     text := nullif(btrim(p_colname), '');
  default_sql text := nullif(btrim(p_default_sql), '');
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if colname !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
    raise exception 'Invalid column name: %', colname;
  end if;
  if colname in ('id','user_id','account_id','server_id','created_at','updated_at') then
    raise exception 'Reserved column name: %', colname;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_data' and column_name = colname
  ) then
    raise exception 'Column does not exist: %', colname;
  end if;
  if not public.ts_schema_default_ok(default_sql) then
    raise exception 'Invalid default: %', default_sql;
  end if;

  if p_nullable then
    execute format('alter table public.user_data alter column %I drop not null', colname);
  else
    execute format('alter table public.user_data alter column %I set not null', colname);
  end if;

  if default_sql is null then
    execute format('alter table public.user_data alter column %I drop default', colname);
  else
    execute format('alter table public.user_data alter column %I set default %s', colname, default_sql);
  end if;
end;
$$;

comment on function public.admin_update_user_data_column(text, boolean, text) is
  'user_data 컬럼의 NOT NULL/DEFAULT 변경(어드민/Retool 전용). 예약 컬럼 거부.';
-- [의도적] grant 없음 — service_role 전용.


-- ---------------------------------------------------------------------------
-- admin_drop_user_data_column — user_data 컬럼 삭제 (어드민/Retool 전용)
-- ---------------------------------------------------------------------------
-- 예약 컬럼은 거부, 존재하지 않으면 오류. (append-only 정책의 예외 — 운영 도구 전용)
--   SELECT admin_drop_user_data_column('exp');
-- ---------------------------------------------------------------------------
create or replace function public.admin_drop_user_data_column(p_colname text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'   -- DDL은 ACCESS EXCLUSIVE 락. 오래 잡히면 게임 전체가 멈추므로 빨리 포기한다.
as $$
declare
  colname text := nullif(btrim(p_colname), '');
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if colname !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
    raise exception 'Invalid column name: %', colname;
  end if;
  if colname in ('id','user_id','account_id','server_id','created_at','updated_at') then
    raise exception 'Reserved column name: %', colname;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_data' and column_name = colname
  ) then
    raise exception 'Column does not exist: %', colname;
  end if;

  execute format('alter table public.user_data drop column %I', colname);
end;
$$;

comment on function public.admin_drop_user_data_column(text) is
  'user_data 컬럼 삭제(어드민/Retool 전용). 예약 컬럼 거부, 미존재 시 오류.';
-- [의도적] grant 없음 — service_role 전용.


-- =============================================================================
-- 필드 보호 (선택) — 클라이언트 증가 차단 + 최솟값 제약
-- =============================================================================
-- SDK 사용자가 원하는 컬럼에 클라이언트 증가 차단 및 최솟값 제약을
-- 한 번의 함수 호출로 적용할 수 있는 범용 헬퍼를 제공합니다.
--
-- 사용 예:
--   SELECT ts_protect_field('user_data', 'coins');    -- 0 이상, 클라이언트 증가 불가
--   SELECT ts_protect_field('user_data', 'gems');     -- 동일
--   SELECT ts_unprotect_field('user_data', 'coins');  -- 해제

-- ---------------------------------------------------------------------------
-- 보호 설정 테이블
-- ---------------------------------------------------------------------------
create table if not exists public.ts_protected_fields (
    table_name  text    not null,
    column_name text    not null,
    min_value   numeric not null default 0,
    primary key (table_name, column_name)
);

comment on table public.ts_protected_fields is
    '필드 보호 설정. ts_protect_field() / ts_unprotect_field() 로 관리.';

-- 클라이언트는 조회만 가능, 변경은 service_role(Edge Function 등)만
alter table public.ts_protected_fields enable row level security;

drop policy if exists ts_protected_fields_select on public.ts_protected_fields;
create policy ts_protected_fields_select on public.ts_protected_fields
    for select to authenticated using (true);

grant select on public.ts_protected_fields to authenticated;

-- ---------------------------------------------------------------------------
-- ts_protect_field — 필드 보호 적용
-- ---------------------------------------------------------------------------
-- ① ts_protected_fields 에 설정 저장 (upsert)
-- ② CHECK 제약 추가 (column >= min_value)
-- ③ 이 테이블의 모든 보호 컬럼을 포함해 update_own_authenticated RLS 정책 재구성
--    (클라이언트 PATCH로 보호 컬럼 증가 시도 시 HTTP 403)
-- ---------------------------------------------------------------------------
create or replace function public.ts_protect_field(
    p_table  text,
    p_column text,
    p_min    numeric default 0
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_ti   text    := quote_ident(trim(p_table));
    v_ci   text    := quote_ident(trim(p_column));
    v_chk  text[]  := array['account_id = auth.uid()'];
    v_rec  record;
    v_con  text;
begin
    -- ① 설정 저장
    insert into public.ts_protected_fields (table_name, column_name, min_value)
    values (trim(p_table), trim(p_column), p_min)
    on conflict (table_name, column_name) do update
        set min_value = excluded.min_value;

    -- ② CHECK 제약 추가/교체
    v_con := format('%s_%s_min_check', trim(p_table), trim(p_column));
    execute format('alter table public.%s drop constraint if exists %I', v_ti, v_con);
    execute format('alter table public.%s add constraint %I check (%s >= %s)',
        v_ti, v_con, v_ci, p_min);

    -- ③ 이 테이블의 모든 보호 컬럼으로 WITH CHECK 절 동적 구성
    for v_rec in
        select column_name
        from public.ts_protected_fields
        where table_name = trim(p_table)
        order by column_name
    loop
        v_chk := v_chk || format(
            '%s <= (select t.%s from public.%s t where t.account_id = auth.uid())',
            quote_ident(v_rec.column_name),
            quote_ident(v_rec.column_name),
            v_ti);
    end loop;

    -- ④ RLS UPDATE 정책 재구성
    execute format('drop policy if exists update_own_authenticated on public.%s', v_ti);
    execute format(
        'create policy update_own_authenticated on public.%s
         for update to authenticated
         using (account_id = auth.uid())
         with check (%s)',
        v_ti,
        array_to_string(v_chk, E'\n        and '));

    -- ⑤ 직접 넣는 행의 보호 컬럼을 기본값으로(지웠다 다시 넣기 차단). 함수는 아래에 있어 이름으로 부른다.
    execute format('drop trigger if exists trg_protected_fields_on_insert on public.%s', v_ti);
    execute format('create trigger trg_protected_fields_on_insert before insert on public.%s
                    for each row execute function public.ts_protected_fields_on_insert()', v_ti);
end;
$$;

comment on function public.ts_protect_field(text, text, numeric) is
    '필드 보호 적용. CHECK 제약(min_value 이상) + RLS WITH CHECK(클라이언트 증가 차단)을 자동 구성.';

grant execute on function public.ts_protect_field(text, text, numeric) to service_role;
revoke execute on function public.ts_protect_field(text, text, numeric) from authenticated;
revoke execute on function public.ts_protect_field(text, text, numeric) from anon;

-- ---------------------------------------------------------------------------
-- ts_unprotect_field — 필드 보호 해제
-- ---------------------------------------------------------------------------
-- ① ts_protected_fields 에서 설정 삭제
-- ② CHECK 제약 제거
-- ③ 남은 보호 컬럼만으로 RLS 정책 재구성 (보호 컬럼 없으면 기본 정책으로 복원)
-- ---------------------------------------------------------------------------
create or replace function public.ts_unprotect_field(
    p_table  text,
    p_column text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_ti   text   := quote_ident(trim(p_table));
    v_chk  text[] := array['account_id = auth.uid()'];
    v_rec  record;
    v_con  text;
begin
    -- ① 설정 삭제
    delete from public.ts_protected_fields
    where table_name = trim(p_table) and column_name = trim(p_column);

    -- ② CHECK 제약 제거
    v_con := format('%s_%s_min_check', trim(p_table), trim(p_column));
    execute format('alter table public.%s drop constraint if exists %I', v_ti, v_con);

    -- ③ 남은 보호 컬럼으로 WITH CHECK 재구성
    for v_rec in
        select column_name
        from public.ts_protected_fields
        where table_name = trim(p_table)
        order by column_name
    loop
        v_chk := v_chk || format(
            '%s <= (select t.%s from public.%s t where t.account_id = auth.uid())',
            quote_ident(v_rec.column_name),
            quote_ident(v_rec.column_name),
            v_ti);
    end loop;

    -- ④ RLS UPDATE 정책 재구성 (보호 컬럼 없으면 기본 정책으로 복원)
    execute format('drop policy if exists update_own_authenticated on public.%s', v_ti);
    execute format(
        'create policy update_own_authenticated on public.%s
         for update to authenticated
         using (account_id = auth.uid())
         with check (%s)',
        v_ti,
        array_to_string(v_chk, E'\n        and '));
end;
$$;

comment on function public.ts_unprotect_field(text, text) is
    '필드 보호 해제. CHECK 제약 제거 + RLS 정책 재구성. 보호 컬럼이 없으면 기본 정책으로 복원.';

grant execute on function public.ts_unprotect_field(text, text) to service_role;
revoke execute on function public.ts_unprotect_field(text, text) from authenticated;
revoke execute on function public.ts_unprotect_field(text, text) from anon;

-- ---------------------------------------------------------------------------
-- ts_protected_fields_on_insert — 새 행을 직접 넣을 때 보호 컬럼을 기본값으로
-- ---------------------------------------------------------------------------
-- 수정 규칙만으로는 "행을 지우고 원하는 값으로 다시 넣기"가 막히지 않는다. 플레이어가 표에 직접 넣는 행은
-- 보호 컬럼을 그 컬럼의 기본값으로 덮는다. SDK 는 행을 ts_ensure_my_row(SECURITY DEFINER — 여기서 current_user 가
-- 함수 주인이라 건드리지 않는다)로 만들어 영향이 없다. 보호 컬럼이 없는 표는 바로 돌아간다.
create or replace function public.ts_protected_fields_on_insert()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_rec record;
  v_def text;
  v_val jsonb;
  v_set jsonb := '{}'::jsonb;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  for v_rec in
    select f.column_name from public.ts_protected_fields f where f.table_name = tg_table_name
  loop
    select pg_get_expr(d.adbin, d.adrelid) into v_def
      from pg_attrdef d
      join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
     where d.adrelid = tg_relid and a.attname = v_rec.column_name;
    v_val := null;
    if v_def is not null then
      execute format('select to_jsonb(%s)', v_def) into v_val;
    end if;
    v_set := v_set || jsonb_build_object(v_rec.column_name, v_val);
  end loop;
  if v_set <> '{}'::jsonb then
    new := jsonb_populate_record(new, v_set);
  end if;
  return new;
end;
$$;

comment on function public.ts_protected_fields_on_insert() is
  '보호 컬럼이 있는 표에 플레이어가 직접 넣는 행의 보호 컬럼을 기본값으로 덮는다(지웠다 다시 넣기로 재화 올리기 차단).';
revoke all on function public.ts_protected_fields_on_insert() from public, anon, authenticated;

-- 보호 컬럼을 가진 표마다 붙인다. ts_protect_field 도 새 표에 붙인다.
do $$
declare
  v_t text;
begin
  for v_t in select distinct table_name from public.ts_protected_fields loop
    execute format('drop trigger if exists trg_protected_fields_on_insert on public.%I', v_t);
    execute format('create trigger trg_protected_fields_on_insert before insert on public.%I
                    for each row execute function public.ts_protected_fields_on_insert()', v_t);
  end loop;
end $$;


-- #############################################################################
-- 05. 서버 이주 · 탈퇴
-- #############################################################################

-- 서버 이주와 회원 탈퇴 예약·이력을 관리합니다.
-- 클라이언트 자가 이주(ts_transfer_my_server)와 운영 도구용 강제 이주(ts_admin_transfer_user_server),
-- 탈퇴 예약(ts_request_withdrawal)·취소(ts_withdrawal_cancel_redeem)·상태 조회(ts_my_withdrawal_status)를 제공합니다.
--
-- =============================================================================
-- 계정 관리 — 서버 이주 + 탈퇴
-- 선행: 02_profiles.sql, 03_anonymous_recovery.sql
-- =============================================================================


-- =============================================================================
-- 서버 이주 — server_id 동기화 트리거 + 이주 RPC
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_sync_server_id_by_account — server_id 자동 동기화 트리거 함수
-- ---------------------------------------------------------------------------
-- INSERT/UPDATE 시 account_id 기준으로 profiles.server_id를 파생 테이블에 강제 반영합니다.
-- display_names·user_sessions에 BEFORE 트리거로 등록됩니다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_sync_server_id_by_account()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_server_id uuid;
begin
  if new.account_id is not null then
    select p.server_id into v_server_id
    from public.user_profiles p
    where p.account_id = new.account_id
    limit 1;
  end if;

  if v_server_id is null then
    v_server_id := public.ts_default_server_id();
  end if;

  new.server_id := v_server_id;
  return new;
end;
$$;

drop trigger if exists trg_display_names_sync_server_id on public.display_names;
create trigger trg_display_names_sync_server_id
before insert or update on public.display_names
for each row
execute function public.ts_sync_server_id_by_account();

drop trigger if exists trg_user_sessions_sync_server_id on public.user_sessions;
create trigger trg_user_sessions_sync_server_id
before insert or update on public.user_sessions
for each row
execute function public.ts_sync_server_id_by_account();

-- ---------------------------------------------------------------------------
-- 이주 RPC
-- ---------------------------------------------------------------------------
-- _ts_transfer_user_server_core : 내부 코어 (PostgREST 미노출)
-- ts_transfer_my_server         : 클라이언트 자가 이주
-- ts_admin_transfer_user_server : 운영 전용 이주 (service_role 한정)
-- ---------------------------------------------------------------------------

-- 코어: 계정 UUID 기준 단일 트랜잭션 이주. PostgREST에 노출하지 않음(권한 회수).
create or replace function public._ts_transfer_user_server_core(
  p_account_id uuid,
  p_target_server_code text
)
returns table(ok boolean, reason text, target_server_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current_server_id uuid;
  v_target_server_id uuid;
  v_target_allow_transfers boolean;
  v_target_allow_new_signups boolean;
begin
  if p_account_id is null then
    return query select false, 'account_id_required'::text, null::uuid;
    return;
  end if;

  if p_target_server_code is null or length(trim(p_target_server_code)) = 0 then
    return query select false, 'target_server_code_empty'::text, null::uuid;
    return;
  end if;

  select gs.id, gs.allow_transfers, gs.allow_new_signups
    into v_target_server_id, v_target_allow_transfers, v_target_allow_new_signups
  from public.game_servers gs
  where gs.server_code = trim(p_target_server_code)
  limit 1;

  if v_target_server_id is null then
    return query select false, 'target_server_not_found'::text, null::uuid;
    return;
  end if;

  if v_target_allow_transfers is false then
    return query select false, 'target_server_transfer_blocked'::text, null::uuid;
    return;
  end if;

  select p.server_id into v_current_server_id
  from public.user_profiles p
  where p.account_id = p_account_id
  limit 1;

  if v_current_server_id is null then
    return query select false, 'profile_not_found'::text, null::uuid;
    return;
  end if;

  if v_current_server_id = v_target_server_id then
    return query select true, null::text, v_target_server_id;
    return;
  end if;

  if exists (
    select 1
    from public.display_names d
    where d.account_id = p_account_id
      and d.server_id = coalesce(v_current_server_id, d.server_id)
      and exists (
        select 1
        from public.display_names x
        where x.server_id = v_target_server_id
          and lower(trim(x.display_name)) = lower(trim(d.display_name))
          and x.account_id <> p_account_id
      )
  ) then
    return query select false, 'display_name_taken_in_target_server'::text, null::uuid;
    return;
  end if;

  update public.user_profiles
  set server_id = v_target_server_id
  where account_id = p_account_id;

  update public.display_names
  set server_id = v_target_server_id
  where account_id = p_account_id;

  update public.user_sessions
  set server_id = v_target_server_id
  where account_id = p_account_id;

  update public.anonymous_recovery_tokens
  set server_id = v_target_server_id
  where account_id = p_account_id;

  return query select true, null::text, v_target_server_id;
end;
$$;

comment on function public._ts_transfer_user_server_core(uuid, text) is
  '내부용: profiles·display_names·user_sessions·anonymous_recovery_tokens 의 server_id 일괄 이주.';

revoke all on function public._ts_transfer_user_server_core(uuid, text) from public;
revoke all on function public._ts_transfer_user_server_core(uuid, text) from anon, authenticated;

-- 로그인 유저: auth.uid()만 이주 대상 (클라이언트 자가 이주)
create or replace function public.ts_transfer_my_server(
  p_target_server_code text,
  p_reason text default null
)
returns table(ok boolean, reason text, target_server_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid := auth.uid();
begin
  if v_account_id is null then
    return query select false, 'auth_required'::text, null::uuid;
    return;
  end if;

  return query
  select c.ok, c.reason, c.target_server_id
  from public._ts_transfer_user_server_core(v_account_id, p_target_server_code) as c;
end;
$$;

-- 운영 전용: service_role JWT만 허용. p_account_id = auth.users.id
create or replace function public.ts_admin_transfer_user_server(
  p_account_id uuid,
  p_target_server_code text,
  p_reason text default null
)
returns table(ok boolean, reason text, target_server_id uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    return query select false, 'forbidden_not_service_role'::text, null::uuid;
    return;
  end if;

  return query
  select c.ok, c.reason, c.target_server_id
  from public._ts_transfer_user_server_core(p_account_id, p_target_server_code) as c;
end;
$$;

comment on function public.ts_admin_transfer_user_server(uuid, text, text) is
  '운영 전용: 임의 계정 서버 이주. PostgREST는 Secret 키로만 호출할 것.';

grant execute on function public.auth_user_server_id() to authenticated;
grant execute on function public.ts_my_server_id() to authenticated;
grant execute on function public.ts_transfer_my_server(text, text) to authenticated;

revoke all on function public.ts_admin_transfer_user_server(uuid, text, text) from public;
revoke all on function public.ts_admin_transfer_user_server(uuid, text, text) from anon, authenticated;
grant execute on function public.ts_admin_transfer_user_server(uuid, text, text) to service_role;


-- =============================================================================
-- 탈퇴 — account_closures + 탈퇴 예약·취소·상태 RPC
-- =============================================================================

-- ---------------------------------------------------------------------------
-- account_closures — 탈퇴 이력 (클라이언트 직접 접근 없음)
-- ---------------------------------------------------------------------------
create table if not exists public.account_closures (
  id bigint generated always as identity primary key,
  user_id text not null,
  account_id uuid null,
  closed_at timestamptz not null default now(),
  note text null
);

alter table public.account_closures add column if not exists user_id text;
alter table public.account_closures add column if not exists account_id uuid;
alter table public.account_closures add column if not exists closed_at timestamptz not null default now();
alter table public.account_closures add column if not exists note text;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'account_closures'
      and column_name = 'user_id' and udt_name = 'uuid'
  ) then
    alter table public.account_closures alter column user_id type text using user_id::text;
  end if;
end $$;

comment on table public.account_closures is '탈퇴 기록. PostgREST는 service role 등으로만 쓰는 것을 권장.';

create index if not exists account_closures_user_id_idx on public.account_closures (user_id);
create unique index if not exists account_closures_user_id_uq on public.account_closures (user_id);
create index if not exists account_closures_account_id_idx on public.account_closures (account_id);
create index if not exists account_closures_closed_at_idx on public.account_closures (closed_at desc);

-- 탈퇴 예약 만료 조회(정리 배치/로그인 가드) 성능용 인덱스
create index if not exists profiles_withdrawn_at_idx
  on public.user_profiles (withdrawn_at)
  where withdrawn_at is not null;

alter table public.account_closures enable row level security;

-- [의도적] 정책 없음 — RLS가 활성화된 상태에서 policy가 없으면 anon/authenticated 역할의
-- 모든 접근(SELECT/INSERT/UPDATE/DELETE)이 기본 차단됨. service_role만 RLS를 우회하여 접근 가능.
-- 일반 사용자에게 접근을 열어줄 경우에만 별도 policy 추가할 것.

-- ---------------------------------------------------------------------------
-- ts_withdrawal_cancel_redeem — 탈퇴 취소 RPC
-- ---------------------------------------------------------------------------
-- 탈퇴 취소는 로그인하지 않은 상태에서 이뤄집니다(게이트가 세션을 이미 정리함).
-- withdrawal-cancel-redeem Edge Function이 cancel_token의 HMAC 서명을 검증해
-- 본인 인증을 대신하고, 서명에서 얻은 account_id를 secret key로 이 RPC에 넘깁니다.
-- 따라서 auth.uid()에 의존하지 않고 파라미터로 대상 계정을 받습니다.
-- 서명 검증은 Edge Function이 이미 수행하므로 이 함수는 service_role에게만 노출합니다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_withdrawal_cancel_redeem();
create or replace function public.ts_withdrawal_cancel_redeem(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_withdrawn_at timestamptz;
  v_exists       boolean;
begin
  if p_account_id is null then
    return jsonb_build_object('ok', false, 'reason', 'account_id_null');
  end if;

  -- account_id 하나에 프로필 행이 여러 개(서버별 등)일 수 있으므로 집계로 단일 값을 구한다.
  select max(withdrawn_at), bool_or(true)
  into   v_withdrawn_at, v_exists
  from public.user_profiles
  where account_id = p_account_id;

  if not coalesce(v_exists, false) then
    return jsonb_build_object('ok', false, 'reason', 'profile_not_found');
  end if;

  -- 탈퇴 예약이 없거나 이미 만료된 경우
  if v_withdrawn_at is null or v_withdrawn_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'withdrawal_not_scheduled');
  end if;

  -- 탈퇴 예약 취소(해당 계정의 모든 프로필 행)
  update public.user_profiles
  set withdrawn_at = null, withdrawal_requested_at = null, withdrawal_source = null
  where account_id = p_account_id;

  return jsonb_build_object('ok', true);
end;
$$;

comment on function public.ts_withdrawal_cancel_redeem(uuid) is
  '탈퇴 취소 RPC. withdrawal-cancel-redeem Edge Function이 cancel_token 서명 검증 후 account_id를 넘겨 secret key로 호출. withdrawn_at을 초기화합니다.';

-- 서명 검증을 Edge Function이 담당하므로 일반 사용자에게 노출하지 않는다.
-- (authenticated에게 열면 임의 account_id로 남의 탈퇴 예약을 취소할 수 있음)
revoke all on function public.ts_withdrawal_cancel_redeem(uuid) from public;
revoke all on function public.ts_withdrawal_cancel_redeem(uuid) from anon;
revoke all on function public.ts_withdrawal_cancel_redeem(uuid) from authenticated;
grant execute on function public.ts_withdrawal_cancel_redeem(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 탈퇴 취소 토큰 서명 비밀값 — withdrawal-cancel-issue·redeem 이 HMAC 서명에 쓴다.
-- 설치 때 무작위로 만들어 Vault 에 둔다 — 새 게임은 Supabase Secrets 에 따로 넣지 않는다.
-- 엣지 함수는 Secrets 의 CANCEL_TOKEN_SECRET 을 먼저 쓰고(이미 넣어 둔 게임은 그 값 그대로 — 바꾸면 발급된
-- 토큰이 무효가 된다) 없을 때만 이 값을 쓴다. 이미 있으면 다시 만들지 않는다.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'withdrawal_cancel_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'withdrawal_cancel_secret',
      '탈퇴 취소 토큰 서명용. withdrawal-cancel-issue·redeem 전용.');
  end if;
end $$;

create or replace function public.ts_withdrawal_cancel_secret()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'withdrawal_cancel_secret';
$$;

comment on function public.ts_withdrawal_cancel_secret() is
  '탈퇴 취소 토큰 서명 비밀값(복호화). 엣지 함수 전용 — service_role 만.';

revoke all on function public.ts_withdrawal_cancel_secret() from public, anon, authenticated;
grant execute on function public.ts_withdrawal_cancel_secret() to service_role;

-- ---------------------------------------------------------------------------
-- 탈퇴 삭제 시각 — 게임 시간대(1절 game_settings)의 자정에 맞춘다.
-- 9절 정리 작업이 자정 직후에 지우므로, 시각이 하루 중 아무 때나면
-- 그 사이에 로그인한 사람이 로그인 중에 계정이 지워져 새로 만들어지는 길을 탄다.
-- ---------------------------------------------------------------------------
-- 유예 일수 → 삭제 시각. 신청한 날(게임 시간대)로부터 N일이 지난 다음 자정이라 최소 N일이 보장된다.
-- 예: 10/27 15:00 에 7일 → 11/4 00:00. 유예는 최소 1일 — 바로 지우는 건 즉시 탈퇴(withdrawal-now)가 한다.
create or replace function public.ts_withdrawal_deadline(p_delay_days integer)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select ((date_trunc('day', now() at time zone tz)
           + make_interval(days => greatest(1, coalesce(p_delay_days, 1)) + 1)) at time zone tz)
  from (select public.ts_game_time_zone() as tz) z;
$$;

revoke all on function public.ts_withdrawal_deadline(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_request_withdrawal — 탈퇴 예약
-- ---------------------------------------------------------------------------
-- 삭제 시각(user_profiles.withdrawn_at)은 ts_withdrawal_deadline — 유예 N일 뒤 기준 시간대 자정.
-- N 은 운영 콘솔에서 정한 game_settings.withdrawal_delay_days 다. p_delay_days 는 옛 빌드가 SDK 설정값을 보내던
-- 자리라 받기만 하고 쓰지 않는다 — 웹 계정 삭제·플레이나누 탈퇴와 삭제일이 갈리지 않게 서버 값 하나로 맞춘다.
-- 탈퇴 예약 시 익명 복구 토큰도 함께 삭제합니다.
-- ---------------------------------------------------------------------------
-- 탈퇴 유예 일수 — SDK 가 예약 전에 읽는다(플레이나누 탈퇴에 같은 일수를 넘기려고).
create or replace function public.ts_withdrawal_delay_days()
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select withdrawal_delay_days from public.game_settings where id = 1), 7);
$$;

comment on function public.ts_withdrawal_delay_days() is '탈퇴 유예 일수(운영 콘솔 설정). 게임 안 탈퇴 예약·웹 계정 삭제가 같은 값을 쓴다.';
revoke all on function public.ts_withdrawal_delay_days() from public, anon, authenticated;
grant execute on function public.ts_withdrawal_delay_days() to authenticated;

create or replace function public.ts_request_withdrawal(p_delay_days integer)
returns table(scheduled_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_delay_days   integer;
  v_scheduled_at timestamptz;
  v_account_id   uuid;
  v_user_id      text;
  scheduled_at   timestamptz;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  v_delay_days  := public.ts_withdrawal_delay_days();
  v_account_id  := auth.uid();
  v_user_id     := auth.uid()::text;

  v_scheduled_at := public.ts_withdrawal_deadline(v_delay_days);

  -- 이미 예약된 계정은 그대로 둔다 — 다시 누를 때마다 삭제일이 유예 일수 뒤로 밀리고, 삭제 시각이 지난 계정(운영 콘솔
  -- 「바로 삭제」 뒤 정리 작업을 기다리는 중)은 취소할 수 있게 된다. 웹 계정 삭제(ts_support_withdrawal_request)와 같다.
  insert into public.user_profiles (user_id, account_id, withdrawn_at, withdrawal_requested_at, withdrawal_source)
  values (v_user_id, v_account_id, v_scheduled_at, now(), 'game')
  on conflict (account_id) do update set
    withdrawn_at = coalesce(user_profiles.withdrawn_at, excluded.withdrawn_at),
    withdrawal_requested_at = case when user_profiles.withdrawn_at is not null then user_profiles.withdrawal_requested_at
                                   else excluded.withdrawal_requested_at end,
    withdrawal_source = case when user_profiles.withdrawn_at is not null then user_profiles.withdrawal_source
                             else excluded.withdrawal_source end
  returning withdrawn_at into scheduled_at;

  if scheduled_at is null then
    return;
  end if;

  -- 탈퇴 예약 시 익명 복구 토큰 삭제 (재설치 후 복구 차단)
  perform public.ts_delete_my_anon_recovery_tokens();

  return query select scheduled_at;
end;
$$;

comment on function public.ts_request_withdrawal(integer) is
  '탈퇴 예약. 운영 콘솔의 탈퇴 유예 일수 뒤 기준 시간대 자정에 삭제(p_delay_days 는 옛 빌드 호환용, 안 씀). 익명 복구 토큰도 함께 삭제.';

grant execute on function public.ts_request_withdrawal(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_my_withdrawal_status — 본인 탈퇴 예약 상태 조회
-- ---------------------------------------------------------------------------
-- 탈퇴 예약 여부·남은 시간·서버 시각을 한 번에 반환합니다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_my_withdrawal_status()
returns table(
  display_name      text,
  withdrawn_at      timestamptz,
  server_now        timestamptz,
  is_scheduled      boolean,
  seconds_remaining bigint
)
language sql
set search_path = public
as $$
  with now_cte as (
    select clock_timestamp() as n
  ),
  me as (
    select
      dn.display_name,
      p.withdrawn_at
    from public.user_profiles p
    left join public.display_names dn on dn.account_id = p.account_id
    where p.account_id = auth.uid()
    limit 1
  )
  select
    coalesce(me.display_name, '')                                        as display_name,
    me.withdrawn_at                                                      as withdrawn_at,
    now_cte.n                                                            as server_now,
    (me.withdrawn_at is not null and me.withdrawn_at > now_cte.n)       as is_scheduled,
    case
      when me.withdrawn_at is not null and me.withdrawn_at > now_cte.n
        then extract(epoch from (me.withdrawn_at - now_cte.n))::bigint
      else 0::bigint
    end                                                                  as seconds_remaining
  from now_cte
  left join me on true;
$$;

comment on function public.ts_my_withdrawal_status() is
  '본인 탈퇴 예약 상태 조회. 탈퇴 예약 여부·남은 초·서버 시각 반환.';

grant execute on function public.ts_my_withdrawal_status() to authenticated;

-- ---------------------------------------------------------------------------
-- ts_after_sign_in — 로그인 직후 단계(탈퇴 예약 확인·프로필 보장·내 프로필·닉네임·서버 코드)를 한 번에
-- ---------------------------------------------------------------------------
-- 이 단계들을 따로 부르면 앞 단계 답을 기다리는 왕복이 서너 번 쌓이고, 서버가 쉬다 깨면 왕복마다 첫 연결
-- 지연이 붙어 로그인이 10초를 넘긴다. 탈퇴 예약(withdrawn_at)이 있으면 프로필을 건드리지 않고 그 값만
-- 돌려준다 — 그런 계정은 SDK 가 탈퇴 가드(유예 만료 삭제)·예약 게이트(로그인 차단)를 태워야 한다.
create or replace function public.ts_after_sign_in(
  p_user_id  text default null,
  p_platform text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_withdrawn timestamptz;
  v_profile   public.user_profiles%rowtype;
  v_code      text;
  v_name      text;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select p.withdrawn_at into v_withdrawn from public.user_profiles p where p.account_id = v_uid;
  if v_withdrawn is not null then
    return jsonb_build_object('withdrawn_at', v_withdrawn, 'profile', null);
  end if;

  -- 프로필이 마지막 활동 시각을 오늘로 덮기 전에 남겨야 복귀 여부를 판단할 수 있다.
  perform public.ts_record_daily_activity(v_uid);
  perform public.ts_ensure_my_profile(p_user_id, p_platform);

  select * into v_profile from public.user_profiles p where p.account_id = v_uid;
  -- 첫 로그인이면 기록할 때 프로필이 없어 서버·플랫폼이 비었다 — 방금 만든 프로필로 채운다.
  update public.user_daily_activity a
     set server_id = v_profile.server_id, platform = nullif(v_profile.platform, ''),
         signup_platform = coalesce(a.signup_platform, nullif(v_profile.signup_platform, ''))
   where a.day = (now() at time zone public.ts_game_time_zone())::date and a.account_id = v_uid and a.platform is null;

  select gs.server_code into v_code from public.game_servers gs where gs.id = v_profile.server_id;
  select dn.display_name into v_name from public.display_names dn where dn.account_id = v_uid;

  return jsonb_build_object(
    'withdrawn_at', null,
    'profile', jsonb_build_object(
      'id',           v_profile.id,
      'user_id',      v_profile.user_id,
      'display_name', coalesce(v_name, ''),
      'server_code',  coalesce(v_code, '')));
end;
$$;

comment on function public.ts_after_sign_in(text, text) is
  '로그인 직후 탈퇴 예약 확인 + 본인 프로필 보장 + 프로필·닉네임·서버 코드 조회를 한 번에. 탈퇴 예약이 있으면 withdrawn_at 만 반환(프로필 미변경). SECURITY DEFINER.';

revoke all on function public.ts_after_sign_in(text, text) from public, anon;
grant execute on function public.ts_after_sign_in(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- apple_auth_tokens — Sign in with Apple 철회용 refresh token (클라이언트 직접 접근 없음)
-- ---------------------------------------------------------------------------
-- 애플은 계정을 지울 때 Sign in with Apple 토큰을 REST API 로 철회하라고 요구한다(심사 기준).
-- 철회에는 refresh token 이 필요한데 로그인 결과(ID 토큰)에는 들어 있지 않아, 로그인 때 받은
-- 일회용 authorization code 를 apple-token Edge Function 이 교환해 여기 보관한다.
-- 탈퇴 신청 때와 withdrawal-guard 의 최종 삭제 직전에 철회하고 행을 지운다.
-- 읽고 쓰는 쪽은 apple-token 함수(service_role)뿐이다.
create table if not exists public.apple_auth_tokens (
  account_id    uuid        primary key references auth.users(id) on delete cascade,
  client_id     text        not null,   -- 교환에 쓴 App ID(번들 ID). 철회도 같은 값으로 해야 한다
  refresh_token text        not null,
  updated_at    timestamptz not null default now()
);

comment on table public.apple_auth_tokens is
  'Sign in with Apple 철회용 refresh token. apple-token Edge Function(service_role) 전용.';

alter table public.apple_auth_tokens enable row level security;
-- [의도적] 정책 없음 — service_role 전용.
revoke all on public.apple_auth_tokens from public, anon, authenticated;


-- #############################################################################
-- 06. 우편함
-- #############################################################################

-- 서버에서 플레이어에게 아이템·메시지를 전달하는 우편함 기능을 제공합니다.
-- 수령(ts_claim_mail_items), 삭제(ts_delete_mail_for_user),
-- 만료 정리(ts_cleanup_expired_mails) RPC를 포함합니다.
-- 클라이언트 직접 쓰기는 차단되며 모든 우편 조작은 RPC를 통해서만 가능합니다.
--
-- =============================================================================
-- 우편함 (mails) — 테이블 + RLS + RPC
-- 선행: 01_servers.sql, 02_profiles.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- mails
-- ---------------------------------------------------------------------------
create table if not exists public.mails (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references auth.users (id) on delete set null,
  user_id text not null,
  sender_type text not null default 'system',
  title text not null default '',
  content text not null default '',
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  items jsonb null,
  items_claimed_at timestamptz null,
  deleted_at timestamptz null,
  category text not null default 'default'
);

alter table public.mails add column if not exists account_id uuid;
alter table public.mails add column if not exists user_id text;
alter table public.mails add column if not exists sender_type text;
alter table public.mails add column if not exists title text;
alter table public.mails add column if not exists content text;
alter table public.mails add column if not exists expires_at timestamptz;
alter table public.mails add column if not exists created_at timestamptz;
alter table public.mails add column if not exists items jsonb;
alter table public.mails add column if not exists items_claimed_at timestamptz;
alter table public.mails add column if not exists deleted_at timestamptz;
alter table public.mails add column if not exists category text not null default 'default';

-- is_read 폐지: items_claimed_at 단일 축(수령/미수령)으로 통일합니다.
-- 기존에 열람됐던 텍스트 메일을 수령 상태로 보존한 뒤 컬럼을 제거합니다(재실행 안전).
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'mails' and column_name = 'is_read'
  ) then
    update public.mails set items_claimed_at = now()
      where items_claimed_at is null and is_read is true;
    alter table public.mails drop column is_read;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public' and t.relname = 'mails' and c.conname = 'mails_account_id_fkey'
  ) then
    alter table public.mails
      add constraint mails_account_id_fkey
      foreign key (account_id) references auth.users (id) on delete set null;
  end if;
end $$;

comment on table public.mails is '시스템 우편. RLS는 account_id + profiles.server_id 조인.';
comment on column public.mails.items is '보상 배열 [{key,count}, ...]. NULL/[] 는 텍스트 전용.';
comment on column public.mails.deleted_at is '플레이어 소프트 삭제(숨김).';
comment on column public.mails.category is
  '분류 파티션 키(자유 텍스트, 기본값 default). RPC p_category 파라미터로 필터링. 카탈로그 테이블 없음.';

create index if not exists mails_account_id_created_idx on public.mails (account_id, created_at desc)
  where account_id is not null and deleted_at is null;
create index if not exists mails_account_id_expires_idx on public.mails (account_id, expires_at)
  where account_id is not null;
create index if not exists mails_user_id_created_idx on public.mails (user_id, created_at desc);
create index if not exists mails_expires_at_idx on public.mails (expires_at);
create index if not exists mails_account_id_category_created_idx on public.mails (account_id, category, created_at desc)
  where account_id is not null and deleted_at is null;

-- 위 인덱스는 전부 부분 인덱스(account_id is not null, deleted_at is null)라 게임 클라이언트 조회 전용이다.
-- 어드민 우편 내역은 계정으로 좁히지 않고 삭제된 우편도 보므로 그 인덱스들을 탈 수 없어, 전체 정렬용을 따로 둔다.
create index if not exists mails_created_at_idx on public.mails (created_at desc);

-- ---------------------------------------------------------------------------
-- mail_settings — 우편 설정. 행 하나만 두고 운영자가 값만 바꾼다(운영 콘솔 "우편 설정").
--   expired_retention_days: 기한이 지난 우편을 목록에 남겨 두는 일수. 그동안 게임은 "기한 만료"로
--   보여 주고(받기는 막힌다), 지나면 목록에서 빠지고 정리 크론이 지운다. 0 이면 만료 즉시 빠진다.
-- ---------------------------------------------------------------------------
create table if not exists public.mail_settings (
  id                     int primary key default 1 check (id = 1),
  expired_retention_days int not null default 3 check (expired_retention_days >= 0),
  updated_at             timestamptz not null default now(),
  updated_by             text
);

insert into public.mail_settings (id) values (1) on conflict (id) do nothing;

comment on table public.mail_settings is
  '우편 설정(행 하나). expired_retention_days=만료 우편을 목록에 남겨 두는 일수(0이면 즉시 숨김). 기본값은 여기 한 곳에만 둔다.';

alter table public.mail_settings enable row level security;

revoke all on table public.mail_settings from anon, authenticated;

-- 기본값을 여기 다시 적지 않는다(테이블 DEFAULT 와 두 벌이 된다). 행이 없으면 설치가 깨진 것이라 곧바로 실패시킨다.
create or replace function public.ts_mail_settings()
returns public.mail_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_cfg public.mail_settings%rowtype;
begin
  select * into v_cfg from public.mail_settings where id = 1;
  if not found then
    raise exception 'mail_settings_missing';
  end if;
  return v_cfg;
end;
$$;

comment on function public.ts_mail_settings() is
  '우편 설정 행 읽기. 내부·운영 전용 — 클라이언트는 ts_mail_client_settings 를 쓴다.';

revoke all on function public.ts_mail_settings() from public, anon, authenticated;

-- 클라이언트용 읽기. 게임 안내 문구("만료된 우편은 N일 후 자동 삭제")의 N 을 여기서 받는다 —
-- 게임에 박아 두면 운영 콘솔에서 바꾸는 순간 문구가 틀려진다. 아래 mails_select_own 정책도 이 값을 쓴다.
create or replace function public.ts_mail_client_settings()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('expired_retention_days', c.expired_retention_days)
    from public.ts_mail_settings() c;
$$;

comment on function public.ts_mail_client_settings() is
  '우편 설정 읽기(클라이언트용). 만료 우편 보관 일수만 돌려준다. 수정은 운영 전용.';

revoke all on function public.ts_mail_client_settings() from public, anon;
grant execute on function public.ts_mail_client_settings() to authenticated;

alter table public.mails enable row level security;

drop policy if exists "mails_select_own" on public.mails;
drop policy if exists "mails_update_own" on public.mails;

-- 본인 + profiles.user_id 일치 + 현재 세션 서버 일치 + 숨김 아님 + 기한 지난 지 보관 일수 안
-- 목록만 만료 우편을 보관 기간 동안 더 보여 준다(게임이 "기한 만료"로 그린다). 배지 숫자(ts_mail_inbox_counts)·
-- 받기(ts_claim_mail_items·ts_claim_all_mail_items)는 지금처럼 expires_at > now() 로 만료 우편을 뺀다 —
-- 그래서 목록에 보이는 만료 우편은 배지에 안 잡히고, 받으면 mail_expired 로 막힌다. 게임은 Mail.IsExpired 로 가른다.
-- 보관 일수는 (select ...) 로 감싸 쿼리당 한 번만 읽는다.
create policy "mails_select_own"
on public.mails for select
using (
  account_id is not null
  and account_id = auth.uid()
  and deleted_at is null
  and expires_at > now() - make_interval(days => (select (public.ts_mail_client_settings()->>'expired_retention_days')::int))
  and exists (
    select 1
    from public.user_profiles p
    where p.account_id = auth.uid()
      and p.user_id = mails.user_id
      and p.server_id is not null
      and p.server_id = public.auth_user_server_id()
  )
);

-- ---------------------------------------------------------------------------
-- RPC: 메일 상세 조회 — items 없음(NULL/비배열/빈 배열)이면 읽음 처리 후 반환
-- ---------------------------------------------------------------------------
create or replace function public.ts_view_mail_for_user(p_mail_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.mails%rowtype;
  no_attachment boolean;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into m from public.mails where id = p_mail_id for update;
  if not found then
    raise exception 'mail_not_found';
  end if;

  if m.account_id is null or m.account_id <> auth.uid() then
    raise exception 'forbidden';
  end if;

  if not exists (
    select 1 from public.user_profiles p
    where p.account_id = auth.uid()
      and p.user_id = m.user_id
      and p.server_id is not null
      and p.server_id = public.auth_user_server_id()
  ) then
    raise exception 'forbidden_server';
  end if;

  if m.deleted_at is not null then
    raise exception 'mail_deleted';
  end if;

  no_attachment :=
    m.items is null
    or jsonb_typeof(m.items) <> 'array'
    or jsonb_array_length(m.items) = 0;

  -- 첨부 없는 텍스트 메일은 열람 시 수령 처리(items_claimed_at). 보상 메일은 수령 시에만 처리.
  -- 기한이 지난 우편은 보관 기간 동안 목록에 보이지만 수령으로 바꾸지 않는다 — "만료 후엔 받을 수 없다"와 어긋난다.
  if no_attachment and m.items_claimed_at is null and m.expires_at > now() then
    update public.mails set items_claimed_at = now() where id = p_mail_id;
  end if;

  return (select to_jsonb(t) from public.mails t where t.id = p_mail_id);
end;
$$;

comment on function public.ts_view_mail_for_user(uuid) is
  '본인·프로필 서버 일치 메일 1건 JSON. 보상 items 없으면 열람 시 items_claimed_at(수령) 처리. SECURITY DEFINER.';

revoke all on function public.ts_view_mail_for_user(uuid) from public;
grant execute on function public.ts_view_mail_for_user(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 우편 보상 서버 지급 — 받기와 같은 처리 안에서 user_data 의 같은 이름 숫자 데이터 필드에 수량을 더한다
-- ---------------------------------------------------------------------------
-- 받음 표시와 지급이 한 번에 일어나 "받았는데 지급이 안 됨"(지급 전에 앱이 꺼짐)·두 번 지급이 없다.
-- p_client_keys 는 게임이 처리기로 직접 지급하겠다는 키 — 그 키는 건드리지 않고 granted=false 로 돌려준다.
-- 처리기도 없고 숫자 데이터 필드도 아닌 키가 하나라도 있으면 mail_item_handler_missing 으로 받기 전체를 되돌린다(받음 표시도 안 남는다).
-- 예약 칸(id·user_id·account_id·server_id·created_at·updated_at·last_activity_at)에는 더하지 않는다.
-- 받기 함수 안에서만 부른다 — 클라이언트에 열지 않는다.
create or replace function public.ts_mail_grantable_columns()
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select a.attname::text
    from pg_attribute a
   where a.attrelid = 'public.user_data'::regclass
     and a.attnum > 0 and not a.attisdropped
     and a.attgenerated = '' and a.attidentity = ''
     and a.atttypid in ('int2'::regtype, 'int4'::regtype, 'int8'::regtype,
                        'numeric'::regtype, 'float4'::regtype, 'float8'::regtype)
     and a.attname::text ~ '^[A-Za-z_][A-Za-z0-9_]*$'
     and a.attname::text not in ('id', 'user_id', 'account_id', 'server_id', 'created_at', 'updated_at', 'last_activity_at')
   order by a.attnum
$$;

comment on function public.ts_mail_grantable_columns() is
  '우편 보상을 서버가 더할 수 있는 user_data 칸(숫자, 예약 칸 제외). 받기 지급과 운영 콘솔 아이템 카탈로그가 같은 판정을 쓴다.';

revoke all on function public.ts_mail_grantable_columns() from public, anon, authenticated;

-- 보상 키가 리스트·딕셔너리 데이터 필드(user_data 의 jsonb 칸)의 원소를 가리키면 그 칸·원소를 돌려준다.
-- 리스트는 `칸[번호]`(0부터), 딕셔너리는 `칸.키`(첫 점 뒤 전부가 키). 칸이 jsonb 가 아니면 줄이 없다.
create or replace function public.ts_mail_element_key(p_key text)
returns table (col text, is_list boolean, elem text)
language sql
stable
security definer
set search_path = public
as $$
  with m as (
    select regexp_match(p_key, '^([A-Za-z_][A-Za-z0-9_]*)\[(0|[1-9][0-9]{0,5})\]$') as l,
           regexp_match(p_key, '^([A-Za-z_][A-Za-z0-9_]*)\.(.+)$') as d
  ), x as (
    select m.l[1] as col, true as is_list, m.l[2] as elem from m where m.l is not null
    union all
    select m.d[1], false, m.d[2] from m where m.l is null and m.d is not null
  )
  select x.col, x.is_list, x.elem
    from x
   where exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.user_data'::regclass and a.attname = x.col
                    and a.attnum > 0 and not a.attisdropped and a.atttypid = 'jsonb'::regtype)
$$;

comment on function public.ts_mail_element_key(text) is
  '우편 보상 키가 리스트(칸[번호])·딕셔너리(칸.키) 데이터 필드의 원소를 가리키면 그 칸과 원소. 받기 지급과 아이템 카탈로그가 같은 판정을 쓴다.';

revoke all on function public.ts_mail_element_key(text) from public, anon, authenticated;

-- 리스트·딕셔너리 데이터 필드가 무엇을 담는지 — 운영 콘솔에서 정한 타입(4절 ts_user_data_field_type)이 있으면 그것으로,
-- 없으면 저장된 값 표본(최대 50줄)으로 본다.
-- list = 숫자 리스트, dict = 숫자 딕셔너리, other = 그 밖(값이 객체·글자이거나 모양이 섞임), null = 타입도 저장된 값도 없어 모름.
-- 콘솔 아이템 카탈로그가 원소 꼴 코드를 받을지·자동 지급으로 보일지 정한다. 실제 지급은 받을 때 SDK 의 원소 표로 다시 가른다.
create or replace function public.ts_mail_collection_kind(p_col text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_kind text;
  v_type text;
  m      text[];
  c_num  constant text := '(int|long|short|float|double|decimal)';
begin
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.user_data'::regclass and a.attname = p_col
                    and a.attnum > 0 and not a.attisdropped and a.atttypid = 'jsonb'::regtype) then
    return null;
  end if;

  -- 정한 타입: 원소가 숫자인 1차원 리스트·딕셔너리만 지급한다. 딕셔너리 키는 SDK 원소 표가 받는 글자·정수·열거형.
  -- 콘솔은 열거형·클래스 자리를 이름 없이 enum·class 로 적는다(이름은 클래스 생성기가 게임 코드 쪽에서 채운다).
  v_type := public.ts_user_data_field_type(p_col);
  if v_type is not null then
    if v_type ~ ('^AutoList<' || c_num || '>$') then
      return 'list';
    end if;
    m := regexp_match(v_type, '^AutoDict<([^,]+), ' || c_num || '>$');
    if m is not null and m[1] !~ '^(bool|byte|sbyte|short|ushort|uint|ulong|float|double|decimal|char|object|class|DateTime|DateTimeOffset|DateOnly|TimeOnly)$' then
      return 'dict';
    end if;
    return 'other';
  end if;

  execute format($f$
    with s as (
      select %1$I as v from public.user_data
       where %1$I is not null and jsonb_typeof(%1$I) in ('array', 'object')
       limit 50
    ), e as (
      select x.val
        from s, lateral (
          select value as val from jsonb_array_elements(case when jsonb_typeof(s.v) = 'array' then s.v else '[]'::jsonb end)
          union all
          select value from jsonb_each(case when jsonb_typeof(s.v) = 'object' then s.v else '{}'::jsonb end)
        ) x
    )
    select case
      when not exists (select 1 from s) then null
      when (select count(distinct jsonb_typeof(v)) from s) > 1 then 'other'
      when exists (select 1 from e where jsonb_typeof(val) not in ('number', 'null')) then 'other'
      when (select jsonb_typeof(v) from s limit 1) = 'array' then 'list'
      else 'dict' end
  $f$, p_col) into v_kind;
  return v_kind;
end;
$$;

comment on function public.ts_mail_collection_kind(text) is
  '리스트·딕셔너리 데이터 필드의 모양(list·dict·other, 모르면 null). 정한 타입이 있으면 그것으로, 없으면 저장된 값 표본으로. 아이템 카탈로그 판정용.';

revoke all on function public.ts_mail_collection_kind(text) from public, anon, authenticated;

-- 서버가 지급하는 보상 키인가 — 숫자 데이터 필드 이름이거나, 필드 모양(ts_mail_collection_kind — 콘솔에서 정한 타입,
-- 없으면 저장된 값)과 맞는 리스트·딕셔너리 원소 꼴. 모양을 모르면 원소 꼴은 받는다. 실제 지급은 받을 때 SDK 의 원소 표로 다시 가른다.
create or replace function public.ts_mail_grantable_key(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.ts_mail_grantable_columns() c where c = p_key)
      or exists (select 1 from public.ts_mail_element_key(p_key) k
                  where coalesce(public.ts_mail_collection_kind(k.col), case when k.is_list then 'list' else 'dict' end)
                        = case when k.is_list then 'list' else 'dict' end)
$$;

comment on function public.ts_mail_grantable_key(text) is
  '우편 보상 키를 서버가 지급하는가(숫자 데이터 필드 이름, 또는 필드 모양과 맞는 리스트·딕셔너리 원소 꼴). 아이템 카탈로그의 자동 지급 판정.';

revoke all on function public.ts_mail_grantable_key(text) from public, anon, authenticated;

-- 리스트·딕셔너리 원소 지급은 SDK 가 보낸 원소 표(p_element_spec)에 맞는 키만 한다. 서버는 게임의 C# 타입을 모르므로,
-- 표 없이 쓰면 값이 클래스인 칸에 숫자가 들어가 다음 로드가 깨지거나, 게임이 못 읽는 키에 쌓여 다음 저장에 덮인다.
-- 표: {"칸": {"list": true, "num": "int"}} 또는 {"칸": {"keys": ["이름", ...] | "int" | "any", "num": "long"}}.
-- num 은 원소의 숫자 종류(int·long·short·float·double·decimal) — 정수 종류는 범위를 넘으면 거절한다.
-- 표가 없으면(원소 지급을 모르는 옛 SDK) 원소 꼴 키는 지급하지 않고 받기를 되돌린다 — 그 빌드는 서버가 더한 원소를
-- 게임 안 값에 반영하지 못해, 다음 저장이 그 칸을 덮어 지급분이 사라진다. 우편은 남아 새 빌드에서 받는다.
drop function if exists public.ts_mail_grant_items(jsonb, text[]);
drop function if exists public.ts_mail_grant_items(jsonb, text[], boolean);

create or replace function public.ts_mail_grant_items(p_items jsonb, p_client_keys text[], p_element_spec jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  e         jsonb;
  v_key     text;
  v_rows    int;
  v_granted boolean;
  v_out     jsonb := '[]'::jsonb;
  v_col     text;
  v_is_list boolean;
  v_elem    text;
  v_spec    jsonb;
  v_keys    jsonb;
  v_num     text;
  v_doc     jsonb;
  v_cur     jsonb;
  v_new     numeric;
begin
  for e in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb))
  loop
    v_key := e->>'key';
    v_granted := false;

    -- 목록에 null 이 섞여도 "목록 밖"으로 본다 — 비교가 null 이면 지급도 처리기도 없이 받음 표시만 남는다.
    if not coalesce(v_key = any(coalesce(p_client_keys, '{}'::text[])), false) then
      if v_key is null then
        raise exception 'mail_item_handler_missing: %', v_key;
      end if;

      if exists (select 1 from public.ts_mail_grantable_columns() c where c = v_key) then
        execute format('update public.user_data set %1$I = coalesce(%1$I, 0) + $1 where account_id = $2', v_key)
          using (e->>'count')::int, v_uid;
        get diagnostics v_rows = row_count;
        -- 세이브를 한 번도 로드하지 않아 줄이 없다 — 받기를 되돌리고, 로드한 뒤 다시 받게 한다.
        if v_rows = 0 then
          raise exception 'user_save_not_ready';
        end if;
      else
        v_col := null;
        select k.col, k.is_list, k.elem into v_col, v_is_list, v_elem from public.ts_mail_element_key(v_key) k;
        v_spec := case when jsonb_typeof(p_element_spec) = 'object' then p_element_spec -> v_col end;
        if v_col is null or v_spec is null or jsonb_typeof(v_spec) <> 'object'
           or coalesce((v_spec->>'list')::boolean, false) <> v_is_list then
          raise exception 'mail_item_handler_missing: %', v_key;
        end if;

        v_num := v_spec->>'num';
        if v_num is null or v_num not in ('int', 'long', 'short', 'float', 'double', 'decimal') then
          raise exception 'mail_item_handler_missing: %', v_key;
        end if;

        if not v_is_list then
          -- 정수 키는 -0·앞자리 0 없이, 게임의 키 타입 범위 안만 — 넘는 키를 적으면 그 세이브를 다시 읽지 못한다.
          -- 0.4.3 전 SDK 는 long 키도 "int" 로 보내 그 빌드의 long 키는 int 범위까지만 받는다.
          v_keys := v_spec->'keys';
          if not coalesce(
                     (jsonb_typeof(v_keys) = 'array' and v_keys ? v_elem)
                  or (v_keys #>> '{}' = 'int'  and v_elem ~ '^(0|-?[1-9][0-9]{0,9})$'
                      and v_elem::numeric between -2147483648 and 2147483647)
                  or (v_keys #>> '{}' = 'long' and v_elem ~ '^(0|-?[1-9][0-9]{0,18})$'
                      and v_elem::numeric between -9223372036854775808 and 9223372036854775807)
                  or (v_keys #>> '{}' = 'any'), false) then
            raise exception 'mail_item_handler_missing: %', v_key;
          end if;
        end if;

        execute format('select %I from public.user_data where account_id = $1 for update', v_col)
          into v_doc using v_uid;
        get diagnostics v_rows = row_count;
        if v_rows = 0 then
          raise exception 'user_save_not_ready';
        end if;

        -- 리스트는 이미 있는 칸에만 더한다 — 서버가 칸을 늘리면 게임의 기본값 대신 빈 값이 들어간다.
        -- 딕셔너리는 없는 키를 새로 만든다. 원소가 숫자가 아니면 받기를 되돌린다.
        if v_is_list then
          if v_doc is null or jsonb_typeof(v_doc) <> 'array' or v_elem::int >= jsonb_array_length(v_doc) then
            raise exception 'mail_item_handler_missing: %', v_key;
          end if;
        elsif v_doc is null or jsonb_typeof(v_doc) = 'null' then
          v_doc := '{}'::jsonb;
        elsif jsonb_typeof(v_doc) <> 'object' then
          raise exception 'mail_item_handler_missing: %', v_key;
        end if;

        v_cur := v_doc #> array[v_elem];
        if v_cur is not null and jsonb_typeof(v_cur) not in ('number', 'null') then
          raise exception 'mail_item_handler_missing: %', v_key;
        end if;

        v_new := coalesce((v_cur #>> '{}')::numeric, 0) + (e->>'count')::int;
        if    (v_num = 'int'   and v_new not between -2147483648 and 2147483647)
           or (v_num = 'short' and v_new not between -32768 and 32767)
           or (v_num = 'long'  and v_new not between -9223372036854775808 and 9223372036854775807) then
          raise exception 'mail_item_handler_missing: %', v_key;
        end if;

        -- 정수 종류는 소수점 없이 쓴다 — 기존 값이 5.0 꼴이어도 8 로(8.0 이면 게임의 int 로드가 깨진다).
        v_doc := jsonb_set(v_doc, array[v_elem],
                           case when v_num in ('int', 'long', 'short') then to_jsonb(trunc(v_new)::bigint) else to_jsonb(v_new) end,
                           true);
        execute format('update public.user_data set %I = $1 where account_id = $2', v_col)
          using v_doc, v_uid;
      end if;
      v_granted := true;
    end if;

    v_out := v_out || jsonb_build_array(e || jsonb_build_object('granted', v_granted));
  end loop;

  return v_out;
end;
$$;

comment on function public.ts_mail_grant_items(jsonb, text[], jsonb) is
  '우편 받기 함수 전용: 처리기 키가 아닌 보상을 user_data 의 같은 이름 숫자 데이터 필드나 리스트·딕셔너리 원소(칸[번호]·칸.키)에 더하고 granted 표시를 붙여 돌려준다.';

revoke all on function public.ts_mail_grant_items(jsonb, text[], jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPC: 단일 메일 보상 일괄 수령 — 반환 jsonb 배열 [{index,key,count[,granted]}, ...] (빈 배열 = no-op)
-- ---------------------------------------------------------------------------
-- p_client_keys 가 null 이면(옛 빌드) 받음 표시만 하고 지급은 게임 처리기에 맡긴다. null 이 아니면 그 키를 뺀 보상은
-- 서버가 지급한다(ts_mail_grant_items). p_element_spec 은 리스트·딕셔너리 원소 지급을 아는 SDK(0.4.0~)가 보내는 원소 표다.
drop function if exists public.ts_claim_mail_items(uuid);
drop function if exists public.ts_claim_mail_items(uuid, text[]);
drop function if exists public.ts_claim_mail_items(uuid, text[], boolean);

create or replace function public.ts_claim_mail_items(
  p_mail_id        uuid,
  p_client_keys    text[]  default null,
  p_element_spec   jsonb   default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.mails%rowtype;
  elem jsonb;
  items_out jsonb;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into m from public.mails where id = p_mail_id for update;
  if not found then
    raise exception 'mail_not_found';
  end if;

  if m.account_id is null or m.account_id <> auth.uid() then
    raise exception 'forbidden';
  end if;

  if not exists (
    select 1 from public.user_profiles p
    where p.account_id = auth.uid()
      and p.user_id = m.user_id
      and p.server_id is not null
      and p.server_id = public.auth_user_server_id()
  ) then
    raise exception 'forbidden_server';
  end if;

  if m.deleted_at is not null then
    raise exception 'mail_deleted';
  end if;

  if m.expires_at <= now() then
    raise exception 'mail_expired';
  end if;

  if m.items is null or jsonb_typeof(m.items) <> 'array' or jsonb_array_length(m.items) = 0 then
    return '[]'::jsonb;
  end if;

  if m.items_claimed_at is not null then
    raise exception 'already_claimed';
  end if;

  for elem in select * from jsonb_array_elements(m.items)
  loop
    if trim(coalesce(elem->>'key', '')) = '' then
      raise exception 'invalid_items_payload';
    end if;
    begin
      if (elem->>'count')::int is null or (elem->>'count')::int <= 0 then
        raise exception 'invalid_items_payload';
      end if;
    exception
      when others then
        raise exception 'invalid_items_payload';
    end;
  end loop;

  update public.mails
  set items_claimed_at = now()
  where id = p_mail_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'index', (t.ord::int - 1),
        'key', t.e->>'key',
        'count', (t.e->>'count')::int
      )
      order by t.ord
    ),
    '[]'::jsonb
  )
  into items_out
  from jsonb_array_elements(m.items) with ordinality as t(e, ord);

  if p_client_keys is not null then
    items_out := public.ts_mail_grant_items(items_out, p_client_keys, p_element_spec);
  end if;

  return items_out;
end;
$$;

comment on function public.ts_claim_mail_items(uuid, text[], jsonb) is
  '본인·프로필 서버 일치 메일 보상 전부 수령(items_claimed_at). p_client_keys 가 있으면 그 밖의 보상은 숫자 데이터 필드(p_element_spec 이 있으면 그 표에 맞는 리스트·딕셔너리 원소도)에 서버가 지급. items 비면 [] 반환(no-op). SECURITY DEFINER.';

revoke all on function public.ts_claim_mail_items(uuid, text[], jsonb) from public, anon, authenticated;
grant execute on function public.ts_claim_mail_items(uuid, text[], jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: 우편함 전체 일괄 수령 — 반환 [{mail_id, items:[{index,key,count[,granted]},...]}, ...]
-- ---------------------------------------------------------------------------
-- p_client_keys·p_element_spec 은 ts_claim_mail_items 와 같다. 한 우편이라도 지급할 수 없는 키가 있으면 전체를 되돌린다.
-- 단 리스트·딕셔너리 원소 키 때문에 지급할 수 없는 우편은 건너뛰고(받지 않은 채 남김) 나머지를 받는다 — 원소를 모르는
-- 0.3.x 빌드나 리스트에 없는 칸을 가리킨 우편 하나가 그 플레이어의 전체 받기를 만료 때까지 막지 않게.
-- 0.2.x 빌드는 처리기 없는 보상이 든 우편이 하나라도 있으면 게임 쪽에서 전체 받기를 멈춰 여기까지 오지 않는다.
-- 한 우편에서 먼저 난 오류의 키로 가르므로, 처리기 없는 보통 키가 원소 키보다 앞에 있으면 전체 받기가 실패한다.
drop function if exists public.ts_claim_all_mail_items();
drop function if exists public.ts_claim_all_mail_items(text);
drop function if exists public.ts_claim_all_mail_items(text, text[]);
drop function if exists public.ts_claim_all_mail_items(text, text[], boolean);

create or replace function public.ts_claim_all_mail_items(
  p_category       text    default null,
  p_client_keys    text[]  default null,
  p_element_spec   jsonb   default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  elem jsonb;
  items_out jsonb;
  acc jsonb := '[]'::jsonb;
  one_mail jsonb;
  v_category text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  v_category := nullif(btrim(p_category), '');

  -- 한 루프에서 검증·갱신·결과 누적(행 잠금 유지)
  for r in
    select m.id, m.items
    from public.mails m
    where m.account_id = auth.uid()
      and m.deleted_at is null
      and m.expires_at > now()
      and m.items_claimed_at is null
      and m.items is not null
      and jsonb_typeof(m.items) = 'array'
      and jsonb_array_length(m.items) > 0
      and (v_category is null or m.category = v_category)
      and exists (
        select 1 from public.user_profiles p
        where p.account_id = auth.uid()
          and p.user_id = m.user_id
          and p.server_id is not null
          and p.server_id = public.auth_user_server_id()
      )
    order by m.created_at asc
    for update of m
  loop
    for elem in select * from jsonb_array_elements(r.items)
    loop
      if trim(coalesce(elem->>'key', '')) = '' then
        raise exception 'invalid_items_payload';
      end if;
      begin
        if (elem->>'count')::int is null or (elem->>'count')::int <= 0 then
          raise exception 'invalid_items_payload';
        end if;
      exception
        when others then
          raise exception 'invalid_items_payload';
      end;
    end loop;

    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'index', (t.ord::int - 1),
          'key', t.e->>'key',
          'count', (t.e->>'count')::int
        )
        order by t.ord
      ),
      '[]'::jsonb
    )
    into items_out
    from jsonb_array_elements(r.items) with ordinality as t(e, ord);

    begin
      update public.mails
      set items_claimed_at = now()
      where id = r.id;

      if p_client_keys is not null then
        items_out := public.ts_mail_grant_items(items_out, p_client_keys, p_element_spec);
      end if;
    exception when raise_exception then
      -- 원소 키 때문에 못 받는 우편은 받음 표시·지급을 이 우편만 되돌리고 건너뛴다. 그 밖의 실패는 지금처럼 전체를 되돌린다.
      if sqlerrm like 'mail_item_handler_missing: %'
         and exists (select 1 from public.ts_mail_element_key(substr(sqlerrm, length('mail_item_handler_missing: ') + 1))) then
        continue;
      end if;
      raise;
    end;

    one_mail := jsonb_build_object('mail_id', r.id::text, 'items', items_out);
    acc := acc || jsonb_build_array(one_mail);
  end loop;

  return acc;
end;
$$;

comment on function public.ts_claim_all_mail_items(text, text[], jsonb) is
  '미수령 보상 메일 전부 일괄 수령(items_claimed_at). p_category=null이면 전체 분류. p_client_keys 가 있으면 그 밖의 보상은 숫자 데이터 필드(p_element_spec 이 있으면 그 표에 맞는 리스트·딕셔너리 원소도)에 서버가 지급. SECURITY DEFINER.';

revoke all on function public.ts_claim_all_mail_items(text, text[], jsonb) from public, anon, authenticated;
grant execute on function public.ts_claim_all_mail_items(text, text[], jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: 플레이어 소프트 삭제 (미수령 보상 있으면 거부)
-- ---------------------------------------------------------------------------
create or replace function public.ts_delete_mail_for_user(p_mail_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.mails%rowtype;
  has_reward boolean;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into m from public.mails where id = p_mail_id for update;
  if not found then
    raise exception 'mail_not_found';
  end if;

  if m.account_id is null or m.account_id <> auth.uid() then
    raise exception 'forbidden';
  end if;

  if not exists (
    select 1 from public.user_profiles p
    where p.account_id = auth.uid()
      and p.user_id = m.user_id
      and p.server_id is not null
      and p.server_id = public.auth_user_server_id()
  ) then
    raise exception 'forbidden_server';
  end if;

  if m.deleted_at is not null then
    return;
  end if;

  has_reward :=
    m.items is not null
    and jsonb_typeof(m.items) = 'array'
    and jsonb_array_length(m.items) > 0;

  -- 기한이 지난 우편은 받을 수 없으니 보상이 남아 있어도 지울 수 있다. 막으면 보관 기간 동안
  -- 받지도 지우지도 못하는 줄이 목록에 남는다.
  if has_reward and m.items_claimed_at is null and m.expires_at > now() then
    raise exception 'cannot_delete_unclaimed';
  end if;

  update public.mails set deleted_at = now() where id = p_mail_id;
end;
$$;

comment on function public.ts_delete_mail_for_user(uuid) is
  '우편함에서 숨김. 기한 안의 보상 미수령이면 거부(만료 우편은 허용). SECURITY DEFINER.';

revoke all on function public.ts_delete_mail_for_user(uuid) from public;
grant execute on function public.ts_delete_mail_for_user(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: 수령한 우편 일괄 소프트 삭제 (미수령 = items_claimed_at is null 은 제외)
-- ---------------------------------------------------------------------------
drop function if exists public.ts_delete_read_mails_for_user();
drop function if exists public.ts_delete_read_mails_for_user(text);
drop function if exists public.ts_delete_claimed_mails_for_user();

create or replace function public.ts_delete_claimed_mails_for_user(p_category text default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  v_category text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  v_category := nullif(btrim(p_category), '');

  with victims as (
    select m.id
    from public.mails m
    where m.account_id = auth.uid()
      and m.deleted_at is null
      -- 받은 우편만. 기한이 지난 미수령 우편은 넣지 않는다 — 게임이 우편함을 열 때마다 이 함수를 부르면
      -- 보관 기간 동안 "기한 만료"로 보여야 할 줄이 열자마자 사라진다(2026-10-19 DefenceR 에서 실제로 그랬다).
      -- 만료 우편은 보관 기간이 끝나면 ts_cleanup_expired_mails 가 지운다.
      and m.items_claimed_at is not null
      and (v_category is null or m.category = v_category)
      and exists (
        select 1 from public.user_profiles p
        where p.account_id = auth.uid()
          and p.user_id = m.user_id
          and p.server_id is not null
          and p.server_id = public.auth_user_server_id()
      )
  )
  update public.mails u
  set deleted_at = now()
  from victims v
  where u.id = v.id;

  get diagnostics n = row_count;
  return coalesce(n, 0);
end;
$$;

comment on function public.ts_delete_claimed_mails_for_user(text) is
  '수령한(items_claimed_at) 메일만 일괄 숨김. 미수령(만료 포함)은 제외. p_category=null이면 전체 분류. 반환: 처리 행 수. SECURITY DEFINER.';

revoke all on function public.ts_delete_claimed_mails_for_user(text) from public;
grant execute on function public.ts_delete_claimed_mails_for_user(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 만료 메일 하드 삭제 (서비스 롤·cron 전용)
-- ---------------------------------------------------------------------------
create or replace function public.ts_cleanup_expired_mails(p_batch int default 500)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  v_cutoff timestamptz;
begin
  if p_batch is null or p_batch < 1 then
    p_batch := 500;
  end if;
  if p_batch > 10000 then
    p_batch := 10000;
  end if;

  -- 보관 기간이 지난 것만 지운다. 크론이 하루 한 번이라 실제 삭제는 최대 하루 늦지만, 그 사이에도
  -- mails_select_own 이 같은 기준으로 목록에서 빼므로 게임에는 보관 일수대로 보인다.
  select now() - make_interval(days => c.expired_retention_days) into v_cutoff
    from public.ts_mail_settings() c;

  delete from public.mails
  where id in (
    select m.id
    from public.mails m
    where m.expires_at < v_cutoff
    limit p_batch
  );

  get diagnostics n = row_count;
  return n;
end;
$$;

comment on function public.ts_cleanup_expired_mails(int) is
  '만료 후 보관 기간(mail_settings.expired_retention_days)이 지난 메일을 배치 삭제. service_role 전용 호출 권장.';

revoke all on function public.ts_cleanup_expired_mails(int) from public;
grant execute on function public.ts_cleanup_expired_mails(int) to service_role;

-- ---------------------------------------------------------------------------
-- 우편함 배지: 미수령 메일 수 (items_claimed_at is null — 미열람 텍스트 + 미수령 보상)
-- ---------------------------------------------------------------------------
create or replace function public.ts_mail_inbox_counts()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_unclaimed int;
  v_by_category jsonb;
begin
  if auth.uid() is null then
    return null;
  end if;

  with my_mails as (
    select m.category, m.items_claimed_at
    from public.mails m
    where m.account_id = auth.uid()
      and m.deleted_at is null
      and m.expires_at > now()
      and exists (
        select 1
        from public.user_profiles p
        where p.account_id = auth.uid()
          and p.user_id = m.user_id
          and p.server_id is not null
          and p.server_id = public.auth_user_server_id()
      )
  ),
  per_category as (
    select category,
           count(*) filter (where items_claimed_at is null)::int as unclaimed
    from my_mails
    group by category
  )
  select
    coalesce(sum(unclaimed), 0)::int,
    coalesce(
      jsonb_object_agg(category, jsonb_build_object('unclaimed', unclaimed)),
      '{}'::jsonb
    )
  into v_unclaimed, v_by_category
  from per_category;

  return jsonb_build_object(
    'unclaimed', v_unclaimed,
    'by_category', v_by_category
  );
end;
$$;

comment on function public.ts_mail_inbox_counts() is
  '미수령 메일 개수(items_claimed_at is null, 전체 집계) + by_category 분류별 세부 내역. SECURITY DEFINER.';

revoke all on function public.ts_mail_inbox_counts() from public;
grant execute on function public.ts_mail_inbox_counts() to authenticated;

-- ---------------------------------------------------------------------------
-- 우편함 쓰기 권한 강화 — 클라이언트(authenticated) 직접 INSERT/UPDATE/DELETE 차단
-- ---------------------------------------------------------------------------
-- 우편 변경은 RPC(ts_view_mail_for_user, ts_claim_*, ts_delete_*)만 쓰도록 좁힙니다.
-- [시스템 메일 발송은 service_role / SQL Editor / Edge Function만 사용해야 합니다]
-- 롤백: grant insert, update, delete on table public.mails to authenticated;

-- 직접 UPDATE 경로 제거 (읽음·수령·삭제는 전부 SECURITY DEFINER RPC)
drop policy if exists "mails_update_own" on public.mails;

revoke insert, update, delete on table public.mails from authenticated;

-- anon 은 보통 mails 미사용. 목록 REST가 anon 이면 아래 한 줄 대신 grant select 만 조정.
revoke all on table public.mails from anon;

grant select on table public.mails to authenticated;

-- ---------------------------------------------------------------------------
-- 본인에게 우편 — 게임이 플레이어 자신에게 우편을 보낸다(접속 때 소급 보상 등, SDK SendMailToSelfAsync).
-- 받을 때는 다른 우편과 같다(ts_claim_*). 플레이어가 직접 부르는 함수라 조작한 앱도 부를 수 있다 — 그래서:
--  · 보호 필드(4절 ts_protected_fields)에 더하는 아이템은 거절한다. 받기 때 서버가 더하므로 막지 않으면 보호를 우회한다.
--    보호하지 않은 필드는 플레이어가 원래 직접 쓸 수 있어 새로 열리는 길이 아니다.
--  · 같은 계정은 24시간에 50통까지 — 우편함을 채우는 반복 호출을 막는다.
--  · 게임이 키(p_once_key)를 주면 계정마다 그 키로 한 번만 보낸다 — 재설치·다른 기기에서도 두 번 받지 않게.
-- ---------------------------------------------------------------------------
create table if not exists public.mail_self_once (
  account_id uuid        not null references auth.users (id) on delete cascade,
  once_key   text        not null check (char_length(once_key) between 1 and 100),
  mail_id    uuid,
  created_at timestamptz not null default now(),
  primary key (account_id, once_key)
);
alter table public.mail_self_once enable row level security;
revoke all on table public.mail_self_once from anon, authenticated;

create index if not exists mails_self_recent_idx on public.mails (account_id, created_at) where sender_type = 'self';

create or replace function public.ts_mail_send_to_self(
  p_title        text,
  p_content      text  default '',
  p_items        jsonb default null,
  p_expires_days int   default 30,
  p_category     text  default 'default',
  p_once_key     text  default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_user  text;
  v_item  jsonb;
  v_key   text;
  v_base  text;
  v_mail  uuid;
  v_once  text := nullif(btrim(coalesce(p_once_key, '')), '');
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  select p.user_id into v_user from public.user_profiles p where p.account_id = v_uid;
  if v_user is null then
    raise exception 'mail_invalid: profile';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 100
     or char_length(coalesce(p_content, '')) > 2000
     or coalesce(p_expires_days, 0) not between 1 and 365
     or char_length(coalesce(v_once, '')) > 100 then
    raise exception 'mail_invalid: fields';
  end if;

  if p_items is not null then
    if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 20 then
      raise exception 'mail_invalid: items';
    end if;
    for v_item in select value from jsonb_array_elements(p_items) as t(value) loop
      v_key := btrim(coalesce(v_item->>'key', ''));
      if v_key = '' or (v_item->>'count') is null or (v_item->>'count') !~ '^[0-9]{1,9}$' or (v_item->>'count')::int <= 0 then
        raise exception 'mail_invalid: items';
      end if;
      -- 원소 키(칸[번호]·칸.키)는 앞 칸 이름으로 본다.
      v_base := split_part(split_part(v_key, '[', 1), '.', 1);
      if exists (select 1 from public.ts_protected_fields f where f.table_name = 'user_data' and f.column_name = v_base) then
        raise exception 'mail_item_protected: %', v_key;
      end if;
    end loop;
  end if;

  if (select count(*) from public.mails m
       where m.account_id = v_uid and m.sender_type = 'self' and m.created_at > now() - interval '24 hours') >= 50 then
    raise exception 'mail_send_limited';
  end if;

  if v_once is not null then
    insert into public.mail_self_once (account_id, once_key) values (v_uid, v_once) on conflict do nothing;
    if not found then
      raise exception 'mail_already_sent';
    end if;
  end if;

  insert into public.mails (account_id, user_id, sender_type, title, content, expires_at, created_at, items, category)
  values (v_uid, v_user, 'self', btrim(p_title), coalesce(p_content, ''),
          now() + make_interval(days => p_expires_days), now(),
          case when p_items is null or jsonb_array_length(p_items) = 0 then null else p_items end,
          coalesce(nullif(btrim(p_category), ''), 'default'))
  returning id into v_mail;

  if v_once is not null then
    update public.mail_self_once set mail_id = v_mail where account_id = v_uid and once_key = v_once;
  end if;
  return v_mail;
end;
$$;

comment on function public.ts_mail_send_to_self(text, text, jsonb, int, text, text) is
  '게임이 플레이어 자신에게 우편을 보낸다. 보호 필드 아이템 거절·24시간 50통·키당 한 번.';
revoke all on function public.ts_mail_send_to_self(text, text, jsonb, int, text, text) from public, anon, authenticated;
grant execute on function public.ts_mail_send_to_self(text, text, jsonb, int, text, text) to authenticated;


-- #############################################################################
-- 07. 인앱 결제 영수증
-- #############################################################################

-- 인앱 결제 영수증 서버 검증 결과를 기록합니다.
-- INSERT는 Edge Function(service_role)만 수행하며, 클라이언트는 본인 내역 조회만 가능합니다.
-- purchase_token UNIQUE 제약으로 동일 영수증의 이중 지급을 DB 수준에서 차단합니다.
--
-- =============================================================================
-- 인앱 구매 영수증 검증 기록 테이블 (Google Play + Apple App Store)
-- 선행: 없음 (auth.users 참조만 필요)
--
-- 동일 purchase_token 이중 처리를 DB UNIQUE 제약으로 차단합니다.
-- INSERT는 purchase-verify-google / purchase-verify-apple Edge Function만 수행합니다.
-- Edge Function은 service_role 키로 실행되므로 RLS를 우회합니다.
-- 클라이언트에는 SELECT(본인 내역)만 허용합니다.
-- =============================================================================

create table if not exists public.purchases (
  id              bigint generated always as identity primary key,
  account_id      uuid references auth.users(id) on delete set null,
  user_id         text,
  product_id      text        not null,
  purchase_token  text        not null unique,  -- Google: purchaseToken / Apple: transaction_id
  order_id        text,                         -- Google: orderId / Apple: transaction_id
  package_name    text        not null,         -- Google: packageName / Apple: bundleId
  store           text        not null default 'google_play',  -- 'google_play' | 'apple_app_store'
  verified_at     timestamptz not null default now()
);

-- 기존 테이블이 있는 경우 컬럼 추가 (기존 데이터 영향 없음)
alter table public.purchases
  add column if not exists store          text   not null default 'google_play',
  add column if not exists price_amount     bigint,     -- 결제 금액(micros = 주 단위 ×1,000,000, price_currency 기준). 내부용
  add column if not exists price_currency   text,       -- ISO 4217 통화 코드 (예: "KRW", "USD")
  add column if not exists price_amount_krw bigint,     -- KRW 환산 금액(원, 정수). 매출 확인용 — 결제 날짜 환율(fx_rates). null = 금액·환율을 아직 모름
  add column if not exists granted_at       timestamptz, -- 게임이 실제로 아이템을 지급 완료한 시각. null = 아직 미지급
  -- 시험 결제. 애플 Sandbox(TestFlight·앱 심사 포함), 구글 라이선스 테스트 계정. null = 이 칸이 생기기 전 기록이라 모름(실제로 센다).
  -- 매출·대시보드·누적 결제액(total_paid_krw)에서 뺀다 — 진짜 돈이 아니다.
  add column if not exists is_test          boolean,
  -- 무료 결제 — 구글 프로모션 코드·광고 보상(purchaseType 1·2). 시험은 아니지만 돈을 낸 게 아니라 매출·누적 결제액에서 뺀다.
  add column if not exists is_free          boolean,
  -- 시험 여부를 구글에 마지막으로 물어본 시각(purchase-refund-sync-google). 답을 못 받은 건을 한동안 뒤로 미루는 데 쓴다.
  add column if not exists test_checked_at  timestamptz,
  -- 결제 금액을 애플에 마지막으로 물어본 시각(옛 방식 iOS 결제 — 영수증에 가격이 없다). purchase-price-sync 가
  -- 답을 못 받은 건을 한동안 뒤로 미루는 데 쓴다.
  add column if not exists price_checked_at timestamptz;

create index if not exists purchases_is_test_idx on public.purchases (verified_at desc) where is_test;
-- 시험 여부를 모르는 결제만 담은 색인 — 재확인이 다 끝나 0건이 된 뒤에도 매일 결제 표 전체를 훑지 않게.
create index if not exists purchases_test_unknown_idx on public.purchases (test_checked_at nulls first, verified_at desc) where is_test is null;
-- 금액이나 원화 값이 빈 결제만 담은 색인 — purchase-price-sync 가 매일 결제 표 전체를 훑지 않게.
-- 금액을 애플에 물어 채우는 건 애플 결제뿐이라 애플만 담는다. 구글 결제는 물을 곳이 없어 확인 시각이 늘 비어 있으므로,
-- 섞이면 색인 맨 앞에 쌓여 매일 건너뛰며 읽게 된다(옛 이름의 색인이 그랬다).
drop index if exists public.purchases_price_unknown_idx;
create index if not exists purchases_apple_price_unknown_idx on public.purchases (price_checked_at nulls first, verified_at desc)
  where price_amount is null and store = 'apple_app_store';
create index if not exists purchases_krw_unknown_idx on public.purchases (verified_at) where price_amount is not null and price_amount_krw is null;

-- 가입 플랫폼 추정(2절 user_profiles.signup_platform) — 결제 기록을 근거로 쓰므로 이 표가 생긴 뒤에 둔다.
-- 2절에서 가입한 날의 기록으로 채우고도 남은 옛 계정은 남아 있는 가장 이른 흔적으로 채운다: 첫 접속 기록의 플랫폼과
-- 첫 결제의 스토어 중 이른 쪽, 둘 다 없으면 지금 로그인 플랫폼. 가입 뒤 기기를 바꾼 계정은 틀릴 수 있지만
-- "알 수 없음"을 남기지 않기로 했다(2026-10-29 사용자 결정 — 처음엔 비워 두다가 같은 날 바꿈).
update public.user_profiles p
   set signup_platform = e.platform
  from (select p2.account_id,
               coalesce((select x.platform from (
                           select a.day::timestamptz as at, a.platform
                             from public.user_daily_activity a
                            where a.account_id = p2.account_id and a.platform is not null
                           union all
                           select pu.verified_at,
                                  case pu.store when 'google_play' then 'android' when 'apple_app_store' then 'ios' end
                             from public.purchases pu
                            where pu.account_id = p2.account_id) x
                         where x.platform is not null order by x.at limit 1),
                        nullif(p2.platform, '')) as platform
          from public.user_profiles p2
         where p2.signup_platform is null and p2.account_id is not null) e
 where p.account_id = e.account_id and e.platform is not null;
update public.user_daily_activity a
   set signup_platform = p.signup_platform
  from public.user_profiles p
 where p.account_id = a.account_id and a.signup_platform is null and p.signup_platform is not null;
-- 프로필이 없는(탈퇴로 지워진) 계정의 일별 기록은 그 계정의 첫 접속 플랫폼으로 채운다.
update public.user_daily_activity a
   set signup_platform = f.platform
  from (select distinct on (account_id) account_id, platform
          from public.user_daily_activity
         where platform is not null
         order by account_id, day) f
 where a.account_id = f.account_id and a.signup_platform is null;

-- 원화 환산용 환율표. purchase-price-sync 가 하루 한 번 Frankfurter(키 없음, 중앙은행·공식 출처 환율)에서
-- 원화 기준 전체 통화를 받아 둔다. 결제를 확인할 때는 결제 날짜 이전 4일 안의 가장 가까운 값을 쓰고, 표에 없는
-- 통화·날짜는 그때 물어 여기 남긴다. 통화마다 하루 한 줄이라 쌓여도 작다(1년 약 6만 줄) — 지우지 않는다.
create table if not exists public.fx_rates (
  currency     text    not null,          -- ISO 4217 (예: "USD")
  rate_date    date    not null,          -- 환율 출처가 발표한 날짜
  krw_per_unit numeric not null check (krw_per_unit > 0), -- 그 통화 1단위가 몇 원인지
  fetched_at   timestamptz not null default now(),
  primary key (currency, rate_date)
);

alter table public.fx_rates enable row level security;
revoke all on table public.fx_rates from anon, authenticated;

-- 검증 함수는 완료된 구매만 기록하므로 상태 컬럼은 사용하지 않는다(기존 설치본 정리).
alter table public.purchases drop column if exists purchase_state;

-- 어드민 영수증 검증 화면은 verified_at 내림차순 정렬 + 기간 필터가 기본이고,
-- 계정·주문번호로 검색한다. 결제 기록은 삭제되지 않고 계속 쌓이므로 인덱스가 없으면 갈수록 느려진다.
create index if not exists purchases_verified_at_idx on public.purchases (verified_at desc);
create index if not exists purchases_account_id_idx  on public.purchases (account_id) where account_id is not null;
create index if not exists purchases_order_id_idx    on public.purchases (order_id)   where order_id is not null;
-- 어드민 화면의 상점 목록(DISTINCT store)이 힙 대신 인덱스만 읽도록.
create index if not exists purchases_store_idx       on public.purchases (store);

alter table public.purchases enable row level security;

-- 본인 구매 내역 조회만 허용. INSERT는 purchase-verify Edge Function이 service_role로만 처리한다.
-- (유저 직접 INSERT 정책을 두지 않아 가짜 결제 기록·total_paid_krw 조작을 차단)
drop policy if exists "users_insert_own_purchases" on public.purchases;
drop policy if exists "users_read_own_purchases" on public.purchases;
create policy "users_read_own_purchases"
  on public.purchases for select
  using (account_id = auth.uid());

-- =============================================================================
-- 결제 완료 시 user_profiles.total_paid_krw 원자적 증분 트리거
-- 선행: 02_profiles.sql (user_profiles.total_paid_krw 컬럼)
-- =============================================================================

create or replace function public.ts_after_purchase_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 기록될 때 이미 환불된 결제(환불 알림이 먼저 온 경우)·시험·무료 결제는 누적 결제액에 넣지 않는다.
  -- 몫 계산은 기록된 뒤 바뀔 때(ts_after_purchase_paid_change)와 같은 함수를 쓴다.
  if public.ts_purchase_paid_share(new.price_amount_krw, new.refunded_at, new.is_test, new.is_free) > 0 then
    update public.user_profiles
       set total_paid_krw = total_paid_krw + new.price_amount_krw
     where account_id = new.account_id;
  end if;
  return new;
end;
$$;

comment on function public.ts_after_purchase_insert() is
  'purchases INSERT 후 user_profiles.total_paid_krw를 price_amount_krw만큼 증분. SECURITY DEFINER.';

drop trigger if exists tr_after_purchase_insert on public.purchases;
create trigger tr_after_purchase_insert
  after insert on public.purchases
  for each row execute function public.ts_after_purchase_insert();

-- 기존 결제 데이터 초기화 (마이그레이션 1회 실행, 이후 불필요)
-- UPDATE public.user_profiles p
--    SET total_paid_krw = COALESCE((
--      SELECT SUM(pu.price_amount_krw)
--      FROM public.purchases pu
--      WHERE pu.account_id = p.account_id
--        AND pu.price_amount_krw IS NOT NULL
--        AND pu.refunded_at IS NULL
--    ), 0);

-- =============================================================================
-- 지급 완료 기록 RPC
-- 선행: 없음 (purchases.granted_at 컬럼만 필요)
--
-- onGrant 콜백이 true를 반환하면 SDK가 내부적으로 이 RPC를 호출해 orderId를 지급 완료로
-- 표시합니다. 게임 코드가 직접 부르는 API가 아닙니다(SupabaseIAP 파사드 내부 전용).
-- 소모품은 "이미 가지고 있는지"로 중복 지급을 판단할 수 없어, 서버가 주문 단위로 지급
-- 여부를 기억해 두었다가 재처리 시 onGrant에 alreadyGranted로 알려줍니다.
-- =============================================================================

-- 반환 타입 변경(void → boolean) 시 CREATE OR REPLACE로는 안 바뀌므로 먼저 지운다.
drop function if exists public.ts_mark_purchase_granted(text);

create or replace function public.ts_mark_purchase_granted(p_order_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count integer;
begin
  update public.purchases
     set granted_at = now()
   where order_id = p_order_id
     and account_id = auth.uid()
     and granted_at is null;

  -- 호출 계정과 주문 소유 계정이 다르면(계정 전환 중 호출 등) 0행 갱신 — 호출부가 구분할 수 있게 알린다.
  get diagnostics v_row_count = row_count;
  return v_row_count > 0;
end;
$$;

comment on function public.ts_mark_purchase_granted(text) is
  '주문 orderId를 지급 완료로 표시. onGrant가 true를 반환하면 SDK가 내부적으로 호출. SECURITY DEFINER, 본인 소유 주문만 갱신. 반환값은 실제 갱신 행 존재 여부.';

revoke all on function public.ts_mark_purchase_granted(text) from public, anon, authenticated;
grant execute on function public.ts_mark_purchase_granted(text) to authenticated;

-- =============================================================================
-- 환불 기록
--
-- 스토어가 환불한 결제를 표시한다. 애플은 purchase-notify-apple 이 환불 알림을 받아서,
-- 구글은 purchase-refund-sync-google 이 하루 한 번 환불 목록을 가져와서 ts_purchase_set_refund 를 부른다.
-- 기록만 한다 — 차단·아이템 회수는 운영자가 보고 정한다. 행을 지우지 않으므로 환불이 다시
-- 취소되면(애플 REFUND_REVERSED) refunded_at 만 비운다.
-- =============================================================================

alter table public.purchases
  add column if not exists refunded_at   timestamptz,  -- 스토어가 환불한 시각. null = 환불 안 됨
  add column if not exists refund_reason text;          -- 스토어가 준 사유 원문(애플 revocationReason · 구글 voidedReason)

create index if not exists purchases_refunded_idx on public.purchases (account_id) where refunded_at is not null;

-- 결제 한 건이 누적 결제액(total_paid_krw)에 들어가는 몫. 환불·시험·무료면 0.
-- 결제 기록·환불·시험 표시·무료 표시가 어떤 순서로, 한꺼번에 바뀌어도 "바뀐 뒤 몫 − 바뀌기 전 몫"만 더하면 맞는다.
create or replace function public.ts_purchase_paid_share(p_krw bigint, p_refunded_at timestamptz, p_is_test boolean, p_is_free boolean)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case when coalesce(p_krw, 0) > 0 and p_refunded_at is null and p_is_test is not true and p_is_free is not true
              then p_krw else 0 end;
$$;

revoke all on function public.ts_purchase_paid_share(bigint, timestamptz, boolean, boolean) from public, anon, authenticated;

-- 누적 결제액은 환불·시험·무료를 뺀 값이다. 기록된 뒤 그 칸들이 바뀌면 차이만큼 맞춘다.
-- 탈퇴로 계정 연결이 끊긴 결제(account_id null)는 남은 탈퇴 프로필을 user_id 로 찾되, 딱 하나일 때만 맞춘다 —
-- 같은 구글·애플 계정으로 탈퇴·재가입을 되풀이하면(QA 계정) 같은 user_id 의 탈퇴 프로필이 여럿 생겨 어느 쪽 결제인지 모른다.
create or replace function public.ts_after_purchase_paid_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_delta bigint;
  v_n     int;
begin
  v_delta := public.ts_purchase_paid_share(new.price_amount_krw, new.refunded_at, new.is_test, new.is_free)
           - public.ts_purchase_paid_share(old.price_amount_krw, old.refunded_at, old.is_test, old.is_free);
  if v_delta = 0 then
    return new;
  end if;
  if new.account_id is not null then
    update public.user_profiles
       set total_paid_krw = greatest(total_paid_krw + v_delta, 0)
     where account_id = new.account_id;
  elsif new.user_id is not null then
    select count(*) into v_n from public.user_profiles where account_id is null and user_id = new.user_id;
    if v_n = 1 then
      update public.user_profiles
         set total_paid_krw = greatest(total_paid_krw + v_delta, 0)
       where account_id is null and user_id = new.user_id;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.ts_after_purchase_paid_change() from public, anon, authenticated;

-- 예전에 환불·시험 표시를 따로 보던 트리거 둘을 하나로 합쳤다(둘이 한꺼번에 바뀌면 서로 몰라 계산이 어긋났다).
drop trigger if exists tr_after_purchase_refund on public.purchases;
drop trigger if exists tr_after_purchase_test_change on public.purchases;
drop function if exists public.ts_after_purchase_refund();
drop function if exists public.ts_after_purchase_test_change();
drop trigger if exists tr_after_purchase_paid_change on public.purchases;
create trigger tr_after_purchase_paid_change
  after update of refunded_at, is_test, is_free, price_amount_krw on public.purchases
  for each row execute function public.ts_after_purchase_paid_change();

-- 스토어별 마지막 확인 상태. 애플은 알림을 받은 시각, 구글은 목록을 가져온 시각.
-- 'price_sync' 는 환율표 저장·빈 금액 채우기(purchase-price-sync)의 마지막 실행이다.
-- 실패도 남긴다 — 조용히 멈춘 것과 환불이 없는 것을 운영 콘솔에서 구분하려는 것.
create table if not exists public.purchase_refund_sync (
  store            text primary key,      -- 'google_play' | 'apple_app_store' | 'price_sync' | 'auth_sync' | 'support_retention'(22절)
  last_started_at  timestamptz,
  last_finished_at timestamptz,
  last_ok          boolean,
  last_message     text,
  last_marked      int not null default 0  -- 이번에 새로 환불로 표시한 건수
);

alter table public.purchase_refund_sync enable row level security;
revoke all on table public.purchase_refund_sync from anon, authenticated;

-- 애플 환불 알림은 한 번만 온다(200 을 받으면 다시 안 보낸다). 유저가 결제하고 게임을 열기 전에 환불되면
-- 알림이 결제 기록보다 먼저 와서 바꿀 행이 없다. 그래서 알림의 마지막 상태를 여기 남겨 두고, 결제가
-- 기록될 때(tr_before_purchase_insert_refund) 붙인다. event_at 은 애플이 서명한 시각 — 재전송으로 순서가
-- 뒤바뀐 알림(환불 → 환불 취소 → 늦게 다시 온 환불)이 최종 상태를 거꾸로 만들지 않게 비교한다.
create table if not exists public.purchase_refund_events (
  store          text        not null,
  purchase_token text        not null,
  refunded_at    timestamptz,           -- null = 환불 취소
  refund_reason  text,
  event_at       timestamptz not null,
  updated_at     timestamptz not null default now(),
  primary key (store, purchase_token)
);

alter table public.purchase_refund_events enable row level security;
revoke all on table public.purchase_refund_events from anon, authenticated;

comment on table public.purchase_refund_events is
  '스토어 환불 알림의 거래별 마지막 상태. 알림이 결제 기록보다 먼저 와도 잃지 않게 한다. ts_purchase_set_refund 전용.';

create or replace function public.ts_before_purchase_insert_refund()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event record;
begin
  if new.refunded_at is null then
    select refunded_at, refund_reason into v_event
      from public.purchase_refund_events
     where store = new.store and purchase_token = new.purchase_token;
    if found and v_event.refunded_at is not null then
      new.refunded_at   := v_event.refunded_at;
      new.refund_reason := v_event.refund_reason;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.ts_before_purchase_insert_refund() from public, anon, authenticated;

drop trigger if exists tr_before_purchase_insert_refund on public.purchases;
create trigger tr_before_purchase_insert_refund
  before insert on public.purchases
  for each row execute function public.ts_before_purchase_insert_refund();

-- 인자가 늘어 예전 4인자 판을 지운다(남겨 두면 이름으로 부를 때 어느 쪽인지 모호해진다).
drop function if exists public.ts_purchase_set_refund(text, text, timestamptz, text);

-- 반환: 실제로 바뀐 행이 있는지. 우리 기록에 없는 결제(다른 앱·기록 전 결제)면 false.
-- p_event_at(애플 알림의 서명 시각)을 넘기면 알림 상태를 남기고, 이미 남은 것보다 오래된 알림은 무시한다.
create or replace function public.ts_purchase_set_refund(
  p_store       text,
  p_token       text,
  p_refunded_at timestamptz,
  p_reason      text default null,
  p_event_at    timestamptz default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if p_event_at is not null then
    insert into public.purchase_refund_events (store, purchase_token, refunded_at, refund_reason, event_at)
    values (p_store, p_token, p_refunded_at, p_reason, p_event_at)
    on conflict (store, purchase_token) do update
      set refunded_at = excluded.refunded_at, refund_reason = excluded.refund_reason,
          event_at = excluded.event_at, updated_at = now()
      where purchase_refund_events.event_at < excluded.event_at;
    if not found then
      return false;   -- 더 새 알림이 이미 반영됐다
    end if;
  end if;

  if p_refunded_at is null then
    update public.purchases
       set refunded_at = null, refund_reason = null
     where store = p_store and purchase_token = p_token and refunded_at is not null;
  else
    -- 이미 표시된 건 다시 쓰지 않는다 — 구글 목록은 30일치를 매번 다시 받는다.
    update public.purchases
       set refunded_at = p_refunded_at, refund_reason = p_reason
     where store = p_store and purchase_token = p_token and refunded_at is null;
  end if;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

comment on function public.ts_purchase_set_refund(text, text, timestamptz, text, timestamptz) is
  '결제를 환불로 표시하거나(p_refunded_at) 환불 취소로 되돌린다(null). purchase-notify-apple·purchase-refund-sync-google 전용.';

revoke all on function public.ts_purchase_set_refund(text, text, timestamptz, text, timestamptz) from public, anon, authenticated;
grant execute on function public.ts_purchase_set_refund(text, text, timestamptz, text, timestamptz) to service_role;

-- 'start' 는 마지막 시작이 p_min_gap_seconds 안이면 기록하지 않고 false 를 돌려준다(겹친 호출 건너뛰기).
-- 'finish' 는 항상 기록하고 true.
create or replace function public.ts_purchase_refund_sync_mark(
  p_store           text,
  p_phase           text,              -- 'start' | 'finish'
  p_ok              boolean default null,
  p_message         text    default null,
  p_marked          int     default 0,
  p_min_gap_seconds int     default 0)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_phase = 'start' then
    insert into public.purchase_refund_sync as s (store, last_started_at)
    values (p_store, now())
    on conflict (store) do update set last_started_at = now()
      where s.last_started_at is null
         or s.last_started_at < now() - make_interval(secs => greatest(coalesce(p_min_gap_seconds, 0), 0));
    return found;
  end if;

  insert into public.purchase_refund_sync (store, last_finished_at, last_ok, last_message, last_marked)
  values (p_store, now(), p_ok, p_message, coalesce(p_marked, 0))
  on conflict (store) do update
    set last_finished_at = now(), last_ok = p_ok, last_message = p_message, last_marked = coalesce(p_marked, 0);
  return true;
end;
$$;

revoke all on function public.ts_purchase_refund_sync_mark(text, text, boolean, text, int, int) from public, anon, authenticated;
grant execute on function public.ts_purchase_refund_sync_mark(text, text, boolean, text, int, int) to service_role;

-- 환불을 물어볼 앱 목록. REST 로 읽으면 1000행에서 잘려 앱이 빠질 수 있어 DB 에서 고른다.
create or replace function public.ts_purchase_recent_packages(p_store text, p_days int)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct package_name order by package_name), '{}')
    from public.purchases
   where store = p_store
     and verified_at >= now() - make_interval(days => greatest(coalesce(p_days, 0), 1));
$$;

revoke all on function public.ts_purchase_recent_packages(text, int) from public, anon, authenticated;
grant execute on function public.ts_purchase_recent_packages(text, int) to service_role;

-- =============================================================================
-- 서버 기능 연결값 — 스토어·애플 연동 비밀값을 운영 콘솔에서 넣는다
--
-- 운영자가 Supabase 대시보드에 들어가지 않고 콘솔 "설정"에서 값을 넣도록, 값을 Vault 에 암호화해 둔다
-- (이름 'ts_cfg:<키>', 설명 칸에 넣은 운영자). 엣지 함수는 ts_server_config_get 으로 읽고, 없는 키는
-- 예전처럼 Edge Function Secrets 에서 읽는다 — 콘솔 값이 이긴다.
-- 값을 다시 꺼내는 함수는 ts_server_config_get 하나이고 service_role 전용이다. 콘솔에는 넣은 시각·사람만 돌려준다.
-- =============================================================================

create or replace function public.ts_server_config_keys()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array['APPLE_BUNDLE_ID', 'APPLE_SHARED_SECRET', 'GOOGLE_PACKAGE_NAME', 'GOOGLE_SERVICE_ACCOUNT_JSON',
               'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY',
               'APPLE_IAP_ISSUER_ID', 'APPLE_IAP_KEY_ID', 'APPLE_IAP_PRIVATE_KEY',
               'FCM_SERVICE_ACCOUNT_JSON', 'APNS_KEY_ID', 'APNS_PRIVATE_KEY',
               'GOOGLE_WEB_CLIENT_ID', 'APPLE_SERVICES_ID',
               'GOOGLE_WEB_CLIENT_SECRET', 'GOOGLE_IOS_CLIENT_ID', 'SUPABASE_MANAGEMENT_TOKEN'];
$$;

revoke all on function public.ts_server_config_keys() from public, anon, authenticated;

-- 사용량을 기록 조회로 모으던 때 넣던 Supabase 기록 읽기 토큰 — 이제 안 쓴다. 남은 값을 지운다.
delete from vault.secrets where name = 'ts_cfg:SUPABASE_ACCESS_TOKEN';

create or replace function public.ts_server_config_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(substr(s.name, 8), s.decrypted_secret), '{}'::jsonb)
    from vault.decrypted_secrets s
   where s.name like 'ts\_cfg:%'
     and substr(s.name, 8) = any(public.ts_server_config_keys());
$$;

comment on function public.ts_server_config_get() is
  '운영 콘솔에서 넣은 서버 기능 연결값(복호화). 엣지 함수 전용 — service_role 만.';

revoke all on function public.ts_server_config_get() from public, anon, authenticated;
grant execute on function public.ts_server_config_get() to service_role;

create or replace function public.ts_admin_server_config_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key',        substr(s.name, 8),
           'updated_at', s.updated_at,
           'updated_by', nullif(s.description, ''))
           order by s.name), '[]'::jsonb)
    from vault.secrets s
   where s.name like 'ts\_cfg:%'
     and substr(s.name, 8) = any(public.ts_server_config_keys());
$$;

comment on function public.ts_admin_server_config_status() is
  '운영 콘솔에서 넣은 연결값의 키·수정 시각·수정자. 값은 돌려주지 않는다. service_role 전용.';

revoke all on function public.ts_admin_server_config_status() from public, anon, authenticated;
grant execute on function public.ts_admin_server_config_status() to service_role;

-- 빈 값이면 콘솔 값을 지운다 — 그 뒤로는 Edge Function Secrets 값을 쓴다.
create or replace function public.ts_admin_server_config_set(p_key text, p_value text, p_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := 'ts_cfg:' || coalesce(p_key, '');
  v_id   uuid;
begin
  if p_key is null or not (p_key = any(public.ts_server_config_keys())) then
    raise exception 'server_config_unknown_key: %', p_key;
  end if;

  select id into v_id from vault.secrets where name = v_name;

  if p_value is null or btrim(p_value) = '' then
    if v_id is not null then
      delete from vault.secrets where id = v_id;
    end if;
    return;
  end if;

  if v_id is null then
    perform vault.create_secret(btrim(p_value), v_name, coalesce(p_by, ''));
  else
    perform vault.update_secret(v_id, btrim(p_value), v_name, coalesce(p_by, ''));
  end if;
end;
$$;

comment on function public.ts_admin_server_config_set(text, text, text) is
  '서버 기능 연결값을 넣거나 바꾼다(빈 값이면 지운다). 형식 검사는 admin-api 몫. service_role 전용.';

revoke all on function public.ts_admin_server_config_set(text, text, text) from public, anon, authenticated;
grant execute on function public.ts_admin_server_config_set(text, text, text) to service_role;

-- 이 게임이 쓰는 서비스(App Store·Google Play·Sign in with Apple) — 콘솔 "서비스 연결"의 켜기/끄기.
-- 화면 표시만 바꾼다(켠 서비스는 필수 값을 표시, 끈 서비스는 접음). 엣지 함수는 이 표를 보지 않는다 —
-- 잘못 꺼도 결제·탈퇴가 막히지 않게(2026-10-29 사용자 결정). 줄이 없는 서비스는 콘솔이 값 유무로 짐작한다.
-- 예외는 로그인 화면 표시 하나다 — support-api 가 google·signin 이 꺼져 있으면 게임 밖 고객센터의 그 로그인 단추를 감춘다.
create table if not exists public.server_config_services (
  service    text primary key,
  enabled    boolean not null,
  updated_at timestamptz not null default now(),
  updated_by text
);
-- 묶음 목록은 콘솔 화면(STORE_GROUPS)·admin-api 와 같다. 이미 설치된 곳의 옛 제약을 갈아 끼운다.
-- 'supabase' 는 로그인 설정 반영용 관리 열쇠(SUPABASE_MANAGEMENT_TOKEN) 묶음이다.
alter table public.server_config_services drop constraint if exists server_config_services_service_check;
alter table public.server_config_services add constraint server_config_services_service_check
  check (service in ('appstore', 'googleplay', 'signin', 'google', 'fcm', 'apns', 'supabase'));
alter table public.server_config_services enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.server_config_services from anon, authenticated;

create or replace function public.ts_admin_server_config_services()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(service, enabled), '{}'::jsonb) from public.server_config_services;
$$;

create or replace function public.ts_admin_server_config_service_set(p_service text, p_enabled boolean, p_by text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_service is null or p_service not in ('appstore', 'googleplay', 'signin', 'google', 'fcm', 'apns', 'supabase') or p_enabled is null then
    raise exception 'server_config_service_invalid: %', p_service;
  end if;
  insert into public.server_config_services (service, enabled, updated_at, updated_by)
  values (p_service, p_enabled, now(), p_by)
  on conflict (service) do update set enabled = excluded.enabled, updated_at = now(), updated_by = excluded.updated_by;
  return public.ts_admin_server_config_services();
end;
$$;

comment on function public.ts_admin_server_config_services() is
  '서비스 연결 켜기/끄기 상태({서비스: 켜짐}). 콘솔 화면 표시용. service_role 전용.';
comment on function public.ts_admin_server_config_service_set(text, boolean, text) is
  '서비스 연결 켜기/끄기. 엣지 함수 동작은 바뀌지 않는다. service_role 전용.';

revoke all on function public.ts_admin_server_config_services() from public, anon, authenticated;
revoke all on function public.ts_admin_server_config_service_set(text, boolean, text) from public, anon, authenticated;
grant execute on function public.ts_admin_server_config_services() to service_role;
grant execute on function public.ts_admin_server_config_service_set(text, boolean, text) to service_role;


-- #############################################################################
-- 08. 원격 설정
-- #############################################################################

-- 서버에서 클라이언트 설정값을 런타임에 변경할 수 있는 Remote Config 테이블입니다.
-- 읽기는 anon·authenticated 모두 가능하고, 쓰기는 service_role(Retool·대시보드)만 허용합니다.
--
-- =============================================================================
-- 플레이어 스키마 — remote_config (Retool / 클라이언트 원격 설정)
-- 선행: 없음 (독립 테이블)
-- =============================================================================
--
-- 설계: 1키 = 1설정묶음(JSON 클러스터링)
-- 관련 설정은 하나의 키에 JSON 객체로 묶어 관리합니다.
-- 예: key="gameplay_v1", value_json={"stamina":{...},"battle":{...}}
-- 폴링 주기는 DB에 저장하지 않으며, 클라이언트(Unity)에서 키 조회 시 지정합니다.

-- 기존 테이블/컬럼 마이그레이션용 (category, poll_interval_seconds, client_version_min/max, max_stale_seconds 제거)
alter table if exists public.remote_config drop column if exists category;
alter table if exists public.remote_config drop column if exists poll_interval_seconds;
alter table if exists public.remote_config drop column if exists client_version_min;
alter table if exists public.remote_config drop column if exists client_version_max;
alter table if exists public.remote_config drop column if exists max_stale_seconds;

create table if not exists public.remote_config (
  key text primary key,
  value_json jsonb not null,  -- JSON 객체 루트 ({...}) 필수. jsonb로 쓰기 시점 JSON 검증 + 서버측 쿼리. (SDK는 jsonb·text 응답 모두 처리)
  updated_at timestamptz not null default now(),
  version int not null default 1,
  enabled boolean not null default true,
  description text,
  requires_auth boolean not null default false
  -- 폴링 주기·캐시 유효 시간은 클라이언트(Unity)에서 키 조회 시 지정합니다.
);

alter table public.remote_config add column if not exists value_json jsonb;
alter table public.remote_config add column if not exists updated_at timestamptz not null default now();
alter table public.remote_config add column if not exists version int not null default 1;
alter table public.remote_config add column if not exists enabled boolean not null default true;
-- category, poll_interval_seconds, client_version_min/max, max_stale_seconds 컬럼 제거됨
alter table public.remote_config add column if not exists description text;
alter table public.remote_config add column if not exists requires_auth boolean not null default false;
-- 콘솔 표의 순서. 처음엔 등록한 순서이고 운영자가 끌어 바꾼다. 게임은 읽지 않는다.
alter table public.remote_config add column if not exists sort_order int;
-- 값 안 필드의 설명·순서. [{"path":"battle.hp","description":"…"}, …] — 배열 순서가 같은 부모 아래 필드의 순서.
-- jsonb 는 필드 순서를 지키지 않아 값과 따로 둔다. 게임은 읽지 않고 콘솔과 클래스 생성기만 쓴다.
alter table public.remote_config add column if not exists field_meta jsonb;

-- 새 키는 맨 뒤 순번을 받는다 — 순서를 정하지 않은 표가 등록한 순서로 보이게.
create or replace function public.ts_remote_config_set_sort_order()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.sort_order is null then
    select coalesce(max(sort_order), 0) + 1 into new.sort_order from public.remote_config;
  end if;
  return new;
end;
$$;

drop trigger if exists tr_remote_config_set_sort_order on public.remote_config;
create trigger tr_remote_config_set_sort_order
  before insert on public.remote_config
  for each row
  execute function public.ts_remote_config_set_sort_order();
revoke all on function public.ts_remote_config_set_sort_order() from public, anon, authenticated;

-- 순번이 없는 옛 키는 마지막 수정 시각 순으로 뒤에 붙인다(등록 시각은 남아 있지 않다).
with todo as (
  select rc.key,
         (select coalesce(max(sort_order), 0) from public.remote_config)
           + row_number() over (order by rc.updated_at, rc.key) as ord
    from public.remote_config rc
   where rc.sort_order is null
)
update public.remote_config rc set sort_order = t.ord from todo t where rc.key = t.key;

-- updated_at 은 게임이 받는 값(값·켜짐·로그인 필요)이 바뀔 때만 올린다 — 설명·순서만 바꿨는데
-- 올리면 게임의 "바뀐 것만 받기"가 헛되이 다시 받는다.
create or replace function public.ts_remote_config_set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.value_json, new.enabled, new.requires_auth) is distinct from (old.value_json, old.enabled, old.requires_auth) then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists tr_remote_config_set_updated_at on public.remote_config;
create trigger tr_remote_config_set_updated_at
  before update on public.remote_config
  for each row
  execute function public.ts_remote_config_set_updated_at();

alter table public.remote_config enable row level security;

-- anon: 읽기만 (로그인 없이 클라이언트 조회). 인증 필요 키는 공개 키로 보이지 않는다.
drop policy if exists remote_config_select_anon on public.remote_config;
create policy remote_config_select_anon
  on public.remote_config
  for select
  to anon
  using (requires_auth = false);

-- authenticated: 읽기 (로그인 사용자)
drop policy if exists remote_config_select_authenticated on public.remote_config;
create policy remote_config_select_authenticated
  on public.remote_config
  for select
  to authenticated
  using (true);

-- 쓰기: service_role 전용 (Retool 등은 Service Role 키 사용 권장)
drop policy if exists remote_config_all_service_role on public.remote_config;
create policy remote_config_all_service_role
  on public.remote_config
  for all
  to service_role
  using (true)
  with check (true);

-- 운영 계정 값 — 키마다 원격 설정 권한(2절 operator_accounts.config_preview)이 있는 운영 계정에게만 덮어 줄 항목.
-- 값(JSON 객체)의 맨 위 항목 단위로 value_json 에 덮는다. 게시 단계를 거치지 않고 바로 반영된다 — 운영 계정만 받는다.
-- 키를 지우면 같이 지워진다.
create table if not exists public.remote_config_operator_values (
  key        text        primary key references public.remote_config(key) on delete cascade,
  value_json jsonb       not null check (jsonb_typeof(value_json) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table public.remote_config_operator_values enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.remote_config_operator_values from anon, authenticated;

-- 게임(SDK)의 원격 설정 조회. 표를 직접 읽을 때와 같은 칸·같은 범위(로그인 전에는 requires_auth 키를 빼고)를 돌려주고,
-- 원격 설정 권한이 있는 운영 계정이면 운영 계정 값을 덮어 준다. 옛 빌드는 표를 직접 읽어 운영 계정 값을 받지 않는다.
create or replace function public.ts_remote_config_get(p_keys text[])
returns table (key text, value_json jsonb, updated_at timestamptz, version int, enabled boolean, description text, requires_auth boolean)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select auth.uid() as uid, public.ts_operator_has(auth.uid(), 'config_preview') as preview
  )
  select rc.key,
         case when ov.key is null then rc.value_json else rc.value_json || ov.value_json end,
         case when ov.key is null then rc.updated_at else greatest(rc.updated_at, ov.updated_at) end,
         rc.version, rc.enabled, rc.description, rc.requires_auth
    from public.remote_config rc
    cross join me
    left join public.remote_config_operator_values ov on ov.key = rc.key and me.preview
   where rc.key = any (coalesce(p_keys, '{}'::text[]))
     and (me.uid is not null or not rc.requires_auth);
$$;

-- 콘솔 "원격 설정"의 운영 계정 값. 목록은 {키: 값}.
create or replace function public.ts_admin_remote_config_operator_values()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(v.key, jsonb_build_object('value_json', v.value_json, 'updated_at', v.updated_at, 'updated_by', v.updated_by)),
                  '{}'::jsonb)
    from public.remote_config_operator_values v;
$$;

-- 빈 값(null·{})이면 지운다.
create or replace function public.ts_admin_remote_config_operator_set(p_key text, p_value_json jsonb, p_by text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.remote_config where key = p_key) then
    raise exception 'remote_config_key_not_found: %', p_key;
  end if;
  if p_value_json is null or p_value_json = '{}'::jsonb then
    delete from public.remote_config_operator_values where key = p_key;
    return;
  end if;
  if jsonb_typeof(p_value_json) <> 'object' then
    raise exception 'remote_config_value_must_be_object';
  end if;
  insert into public.remote_config_operator_values (key, value_json, updated_by)
  values (p_key, p_value_json, p_by)
  on conflict (key) do update set value_json = excluded.value_json, updated_at = now(), updated_by = excluded.updated_by;
end;
$$;

comment on table public.remote_config_operator_values is '원격 설정 키마다 운영 계정(config_preview)에게만 덮어 줄 항목.';
comment on function public.ts_remote_config_get(text[]) is '게임의 원격 설정 조회(표 직접 읽기와 같은 칸·범위 + 운영 계정 값 덮기).';
comment on function public.ts_admin_remote_config_operator_values() is '원격 설정의 운영 계정 값 전체({키: 값}). service_role 전용.';
comment on function public.ts_admin_remote_config_operator_set(text, jsonb, text) is '원격 설정의 운영 계정 값 저장(빈 값이면 지움). service_role 전용.';
revoke all on function public.ts_remote_config_get(text[])                          from public, anon, authenticated;
revoke all on function public.ts_admin_remote_config_operator_values()               from public, anon, authenticated;
revoke all on function public.ts_admin_remote_config_operator_set(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ts_remote_config_get(text[])                          to anon, authenticated;
grant execute on function public.ts_admin_remote_config_operator_values()               to service_role;
grant execute on function public.ts_admin_remote_config_operator_set(text, jsonb, text) to service_role;

-- 콘솔 표의 설명·순서는 게임이 받는 값이 아니라 게시를 거치지 않고 바로 저장한다.
create or replace function public.ts_admin_remote_config_set_description(p_key text, p_description text, p_by text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v text := nullif(btrim(coalesce(p_description, '')), '');
begin
  if v is not null and char_length(v) > 200 then
    raise exception 'remote_config_description_too_long';
  end if;
  update public.remote_config set description = v where key = p_key;
  if not found then
    raise exception 'remote_config_key_not_found: %', p_key;
  end if;
end;
$$;

-- 목록에 없는 키는 그대로 둔다.
create or replace function public.ts_admin_remote_config_reorder(p_keys text[], p_by text default null)
returns void
language sql
security definer
set search_path = public
as $$
  update public.remote_config rc
     set sort_order = o.ord
    from unnest(p_keys) with ordinality as o(key, ord)
   where rc.key = o.key
     and rc.sort_order is distinct from o.ord::int;
$$;

create or replace function public.ts_admin_remote_config_set_field_meta(p_key text, p_meta jsonb, p_by text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare e jsonb;
begin
  if p_meta is not null and jsonb_typeof(p_meta) <> 'array' then
    raise exception 'remote_config_field_meta_invalid';
  end if;
  if p_meta is not null and jsonb_array_length(p_meta) > 500 then
    raise exception 'remote_config_field_meta_invalid';
  end if;
  for e in select value from jsonb_array_elements(coalesce(p_meta, '[]'::jsonb)) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'path') <> 'string' or btrim(e->>'path') = ''
       or (e ? 'description' and jsonb_typeof(e->'description') not in ('string', 'null'))
       or char_length(coalesce(e->>'description', '')) > 200
       or coalesce(e->>'description', '') ~ ('[' || chr(13) || chr(10) || chr(133) || chr(8232) || chr(8233) || ']') then  -- 생성 코드의 한 줄 주석에 들어간다
      raise exception 'remote_config_field_meta_invalid';
    end if;
  end loop;
  update public.remote_config
     set field_meta = case when p_meta is null or jsonb_array_length(p_meta) = 0 then null else p_meta end
   where key = p_key;
  if not found then
    raise exception 'remote_config_key_not_found: %', p_key;
  end if;
end;
$$;

comment on function public.ts_admin_remote_config_set_field_meta(text, jsonb, text) is '원격 설정 값 안 필드의 설명·순서 바로 저장. service_role 전용.';
revoke all on function public.ts_admin_remote_config_set_field_meta(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ts_admin_remote_config_set_field_meta(text, jsonb, text) to service_role;

comment on function public.ts_admin_remote_config_set_description(text, text, text) is '원격 설정 키 설명 바로 저장(200자). service_role 전용.';
comment on function public.ts_admin_remote_config_reorder(text[], text) is '원격 설정 콘솔 표 순서 바로 저장. service_role 전용.';
revoke all on function public.ts_admin_remote_config_set_description(text, text, text) from public, anon, authenticated;
revoke all on function public.ts_admin_remote_config_reorder(text[], text)             from public, anon, authenticated;
grant execute on function public.ts_admin_remote_config_set_description(text, text, text) to service_role;
grant execute on function public.ts_admin_remote_config_reorder(text[], text)             to service_role;


-- #############################################################################
-- 09. 자동화 크론 잡
-- #############################################################################

-- 주기적인 정리 작업을 pg_cron으로 자동화합니다.
-- · 만료된 우편 삭제          매일 03:00  ts_cleanup_expired_mails(500)
-- · 탈퇴 예약 만료 계정 삭제  30분마다   ts_withdrawal_sweep_kick() → 엣지 함수 withdrawal-sweep
-- · 그 결과 확인              매시 15분  ts_withdrawal_overdue_check()
-- · 실행 기록 정리            매일 03:40  cron.job_run_details 7일치만 남김
-- · 동시접속자 기록          5분마다     ts_ccu_snapshot() → ccu_snapshots(90일 보관) + ccu_daily(일별 요약, 영구)
-- · Supabase 사용량 기록    매시 05분   ts_usage_collect() → usage_hourly·usage_size_daily·usage_hour_gaps(영구)
-- · 그 결과 확인              매시 15분  ts_usage_check()
-- (시각은 모두 UTC)
--
-- =============================================================================
-- 크론 잡 — 만료 정리·탈퇴 배치 (pg_cron)
-- 선행: 06_mails.sql, 05_account_management.sql
--
-- [주의] pg_cron 확장이 필요합니다.
--   아래 CREATE EXTENSION 명령이 자동으로 활성화합니다 (대부분의 Supabase 플랜에서 지원).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- pg_cron 확장 활성화 (이미 활성화되어 있으면 무시)
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------------
-- 탈퇴 유예가 지난 계정의 실제 삭제 — 엣지 함수 withdrawal-sweep 이 한다(애플 연결 끊기 → auth 계정 삭제).
-- 예전에는 그 계정이 다시 로그인할 때만(withdrawal-guard) 지워져, 다시 안 들어온 탈퇴자가 영영 남았다.
-- 옛 방식(삭제 대기 표에 넣기만 하는 ts_withdrawal_cleanup_batch)은 그 표를 읽는 곳이 없어 없앴다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_withdrawal_cleanup_batch(int);
drop table if exists public.withdrawal_delete_queue;

-- 유예가 지난 계정 목록. withdrawal-sweep 이 secret key 로 부른다.
create or replace function public.ts_withdrawal_due_accounts(p_limit int default 50)
returns table (account_id uuid, user_id text)
language sql
stable
security definer
set search_path = public
as $$
  select p.account_id, p.user_id
  from public.user_profiles p
  where p.withdrawn_at is not null
    and p.withdrawn_at <= now()
    and p.account_id is not null
  order by p.withdrawn_at
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

comment on function public.ts_withdrawal_due_accounts(int) is '탈퇴 유예가 지났는데 아직 지워지지 않은 계정. withdrawal-sweep 전용.';
revoke all on function public.ts_withdrawal_due_accounts(int) from public, anon, authenticated;
grant execute on function public.ts_withdrawal_due_accounts(int) to service_role;

-- 위와 같은 조건(유예가 지난 계정만)으로 한 계정 — withdrawal-sweep 의 바로 삭제가 인증 없이 불려도 일정보다 일찍 지우지 않게.
create or replace function public.ts_withdrawal_due_account(p_account uuid)
returns table (account_id uuid, user_id text)
language sql
stable
security definer
set search_path = public
as $$
  select p.account_id, p.user_id
  from public.user_profiles p
  where p.account_id = p_account
    and p.withdrawn_at is not null
    and p.withdrawn_at <= now()
  limit 1;
$$;

comment on function public.ts_withdrawal_due_account(uuid) is '그 계정이 유예가 지나 지울 차례면 한 줄. withdrawal-sweep 의 바로 삭제 전용.';
revoke all on function public.ts_withdrawal_due_account(uuid) from public, anon, authenticated;
grant execute on function public.ts_withdrawal_due_account(uuid) to service_role;

-- 운영 콘솔 「플레이어 › 탈퇴 신청」. 삭제 예정 시각이 지나 정리를 기다리는 계정(최대 30분)도 보인다.
create or replace function public.ts_admin_withdrawal_list()
returns table (
  account_id   uuid,
  user_id      text,
  display_name text,
  requested_at timestamptz,
  withdrawn_at timestamptz,
  source       text
)
language sql
stable
security definer
set search_path = public
as $$
  select p.account_id, p.user_id, d.display_name, p.withdrawal_requested_at, p.withdrawn_at, p.withdrawal_source
  from public.user_profiles p
  left join lateral (
    select x.display_name from public.display_names x
     where x.account_id = p.account_id order by x.updated_at desc limit 1) d on true
  where p.withdrawn_at is not null
    and p.account_id is not null
  order by p.withdrawn_at
  limit 1000;
$$;

comment on function public.ts_admin_withdrawal_list() is '탈퇴 신청(삭제 대기) 계정 목록, 삭제 임박 순. 운영 콘솔 전용.';
revoke all on function public.ts_admin_withdrawal_list() from public, anon, authenticated;
grant execute on function public.ts_admin_withdrawal_list() to service_role;

-- 콘솔 플레이어 상세의 「삭제」(마스터 전용) — 삭제 시각을 지금으로 적는다. 지우는 것은 admin-api 가 이어서 부르는
-- withdrawal-sweep(그 계정 하나). 그 호출이 실패해도 시각이 지났으므로 30분마다 도는 정리 작업이 지운다.
-- 탈퇴 신청 중이 아니던 계정은 신청한 곳을 'admin' 으로 남기고, 신청 중이면 신청 기록을 그대로 둔다.
create or replace function public.ts_admin_withdrawal_delete_now(p_account uuid, p_by text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_account is null or not exists (select 1 from auth.users where id = p_account) then
    raise exception 'withdrawal_delete_account_missing';
  end if;
  -- 플레이나누 병행 게임은 Supabase 계정만 지우면 다음 로그인에 나누 데이터가 새 계정으로 돌아온다(1절 playnanoo).
  if coalesce((select playnanoo from public.game_settings where id = 1), false) then
    raise exception 'withdrawal_delete_playnanoo';
  end if;
  insert into public.user_profiles (user_id, account_id, withdrawn_at, withdrawal_requested_at, withdrawal_source)
  values (p_account::text, p_account, now(), now(), 'admin')
  on conflict (account_id) do update set
    withdrawn_at            = least(coalesce(public.user_profiles.withdrawn_at, now()), now()),
    withdrawal_requested_at = case when public.user_profiles.withdrawn_at is null then now()
                                   else public.user_profiles.withdrawal_requested_at end,
    withdrawal_source       = case when public.user_profiles.withdrawn_at is null then 'admin'
                                   else public.user_profiles.withdrawal_source end;
end;
$$;

comment on function public.ts_admin_withdrawal_delete_now(uuid, text) is '계정의 삭제 시각을 지금으로 적는다(콘솔 플레이어 상세의 삭제, 마스터 전용). 지우는 건 withdrawal-sweep.';
revoke all on function public.ts_admin_withdrawal_delete_now(uuid, text) from public, anon, authenticated;
grant execute on function public.ts_admin_withdrawal_delete_now(uuid, text) to service_role;

-- withdrawal-sweep 은 인증 없이 열려 있다 — 마지막 시작 시각으로 짧은 간격의 재호출을 건너뛴다.
create table if not exists public.withdrawal_sweep_state (
  id              int primary key default 1 check (id = 1),
  last_started_at timestamptz
);
alter table public.withdrawal_sweep_state enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.withdrawal_sweep_state from anon, authenticated;

create or replace function public.ts_withdrawal_sweep_try_start(p_min_gap_seconds int default 600)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ok boolean;
begin
  insert into public.withdrawal_sweep_state as s (id, last_started_at) values (1, now())
  on conflict (id) do update set last_started_at = now()
   where s.last_started_at is null
      or s.last_started_at < now() - make_interval(secs => greatest(coalesce(p_min_gap_seconds, 600), 0))
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

comment on function public.ts_withdrawal_sweep_try_start(int) is '탈퇴 계정 정리 시작 기록. 간격 안의 재호출이면 false. withdrawal-sweep 전용.';
revoke all on function public.ts_withdrawal_sweep_try_start(int) from public, anon, authenticated;
grant execute on function public.ts_withdrawal_sweep_try_start(int) to service_role;


-- ---------------------------------------------------------------------------
-- 크론 잡 등록 (멱등: 기존 잡이 있으면 교체)
-- ---------------------------------------------------------------------------

-- 1. 메일 만료 정리 — 매일 UTC 3시(한국 정오) (batch 500). pg_cron 의 시각은 UTC 다(cron.timezone = GMT).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'cleanup-expired-mails') then
    perform cron.unschedule('cleanup-expired-mails');
  end if;
end $$;
select cron.schedule(
  'cleanup-expired-mails',
  '0 3 * * *',
  'select public.ts_cleanup_expired_mails(500)'
);

-- 2. 탈퇴 계정 정리는 pg_net 이 필요해 아래 4번에 있다.

-- 3. 구글 환불 확인 — 매일 UTC 4시(한국 13시). DB 에서 엣지 함수를 부르려면 pg_net 과 Vault 의 project_url 이 필요하다.
--    project_url 은 프로젝트마다 다르므로 이 파일에 넣지 않는다. 설치 후 한 번 등록한다:
--      select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--    없으면 확인하지 않고 그 사실을 purchase_refund_sync 에 남긴다(운영 콘솔 구매 내역에 보인다).
create extension if not exists pg_net with schema extensions;

create or replace function public.ts_purchase_refund_sync_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  if v_url is null or btrim(v_url) = '' then
    perform public.ts_purchase_refund_sync_mark('google_play', 'finish', false, 'project_url_missing', 0, 0);
    return;
  end if;
  -- 함수 쪽이 10분 안의 재호출을 건너뛰므로 인증 없이 부른다(verify_jwt 끔).
  perform net.http_post(
    url                  := rtrim(btrim(v_url), '/') || '/functions/v1/purchase-refund-sync-google',
    body                 := '{}'::jsonb,
    headers              := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;

comment on function public.ts_purchase_refund_sync_kick() is
  '구글 환불 확인 엣지 함수를 부른다. cron 이 매일 부른다.';

revoke all on function public.ts_purchase_refund_sync_kick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'purchase-refund-sync-google') then
    perform cron.unschedule('purchase-refund-sync-google');
  end if;
end $$;
select cron.schedule(
  'purchase-refund-sync-google',
  '0 4 * * *',
  'select public.ts_purchase_refund_sync_kick()'
);

-- 3-1. 환율표 저장·빈 금액 채우기 — 매일 UTC 4시 30분(한국 13시 30분). 유럽중앙은행 등은 전날 UTC 15시 무렵 발표하므로
--      전날 발표분이 들어온다. 엣지 함수 purchase-price-sync 가 원화 기준 환율을 받아 두고,
--      금액이 없는 옛 방식 iOS 결제는 애플에 실제 결제 금액을 묻고, 원화 값이 빈 결제는 결제 날짜 환율로 채운다.
--      3번과 같이 project_url 이 필요하고, 없으면 그 사실을 purchase_refund_sync('price_sync')에 남긴다.
create or replace function public.ts_purchase_price_sync_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  if v_url is null or btrim(v_url) = '' then
    perform public.ts_purchase_refund_sync_mark('price_sync', 'finish', false, 'project_url_missing', 0, 0);
    return;
  end if;
  -- 함수 쪽이 10분 안의 재호출을 건너뛰므로 인증 없이 부른다(verify_jwt 끔).
  perform net.http_post(
    url                  := rtrim(btrim(v_url), '/') || '/functions/v1/purchase-price-sync',
    body                 := '{}'::jsonb,
    headers              := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 120000);
end;
$$;

comment on function public.ts_purchase_price_sync_kick() is
  '환율표 저장·빈 결제 금액 채우기 엣지 함수를 부른다. cron 이 매일 부른다.';

revoke all on function public.ts_purchase_price_sync_kick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'purchase-price-sync') then
    perform cron.unschedule('purchase-price-sync');
  end if;
end $$;
select cron.schedule(
  'purchase-price-sync',
  '30 4 * * *',
  'select public.ts_purchase_price_sync_kick()'
);

-- 3-2. 로그인 설정 반영 — 매주 월요일 UTC 5시 15분. 엣지 함수 auth-config-sync 가 콘솔 "서비스 연결"의 구글·애플 값을
--      Supabase 로그인 설정에 다시 넣고, 애플 Secret Key(최대 6개월 유효)를 새로 만들어 끼운다. 관리 열쇠
--      (SUPABASE_MANAGEMENT_TOKEN)가 없으면 아무것도 바꾸지 않는다. 값을 바꿀 때는 콘솔 서버가 바로 반영하므로
--      이 작업은 애플 Secret Key 가 만료되지 않게 하는 몫이다. 결과는 purchase_refund_sync('auth_sync')에 남는다.
create or replace function public.ts_auth_config_sync_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  if v_url is null or btrim(v_url) = '' then
    perform public.ts_purchase_refund_sync_mark('auth_sync', 'finish', false, 'project_url_missing', 0, 0);
    return;
  end if;
  -- 함수 쪽이 1시간 안의 재호출을 건너뛰므로 인증 없이 부른다(verify_jwt 끔).
  perform net.http_post(
    url                  := rtrim(btrim(v_url), '/') || '/functions/v1/auth-config-sync',
    body                 := '{}'::jsonb,
    headers              := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;

comment on function public.ts_auth_config_sync_kick() is
  '로그인 설정 반영 엣지 함수를 부른다. cron 이 매주 부른다.';

revoke all on function public.ts_auth_config_sync_kick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'auth-config-sync') then
    perform cron.unschedule('auth-config-sync');
  end if;
end $$;
select cron.schedule(
  'auth-config-sync',
  '15 5 * * 1',
  'select public.ts_auth_config_sync_kick()'
);

-- 3-3. 그 결과 확인 — 매일 UTC 5시 45분. 위 작업은 요청만 보내 엣지 함수가 안 돌거나 실패해도 자동 작업 기록엔
--      성공으로 남는다. 반영을 쓰는 프로젝트(마지막 결과가 성공·실패로 남은 곳)에서 마지막 반영이 실패했거나
--      8일 넘게 안 돌았으면 실패로 끝내 "자동 작업" 화면에 빨갛게 보이게 한다 — 애플 Secret Key 는 그대로 두면 만료된다.
--      관리 열쇠가 없어 건너뛴 결과(last_ok 가 비어 있음)와 아직 한 번도 안 돈 곳은 보지 않는다.
create or replace function public.ts_auth_config_sync_check()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.purchase_refund_sync;
begin
  select * into v from public.purchase_refund_sync where store = 'auth_sync';
  if v.last_finished_at is null or v.last_ok is null then
    return 0;
  end if;
  -- 매주 월요일 5시 15분 실행·매일 5시 45분 확인이라 제때 돌면 길어야 7일 30분 — 한 번 빠지면 다음 날 걸린다.
  if v.last_finished_at < now() - interval '8 days' then
    raise exception 'auth_sync_stale: 로그인 설정 반영이 % 뒤로 돌지 않았습니다',
      to_char(v.last_finished_at at time zone public.ts_game_time_zone(), 'MM-DD HH24:MI');
  end if;
  if v.last_ok is false then
    raise exception 'auth_sync_failed: %', coalesce(v.last_message, '마지막 반영에 실패했습니다');
  end if;
  return 0;
end;
$$;

comment on function public.ts_auth_config_sync_check() is
  '로그인 설정 반영이 제때 됐는지 확인한다(마지막 실패 또는 8일 넘게 안 돌았으면 실패). cron 이 매일 부른다.';

revoke all on function public.ts_auth_config_sync_check() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'auth-config-sync-check') then
    perform cron.unschedule('auth-config-sync-check');
  end if;
end $$;
select cron.schedule(
  'auth-config-sync-check',
  '45 5 * * *',
  'select public.ts_auth_config_sync_check()'
);

-- 4. 탈퇴 계정 정리 — 30분마다. 엣지 함수 withdrawal-sweep 이 유예 지난 계정을 지운다(3번과 같이 project_url 필요).
--    삭제 시각은 게임마다 정한 시간대의 자정(ts_withdrawal_deadline)이라 UTC 로는 게임마다 다르다 — 30분마다 돌면
--    어느 시간대든(30분 단위 시차까지) 자정 직후에 지운다. 지울 계정이 없으면 엣지 함수를 부르지 않는다.
--    project_url 이 없으면 실패로 끝내 "자동 작업" 화면에 보이게 한다 — 조용히 넘기면 탈퇴자가 안 지워진 채 쌓인다.
create or replace function public.ts_withdrawal_sweep_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  -- 주소 확인을 먼저 한다 — 지울 계정이 생긴 뒤에야 실패하면 첫 탈퇴 마감 때까지 설정 누락이 안 보인다.
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  if v_url is null or btrim(v_url) = '' then
    raise exception 'project_url_missing';
  end if;
  if not exists (select 1 from public.user_profiles
                  where withdrawn_at is not null and withdrawn_at <= now() and account_id is not null) then
    return;
  end if;
  -- 함수 쪽이 유예 지난 계정만 지우므로 인증 없이 부른다(verify_jwt 끔).
  perform net.http_post(
    url                  := rtrim(btrim(v_url), '/') || '/functions/v1/withdrawal-sweep',
    body                 := '{}'::jsonb,
    headers              := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;

comment on function public.ts_withdrawal_sweep_kick() is '탈퇴 계정 정리 엣지 함수를 부른다(지울 계정이 있을 때만). cron 이 30분마다 부른다.';
revoke all on function public.ts_withdrawal_sweep_kick() from public, anon, authenticated;

-- 위 호출은 요청을 넣기만 해서, 엣지 함수가 실패해도 이 작업은 성공으로 남는다. 그래서 결과를 따로 본다 —
-- 유예가 2시간 넘게 지났는데 남은 계정이 있으면(30분 정리가 네 번 넘게 못 지움) 실패로 끝내 "자동 작업" 화면에 빨갛게 보이게 한다.
create or replace function public.ts_withdrawal_overdue_check()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  select count(*) into v_n
  from public.user_profiles
  where withdrawn_at is not null
    and withdrawn_at < now() - interval '2 hours'
    and account_id is not null;
  if v_n > 0 then
    raise exception 'withdrawal_overdue: 탈퇴 유예가 2시간 넘게 지났는데 지워지지 않은 계정 %개 — withdrawal-sweep 배포·로그를 확인하세요', v_n;
  end if;
  return 0;
end;
$$;

comment on function public.ts_withdrawal_overdue_check() is '탈퇴 계정 정리가 실제로 됐는지 확인한다(마감 2시간이 지나도 남은 계정이 있으면 실패). cron 이 매시 15분에 부른다.';
revoke all on function public.ts_withdrawal_overdue_check() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'withdrawal-cleanup') then
    perform cron.unschedule('withdrawal-cleanup');
  end if;
  if exists (select 1 from cron.job where jobname = 'withdrawal-overdue-check') then
    perform cron.unschedule('withdrawal-overdue-check');
  end if;
end $$;
select cron.schedule(
  'withdrawal-cleanup',
  '0,30 * * * *',
  'select public.ts_withdrawal_sweep_kick()'
);
select cron.schedule(
  'withdrawal-overdue-check',
  '15 * * * *',
  'select public.ts_withdrawal_overdue_check()'
);

-- 4-1. 오래 접속하지 않은 게스트 계정 정리 — 매시 20분. 게스트는 웹에서 본인을 확인할 수 없어(고객센터 웹 「계정 삭제」의
--      안내 문구) 게임을 지운 게스트의 계정은 game_settings.guest_inactive_days 동안 접속이 없으면 서버가 지운다.
--      지우는 길은 탈퇴와 같다 — 삭제 시각을 지금으로 적으면 10분 뒤 withdrawal-cleanup 이 지운다.
--      한 번에 40개까지 — 한 시간에 표시하는 수를 정리 작업이 넉넉히 지울 수 있게.
--      빼는 계정: 구글·애플 등이 연결된 계정(is_anonymous 갱신 시점을 믿지 않는다), 결제 기록이 있는 게스트
--      (지우면 새 계정에서 구매 복원이 "다른 계정의 결제"로 거절돼 산 것을 잃는다).
create or replace function public.ts_guest_inactive_sweep(p_limit int default 40)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days int;
  v_n    int;
begin
  select guest_inactive_days into v_days from public.game_settings where id = 1;
  if coalesce(v_days, 0) <= 0 then
    return 0;
  end if;
  -- 플레이나누 병행 게임(1절 playnanoo)은 지우지 않는다 — 돌아온 게스트가 나누 데이터로 새 계정이 돼 신규 플레이어로 처리된다.
  if coalesce((select playnanoo from public.game_settings where id = 1), false) then
    return 0;
  end if;

  -- 마지막 접속 = 로그인·토큰 갱신·접속 신호·세션 등록·저장·날짜별 접속 기록 중 가장 늦은 것.
  -- 옛 빌드(접속 신호 없음)는 자동 로그인 복원만으로 들어와 일부 기록만 남기므로 남는 기록을 전부 본다.
  with cand as (
    select u.id
      from auth.users u
     where u.is_anonymous
       and greatest(u.created_at,
                    coalesce(u.last_sign_in_at, u.created_at),
                    coalesce((select max(x.updated_at) from auth.sessions x where x.user_id = u.id), u.created_at),
                    coalesce((select greatest(coalesce(s.last_seen_at, s.updated_at), s.updated_at)
                                from public.user_sessions s where s.account_id = u.id), u.created_at),
                    coalesce((select p.last_activity_at from public.user_profiles p where p.account_id = u.id), u.created_at),
                    coalesce((select a.first_at from public.user_daily_activity a
                               where a.account_id = u.id order by a.day desc limit 1), u.created_at))
           < now() - make_interval(days => v_days)
       and not exists (select 1 from auth.identities i where i.user_id = u.id and i.provider <> 'anonymous')
       and not exists (select 1 from public.purchases b where b.account_id = u.id and b.is_test is not true)
       and not exists (select 1 from public.user_profiles p where p.account_id = u.id and p.withdrawn_at is not null)
     order by u.created_at
     limit greatest(1, least(coalesce(p_limit, 40), 200))
  )
  insert into public.user_profiles (user_id, account_id, withdrawn_at, withdrawal_requested_at, withdrawal_source)
  select c.id::text, c.id, now(), now(), 'guest_inactive' from cand c
  on conflict (account_id) do update set withdrawn_at = excluded.withdrawn_at,
    withdrawal_requested_at = excluded.withdrawal_requested_at, withdrawal_source = excluded.withdrawal_source;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

comment on function public.ts_guest_inactive_sweep(int) is '오래 접속하지 않은 게스트 계정에 삭제 시각(지금)을 적는다. 지우는 건 withdrawal-cleanup. cron 이 매시 20분에 부른다.';
revoke all on function public.ts_guest_inactive_sweep(int) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'guest-inactive-sweep') then
    perform cron.unschedule('guest-inactive-sweep');
  end if;
end $$;
select cron.schedule(
  'guest-inactive-sweep',
  '20 * * * *',
  'select public.ts_guest_inactive_sweep(40)'
);

-- 5. 자동 작업 실행 기록 정리 — 매일 03:40(UTC). cron.job_run_details 는 저절로 지워지지 않아 매분 작업만으로 하루
--    수천 줄씩 쌓인다(Supabase 문서: 직접 정리해야 하고, 너무 크면 DB 업그레이드 때 부담). 7일치만 남긴다.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'cleanup-cron-run-details') then
    perform cron.unschedule('cleanup-cron-run-details');
  end if;
end $$;
select cron.schedule(
  'cleanup-cron-run-details',
  '40 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$
);

-- 6. 동시접속자 기록 — 5분마다. 접속 중 판정은 2절 ts_session_is_online(SDK 생존 신호 기준).
--    5분에 한 줄(전체 + 서버별·플랫폼별 jsonb)이라 90일이면 약 2만 6천 줄이다. 그보다 오래된 줄은 같은 함수가 지운다.
create table if not exists public.ccu_snapshots (
  at          timestamptz primary key,
  total       integer not null,
  by_server   jsonb   not null default '{}'::jsonb,
  by_platform jsonb   not null default '{}'::jsonb
);
alter table public.ccu_snapshots enable row level security;
-- [의도적] 정책 없음 — 운영 콘솔이 ts_admin_ccu 로만 읽는다.
revoke all on table public.ccu_snapshots from anon, authenticated;

-- 지금 접속 중인 수. 기록(ts_ccu_snapshot)과 콘솔(ts_admin_ccu)이 같은 것을 쓴다.
create or replace function public.ts_ccu_now()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with online as (
    select s.server_id, coalesce(nullif(p.platform, ''), 'unknown') as platform
    from public.user_sessions s
    left join public.user_profiles p on p.account_id = s.account_id
    -- 판정 창은 최대 22분 30초(신호 주기 상한 600초) — 색인으로 먼저 좁힌다.
    where (s.last_seen_at >= now() - interval '23 minutes' or s.updated_at >= now() - interval '23 minutes')
      and public.ts_session_is_online(s.last_seen_at, s.updated_at, s.heartbeat_seconds)
      -- 통계에서 빼는 운영 계정(2절)
      and s.account_id not in (select public.ts_stats_hidden_accounts())
  )
  select jsonb_build_object(
    'total', (select count(*) from online),
    'by_server', coalesce((select jsonb_object_agg(code, n) from (
                   select coalesce(gs.server_code, 'unknown') as code, count(*) as n
                   from online o left join public.game_servers gs on gs.id = o.server_id
                   group by 1) x), '{}'::jsonb),
    'by_platform', coalesce((select jsonb_object_agg(platform, n) from (
                   select platform, count(*) as n from online group by 1) y), '{}'::jsonb));
$$;

comment on function public.ts_ccu_now() is '지금 접속 중인 플레이어 수(전체·서버별·플랫폼별). service_role 전용.';
revoke all on function public.ts_ccu_now() from public, anon, authenticated;

-- 일별 요약 — 지우지 않고 영구 보관한다. 5분 기록은 90일 뒤 지워지므로 긴 기간 추이는 이것으로 본다.
-- 날짜는 게임 시간대 기준(대시보드의 다른 숫자와 같다). 최고치 순간의 서버별·플랫폼별도 함께 남긴다.
create table if not exists public.ccu_daily (
  day         date primary key,
  peak        integer       not null,
  peak_at     timestamptz   not null,
  avg_total   numeric(10,1) not null,
  samples     integer       not null,
  by_server   jsonb         not null default '{}'::jsonb,
  by_platform jsonb         not null default '{}'::jsonb
);
alter table public.ccu_daily enable row level security;
-- [의도적] 정책 없음 — 운영 콘솔이 ts_admin_ccu 로만 읽는다.
revoke all on table public.ccu_daily from anon, authenticated;

-- 그날의 5분 기록으로 요약을 다시 계산한다. 5분마다 그날 것만 다시 쓰므로 하루 마지막 기록까지 반영된다.
create or replace function public.ts_ccu_daily_refresh(p_day date)
returns void
language sql
security definer
set search_path = public
as $$
  with bounds as (
    select (p_day::timestamp at time zone public.ts_game_time_zone()) as s,
           ((p_day + 1)::timestamp at time zone public.ts_game_time_zone()) as e
  ), rows_of_day as (
    select c.* from public.ccu_snapshots c, bounds b where c.at >= b.s and c.at < b.e
  ), top as (
    select at, total, by_server, by_platform from rows_of_day order by total desc, at desc limit 1
  )
  insert into public.ccu_daily (day, peak, peak_at, avg_total, samples, by_server, by_platform)
  select p_day, t.total, t.at, (select round(avg(total), 1) from rows_of_day), (select count(*) from rows_of_day),
         t.by_server, t.by_platform
  from top t
  on conflict (day) do update
    set peak = excluded.peak, peak_at = excluded.peak_at, avg_total = excluded.avg_total,
        samples = excluded.samples, by_server = excluded.by_server, by_platform = excluded.by_platform;
$$;

comment on function public.ts_ccu_daily_refresh(date) is '그날(게임 시간대 날짜)의 동시접속자 일별 요약을 5분 기록으로 다시 계산한다. ts_ccu_snapshot 이 부른다.';
revoke all on function public.ts_ccu_daily_refresh(date) from public, anon, authenticated;

create or replace function public.ts_ccu_snapshot()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now jsonb := public.ts_ccu_now();
  v_at  timestamptz := date_trunc('minute', now());
begin
  insert into public.ccu_snapshots (at, total, by_server, by_platform)
  values (v_at, (v_now->>'total')::int, v_now->'by_server', v_now->'by_platform')
  on conflict (at) do update
    set total = excluded.total, by_server = excluded.by_server, by_platform = excluded.by_platform;

  perform public.ts_ccu_daily_refresh((v_at at time zone public.ts_game_time_zone())::date);

  delete from public.ccu_snapshots where at < now() - interval '90 days';
end;
$$;

comment on function public.ts_ccu_snapshot() is '지금 접속 중인 플레이어 수를 남기고(전체·서버별·플랫폼별) 그날 일별 요약을 갱신한다. cron 이 5분마다 부른다.';
revoke all on function public.ts_ccu_snapshot() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'ccu-snapshot') then
    perform cron.unschedule('ccu-snapshot');
  end if;
end $$;
select cron.schedule(
  'ccu-snapshot',
  '*/5 * * * *',
  'select public.ts_ccu_snapshot()'
);

-- 7. Supabase 사용량 기록 — 매시 5분 ts_usage_collect(). 지난 시간의 사용량을 시간 단위로 남긴다(영구 보관).
--    · 요청 수 — DB 가 쿼리마다 세어 두는 실행 횟수(pg_stat_statements)의 누계를 매번 읽어 직전과의 차이를 대상(표·DB 함수)별로
--      남긴다. 게임·콘솔·서버 함수의 데이터 요청은 모두 PostgREST 를 거쳐 'WITH pgrst_' 로 시작하는 쿼리 하나가 되므로 그것만
--      센다. 로그인·파일 저장소 요청은 PostgREST 를 안 거쳐 빠진다. 쿼리 종류가 5000 을 넘으면 드물게 쓰인 것부터 밀려나
--      그 사이 몫이 빠질 수 있다.
--    · 서버 함수 호출 수 — 함수마다 맨 앞에서 ts_usage_count_call 로 1 씩 더한다(공통 구간 usage-count).
--    · 전송량은 쌓을 때 어림해 둔다 — 표 읽기는 건수 × 그 표 한 줄 크기(PostgREST 응답이 한 줄로 묶여 기록돼 실제 줄 수는
--      모른다), 쓰기는 0, DB 함수·서버 함수는 건수 × usage_target_size 의 잰 크기. 크기를 모르면 unsized 로 따로 센다.
--    Supabase 기록(로그) 조회는 쓰지 않는다 — 1시간 범위 한 번에 0.17~0.34GB 를 읽어, 매시간 돌리면 게임 하나가 무료 한도를
--    넘긴다(2026-11-02 실측).
--    기능 묶음은 ts_usage_feature 가 대상 이름으로 정한다 — 묶음을 바꾸면 쌓인 기록도 그대로 다시 묶인다.
--    통계 초기화·쿼리 기록 밀림·수집이 밀린 시간은 usage_hour_gaps 에 사유를 남겨 화면이 "일부 빠졌을 수 있음"으로 보인다.
--    실패는 수집 함수가 삼켜 자동 작업 기록엔 성공으로 남으므로, 매시 15분 ts_usage_check 가 상태를 보고 실패로 끝낸다.
create extension if not exists pg_stat_statements with schema extensions;  -- Supabase 는 기본으로 켜 둔다

create table if not exists public.usage_hourly (
  hour    timestamptz not null,
  kind    text        not null check (kind in ('request', 'function')),
  target  text        not null,            -- 요청은 표·DB 함수 이름, 서버 함수는 함수 이름
  calls   bigint      not null,
  bytes   bigint      not null default 0,  -- 어림 전송량
  unsized bigint      not null default 0,  -- 그중 크기를 몰라 전송량에 못 넣은 건수
  primary key (hour, kind, target)
);
alter table public.usage_hourly add column if not exists bytes bigint not null default 0;
alter table public.usage_hourly add column if not exists unsized bigint not null default 0;
alter table public.usage_hourly enable row level security;
-- [의도적] 정책 없음 — 아래 함수들이 쓰고 운영 콘솔이 ts_admin_usage 로만 읽는다.
revoke all on table public.usage_hourly from anon, authenticated;

-- DB 함수·서버 함수 응답 한 건의 크기. 기록 조회로 재서 넣는다(콘솔 화면은 없다). 표 읽기는 그때그때 표 한 줄을 재므로 여기 없다.
create table if not exists public.usage_target_size (
  target      text        primary key,
  size        numeric     not null,
  sample      bigint      not null,      -- 잰 응답 수 — 적으면 믿기 어렵다
  measured_at timestamptz not null default now()
);
alter table public.usage_target_size enable row level security;
-- [의도적] 정책 없음 — ts_usage_collect·ts_usage_count_call 이 읽는다.
revoke all on table public.usage_target_size from anon, authenticated;

-- 기록(로그) 조회로 모으던 때의 칸(sized: 크기가 남은 건수)에서 잰 크기를 옮기고 걷어 낸다. 이미 설치된 곳에서만 돈다.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'usage_hourly' and column_name = 'sized') then
    execute $q$
      insert into public.usage_target_size (target, size, sample, measured_at)
      select regexp_replace(target, '^.*/', ''), sum(bytes)::numeric / sum(sized), sum(sized), max(hour)
        from public.usage_hourly where sized > 0
       group by 1
      on conflict (target) do nothing$q$;
    execute 'update public.usage_hourly set unsized = greatest(calls - sized, 0) where sized < calls';
    execute 'alter table public.usage_hourly drop column sized';
  end if;
end $$;

-- 직전 누계. 한 번도 성공한 적 없으면 기준만 남기고 세지 않는다 — 그때까지 몇 달 치 쌓인 누계가 한 시간에 몰리지 않게.
create table if not exists public.usage_stmt_last (
  userid  oid    not null,
  queryid bigint not null,
  calls   bigint not null,
  primary key (userid, queryid)
);
alter table public.usage_stmt_last enable row level security;
-- [의도적] 정책 없음 — ts_usage_collect 전용.
revoke all on table public.usage_stmt_last from anon, authenticated;

-- 수집 상태 1행. 깨어난 시각(last_run_at)은 시작할 때 남긴다 — 끝까지 못 가도 돌았는지는 보인다.
-- last_ok_at 은 요청 수를 마지막으로 제대로 센 때 — 그 뒤로 밀린 시간 수를 여기서 잰다.
-- stats_reset 은 그때 본 통계 초기화 시각 — 바뀌었으면 그 사이 몫을 이전 값과 견줄 수 없다.
create table if not exists public.usage_sync_state (
  id           boolean     primary key default true check (id),
  last_run_at  timestamptz,
  finished_at  timestamptz,
  last_ok      boolean,
  last_message text,
  last_ok_at   timestamptz,
  stats_reset  timestamptz
);
alter table public.usage_sync_state add column if not exists last_ok_at  timestamptz;
alter table public.usage_sync_state add column if not exists stats_reset timestamptz;
alter table public.usage_sync_state drop column if exists dealloc;
-- 이 칸이 생기기 전에 이미 돌던 곳 — 마지막 성공을 그대로 옮겨 다음 실행이 기준값부터 다시 잡지 않게.
update public.usage_sync_state set last_ok_at = finished_at where last_ok and last_ok_at is null;
alter table public.usage_sync_state drop column if exists metric_at;
alter table public.usage_sync_state drop column if exists metric_bytes;
alter table public.usage_sync_state drop column if exists logs_until;
alter table public.usage_sync_state enable row level security;
-- [의도적] 정책 없음 — ts_usage_collect 전용.
revoke all on table public.usage_sync_state from anon, authenticated;

-- 숫자가 온전하지 않을 수 있는 시간과 그 사유(통계 초기화·쿼리 기록 밀림·밀린 몫을 나눠 넣음). 영구 보관.
create table if not exists public.usage_hour_gaps (
  hour    timestamptz primary key,
  reasons text[]      not null
);
alter table public.usage_hour_gaps enable row level security;
-- [의도적] 정책 없음 — ts_usage_collect 가 쓰고 운영 콘솔이 ts_admin_usage 로만 읽는다.
revoke all on table public.usage_hour_gaps from anon, authenticated;

-- 기록 조회·서버 지표로 모으던 때의 것 — 이미 설치된 곳에서 걷어 낸다.
drop function if exists public.ts_usage_add_egress(timestamptz, bigint, integer);
drop table if exists public.usage_egress_hourly;
drop function if exists public.ts_usage_sync_start(int);
drop function if exists public.ts_usage_sync_finish(boolean, text, timestamptz, numeric, timestamptz);
drop function if exists public.ts_usage_sync_finish(boolean, text, timestamptz);
drop function if exists public.ts_usage_sync_kick();

-- 저장 용량(DB 크기·파일 저장 공간)의 날별 기록 — 요금이 용량으로 붙는 항목이라 흐름을 남긴다. 영구 보관.
-- 날짜는 게임 시간대. 수집이 깨어날 때마다 그날 줄을 지금 값으로 덮어쓰므로 그날 마지막 값이 남는다.
create table if not exists public.usage_size_daily (
  day           date        primary key,
  db_bytes      bigint      not null,
  storage_bytes bigint      not null,
  at            timestamptz not null default now()
);
alter table public.usage_size_daily enable row level security;
-- [의도적] 정책 없음 — 아래 함수로 쓰고 운영 콘솔이 ts_admin_usage 로만 읽는다.
revoke all on table public.usage_size_daily from anon, authenticated;

-- DB 크기는 서버의 DB 전부를 더한다 — Supabase 사용량 화면의 Database Size 가 이 값이다
-- (게임 DB 외에 기본 빈 DB 2개, 약 15MB. 2026-11-04 두 게임에서 소수점까지 대조).
create or replace function public.ts_usage_record_size()
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.usage_size_daily as s (day, db_bytes, storage_bytes, at)
  values (public.ts_game_today(), (select sum(pg_database_size(oid))::bigint from pg_database),
          (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects), now())
  on conflict (day) do update
    set db_bytes = excluded.db_bytes, storage_bytes = excluded.storage_bytes, at = excluded.at;
$$;

revoke all on function public.ts_usage_record_size() from public, anon, authenticated, service_role;

-- 대상(표·DB 함수·서버 함수 이름)을 기능 묶음 이름으로. 위에서부터 처음 맞는 것 — 운영 콘솔(ts_admin_…·admin-…)을 먼저
-- 걸러 플레이어 몫과 섞이지 않게 한다. 새 기능을 더하면 여기에 한 줄 더한다(없으면 "기타").
-- 새 이름은 콘솔 서버 상태 화면의 FEATURE_INFO 에도 설명을 더한다(SdkAudit R16 이 대조한다).
create or replace function public.ts_usage_feature(p_kind text, p_target text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_kind = 'request' and p_target like '/auth/%'     then '로그인'
    when p_kind = 'request' and p_target like '/storage/%'  then '파일'
    when p_kind = 'request' and p_target like '/realtime/%' then '실시간'
    when n ~ '^(ts_admin_|ts_schema|admin-)'                then '운영 콘솔'
    when n ~ '^(usage-sync$|ts_usage_)'                     then '사용량 수집'
    when n ~ 'remote_config'                                then '원격 설정'
    when n ~ '^(user_sessions|ts_session_|ts_after_sign_in|ts_record_daily_activity|ts_anon_recovery)' then '접속 관리'
    when n ~ '^(user_data|ts_ensure_my_row|ts_user_data_reset_pending)' then '세이브'
    when n ~ 'lobby'                                        then '매치 로비'
    when n ~ 'chat'                                         then '채팅'
    when n ~ 'friend'                                       then '친구'
    when n ~ 'leaderboard'                                  then '리더보드'
    when n ~ 'coupon'                                       then '쿠폰'
    when n ~ 'match'                                        then '매치 결과'
    when n ~ 'mail'                                         then '우편'
    when n ~ 'purchase'                                     then '결제'
    when n ~ 'support'                                      then '고객센터'
    when n ~ 'push'                                         then '푸시'
    when n ~ 'withdrawal'                                   then '탈퇴'
    when n ~ '(display_?name|profile)'                      then '프로필'
    when n ~ 'ban'                                          then '계정 차단'
    when n ~ '^apple-token$'                                then '로그인'
    when n ~ '^(ts_server_now|ts_server_config|game_servers|ts_default_server)' then '서버 설정'
    else '기타'
  end
  from (select lower(regexp_replace(coalesce(p_target, ''), '^.*/', '')) as n) x;
$$;

revoke all on function public.ts_usage_feature(text, text) from public, anon, authenticated;

-- 응답 한 건에 붙는 머리글 크기 — 본문이 수십 바이트인 게임 요청은 전송량 대부분이 이것이다.
-- 2026-11-03 ProjectR 에 로그인 없이 보낸 표 읽기·DB 함수·거절 응답·서버 함수가 모두 900~1,060바이트(HTTP/1.1)였다.
-- 로그인한 요청은 재지 않았다. 이 값을 더하자 두 게임 합계가 Supabase 사용량 화면의 하루 전송량과 맞았다.
create or replace function public.ts_usage_header_bytes()
returns int
language sql
immutable
set search_path = public
as $$ select 1000 $$;

revoke all on function public.ts_usage_header_bytes() from public, anon, authenticated;

-- 서버 함수가 불릴 때마다 그 시간 줄에 1 을 더한다. 전송량은 머리글에 잰 본문 크기가 있으면 함께 더한다.
create or replace function public.ts_usage_count_call(p_name text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.usage_hourly as u (hour, kind, target, calls, bytes, unsized)
  select date_trunc('hour', now()), 'function', left(coalesce(p_name, ''), 100), 1,
         public.ts_usage_header_bytes() + coalesce(round(s.size), 0), case when s.size is null then 1 else 0 end
    from (select 1) one
    left join public.usage_target_size s on s.target = left(coalesce(p_name, ''), 100)
  on conflict (hour, kind, target) do update
    set calls = u.calls + 1, bytes = u.bytes + excluded.bytes, unsized = u.unsized + excluded.unsized;
$$;

revoke all on function public.ts_usage_count_call(text) from public, anon, authenticated;
grant execute on function public.ts_usage_count_call(text) to service_role;

-- 표 한 줄을 응답 꼴(JSON)로 만든 크기의 평균 — 앞 200줄로 잰다. 칸을 주면 그 칸만(게임이 실제로 받은 칸), 없으면 한 줄 전체.
-- 못 재면 null(크기 모름) — 표 하나 때문에 그 시간 수집 전체가 멈추지 않게.
drop function if exists public.ts_usage_row_size(text);
create or replace function public.ts_usage_row_size(p_table text, p_cols text[] default null)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v     numeric;
  v_sel text;
begin
  select coalesce(string_agg(format('%I', c), ', '), '*') into v_sel from unnest(p_cols) c;
  execute format('select avg(octet_length(row_to_json(t)::text)) from (select %s from public.%I limit 200) t', v_sel, p_table) into v;
  return coalesce(v, 0);
exception when others then
  return null;
end;
$$;

revoke all on function public.ts_usage_row_size(text, text[]) from public, anon, authenticated;

-- 매시 5분. 저장 용량을 남기고, 실행 횟수 누계의 직전과의 차이를 지난 시간 줄로 남긴다.
--   · 직전 성공 뒤 여러 시간이 밀렸으면 그 몫을 그 시간들에 고르게 나눈다(어느 시간 몫인지 모른다 — 한 막대에 몰리지 않게).
--     일주일보다 오래 밀렸으면 마지막 일주일에 나누고 그 앞은 "기록 없음"으로 남긴다.
--   · 통계가 초기화됐으면 지금 누계 전부가 초기화 뒤 몫이다(그 전 몫은 빠진다). 쿼리 기록이 밀려났으면 그 쿼리 몫이 덜 잡힌다.
--     모두 usage_hour_gaps 에 사유로 남긴다.
--   · 세던 쿼리가 하나도 안 보이면 0건으로 성공하지 않고 실패로 남긴다.
--   · 플레이어 요청(anon·authenticated)만 센다 — 서버 함수·운영 콘솔이 안에서 부른 것(service_role)은 그 함수 호출로 이미 잡혔다.
--   · 모든 요청(쓰기 포함)에 머리글 크기(ts_usage_header_bytes)를 더하고, 본문은 아래처럼 어림한다.
--   · 읽기 한 건 크기는 쿼리마다 어림한다: 표는 그 쿼리가 고른 칸만으로, "바뀐 것만 받기"(updated_at > …)는 대개 빈 목록이라 2바이트,
--     값을 안 돌려주는 DB 함수는 0, 그 밖의 DB 함수는 잰 크기(usage_target_size).
--   · 저장 용량 기록이나 표 크기 재기가 실패해도 요청 수는 쌓는다.
create or replace function public.ts_usage_collect()
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_hour      timestamptz := date_trunc('hour', now()) - interval '1 hour';
  v_state     public.usage_sync_state;
  v_reset     timestamptz;
  v_first     boolean;
  v_was_reset boolean := false;
  v_all_hours int := 1;
  v_hours     int := 1;
  v_calls     bigint := 0;
  v_reasons   text[] := '{}';
  v_size_err  text;
  v_players   oid[] := array(select oid from pg_roles where rolname in ('anon', 'authenticated'));
begin
  insert into public.usage_sync_state (id) values (true) on conflict (id) do nothing;
  update public.usage_sync_state set last_run_at = now() where id returning * into v_state;

  begin
    perform public.ts_usage_record_size();
  exception when others then
    v_size_err := left(sqlerrm, 300);
  end;

  -- 아래가 실패해도 깨어난 시각은 남고, 실패는 같은 트랜잭션 안에서 상태 행에 적는다(콘솔 서버 상태와 ts_usage_check 가 본다).
  begin
    select i.stats_reset into v_reset from extensions.pg_stat_statements_info() i;
    v_first := v_state.last_ok_at is null;

    if not v_first then
      -- 이전 값을 모르면(이 칸이 생긴 뒤 첫 실행) 초기화로 보지 않는다 — 몇 달 치 누계가 한 시간에 몰린다.
      v_was_reset := v_state.stats_reset is not null and v_state.stats_reset is distinct from v_reset;
      if v_was_reset then
        v_reasons := v_reasons || '서버 통계가 초기화됨'::text;
      end if;
      -- 직전 성공이 든 시간부터 지난 시간까지(평소엔 한 시간). 일주일보다 오래 밀렸으면 마지막 일주일에 나누고
      -- 그 앞 시간은 "기록 없음"으로 남긴다.
      v_all_hours := (extract(epoch from v_hour - least(v_hour, date_trunc('hour', v_state.last_ok_at))) / 3600)::int + 1;
      v_hours := least(v_all_hours, 168);
    end if;

    -- 임시 표는 pg_temp 로 적는다 — 검색 경로에서 pg_temp 가 맨 뒤라 같은 이름의 public 표가 있으면 그쪽을 읽는다.
    -- 한 트랜잭션에서 두 번 불려도(손으로 다시 돌릴 때) 겹치지 않게 먼저 지운다.
    drop table if exists pg_temp._usage_cur, pg_temp._usage_delta;
    create temp table _usage_cur on commit drop as
    select s.userid, s.queryid, sum(s.calls)::bigint as calls,
           coalesce(min(substring(s.query from '"public"\."([A-Za-z0-9_]+)"')), '(알 수 없음)') as target,
           bool_or(s.query ~* '^WITH pgrst_source AS \(\s*(INSERT|UPDATE|DELETE)') as is_write,
           min(regexp_replace(s.query, '\s+', ' ', 'g')) as query
      from extensions.pg_stat_statements s
     where s.toplevel
       and s.dbid = (select oid from pg_database where datname = current_database())
       and s.userid = any(v_players)
       and s.query like 'WITH pgrst\_%'
     group by s.userid, s.queryid;

    if not v_first and not v_was_reset then
      -- 세던 쿼리가 하나도 안 보이면 쿼리 꼴이 바뀌었거나 읽을 권한이 없는 것 — "0건"으로 조용히 성공하지 않게 실패로 끝낸다.
      -- 직전 목록은 플레이어 몫만 본다(예전에 함께 세던 서버 쪽 쿼리가 남아 있어도 밀림으로 보지 않게).
      if not exists (select 1 from pg_temp._usage_cur)
         and exists (select 1 from public.usage_stmt_last where userid = any(v_players)) then
        raise exception 'usage_no_queries: 세던 요청 쿼리를 하나도 찾지 못했습니다(쿼리 꼴이 바뀌었거나 읽을 권한이 없음)';
      end if;
      -- 세던 쿼리가 통계에서 사라졌거나 누계가 줄었으면(밀려났다 다시 생김) 그 사이 몫이 덜 잡힌다.
      if exists (select 1 from public.usage_stmt_last l
                   left join pg_temp._usage_cur c on c.userid = l.userid and c.queryid = l.queryid
                  where l.userid = any(v_players) and (c.queryid is null or c.calls < l.calls)) then
        v_reasons := v_reasons || '드물게 쓰인 요청 기록이 밀려남'::text;
      end if;
    end if;

    if not v_first then
      -- 처음 보는 쿼리·누계가 줄어든 쿼리·통계 초기화 뒤에는 지금 값 전부가 그 사이 몫이다.
      -- shape: 한 건 크기를 가르는 쿼리 꼴 — 쓰기 'w', 바뀐 것만 받기 'poll', 고른 칸 목록('a,b'), 칸을 모르면 '*'.
      -- 다른 표를 붙여 읽는 쿼리(LATERAL)는 칸만으로 못 재 한 줄 전체로 본다.
      create temp table _usage_delta on commit drop as
      select c.target, c.is_write,
             case when v_was_reset or l.calls is null or c.calls < l.calls then c.calls else c.calls - l.calls end as calls,
             case
               when c.is_write then 'w'
               when c.query ~ ('"public"\."' || c.target || '"\."updated_at" > \$') then 'poll'
               when c.query ~ 'LATERAL' or c.query ~ ('"public"\."' || c.target || '"\.\*') then '*'
               else coalesce((select string_agg(distinct m[1], ',' order by m[1])
                                from regexp_matches(split_part(c.query, ' FROM ', 1),
                                                    '"public"\."' || c.target || '"\."([A-Za-z0-9_]+)"', 'g') m), '*')
             end as shape
        from pg_temp._usage_cur c
        left join public.usage_stmt_last l on l.userid = c.userid and l.queryid = c.queryid;

      select coalesce(sum(calls), 0) into v_calls from pg_temp._usage_delta;
      if v_hours > 1 and v_calls > 0 then
        v_reasons := v_reasons || case when v_all_hours > v_hours
                                       then format('%s시간 치를 마지막 %s시간에 고르게 나눔', v_all_hours, v_hours)
                                       else format('%s시간 치를 고르게 나눔', v_hours) end;
      end if;

      with per_shape as (
        select target, shape,
               sum(calls)::bigint as calls,
               coalesce(sum(calls) filter (where not is_write), 0)::bigint as reads
          from pg_temp._usage_delta
         group by target, shape
        having sum(calls) > 0
      ),
      -- 한 건 크기(위 머리 주석). null 이면 크기 모름.
      -- materialized: 아래에서 시간 수만큼 곱해져도 표 크기는 꼴마다 한 번만 잰다.
      sized as materialized (
        select p.target, p.shape, p.calls, p.reads,
               case
                 when p.reads = 0 then 0::numeric
                 when p.shape = 'poll' then 2::numeric
                 when to_regclass('public.' || quote_ident(p.target)) is not null
                   then public.ts_usage_row_size(p.target, case when p.shape = '*' then null else string_to_array(p.shape, ',') end)
                 when z.size is not null then z.size
                 when exists (select 1 from pg_proc f
                               where f.pronamespace = 'public'::regnamespace and f.proname = p.target
                                 and f.prorettype = 'void'::regtype) then 0::numeric
               end as size
          from per_shape p
          left join public.usage_target_size z on z.target = p.target
      ),
      -- 시간마다 요청 몫 — 나머지는 마지막 시간에 붙인다.
      parts as (
        select h.hour, s.target, s.shape, s.size, s.calls as total, s.reads as total_reads,
               s.calls / v_hours + case when h.hour = v_hour then s.calls % v_hours else 0 end as calls
          from sized s
          cross join generate_series(v_hour - make_interval(hours => v_hours - 1), v_hour, interval '1 hour') as h(hour)
      ),
      -- 읽기는 그 시간 요청 몫에 비례해 누적으로 자른다 — 합이 맞고, 한 시간의 읽기가 그 시간 요청보다 많아지지 않는다.
      split as (
        select hour, target, size, calls,
               (total_reads * sum(calls) over w) / total - (total_reads * (sum(calls) over w - calls)) / total as reads
          from parts
        window w as (partition by target, shape order by hour)
      )
      -- 같은 시간·대상이 꼴마다 여러 줄이라 합쳐서 넣는다(한 문장에서 같은 줄을 두 번 고칠 수 없다).
      insert into public.usage_hourly as u (hour, kind, target, calls, bytes, unsized)
      select hour, 'request', target, sum(calls),
             sum(calls * public.ts_usage_header_bytes() + case when size is null then 0 else round(reads * size) end),
             sum(case when size is null then reads else 0 end)
        from split
       where calls > 0
       group by hour, target
      on conflict (hour, kind, target) do update
        set calls = u.calls + excluded.calls, bytes = u.bytes + excluded.bytes, unsized = u.unsized + excluded.unsized;

      if cardinality(v_reasons) > 0 then
        insert into public.usage_hour_gaps as g (hour, reasons)
        select h, v_reasons
          from generate_series(v_hour - make_interval(hours => v_hours - 1), v_hour, interval '1 hour') h
        on conflict (hour) do update
          set reasons = (select array_agg(distinct r) from unnest(g.reasons || excluded.reasons) r);
      end if;
      -- 일주일보다 오래 밀렸으면 그 앞 시간은 0 이 아니라 기록이 없는 것이다(최대 1년 치만 표시).
      if v_all_hours > v_hours then
        insert into public.usage_hour_gaps as g (hour, reasons)
        select h, array['수집이 멈춰 기록 없음']
          from generate_series(greatest(v_hour - make_interval(hours => v_all_hours - 1), v_hour - interval '8760 hours'),
                               v_hour - make_interval(hours => v_hours), interval '1 hour') h
        on conflict (hour) do update
          set reasons = (select array_agg(distinct r) from unnest(g.reasons || excluded.reasons) r);
      end if;
    end if;

    delete from public.usage_stmt_last;
    insert into public.usage_stmt_last (userid, queryid, calls) select userid, queryid, calls from pg_temp._usage_cur;

    update public.usage_sync_state
       set finished_at = now(), last_ok = v_size_err is null, last_ok_at = now(),
           stats_reset = v_reset,
           last_message = concat_ws(' · ',
             case when v_first then '요청 수 기준값 저장' else format('요청 %s건', v_calls) end,
             nullif(array_to_string(v_reasons, ', '), ''),
             '저장 용량 기록 실패: ' || v_size_err)
     where id;
  exception when others then
    update public.usage_sync_state
       set finished_at = now(), last_ok = false,
           last_message = left(concat_ws(' · ', sqlerrm, '저장 용량 기록 실패: ' || v_size_err), 1000)
     where id;
  end;
end;
$$;

comment on function public.ts_usage_collect() is 'Supabase 사용량 기록 — 저장 용량과 지난 시간의 요청 수·어림 전송량. cron 이 매시 5분에 부른다.';
revoke all on function public.ts_usage_collect() from public, anon, authenticated;

-- 위 수집은 실패를 삼켜(상태 행에 적으려고) 자동 작업 기록엔 늘 성공으로 남는다. 그래서 결과를 따로 본다 —
-- 마지막 수집이 실패했거나 두 시간 넘게 안 돌았으면 실패로 끝내 "자동 작업" 화면에 빨갛게 보이게 한다.
create or replace function public.ts_usage_check()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.usage_sync_state;
begin
  select * into v from public.usage_sync_state where id;
  if v.last_run_at is null then
    return 0;  -- 막 설치해 아직 한 번도 안 돈 곳
  end if;
  -- 매시 5분 실행·15분 확인이라 한 번 빠지면 1시간 10분, 두 번 빠지면 2시간 10분 — 그 사이로 잡는다(경계에 걸지 않게).
  if v.last_run_at < now() - interval '2 hours' then
    raise exception 'usage_stale: 사용량 수집이 % 뒤로 돌지 않았습니다',
      to_char(v.last_run_at at time zone public.ts_game_time_zone(), 'MM-DD HH24:MI');
  end if;
  if v.last_ok is false then
    raise exception 'usage_failed: %', coalesce(v.last_message, '마지막 수집에 실패했습니다');
  end if;
  return 0;
end;
$$;

comment on function public.ts_usage_check() is 'Supabase 사용량 수집이 제때 됐는지 확인한다(마지막 실패 또는 두 시간 넘게 안 돌았으면 실패). cron 이 매시 15분에 부른다.';
revoke all on function public.ts_usage_check() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'usage-sync') then
    perform cron.unschedule('usage-sync');
  end if;
  if exists (select 1 from cron.job where jobname = 'usage-sync-check') then
    perform cron.unschedule('usage-sync-check');
  end if;
end $$;
select cron.schedule(
  'usage-sync',
  '5 * * * *',
  'select public.ts_usage_collect()'
);
select cron.schedule(
  'usage-sync-check',
  '15 * * * *',
  'select public.ts_usage_check()'
);

-- ---------------------------------------------------------------------------
-- 관리용 명령어 (필요 시 SQL Editor에서 직접 실행)
-- ---------------------------------------------------------------------------

-- cron job 목록 확인
-- select * from cron.job;

-- job 실행 로그 확인
-- select * from cron.job_run_details
-- where jobname in ('cleanup-expired-mails', 'withdrawal-cleanup')
-- order by start_time desc limit 20;

-- job 삭제 (필요 시)
-- select cron.unschedule('cleanup-expired-mails');
-- select cron.unschedule('withdrawal-cleanup');


-- #############################################################################
-- 10. 계정 차단 메시지
-- #############################################################################

-- =============================================================================
-- 10_bans.sql  — 차단(Ban) 어드민 메시지
-- 선행: 01_servers.sql ~ 09_cron_jobs.sql
-- =============================================================================
-- Supabase 네이티브 ban(auth.users.banned_until)을 사용하는 프로젝트에서
-- 어드민이 작성한 사유 메시지를 플레이어에게 전달하기 위한 테이블.
-- SDK의 get-ban-info Edge Function이 이 테이블을 읽어 SupabaseBanInfo.BanMessage로 반환합니다.
-- =============================================================================

-- 어드민 차단 메시지
create table if not exists public.user_ban_messages (
  account_id  uuid        primary key references auth.users(id) on delete cascade,
  ban_message text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- RLS 활성화 — 아래에서 모든 public 접근을 거부
-- 읽기는 get-ban-info Edge Function(service_role 클라이언트)만 허용
alter table public.user_ban_messages enable row level security;

comment on table public.user_ban_messages is
  '차단된 플레이어에게 표시할 어드민 메시지. auth.users.banned_until과 함께 사용.
   쓰기: service_role (Retool 또는 admin Edge Function).
   읽기: get-ban-info Edge Function (service_role) 경유 — 게임 클라이언트는 직접 접근 불가.';

-- ---------------------------------------------------------------------------
-- 어드민 플레이어 조회 — TrueBase.Admin(Retool 대체 도구) 전용. service_role만.
-- auth.users는 PostgREST에 노출되지 않으므로 SECURITY DEFINER 함수로 감싼다.
-- ---------------------------------------------------------------------------

-- 콘솔 표의 시각 정렬: p_sort 는 정렬할 칸(null 이면 마지막 활동, 'created' 면 가입 시각), p_asc 는 오래된 순.
-- 이 꼴(p_sort·p_asc)은 쪽을 나눠 주는 콘솔 목록 함수가 모두 같이 쓴다.
drop function if exists public.ts_admin_search_players(text, boolean, int, int);
create or replace function public.ts_admin_search_players(
  p_search      text    default null,
  p_banned_only boolean default false,
  p_page        int     default 1,
  p_page_size   int     default 20,
  p_sort        text    default null,
  p_asc         boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_page   int  := greatest(1, coalesce(p_page, 1));
  v_size   int  := least(100, greatest(1, coalesce(p_page_size, 20)));
  v_total  int;
  v_rows   jsonb;
begin
  -- count(*) over()를 페이지 쿼리 안에서 함께 구해 테이블을 두 번 스캔하지 않는다.
  select coalesce(jsonb_agg(to_jsonb(t) - 'total'), '[]'::jsonb),
         coalesce(max(t.total), 0)
    into v_rows, v_total
  from (
    select
      p.account_id,
      d.display_name,
      u.is_anonymous     as is_guest,
      p.platform,
      p.country_code,
      p.total_paid_krw,
      u.created_at,
      p.last_activity_at,
      count(*) over() as total
    from public.user_profiles p
    join auth.users u on u.id = p.account_id
    left join public.display_names d on d.account_id = p.account_id
    where p.withdrawn_at is null
      and (v_search is null
           or d.display_name ilike '%' || v_search || '%'
           or p.account_id::text ilike v_search || '%'
           or p.user_id ilike v_search || '%')
      and (not p_banned_only or (u.banned_until is not null and u.banned_until > now()))
    order by case when p_asc is true then (case when p_sort = 'created' then u.created_at else p.last_activity_at end) end asc nulls last,
             case when p_asc is not true then (case when p_sort = 'created' then u.created_at else p.last_activity_at end) end desc nulls last,
             p.account_id
    limit v_size offset (v_page - 1) * v_size
  ) t;

  -- 끝 쪽을 넘긴 요청은 줄이 없어 건수도 0 이 된다. 건수는 첫 쪽으로 다시 물어 "기록 없음"처럼 보이지 않게 한다.
  if v_total = 0 and v_page > 1 then
    v_total := (public.ts_admin_search_players(p_search, p_banned_only, 1, 1)->>'total')::int;
  end if;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'pageSize', v_size);
end;
$$;

create or replace function public.ts_admin_player_profile(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
begin
  select jsonb_build_object(
    'account_id',       p.account_id,
    'user_id',          p.user_id,
    'display_name',     d.display_name,
    'is_guest',         u.is_anonymous,
    'platform',         p.platform,
    'signup_platform',  p.signup_platform,
    'country_code',     p.country_code,
    'total_paid_krw',   p.total_paid_krw,
    -- total_paid_krw 는 환불분을 이미 뺀 값이다.
    'refund_count',     (select count(*) from public.purchases r where r.account_id = p.account_id and r.refunded_at is not null and r.is_test is not true and r.is_free is not true),
    'refund_krw',       (select coalesce(sum(r.price_amount_krw), 0) from public.purchases r where r.account_id = p.account_id and r.refunded_at is not null and r.is_test is not true and r.is_free is not true),
    'created_at',       u.created_at,
    'last_activity_at', p.last_activity_at,
    'last_sign_in_at',  u.last_sign_in_at,
    -- 미래 시각이면 탈퇴 예약(그 시각에 삭제), 지났으면 삭제 대기.
    'withdrawn_at',     p.withdrawn_at,
    'server_code',      gs.server_code
  )
  into v_row
  from public.user_profiles p
  join auth.users u on u.id = p.account_id
  left join public.display_names d on d.account_id = p.account_id
  left join public.game_servers gs on gs.id = p.server_id
  where p.account_id = p_account_id;

  if v_row is null then
    raise exception 'player_not_found';
  end if;

  return v_row;
end;
$$;

create or replace function public.ts_admin_player_ban_info(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_banned_until timestamptz;
  v_message      text;
  v_is_banned    boolean;
begin
  select banned_until into v_banned_until from auth.users where id = p_account_id;
  v_is_banned := v_banned_until is not null and v_banned_until > now();

  if v_is_banned then
    select ban_message into v_message from public.user_ban_messages where account_id = p_account_id;
  end if;

  return jsonb_build_object(
    'isBanned',    v_is_banned,
    'bannedUntil', case when v_is_banned then v_banned_until else null end,
    'banMessage',  v_message
  );
end;
$$;

comment on function public.ts_admin_search_players(text, boolean, int, int, text, boolean) is '플레이어 검색·목록. service_role 전용.';
comment on function public.ts_admin_player_profile(uuid) is '플레이어 1명 프로필(auth.users 포함). service_role 전용.';
comment on function public.ts_admin_player_ban_info(uuid) is '플레이어 1명 차단 정보. service_role 전용.';

revoke all on function public.ts_admin_search_players(text, boolean, int, int, text, boolean) from public, anon, authenticated;
revoke all on function public.ts_admin_player_profile(uuid) from public, anon, authenticated;
revoke all on function public.ts_admin_player_ban_info(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_search_players(text, boolean, int, int, text, boolean) to service_role;
grant execute on function public.ts_admin_player_profile(uuid) to service_role;
grant execute on function public.ts_admin_player_ban_info(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 게임 서버 관리 — TrueBase.Admin 전용
-- ---------------------------------------------------------------------------
-- allow_new_signups 는 다루지 않는다 — 가입 경로 어디에서도 읽지 않아 바꿔도 아무 일이 없다.
-- 서버 코드는 추가할 때만 정한다. 게임이 코드로 서버를 고르므로 나중에 바꾸면 이전 요청이 깨진다.
-- 삭제도 두지 않는다 — 프로필·세이브가 server_id 를 restrict 로 물고 있다.
create or replace function public.ts_admin_game_servers_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',              gs.id,
           'server_code',     gs.server_code,
           'display_name',    gs.display_name,
           'allow_transfers', gs.allow_transfers,
           'is_default',      gs.id = public.ts_default_server_id(),
           'player_count',    (select count(*) from public.user_profiles p where p.server_id = gs.id),
           'created_at',      gs.created_at
         ) order by gs.created_at, gs.id), '[]'::jsonb)
    from public.game_servers gs;
$$;

create or replace function public.ts_admin_game_server_upsert(
  p_id              uuid,
  p_server_code     text,
  p_display_name    text,
  p_allow_transfers boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text := btrim(coalesce(p_server_code, ''));
  v_name text := btrim(coalesce(p_display_name, ''));
  v_id   uuid;
begin
  if v_name = '' then
    raise exception 'server_display_name_empty';
  end if;

  if p_id is null then
    if v_code !~ '^[A-Za-z0-9_-]{1,32}$' then
      raise exception 'server_code_invalid';
    end if;
    if exists (select 1 from public.game_servers where server_code = v_code) then
      raise exception 'server_code_taken';
    end if;
    insert into public.game_servers (server_code, display_name, allow_transfers)
    values (v_code, v_name, coalesce(p_allow_transfers, true))
    returning id into v_id;
    return v_id;
  end if;

  update public.game_servers
     set display_name    = v_name,
         allow_transfers = coalesce(p_allow_transfers, allow_transfers)
   where id = p_id
  returning id into v_id;

  if v_id is null then
    raise exception 'server_not_found';
  end if;
  return v_id;
end;
$$;

comment on function public.ts_admin_game_servers_list() is '게임 서버 목록(플레이어 수·기본 서버 표시 포함). service_role 전용.';
comment on function public.ts_admin_game_server_upsert(uuid,text,text,boolean) is
  '게임 서버 추가(p_id null)·이름·이전 허용 수정. 코드는 추가 때만 정한다. service_role 전용.';

revoke all on function public.ts_admin_game_servers_list()                         from public, anon, authenticated;
revoke all on function public.ts_admin_game_server_upsert(uuid,text,text,boolean)  from public, anon, authenticated;
grant execute on function public.ts_admin_game_servers_list()                      to service_role;
grant execute on function public.ts_admin_game_server_upsert(uuid,text,text,boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 점검·최소 버전 — 운영 콘솔 "설정 › 점검·버전". 게임은 로그인 전에 SDK 로 ts_app_status 를 읽어 낮은 판이면
-- 업데이트 안내, 점검 중이면 점검 안내를 띄운다(화면은 게임이 그린다). 점검이 시작되면 아래 요청 앞 검사가
-- 로그인한 플레이어의 데이터 요청을 503 maintenance_in_progress 로 거절해, 이미 접속한 플레이어도 다음 요청(늦어도
-- SDK 접속 신호 60초)에 끊긴다 — SDK 는 저장된 로그인을 남긴 채 세션만 끊고 게임에 알린다.
-- 최소 버전도 같은 검사가 막는다 — SDK 가 데이터 요청마다 싣는 앱 판(x-app-version·x-app-platform 머리글)이 최소 판보다
-- 낮으면 426 update_required. 머리글이 없는 옛 빌드는 서버가 판을 모르므로 막지 않는다(그 빌드는 SDK 안내만 본다).
-- 점검 통과·버전 통과 권한이 있는 운영 계정(2절 operator_accounts)은 통과한다. 로그인 전 요청(anon)은 막지 않는다 —
-- 상태 조회·게스트 복구가 돌아야 한다. 예상 종료 시각은 안내용이라 지나도 저절로 풀리지 않는다(운영자가 끈다).
-- 시작 시각을 정해 두면 그때부터 막고, 그 전에는 상태 조회가 예정으로 알려 준다.
-- ---------------------------------------------------------------------------
create table if not exists public.app_gate_settings (
  id                    int         primary key default 1 check (id = 1),
  -- 플랫폼별 최소 판(Application.version 꼴, 숫자와 점). null 이면 제한 없음. 비교는 SDK 가 한다.
  android_min_version   text        check (android_min_version ~ '^[0-9]+(\.[0-9]+){0,3}$'),
  ios_min_version       text        check (ios_min_version ~ '^[0-9]+(\.[0-9]+){0,3}$'),
  -- 업데이트 안내의 스토어 주소. 안드로이드는 비우면 SDK 가 패키지 이름으로 Play 스토어 주소를 만든다.
  android_store_url     text,
  ios_store_url         text,
  maintenance_enabled   boolean     not null default false,
  maintenance_starts_at timestamptz,
  maintenance_ends_at   timestamptz,
  -- 점검 안내 문구. 기본 언어(1절)로 쓴 글과 언어별 글 {"en": "..."}.
  maintenance_message   text        not null default '',
  maintenance_localized jsonb       not null default '{}'::jsonb,
  updated_at            timestamptz not null default now(),
  updated_by            text
);
insert into public.app_gate_settings (id) values (1) on conflict (id) do nothing;
alter table public.app_gate_settings enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.app_gate_settings from anon, authenticated;

-- 옛 "점검 중 통과 유저 ID" 목록은 운영 계정(2절 operator_accounts)의 점검 통과 권한으로 옮겼다.
do $$
begin
  if to_regclass('public.maintenance_allow_users') is not null then
    insert into public.operator_accounts (user_id, note, maintenance_bypass, created_at, created_by)
    select a.user_id, a.note, true, a.created_at, a.created_by from public.maintenance_allow_users a
    on conflict (user_id) do update set maintenance_bypass = true;
    drop table public.maintenance_allow_users;
  end if;
end $$;

create or replace function public.ts_maintenance_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select s.maintenance_enabled and (s.maintenance_starts_at is null or s.maintenance_starts_at <= now())
                     from public.app_gate_settings s where s.id = 1), false);
$$;

create or replace function public.ts_maintenance_allowed(p_account uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.ts_operator_has(p_account, 'maintenance_bypass');
$$;

-- 게임이 로그인 전에도 부른다. 로그인 상태로 부르면 allowed·version_allowed 가 점검·최소 버전을 통과하는
-- 운영 계정인지 알려 준다.
create or replace function public.ts_app_status(p_platform text default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'min_version', case lower(coalesce(p_platform, '')) when 'android' then s.android_min_version
                                                       when 'ios' then s.ios_min_version end,
    'store_url',   case lower(coalesce(p_platform, '')) when 'android' then nullif(btrim(s.android_store_url), '')
                                                       when 'ios' then nullif(btrim(s.ios_store_url), '') end,
    'maintenance', case when s.maintenance_enabled then jsonb_build_object(
                     'active',    public.ts_maintenance_active(),
                     'starts_at', s.maintenance_starts_at,
                     'ends_at',   s.maintenance_ends_at,
                     'message',   s.maintenance_message,
                     'localized', s.maintenance_localized) end,
    'default_language', public.ts_game_default_language(),
    'allowed',     public.ts_maintenance_allowed(auth.uid()),
    'version_allowed', public.ts_operator_has(auth.uid(), 'version_bypass'),
    'server_now',  now())
    from public.app_gate_settings s where s.id = 1;
$$;

-- 콘솔 "설정 › 점검·버전"
create or replace function public.ts_admin_app_gate_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'android_min_version', s.android_min_version, 'ios_min_version', s.ios_min_version,
    'android_store_url', s.android_store_url, 'ios_store_url', s.ios_store_url,
    'maintenance_enabled', s.maintenance_enabled, 'maintenance_active', public.ts_maintenance_active(),
    'maintenance_starts_at', s.maintenance_starts_at, 'maintenance_ends_at', s.maintenance_ends_at,
    'maintenance_message', s.maintenance_message, 'maintenance_localized', s.maintenance_localized,
    'updated_at', s.updated_at, 'updated_by', s.updated_by)
    from public.app_gate_settings s where s.id = 1;
$$;

-- 화면의 값 전부를 한 번에 저장한다. 빈 판·주소는 null(제한 없음·자동 주소).
-- p_expected_updated_at: 화면이 읽어 둔 updated_at. 그 사이 다른 운영자가 바꿨으면 app_gate_conflict 로 거절한다 —
-- 낡은 화면이 점검을 다시 켜거나 끄지 않게.
drop function if exists public.ts_admin_app_gate_update(text, text, text, text, boolean, timestamptz, timestamptz, text, jsonb, text);
create or replace function public.ts_admin_app_gate_update(
  p_android_min_version text, p_ios_min_version text, p_android_store_url text, p_ios_store_url text,
  p_maintenance_enabled boolean, p_maintenance_starts_at timestamptz, p_maintenance_ends_at timestamptz,
  p_maintenance_message text, p_maintenance_localized jsonb, p_by text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_android text := nullif(btrim(coalesce(p_android_min_version, '')), '');
  v_ios     text := nullif(btrim(coalesce(p_ios_min_version, '')), '');
begin
  if p_expected_updated_at is not null
     and (select s.updated_at from public.app_gate_settings s where s.id = 1 for update) <> p_expected_updated_at then
    raise exception 'app_gate_conflict';
  end if;
  if (v_android is not null and v_android !~ '^[0-9]+(\.[0-9]+){0,3}$')
     or (v_ios is not null and v_ios !~ '^[0-9]+(\.[0-9]+){0,3}$') then
    raise exception 'app_version_invalid';
  end if;
  if p_maintenance_localized is not null and jsonb_typeof(p_maintenance_localized) <> 'object' then
    raise exception 'maintenance_localized_invalid';
  end if;
  if p_maintenance_starts_at is not null and p_maintenance_ends_at is not null
     and p_maintenance_ends_at <= p_maintenance_starts_at then
    raise exception 'maintenance_time_invalid';
  end if;
  update public.app_gate_settings
     set android_min_version = v_android, ios_min_version = v_ios,
         android_store_url = nullif(btrim(coalesce(p_android_store_url, '')), ''),
         ios_store_url = nullif(btrim(coalesce(p_ios_store_url, '')), ''),
         maintenance_enabled = coalesce(p_maintenance_enabled, false),
         maintenance_starts_at = p_maintenance_starts_at, maintenance_ends_at = p_maintenance_ends_at,
         maintenance_message = coalesce(p_maintenance_message, ''),
         maintenance_localized = coalesce(p_maintenance_localized, '{}'::jsonb),
         updated_at = now(), updated_by = p_by
   where id = 1;
  return public.ts_admin_app_gate_get();
end;
$$;

create or replace function public.ts_admin_maintenance_allow_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', a.user_id, 'note', a.note, 'created_at', a.created_at, 'created_by', a.created_by,
           'display_name', (select d.display_name from public.user_profiles p
                              join public.display_names d on d.account_id = p.account_id
                             where p.user_id = a.user_id limit 1))
           order by a.created_at), '[]'::jsonb)
    from public.operator_accounts a
   where a.maintenance_bypass;
$$;

-- 아래 둘과 위 목록은 옛 콘솔 화면("점검 중 통과 유저 ID")용이다 — 운영 계정의 점검 통과 권한만 켜고 끈다.
create or replace function public.ts_admin_maintenance_allow_add(p_user_id text, p_note text default '', p_by text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.user_profiles where user_id = btrim(coalesce(p_user_id, ''))) then
    raise exception 'maintenance_user_not_found';
  end if;
  insert into public.operator_accounts (user_id, note, maintenance_bypass, created_by)
  values (btrim(p_user_id), left(coalesce(p_note, ''), 100), true, p_by)
  on conflict (user_id) do update set note = excluded.note, maintenance_bypass = true, updated_at = now();
end;
$$;

create or replace function public.ts_admin_maintenance_allow_remove(p_user_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.operator_accounts set maintenance_bypass = false, updated_at = now() where user_id = p_user_id;
  -- 남은 권한이 없으면 운영 계정에서도 뺀다.
  delete from public.operator_accounts
   where user_id = p_user_id
     and not (maintenance_bypass or version_bypass or hide_from_stats or config_preview or test_recipient);
end;
$$;

-- 콘솔 "설정 › 운영 계정"
create or replace function public.ts_admin_operator_accounts_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', o.user_id, 'note', o.note,
           'maintenance_bypass', o.maintenance_bypass, 'version_bypass', o.version_bypass,
           'hide_from_stats', o.hide_from_stats, 'config_preview', o.config_preview, 'test_recipient', o.test_recipient,
           'created_at', o.created_at, 'created_by', o.created_by, 'updated_at', o.updated_at,
           'account_id', a.account_id,
           'display_name', (select d.display_name from public.display_names d where d.account_id = a.account_id))
           order by o.created_at), '[]'::jsonb)
    from public.operator_accounts o
    -- 계정은 ts_operator_has 와 같은 규칙으로 찾는다 — 게스트 때 유저 ID 로 등록한 뒤 연동해도 이어진다.
    left join lateral (
      select coalesce(
        (select p.account_id from public.user_profiles p where p.user_id = o.user_id and p.account_id is not null limit 1),
        (select u.id from auth.users u
          where o.user_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and u.id = o.user_id::uuid),
        (select i.user_id from auth.identities i
          where i.provider_id = o.user_id and i.identity_data ->> 'sub' = o.user_id limit 1)) as account_id
    ) a on true;
$$;

-- 등록·수정 한 번에. 권한은 화면의 값 그대로 덮어쓴다.
create or replace function public.ts_admin_operator_account_set(
  p_user_id text, p_note text,
  p_maintenance_bypass boolean, p_version_bypass boolean, p_hide_from_stats boolean,
  p_config_preview boolean, p_test_recipient boolean,
  p_by text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_in text := btrim(coalesce(p_user_id, ''));
  v_id text;
begin
  -- 계정 번호를 넣었는데 그 계정에 프로필 유저 ID·연동된 구글·애플 계정 번호가 따로 있으면 그것으로 적는다 — 계정 번호는
  -- 재가입·전체 초기화 뒤 새 계정으로 이어지지 않는다. 이미 계정 번호로 적힌 줄은 그 값으로 옮긴다.
  v_id := v_in;
  if v_in ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_id := coalesce(
      (select p.user_id from public.user_profiles p where p.account_id = v_in::uuid),
      (select i.identity_data ->> 'sub' from auth.identities i
        where i.user_id = v_in::uuid and i.provider in ('google', 'apple') order by i.created_at limit 1),
      v_in);
    if v_id <> v_in then
      if exists (select 1 from public.operator_accounts where user_id = v_id) then
        delete from public.operator_accounts where user_id = v_in;
      else
        update public.operator_accounts set user_id = v_id where user_id = v_in;
      end if;
    end if;
  end if;

  -- 프로필이 없어도 로그인한 적 있는 계정(계정 번호·연동된 구글·애플 계정 번호)이면 받는다 — 플레이어 전체 초기화 뒤
  -- 점검 중에는 로그인 후처리가 막혀 프로필이 생기지 않는다(ts_operator_has 와 같은 규칙).
  if not exists (select 1 from public.user_profiles where user_id = v_id)
     and not exists (select 1 from auth.users where id::text = v_id)
     and not exists (select 1 from auth.identities where identity_data ->> 'sub' = v_id) then
    raise exception 'operator_user_not_found';
  end if;
  insert into public.operator_accounts
    (user_id, note, maintenance_bypass, version_bypass, hide_from_stats, config_preview, test_recipient, created_by)
  values (v_id, left(coalesce(p_note, ''), 100), coalesce(p_maintenance_bypass, false), coalesce(p_version_bypass, false),
          coalesce(p_hide_from_stats, false), coalesce(p_config_preview, false), coalesce(p_test_recipient, false), p_by)
  on conflict (user_id) do update set
    note = excluded.note, maintenance_bypass = excluded.maintenance_bypass, version_bypass = excluded.version_bypass,
    hide_from_stats = excluded.hide_from_stats, config_preview = excluded.config_preview,
    test_recipient = excluded.test_recipient, updated_at = now();
end;
$$;

create or replace function public.ts_admin_operator_account_remove(p_user_id text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.operator_accounts where user_id = p_user_id;
$$;

comment on function public.ts_maintenance_active() is '지금 점검 중인지(켜져 있고 시작 시각이 지남). 요청 앞 검사·상태 조회가 쓴다.';
comment on function public.ts_maintenance_allowed(uuid) is '점검 중에도 들어갈 수 있는 계정인지(운영 콘솔에 등록한 유저 ID).';
comment on function public.ts_app_status(text) is '최소 판·스토어 주소·점검 상태. 게임이 로그인 전에도 부른다.';
comment on function public.ts_admin_app_gate_get() is '점검·최소 판 설정 조회. service_role 전용.';
comment on function public.ts_admin_app_gate_update(text, text, text, text, boolean, timestamptz, timestamptz, text, jsonb, text, timestamptz) is
  '점검·최소 판 설정 저장. service_role 전용.';
comment on function public.ts_admin_maintenance_allow_list() is '점검 통과 권한이 있는 운영 계정 목록(옛 화면용). service_role 전용.';
comment on function public.ts_admin_maintenance_allow_add(text, text, text) is '운영 계정의 점검 통과 권한 켜기(옛 화면용). service_role 전용.';
comment on function public.ts_admin_maintenance_allow_remove(text) is '운영 계정의 점검 통과 권한 끄기(옛 화면용). service_role 전용.';
comment on function public.ts_admin_operator_accounts_list() is '운영 계정 목록과 계정별 권한. service_role 전용.';
comment on function public.ts_admin_operator_account_set(text, text, boolean, boolean, boolean, boolean, boolean, text) is
  '운영 계정 등록·수정(권한은 넘긴 값으로 덮어씀). service_role 전용.';
comment on function public.ts_admin_operator_account_remove(text) is '운영 계정 빼기. service_role 전용.';

revoke all on function public.ts_maintenance_active()       from public, anon, authenticated;
revoke all on function public.ts_maintenance_allowed(uuid)  from public, anon, authenticated;
revoke all on function public.ts_app_status(text)           from public, anon, authenticated;
revoke all on function public.ts_admin_app_gate_get()       from public, anon, authenticated;
revoke all on function public.ts_admin_app_gate_update(text, text, text, text, boolean, timestamptz, timestamptz, text, jsonb, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.ts_admin_maintenance_allow_list()                 from public, anon, authenticated;
revoke all on function public.ts_admin_maintenance_allow_add(text, text, text)  from public, anon, authenticated;
revoke all on function public.ts_admin_maintenance_allow_remove(text)           from public, anon, authenticated;
revoke all on function public.ts_admin_operator_accounts_list()                  from public, anon, authenticated;
revoke all on function public.ts_admin_operator_account_set(text, text, boolean, boolean, boolean, boolean, boolean, text)
  from public, anon, authenticated;
revoke all on function public.ts_admin_operator_account_remove(text)             from public, anon, authenticated;
grant execute on function public.ts_app_status(text)           to anon, authenticated;
grant execute on function public.ts_admin_app_gate_get()       to service_role;
grant execute on function public.ts_admin_app_gate_update(text, text, text, text, boolean, timestamptz, timestamptz, text, jsonb, text, timestamptz)
  to service_role;
grant execute on function public.ts_admin_maintenance_allow_list()                to service_role;
grant execute on function public.ts_admin_maintenance_allow_add(text, text, text) to service_role;
grant execute on function public.ts_admin_maintenance_allow_remove(text)          to service_role;
grant execute on function public.ts_admin_operator_accounts_list()                 to service_role;
grant execute on function public.ts_admin_operator_account_set(text, text, boolean, boolean, boolean, boolean, boolean, text)
  to service_role;
grant execute on function public.ts_admin_operator_account_remove(text)            to service_role;

-- ---------------------------------------------------------------------------
-- 요청 제한 — 짧은 시간에 요청을 지나치게 많이 보내는 계정을 잠시 막는다. 운영 콘솔 "설정 › 요청 제한".
--
-- 게임 앱의 데이터 요청(PostgREST)마다 ts_request_limit_check 가 먼저 돈다(pgrst.db_pre_request, Supabase 문서
-- "Securing your API" 의 방식). 로그인한 계정 단위로 세고, 로그인 전 요청은 세지 않는다(2026-10-29 사용자 결정).
-- 세는 것은 쓰기·함수 호출(POST·PATCH·DELETE)뿐이다 — 읽기(GET·HEAD)는 읽기 전용으로 실행돼 기록을 남길 수 없다.
-- 읽기 전용 함수(stable·immutable)도 POST 로 불러도 읽기 전용으로 실행되므로 세지 않는다(2026-10-29 실측).
-- 예외로 끝난 요청도 세지 않는다 — 트랜잭션째 되돌려져 센 숫자까지 사라진다. 대입 공격 대상인 쿠폰(17절)만
-- 실패를 값으로 돌려줘 센다.
-- 제한 중이면 읽기까지 전부 429 로 거절한다. 엣지 함수는 공통 구간 `request-limit` 이 ts_request_limit_ping 을
-- 사용자 로그인으로 불러 같은 검사를 태운다. 운영 콘솔·서버 함수(service_role)의 요청은 세지 않는다.
--
-- [주의] 이 검사는 모든 요청 앞에 끼므로, 실패하면 게임 전체가 멈춘다. 그래서 ① anon·authenticated·service_role
--        모두 실행 권한이 있어야 하고(24절 허용 목록에도 넣는다) ② 안에서 난 오류는 삼키고 통과시킨다 —
--        제한 기능이 고장 나도 게임은 돈다.
-- [주의] 기준을 넘은 바로 그 요청은 통과시키고 제한 기록만 남긴다 — 그 요청에서 거절하면 같은 트랜잭션의
--        제한 기록까지 되돌려진다. 다음 요청부터 거절한다.
-- ---------------------------------------------------------------------------
create table if not exists public.request_limit_settings (
  id             int         primary key default 1 check (id = 1),
  enabled        boolean     not null default false,
  window_seconds int         not null default 10  check (window_seconds between 1 and 600),
  max_requests   int         not null default 100 check (max_requests between 10 and 10000),
  block_minutes  int         not null default 10  check (block_minutes between 1 and 1440),
  updated_at     timestamptz not null default now(),
  updated_by     text
);
insert into public.request_limit_settings (id) values (1) on conflict (id) do nothing;
alter table public.request_limit_settings enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.request_limit_settings from anon, authenticated;

-- 계정·DB 연결(pid)마다 지금 구간의 요청 수 한 줄. 서버가 다시 켜지면 비어도 되는 숫자라 기록을 남기지 않는 표로 둔다.
-- 계정당 한 줄이면 같은 계정의 동시 요청이 그 줄 잠금에서 줄을 서고, 오래 기다린 요청은 세지 않고 통과해
-- 동시에 몰아 보내는 쪽이 오히려 덜 세졌다(2026-10-29 리뷰). 한 연결은 한 번에 한 요청만 처리하므로 연결마다 나누면
-- 잠금 다툼이 없고, 계정의 요청 수는 그 계정 줄들을 더해 본다.
create unlogged table if not exists public.request_limit_counters (
  key          text        not null,
  pid          int         not null default 0,
  window_start timestamptz not null,
  hits         int         not null,
  primary key (key, pid)
);
-- 옛 판(계정당 한 줄)이면 바꾼다 — 잠깐 쓰는 숫자뿐이라 비워도 된다.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'request_limit_counters' and column_name = 'pid') then
    truncate public.request_limit_counters;
    alter table public.request_limit_counters add column pid int not null default 0;
    alter table public.request_limit_counters drop constraint request_limit_counters_pkey;
    alter table public.request_limit_counters add primary key (key, pid);
  end if;
end $$;
alter table public.request_limit_counters enable row level security;
revoke all on table public.request_limit_counters from anon, authenticated;

-- 제한 중인(또는 막 풀린) 계정. 콘솔이 "제한 중" 목록을 이 표에서 읽고, 해제는 줄을 지운다.
create table if not exists public.request_limit_blocks (
  key           text        primary key,
  account_id    uuid,
  ip            text,
  hits          int         not null,
  blocked_at    timestamptz not null default now(),
  blocked_until timestamptz not null
);
alter table public.request_limit_blocks enable row level security;
revoke all on table public.request_limit_blocks from anon, authenticated;

create or replace function public.ts_request_limit_check()
returns void
language plpgsql
security definer
set search_path = public
-- 기준을 넘는 순간 같은 계정의 여러 요청이 제한 줄을 함께 쓰면 줄을 선다. 오래 기다리면 그 요청은 세기를 건너뛴다 —
-- 시간 초과 취소는 아래 exception 이 못 잡아 요청째 실패하지만, 잠금 대기 실패(55P03)는 잡힌다.
set lock_timeout = '100ms'
as $$
declare
  v_settings public.request_limit_settings%rowtype;
  v_role     text;
  v_uid      uuid;
  v_key      text;
  v_hits     int;
  v_until    timestamptz;
  v_bucket   timestamptz;
  v_sent     text;
  v_server   text;
  v_maint    boolean := false;
  v_update   boolean := false;
  v_headers  jsonb;
begin
  -- 중복 로그인: SDK 는 데이터 요청마다 이 기기의 세션 토큰을 x-session-token 머리글로 싣는다. user_sessions 의 토큰과
  -- 다르면(다른 기기에서 로그인함) 읽기·쓰기를 가리지 않고 거절한다 — 앱이 따로 묻지 않아도 서버와 주고받는 순간 잡힌다.
  -- 머리글이 없으면(옛 빌드·운영 콘솔·서버 함수) 지금처럼 통과하고, 서버 토큰이 비어 있어도 통과한다. 토큰을 등록·대조하는
  -- user_sessions 와 접속 신호는 그 자리에서 직접 맞춰 보므로 빼고, 결제 지급 기록은 위 요청 제한과 같은 이유로 뺀다.
  -- 제한 설정과 상관없이 늘 돈다. 이 확인이 고장 나면 통과시킨다.
  begin
    v_sent := nullif(btrim(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-session-token'), '');
    if v_sent is not null
       and coalesce(nullif(current_setting('role', true), 'none'), '') = 'authenticated'
       and coalesce(current_setting('request.path', true), '') not in
           ('/user_sessions', '/rpc/ts_session_heartbeat', '/rpc/ts_mark_purchase_granted') then
      select s.session_token::text into v_server from public.user_sessions s where s.account_id = auth.uid();
    end if;
  exception when others then
    v_server := null;
  end;

  if v_server is not null and v_server <> lower(v_sent) then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'duplicate_login_detected',
        'message', 'duplicate_login_detected',
        'details', null,
        'hint', null)::text,
      detail = json_build_object('status', 409, 'headers', json_build_object())::text;
  end if;

  -- 최소 버전: 로그인한 플레이어의 앱 판이 그 플랫폼의 최소 판보다 낮으면 막는다(버전 통과 운영 계정은 통과). 점검보다 먼저 —
  -- 낮은 판은 점검이 끝나도 못 들어오니 업데이트 안내가 먼저다. 상태 조회·결제 지급 기록은 점검과 같은 이유로 통과.
  -- 이 확인이 고장 나면 통과시킨다.
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
    v_update := coalesce(nullif(current_setting('role', true), 'none'), '') = 'authenticated'
       and coalesce(current_setting('request.path', true), '') not in ('/rpc/ts_app_status', '/rpc/ts_mark_purchase_granted')
       and public.ts_version_lower(
             v_headers ->> 'x-app-version',
             (select case lower(coalesce(v_headers ->> 'x-app-platform', ''))
                       when 'android' then s.android_min_version
                       when 'ios'     then s.ios_min_version end
                from public.app_gate_settings s where s.id = 1))
       and not public.ts_operator_has(auth.uid(), 'version_bypass');
  exception when others then
    v_update := false;
  end;

  if v_update then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'update_required',
        'message', 'update_required',
        'details', null,
        'hint', null)::text,
      detail = json_build_object('status', 426, 'headers', json_build_object())::text;
  end if;

  -- 점검: 로그인한 플레이어의 요청을 막는다(점검 통과 운영 계정은 통과). 상태 조회와 결제 지급 기록은 통과 —
  -- 지급은 됐는데 기록이 막히면 같은 결제가 다시 지급될 수 있다. 이 확인이 고장 나면 통과시킨다.
  begin
    v_maint := coalesce(nullif(current_setting('role', true), 'none'), '') = 'authenticated'
       and coalesce(current_setting('request.path', true), '') not in ('/rpc/ts_app_status', '/rpc/ts_mark_purchase_granted')
       and public.ts_maintenance_active()
       and not public.ts_maintenance_allowed(auth.uid());
  exception when others then
    v_maint := false;
  end;

  if v_maint then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'maintenance_in_progress',
        'message', 'maintenance_in_progress',
        'details', null,
        'hint', null)::text,
      detail = json_build_object('status', 503, 'headers', json_build_object())::text;
  end if;

  begin
    select * into v_settings from public.request_limit_settings where id = 1;
    if not found or not v_settings.enabled then return; end if;

    -- security definer 안에서는 current_user 가 함수 주인이다 — PostgREST 가 바꿔 둔 역할은 role 설정에 남는다.
    v_role := coalesce(nullif(current_setting('role', true), 'none'), '');
    if v_role not in ('anon', 'authenticated') then return; end if;

    -- 로그인 전 요청은 세지 않는다(2026-10-29 사용자 결정) — IP 하나를 여럿이 나눠 쓰면 한 사람 때문에 모두 막히고,
    -- 게스트 복구가 막히면 SDK 가 빈 새 계정으로 들어가 진행이 사라진 것처럼 보인다. 로그인 전 함수는 게스트 복구 3종뿐이다.
    -- 다시 IP 로 세려면 x-forwarded-for 앞쪽은 앱이 적어 보낸 값이 남으니 쓰지 말고 cf-connecting-ip 를 쓴다(같은 날 실측).
    v_uid := auth.uid();
    if v_uid is null then return; end if;
    v_key := v_uid::text;

    -- 결제 지급 완료 기록은 세지도 막지도 않는다 — 막히면 지급은 됐는데 기록이 빠져, 같은 결제가 다시 오면
    -- 한 번 더 지급될 수 있다(2026-10-29 리뷰). 결제 확인 엣지 함수도 같은 이유로 제한에서 뺐다.
    if current_setting('request.path', true) = '/rpc/ts_mark_purchase_granted' then return; end if;

    select b.blocked_until into v_until from public.request_limit_blocks b where b.key = v_key;

    if (v_until is null or v_until <= now())
       and coalesce(current_setting('request.method', true), 'GET') not in ('GET', 'HEAD') then
      -- 구간은 시계에 맞춘 칸(기준 시간 단위로 자른 시각)이다. 연결마다 "첫 요청 시각"에서 구간을 따로 시작하면
      -- 줄마다 비우는 때가 어긋나 합계가 실제의 절반 근처로 줄었다(2026-10-29 리뷰) — 모든 줄이 같은 칸을 쓴다.
      v_bucket := to_timestamp(floor(extract(epoch from now()) / v_settings.window_seconds) * v_settings.window_seconds);
      insert into public.request_limit_counters as c (key, pid, window_start, hits)
      values (v_key, pg_backend_pid(), v_bucket, 1)
      on conflict (key, pid) do update set
        hits         = case when c.window_start < v_bucket then 1 else c.hits + 1 end,
        window_start = v_bucket;

      -- 계정의 요청 수 = 이 계정의 연결별 줄 중 지금 칸의 합. 남의 줄은 읽기만 하므로 기다리지 않는다.
      select coalesce(sum(c.hits), 0) into v_hits
        from public.request_limit_counters c
       where c.key = v_key and c.window_start = v_bucket;

      if v_hits > v_settings.max_requests then
        insert into public.request_limit_blocks (key, account_id, hits, blocked_at, blocked_until)
        values (v_key, v_uid, v_hits, now(), now() + make_interval(mins => v_settings.block_minutes))
        on conflict (key) do update set
          hits = excluded.hits, blocked_at = excluded.blocked_at, blocked_until = excluded.blocked_until;
        -- 이 계정의 줄을 비운다 — 남겨 두면 풀리자마자 지난 숫자로 다시 막힌다. 지금 다른 요청이 잡고 있는 줄은
        -- 기다리지 않고 건너뛴다(기다리면 잠금 대기 실패로 위 제한 기록까지 되돌려진다).
        delete from public.request_limit_counters
         where ctid in (select c.ctid from public.request_limit_counters c where c.key = v_key for update skip locked);
      end if;
      v_until := null;  -- 기준을 넘은 이 요청은 통과시킨다(위 [주의]).
    end if;
  exception when others then
    return;  -- 제한 기능이 고장 나도 게임은 막지 않는다.
  end;

  if v_until is not null and v_until > now() then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'request_limited',
        'message', 'request_limited: 요청이 너무 많아 잠시 제한되었습니다.',
        -- details·hint 는 글자만 된다 — 묶음을 넣으면 PostgREST 가 해석을 못 해 429 대신 500 을 낸다(2026-10-29 실측).
        'details', 'until ' || to_char(v_until at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'hint', null)::text,
      detail = json_build_object(
        'status', 429,
        'headers', json_build_object('Retry-After', greatest(1, ceil(extract(epoch from v_until - now())))::int::text))::text;
  end if;
end;
$$;

-- 엣지 함수가 사용자 로그인으로 불러 위 검사를 태우는 빈 함수(공통 구간 request-limit).
create or replace function public.ts_request_limit_ping()
returns void
language plpgsql
set search_path = public
as $$
begin
end;
$$;

comment on function public.ts_request_limit_check() is
  '데이터 요청 앞 검사(pgrst.db_pre_request): 다른 기기 로그인 거절(x-session-token 머리글이 있을 때) + 최소 버전 미만 거절(x-app-version 머리글이 있을 때) + 점검 중 거절 + 요청 제한(꺼져 있으면 건너뜀). anon·authenticated·service_role 실행 권한 필수.';
comment on function public.ts_request_limit_ping() is
  '엣지 함수가 요청 제한 검사를 태우려고 부르는 빈 함수.';

revoke all on function public.ts_request_limit_check() from public, anon, authenticated;
revoke all on function public.ts_request_limit_ping()  from public, anon, authenticated;
grant execute on function public.ts_request_limit_check() to anon, authenticated, service_role;
grant execute on function public.ts_request_limit_ping()  to authenticated;

create or replace function public.ts_request_limit_cleanup()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.request_limit_counters where window_start < now() - interval '1 hour';
  delete from public.request_limit_blocks where blocked_until < now() - interval '1 day';
$$;

comment on function public.ts_request_limit_cleanup() is '지난 요청 수·풀린 지 하루 지난 제한 기록을 지운다. cron 이 10분마다 부른다.';
revoke all on function public.ts_request_limit_cleanup() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ts_request_limit_cleanup') where exists (select 1 from cron.job where jobname = 'ts_request_limit_cleanup');
    perform cron.schedule('ts_request_limit_cleanup', '*/10 * * * *', $cron$ select public.ts_request_limit_cleanup(); $cron$);
  end if;
end $$;

-- 콘솔 "설정 › 요청 제한"
create or replace function public.ts_admin_request_limit_settings_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('enabled', s.enabled, 'window_seconds', s.window_seconds, 'max_requests', s.max_requests,
                            'block_minutes', s.block_minutes, 'updated_at', s.updated_at, 'updated_by', s.updated_by)
    from public.request_limit_settings s where s.id = 1;
$$;

-- 범위는 표의 check 와 admin-api 가 같은 값으로 막는다.
create or replace function public.ts_admin_request_limit_settings_update(
  p_enabled boolean, p_window_seconds int, p_max_requests int, p_block_minutes int, p_by text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.request_limit_settings
     set enabled = coalesce(p_enabled, enabled), window_seconds = p_window_seconds, max_requests = p_max_requests,
         block_minutes = p_block_minutes, updated_at = now(), updated_by = p_by
   where id = 1;
  -- 끄면 걸려 있던 제한도 함께 푼다 — 꺼 둔 동안 남은 기록이 다시 켤 때 갑자기 걸리지 않게.
  -- where true: 콘솔 서버의 DB 연결은 조건 없는 delete 를 막는다(safeupdate).
  if p_enabled is false then
    delete from public.request_limit_blocks where true;
    delete from public.request_limit_counters where true;
  end if;
  return public.ts_admin_request_limit_settings_get();
end;
$$;

-- 지금 제한 중인 계정과 닉네임.
create or replace function public.ts_admin_request_limit_blocks()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', b.key, 'account_id', b.account_id, 'ip', b.ip, 'display_name', d.display_name,
           'hits', b.hits, 'blocked_at', b.blocked_at, 'blocked_until', b.blocked_until)
           order by b.blocked_at desc), '[]'::jsonb)
    from (select * from public.request_limit_blocks where blocked_until > now() order by blocked_at desc limit 200) b
    left join public.display_names d on d.account_id = b.account_id;
$$;

create or replace function public.ts_admin_request_limit_unblock(p_key text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.request_limit_blocks where key = p_key;
  delete from public.request_limit_counters where key = p_key;
$$;

comment on function public.ts_admin_request_limit_settings_get() is '요청 제한 설정 조회. service_role 전용.';
comment on function public.ts_admin_request_limit_settings_update(boolean, int, int, int, text) is
  '요청 제한 설정 변경. 끄면 걸려 있던 제한도 푼다. service_role 전용.';
comment on function public.ts_admin_request_limit_blocks() is '지금 요청 제한 중인 계정(최근 200). service_role 전용.';
comment on function public.ts_admin_request_limit_unblock(text) is '요청 제한 해제. service_role 전용.';

revoke all on function public.ts_admin_request_limit_settings_get()                          from public, anon, authenticated;
revoke all on function public.ts_admin_request_limit_settings_update(boolean, int, int, int, text) from public, anon, authenticated;
revoke all on function public.ts_admin_request_limit_blocks()                                from public, anon, authenticated;
revoke all on function public.ts_admin_request_limit_unblock(text)                           from public, anon, authenticated;
grant execute on function public.ts_admin_request_limit_settings_get()                          to service_role;
grant execute on function public.ts_admin_request_limit_settings_update(boolean, int, int, int, text) to service_role;
grant execute on function public.ts_admin_request_limit_blocks()                                to service_role;
grant execute on function public.ts_admin_request_limit_unblock(text)                           to service_role;

-- 모든 데이터 요청 앞에 검사를 끼운다. 꺼 두면(기본) 설정 한 줄만 읽고 지나간다.
-- 비상시(검사 함수가 망가져 모든 요청이 실패할 때) 떼어 내기:
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
alter role authenticator set pgrst.db_pre_request = 'public.ts_request_limit_check';
notify pgrst, 'reload config';

notify pgrst, 'reload schema';


-- #############################################################################
-- 11. 유저 데이터 변경 로그
-- #############################################################################

-- 15_user_data_logs.sql
-- user_data 변경 diff 로그 테이블 및 트리거
-- 변경된 필드의 이전 값(OLD)만 저장하고, 역추적으로 특정 시점 상태를 재구성한다.

-- ── 테이블 ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.user_data_logs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid   NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  diff       jsonb  NOT NULL,   -- 변경된 필드의 OLD 값만 포함
  created_at timestamptz NOT NULL DEFAULT now(),
  source     text            -- 변경 주체. 세션 변수 app.log_source 값을 그대로 기록
);

ALTER TABLE public.user_data_logs ADD COLUMN IF NOT EXISTS source text;

CREATE INDEX IF NOT EXISTS user_data_logs_account_id_created_idx
  ON public.user_data_logs (account_id, created_at DESC);

-- 예전 판의 diff 색인. 쓰는 조회가 없는데 로그 용량의 절반을 차지했다.
DROP INDEX IF EXISTS public.user_data_logs_diff_gin;

ALTER TABLE public.user_data_logs ENABLE ROW LEVEL SECURITY;
-- 플레이어 직접 접근 없음 (서비스 롤 + 어드민 전용)

-- ── 트리거 함수 ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ts_log_user_data_diff()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old  jsonb := to_jsonb(OLD);
  v_new  jsonb := to_jsonb(NEW);
  v_diff jsonb := '{}';
  v_key  text;
  -- 시스템 컬럼은 diff 제외
  v_skip text[] := ARRAY['id','account_id','user_id','server_id','created_at','updated_at'];
  -- 변경 주체. 호출자가 set_config('app.log_source', ...)로 지정하지 않으면 NULL
  v_source text := nullif(current_setting('app.log_source', true), '');
BEGIN
  FOR v_key IN SELECT jsonb_object_keys(v_new)
  LOOP
    IF v_key = ANY(v_skip) THEN CONTINUE; END IF;
    IF (v_old->v_key) IS DISTINCT FROM (v_new->v_key) THEN
      v_diff := v_diff || jsonb_build_object(v_key, v_old->v_key);
    END IF;
  END LOOP;

  IF v_diff != '{}'::jsonb THEN
    INSERT INTO public.user_data_logs (account_id, diff, source)
    VALUES (NEW.account_id, v_diff, v_source);
  END IF;
  RETURN NEW;
END;
$$;

-- ── 트리거 ────────────────────────────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_user_data_log ON public.user_data;
CREATE TRIGGER trg_user_data_log
AFTER UPDATE ON public.user_data
FOR EACH ROW EXECUTE FUNCTION ts_log_user_data_diff();

-- 세이브 행이 지워질 때 지워지기 직전의 모든 값을 남긴다. 없으면 콘솔의 "이 변경 전으로"가 삭제를 사이에 둔 기록에서
-- 삭제 뒤 안 바뀐 칸을 새 행의 기본값으로 둔 채, 실제로 있었던 적 없는 섞인 상태를 만든다.
CREATE OR REPLACE FUNCTION public.ts_log_user_data_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- 계정 삭제가 세이브 행을 함께 지울 때(ON DELETE CASCADE)는 남기지 않는다 — 지워지는 계정을 가리키는 기록을 넣으면
  -- 외래 키 위반으로 계정 삭제 자체가 실패한다. 그때는 부모 행이 이미 지워져 있어 아래 확인에 걸린다.
  IF OLD.account_id IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.account_id) THEN
    INSERT INTO public.user_data_logs (account_id, diff, source)
    VALUES (OLD.account_id,
            to_jsonb(OLD) - 'id' - 'account_id' - 'user_id' - 'server_id' - 'created_at' - 'updated_at',
            coalesce(nullif(current_setting('app.log_source', true), ''), 'row_deleted'));
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.ts_log_user_data_delete() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS trg_user_data_log_delete ON public.user_data;
CREATE TRIGGER trg_user_data_log_delete
AFTER DELETE ON public.user_data
FOR EACH ROW EXECUTE FUNCTION public.ts_log_user_data_delete();

-- ── 7일 초과 로그 자동 정리 (pg_cron 필요) ───────────────────────────────
SELECT cron.schedule(
  'cleanup-user-data-logs',
  '0 3 * * *',
  $$DELETE FROM public.user_data_logs WHERE created_at < now() - interval '7 days'$$
);

-- ── 운영 콘솔 — 플레이어 유저 데이터 보기·고치기 (service_role 전용) ───────────
-- 게임이 컬럼을 늘리면 콘솔이 따라오도록 컬럼 목록은 표에서 읽는다. 아래 다섯 칸은 SDK 가
-- 관리하는 칸이라 콘솔에서 고치지 않는다.
create or replace function public.ts_admin_user_data_columns()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'column_name', c.column_name, 'data_type', c.data_type,
    'is_nullable', c.is_nullable, 'column_default', c.column_default,
    'field_type', public.ts_user_data_field_type(c.column_name::text),
    'description', public.ts_user_data_field_description(c.column_name::text)
  ) order by c.ordinal_position), '[]'::jsonb)
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = 'user_data'
    and c.column_name not in ('id','account_id','user_id','server_id','updated_at');
$$;

create or replace function public.ts_admin_user_data_get(p_account_id uuid)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select to_jsonb(d) from public.user_data d where d.account_id = p_account_id;
$$;

create or replace function public.ts_admin_user_data_logs(p_account_id uuid, p_limit integer default 20)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'diff', l.diff, 'source', l.source, 'created_at', l.created_at
  ) order by l.created_at desc), '[]'::jsonb)
  from (
    select * from public.user_data_logs
    where account_id = p_account_id
    order by created_at desc
    limit p_limit
  ) l;
$$;

-- 보낸 칸만 바꾼다. 값의 형 변환은 jsonb_populate_record 가 표의 컬럼 형에 맞춰 한다.
-- 변경 로그에는 'admin:<운영자>' 로 남는다.
create or replace function public.ts_admin_user_data_update(p_account_id uuid, p_patch jsonb, p_operator text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cols text[];
  v_key  text;
  v_set  text := '';
  v_n    int;
  v_row  jsonb;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'patch_required';
  end if;

  select array_agg(c.column_name) into v_cols
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = 'user_data'
    and c.column_name not in ('id','account_id','user_id','server_id','updated_at');

  for v_key in select jsonb_object_keys(p_patch) loop
    if not (v_key = any(v_cols)) then
      raise exception 'user_data_column_not_allowed: %', v_key;
    end if;
    v_set := v_set || format(', %1$I = d.%1$I', v_key);
  end loop;

  perform set_config(
    'app.log_source',
    'admin' || case when p_operator is not null and p_operator <> '' then ':' || p_operator else '' end,
    true
  );

  begin
    execute format($f$
      update public.user_data u
      set updated_at = now() %s
      from jsonb_populate_record(null::public.user_data, $1) d
      where u.account_id = $2
    $f$, v_set)
    using p_patch, p_account_id;
  exception when check_violation then
    raise exception 'protected_field_violation: %', sqlerrm;
  end;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'user_data_not_found';
  end if;

  select to_jsonb(d) into v_row from public.user_data d where d.account_id = p_account_id;
  return v_row;
end;
$$;

-- 플레이어 데이터 화면의 목록. 데이터 행이 있는 플레이어만 최근 저장 순. 검색어는 닉네임 일부 또는 계정 ID 앞부분.
drop function if exists public.ts_admin_search_user_data_players(text, text);
drop function if exists public.ts_admin_search_user_data_players(text, int, int);
create or replace function public.ts_admin_search_user_data_players(
  p_search    text    default null,
  p_page      int     default 1,
  p_page_size int     default 20,
  p_sort      text    default null,
  p_asc       boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_page   int  := greatest(1, coalesce(p_page, 1));
  v_size   int  := least(100, greatest(1, coalesce(p_page_size, 20)));
  v_total  int;
  v_rows   jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(t) - 'total'), '[]'::jsonb), coalesce(max(t.total), 0)
    into v_rows, v_total
  from (
    select ud.account_id, dn.display_name, ud.updated_at, count(*) over() as total
    from public.user_data ud
    left join public.display_names dn on dn.account_id = ud.account_id
    where v_search is null
       or dn.display_name ilike '%' || v_search || '%'
       or ud.account_id::text ilike v_search || '%'
    order by case when p_asc is true then ud.updated_at end asc, ud.updated_at desc, ud.account_id
    limit v_size offset (v_page - 1) * v_size
  ) t;

  -- 끝 쪽을 넘긴 요청은 줄이 없어 건수도 0 이 된다. 건수는 첫 쪽으로 다시 물어 "기록 없음"처럼 보이지 않게 한다.
  if v_total = 0 and v_page > 1 then
    v_total := (public.ts_admin_search_user_data_players(p_search, 1, 1)->>'total')::int;
  end if;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'pageSize', v_size);
end;
$$;

revoke all on function public.ts_admin_user_data_columns()                       from public, anon, authenticated;
revoke all on function public.ts_admin_user_data_get(uuid)                       from public, anon, authenticated;
revoke all on function public.ts_admin_user_data_logs(uuid, integer)             from public, anon, authenticated;
revoke all on function public.ts_admin_user_data_update(uuid, jsonb, text)       from public, anon, authenticated;
revoke all on function public.ts_admin_search_user_data_players(text, int, int, text, boolean)  from public, anon, authenticated;
grant execute on function public.ts_admin_user_data_columns()                    to service_role;
grant execute on function public.ts_admin_user_data_get(uuid)                    to service_role;
grant execute on function public.ts_admin_user_data_logs(uuid, integer)          to service_role;
grant execute on function public.ts_admin_user_data_update(uuid, jsonb, text)    to service_role;
grant execute on function public.ts_admin_search_user_data_players(text, int, int, text, boolean) to service_role;

-- ── 세이브 되돌리기 — 어떤 변경 직전 상태로 ────────────────────────────────
-- 로그는 바뀌기 "전" 값만 남긴다. 지금 값에서 최신 로그부터 그 로그까지 거꾸로 덧씌우면 그 변경 직전 상태가 된다.
-- 로그는 7일만 남으므로(cleanup-user-data-logs) 되돌릴 수 있는 범위도 7일이다.
create or replace function public.ts_user_data_state_before_log(p_account_id uuid, p_log_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_state jsonb;
  v_diff  jsonb;
begin
  if not exists (select 1 from public.user_data_logs where id = p_log_id and account_id = p_account_id) then
    raise exception 'user_data_log_not_found';
  end if;
  select to_jsonb(d) into v_state from public.user_data d where d.account_id = p_account_id;
  if v_state is null then
    raise exception 'user_data_not_found';
  end if;
  for v_diff in
    select l.diff from public.user_data_logs l
    where l.account_id = p_account_id and l.id >= p_log_id
    order by l.id desc
  loop
    v_state := v_state || v_diff;
  end loop;
  return v_state;
end;
$$;

-- 콘솔 데이터 로그 — 바뀐 필드로 거르기. diff ?| 로 한 번 훑는다(PostgREST 거르기로는 계획기가 드문 칸에서
-- 표 전체를 무작위로 읽어 20초 가까이 걸렸다). 계정 조건은 (번호 범위) 또는 (번호 목록) — 둘 다 없으면 전체.
drop function if exists public.ts_admin_data_logs_list(text[], uuid, uuid, uuid[], timestamptz, timestamptz, int, int);
create or replace function public.ts_admin_data_logs_list(
  p_fields text[],
  p_account_lo uuid default null,
  p_account_hi uuid default null,
  p_account_ids uuid[] default null,
  p_start timestamptz default null,
  p_end timestamptz default null,
  p_offset int default 0,
  p_limit int default 30,
  p_sort text default null,
  p_asc boolean default false)
returns table(id bigint, account_id uuid, diff jsonb, source text, created_at timestamptz, total bigint)
language sql
stable
security definer
set search_path = public
as $$
  select l.id, l.account_id, l.diff, l.source, l.created_at, count(*) over() as total
  from public.user_data_logs l
  where l.diff ?| p_fields
    and (
      (p_account_lo is null and p_account_ids is null)
      or (p_account_lo is not null and l.account_id between p_account_lo and p_account_hi)
      or (p_account_ids is not null and l.account_id = any(p_account_ids))
    )
    and (p_start is null or l.created_at >= p_start)
    and (p_end is null or l.created_at < p_end)
  order by case when p_asc is true then l.id end asc, l.id desc
  offset greatest(p_offset, 0)
  limit least(greatest(p_limit, 1), 100);
$$;
revoke all on function public.ts_admin_data_logs_list(text[], uuid, uuid, uuid[], timestamptz, timestamptz, int, int, text, boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_data_logs_list(text[], uuid, uuid, uuid[], timestamptz, timestamptz, int, int, text, boolean) to service_role;

-- 되돌리면 바뀌는 칸만: [{column, current, restored}]
create or replace function public.ts_admin_user_data_restore_preview(p_account_id uuid, p_log_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cur      jsonb;
  v_restored jsonb := public.ts_user_data_state_before_log(p_account_id, p_log_id);
begin
  select to_jsonb(d) into v_cur from public.user_data d where d.account_id = p_account_id;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'column', c.column_name, 'data_type', c.data_type,
             'current', v_cur -> c.column_name, 'restored', v_restored -> c.column_name
           ) order by c.ordinal_position), '[]'::jsonb)
    from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'user_data'
      and c.column_name not in ('id','account_id','user_id','server_id','updated_at')
      and (v_cur -> c.column_name) is distinct from (v_restored -> c.column_name)
  );
end;
$$;

-- 고른 칸만 그 변경 직전 값으로 쓴다. 칸 검사·로그 출처(admin:<운영자>)는 ts_admin_user_data_update 와 같다.
create or replace function public.ts_admin_user_data_restore(
  p_account_id uuid,
  p_log_id     bigint,
  p_columns    text[],
  p_operator   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_restored jsonb := public.ts_user_data_state_before_log(p_account_id, p_log_id);
  v_patch    jsonb;
begin
  select jsonb_object_agg(c, v_restored -> c) into v_patch
  from unnest(coalesce(p_columns, '{}'::text[])) c
  where v_restored ? c;
  if v_patch is null then
    raise exception 'patch_required';
  end if;
  return public.ts_admin_user_data_update(p_account_id, v_patch, p_operator);
end;
$$;

revoke all on function public.ts_user_data_state_before_log(uuid, bigint)                  from public, anon, authenticated;
revoke all on function public.ts_admin_user_data_restore_preview(uuid, bigint)             from public, anon, authenticated;
revoke all on function public.ts_admin_user_data_restore(uuid, bigint, text[], text)       from public, anon, authenticated;
grant execute on function public.ts_admin_user_data_restore_preview(uuid, bigint)          to service_role;
grant execute on function public.ts_admin_user_data_restore(uuid, bigint, text[], text)    to service_role;

-- 콘솔이 초기화한 시각. 그 행의 updated_at 과 같으면 "초기화한 뒤 아직 아무 저장도 없다"는 뜻이다.
-- 지우는 곳이 없다 — 저장이 한 번이라도 일어나면 updated_at 이 달라져 저절로 효력을 잃는다. 그래서 옛 빌드로
-- 며칠 플레이한 계정이 새 빌드로 올렸을 때 신규 유저로 잘못 처리되지 않고, 처리 도중 앱이 꺼져도 다음 로그인에 다시 잡힌다.
create table if not exists public.user_data_resets (
  user_data_id uuid        primary key references public.user_data(id) on delete cascade,
  reset_at     timestamptz not null
);
alter table public.user_data_resets enable row level security;
revoke all on table public.user_data_resets from public, anon, authenticated;

-- 게임 칸 전부를 표의 기본값으로 되돌린다. 행을 지우지 않는 이유 둘:
-- ① 플레이나누 병행 게임은 행이 없으면 다음 로그인이 나누의 옛 데이터를 그대로 다시 가져온다. 행을 남기고
--    user_data_resets 에 시각을 적으면 SDK 가 그 로그인의 비교를 건너뛰어 나누도 초기값으로 덮는다
--    (비교 칸까지 처음 값이 되므로, 비교하면 칸 종류와 상관없이 나누가 이길 수 있다).
-- ② 변경 로그에 바뀌기 전 값이 남아 "이 변경 전으로"로 바로 되돌릴 수 있다. 행을 지우면 다시 생기기 전까지 못 되돌린다.
create or replace function public.ts_admin_user_data_reset(p_account_id uuid, p_operator text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set text;
  v_id  uuid;
  v_at  timestamptz;
  v_row jsonb;
begin
  select string_agg(format('%I = default', c->>'column_name'), ', ') into v_set
  from jsonb_array_elements(public.ts_admin_user_data_columns()) c;
  if v_set is null then
    raise exception 'user_data_no_columns';
  end if;

  perform set_config(
    'app.log_source',
    'admin' || case when p_operator is not null and p_operator <> '' then ':' || p_operator else '' end,
    true
  );

  execute format('update public.user_data set updated_at = now(), %s where account_id = $1 returning id, updated_at', v_set)
    into v_id, v_at
    using p_account_id;

  if v_id is null then
    raise exception 'user_data_not_found';
  end if;

  insert into public.user_data_resets (user_data_id, reset_at)
  values (v_id, v_at)
  on conflict (user_data_id) do update set reset_at = excluded.reset_at;

  select to_jsonb(d) into v_row from public.user_data d where d.id = v_id;
  return v_row;
end;
$$;

revoke all on function public.ts_admin_user_data_reset(uuid, text) from public, anon, authenticated;
grant execute on function public.ts_admin_user_data_reset(uuid, text) to service_role;

-- 운영 콘솔 "설정 › 플레이어 전체 초기화" — 베타 종료처럼 플레이어를 처음부터 다시 받을 때 한 번 쓴다. 되돌릴 수 없다.
-- 모든 계정(auth.users)과 계정에 딸린 플레이어 데이터를 지운다. 남기는 것: 콘솔 설정 전부, 결제(purchases·환불 기록)와
-- 문의(support_*) — 법정 보관이라 계정 칸만 비고 유저 ID 로 남는다, 통계(일별 접속·동시접속자·채팅 수·사용량), 쿠폰 사용 기록
-- (이미 쓴 코드가 다시 쓰이지 않게), 우편 발송 내역(mail_batches — 나중에 들어온 플레이어에게 보내던 배달은 멈춘다, 안 그러면
-- 다시 가입한 베타 플레이어가 그 우편을 또 받는다), 운영 계정(구글·애플 계정은 다시 가입해도 유저 ID 가 같아 그대로 통한다).
-- 플레이나누 병행 게임(1절 playnanoo)은 막는다 — 나누 쪽 데이터가 남아 다음 로그인에 되돌아온다.
-- 안전장치: 점검 중에만 돈다(접속한 플레이어가 지우는 사이에 다시 쓰지 않게), 확인 글자가 정확히 맞아야 한다.
-- 콘솔은 마스터만 부르고 프로젝트 이름을 한 번 더 입력받는다.
-- [주의] 콘솔(PostgREST)을 거치면 조건 없는 delete 를 막는 장치(safeupdate)가 켜져 있어 모든 delete 에 where 를 단다.
--        요청 제한 시간(authenticator 8초)도 그대로라 넘으면 통째로 되돌려진다 — 플레이어가 아주 많으면 SQL 편집기에서 부른다.
create or replace function public.ts_admin_reset_all_players(p_confirm text, p_by text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- 지우는 순서: 서로 가리키는 표는 가리키는 쪽 먼저, 프로필은 마지막(다른 표가 프로필로 잇는다).
  v_tables text[] := array[
    'mail_self_once', 'mail_batch_skips', 'mails', 'user_data_resets', 'user_data', 'user_data_logs', 'display_names',
    'leaderboard_scores', 'match_results', 'match_lobby_members', 'match_lobbies', 'friend_requests', 'player_blocks', 'player_public_data',
    'chat_messages', 'chat_mutes', 'push_outbox', 'push_devices', 'push_preferences',
    'request_limit_blocks', 'request_limit_counters', 'user_ban_messages', 'apple_auth_tokens',
    'anonymous_recovery_tokens', 'user_sessions', 'account_closures', 'user_profiles'];
  v_t      text;
  v_n      bigint;
  v_counts jsonb := '{}'::jsonb;
begin
  if p_confirm is distinct from 'DELETE ALL PLAYERS' then
    raise exception 'reset_all_confirm_mismatch';
  end if;
  if not public.ts_maintenance_active() then
    raise exception 'reset_all_requires_maintenance';
  end if;
  if coalesce((select playnanoo from public.game_settings where id = 1), false) then
    raise exception 'reset_all_playnanoo';
  end if;

  foreach v_t in array v_tables loop
    execute format('delete from public.%I where true', v_t);
    get diagnostics v_n = row_count;
    v_counts := v_counts || jsonb_build_object(v_t, v_n);
  end loop;

  -- 로그인 기록(세션·연결된 소셜 계정 등)은 auth 쪽 외래 키가 함께 지운다.
  delete from auth.users where true;
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('auth.users', v_n);

  update public.mail_batches set open_until = null where open_until > now();
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('mail_batches.open_until', v_n);

  return jsonb_build_object('deleted', v_counts, 'by', p_by, 'at', now());
end;
$$;

comment on function public.ts_admin_reset_all_players(text, text) is
  '플레이어 전체 초기화 — 모든 계정과 플레이어 데이터 삭제(결제·문의·신고·통계·쿠폰 사용 기록·운영 계정·콘솔 설정은 남김, 늦은 우편 배달은 멈춤). 점검 중에만, p_confirm = ''DELETE ALL PLAYERS''. 되돌릴 수 없음. service_role 전용.';
revoke all on function public.ts_admin_reset_all_players(text, text) from public, anon, authenticated;
grant execute on function public.ts_admin_reset_all_players(text, text) to service_role;

-- 내 저장 데이터가 콘솔 초기화 뒤 그대로면 그 초기화 시각, 아니면 null. SDK 가 로드할 때 부른다.
create or replace function public.ts_user_data_reset_pending()
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select r.reset_at
  from public.user_data d
  join public.user_data_resets r on r.user_data_id = d.id
  where d.account_id = auth.uid()
    and d.updated_at = r.reset_at;
$$;

revoke all on function public.ts_user_data_reset_pending() from public, anon, authenticated;
grant execute on function public.ts_user_data_reset_pending() to authenticated;


-- #############################################################################
-- 12. 어드민 우편 발송 · 아이템 카탈로그
-- #############################################################################

-- 어드민 우편 발송 인프라를 제공합니다.
-- 아이템 카탈로그(game_items) + 발송 캠페인 그룹(mail_batches) + mails.batch_id +
-- 발송/카탈로그 관리 RPC. 클라이언트 우편 계층(06_mails)은 건드리지 않습니다.
-- 발송·카탈로그 쓰기는 모두 SECURITY DEFINER RPC(service_role)로만 수행합니다.
--
-- =============================================================================
-- 어드민 우편 발송 — game_items + mail_batches + mails.batch_id + RPC
-- 선행: 01_servers.sql, 02_profiles.sql, 06_mails.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- game_items — 아이템 카탈로그(발송 선택 편의·표시명). 실제 지급은 서버(데이터 필드) 또는 게임의 우편 아이템 핸들러.
-- ---------------------------------------------------------------------------
create table if not exists public.game_items (
  key          text primary key,
  display_name text not null default '',
  created_at   timestamptz not null default now()
);
alter table public.game_items add column if not exists display_name text not null default '';
alter table public.game_items add column if not exists created_at   timestamptz not null default now();
-- 등록 방식. save = 숫자 데이터 필드 이름으로 등록(받을 때 서버가 그 필드에 더한다), manual = 그 밖의 코드(게임 처리기가 지급).
-- 지급 여부는 이 값이 아니라 그때의 필드로 정해진다 — 이 값은 필드가 사라졌을 때 "필드 없음"을 알리는 데만 쓴다.
alter table public.game_items add column if not exists source       text not null default 'manual';
alter table public.game_items drop constraint if exists game_items_source_chk;
alter table public.game_items add constraint game_items_source_chk check (source in ('save', 'manual'));
alter table public.game_items drop column if exists description;
alter table public.game_items drop column if exists category;
alter table public.game_items drop column if exists sort_order;
alter table public.game_items drop column if exists is_active;
alter table public.game_items drop column if exists updated_at;

drop index if exists public.game_items_category_sort_idx;
drop index if exists public.game_items_active_idx;

-- 콘솔의 아이템 고르기 칸은 표시 이름만 보인다 — 이름이 같은 아이템이 둘이면 우편·쿠폰·매치 보상에서 엉뚱한 것을
-- 고를 수 있어 막는다. 대소문자·앞뒤 공백은 같은 이름으로 본다. 빈 이름은 화면이 키를 대신 보이므로 겹쳐도 된다.
create unique index if not exists game_items_display_name_uniq
  on public.game_items (lower(btrim(display_name))) where btrim(display_name) <> '';

comment on table public.game_items is '어드민 우편 발송용 아이템 카탈로그. mails.items[].key 선택 편의·표시명. 키가 숫자 데이터 필드 이름이나 리스트·딕셔너리 원소 꼴이면 받을 때 서버가 지급(ts_mail_grantable_key), 아니면 게임의 우편 아이템 핸들러.';

alter table public.game_items enable row level security;
drop policy if exists "game_items_select_all" on public.game_items;
create policy "game_items_select_all" on public.game_items for select using (true);
revoke all on table public.game_items from anon;
revoke insert, update, delete on table public.game_items from authenticated;
grant select on table public.game_items to authenticated;
-- service_role DML 제거(모든 쓰기는 RPC). 프로젝트 기본 권한 차이와 무관하게 동일 상태 보장.
revoke select, insert, update, delete on table public.game_items from service_role;

-- ---------------------------------------------------------------------------
-- mail_batches — 한 번의 발송(캠페인) 그룹. 이력·집계 스냅샷 보존.
-- ---------------------------------------------------------------------------
create table if not exists public.mail_batches (
  id              uuid primary key default gen_random_uuid(),
  target_mode     text not null check (target_mode in ('all','server','players','operators')),
  server_id       uuid null references public.game_servers (id) on delete set null,
  title           text not null default '',
  content         text not null default '',
  items           jsonb null,
  expires_at      timestamptz not null,
  recipient_count int not null default 0,
  created_by      text null,
  created_at      timestamptz not null default now(),
  category        text not null default 'default'
);
alter table public.mail_batches add column if not exists target_mode     text;
alter table public.mail_batches add column if not exists server_id       uuid;
alter table public.mail_batches add column if not exists title           text;
alter table public.mail_batches add column if not exists content         text;
alter table public.mail_batches add column if not exists items           jsonb;
alter table public.mail_batches add column if not exists expires_at      timestamptz;
alter table public.mail_batches add column if not exists recipient_count int not null default 0;
alter table public.mail_batches add column if not exists created_by      text;
alter table public.mail_batches add column if not exists created_at      timestamptz not null default now();
alter table public.mail_batches add column if not exists category        text not null default 'default';
-- 언어별 제목·본문 오버라이드. ts_admin_send_mail 이 INSERT 하므로 컬럼이 없으면 발송이 실패한다.
alter table public.mail_batches add column if not exists localized       jsonb;
alter table public.mail_batches drop column if exists platform;
-- 이 시각까지 나중에 대상이 된 플레이어에게도 보낸다(ts_deliver_open_mail_batches). null 이면 보낸 순간의 대상만.
alter table public.mail_batches add column if not exists open_until      timestamptz;
-- 운영자가 안 받은 우편을 거둔 시각·거둔 통수(ts_admin_mail_batch_recall).
alter table public.mail_batches add column if not exists recalled_at     timestamptz;
alter table public.mail_batches add column if not exists recalled_count  int not null default 0;
-- 'operators' = 우편 시험 발송 권한이 있는 운영 계정(2절 operator_accounts.test_recipient)에게만 보낸 시험 발송.
alter table public.mail_batches drop constraint if exists mail_batches_target_mode_check;
alter table public.mail_batches add constraint mail_batches_target_mode_check
  check (target_mode in ('all','server','players','operators'));

create index if not exists mail_batches_created_idx on public.mail_batches (created_at desc);

comment on table public.mail_batches is '어드민 우편 발송 캠페인 그룹. recipient_count는 발송 시점 스냅샷(권위값).';
comment on column public.mail_batches.category is '발송 캠페인 분류(자유 텍스트, 기본값 default). 수신자 mails.category와 동일 값.';

alter table public.mail_batches enable row level security;
revoke all on table public.mail_batches from anon, authenticated;
revoke select, insert, update, delete on table public.mail_batches from service_role;

-- ---------------------------------------------------------------------------
-- mails.batch_id — 발송 그룹 연결(만료 하드삭제돼도 batch 이력은 보존)
-- ---------------------------------------------------------------------------
alter table public.mails add column if not exists batch_id uuid;
alter table public.mails add column if not exists localized jsonb;
-- 위 칸(title·content)을 쓴 언어 — 보낼 때의 기본 언어(1절 game_settings). 기기 언어가 이 언어가 아니고 그 언어 글도 없으면
-- SDK 는 영어 글을 먼저 보인다. 기본 언어를 나중에 바꿔도 이미 보낸 우편의 위 칸 언어는 그대로라 우편마다 남긴다.
alter table public.mails add column if not exists base_language text default public.ts_game_default_language();
do $$
begin
  if not exists (
    select 1 from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public' and t.relname = 'mails' and c.conname = 'mails_batch_id_fkey'
  ) then
    alter table public.mails
      add constraint mails_batch_id_fkey
      foreign key (batch_id) references public.mail_batches (id) on delete set null;
  end if;
end $$;
-- (batch_id, user_id) — 발송별 조회와 ts_deliver_open_mail_batches 의 "이미 받았나" 확인을 함께 받친다.
drop index if exists public.mails_batch_id_idx;
create index if not exists mails_batch_user_idx on public.mails (batch_id, user_id) where batch_id is not null;

-- mails 도 service_role DML 제거(발송은 ts_admin_send_mail RPC(owner) 경유). 프로젝트 간 동일 상태 보장.
revoke select, insert, update, delete on table public.mails from service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_send_mail — 대상(all/server/players) 해석 + 수신자별 mails INSERT
--   p_target_mode : 'all' | 'server' | 'players' | 'operators'(시험 발송)
--   p_account_ids : players 모드에서 user_profiles.account_id 의 jsonb 배열 (["uuid", ...])
--   p_server_id   : server 모드 대상 서버
--   p_items       : 보상 배열 [{key,count}]. game_items 검증(우회 = p_skip_item_validation)
-- 반환: {batch_id, recipient_count}
-- ---------------------------------------------------------------------------
drop function if exists public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,text,jsonb,text,boolean);
drop function if exists public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,text,jsonb,text,boolean,text,jsonb);
drop function if exists public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,jsonb,text,boolean,text,jsonb);
drop function if exists public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,jsonb,text,boolean,text,jsonb,text);
drop function if exists public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,jsonb,text,boolean,text,jsonb,text,boolean);

create or replace function public.ts_admin_send_mail(
  p_target_mode          text,
  p_title                text,
  p_expires_at           timestamptz,
  p_account_ids          jsonb   default null,
  p_server_id            uuid    default null,
  p_content              text    default '',
  p_items                jsonb   default null,
  p_created_by           text    default null,
  p_skip_item_validation boolean default false,
  p_category             text    default 'default',
  p_localized            jsonb   default null,
  p_open_for_new         boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch_id    uuid;
  v_count       int;
  v_item        jsonb;
  v_key         text;
  v_account_ids uuid[];
  v_category    text;
begin
  if p_target_mode not in ('all','server','players','operators') then
    raise exception 'invalid_target_mode: %', p_target_mode;
  end if;
  if p_title is null or btrim(p_title) = '' then
    raise exception 'title_empty';
  end if;
  if p_expires_at is null or p_expires_at <= now() then
    raise exception 'invalid_expires_at';
  end if;
  if p_target_mode = 'server' and p_server_id is null then
    raise exception 'server_id_required';
  end if;

  v_category := coalesce(nullif(btrim(p_category), ''), 'default');

  if p_account_ids is not null and jsonb_typeof(p_account_ids) = 'array' then
    select array_agg((value)::uuid) into v_account_ids
    from jsonb_array_elements_text(p_account_ids) as t(value);
  end if;

  if p_target_mode = 'players' and (v_account_ids is null or array_length(v_account_ids, 1) is null) then
    raise exception 'account_ids_required';
  end if;

  -- items 검증(있을 때): 배열·각 key non-empty·count 양의 정수·카탈로그 존재
  if p_items is not null then
    if jsonb_typeof(p_items) <> 'array' then
      raise exception 'items_not_array';
    end if;
    for v_item in select value from jsonb_array_elements(p_items) as t(value) loop
      v_key := v_item->>'key';
      if v_key is null or btrim(v_key) = '' then
        raise exception 'item_key_empty';
      end if;
      if (v_item->>'count') is null
         or (v_item->>'count') !~ '^[0-9]+$'
         or (v_item->>'count')::int <= 0 then
        raise exception 'item_count_invalid: %', v_key;
      end if;
      if not p_skip_item_validation
         and not exists (select 1 from public.game_items gi where gi.key = v_key) then
        raise exception 'unknown_item_key: %', v_key;
      end if;
    end loop;
  end if;

  insert into public.mail_batches
    (target_mode, server_id, title, content, items, expires_at, created_by, category, localized, open_until)
  values
    (p_target_mode,
     case when p_target_mode = 'server' then p_server_id else null end,
     p_title, coalesce(p_content, ''),
     p_items, p_expires_at, p_created_by, v_category, p_localized,
     -- 고른 플레이어·시험 발송은 나중에 들어올 사람이 없다.
     case when p_open_for_new and p_target_mode not in ('players','operators') then p_expires_at end)
  returning id into v_batch_id;

  insert into public.mails
    (account_id, user_id, sender_type, title, content,
     expires_at, created_at, items, batch_id, category, localized)
  select p.account_id, p.user_id, 'system',
         p_title, coalesce(p_content, ''), p_expires_at, now(), p_items, v_batch_id, v_category, p_localized
  from public.user_profiles p
  where p.account_id is not null
    and p.withdrawn_at is null
    and (
      p_target_mode = 'all'
      or (p_target_mode = 'server'  and p.server_id = p_server_id)
      or (p_target_mode = 'players' and p.account_id = any (v_account_ids))
      or (p_target_mode = 'operators' and p.account_id in (select public.ts_operator_account_ids('test_recipient')))
    );

  get diagnostics v_count = row_count;
  update public.mail_batches set recipient_count = v_count where id = v_batch_id;

  return jsonb_build_object('batch_id', v_batch_id, 'recipient_count', v_count);
end;
$$;

comment on function public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,jsonb,text,boolean,text,jsonb,boolean) is
  '어드민 우편 발송. 대상 all/server/players(account_id jsonb 배열)/operators(시험 발송 운영 계정) 해석(탈퇴 제외) → 수신자별 mails INSERT + mail_batches 스냅샷. items는 game_items 검증(우회 플래그). p_category 비었거나 null이면 default. p_localized는 언어별 제목·본문 오버라이드(없으면 base fallback). p_open_for_new 면 수령 기한까지 나중에 대상이 된 플레이어에게도 ts_deliver_open_mail_batches 가 보낸다(players·operators 대상에는 무시).';

-- ---------------------------------------------------------------------------
-- mail_batch_skips — 운영 콘솔이 지운 묶음 우편의 받는 사람(ts_admin_mail_delete 가 남긴다). 우편 행이 없어져도
-- 아래 배달이 이 사람을 "아직 안 받은 사람"으로 보고 다시 넣지 않게 한다.
create table if not exists public.mail_batch_skips (
  batch_id   uuid        not null references public.mail_batches (id) on delete cascade,
  user_id    text        not null,
  created_at timestamptz not null default now(),
  primary key (batch_id, user_id)
);
alter table public.mail_batch_skips enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.mail_batch_skips from anon, authenticated;
revoke select, insert, update, delete on table public.mail_batch_skips from service_role;

-- ts_deliver_open_mail_batches — "나중에 들어온 플레이어도 받기"로 보낸 우편을 아직 없는 대상에게 넣는다(크론 매분).
-- 받았는지는 그 사람에게 이 발송의 우편 행이 있는지로 본다. 플레이어가 지운 우편도 숨김일 뿐 행은 남고,
-- 행이 지워지는 건 수령 기한(= open_until)이 지나 보관 기간까지 끝난 뒤라 다시 보내지 않는다.
-- 운영 콘솔이 지운 우편은 행이 없어지므로 mail_batch_skips 로 건너뛴다.
-- 탈퇴 후 재가입: 게스트는 새 user_id 라 다시 받는다(새로 가입한 사람과 구분할 수 없다). 구글·애플은 user_id 가
-- 그 계정 번호라 그대로여서, 옛 우편 행이 남아 있는 동안은 다시 받지 않는다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_deliver_open_mail_batches()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  b       record;
  v_n     int;
  v_total int := 0;
begin
  -- 거두기(ts_admin_mail_batch_recall)가 잡고 있는 발송은 이번 회차에 건너뛴다 — 겹치면 방금 넣은 우편이 거둬지지 않고 남는다.
  for b in
    select * from public.mail_batches
    where open_until is not null and open_until > now()
    for update skip locked
  loop
    insert into public.mails
      (account_id, user_id, sender_type, title, content,
       expires_at, created_at, items, batch_id, category, localized)
    select p.account_id, p.user_id, 'system',
           b.title, b.content, b.expires_at, now(), b.items, b.id, b.category, b.localized
    from public.user_profiles p
    where p.account_id is not null
      and p.withdrawn_at is null
      and (b.target_mode = 'all' or (b.target_mode = 'server' and p.server_id = b.server_id))
      -- user_id 로 본다 — 재인증으로 account_id 가 바뀌어도 그대로고, 연동으로 바뀌면 ts_ensure_my_profile 이
      -- 그 계정의 우편도 함께 옮긴다. (batch_id, user_id) 색인으로 받친다.
      and not exists (
        select 1 from public.mails m where m.batch_id = b.id and m.user_id = p.user_id
      )
      and not exists (
        select 1 from public.mail_batch_skips s where s.batch_id = b.id and s.user_id = p.user_id
      );
    get diagnostics v_n = row_count;
    if v_n > 0 then
      update public.mail_batches set recipient_count = recipient_count + v_n where id = b.id;
      v_total := v_total + v_n;
    end if;
  end loop;
  return v_total;
end;
$$;

comment on function public.ts_deliver_open_mail_batches() is
  '수령 기한이 남은 "나중에 들어온 플레이어도 받기" 우편을 아직 받지 않은 대상에게 넣는다. 크론 전용.';
revoke all on function public.ts_deliver_open_mail_batches() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 발송 실수 되돌리기 — 운영 콘솔 "우편 내역" 전용(service_role)
--   close  : "나중에 들어온 플레이어도 받기" 배달만 멈춘다. 이미 간 우편은 그대로.
--   recall : 아직 받지 않은 우편을 지우고 배달도 멈춘다. 받은 우편·지급된 아이템은 되돌리지 않는다.
--            배달을 함께 멈추지 않으면 지운 사람에게 1분 뒤 다시 간다(받았는지를 우편 행으로 보므로).
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_mail_batch_close(p_batch_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.mail_batches where id = p_batch_id) then
    raise exception 'mail_batch_not_found';
  end if;
  -- least(null, now()) 는 now() 라, 기간 우편이 아니던 발송까지 기간 우편으로 표시된다 — 열린 것만 닫는다.
  update public.mail_batches
     set open_until = least(open_until, now())
   where id = p_batch_id and open_until is not null;
end;
$$;

create or replace function public.ts_admin_mail_batch_recall(p_batch_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  -- 배달 크론과 겹치지 않게 발송 행을 먼저 잡는다.
  perform 1 from public.mail_batches where id = p_batch_id for update;
  if not found then
    raise exception 'mail_batch_not_found';
  end if;

  update public.mail_batches set open_until = least(open_until, now()) where id = p_batch_id and open_until is not null;

  delete from public.mails
   where batch_id = p_batch_id
     and items_claimed_at is null;
  get diagnostics v_n = row_count;

  -- 아직 안 나간 푸시(23절)도 거둔다 — 지운 우편의 알림이 가면 안 된다.
  update public.push_outbox
     set status = 'skipped', result = '우편 회수', done_at = now()
   where batch_id = p_batch_id and status = 'pending';

  update public.mail_batches
     set recalled_at = now(),
         recalled_count = recalled_count + v_n
   where id = p_batch_id;
  return v_n;
end;
$$;

comment on function public.ts_admin_mail_batch_close(uuid) is '"나중에 들어온 플레이어도 받기" 배달을 멈춘다. service_role 전용.';
comment on function public.ts_admin_mail_batch_recall(uuid) is '발송의 안 받은 우편을 지우고 배달을 멈춘다. 지운 통수를 돌려준다. service_role 전용.';
revoke all on function public.ts_admin_mail_batch_close(uuid)  from public, anon, authenticated;
revoke all on function public.ts_admin_mail_batch_recall(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_mail_batch_close(uuid)  to service_role;
grant execute on function public.ts_admin_mail_batch_recall(uuid) to service_role;

-- 운영 콘솔 우편 내역에서 고른 우편을 지운다. 발송 묶음이 없는 우편(게임이 플레이어 자신에게 보낸 우편 등)도 지운다.
-- 회수처럼 안 받은 우편만 지운다 — 받은 우편은 지급 기록이라 남긴다. 묶음 우편이면 그 묶음의 회수 수에 더하고,
-- 받는 사람을 mail_batch_skips 에 남겨 "나중에 들어온 플레이어도 받기" 배달이 다시 넣지 않게 한다.
-- 그 사람 몫의 아직 안 나간 푸시(23절)도 거둔다.
create or replace function public.ts_admin_mail_delete(p_mail_ids uuid[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  if p_mail_ids is null or cardinality(p_mail_ids) = 0 then
    return 0;
  end if;
  if cardinality(p_mail_ids) > 500 then
    raise exception 'mail_delete_too_many';
  end if;

  -- 배달 크론과 겹치지 않게 묶음 행을 먼저 잡는다(회수와 같다).
  perform 1 from public.mail_batches
   where id in (select batch_id from public.mails where id = any(p_mail_ids) and batch_id is not null)
   order by id
   for update;

  -- 쓰는 CTE 는 참조하지 않아도 모두 실행된다.
  with gone as (
    delete from public.mails
     where id = any(p_mail_ids)
       and items_claimed_at is null
    returning batch_id, user_id
  ), per_batch as (
    select batch_id, count(*)::int as n from gone where batch_id is not null group by batch_id
  ), upd as (
    update public.mail_batches b
       set recalled_count = b.recalled_count + p.n
      from per_batch p
     where b.id = p.batch_id
    returning 1
  ), skip as (
    insert into public.mail_batch_skips (batch_id, user_id)
    select distinct batch_id, user_id from gone where batch_id is not null
    on conflict do nothing
    returning 1
  ), push as (
    update public.push_outbox o
       set status = 'skipped', result = '우편 삭제', done_at = now()
      from (select distinct batch_id, user_id from gone where batch_id is not null) g
     where o.batch_id = g.batch_id and o.user_id = g.user_id and o.status = 'pending'
    returning 1
  )
  select count(*)::int into v_n from gone;
  return v_n;
end;
$$;

comment on function public.ts_admin_mail_delete(uuid[]) is '고른 우편 중 안 받은 것을 지운다(한 번에 500통까지). 지운 통수를 돌려준다. service_role 전용.';
revoke all on function public.ts_admin_mail_delete(uuid[]) from public, anon, authenticated;
grant execute on function public.ts_admin_mail_delete(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_upsert_game_item / ts_admin_delete_game_item — 카탈로그 관리
-- ---------------------------------------------------------------------------
drop function if exists public.ts_admin_upsert_game_item(text,text,text,text,int);
drop function if exists public.ts_admin_upsert_game_item(text,text);

-- p_source 가 null 이면 새 줄은 manual, 있는 줄은 등록 방식을 그대로 둔다(이름만 고칠 때).
create or replace function public.ts_admin_upsert_game_item(
  p_key          text,
  p_display_name text,
  p_source       text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_key is null or btrim(p_key) = '' then
    raise exception 'key_empty';
  end if;
  if p_source is not null and p_source not in ('save', 'manual') then
    raise exception 'item_source_invalid';
  end if;
  if p_source = 'save' and not public.ts_mail_grantable_key(btrim(p_key)) then
    raise exception 'item_column_missing';
  end if;
  -- 새 아이템 코드가 서버가 더할 수 없는 데이터 필드(숫자 아님·예약)와 같으면 거절한다 — 운영자가 자동 지급으로
  -- 오해하고, 처리기가 없으면 받기가 실패한다. 이미 있는 아이템은 이름만 고칠 수 있게 막지 않는다.
  if not exists (select 1 from public.game_items g where g.key = btrim(p_key))
     and exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.user_data'::regclass and a.attname = btrim(p_key)
                    and a.attnum > 0 and not a.attisdropped)
     and not exists (select 1 from public.ts_mail_grantable_columns() c where c = btrim(p_key)) then
    raise exception 'item_field_not_numeric';
  end if;
  if btrim(coalesce(p_display_name, '')) <> '' and exists (
       select 1 from public.game_items g
        where lower(btrim(g.display_name)) = lower(btrim(p_display_name)) and g.key <> btrim(p_key)) then
    raise exception 'item_name_taken';
  end if;
  insert into public.game_items (key, display_name, source)
  values (btrim(p_key), coalesce(p_display_name, ''), coalesce(p_source, 'manual'))
  on conflict (key) do update set
    display_name = excluded.display_name,
    source       = coalesce(p_source, public.game_items.source);
end;
$$;

comment on function public.ts_admin_upsert_game_item(text,text,text) is
  '아이템 카탈로그 upsert(어드민). p_source=save 는 숫자 데이터 필드 이름·리스트·딕셔너리 원소 꼴(ts_mail_grantable_key)만, 새 코드는 숫자가 아닌 데이터 필드 이름을 거절한다. 발송된 mails.items 에는 영향 없음.';

create or replace function public.ts_admin_delete_game_item(p_key text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.game_items where key = p_key;
$$;

comment on function public.ts_admin_delete_game_item(text) is
  '아이템 카탈로그 삭제(어드민). 카탈로그만 제거, 발송 이력 불변.';

-- ---------------------------------------------------------------------------
-- ts_admin_list_game_items — 카탈로그 조회
-- ---------------------------------------------------------------------------
-- game_items 는 쓰기·읽기 모두 RPC 경유다. 운영 도구가 owner 로 접속하면 직접 SELECT 가
-- 되지만, secret key(service_role)로 붙는 도구는 이 테이블에 SELECT 가 없어 조회가 막힌다.
-- grant_mode: auto = 받을 때 서버가 지급, blocked = 코드가 숫자가 아닌 데이터 필드와 같음(등록 뒤에 그 필드가 생김),
-- missing = 숫자 데이터 필드로 등록했는데 그 필드가 사라짐, game = 게임 처리기가 지급. blocked·missing 은 처리기가 없으면
-- 받기 실패. 숫자 데이터 필드가 지금 있으면 등록 방식과 상관없이 auto 다 — 서버 지급 판정이 그렇다.
-- 리스트·딕셔너리 원소 꼴(칸[번호]·칸.키)은 저장된 값의 모양과 맞으면 auto, 안 맞으면(값이 객체 등) blocked 다.
-- 리스트 칸이 있는지·게임 타입과 맞는지는 받을 때만 안다.
drop function if exists public.ts_admin_list_game_items(text);

create or replace function public.ts_admin_list_game_items(p_search text default '')
returns table (key text, display_name text, source text, grant_mode text, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select g.key, g.display_name, g.source,
         case when public.ts_mail_grantable_key(g.key) then 'auto'
              when exists (select 1 from public.ts_mail_element_key(g.key)) then 'blocked'
              when exists (select 1 from pg_attribute a
                            where a.attrelid = 'public.user_data'::regclass and a.attname = g.key
                              and a.attnum > 0 and not a.attisdropped) then 'blocked'
              when g.source = 'save' then 'missing'
              else 'game' end,
         g.created_at
    from public.game_items g
   where coalesce(p_search, '') = ''
      or g.key ilike '%' || p_search || '%'
      or g.display_name ilike '%' || p_search || '%'
   order by g.created_at desc
$$;

comment on function public.ts_admin_list_game_items(text) is
  '아이템 카탈로그 조회(어드민 전용). 검색어가 비면 전체. grant_mode 는 받을 때 누가 지급하는지(auto·game·missing·blocked).';

-- ts_admin_game_item_columns — 데이터 필드 전부와 서버가 더할 수 있는지(grantable)·카탈로그 등록 여부,
-- 리스트·딕셔너리 필드인지(collection — 원소 꼴 칸[번호]·칸.키 로 등록할 수 있다)와 저장된 값으로 본 모양
-- (collection_kind: list·dict·other·null=모름 — ts_mail_collection_kind).
-- 화면이 grantable 필드를 제안하고, 아닌 필드 이름은 입력 단계에서 막는다.
drop function if exists public.ts_admin_game_item_columns();

create or replace function public.ts_admin_game_item_columns()
returns table (column_name text, grantable boolean, registered boolean, collection boolean, collection_kind text)
language sql
stable
security definer
set search_path = public
as $$
  select a.attname::text,
         exists (select 1 from public.ts_mail_grantable_columns() c where c = a.attname::text),
         exists (select 1 from public.game_items g where g.key = a.attname::text),
         a.atttypid = 'jsonb'::regtype,
         case when a.atttypid = 'jsonb'::regtype then public.ts_mail_collection_kind(a.attname::text) end
    from pg_attribute a
   where a.attrelid = 'public.user_data'::regclass and a.attnum > 0 and not a.attisdropped
   order by a.attnum
$$;

comment on function public.ts_admin_game_item_columns() is
  '데이터 필드 전부와 우편 보상 자동 지급 가능 여부·카탈로그 등록 여부·리스트·딕셔너리 여부(어드민 전용).';

-- ---------------------------------------------------------------------------
-- ts_admin_count_recipients — 발송 전 대상 수 프리뷰(all/server)
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_count_recipients(
  p_target_mode text,
  p_server_id   uuid default null
)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
  from public.user_profiles p
  where p.account_id is not null
    and p.withdrawn_at is null
    and (p_target_mode = 'all' or (p_target_mode = 'server' and p.server_id = p_server_id)
         or (p_target_mode = 'operators' and p.account_id in (select public.ts_operator_account_ids('test_recipient'))));
$$;

comment on function public.ts_admin_count_recipients(text,uuid) is
  '발송 전 대상 수 프리뷰(all/server/operators). 탈퇴 제외.';

-- ---------------------------------------------------------------------------
-- 어드민 우편 조회 — TrueBase.Admin(Retool 대체 도구) 전용. mails·mail_batches는
-- service_role에도 테이블 grant가 없으므로(19_20절 회수) RPC로 감싼다.
-- ---------------------------------------------------------------------------

drop function if exists public.ts_admin_list_mail_batches(text,text,int,int);
create or replace function public.ts_admin_list_mail_batches(
  p_search    text    default null,
  p_category  text    default null,
  p_page      int     default 1,
  p_page_size int     default 20,
  p_sort      text    default null,
  p_asc       boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_search   text := nullif(btrim(coalesce(p_search, '')), '');
  v_category text := nullif(btrim(coalesce(p_category, '')), '');
  v_page     int  := greatest(1, coalesce(p_page, 1));
  v_size     int  := least(100, greatest(1, coalesce(p_page_size, 20)));
  v_total    int;
  v_rows     jsonb;
begin
  -- count(*) over()를 페이지 쿼리 안에서 함께 구해 테이블을 두 번 스캔하지 않는다.
  select coalesce(jsonb_agg(to_jsonb(t) - 'total'), '[]'::jsonb),
         coalesce(max(t.total), 0)
    into v_rows, v_total
  from (
    select
      b.id, b.target_mode, gs.server_code, b.open_until, b.recalled_at, b.title, b.items,
      b.recipient_count, b.category, b.expires_at, b.created_by, b.created_at,
      count(*) over() as total
    from public.mail_batches b
    left join public.game_servers gs on gs.id = b.server_id
    where (v_search is null or b.title ilike '%' || v_search || '%')
      and (v_category is null or b.category = v_category)
    order by case when p_asc is true then b.created_at end asc, b.created_at desc, b.id
    limit v_size offset (v_page - 1) * v_size
  ) t;

  -- 끝 쪽을 넘긴 요청은 줄이 없어 건수도 0 이 된다. 건수는 첫 쪽으로 다시 물어 "기록 없음"처럼 보이지 않게 한다.
  if v_total = 0 and v_page > 1 then
    v_total := (public.ts_admin_list_mail_batches(p_search, p_category, 1, 1)->>'total')::int;
  end if;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'pageSize', v_size);
end;
$$;

create or replace function public.ts_admin_mail_batch_detail(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch jsonb;
  v_stats jsonb;
begin
  select jsonb_build_object(
    'id', b.id, 'target_mode', b.target_mode, 'server_code', gs.server_code,
    'title', b.title, 'content', b.content, 'localized', b.localized, 'items', b.items, 'recipient_count', b.recipient_count,
    'category', b.category, 'expires_at', b.expires_at, 'created_by', b.created_by, 'created_at', b.created_at,
    'open_until', b.open_until, 'recalled_at', b.recalled_at, 'recalled_count', b.recalled_count
  )
  into v_batch
  from public.mail_batches b
  left join public.game_servers gs on gs.id = b.server_id
  where b.id = p_batch_id;

  if v_batch is null then
    raise exception 'mail_batch_not_found';
  end if;

  select jsonb_build_object(
    'claimed_count', count(*) filter (where m.items_claimed_at is not null),
    'deleted_count', count(*) filter (where m.deleted_at is not null),
    'unclaimed_count', count(*) filter (where m.items_claimed_at is null)
  )
  into v_stats
  from public.mails m
  where m.batch_id = p_batch_id;

  return jsonb_build_object('batch', v_batch, 'stats', v_stats);
end;
$$;

drop function if exists public.ts_admin_search_mails(text,text,text,date,date,uuid,int,int);
create or replace function public.ts_admin_search_mails(
  p_search     text        default null,
  p_status     text        default null,
  p_category   text        default null,
  p_start_date date        default null,
  p_end_date   date        default null,
  p_batch_id   uuid        default null,
  p_page       int         default 1,
  p_page_size  int         default 20,
  p_sort       text        default null,
  p_asc        boolean     default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_search   text := nullif(btrim(coalesce(p_search, '')), '');
  v_category text := nullif(btrim(coalesce(p_category, '')), '');
  v_page     int  := greatest(1, coalesce(p_page, 1));
  v_size     int  := least(100, greatest(1, coalesce(p_page_size, 20)));
  v_total    int;
  v_rows     jsonb;
begin
  -- count(*) over()를 페이지 쿼리 안에서 함께 구해 mails 테이블을 두 번 스캔하지 않는다.
  select coalesce(jsonb_agg(to_jsonb(t) - 'total'), '[]'::jsonb),
         coalesce(max(t.total), 0)
    into v_rows, v_total
  from (
    select
      m.id, m.account_id, m.user_id, d.display_name, m.category, m.title, m.content, m.localized,
      m.items, m.items_claimed_at, m.deleted_at, m.expires_at, m.created_at, gs.server_code,
      count(*) over() as total
    from public.mails m
    left join public.display_names d on d.account_id = m.account_id
    left join public.user_profiles p on p.account_id = m.account_id
    left join public.game_servers gs on gs.id = p.server_id
    where (v_search is null or d.display_name ilike '%' || v_search || '%' or m.account_id::text ilike '%' || v_search || '%')
      and (v_category is null or m.category = v_category)
      and (p_status is null or p_status = '전체'
           or (p_status = '미수령' and m.deleted_at is null and m.items_claimed_at is null)
           or (p_status = '수령'   and m.deleted_at is null and m.items_claimed_at is not null)
           or (p_status = '삭제'   and m.deleted_at is not null))
      -- 콘솔의 날짜는 게임 시간대 날짜다. ::timestamptz 는 세션 시간대(UTC) 자정이라 그 나라 새벽 기록이 전날로 빠진다.
      and (p_start_date is null or m.created_at >= (p_start_date::timestamp at time zone public.ts_game_time_zone()))
      and (p_end_date   is null or m.created_at <  ((p_end_date + 1)::timestamp at time zone public.ts_game_time_zone()))
      and (p_batch_id is null or m.batch_id = p_batch_id)
    -- p_sort 'expires' 면 수령 기한, 그 밖은 보낸 시각.
    order by case when p_asc is true then (case when p_sort = 'expires' then m.expires_at else m.created_at end) end asc nulls last,
             case when p_asc is not true then (case when p_sort = 'expires' then m.expires_at else m.created_at end) end desc nulls last,
             m.id
    limit v_size offset (v_page - 1) * v_size
  ) t;

  -- 끝 쪽을 넘긴 요청은 줄이 없어 건수도 0 이 된다. 건수는 첫 쪽으로 다시 물어 "기록 없음"처럼 보이지 않게 한다.
  if v_total = 0 and v_page > 1 then
    v_total := (public.ts_admin_search_mails(p_search, p_status, p_category, p_start_date, p_end_date, p_batch_id, 1, 1)->>'total')::int;
  end if;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'pageSize', v_size);
end;
$$;

comment on function public.ts_admin_list_mail_batches(text,text,int,int,text,boolean) is '발송 단위(배치) 목록. service_role 전용.';
comment on function public.ts_admin_mail_batch_detail(uuid) is '배치 1건 + 수령·삭제 통계. service_role 전용.';
comment on function public.ts_admin_search_mails(text,text,text,date,date,uuid,int,int,text,boolean) is '개별 우편 검색·목록. service_role 전용.';

-- ---------------------------------------------------------------------------
-- 어드민 RPC EXECUTE — service_role 전용(클라이언트 금지)
-- ---------------------------------------------------------------------------
revoke all on function public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,jsonb,text,boolean,text,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_send_mail(text,text,timestamptz,jsonb,uuid,text,jsonb,text,boolean,text,jsonb,boolean) to service_role;
revoke all on function public.ts_admin_upsert_game_item(text,text,text) from public, anon, authenticated;
grant execute on function public.ts_admin_upsert_game_item(text,text,text) to service_role;
revoke all on function public.ts_admin_game_item_columns() from public, anon, authenticated;
grant execute on function public.ts_admin_game_item_columns() to service_role;
revoke all on function public.ts_admin_delete_game_item(text) from public, anon, authenticated;
grant execute on function public.ts_admin_delete_game_item(text) to service_role;
revoke all on function public.ts_admin_list_game_items(text) from public, anon, authenticated;
grant execute on function public.ts_admin_list_game_items(text) to service_role;
revoke all on function public.ts_admin_count_recipients(text,uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_count_recipients(text,uuid) to service_role;
revoke all on function public.ts_admin_list_mail_batches(text,text,int,int,text,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_list_mail_batches(text,text,int,int,text,boolean) to service_role;
revoke all on function public.ts_admin_mail_batch_detail(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_mail_batch_detail(uuid) to service_role;
revoke all on function public.ts_admin_search_mails(text,text,text,date,date,uuid,int,int,text,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_search_mails(text,text,text,date,date,uuid,int,int,text,boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 우편 설정(6절 mail_settings) — 운영 콘솔 "우편 설정" 전용 조회·수정
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_mail_settings_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'expired_retention_days', c.expired_retention_days,
           'updated_at',             c.updated_at,
           'updated_by',             c.updated_by)
    from public.ts_mail_settings() c;
$$;

comment on function public.ts_admin_mail_settings_get() is
  '우편 설정 조회. service_role 전용.';

revoke all on function public.ts_admin_mail_settings_get() from public, anon, authenticated;
grant execute on function public.ts_admin_mail_settings_get() to service_role;

create or replace function public.ts_admin_mail_settings_update(
  p_expired_retention_days int,
  p_by                     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_row public.mail_settings%rowtype;
begin
  -- 테이블 CHECK 는 하한만 본다. 상한은 여기서 막는다 — 보관 일수를 늘리면 그만큼 지워지지 않은 우편이
  -- 쌓이고 목록 조회가 무거워진다. 0~30일(0은 만료 즉시 숨김). 더 키워야 하면 이 줄과 콘솔·엣지 함수를 함께 고친다.
  if p_expired_retention_days is null or p_expired_retention_days not between 0 and 30 then
    raise exception 'mail_settings_out_of_range';
  end if;

  insert into public.mail_settings (id, expired_retention_days, updated_at, updated_by)
  values (1, p_expired_retention_days, now(), p_by)
  on conflict (id) do update
    set expired_retention_days = excluded.expired_retention_days,
        updated_at             = now(),
        updated_by             = excluded.updated_by
  returning * into v_row;

  return jsonb_build_object(
           'expired_retention_days', v_row.expired_retention_days,
           'updated_at',             v_row.updated_at,
           'updated_by',             v_row.updated_by);
end;
$$;

comment on function public.ts_admin_mail_settings_update(int, text) is
  '우편 설정 수정(만료 우편 보관 일수 0~30). 범위를 벗어나면 mail_settings_out_of_range. service_role 전용.';

revoke all on function public.ts_admin_mail_settings_update(int, text) from public, anon, authenticated;
grant execute on function public.ts_admin_mail_settings_update(int, text) to service_role;

-- ---------------------------------------------------------------------------
-- 결제 상품 우편 — purchase_products
--   결제 확인이 통과하면 결제 확인 서버 함수가 ts_purchase_send_mail 로 그 상품의 우편을 넣는다.
--   플레이어는 우편함에서 받는다(받을 때의 지급은 6절 우편 받기와 같다). 분류는 늘 'purchase'(14절) — 게임이 탭을 나눌 때 쓴다. 상품이 여기 없으면 우편 없이
--   예전처럼 게임이 바로 지급한다. 우편을 받을 줄 아는 SDK 만 우편을 요청한다 — 옛 빌드는 늘 바로 지급.
-- ---------------------------------------------------------------------------
create table if not exists public.purchase_products (
  product_id   text primary key check (char_length(product_id) between 1 and 200),
  title        text not null check (char_length(btrim(title)) between 1 and 100),
  content      text not null default '' check (char_length(content) <= 2000),
  localized    jsonb,
  items        jsonb not null,
  updated_at   timestamptz not null default now(),
  updated_by   text
);

comment on table public.purchase_products is
  '결제 상품마다 보낼 우편(제목·본문·아이템). 결제 확인 서버 함수가 읽는다. service_role 전용.';

alter table public.purchase_products enable row level security;
revoke all on table public.purchase_products from public, anon, authenticated;
grant all on table public.purchase_products to service_role;

-- 결제 우편은 수령 기한이 없다. 만료 칸이 비어 있을 수 없어 먼 날짜를 넣는다(SDK·콘솔이 날짜로 읽는다).
create or replace function public.ts_purchase_mail_expires_at()
returns timestamptz
language sql
immutable
as $$ select timestamptz '2999-12-31 00:00:00+00' $$;
revoke all on function public.ts_purchase_mail_expires_at() from public, anon, authenticated;

-- 결제마다 넣은 우편. 같은 결제를 다시 확인해도 우편은 한 통뿐이다.
alter table public.purchases add column if not exists mail_id uuid;

-- 결제 확인 서버 함수 전용. 결제 기록·상품 설정을 잠그고 우편을 한 통 넣는다.
create or replace function public.ts_purchase_send_mail(p_purchase_token text, p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p    public.purchases%rowtype;
  v_c    public.purchase_products%rowtype;
  v_mail uuid;
begin
  select * into v_p from public.purchases where purchase_token = p_purchase_token for update;
  if not found or v_p.account_id is distinct from p_account_id then
    return jsonb_build_object('mailed', false, 'reason', 'purchase_not_found');
  end if;
  if v_p.mail_id is not null then
    return jsonb_build_object('mailed', true, 'mail_id', v_p.mail_id, 'already', true);
  end if;
  -- 우편 전(옛 빌드)에 게임이 이미 지급한 결제 — 우편까지 보내면 두 번 받는다.
  if v_p.granted_at is not null then
    return jsonb_build_object('mailed', false, 'reason', 'already_granted');
  end if;
  select * into v_c from public.purchase_products where product_id = v_p.product_id;
  if not found then
    return jsonb_build_object('mailed', false, 'reason', 'no_product');
  end if;
  if v_p.user_id is null then
    select pr.user_id into v_p.user_id from public.user_profiles pr where pr.account_id = p_account_id;
    if v_p.user_id is null then
      return jsonb_build_object('mailed', false, 'reason', 'no_profile');
    end if;
  end if;

  insert into public.mails (account_id, user_id, sender_type, title, content, expires_at, created_at, items, category, localized)
  values (p_account_id, v_p.user_id, 'purchase', btrim(v_c.title), v_c.content,
          public.ts_purchase_mail_expires_at(), now(),
          case when jsonb_array_length(v_c.items) = 0 then null else v_c.items end,
          'purchase', v_c.localized)
  returning id into v_mail;

  update public.purchases set mail_id = v_mail, granted_at = now() where id = v_p.id;
  return jsonb_build_object('mailed', true, 'mail_id', v_mail, 'already', false);
end;
$$;

comment on function public.ts_purchase_send_mail(text, uuid) is
  '결제 확인이 통과한 결제에 그 상품의 우편을 한 통 넣는다(이미 넣었으면 그 우편). 이미 바로 지급한 결제·설정 없는 상품은 mailed=false. service_role 전용.';

revoke all on function public.ts_purchase_send_mail(text, uuid) from public, anon, authenticated;
grant execute on function public.ts_purchase_send_mail(text, uuid) to service_role;

-- 콘솔: 결제 상품 목록(최근 90일 결제 수 포함 — 설정 안 된 상품도 결제가 있으면 보인다).
create or replace function public.ts_admin_purchase_products_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id',   ids.product_id,
           'configured',   c.product_id is not null,
           'title',        c.title,
           'content',      c.content,
           'localized',    c.localized,
           'items',        c.items,
           'updated_at',   c.updated_at,
           'updated_by',   c.updated_by,
           'recent_count', coalesce(n.n, 0))
         order by (c.product_id is null), ids.product_id), '[]'::jsonb)
    from (select product_id from public.purchase_products
          union
          select distinct product_id from public.purchases where verified_at > now() - interval '90 days') ids
    left join public.purchase_products c on c.product_id = ids.product_id
    left join (select product_id, count(*) as n from public.purchases
                where verified_at > now() - interval '90 days' group by product_id) n on n.product_id = ids.product_id;
$$;

comment on function public.ts_admin_purchase_products_list() is
  '결제 상품 우편 설정과 최근 90일 결제 수. service_role 전용.';
revoke all on function public.ts_admin_purchase_products_list() from public, anon, authenticated;
grant execute on function public.ts_admin_purchase_products_list() to service_role;

-- 콘솔: 결제 상품 우편 저장. 아이템은 아이템 목록(game_items)에 있는 코드만.
create or replace function public.ts_admin_purchase_product_set(
  p_product_id   text,
  p_title        text,
  p_items        jsonb,
  p_content      text  default '',
  p_localized    jsonb default null,
  p_by           text  default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_key  text;
begin
  if char_length(btrim(coalesce(p_product_id, ''))) not between 1 and 200 then
    raise exception 'invalid_product_id';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 100 then
    raise exception 'title_empty';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 20 then
    raise exception 'invalid_items';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) as t(value) loop
    v_key := btrim(coalesce(v_item->>'key', ''));
    if v_key = '' or (v_item->>'count') is null or (v_item->>'count') !~ '^[0-9]{1,9}$' or (v_item->>'count')::int <= 0 then
      raise exception 'invalid_items';
    end if;
    if not exists (select 1 from public.game_items gi where gi.key = v_key) then
      raise exception 'unknown_item: %', v_key;
    end if;
  end loop;
  if p_localized is not null and jsonb_typeof(p_localized) <> 'object' then
    raise exception 'invalid_localized';
  end if;

  insert into public.purchase_products (product_id, title, content, localized, items, updated_at, updated_by)
  values (btrim(p_product_id), btrim(p_title), coalesce(p_content, ''), p_localized, p_items,
          now(), p_by)
  on conflict (product_id) do update
    set title = excluded.title, content = excluded.content, localized = excluded.localized,
        items = excluded.items,
        updated_at = now(), updated_by = excluded.updated_by;
end;
$$;

comment on function public.ts_admin_purchase_product_set(text, text, jsonb, text, jsonb, text) is
  '결제 상품 우편 저장(아이템은 game_items 코드만). service_role 전용.';
revoke all on function public.ts_admin_purchase_product_set(text, text, jsonb, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ts_admin_purchase_product_set(text, text, jsonb, text, jsonb, text) to service_role;

-- 콘솔: 결제 상품 우편 설정 지우기 — 그 상품은 다시 게임이 바로 지급한다.
create or replace function public.ts_admin_purchase_product_delete(p_product_id text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.purchase_products where product_id = btrim(p_product_id);
$$;

comment on function public.ts_admin_purchase_product_delete(text) is
  '결제 상품 우편 설정 지우기. service_role 전용.';
revoke all on function public.ts_admin_purchase_product_delete(text) from public, anon, authenticated;
grant execute on function public.ts_admin_purchase_product_delete(text) to service_role;

notify pgrst, 'reload schema';


-- #############################################################################
-- 13. 어드민 우편 예약 · 반복 발송
-- #############################################################################

-- 우편 예약·반복 발송 인프라를 제공합니다.
-- 대기 발송 테이블(mail_schedules) + 러너(ts_run_due_mail_schedules) + pg_cron(매분).
-- 러너는 만기 스케줄마다 ts_admin_send_mail(12_admin_mail)을 호출합니다.
-- 즉시 발송은 스케줄 없이 ts_admin_send_mail을 바로 쓰므로 여기 대상이 아닙니다.
--
-- =============================================================================
-- 우편 예약 발송 — mail_schedules + 러너 + cron
-- 선행: 09_cron_jobs.sql(pg_cron), 12_admin_mail.sql(ts_admin_send_mail)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- mail_schedules — 예약(1회)·반복(매일 시각) 발송 대기 목록
-- ---------------------------------------------------------------------------
create table if not exists public.mail_schedules (
  id            uuid primary key default gen_random_uuid(),
  schedule_type text not null check (schedule_type in ('scheduled','repeat')),
  target_mode   text not null check (target_mode in ('all','server','players')),
  server_id     uuid null references public.game_servers (id) on delete set null,
  account_ids   jsonb null,
  title         text not null default '',
  content       text not null default '',
  items         jsonb null,
  localized     jsonb null,
  category      text not null default 'default',
  expires_days  int  not null default 7 check (expires_days >= 1),
  scheduled_at  timestamptz null,                       -- scheduled(1회) 대상 시각
  repeat_time   time null,                              -- repeat 대상 시각
  repeat_tz     text not null default public.ts_game_time_zone(),
  repeat_unit   text not null default 'day',           -- 허용 값 검사는 아래 mail_schedules_repeat_unit_chk
  repeat_dow    int null,                               -- week: 0=일 ~ 6=토
  repeat_dom    int null,                               -- month: 1~31 (말일 초과 시 말일)
  next_run_at   timestamptz not null,                   -- 러너 판단 기준(두 타입 통일)
  is_active     boolean not null default true,
  last_run_at   timestamptz null,
  run_count     int not null default 0,
  created_by    text null,
  created_at    timestamptz not null default now()
);
alter table public.mail_schedules add column if not exists account_ids  jsonb;
alter table public.mail_schedules add column if not exists items        jsonb;
alter table public.mail_schedules add column if not exists localized    jsonb;
alter table public.mail_schedules add column if not exists category     text not null default 'default';
alter table public.mail_schedules add column if not exists expires_days int not null default 7;
alter table public.mail_schedules add column if not exists scheduled_at timestamptz;
alter table public.mail_schedules add column if not exists repeat_time  time;
alter table public.mail_schedules add column if not exists repeat_tz    text not null default public.ts_game_time_zone();
alter table public.mail_schedules alter column repeat_tz set default public.ts_game_time_zone();
alter table public.mail_schedules add column if not exists repeat_unit  text not null default 'day';
alter table public.mail_schedules add column if not exists repeat_dow   int;
alter table public.mail_schedules add column if not exists repeat_dom   int;
alter table public.mail_schedules add column if not exists last_run_at  timestamptz;
alter table public.mail_schedules add column if not exists run_count    int not null default 0;
alter table public.mail_schedules add column if not exists created_by   text;
alter table public.mail_schedules drop column if exists platform;
alter table public.mail_schedules add column if not exists open_for_new boolean not null default false;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mail_schedules_repeat_unit_chk') then
    alter table public.mail_schedules add constraint mail_schedules_repeat_unit_chk check (repeat_unit in ('day','week','month'));
  end if;
end $$;

create index if not exists mail_schedules_due_idx on public.mail_schedules (next_run_at) where is_active;
create index if not exists mail_schedules_created_idx on public.mail_schedules (created_at desc);

comment on table public.mail_schedules is
  '우편 예약(scheduled 1회)·반복(repeat day/week/month) 발송 대기 목록. 러너가 next_run_at 만기 시 ts_admin_send_mail 호출.';

alter table public.mail_schedules enable row level security;
revoke all on table public.mail_schedules from anon, authenticated;
revoke select, insert, update, delete on table public.mail_schedules from service_role;

-- ---------------------------------------------------------------------------
-- ts_mail_schedule_next_run — 다음 실행 시각 계산(러너·생성 경로 공유)
--   scheduled : scheduled_at 그대로
--   repeat    : repeat_tz 기준 다음 발생
--               day   = 매일 repeat_time
--               week  = 매주 repeat_dow(0=일~6=토) repeat_time
--               month = 매월 repeat_dom(1~31, 말일 초과 시 말일) repeat_time
-- ---------------------------------------------------------------------------
drop function if exists public.ts_mail_schedule_next_run(text,timestamptz,time,text);

create or replace function public.ts_mail_schedule_next_run(
  p_type         text,
  p_scheduled_at timestamptz,
  p_repeat_time  time,
  p_repeat_tz    text default null,
  p_repeat_unit  text default 'day',
  p_repeat_dow   int  default null,
  p_repeat_dom   int  default null
)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
  v_tz        text := coalesce(p_repeat_tz, public.ts_game_time_zone());
  v_unit      text := coalesce(p_repeat_unit, 'day');
  v_now       timestamp;
  v_today     date;
  v_date      date;
  v_next      timestamp;
  v_cur_dow   int;
  v_delta     int;
  v_dim       int;
  v_firstnext date;
begin
  if p_type = 'scheduled' then
    return p_scheduled_at;
  elsif p_type <> 'repeat' then
    raise exception 'invalid_schedule_type: %', p_type;
  end if;

  if p_repeat_time is null then
    raise exception 'repeat_time_required';
  end if;

  v_now   := now() at time zone v_tz;
  v_today := v_now::date;

  if v_unit = 'day' then
    v_next := v_today + p_repeat_time;
    if v_next <= v_now then
      v_next := (v_today + 1) + p_repeat_time;
    end if;

  elsif v_unit = 'week' then
    if p_repeat_dow is null then
      raise exception 'repeat_dow_required';
    end if;
    v_cur_dow := extract(dow from v_today)::int;         -- 0=일 ~ 6=토
    v_delta   := ((p_repeat_dow - v_cur_dow) % 7 + 7) % 7;
    v_date    := v_today + v_delta;
    v_next    := v_date + p_repeat_time;
    if v_next <= v_now then
      v_next := (v_date + 7) + p_repeat_time;
    end if;

  elsif v_unit = 'month' then
    if p_repeat_dom is null then
      raise exception 'repeat_dom_required';
    end if;
    v_dim  := extract(day from (date_trunc('month', v_today::timestamp) + interval '1 month' - interval '1 day'))::int;
    v_date := date_trunc('month', v_today::timestamp)::date + (least(p_repeat_dom, v_dim) - 1);
    v_next := v_date + p_repeat_time;
    if v_next <= v_now then
      v_firstnext := (date_trunc('month', v_today::timestamp) + interval '1 month')::date;
      v_dim  := extract(day from (date_trunc('month', v_firstnext::timestamp) + interval '1 month' - interval '1 day'))::int;
      v_date := v_firstnext + (least(p_repeat_dom, v_dim) - 1);
      v_next := v_date + p_repeat_time;
    end if;

  else
    raise exception 'invalid_repeat_unit: %', v_unit;
  end if;

  return v_next at time zone v_tz;
end;
$$;

comment on function public.ts_mail_schedule_next_run(text,timestamptz,time,text,text,int,int) is
  '예약/반복 다음 실행 시각. repeat_unit=day(매일)/week(repeat_dow 0=일~6=토)/month(repeat_dom 1~31, 말일 초과 시 말일). repeat_tz 기준.';

-- ---------------------------------------------------------------------------
-- ts_run_due_mail_schedules — 만기 스케줄 실행(cron 매분). SECURITY DEFINER.
--   각 스케줄마다 ts_admin_send_mail 호출 후 scheduled=소진 / repeat=다음 시각 갱신.
--   한 건 실패해도 나머지는 계속 진행.
-- ---------------------------------------------------------------------------
create or replace function public.ts_run_due_mail_schedules()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  s record;
  n int := 0;
  v_sent jsonb;
begin
  for s in
    select *
    from public.mail_schedules
    where is_active
      and next_run_at <= now()
    order by next_run_at asc
    for update skip locked
  loop
    begin
      v_sent := public.ts_admin_send_mail(
        s.target_mode,
        s.title,
        now() + make_interval(days => s.expires_days),
        s.account_ids,
        s.server_id,
        s.content,
        s.items,
        s.created_by,
        false,
        s.category,
        s.localized,
        s.open_for_new and s.schedule_type <> 'repeat'
      );

      -- "푸시도 함께"(23절). 푸시 쪽은 실패해도 예외를 내지 않는다 — 우편 발송은 그대로 둔다.
      if s.push then
        perform public.ts_push_enqueue_mail_batch((v_sent->>'batch_id')::uuid, s.push_is_ad);
      end if;

      if s.schedule_type = 'scheduled' then
        update public.mail_schedules
        set is_active = false,
            last_run_at = now(),
            run_count = run_count + 1
        where id = s.id;
      else
        update public.mail_schedules
        set next_run_at = public.ts_mail_schedule_next_run('repeat', null, s.repeat_time, s.repeat_tz, s.repeat_unit, s.repeat_dow, s.repeat_dom),
            last_run_at = now(),
            run_count = run_count + 1
        where id = s.id;
      end if;

      n := n + 1;
    exception
      when others then
        raise warning '[ts_run_due_mail_schedules] schedule % failed: %', s.id, sqlerrm;
    end;
  end loop;

  return n;
end;
$$;

comment on function public.ts_run_due_mail_schedules() is
  '만기 우편 스케줄을 발송(ts_admin_send_mail). scheduled=소진, repeat=다음 시각 갱신. cron 매분.';

revoke all on function public.ts_run_due_mail_schedules() from public;

-- ---------------------------------------------------------------------------
-- 어드민 예약 관리 — TrueBase.Admin(Retool 대체 도구) 전용. mail_schedules는
-- service_role에도 테이블 grant가 없으므로(19_20절 회수) RPC로 감싼다.
-- ---------------------------------------------------------------------------

drop function if exists public.ts_admin_create_mail_schedule(text,text,text,int,jsonb,uuid,text,jsonb,jsonb,text,timestamptz,time,text,int,int,text);
drop function if exists public.ts_admin_create_mail_schedule(text,text,text,int,jsonb,uuid,text,jsonb,jsonb,text,timestamptz,time,text,int,int,text,text);
drop function if exists public.ts_admin_create_mail_schedule(text,text,text,int,jsonb,uuid,text,jsonb,jsonb,text,timestamptz,time,text,int,int,text,text,boolean);

create or replace function public.ts_admin_create_mail_schedule(
  p_schedule_type text,
  p_target_mode   text,
  p_title         text,
  p_expires_days  int,
  p_account_ids   jsonb       default null,
  p_server_id     uuid        default null,
  p_content       text        default '',
  p_items         jsonb       default null,
  p_localized     jsonb       default null,
  p_category      text        default 'default',
  p_scheduled_at  timestamptz default null,
  p_repeat_time   time        default null,
  p_repeat_unit   text        default 'day',
  p_repeat_dow    int         default null,
  p_repeat_dom    int         default null,
  p_created_by    text        default null,
  p_open_for_new  boolean     default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id       uuid;
  v_next     timestamptz;
  v_category text;
  v_item     jsonb;
  v_key      text;
begin
  if p_schedule_type not in ('scheduled', 'repeat') then
    raise exception 'invalid_schedule_type: %', p_schedule_type;
  end if;
  if p_target_mode not in ('all', 'server', 'players') then
    raise exception 'invalid_target_mode: %', p_target_mode;
  end if;
  if p_title is null or btrim(p_title) = '' then
    raise exception 'title_empty';
  end if;
  if p_target_mode = 'server' and p_server_id is null then
    raise exception 'server_id_required';
  end if;
  if p_target_mode = 'players' and (p_account_ids is null or jsonb_array_length(p_account_ids) = 0) then
    raise exception 'account_ids_required';
  end if;

  v_category := coalesce(nullif(btrim(p_category), ''), 'default');

  -- items 검증(있을 때): 배열·각 key non-empty·count 양의 정수·카탈로그 존재
  if p_items is not null then
    if jsonb_typeof(p_items) <> 'array' then
      raise exception 'items_not_array';
    end if;
    for v_item in select value from jsonb_array_elements(p_items) as t(value) loop
      v_key := v_item->>'key';
      if v_key is null or btrim(v_key) = '' then
        raise exception 'item_key_empty';
      end if;
      if (v_item->>'count') is null
         or (v_item->>'count') !~ '^[0-9]+$'
         or (v_item->>'count')::int <= 0 then
        raise exception 'item_count_invalid: %', v_key;
      end if;
      if not exists (select 1 from public.game_items gi where gi.key = v_key) then
        raise exception 'unknown_item_key: %', v_key;
      end if;
    end loop;
  end if;

  v_next := public.ts_mail_schedule_next_run(
    p_schedule_type, p_scheduled_at, p_repeat_time, public.ts_game_time_zone(), p_repeat_unit, p_repeat_dow, p_repeat_dom);

  -- 반복 시각은 만들 때의 게임 시간대로 고정한다 — 나중에 게임 시간대를 바꿔도 이미 만든 예약은 그대로 돈다.
  insert into public.mail_schedules
    (schedule_type, target_mode, server_id, account_ids, title, content, items, localized,
     category, expires_days, scheduled_at, repeat_time, repeat_tz, repeat_unit, repeat_dow, repeat_dom,
     next_run_at, created_by, open_for_new)
  values
    (p_schedule_type, p_target_mode, p_server_id, p_account_ids, p_title, coalesce(p_content, ''), p_items, p_localized,
     v_category, coalesce(p_expires_days, 7), p_scheduled_at, p_repeat_time, public.ts_game_time_zone(), coalesce(p_repeat_unit, 'day'), p_repeat_dow, p_repeat_dom,
     v_next, p_created_by,
     -- 반복 발송은 회차마다 열려 있어, 나중에 가입한 사람이 수령 기한 안의 지난 회차를 한꺼번에 받게 된다.
     coalesce(p_open_for_new, false) and p_target_mode <> 'players' and p_schedule_type <> 'repeat')
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.ts_admin_list_mail_schedules()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.next_run_at asc), '[]'::jsonb)
  from (
    select
      s.id, s.schedule_type, s.target_mode, gs.server_code, s.title, s.items, s.category,
      s.scheduled_at, s.repeat_time, s.repeat_tz, s.repeat_unit, s.repeat_dow, s.repeat_dom,
      s.next_run_at, s.is_active, s.run_count, s.created_by, s.open_for_new
    from public.mail_schedules s
    left join public.game_servers gs on gs.id = s.server_id
  ) t;
$$;

create or replace function public.ts_admin_set_mail_schedule_active(p_id uuid, p_is_active boolean)
returns void
language sql
security definer
set search_path = public
as $$
  update public.mail_schedules set is_active = p_is_active where id = p_id;
$$;

create or replace function public.ts_admin_delete_mail_schedule(p_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.mail_schedules where id = p_id;
$$;

comment on function public.ts_admin_create_mail_schedule(text,text,text,int,jsonb,uuid,text,jsonb,jsonb,text,timestamptz,time,text,int,int,text,boolean) is '우편 예약·반복 발송 등록. service_role 전용.';
comment on function public.ts_admin_list_mail_schedules() is '우편 예약 목록. service_role 전용.';
comment on function public.ts_admin_set_mail_schedule_active(uuid,boolean) is '우편 예약 활성/비활성 전환. service_role 전용.';
comment on function public.ts_admin_delete_mail_schedule(uuid) is '우편 예약 삭제. service_role 전용.';

revoke all on function public.ts_admin_create_mail_schedule(text,text,text,int,jsonb,uuid,text,jsonb,jsonb,text,timestamptz,time,text,int,int,text,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_create_mail_schedule(text,text,text,int,jsonb,uuid,text,jsonb,jsonb,text,timestamptz,time,text,int,int,text,boolean) to service_role;
revoke all on function public.ts_admin_list_mail_schedules() from public, anon, authenticated;
grant execute on function public.ts_admin_list_mail_schedules() to service_role;
revoke all on function public.ts_admin_set_mail_schedule_active(uuid,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_set_mail_schedule_active(uuid,boolean) to service_role;
revoke all on function public.ts_admin_delete_mail_schedule(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_delete_mail_schedule(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- cron 등록 (멱등: 기존 잡 교체) — 매분
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from cron.job where jobname = 'run-mail-schedules') then
    perform cron.unschedule('run-mail-schedules');
  end if;
end $$;
select cron.schedule(
  'run-mail-schedules',
  '* * * * *',
  'select public.ts_run_due_mail_schedules()'
);

-- "나중에 들어온 플레이어도 받기" 우편 배달(12절 ts_deliver_open_mail_batches) — 매분
do $$
begin
  if exists (select 1 from cron.job where jobname = 'deliver-open-mail-batches') then
    perform cron.unschedule('deliver-open-mail-batches');
  end if;
end $$;
select cron.schedule(
  'deliver-open-mail-batches',
  '* * * * *',
  'select public.ts_deliver_open_mail_batches()'
);

notify pgrst, 'reload schema';


-- #############################################################################
-- 14. 우편 분류 목록
-- #############################################################################

-- 발송 폼에서 선택할 우편 분류(category) 사전 목록을 제공합니다.
-- mails.category 에는 여기 key 가 저장되며, 게임 클라이언트의 분류 필터 키와 일치해야 합니다.
-- 발송 시 목록에서만 선택하도록 어드민 UI에서 강제합니다(서버 검증은 두지 않음 — 기존 자유 문자열 호환).
--
-- =============================================================================
-- 우편 분류 사전 목록 — mail_categories
-- 선행: 06_mails.sql(mails.category), 12_admin_mail.sql(ts_admin_send_mail)
-- =============================================================================

create table if not exists public.mail_categories (
  key          text primary key,
  display_name text not null default '',
  sort_order   int  not null default 0,
  created_at   timestamptz not null default now()
);

comment on table public.mail_categories is
  '발송 폼에서 선택할 우편 분류(category) 사전 목록. mails.category에 key가 저장됨. 게임 필터 키와 일치해야 함.';

-- 기본 분류 시드(멱등)
insert into public.mail_categories (key, display_name, sort_order)
values ('default', '기본', 0), ('purchase', '결제', 10)
on conflict (key) do nothing;

alter table public.mail_categories enable row level security;
revoke all on table public.mail_categories from anon, authenticated;

notify pgrst, 'reload schema';


-- #############################################################################
-- 15. 리더보드
-- #############################################################################

-- 리더보드(랭킹) 기능을 제공합니다.
-- 리더보드 정의는 운영(service_role)이 관리하고, 게임은 조회·기록만 합니다.
-- 플레이어 데이터 컬럼은 user_data 처럼 실제 컬럼을 추가하고,
-- 어느 리더보드가 어느 컬럼을 쓰는지는 leaderboard_table_columns 로 등록합니다.
--
-- =============================================================================
-- 리더보드 — leaderboard_tables + leaderboard_scores + leaderboard_table_columns + RPC
-- 선행: 01_servers.sql(game_servers, auth_user_server_id), 02_profiles.sql(display_names)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- leaderboard_tables — 리더보드 정의(운영 관리)
--   순위 규칙은 스키마가 아니라 이 행의 데이터다. RPC 가 읽어서 기록·정렬에 적용한다.
--   rotation(초기화 주기)과 ends_at(완전 종료)은 서로 독립된 축이다.
-- ---------------------------------------------------------------------------
create table if not exists public.leaderboard_tables (
  code                    text primary key,
  display_name            text        not null default '',
  scope                   text        not null default 'global',
  record_type             text        not null default 'highest',
  sort_type               text        not null default 'desc',
  rotation                text        not null default 'none',
  rotation_period_seconds int,
  rotation_anchor_at      timestamptz not null default now(),
  rotation_tz             text        not null default public.ts_game_time_zone(),
  rotation_count          int         not null default 1,
  rotation_started_at     timestamptz not null default now(),
  next_rotation_at        timestamptz,
  ends_at                 timestamptz,
  is_active               boolean     not null default true,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

alter table public.leaderboard_tables
  add column if not exists ends_at timestamptz;
alter table public.leaderboard_tables alter column rotation_tz set default public.ts_game_time_zone();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leaderboard_tables_scope_check') then
    alter table public.leaderboard_tables add constraint leaderboard_tables_scope_check
      check (scope in ('global','server'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'leaderboard_tables_record_type_check') then
    alter table public.leaderboard_tables add constraint leaderboard_tables_record_type_check
      check (record_type in ('highest','lowest','last','sum'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'leaderboard_tables_sort_type_check') then
    alter table public.leaderboard_tables add constraint leaderboard_tables_sort_type_check
      check (sort_type in ('desc','asc'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'leaderboard_tables_rotation_check') then
    alter table public.leaderboard_tables add constraint leaderboard_tables_rotation_check
      check (rotation in ('none','daily','weekly','monthly','custom'));
  end if;
end $$;

comment on table public.leaderboard_tables is
  '리더보드 정의. 기록 방식·정렬·초기화 주기·종료 시각을 데이터로 보관하며 RPC가 읽어 적용한다.';
comment on column public.leaderboard_tables.scope is 'global=전체 통합 / server=현재 접속 서버별 집계.';
comment on column public.leaderboard_tables.record_type is 'highest=최고 / lowest=최저 / last=최신 / sum=누적.';
comment on column public.leaderboard_tables.sort_type is '순위 정렬. 기록 방식과 독립.';
comment on column public.leaderboard_tables.ends_at is '종료 예약 시각. null이면 무기한. rotation과 독립된 축.';

create index if not exists leaderboard_tables_due_idx
  on public.leaderboard_tables (next_rotation_at)
  where is_active and next_rotation_at is not null;

-- ---------------------------------------------------------------------------
-- leaderboard_scores — 회차별 플레이어 기록
--   플레이어 데이터 컬럼은 ts_admin_leaderboard_add_column 으로 여기에 추가된다.
-- ---------------------------------------------------------------------------
create table if not exists public.leaderboard_scores (
  id                bigint generated always as identity primary key,
  table_code        text        not null references public.leaderboard_tables (code) on delete cascade,
  rotation_count    int         not null,
  account_id        uuid        not null references auth.users (id) on delete cascade,
  user_id           text        not null default '',
  server_id         uuid        references public.game_servers (id) on delete set null,
  score             numeric     not null default 0,
  score_achieved_at timestamptz not null default now(),
  first_recorded_at timestamptz not null default now(),
  score_count       int         not null default 1,
  updated_at        timestamptz not null default now(),
  constraint leaderboard_scores_unique unique (table_code, rotation_count, account_id)
);

comment on table public.leaderboard_scores is
  '리더보드 기록. (table_code, rotation_count, account_id) 당 1행. 지난 회차는 무한 보관한다.';
comment on column public.leaderboard_scores.score_achieved_at is
  '동점 처리 기준. 순위 점수가 실제로 바뀐 시각만 갱신한다(같은 점수 재기록으로 순위가 밀리지 않도록).';
comment on column public.leaderboard_scores.server_id is
  '기록 시점의 서버. 서버 이전 후에도 기존 회차 기록은 이전 서버 순위에 그대로 남는다.';

-- 순위 조회는 항상 (table_code, rotation_count) 로 먼저 좁히므로 다른 리더보드 행은 스캔되지 않는다.
create index if not exists leaderboard_scores_rank_idx
  on public.leaderboard_scores (table_code, rotation_count, server_id, score, score_achieved_at);
create index if not exists leaderboard_scores_account_idx
  on public.leaderboard_scores (account_id, table_code);

-- ---------------------------------------------------------------------------
-- leaderboard_table_columns — 리더보드별 사용 컬럼 등록
-- ---------------------------------------------------------------------------
create table if not exists public.leaderboard_table_columns (
  table_code  text not null references public.leaderboard_tables (code) on delete cascade,
  column_name text not null,
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now(),
  primary key (table_code, column_name)
);

comment on table public.leaderboard_table_columns is
  '리더보드별로 사용할 플레이어 데이터 컬럼 등록. 물리 컬럼은 leaderboard_scores 에 공유로 존재한다.';

-- ---------------------------------------------------------------------------
-- RLS — 세 테이블 모두 클라이언트 정책 없음. 접근은 RPC 로만 한다.
-- ---------------------------------------------------------------------------
alter table public.leaderboard_tables        enable row level security;
alter table public.leaderboard_scores        enable row level security;
alter table public.leaderboard_table_columns enable row level security;

revoke all on table public.leaderboard_tables        from anon, authenticated;
revoke all on table public.leaderboard_scores        from anon, authenticated;
revoke all on table public.leaderboard_table_columns from anon, authenticated;

-- leaderboard_scores 에는 클라이언트 grant 를 주지 않는다.
--   · 순위·기록 조회는 전부 SECURITY DEFINER RPC(ts_leaderboard_*)를 통한다.
--   · 리더보드 클래스 생성기도 OpenAPI 가 아니라 ts_leaderboard_columns_meta RPC 로 컬럼을 읽는다.
--   · 직접 테이블 접근 경로가 없으므로 SELECT 노출이 필요 없다.


-- =============================================================================
-- 공통 헬퍼
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_leaderboard_next_rotation_at — 다음 회차 전환 시각
--   daily/weekly/monthly 는 rotation_tz 기준으로 앵커의 시각·요일·일자를 유지한다.
--   monthly 는 말일 초과 시 말일로 클램프한다. custom 은 앵커 + n*period.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_next_rotation_at(
  p_rotation       text,
  p_period_seconds int,
  p_anchor_at      timestamptz,
  p_tz             text        default null,
  p_from           timestamptz default now()
)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
  v_tz     text        := coalesce(nullif(btrim(p_tz), ''), public.ts_game_time_zone());
  v_from   timestamptz := coalesce(p_from, now());
  v_anchor timestamptz := coalesce(p_anchor_at, v_from);
  v_la     timestamp;
  v_lf     timestamp;
  v_next   timestamp;
  v_steps  bigint;
  v_months int;
  v_base   date;
  v_dim    int;
  v_day    int;
begin
  if p_rotation is null or p_rotation = 'none' then
    return null;
  end if;

  if p_rotation = 'custom' then
    if p_period_seconds is null or p_period_seconds <= 0 then
      raise exception 'leaderboard_rotation_period_required';
    end if;
    v_steps := floor(extract(epoch from (v_from - v_anchor)) / p_period_seconds)::bigint;
    if v_steps < 0 then
      v_steps := -1;
    end if;
    return v_anchor + ((v_steps + 1) * p_period_seconds) * interval '1 second';
  end if;

  v_la := v_anchor at time zone v_tz;
  v_lf := v_from   at time zone v_tz;
  v_next := v_la;

  if p_rotation = 'daily' then
    if v_next <= v_lf then
      v_next := v_next
              + ((floor(extract(epoch from (v_lf - v_next)) / 86400)::bigint + 1) || ' days')::interval;
    end if;

  elsif p_rotation = 'weekly' then
    if v_next <= v_lf then
      v_next := v_next
              + ((floor(extract(epoch from (v_lf - v_next)) / 604800)::bigint + 1) * 7 || ' days')::interval;
    end if;

  elsif p_rotation = 'monthly' then
    v_months := (extract(year  from v_lf)::int - extract(year  from v_la)::int) * 12
              + (extract(month from v_lf)::int - extract(month from v_la)::int);
    if v_months < 0 then
      v_months := 0;
    end if;
    loop
      v_base := (date_trunc('month', v_la::date) + (v_months || ' months')::interval)::date;
      v_dim  := extract(day from (date_trunc('month', v_base) + interval '1 month - 1 day'))::int;
      v_day  := least(extract(day from v_la)::int, v_dim);
      v_next := (v_base + (v_day - 1)) + v_la::time;
      exit when v_next > v_lf;
      v_months := v_months + 1;
    end loop;

  else
    raise exception 'leaderboard_invalid_rotation: %', p_rotation;
  end if;

  return v_next at time zone v_tz;
end;
$$;

comment on function public.ts_leaderboard_next_rotation_at(text,int,timestamptz,text,timestamptz) is
  '다음 회차 전환 시각. none이면 null. daily/weekly/monthly는 tz 기준 앵커 유지, custom은 앵커+n*period.';

-- ---------------------------------------------------------------------------
-- ts_leaderboard_columns_of — 리더보드에 등록된 컬럼 목록(실제 존재하는 것만)
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_columns_of(p_code text)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(c.column_name order by c.sort_order, c.column_name), '{}'::text[])
  from public.leaderboard_table_columns c
  where c.table_code = p_code
    and exists (
      select 1 from information_schema.columns ic
      where ic.table_schema = 'public'
        and ic.table_name = 'leaderboard_scores'
        and ic.column_name = c.column_name
    );
$$;

comment on function public.ts_leaderboard_columns_of(text) is
  '리더보드에 등록된 플레이어 데이터 컬럼 목록. 물리 컬럼이 실제 존재하는 것만 반환.';

-- ---------------------------------------------------------------------------
-- ts_leaderboard_columns_meta — 등록 컬럼의 이름 + 타입 (Unity 클래스 생성기 전용)
--   에디터 생성기가 publishable(anon) 키로 호출한다. 로그인 세션이 없어 auth 체크를 두지 않는다.
--   반환은 컬럼 스키마 메타(이름·타입)뿐이라 민감정보가 아니다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_columns_meta(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object('name', c.column_name, 'type', c.data_type)
           order by lc.sort_order, c.column_name
         ), '[]'::jsonb)
  from public.leaderboard_table_columns lc
  join information_schema.columns c
    on c.table_schema = 'public'
   and c.table_name   = 'leaderboard_scores'
   and c.column_name  = lc.column_name
  where lc.table_code = p_code;
$$;

comment on function public.ts_leaderboard_columns_meta(text) is
  '리더보드 등록 컬럼의 이름+타입(information_schema.data_type). Unity 클래스 생성기 전용. 무인증(anon) 허용.';

revoke all on function public.ts_leaderboard_columns_meta(text) from public;
grant execute on function public.ts_leaderboard_columns_meta(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_list_meta — 전체 리더보드 코드+이름 (Unity 클래스 생성기 전용)
--   생성기 드롭다운 채우기용. ts_leaderboard_tables 와 달리 비활성·종료된 것도 포함하고
--   무인증(anon)으로 열어, 아직 켜지 않은 리더보드의 클래스도 미리 만들 수 있게 한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_list_meta()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object('code', code, 'display_name', display_name)
           order by code
         ), '[]'::jsonb)
  from public.leaderboard_tables;
$$;

comment on function public.ts_leaderboard_list_meta() is
  '전체 리더보드 코드+이름(비활성 포함). Unity 클래스 생성기 드롭다운 전용. 무인증(anon) 허용.';

revoke all on function public.ts_leaderboard_list_meta() from public;
grant execute on function public.ts_leaderboard_list_meta() to anon, authenticated;


-- =============================================================================
-- 게임 클라이언트 RPC
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_leaderboard_tables — 사용 가능한 리더보드 목록
--   비활성·종료된 리더보드는 제외한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_tables()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  return coalesce((
    select jsonb_agg(
             jsonb_build_object(
               'code',             t.code,
               'display_name',     t.display_name,
               'scope',            t.scope,
               'record_type',      t.record_type,
               'sort_type',        t.sort_type,
               'rotation',         t.rotation,
               'rotation_count',   t.rotation_count,
               'next_rotation_at', t.next_rotation_at,
               'ends_at',          t.ends_at
             ) order by t.code)
    from public.leaderboard_tables t
    where t.is_active
      and (t.ends_at is null or t.ends_at > now())
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_leaderboard_tables() is
  '사용 가능한 리더보드 목록(비활성·종료 제외). SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_tables() from public, anon;
grant execute on function public.ts_leaderboard_tables() to authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_table — 리더보드 1건 상세
--   rotation_time_left: 다음 전환까지 남은 초. total_ids: 현재 회차 참여자 수.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_table(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  t         public.leaderboard_tables%rowtype;
  v_srv     uuid;
  v_total   int;
  v_ended   boolean;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_ended := (not t.is_active) or (t.ends_at is not null and now() >= t.ends_at);
  v_srv   := public.auth_user_server_id();

  select count(*)::int into v_total
  from public.leaderboard_scores s
  where s.table_code = t.code
    and s.rotation_count = t.rotation_count
    and (t.scope <> 'server' or s.server_id = v_srv)
    -- 순위에서 빼는 운영 계정(2절)은 참여자 수에서도 뺀다 — 순위 목록과 숫자가 맞게.
    and s.account_id not in (select public.ts_stats_hidden_accounts());

  return jsonb_build_object(
    'code',                t.code,
    'display_name',        t.display_name,
    'scope',               t.scope,
    'record_type',         t.record_type,
    'sort_type',           t.sort_type,
    'rotation',            t.rotation,
    'rotation_count',      t.rotation_count,
    'next_rotation_at',    t.next_rotation_at,
    'rotation_time_left',  case
                             when t.next_rotation_at is null then null
                             else greatest(0, floor(extract(epoch from (t.next_rotation_at - now())))::int)
                           end,
    'ends_at',             t.ends_at,
    'is_ended',            v_ended,
    'total_ids',           v_total,
    'columns',             to_jsonb(public.ts_leaderboard_columns_of(t.code))
  );
end;
$$;

comment on function public.ts_leaderboard_table(text) is
  '리더보드 1건 상세 + 현재 회차 참여자 수 + 다음 전환까지 남은 초. SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_table(text) from public, anon;
grant execute on function public.ts_leaderboard_table(text) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_submit_score — 본인 점수 기록
--   record_type 에 따라 최고/최저/최신/누적으로 갱신한다.
--   점수가 실제로 바뀐 경우에만 score_achieved_at 을 갱신한다(동점 처리 기준).
--   p_data 의 키는 이 리더보드에 등록된 컬럼이어야 한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_submit_score(
  p_code       text,
  p_score      numeric,
  p_data       jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t        public.leaderboard_tables%rowtype;
  v_uid    uuid := auth.uid();
  v_user   text;
  v_srv    uuid;
  v_cols   text[];
  v_key    text;
  v_ins    text := '';
  v_sel    text := '';
  v_upd    text := '';
  v_sql    text;
  v_new    numeric;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_score is null then
    raise exception 'leaderboard_score_required';
  end if;
  -- NaN 은 어떤 점수보다 크게 정렬돼 최고점 기록이 영구히 굳는다.
  if p_score = 'NaN'::numeric or p_score in ('Infinity'::numeric, '-Infinity'::numeric) then
    raise exception 'leaderboard_score_invalid';
  end if;

  select * into t from public.leaderboard_tables where code = p_code for share;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;
  if (not t.is_active) or (t.ends_at is not null and now() >= t.ends_at) then
    raise exception 'leaderboard_ended';
  end if;

  select p.user_id, p.server_id into v_user, v_srv
  from public.user_profiles p where p.account_id = v_uid;
  v_user := coalesce(v_user, v_uid::text);

  -- p_data 키 검증 — 등록된 컬럼만 허용
  if p_data is not null and jsonb_typeof(p_data) = 'object' then
    v_cols := public.ts_leaderboard_columns_of(t.code);
    for v_key in select jsonb_object_keys(p_data) loop
      if not (v_key = any(v_cols)) then
        raise exception 'leaderboard_column_not_allowed: %', v_key;
      end if;
      v_ins := v_ins || format(', %I', v_key);
      v_sel := v_sel || format(', d.%I', v_key);
      v_upd := v_upd || format(', %1$I = excluded.%1$I', v_key);
    end loop;
  end if;

  v_sql := format($f$
    insert into public.leaderboard_scores
      (table_code, rotation_count, account_id, user_id, server_id, score,
       score_achieved_at, first_recorded_at, score_count, updated_at %s)
    select $1, $2, $3, $4, $5, $6, now(), now(), 1, now() %s
    from jsonb_populate_record(null::public.leaderboard_scores, coalesce($7, '{}'::jsonb)) d
    on conflict (table_code, rotation_count, account_id) do update set
      score = case %L
                when 'highest' then greatest(leaderboard_scores.score, excluded.score)
                when 'lowest'  then least(leaderboard_scores.score, excluded.score)
                when 'sum'     then leaderboard_scores.score + excluded.score
                else excluded.score
              end,
      score_achieved_at = case
        when (case %L
                when 'highest' then greatest(leaderboard_scores.score, excluded.score)
                when 'lowest'  then least(leaderboard_scores.score, excluded.score)
                when 'sum'     then leaderboard_scores.score + excluded.score
                else excluded.score
              end) is distinct from leaderboard_scores.score
        then now() else leaderboard_scores.score_achieved_at end,
      -- 기록 시점의 서버를 유지한다. 회차 도중 서버를 옮겨도 그 회차 점수는 이전 서버 순위에 남는다.
      -- 최초 기록 때 프로필에 서버가 없었던 경우만 뒤늦게 채운다.
      server_id   = coalesce(leaderboard_scores.server_id, excluded.server_id),
      user_id     = excluded.user_id,
      score_count = leaderboard_scores.score_count + 1,
      updated_at  = now() %s
    returning score
  $f$, v_ins, v_sel, t.record_type, t.record_type, v_upd);

  execute v_sql
    into v_new
    using t.code, t.rotation_count, v_uid, v_user, v_srv, p_score, p_data;

  return jsonb_build_object('score', v_new, 'rotation_count', t.rotation_count);
end;
$$;

comment on function public.ts_leaderboard_submit_score(text,numeric,jsonb) is
  '본인 점수 기록. record_type(최고/최저/최신/누적) 적용, 점수가 바뀔 때만 score_achieved_at 갱신. SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_submit_score(text,numeric,jsonb) from public, anon;
grant execute on function public.ts_leaderboard_submit_score(text,numeric,jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_range — 순위 범위 조회
--   p_rotation_count null 이면 현재 회차. 종료된 리더보드도 조회는 허용한다.
--   1회 최대 100건.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_range(
  p_code           text,
  p_start          int default 1,
  p_end            int default 100,
  p_rotation_count int default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  t       public.leaderboard_tables%rowtype;
  v_rot   int;
  v_srv   uuid;
  v_desc  boolean;
  v_from  int := greatest(1, coalesce(p_start, 1));
  v_to    int;
  v_cols  text[];
  v_sel   text := '';
  v_data  text := '''{}''::jsonb';
  v_col   text;
  v_out   jsonb;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_rot := coalesce(p_rotation_count, t.rotation_count);
  if v_rot < 1 or v_rot > t.rotation_count then
    raise exception 'leaderboard_rotation_not_found';
  end if;

  v_to   := least(coalesce(p_end, v_from + 99), v_from + 99);
  v_desc := (t.sort_type = 'desc');
  v_srv  := public.auth_user_server_id();

  v_cols := public.ts_leaderboard_columns_of(t.code);
  if array_length(v_cols, 1) is not null then
    v_data := 'jsonb_build_object(';
    foreach v_col in array v_cols loop
      v_sel  := v_sel || format(', s.%I', v_col);
      v_data := v_data || format('%L, r.%I,', v_col, v_col);
    end loop;
    v_data := left(v_data, length(v_data) - 1) || ')';
  end if;

  execute format($f$
    select coalesce(jsonb_agg(jsonb_build_object(
             'rank',           r.rnk,
             'account_id',     r.account_id,
             'user_id',        r.user_id,
             'display_name',   r.display_name,
             'score',          r.score,
             'rotation_count', r.rotation_count,
             'data',           %s) order by r.rnk), '[]'::jsonb)
    from (
      select s.account_id, s.user_id, s.score, s.rotation_count,
             dn.display_name %s,
             rank() over (order by (case when $4 then -s.score else s.score end) asc,
                                   s.score_achieved_at asc) as rnk
      from public.leaderboard_scores s
      left join public.display_names dn on dn.account_id = s.account_id
      where s.table_code = $1
        and s.rotation_count = $2
        and ($5 is null or s.server_id = $5)
        -- 순위·통계에서 빼는 운영 계정(2절)
        and s.account_id not in (select public.ts_stats_hidden_accounts())
    ) r
    where r.rnk between $3 and $6
  $f$, v_data, v_sel)
  into v_out
  using t.code, v_rot, v_from, v_desc,
        case when t.scope = 'server' then v_srv else null end, v_to;

  return coalesce(v_out, '[]'::jsonb);
end;
$$;

comment on function public.ts_leaderboard_range(text,int,int,int) is
  '순위 범위 조회(1회 최대 100건). p_rotation_count=null이면 현재 회차. 종료된 리더보드도 조회 가능. SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_range(text,int,int,int) from public, anon;
grant execute on function public.ts_leaderboard_range(text,int,int,int) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_player — 플레이어 순위 조회
--   p_account_id null 이면 본인. 기록이 없으면 오류가 아니라 registered=false 로 반환.
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_player(
  p_code           text,
  p_account_id     uuid default null,
  p_rotation_count int  default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  t       public.leaderboard_tables%rowtype;
  v_uid   uuid := auth.uid();
  v_acc   uuid;
  v_rot   int;
  v_srv   uuid;
  v_desc  boolean;
  s       public.leaderboard_scores%rowtype;
  v_rank  int;
  v_name  text;
  v_cols  text[];
  v_data  jsonb := '{}'::jsonb;
  v_col   text;
  v_expr  text;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_acc := coalesce(p_account_id, v_uid);
  v_rot := coalesce(p_rotation_count, t.rotation_count);
  if v_rot < 1 or v_rot > t.rotation_count then
    raise exception 'leaderboard_rotation_not_found';
  end if;

  select * into s from public.leaderboard_scores
  where table_code = t.code and rotation_count = v_rot and account_id = v_acc;

  if not found then
    return jsonb_build_object(
      'registered',     false,
      'account_id',     v_acc,
      'rotation_count', v_rot);
  end if;

  v_desc := (t.sort_type = 'desc');
  v_srv  := case when t.scope = 'server' then s.server_id else null end;

  -- 나보다 앞선 기록 수 + 1 (rank() 와 동일 의미, 인덱스 레인지 카운트)
  select count(*)::int + 1 into v_rank
  from public.leaderboard_scores x
  where x.table_code = t.code
    and x.rotation_count = v_rot
    and (v_srv is null or x.server_id = v_srv)
    and x.account_id not in (select public.ts_stats_hidden_accounts())
    and (
      (v_desc     and (x.score > s.score or (x.score = s.score and x.score_achieved_at < s.score_achieved_at)))
      or
      (not v_desc and (x.score < s.score or (x.score = s.score and x.score_achieved_at < s.score_achieved_at)))
    );

  select dn.display_name into v_name from public.display_names dn where dn.account_id = v_acc;

  v_cols := public.ts_leaderboard_columns_of(t.code);
  if array_length(v_cols, 1) is not null then
    v_expr := 'jsonb_build_object(';
    foreach v_col in array v_cols loop
      v_expr := v_expr || format('%L, x.%I,', v_col, v_col);
    end loop;
    v_expr := left(v_expr, length(v_expr) - 1) || ')';
    execute format('select %s from public.leaderboard_scores x where x.id = $1', v_expr)
      into v_data using s.id;
  end if;

  return jsonb_build_object(
    'registered',     true,
    'rank',           v_rank,
    'account_id',     s.account_id,
    'user_id',        s.user_id,
    'display_name',   v_name,
    'score',          s.score,
    'rotation_count', s.rotation_count,
    'data',           v_data);
end;
$$;

comment on function public.ts_leaderboard_player(text,uuid,int) is
  '플레이어 순위 조회. p_account_id=null이면 본인. 기록 없으면 registered=false로 성공 반환. SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_player(text,uuid,int) from public, anon;
grant execute on function public.ts_leaderboard_player(text,uuid,int) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_set_player_data — 본인 추가 데이터 수정(점수는 바꾸지 않음)
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_set_player_data(
  p_code           text,
  p_data           jsonb default null,
  p_rotation_count int   default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t      public.leaderboard_tables%rowtype;
  v_uid  uuid := auth.uid();
  v_rot  int;
  v_cols text[];
  v_key  text;
  v_set  text := '';
  v_n    int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  -- 지난 회차는 확정된 결과다. 본인 것이라도 고칠 수 없다(정정은 어드민 RPC).
  v_rot := coalesce(p_rotation_count, t.rotation_count);
  if v_rot <> t.rotation_count then
    raise exception 'leaderboard_rotation_closed';
  end if;

  if p_data is not null and jsonb_typeof(p_data) = 'object' then
    v_cols := public.ts_leaderboard_columns_of(t.code);
    for v_key in select jsonb_object_keys(p_data) loop
      if not (v_key = any(v_cols)) then
        raise exception 'leaderboard_column_not_allowed: %', v_key;
      end if;
      v_set := v_set || format(', %1$I = d.%1$I', v_key);
    end loop;
  end if;

  execute format($f$
    update public.leaderboard_scores s
    set updated_at = now() %s
    from jsonb_populate_record(null::public.leaderboard_scores, coalesce($1, '{}'::jsonb)) d
    where s.table_code = $2 and s.rotation_count = $3 and s.account_id = $4
  $f$, v_set)
  using p_data, t.code, v_rot, v_uid;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'leaderboard_score_not_found';
  end if;
end;
$$;

comment on function public.ts_leaderboard_set_player_data(text,jsonb,int) is
  '본인 등록 컬럼 수정. 점수는 바꾸지 않는다. SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_set_player_data(text,jsonb,int) from public, anon;
grant execute on function public.ts_leaderboard_set_player_data(text,jsonb,int) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_leaderboard_delete_my_score — 본인 기록 삭제
-- ---------------------------------------------------------------------------
create or replace function public.ts_leaderboard_delete_my_score(
  p_code           text,
  p_rotation_count int default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t     public.leaderboard_tables%rowtype;
  v_uid uuid := auth.uid();
  v_rot int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  -- 지난 회차는 확정된 결과다. 본인 것이라도 지울 수 없다(정정은 어드민 RPC).
  v_rot := coalesce(p_rotation_count, t.rotation_count);
  if v_rot <> t.rotation_count then
    raise exception 'leaderboard_rotation_closed';
  end if;

  delete from public.leaderboard_scores
  where table_code = t.code and rotation_count = v_rot and account_id = v_uid;
end;
$$;

comment on function public.ts_leaderboard_delete_my_score(text,int) is
  '본인 기록 삭제. 없으면 no-op. 현재 회차만. SECURITY DEFINER.';

revoke all on function public.ts_leaderboard_delete_my_score(text,int) from public, anon;
grant execute on function public.ts_leaderboard_delete_my_score(text,int) to authenticated;


-- =============================================================================
-- 회차 전환 (cron)
-- =============================================================================

create or replace function public.ts_leaderboard_rotate_due()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  r     record;
  v_cnt int := 0;
begin
  for r in
    select * from public.leaderboard_tables
    where is_active
      and rotation <> 'none'
      and next_rotation_at is not null
      and next_rotation_at <= now()
      and (ends_at is null or now() < ends_at)     -- 종료된 리더보드는 전환하지 않음
    for update
  loop
    update public.leaderboard_tables
    set rotation_count      = r.rotation_count + 1,
        rotation_started_at = now(),
        next_rotation_at    = public.ts_leaderboard_next_rotation_at(
                                r.rotation, r.rotation_period_seconds, r.rotation_anchor_at, r.rotation_tz, now()),
        updated_at          = now()
    where code = r.code;
    v_cnt := v_cnt + 1;
  end loop;

  return v_cnt;
end;
$$;

comment on function public.ts_leaderboard_rotate_due() is
  '전환 시각이 지난 리더보드의 회차를 넘긴다. 종료된 리더보드는 건너뛴다. cron 전용.';

revoke all on function public.ts_leaderboard_rotate_due() from public, anon, authenticated;

-- 전환 시각은 rotation_period_seconds 로 분 단위까지 지정할 수 있어 매분 확인한다.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ts_leaderboard_rotate_due') where exists (select 1 from cron.job where jobname = 'ts_leaderboard_rotate_due');
    perform cron.schedule('ts_leaderboard_rotate_due', '* * * * *', $cron$ select public.ts_leaderboard_rotate_due(); $cron$);
  end if;
end $$;


-- =============================================================================
-- 어드민 RPC — service_role 전용 (grant 없음)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_upsert_table — 리더보드 생성·수정
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_upsert_table(
  p_code            text,
  p_display_name    text,
  p_scope           text        default 'global',
  p_record_type     text        default 'highest',
  p_sort_type       text        default 'desc',
  p_rotation        text        default 'none',
  p_period_seconds  int         default null,
  p_anchor_at       timestamptz default null,
  p_tz              text        default null,
  p_ends_at         timestamptz default null,
  p_is_active       boolean     default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code   text := nullif(btrim(p_code), '');
  v_anchor timestamptz := coalesce(p_anchor_at, now());
  v_next   timestamptz;
  v_exists boolean;
begin
  if v_code is null then
    raise exception 'leaderboard_code_required';
  end if;
  if v_code !~ '^[a-z][a-z0-9_]*$' then
    raise exception 'leaderboard_invalid_code: % (must match ^[a-z][a-z0-9_]*$)', v_code;
  end if;

  v_next := public.ts_leaderboard_next_rotation_at(p_rotation, p_period_seconds, v_anchor, p_tz, now());

  select exists(select 1 from public.leaderboard_tables where code = v_code) into v_exists;

  insert into public.leaderboard_tables as lt
    (code, display_name, scope, record_type, sort_type, rotation, rotation_period_seconds,
     rotation_anchor_at, rotation_tz, next_rotation_at, ends_at, is_active)
  values
    (v_code, coalesce(p_display_name, ''), p_scope, p_record_type, p_sort_type, p_rotation, p_period_seconds,
     v_anchor, coalesce(nullif(btrim(p_tz), ''), public.ts_game_time_zone()), v_next, p_ends_at, coalesce(p_is_active, true))
  on conflict (code) do update set
    display_name            = excluded.display_name,
    scope                   = excluded.scope,
    record_type             = excluded.record_type,
    sort_type               = excluded.sort_type,
    rotation                = excluded.rotation,
    rotation_period_seconds = excluded.rotation_period_seconds,
    rotation_anchor_at      = excluded.rotation_anchor_at,
    rotation_tz             = excluded.rotation_tz,
    next_rotation_at        = excluded.next_rotation_at,
    ends_at                 = excluded.ends_at,
    is_active               = excluded.is_active,
    updated_at              = now();

  return jsonb_build_object('code', v_code, 'created', not v_exists);
end;
$$;

comment on function public.ts_admin_leaderboard_upsert_table(text,text,text,text,text,text,int,timestamptz,text,timestamptz,boolean) is
  '리더보드 생성·수정(어드민). 회차 수는 유지되며 다음 전환 시각만 재계산한다.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_delete_table — 리더보드 삭제(기록·컬럼 등록 cascade)
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_delete_table(p_code text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.leaderboard_tables where code = p_code;
$$;

comment on function public.ts_admin_leaderboard_delete_table(text) is
  '리더보드 삭제(어드민). 기록·컬럼 등록이 cascade로 함께 삭제된다.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_rotate — 수동 회차 전환
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_rotate(p_code text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.leaderboard_tables%rowtype;
begin
  select * into t from public.leaderboard_tables where code = p_code for update;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  update public.leaderboard_tables
  set rotation_count      = t.rotation_count + 1,
      rotation_started_at = now(),
      next_rotation_at    = public.ts_leaderboard_next_rotation_at(
                              t.rotation, t.rotation_period_seconds, t.rotation_anchor_at, t.rotation_tz, now()),
      updated_at          = now()
  where code = t.code;

  return t.rotation_count + 1;
end;
$$;

comment on function public.ts_admin_leaderboard_rotate(text) is
  '수동 회차 전환(어드민). 새 회차 번호를 반환한다.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_set_score — 운영 점수 정정
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_set_score(
  p_code           text,
  p_account_id     uuid,
  p_score          numeric,
  p_rotation_count int default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t     public.leaderboard_tables%rowtype;
  v_rot int;
  v_n   int;
begin
  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_rot := coalesce(p_rotation_count, t.rotation_count);

  update public.leaderboard_scores
  set score             = p_score,
      score_achieved_at = case when p_score is distinct from score then now() else score_achieved_at end,
      updated_at        = now()
  where table_code = t.code and rotation_count = v_rot and account_id = p_account_id;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'leaderboard_score_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_leaderboard_set_score(text,uuid,numeric,int) is
  '운영 점수 정정(어드민). 치팅 정정·보상 오지급 대응용. record_type 로직을 거치지 않고 값을 그대로 설정한다.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_set_player_data — 운영이 특정 플레이어 데이터 수정
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_set_player_data(
  p_code           text,
  p_account_id     uuid,
  p_data           jsonb default null,
  p_rotation_count int   default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t      public.leaderboard_tables%rowtype;
  v_rot  int;
  v_cols text[];
  v_key  text;
  v_set  text := '';
  v_n    int;
begin
  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_rot := coalesce(p_rotation_count, t.rotation_count);

  if p_data is not null and jsonb_typeof(p_data) = 'object' then
    v_cols := public.ts_leaderboard_columns_of(t.code);
    for v_key in select jsonb_object_keys(p_data) loop
      if not (v_key = any(v_cols)) then
        raise exception 'leaderboard_column_not_allowed: %', v_key;
      end if;
      v_set := v_set || format(', %1$I = d.%1$I', v_key);
    end loop;
  end if;

  execute format($f$
    update public.leaderboard_scores s
    set updated_at = now() %s
    from jsonb_populate_record(null::public.leaderboard_scores, coalesce($1, '{}'::jsonb)) d
    where s.table_code = $2 and s.rotation_count = $3 and s.account_id = $4
  $f$, v_set)
  using p_data, t.code, v_rot, p_account_id;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'leaderboard_score_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_leaderboard_set_player_data(text,uuid,jsonb,int) is
  '운영이 특정 플레이어의 등록 컬럼을 수정(어드민).';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_delete_score — 운영이 플레이어 기록 삭제
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_delete_score(
  p_code           text,
  p_account_id     uuid,
  p_rotation_count int default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t     public.leaderboard_tables%rowtype;
  v_rot int;
begin
  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_rot := coalesce(p_rotation_count, t.rotation_count);

  delete from public.leaderboard_scores
  where table_code = t.code and rotation_count = v_rot and account_id = p_account_id;
end;
$$;

comment on function public.ts_admin_leaderboard_delete_score(text,uuid,int) is
  '운영이 플레이어 기록 삭제(어드민). 없으면 no-op.';


-- =============================================================================
-- 플레이어 데이터 컬럼 관리 — service_role 전용
--   04_user_data.sql 의 admin_add_user_data_column 구조화 인자판과 동일한 방식.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_add_column — leaderboard_scores 에 물리 컬럼 추가
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_add_column(
  p_colname     text,
  p_coltype     text,
  p_nullable    boolean default true,
  p_default_sql text    default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'   -- DDL은 ACCESS EXCLUSIVE 락. 오래 잡히면 게임 전체가 멈추므로 빨리 포기한다.
as $$
declare
  colname        text := nullif(btrim(p_colname), '');
  coltype        text := nullif(btrim(p_coltype), '');
  default_sql    text := nullif(btrim(p_default_sql), '');
  notnull_sql    text;
  default_clause text;
  v_reserved     text[] := array['id','table_code','rotation_count','account_id','user_id','server_id',
                                 'score','score_achieved_at','first_recorded_at',
                                 'score_count','updated_at'];
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if coltype is null then
    raise exception 'Column type is required';
  end if;
  if colname !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
    raise exception 'Invalid column name: %', colname;
  end if;
  if colname = any(v_reserved) then
    raise exception 'Reserved column name: %', colname;
  end if;
  if not public.ts_schema_type_ok(coltype) then
    raise exception 'Invalid column type: %', coltype;
  end if;
  if not public.ts_schema_default_ok(default_sql) then
    raise exception 'Invalid default: %', default_sql;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'leaderboard_scores' and column_name = colname
  ) then
    raise exception 'Column already exists: %', colname;
  end if;

  notnull_sql    := case when coalesce(p_nullable, true) then '' else 'not null' end;
  default_clause := case when default_sql is null then '' else 'default ' || default_sql end;

  execute format('alter table public.leaderboard_scores add column %I %s %s %s',
                 colname, coltype, notnull_sql, default_clause);
end;
$$;

comment on function public.ts_admin_leaderboard_add_column(text,text,boolean,text) is
  'leaderboard_scores 에 플레이어 데이터 컬럼 추가(어드민). 예약 컬럼 거부, 이미 있으면 오류.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_update_column — NOT NULL / DEFAULT 변경
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_update_column(
  p_colname     text,
  p_nullable    boolean,
  p_default_sql text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'   -- DDL은 ACCESS EXCLUSIVE 락. 오래 잡히면 게임 전체가 멈추므로 빨리 포기한다.
as $$
declare
  colname     text := nullif(btrim(p_colname), '');
  default_sql text := nullif(btrim(p_default_sql), '');
  v_reserved  text[] := array['id','table_code','rotation_count','account_id','user_id','server_id',
                              'score','score_achieved_at','first_recorded_at',
                              'score_count','updated_at'];
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if colname !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
    raise exception 'Invalid column name: %', colname;
  end if;
  if colname = any(v_reserved) then
    raise exception 'Reserved column name: %', colname;
  end if;
  if not public.ts_schema_default_ok(default_sql) then
    raise exception 'Invalid default: %', default_sql;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'leaderboard_scores' and column_name = colname
  ) then
    raise exception 'Column does not exist: %', colname;
  end if;

  if p_nullable then
    execute format('alter table public.leaderboard_scores alter column %I drop not null', colname);
  else
    execute format('alter table public.leaderboard_scores alter column %I set not null', colname);
  end if;

  if default_sql is null then
    execute format('alter table public.leaderboard_scores alter column %I drop default', colname);
  else
    execute format('alter table public.leaderboard_scores alter column %I set default %s', colname, default_sql);
  end if;
end;
$$;

comment on function public.ts_admin_leaderboard_update_column(text,boolean,text) is
  'leaderboard_scores 컬럼의 NOT NULL/DEFAULT 변경(어드민). 예약 컬럼 거부.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_drop_column — 물리 컬럼 삭제
--   어떤 리더보드에도 등록돼 있지 않을 때만 허용한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_drop_column(p_colname text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '3s'   -- DDL은 ACCESS EXCLUSIVE 락. 오래 잡히면 게임 전체가 멈추므로 빨리 포기한다.
as $$
declare
  colname    text := nullif(btrim(p_colname), '');
  v_used     text;
  v_reserved text[] := array['id','table_code','rotation_count','account_id','user_id','server_id',
                             'score','score_achieved_at','first_recorded_at',
                             'score_count','updated_at'];
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if colname !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
    raise exception 'Invalid column name: %', colname;
  end if;
  if colname = any(v_reserved) then
    raise exception 'Reserved column name: %', colname;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'leaderboard_scores' and column_name = colname
  ) then
    raise exception 'Column does not exist: %', colname;
  end if;

  select string_agg(table_code, ', ' order by table_code) into v_used
  from public.leaderboard_table_columns where column_name = colname;

  if v_used is not null then
    raise exception 'Column is still attached to leaderboard(s): %', v_used;
  end if;

  execute format('alter table public.leaderboard_scores drop column %I', colname);
end;
$$;

comment on function public.ts_admin_leaderboard_drop_column(text) is
  'leaderboard_scores 컬럼 삭제(어드민). 리더보드에 등록돼 있으면 거부한다.';

-- ---------------------------------------------------------------------------
-- ts_admin_leaderboard_attach_column / detach_column — 리더보드에 컬럼 등록·해제
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_leaderboard_attach_column(
  p_code       text,
  p_colname    text,
  p_sort_order int default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  colname text := nullif(btrim(p_colname), '');
begin
  if colname is null then
    raise exception 'Column name is required';
  end if;
  if not exists (select 1 from public.leaderboard_tables where code = p_code) then
    raise exception 'leaderboard_table_not_found';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'leaderboard_scores' and column_name = colname
  ) then
    raise exception 'Column does not exist: %', colname;
  end if;

  insert into public.leaderboard_table_columns (table_code, column_name, sort_order)
  values (p_code, colname, coalesce(p_sort_order, 0))
  on conflict (table_code, column_name) do update set sort_order = excluded.sort_order;
end;
$$;

comment on function public.ts_admin_leaderboard_attach_column(text,text,int) is
  '리더보드에 플레이어 데이터 컬럼 등록(어드민).';

create or replace function public.ts_admin_leaderboard_detach_column(
  p_code    text,
  p_colname text
)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.leaderboard_table_columns
  where table_code = p_code and column_name = btrim(p_colname);
$$;

comment on function public.ts_admin_leaderboard_detach_column(text,text) is
  '리더보드에서 플레이어 데이터 컬럼 등록 해제(어드민). 물리 컬럼은 남는다.';

-- ---------------------------------------------------------------------------
-- 어드민 조회 — TrueBase.Admin(Retool 대체 도구) 전용. information_schema는
-- PostgREST에 노출되지 않고, 순위·통계는 동적 컬럼 계산이 필요해 RPC로 감싼다.
-- ---------------------------------------------------------------------------

create or replace function public.ts_admin_list_leaderboards()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.code), '[]'::jsonb)
  from (
    select
      lt.code, lt.display_name, lt.scope, lt.record_type, lt.sort_type, lt.rotation,
      lt.rotation_period_seconds, lt.rotation_anchor_at, lt.rotation_tz, lt.rotation_count,
      lt.next_rotation_at, lt.ends_at, lt.is_active,
      (lt.ends_at is not null and now() >= lt.ends_at) as is_ended,
      coalesce((
        select count(*) from public.leaderboard_scores s
        where s.table_code = lt.code and s.rotation_count = lt.rotation_count
      ), 0) as current_entries,
      coalesce((
        select string_agg(c.column_name, ',' order by c.sort_order)
        from public.leaderboard_table_columns c where c.table_code = lt.code
      ), '') as columns
    from public.leaderboard_tables lt
  ) t;
$$;

create or replace function public.ts_admin_leaderboard_columns(p_code text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'all', coalesce((
      select jsonb_agg(jsonb_build_object(
        'column_name', c.column_name, 'data_type', c.data_type,
        'is_nullable', c.is_nullable, 'column_default', c.column_default
      ) order by c.column_name)
      from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'leaderboard_scores'
        and c.column_name not in (
          'id','table_code','rotation_count','account_id','user_id','server_id',
          'score','score_achieved_at','first_recorded_at','score_count','updated_at')
    ), '[]'::jsonb),
    'attached', coalesce((
      select jsonb_agg(jsonb_build_object('column_name', lc.column_name, 'sort_order', lc.sort_order) order by lc.sort_order)
      from public.leaderboard_table_columns lc
      where lc.table_code = p_code
    ), '[]'::jsonb)
  );
$$;

-- p_sort 'achieved' 면 점수 달성 시각 순(p_asc 오래된 순), 그 밖은 순위 순.
drop function if exists public.ts_admin_leaderboard_scores(text,int,uuid,text,int,int);
create or replace function public.ts_admin_leaderboard_scores(
  p_code           text,
  p_rotation_count int     default null,
  p_server_id      uuid    default null,
  p_search         text    default null,
  p_page           int     default 1,
  p_page_size      int     default 20,
  p_sort           text    default null,
  p_asc            boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t         public.leaderboard_tables%rowtype;
  v_rot     int;
  v_max_rot int;
  v_desc    boolean;
  v_search  text := nullif(btrim(coalesce(p_search, '')), '');
  v_page    int  := greatest(1, coalesce(p_page, 1));
  v_size    int  := least(100, greatest(1, coalesce(p_page_size, 20)));
  v_cols    text[];
  v_data    text := '''{}''::jsonb';
  v_col     text;
  v_rows    jsonb;
begin
  select * into t from public.leaderboard_tables where code = p_code;
  if not found then
    raise exception 'leaderboard_table_not_found';
  end if;

  v_rot  := coalesce(p_rotation_count, t.rotation_count);
  v_desc := (t.sort_type = 'desc');
  select max(rotation_count) into v_max_rot from public.leaderboard_scores where table_code = t.code;

  v_cols := public.ts_leaderboard_columns_of(t.code);
  if array_length(v_cols, 1) is not null then
    v_data := 'jsonb_build_object(';
    foreach v_col in array v_cols loop
      v_data := v_data || format('%L, s.%I,', v_col, v_col);
    end loop;
    v_data := left(v_data, length(v_data) - 1) || ')';
  end if;

  execute format($f$
    with ranked as (
      select s.account_id, s.user_id, s.score, s.score_achieved_at, s.score_count, gs.server_code,
             dn.display_name, %s as data,
             -- 순위에서 빼는 운영 계정(2절)은 보이되 순위 없이(hidden) — 나머지 순위는 게임 화면과 같다.
             (s.account_id in (select public.ts_stats_hidden_accounts())) as hidden,
             rank() over (partition by (s.account_id in (select public.ts_stats_hidden_accounts()))
                          order by (case when $6 then -s.score else s.score end) asc, s.score_achieved_at asc) as rnk
      from public.leaderboard_scores s
      left join public.display_names dn on dn.account_id = s.account_id
      left join public.game_servers gs on gs.id = s.server_id
      where s.table_code = $1
        and s.rotation_count = $2
        and ($3 is null or s.server_id = $3)
        and ($4 is null or dn.display_name ilike '%%' || $4 || '%%' or s.account_id::text ilike '%%' || $4 || '%%')
    )
    select jsonb_build_object(
      'total', (select count(*) from ranked),
      'rows', coalesce((
        select jsonb_agg(
          (jsonb_build_object(
            'rank', case when r.hidden then null else r.rnk end, 'hidden', r.hidden,
            'account_id', r.account_id, 'user_id', r.user_id,
            'display_name', r.display_name, 'score', r.score,
            'score_achieved_at', r.score_achieved_at, 'score_count', r.score_count,
            'server_code', r.server_code
          ) || r.data)
          order by case when $8 and $9 then r.score_achieved_at end asc,
                   case when $8 and not $9 then r.score_achieved_at end desc,
                   r.hidden, r.rnk, r.account_id)
        from (select * from ranked
              order by case when $8 and $9 then score_achieved_at end asc,
                       case when $8 and not $9 then score_achieved_at end desc,
                       hidden, rnk, account_id
              limit $5 offset (($7 - 1) * $5)) r
      ), '[]'::jsonb)
    )
  $f$, v_data)
  into v_rows
  using t.code, v_rot, p_server_id, v_search, v_size, v_desc, v_page,
        coalesce(p_sort = 'achieved', false), coalesce(p_asc, false);

  return v_rows || jsonb_build_object(
    'pageSize', v_size, 'rotationCount', v_rot, 'maxRotation', v_max_rot,
    'scope', t.scope, 'dataColumns', to_jsonb(v_cols));
end;
$$;

comment on function public.ts_admin_list_leaderboards() is '리더보드 정의 전체 목록(운영용, 종료·비활성 포함). service_role 전용.';
comment on function public.ts_admin_leaderboard_columns(text) is '리더보드 플레이어 데이터 필드 전체 카탈로그 + 이 리더보드에 등록된 것. service_role 전용.';
comment on function public.ts_admin_leaderboard_scores(text,int,uuid,text,int,int,text,boolean) is '리더보드 순위·기록 검색(운영용, 종료된 리더보드도 조회 가능). service_role 전용.';

-- =============================================================================
-- 어드민·cron RPC 권한 — 클라이언트에 열지 않는다
-- =============================================================================
revoke all on function public.ts_leaderboard_next_rotation_at(text,int,timestamptz,text,timestamptz) from public, anon, authenticated;
revoke all on function public.ts_leaderboard_columns_of(text) from public, anon, authenticated;
revoke all on function public.ts_leaderboard_rotate_due() from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_upsert_table(text,text,text,text,text,text,int,timestamptz,text,timestamptz,boolean) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_delete_table(text) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_rotate(text) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_set_score(text,uuid,numeric,int) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_set_player_data(text,uuid,jsonb,int) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_delete_score(text,uuid,int) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_add_column(text,text,boolean,text) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_update_column(text,boolean,text) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_drop_column(text) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_attach_column(text,text,int) from public, anon, authenticated;
revoke all on function public.ts_admin_leaderboard_detach_column(text,text) from public, anon, authenticated;
revoke all on function public.ts_admin_list_leaderboards() from public, anon, authenticated;
grant execute on function public.ts_admin_list_leaderboards() to service_role;
revoke all on function public.ts_admin_leaderboard_columns(text) from public, anon, authenticated;
grant execute on function public.ts_admin_leaderboard_columns(text) to service_role;
revoke all on function public.ts_admin_leaderboard_scores(text,int,uuid,text,int,int,text,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_leaderboard_scores(text,int,uuid,text,int,int,text,boolean) to service_role;

notify pgrst, 'reload schema';


-- #############################################################################
-- 16. 운영자 스키마 변경 버전관리
-- #############################################################################

-- =============================================================================
-- 17_admin_schema_versions.sql — 운영자 스키마 변경 버전관리(스테이징 → 게시 → 롤백)
--
-- 운영자가 Retool에서 하는 라이브 스키마 작업(리더보드 필드·테이블, user_data 필드,
-- RemoteConfig 키)을 즉시 적용하지 않고 draft로 쌓아뒀다가, "게시" 한 번으로
-- 한 트랜잭션에서 원자 적용한다. 각 게시가 하나의 버전이 되고 이전 버전으로 롤백한다.
--
-- 게시/롤백은 기존 admin DDL RPC(ts_admin_leaderboard_*_column, admin_*_user_data_column 등)를
-- 그대로 호출한다. 그 함수들은 SECURITY DEFINER라 이 함수의 트랜잭션을 공유하므로, 배치 중
-- 하나라도 raise 하면 트랜잭션 전체가 롤백되어 라이브 스키마가 어중간하게 남지 않는다.
--
-- 전부 service_role 전용(클라이언트 grant 없음). 선행: 16_leaderboard.sql, 04_user_data.sql, 08_remote_config.sql.
--
-- params 규약 (Retool 백엔드가 이 형태로 stage 한다):
--   leaderboard_field / user_data_field
--     add    : {colname, coltype, nullable, default_sql}
--     update : {colname, nullable, default_sql}
--     drop   : {colname}
--   user_data_field 전용
--     add·update 의 field_type : 리스트·딕셔너리 타입(AutoDict<K, V> 등, 4절 ts_schema_field_type_norm).
--                                update 에 이 키가 없으면 타입은 그대로, null 이면 지운다
--     add 의 description        : 필드 설명(4절 ts_admin_user_data_set_description). 있는 필드의 설명은 그 함수로 바로 바꾼다

--   leaderboard_field 전용
--     attach : {code, colname, sort_order}
--     detach : {code, colname}
--   leaderboard_table
--     create/update : {code, display_name, scope, record_type, sort_type, rotation,
--                      period_seconds, anchor_at, tz, ends_at, is_active}
--     delete : {code}
--   remote_config (행 단위 — Retool 이 최종 value_json 을 계산해 넘긴다)
--     add/update : {key, value_json, enabled, requires_auth, description}
--     delete : {key}
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 테이블
-- ---------------------------------------------------------------------------
create table if not exists public.ts_schema_draft (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  operator    text,
  feature     text not null,   -- leaderboard_field | leaderboard_table | user_data_field | remote_config
  action      text not null,   -- add | update | drop | attach | detach | create | delete
  object_name text not null,   -- 컬럼명 / 리더보드 code / config key
  params      jsonb not null default '{}'::jsonb,
  sort_order  int  not null default 0,
  status      text not null default 'pending'   -- pending | discarded
);

comment on table public.ts_schema_draft is
  '게시 대기 중인 운영자 스키마 변경(라이브 미반영). 게시 성공 시 비운다.';

create table if not exists public.ts_schema_version (
  id           bigint generated always as identity primary key,
  published_at timestamptz not null default now(),
  operator     text,
  label        text,
  ops          jsonb not null default '[]'::jsonb,  -- [{feature,action,object_name,params,before_state,reversible}]
  reversible   boolean not null default true,       -- 배치 전체가 되돌릴 수 있는지(파괴적 op 하나라도 있으면 false)
  status       text not null default 'published',   -- published | reverted
  reverted_at  timestamptz,
  reverted_by  text
);

comment on table public.ts_schema_version is
  '스키마 변경 게시 이력(버전). ops에 적용된 배치와 op별 before_state를 담아 롤백에 쓴다.';

alter table public.ts_schema_draft   enable row level security;
alter table public.ts_schema_version enable row level security;
-- 클라이언트 정책 0개. service_role(Retool/대시보드)만 접근한다.

-- ---------------------------------------------------------------------------
-- ts_admin_schema_stage — 변경을 draft에 담는다(라이브 무영향)
--   상세 검증은 게시 시 실제 admin RPC가 최종 게이트로 수행한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_schema_stage(
  p_feature     text,
  p_action      text,
  p_object_name text,
  p_params      jsonb default '{}'::jsonb,
  p_operator    text  default null
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id   bigint;
  v_sort int;
  v_desc text;
begin
  if p_feature not in ('leaderboard_field','leaderboard_table','user_data_field','remote_config') then
    raise exception 'schema_stage_invalid_feature: %', p_feature;
  end if;
  if p_action not in ('add','update','drop','attach','detach','create','delete') then
    raise exception 'schema_stage_invalid_action: %', p_action;
  end if;
  if coalesce(btrim(p_object_name), '') = '' then
    raise exception 'schema_stage_object_required';
  end if;

  -- 중복 방지 — 같은 변경(feature+action+object+params)이 이미 대기 중이면 그 id 재사용.
  -- 모달에서 같은 버튼을 두 번 눌러도 draft에 한 번만 담긴다.
  select id into v_id
  from public.ts_schema_draft
  where status = 'pending'
    and feature = p_feature and action = p_action and object_name = p_object_name
    and params = coalesce(p_params, '{}'::jsonb)
  limit 1;
  if v_id is not null then
    return v_id;
  end if;

  -- 이미 있는 코드로 "만들기"를 받으면 게시 때 기존 리더보드 설정을 덮어쓴다. 삭제 대기 중인 코드만 다시 만들 수 있다.
  if p_feature = 'leaderboard_table' and p_action = 'create' then
    if exists (select 1 from public.ts_schema_draft
                where status = 'pending' and feature = 'leaderboard_table'
                  and action in ('create','update') and object_name = p_object_name)
       or (exists (select 1 from public.leaderboard_tables where code = p_object_name)
           and not exists (select 1 from public.ts_schema_draft
                            where status = 'pending' and feature = 'leaderboard_table'
                              and action = 'delete' and object_name = p_object_name)) then
      raise exception 'leaderboard_code_exists: %', p_object_name;
    end if;
  end if;

  -- 게시는 object_name 이 아니라 params 의 칸 이름·종류·기본값으로 DDL 을 만든다. 담을 때 둘을 묶고 값을 걸러 둔다
  -- (게시 함수에도 같은 검사가 있지만, 여기서 막아야 대기 목록에 못 들어가 다른 변경의 게시를 막지 않는다).
  if p_feature in ('leaderboard_field', 'user_data_field') and p_params ? 'colname'
     and p_params->>'colname' is distinct from p_object_name then
    raise exception 'field_name_mismatch: %', p_object_name;
  end if;
  if p_feature in ('leaderboard_field', 'user_data_field') and p_action in ('add', 'update') then
    if p_action = 'add' and not public.ts_schema_type_ok(p_params->>'coltype') then
      raise exception 'field_type_invalid: %', p_params->>'coltype';
    end if;
    if not public.ts_schema_default_ok(p_params->>'default_sql') then
      raise exception 'field_default_invalid: %', p_params->>'default_sql';
    end if;
  end if;
  if p_feature = 'user_data_field' and p_action in ('add', 'update')
     and nullif(btrim(coalesce(p_params->>'field_type', '')), '') is not null then
    if public.ts_schema_field_type_norm(p_params->>'field_type') is null then
      raise exception 'field_collection_type_invalid: %', p_params->>'field_type';
    end if;
    -- 게시 때 admin_set_user_data_field_type 이 jsonb 칸만 받는다. 담을 때 걸러야 함께 대기 중인 다른 변경의 게시를 막지 않는다.
    if (p_action = 'add' and lower(btrim(coalesce(p_params->>'coltype', ''))) <> 'jsonb')
       or (p_action = 'update' and not exists (
             select 1 from pg_attribute a
              where a.attrelid = 'public.user_data'::regclass and a.attname = p_object_name
                and a.attnum > 0 and not a.attisdropped and a.atttypid = 'jsonb'::regtype)
           and not exists (
             select 1 from public.ts_schema_draft
              where status = 'pending' and feature = 'user_data_field' and action = 'add'
                and object_name = p_object_name and lower(btrim(coalesce(params->>'coltype', ''))) = 'jsonb')) then
      raise exception 'field_collection_type_needs_json: %', p_object_name;
    end if;
  end if;
  if p_feature = 'user_data_field' and p_action = 'add' then
    v_desc := nullif(btrim(coalesce(p_params->>'description', '')), '');
    if v_desc is not null and (char_length(v_desc) > 200 or v_desc ~ ('[' || chr(13) || chr(10) || chr(133) || chr(8232) || chr(8233) || ']') or v_desc like '@type %') then
      raise exception 'field_description_invalid: %', p_object_name;
    end if;
  end if;

  -- 필드 추가는 게시 때 같은 이름의 칸이 있으면 실패하고, 그러면 함께 대기 중인 다른 변경까지 게시가 막힌다.
  -- 게시 때 검사(admin_add_user_data_column·ts_admin_leaderboard_add_column)와 같은 기준으로 담을 때 거절한다.
  if p_action = 'add' and p_feature in ('leaderboard_field', 'user_data_field') then
    if p_object_name !~ '^[A-Za-z_][A-Za-z0-9_]*$' then
      raise exception 'field_name_invalid: %', p_object_name;
    end if;
    if p_object_name = any (case p_feature
         when 'leaderboard_field' then array['id','table_code','rotation_count','account_id','user_id','server_id',
                                             'score','score_achieved_at','first_recorded_at','score_count','updated_at']
         else array['id','user_id','account_id','server_id','updated_at'] end) then
      raise exception 'field_name_reserved: %', p_object_name;
    end if;
    if exists (select 1 from public.ts_schema_draft
                where status = 'pending' and feature = p_feature and action = 'add' and object_name = p_object_name)
       or (exists (select 1 from information_schema.columns
                    where table_schema = 'public'
                      and table_name = case p_feature when 'leaderboard_field' then 'leaderboard_scores' else 'user_data' end
                      and column_name = p_object_name)
           and not exists (select 1 from public.ts_schema_draft
                            where status = 'pending' and feature = p_feature
                              and action = 'drop' and object_name = p_object_name)) then
      raise exception 'field_name_exists: %', p_object_name;
    end if;
  end if;

  -- 같은 필드의 수정이 이미 대기 중이면 한 줄로 합친다 — 게시는 차례로 적용하므로 뒤 값이 앞 값을 덮는 것과 결과가 같고,
  -- 대기 목록에 같은 필드가 두 번 뜨지 않는다.
  if p_action = 'update' and p_feature in ('user_data_field', 'leaderboard_field') then
    select id into v_id
      from public.ts_schema_draft
     where status = 'pending' and feature = p_feature and action = 'update' and object_name = p_object_name
     order by sort_order desc, id desc
     limit 1
     for update;
    if v_id is not null then
      update public.ts_schema_draft
         set params = params || coalesce(p_params, '{}'::jsonb),
             operator = coalesce(p_operator, operator),
             created_at = now()
       where id = v_id;
      return v_id;
    end if;
  end if;

  select coalesce(max(sort_order), 0) + 1 into v_sort
  from public.ts_schema_draft where status = 'pending';

  insert into public.ts_schema_draft (operator, feature, action, object_name, params, sort_order)
  values (p_operator, p_feature, p_action, p_object_name, coalesce(p_params, '{}'::jsonb), v_sort)
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.ts_admin_schema_stage(text,text,text,jsonb,text) is
  '운영자 스키마 변경을 draft에 적재(라이브 미반영). 게시 전까지 대기.';

-- ---------------------------------------------------------------------------
-- 내부: 컬럼 현재 상태 스냅샷(update/drop 롤백용)
-- ---------------------------------------------------------------------------
create or replace function public.ts_schema_col_snapshot(p_table text, p_column text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'is_nullable',    c.is_nullable,
           'column_default', c.column_default,
           'data_type',      c.data_type,
           'field_type',     case when p_table = 'user_data' then public.ts_user_data_field_type(p_column) end)
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = p_table and c.column_name = p_column;
$$;

-- ---------------------------------------------------------------------------
-- ts_admin_schema_publish — draft 전체를 한 트랜잭션에서 원자 적용
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_schema_publish(
  p_operator text default null,
  p_label    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d            record;
  v_key        text;
  v_before     jsonb;
  v_op_rev     boolean;
  v_ops        jsonb := '[]'::jsonb;
  v_all_rev    boolean := true;
  v_version_id bigint;
  v_count      int := 0;
begin
  for d in
    select * from public.ts_schema_draft
    where status = 'pending'
    order by sort_order, id
    for update
  loop
    v_key := d.feature || '.' || d.action;
    v_before := null;
    v_op_rev := true;

    -- ── 리더보드 필드 ─────────────────────────────────────────────────
    if v_key = 'leaderboard_field.add' then
      perform public.ts_admin_leaderboard_add_column(
        d.params->>'colname', d.params->>'coltype',
        coalesce((d.params->>'nullable')::boolean, true), d.params->>'default_sql');

    elsif v_key = 'leaderboard_field.update' then
      v_before := public.ts_schema_col_snapshot('leaderboard_scores', d.params->>'colname');
      perform public.ts_admin_leaderboard_update_column(
        d.params->>'colname',
        coalesce((d.params->>'nullable')::boolean, true), d.params->>'default_sql');

    elsif v_key = 'leaderboard_field.drop' then
      v_before := public.ts_schema_col_snapshot('leaderboard_scores', d.params->>'colname');
      v_op_rev := false;
      perform public.ts_admin_leaderboard_drop_column(d.params->>'colname');

    elsif v_key = 'leaderboard_field.attach' then
      select jsonb_build_object('existed', true, 'sort_order', sort_order) into v_before
      from public.leaderboard_table_columns
      where table_code = d.params->>'code' and column_name = d.params->>'colname';
      perform public.ts_admin_leaderboard_attach_column(
        d.params->>'code', d.params->>'colname', coalesce((d.params->>'sort_order')::int, 0));

    elsif v_key = 'leaderboard_field.detach' then
      select jsonb_build_object('existed', true, 'sort_order', sort_order) into v_before
      from public.leaderboard_table_columns
      where table_code = d.params->>'code' and column_name = d.params->>'colname';
      perform public.ts_admin_leaderboard_detach_column(d.params->>'code', d.params->>'colname');

    -- ── user_data 필드 ───────────────────────────────────────────────
    elsif v_key = 'user_data_field.add' then
      perform public.admin_add_user_data_column(
        d.params->>'colname', d.params->>'coltype',
        coalesce((d.params->>'nullable')::boolean, true), d.params->>'default_sql');
      if nullif(btrim(coalesce(d.params->>'field_type', '')), '') is not null then
        perform public.admin_set_user_data_field_type(d.params->>'colname', d.params->>'field_type');
      end if;
      if nullif(btrim(coalesce(d.params->>'description', '')), '') is not null then
        perform public.ts_admin_user_data_set_description(d.params->>'colname', d.params->>'description');
      end if;

    elsif v_key = 'user_data_field.update' then
      v_before := public.ts_schema_col_snapshot('user_data', d.params->>'colname');
      perform public.admin_update_user_data_column(
        d.params->>'colname',
        coalesce((d.params->>'nullable')::boolean, true), d.params->>'default_sql');
      if d.params ? 'field_type' then
        perform public.admin_set_user_data_field_type(d.params->>'colname', d.params->>'field_type');
      end if;

    elsif v_key = 'user_data_field.drop' then
      v_before := public.ts_schema_col_snapshot('user_data', d.params->>'colname');
      v_op_rev := false;
      perform public.admin_drop_user_data_column(d.params->>'colname');

    -- ── 리더보드 테이블(정의) ────────────────────────────────────────
    elsif v_key = 'leaderboard_table.create' then
      -- 대기 중에 다른 경로로 같은 코드가 생겼을 수 있다. 같은 묶음의 삭제는 정렬상 먼저 돌아 이미 지워져 있다.
      if exists (select 1 from public.leaderboard_tables where code = d.params->>'code') then
        raise exception 'leaderboard_code_exists: %', d.params->>'code';
      end if;
      perform public.ts_admin_leaderboard_upsert_table(
        d.params->>'code', d.params->>'display_name',
        coalesce(d.params->>'scope','global'), coalesce(d.params->>'record_type','highest'),
        coalesce(d.params->>'sort_type','desc'), coalesce(d.params->>'rotation','none'),
        (d.params->>'period_seconds')::int, (d.params->>'anchor_at')::timestamptz,
        coalesce(d.params->>'tz', public.ts_game_time_zone()), (d.params->>'ends_at')::timestamptz,
        coalesce((d.params->>'is_active')::boolean, true));

    elsif v_key = 'leaderboard_table.update' then
      select to_jsonb(t) into v_before from public.leaderboard_tables t where code = d.params->>'code';
      perform public.ts_admin_leaderboard_upsert_table(
        d.params->>'code', d.params->>'display_name',
        coalesce(d.params->>'scope','global'), coalesce(d.params->>'record_type','highest'),
        coalesce(d.params->>'sort_type','desc'), coalesce(d.params->>'rotation','none'),
        (d.params->>'period_seconds')::int, (d.params->>'anchor_at')::timestamptz,
        -- 고칠 때 시간대를 안 보냈으면 그 리더보드의 시간대를 지킨다 — 게임 시간대로 바뀌면 회차 경계가 옮겨 간다.
        coalesce(d.params->>'tz', v_before->>'rotation_tz', public.ts_game_time_zone()), (d.params->>'ends_at')::timestamptz,
        coalesce((d.params->>'is_active')::boolean, true));

    elsif v_key = 'leaderboard_table.delete' then
      select to_jsonb(t) into v_before from public.leaderboard_tables t where code = d.params->>'code';
      v_op_rev := false;  -- cascade 로 회차 기록 소실
      perform public.ts_admin_leaderboard_delete_table(d.params->>'code');

    -- ── RemoteConfig (행 단위) ───────────────────────────────────────
    elsif v_key = 'remote_config.add' then
      insert into public.remote_config (key, value_json, enabled, requires_auth, description)
      values (d.params->>'key', coalesce(d.params->'value_json','{}'::jsonb),
              coalesce((d.params->>'enabled')::boolean, true),
              coalesce((d.params->>'requires_auth')::boolean, false),
              d.params->>'description')
      on conflict (key) do update set
        value_json = excluded.value_json, enabled = excluded.enabled,
        requires_auth = excluded.requires_auth,
        updated_at = now(), version = public.remote_config.version + 1;

    elsif v_key = 'remote_config.update' then
      select to_jsonb(rc) into v_before from public.remote_config rc where key = d.params->>'key';
      insert into public.remote_config (key, value_json, enabled, requires_auth, description)
      values (d.params->>'key', coalesce(d.params->'value_json','{}'::jsonb),
              coalesce((d.params->>'enabled')::boolean, true),
              coalesce((d.params->>'requires_auth')::boolean, false),
              d.params->>'description')
      on conflict (key) do update set
        value_json = excluded.value_json, enabled = excluded.enabled,
        requires_auth = excluded.requires_auth,
        updated_at = now(), version = public.remote_config.version + 1;

    elsif v_key = 'remote_config.delete' then
      select to_jsonb(rc) into v_before from public.remote_config rc where key = d.params->>'key';
      delete from public.remote_config where key = d.params->>'key';

    else
      raise exception 'schema_feature_not_implemented: %', v_key;
    end if;

    v_ops := v_ops || jsonb_build_object(
      'feature',     d.feature,
      'action',      d.action,
      'object_name', d.object_name,
      'params',      d.params,
      'before_state', v_before,
      'reversible',  v_op_rev);
    if not v_op_rev then v_all_rev := false; end if;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    raise exception 'schema_draft_empty';
  end if;

  insert into public.ts_schema_version (operator, label, ops, reversible)
  values (p_operator, p_label, v_ops, v_all_rev)
  returning id into v_version_id;

  delete from public.ts_schema_draft where status = 'pending';

  return jsonb_build_object('version_id', v_version_id, 'op_count', v_count, 'reversible', v_all_rev);
end;
$$;

comment on function public.ts_admin_schema_publish(text,text) is
  'draft 전체를 한 트랜잭션에서 원자 적용하고 버전 1건을 기록한다. 하나라도 실패하면 전체 롤백.';

-- ---------------------------------------------------------------------------
-- ts_admin_schema_revert — 특정 버전의 ops를 역순으로 되돌린다
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_schema_revert(
  p_version_id bigint,
  p_operator   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v        public.ts_schema_version%rowtype;
  op       jsonb;
  v_key    text;
  v_params jsonb;
  v_before jsonb;
  i        int;
begin
  select * into v from public.ts_schema_version where id = p_version_id for update;
  if not found then
    raise exception 'schema_version_not_found';
  end if;
  if v.status = 'reverted' then
    raise exception 'schema_version_already_reverted';
  end if;
  if not v.reversible then
    raise exception 'schema_version_not_reversible';  -- 파괴적 op 포함
  end if;

  -- 역순으로 역연산
  for i in reverse jsonb_array_length(v.ops) - 1 .. 0 loop
    op       := v.ops -> i;
    v_key    := (op->>'feature') || '.' || (op->>'action');
    v_params := op->'params';
    v_before := op->'before_state';

    -- 리더보드 필드
    if v_key = 'leaderboard_field.add' then
      perform public.ts_admin_leaderboard_drop_column(v_params->>'colname');
    elsif v_key = 'leaderboard_field.update' then
      perform public.ts_admin_leaderboard_update_column(
        v_params->>'colname', coalesce((v_before->>'is_nullable') = 'YES', true), v_before->>'column_default');
    elsif v_key = 'leaderboard_field.attach' then
      if coalesce((v_before->>'existed')::boolean, false) then
        perform public.ts_admin_leaderboard_attach_column(
          v_params->>'code', v_params->>'colname', coalesce((v_before->>'sort_order')::int, 0));
      else
        perform public.ts_admin_leaderboard_detach_column(v_params->>'code', v_params->>'colname');
      end if;
    elsif v_key = 'leaderboard_field.detach' then
      perform public.ts_admin_leaderboard_attach_column(
        v_params->>'code', v_params->>'colname', coalesce((v_before->>'sort_order')::int, 0));

    -- user_data 필드
    elsif v_key = 'user_data_field.add' then
      perform public.admin_drop_user_data_column(v_params->>'colname');
    elsif v_key = 'user_data_field.update' then
      perform public.admin_update_user_data_column(
        v_params->>'colname', coalesce((v_before->>'is_nullable') = 'YES', true), v_before->>'column_default');
      if v_params ? 'field_type' then
        perform public.admin_set_user_data_field_type(v_params->>'colname', v_before->>'field_type');
      end if;

    -- 리더보드 테이블
    elsif v_key = 'leaderboard_table.create' then
      perform public.ts_admin_leaderboard_delete_table(v_params->>'code');
    elsif v_key = 'leaderboard_table.update' then
      perform public.ts_admin_leaderboard_upsert_table(
        v_before->>'code', v_before->>'display_name', v_before->>'scope', v_before->>'record_type',
        v_before->>'sort_type', v_before->>'rotation', (v_before->>'rotation_period_seconds')::int,
        (v_before->>'rotation_anchor_at')::timestamptz, v_before->>'rotation_tz',
        (v_before->>'ends_at')::timestamptz, (v_before->>'is_active')::boolean);

    -- RemoteConfig
    elsif v_key = 'remote_config.add' then
      delete from public.remote_config where key = v_params->>'key';
    elsif v_key = 'remote_config.update' or v_key = 'remote_config.delete' then
      insert into public.remote_config
      select * from jsonb_populate_record(null::public.remote_config, v_before)
      on conflict (key) do update set
        value_json = excluded.value_json, updated_at = excluded.updated_at, version = excluded.version,
        enabled = excluded.enabled, requires_auth = excluded.requires_auth;

    else
      raise exception 'schema_revert_not_implemented: %', v_key;
    end if;
  end loop;

  update public.ts_schema_version
     set status = 'reverted', reverted_at = now(), reverted_by = p_operator
   where id = p_version_id;

  return jsonb_build_object('version_id', p_version_id, 'reverted', true);
end;
$$;

comment on function public.ts_admin_schema_revert(bigint,text) is
  '한 버전의 변경을 역순으로 되돌린다(한 트랜잭션). 파괴적 op 포함 버전은 거부.';

-- ---------------------------------------------------------------------------
-- RemoteConfig 전용 스테이징 — 값이 jsonb 병합이라 키당 대기 op를 하나로 유지하고
-- 유효 기준(대기 op 있으면 그 값, 없으면 라이브 행)에 편집을 얹어 전체 행을 담는다.
-- 이렇게 해야 "키 추가 → 항목 추가 → 게시"처럼 순차 편집이 올바르게 합쳐진다.
-- ---------------------------------------------------------------------------
create or replace function public._ts_config_base(p_key text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  select params into v from public.ts_schema_draft
   where status='pending' and feature='remote_config' and object_name=p_key order by id limit 1;
  if v is not null then return v; end if;
  select jsonb_build_object('key',key,'value_json',coalesce(value_json,'{}'::jsonb),
                            'enabled',enabled,'requires_auth',requires_auth,'description',description)
    into v from public.remote_config where key=p_key;
  return v;
end; $$;

create or replace function public._ts_stage_config_row(
  p_key text, p_value_json jsonb, p_enabled boolean, p_requires_auth boolean, p_description text, p_operator text)
returns bigint
language plpgsql security definer set search_path = public as $$
declare v_pending_action text; v_action text; v_sort int; v_id bigint;
begin
  select action into v_pending_action from public.ts_schema_draft
   where status='pending' and feature='remote_config' and object_name=p_key order by id limit 1;
  if v_pending_action = 'add'
     or (v_pending_action is null and not exists(select 1 from public.remote_config where key=p_key)) then
    v_action := 'add';
  else
    v_action := 'update';
  end if;
  delete from public.ts_schema_draft
   where status='pending' and feature='remote_config' and object_name=p_key;
  select coalesce(max(sort_order),0)+1 into v_sort from public.ts_schema_draft where status='pending';
  insert into public.ts_schema_draft(operator, feature, action, object_name, params, sort_order)
  values (p_operator, 'remote_config', v_action, p_key,
          jsonb_build_object('key',p_key,'value_json',coalesce(p_value_json,'{}'::jsonb),
                             'enabled',p_enabled,'requires_auth',p_requires_auth,'description',p_description),
          v_sort)
  returning id into v_id;
  return v_id;
end; $$;

-- 키 신규 생성
create or replace function public.ts_admin_schema_stage_config_new(
  p_key text, p_enabled boolean, p_requires_auth boolean, p_operator text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_pending_action text;
begin
  -- 이미 있는 키를 "새로 만들기"로 받으면 그 값이 빈 값으로 덮인다. 삭제 대기 중인 키만 새로 만들 수 있다.
  select action into v_pending_action from public.ts_schema_draft
   where status='pending' and feature='remote_config' and object_name=p_key order by id limit 1;
  if v_pending_action in ('add','update')
     or (v_pending_action is null and exists(select 1 from public.remote_config where key=p_key)) then
    raise exception 'remote_config_key_exists: %', p_key;
  end if;
  return public._ts_stage_config_row(p_key, '{}'::jsonb, coalesce(p_enabled,true), coalesce(p_requires_auth,false), null, p_operator);
end; $$;

-- 키 메타(enabled/requires_auth) 수정
create or replace function public.ts_admin_schema_stage_config_meta(
  p_key text, p_enabled boolean, p_requires_auth boolean, p_operator text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare b jsonb := public._ts_config_base(p_key);
begin
  if b is null then raise exception 'remote_config_key_not_found: %', p_key; end if;
  return public._ts_stage_config_row(p_key, b->'value_json', coalesce(p_enabled,true), coalesce(p_requires_auth,false), b->>'description', p_operator);
end; $$;

-- 기존 C# 타입 힌트가 새 값에도 맞는지. 종류만 보면 int 힌트에 1.5 가, 날짜 힌트에 아무 글자나 들어와도 힌트가 남아
-- 클래스 생성기가 틀린 타입을 만든다.
create or replace function public._ts_config_hint_fits(p_value jsonb, p_hint text)
returns boolean language plpgsql stable set search_path = public as $$
declare
  v_text text := p_value #>> '{}';
  v_num  numeric;
begin
  case jsonb_typeof(p_value)
    when 'number' then
      if p_hint in ('float', 'double') then return true; end if;
      v_num := v_text::numeric;
      if v_num <> trunc(v_num) then return false; end if;
      return case p_hint
        when 'short' then v_num between -32768 and 32767
        when 'int'   then v_num between -2147483648 and 2147483647
        when 'long'  then v_num between -9223372036854775808 and 9223372036854775807
        when 'ulong' then v_num between 0 and 18446744073709551615
        else false end;
    when 'boolean' then
      return p_hint = 'bool';
    when 'string' then
      if p_hint = 'string' then return true; end if;
      -- 'now'·'today' 같은 Postgres 특수 글자나 '1/2/2024' 같은 지역 형식은 날짜로 읽히지만 C# 이 다르게 읽거나 못 읽는다.
      -- ISO 모양(날짜 yyyy-MM-dd, 시각 HH:mm)으로 시작하는 것만 본다.
      begin
        case p_hint
          when 'DateTimeOffset', 'DateTime', 'DateOnly' then
            if v_text !~ '^\d{4}-\d{2}-\d{2}' then return false; end if;
            if p_hint = 'DateOnly' then perform v_text::date; else perform v_text::timestamptz; end if;
          when 'TimeOnly' then
            if v_text !~ '^([01]\d|2[0-3]):\d{2}' then return false; end if;
            perform v_text::time;
          else return false;
        end case;
        return true;
      exception when others then
        return false;
      end;
    else
      return false;
  end case;
end; $$;

revoke all on function public._ts_config_hint_fits(jsonb, text) from public, anon, authenticated;

-- 항목 추가·수정(값 세팅). 백엔드가 타입→jsonb 변환·검증을 하고 결과 jsonb와 C# 타입을 넘긴다.
create or replace function public.ts_admin_schema_stage_config_item(
  p_key text, p_item_key text, p_item_value jsonb, p_meta_type text, p_operator text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare b jsonb := public._ts_config_base(p_key); vj jsonb; meta jsonb;
begin
  if b is null then raise exception 'remote_config_key_not_found: %', p_key; end if;
  if p_item_key = '__meta' then raise exception 'reserved_item_key'; end if;
  vj := coalesce(b->'value_json','{}'::jsonb) || jsonb_build_object(p_item_key, p_item_value);
  if p_meta_type is null then
    -- 콘솔은 값의 종류(숫자·문자·참거짓)까지만 알고 int·long 같은 C# 타입은 모른다. 값을 고칠 때 힌트를
    -- 지우면 클래스 생성기가 long 을 다시 "애매함"으로 본다 — 새 값과 종류가 맞으면 기존 힌트를 남긴다.
    meta := coalesce(vj->'__meta','{}'::jsonb);
    if not coalesce(public._ts_config_hint_fits(p_item_value, meta->>p_item_key), false) then
      meta := meta - p_item_key;
    end if;
  else
    meta := coalesce(vj->'__meta','{}'::jsonb) || jsonb_build_object(p_item_key, to_jsonb(p_meta_type));
  end if;
  vj := vj || jsonb_build_object('__meta', meta);
  return public._ts_stage_config_row(p_key, vj, coalesce((b->>'enabled')::boolean,true),
                                     coalesce((b->>'requires_auth')::boolean,false), b->>'description', p_operator);
end; $$;

-- 항목 삭제
create or replace function public.ts_admin_schema_stage_config_item_delete(
  p_key text, p_item_key text, p_operator text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare b jsonb := public._ts_config_base(p_key); vj jsonb;
begin
  if b is null then raise exception 'remote_config_key_not_found: %', p_key; end if;
  vj := coalesce(b->'value_json','{}'::jsonb) - p_item_key;
  if vj ? '__meta' then
    vj := vj || jsonb_build_object('__meta', (vj->'__meta') - p_item_key);
  end if;
  return public._ts_stage_config_row(p_key, vj, coalesce((b->>'enabled')::boolean,true),
                                     coalesce((b->>'requires_auth')::boolean,false), b->>'description', p_operator);
end; $$;

-- 키 삭제. 라이브에 없던 키(대기 add)를 지우면 순 변화 없음 → 아무 것도 안 담음.
create or replace function public.ts_admin_schema_stage_config_delete(
  p_key text, p_operator text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_pending_action text; v_sort int; v_id bigint;
begin
  select action into v_pending_action from public.ts_schema_draft
   where status='pending' and feature='remote_config' and object_name=p_key order by id limit 1;
  delete from public.ts_schema_draft
   where status='pending' and feature='remote_config' and object_name=p_key;
  if v_pending_action = 'add' then return null; end if;
  if not exists(select 1 from public.remote_config where key=p_key) then return null; end if;
  select coalesce(max(sort_order),0)+1 into v_sort from public.ts_schema_draft where status='pending';
  insert into public.ts_schema_draft(operator, feature, action, object_name, params, sort_order)
  values (p_operator, 'remote_config', 'delete', p_key, jsonb_build_object('key',p_key), v_sort)
  returning id into v_id;
  return v_id;
end; $$;

-- ---------------------------------------------------------------------------
-- 권한 — service_role 전용. public/anon/authenticated 전부 회수.
-- ---------------------------------------------------------------------------
revoke all on function public.ts_admin_schema_stage(text,text,text,jsonb,text)  from public, anon, authenticated;
revoke all on function public.ts_admin_schema_publish(text,text)                from public, anon, authenticated;
revoke all on function public.ts_admin_schema_revert(bigint,text)               from public, anon, authenticated;
revoke all on function public.ts_schema_col_snapshot(text,text)                 from public, anon, authenticated;
revoke all on function public._ts_config_base(text)                             from public, anon, authenticated;
revoke all on function public._ts_stage_config_row(text,jsonb,boolean,boolean,text,text) from public, anon, authenticated;
revoke all on function public.ts_admin_schema_stage_config_new(text,boolean,boolean,text)  from public, anon, authenticated;
revoke all on function public.ts_admin_schema_stage_config_meta(text,boolean,boolean,text) from public, anon, authenticated;
revoke all on function public.ts_admin_schema_stage_config_item(text,text,jsonb,text,text)  from public, anon, authenticated;
revoke all on function public.ts_admin_schema_stage_config_item_delete(text,text,text)      from public, anon, authenticated;
revoke all on function public.ts_admin_schema_stage_config_delete(text,text)                from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 운영자 계정 — 운영 도구에 들어올 수 있는 사람 목록
-- ---------------------------------------------------------------------------
-- 게임 플레이어(auth.users)와 별개다. 운영자는 구글로 신원만 증명하고, 들어올 수 있는지는
-- 이 표가 정한다. 마스터 1명은 운영 도구의 환경변수에 있어 여기서 지울 수 없다 — 표가
-- 비거나 잘못 지워져도 잠기지 않게 하려는 비상구다.
-- 삭제 대신 disabled_at 으로 끄는 이유는 누가 언제 빠졌는지가 남아야 하기 때문이다.
create table if not exists public.ts_admin_operators (
  email        text primary key,
  display_name text not null default '',
  disabled_at  timestamptz,
  created_at   timestamptz not null default now(),
  created_by   text
);

alter table public.ts_admin_operators enable row level security;
-- [의도적] 정책 없음 — service_role 전용. 클라이언트는 이 표에 닿지 않는다.

comment on table public.ts_admin_operators is
  '운영 도구 접근이 허용된 계정. 이메일은 소문자로 저장한다. 마스터는 여기 없다(도구 환경변수).';

create or replace function public.ts_admin_list_operators()
returns table (email text, display_name text, disabled_at timestamptz, created_at timestamptz, created_by text)
language sql
stable
security definer
set search_path = public
as $$
  select o.email, o.display_name, o.disabled_at, o.created_at, o.created_by
    from public.ts_admin_operators o
   order by o.disabled_at nulls first, o.created_at
$$;

create or replace function public.ts_admin_upsert_operator(
  p_email        text,
  p_display_name text default '',
  p_by           text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  -- 형식이 틀린 값이 들어오면 영영 로그인 못 하는 유령 항목이 남는다.
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'operator_email_invalid';
  end if;

  insert into public.ts_admin_operators (email, display_name, created_by)
  values (v_email, coalesce(p_display_name, ''), p_by)
  on conflict (email) do update
    set display_name = excluded.display_name,
        disabled_at  = null;   -- 다시 추가하면 되살아난다
end;
$$;

create or replace function public.ts_admin_set_operator_disabled(
  p_email    text,
  p_disabled boolean,
  p_by       text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  update public.ts_admin_operators
     set disabled_at = case when p_disabled then now() else null end,
         created_by  = coalesce(created_by, p_by)
   where email = v_email;

  if not found then
    raise exception 'operator_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_list_operators() is '운영자 목록(어드민 전용).';
comment on function public.ts_admin_upsert_operator(text,text,text) is
  '운영자 추가·이름 수정. 비활성 상태였으면 다시 활성화된다.';
comment on function public.ts_admin_set_operator_disabled(text,boolean,text) is
  '운영자 비활성화·복구. 행은 남기고 disabled_at 만 바꾼다.';

revoke all on function public.ts_admin_list_operators()                             from public, anon, authenticated;
revoke all on function public.ts_admin_upsert_operator(text,text,text)              from public, anon, authenticated;
revoke all on function public.ts_admin_set_operator_disabled(text,boolean,text)     from public, anon, authenticated;
grant execute on function public.ts_admin_list_operators()                          to service_role;
grant execute on function public.ts_admin_upsert_operator(text,text,text)           to service_role;
grant execute on function public.ts_admin_set_operator_disabled(text,boolean,text)  to service_role;

-- 예전 판의 운영자 비밀번호 표·"이메일로 비밀번호 재설정" 코드 표. 비밀번호는 이제 트루베이스 저장소(콘솔 주소의 /hub)
-- 한 곳에 있고, 프로젝트는 그 저장소가 준 표로 로그인을 받는다(admin-api auth.hubLogin).
drop table if exists public.ts_admin_passwords;
drop table if exists public.ts_admin_reset_codes;

-- 비활성화와 달리 기록을 남기지 않고 지운다 — 잘못 추가한 이메일을 치울 때 쓴다.
create or replace function public.ts_admin_delete_operator(p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  -- 되돌릴 수 없으니 먼저 비활성화한 운영자만 지운다. 화면도 막지만 서버가 다시 막는다.
  if not exists (select 1 from public.ts_admin_operators where email = v_email) then
    raise exception 'operator_not_found';
  end if;
  if exists (select 1 from public.ts_admin_operators where email = v_email and disabled_at is null) then
    raise exception 'operator_not_disabled';
  end if;

  delete from public.ts_admin_operators where email = v_email;
end;
$$;

comment on function public.ts_admin_delete_operator(text) is '운영자 삭제. service_role 전용.';

revoke all on function public.ts_admin_delete_operator(text) from public, anon, authenticated;
grant execute on function public.ts_admin_delete_operator(text) to service_role;

-- 콘솔 첫 화면의 숫자. 매출은 환불을 뺀다 — 플레이어별 누적 결제액(total_paid_krw)과 같은 기준이다.
create or replace function public.ts_admin_dashboard_stats()
returns jsonb
language sql
security definer
set search_path = public
as $$
  with bounds as (
    select
      (date_trunc('day', now() at time zone public.ts_game_time_zone()) at time zone public.ts_game_time_zone()) as today_start,
      now() - interval '7 days' as seven_days_ago
  )
  select jsonb_build_object(
    -- 통계에서 빼는 운영 계정(2절)은 플레이어 수·신규·활동에서 뺀다. 매출은 그대로 센다.
    'total_players', (select count(*) from auth.users where id not in (select public.ts_stats_hidden_accounts())),
    -- 오늘 신규·활동은 통계 화면과 같은 기록(일별 접속)에서 센다 — 두 화면의 "오늘" 숫자가 어긋나지 않게.
    'new_today', (select count(*) from public.user_daily_activity where day = (now() at time zone public.ts_game_time_zone())::date and is_new
                    and account_id not in (select public.ts_stats_hidden_accounts())),
    'new_7d', (select count(*) from auth.users, bounds where created_at >= bounds.seven_days_ago
                 and id not in (select public.ts_stats_hidden_accounts())),
    'active_today', (select count(*) from public.user_daily_activity where day = (now() at time zone public.ts_game_time_zone())::date
                       and account_id not in (select public.ts_stats_hidden_accounts())),
    'banned_now', (select count(*) from auth.users where banned_until is not null and banned_until > now()),
    'purchases_today', (select count(*) from public.purchases, bounds where verified_at >= bounds.today_start and refunded_at is null and is_test is not true and is_free is not true),
    'revenue_today_krw', (select coalesce(sum(price_amount_krw), 0) from public.purchases, bounds where verified_at >= bounds.today_start and refunded_at is null and is_test is not true and is_free is not true),
    'revenue_7d_krw', (select coalesce(sum(price_amount_krw), 0) from public.purchases, bounds where verified_at >= bounds.seven_days_ago and refunded_at is null and is_test is not true and is_free is not true),
    'revenue_total_krw', (select coalesce(sum(price_amount_krw), 0) from public.purchases where refunded_at is null and is_test is not true and is_free is not true),
    -- 최근 7일 안에 환불된 결제(결제 날짜가 아니라 환불 날짜 기준). 정지는 운영자가 플레이어 상세에서 직접 한다.
    'refunds_7d', (select count(*) from public.purchases, bounds where refunded_at >= bounds.seven_days_ago and is_test is not true),
    'refunds_7d_krw', (select coalesce(sum(price_amount_krw), 0) from public.purchases, bounds where refunded_at >= bounds.seven_days_ago and is_test is not true and is_free is not true),
    'refund_players_7d', (select count(distinct coalesce(user_id, account_id::text)) from public.purchases, bounds where refunded_at >= bounds.seven_days_ago and is_test is not true)
  );
$$;

comment on function public.ts_admin_dashboard_stats() is '콘솔 첫 화면 숫자(가입·활동·차단·매출·최근 환불). 날짜는 게임 시간대 기준. service_role 전용.';

revoke all on function public.ts_admin_dashboard_stats() from public, anon, authenticated;
grant execute on function public.ts_admin_dashboard_stats() to service_role;

-- 콘솔 첫 화면의 동시접속자. now 는 기록을 기다리지 않고 지금 센다. 그래프 점은 기간에 따라 묶어(묶음 안 최댓값)
-- 24시간 288개·7일 168개·30일 180개 안팎으로 맞춘다 — 기록 그대로면 30일이 8천 점이 넘어 그래프가 뭉개진다.
-- 90일이 넘는 기간은 5분 기록이 없으므로 일별 요약(ccu_daily)의 하루 최고치로 그린다.
create or replace function public.ts_admin_ccu(p_hours integer)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select least(24 * 3650, greatest(1, coalesce(p_hours, 24))) as hours
  ),
  bucket as (
    select hours,
           case when hours <= 24 then 5 when hours <= 24 * 7 then 60 when hours <= 24 * 90 then 240 else 1440 end as minutes
    from params
  ),
  daily as (
    select (d.day::timestamp at time zone public.ts_game_time_zone()) as at, d.peak as total, d.peak_at
    from public.ccu_daily d, bucket b
    where b.minutes = 1440
      and d.day >= ((now() - make_interval(hours => b.hours)) at time zone public.ts_game_time_zone())::date
  ),
  series as (
    select date_bin(make_interval(mins => b.minutes), c.at, timestamptz '2000-01-01') as at, max(c.total) as total
    from public.ccu_snapshots c, bucket b
    where b.minutes < 1440 and c.at >= now() - make_interval(hours => b.hours)
    group by 1
    union all
    select at, total from daily
  ),
  peak as (
    select at, total from (
      select c.at, c.total
      from public.ccu_snapshots c, bucket b
      where b.minutes < 1440 and c.at >= now() - make_interval(hours => b.hours)
      union all
      select peak_at, total from daily
    ) x
    order by total desc, at desc
    limit 1
  )
  select jsonb_build_object(
    'now', public.ts_ccu_now(),
    'bucket_minutes', (select minutes from bucket),
    'series', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'total', total) order by at) from series), '[]'::jsonb),
    'peak', (select jsonb_build_object('at', at, 'total', total) from peak),
    'first_at', least((select min(at) from public.ccu_snapshots),
                      (select min(day)::timestamp at time zone public.ts_game_time_zone() from public.ccu_daily))
  );
$$;

-- 콘솔 "서버 상태" — 최근 p_hours 시간의 Supabase 사용량. 묶음 크기는 24시간 1시간 · 7일 6시간 · 그 이상 하루(게임 시간대).
-- 요청·서버 함수 기록은 끝난 시간까지만 준다(지금 시간은 빼고, 매시 10분이 되기 전에는 직전 시간도 뺀다).
--   features 기능 묶음별 요청 수·서버 함수 호출 수와 어림 전송량·크기를 몰라 뺀 건수(기간 합)와 묶음마다의 값 — 지분 표와
--            쌓은 막대에 쓴다. 전송량은 쌓을 때 어림해 둔 값이다(9절 7. 사용량 기록). 압축 여부는 모른다 — 기능끼리 견주는 값이다.
--   gaps     숫자가 온전하지 않을 수 있는 묶음과 그 사유(usage_hour_gaps)
--   mau      이번 달(current, 게임 시간대 달력 — 접속이 없는 달도 12달의 끝이 된다), 달마다 한 번이라도 접속한 계정 수(최근 12달)와
--            이번 달 날마다 처음 들어온 계정 수 — 기간과 무관
--   sizes    저장 용량 날별 기록(최근 1년)과 지금 값 — 기간과 무관
--   sync     수집이 마지막으로 깨어난 때·결과
create or replace function public.ts_admin_usage(p_hours integer)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select least(24 * 3650, greatest(1, coalesce(p_hours, 24))) as hours
  ),
  bucket as (
    select hours,
           case when hours <= 24 then 60 when hours <= 24 * 7 then 360 else 1440 end as minutes,
           now() - make_interval(hours => hours) as since
    from params
  ),
  -- 하루 묶음은 게임 시간대 자정으로 자른다 — 날짜별 다른 화면(통계)과 같은 날짜가 되게.
  keyed as (
    select b.minutes, b.since,
           case when b.minutes = 1440 then 'day' else 'bin' end as mode
    from bucket b
  ),
  calls as (
    select case when k.mode = 'day'
                then ((u.hour at time zone public.ts_game_time_zone())::date)::timestamp at time zone public.ts_game_time_zone()
                else date_bin(make_interval(mins => k.minutes), u.hour, timestamptz '2000-01-01') end as at,
           u.kind, public.ts_usage_feature(u.kind, u.target) as feature,
           sum(u.calls) as calls, sum(u.bytes) as bytes, sum(u.unsized) as unsized
    from public.usage_hourly u, keyed k
    -- 끝난 시간만 — 지금 시간은 덜 찼고, 요청 수는 다음 시각 5분 수집 때 앞 시간에 들어온다.
    where u.hour >= k.since and u.hour < date_trunc('hour', now() - interval '10 minutes')
    group by 1, 2, 3
  ),
  gaps as (
    select case when k.mode = 'day'
                then ((g.hour at time zone public.ts_game_time_zone())::date)::timestamp at time zone public.ts_game_time_zone()
                else date_bin(make_interval(mins => k.minutes), g.hour, timestamptz '2000-01-01') end as at,
           array_agg(distinct r order by r) as reasons
    from public.usage_hour_gaps g, keyed k, unnest(g.reasons) r
    where g.hour >= k.since and g.hour < date_trunc('hour', now() - interval '10 minutes')
    group by 1
  )
  select jsonb_build_object(
    'bucket_minutes', (select minutes from bucket),
    'features', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'feature', feature, 'calls', total, 'bytes', total_bytes,
                                                              'unsized', total_unsized, 'series', series)
                                           order by kind, total desc)
                          from (select kind, feature, sum(calls) as total, sum(bytes) as total_bytes, sum(unsized) as total_unsized,
                                       jsonb_agg(jsonb_build_object('at', at, 'calls', calls, 'bytes', bytes, 'unsized', unsized) order by at) as series
                                  from calls group by kind, feature) f), '[]'::jsonb),
    'gaps', coalesce((select jsonb_agg(jsonb_build_object('at', g.at, 'reasons', to_jsonb(g.reasons)) order by g.at) from gaps g), '[]'::jsonb),
    'calls_first_at', (select min(hour) from public.usage_hourly),
    'mau', jsonb_build_object(
      'current', date_trunc('month', public.ts_game_today())::date,
      'months', coalesce((select jsonb_agg(jsonb_build_object('month', m, 'users', users) order by m)
                          from (select date_trunc('month', a.day)::date as m, count(distinct a.account_id) as users
                                  from public.user_daily_activity a
                                 where a.day >= (date_trunc('month', public.ts_game_today()) - interval '11 months')::date
                                 group by 1) x), '[]'::jsonb),
      'this_month', coalesce((select jsonb_agg(jsonb_build_object('day', first_day, 'users', users) order by first_day)
                              from (select first_day, count(*) as users
                                      from (select a.account_id, min(a.day) as first_day
                                              from public.user_daily_activity a
                                             where a.day >= date_trunc('month', public.ts_game_today())::date
                                             group by a.account_id) f
                                     group by first_day) y), '[]'::jsonb)),
    'sizes', jsonb_build_object(
      'series', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'db', d.db_bytes, 'storage', d.storage_bytes) order by d.day)
                          from public.usage_size_daily d where d.day > public.ts_game_today() - 365), '[]'::jsonb),
      'db', (select sum(pg_database_size(oid))::bigint from pg_database),
      'storage', (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects)),
    'sync', (select jsonb_build_object('last_run_at', s.last_run_at, 'finished_at', s.finished_at,
                                       'ok', s.last_ok, 'ok_at', s.last_ok_at, 'message', s.last_message)
               from public.usage_sync_state s where s.id)
  );
$$;

comment on function public.ts_admin_usage(integer) is '콘솔 서버 상태 — 최근 p_hours 시간의 기능별 요청·서버 함수 호출 수와 어림 전송량, 월간 활성 사용자, 저장 용량, 수집 상태. service_role 전용.';
revoke all on function public.ts_admin_usage(integer) from public, anon, authenticated;
grant execute on function public.ts_admin_usage(integer) to service_role;

-- 콘솔 "통계" 화면 — 최근 p_days 일의 일일 사용자(전체·신규·재방문·복귀)와 가입일별 리텐션.
-- 재방문 = 그날 신규가 아닌 접속자. 리텐션은 가입한 날(D0)로부터 N일째에 다시 접속한 비율이고, 아직 오지 않은 날은 null.
-- p_signup_platform: 그 플랫폼으로 가입한 계정만 센다. null 이면 전부, 'unknown' 이면 가입 플랫폼을 모르는 계정.
drop function if exists public.ts_admin_activity_stats(integer);
create or replace function public.ts_admin_activity_stats(p_days integer, p_signup_platform text default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select least(365, greatest(7, coalesce(p_days, 30))) as days, (now() at time zone public.ts_game_time_zone())::date as today
  ),
  act as (
    select a.* from public.user_daily_activity a
     where (p_signup_platform is null
            or (p_signup_platform = 'unknown' and a.signup_platform is null)
            or a.signup_platform = p_signup_platform)
       -- 통계에서 빼는 운영 계정(2절)
       and a.account_id not in (select public.ts_stats_hidden_accounts())
  ),
  days as (
    select generate_series(p.today - p.days + 1, p.today, interval '1 day')::date as day from params p
  ),
  daily as (
    select d.day,
           count(a.account_id) as total,
           count(a.account_id) filter (where a.is_new) as new_users,
           count(a.account_id) filter (where a.is_comeback) as comeback
    from days d left join act a on a.day = d.day
    group by d.day
  ),
  offsets as (
    select unnest(array[1,2,3,4,5,6,7,8,9,10,11,12,13,14,21,30,45,60]) as n
  ),
  cohort_members as (
    select a.day, a.account_id
    from act a, params p
    where a.is_new and a.day >= p.today - p.days + 1
  ),
  cohorts as (
    select day, count(*) as size from cohort_members group by day
  ),
  kept as (
    select c.day, o.n,
           -- 오늘 칸은 아직 하루가 끝나지 않아 반나절 숫자다 — 확정값처럼 보이지 않게 비운다.
           case when c.day + o.n >= p.today then null
                else (select count(*) from cohort_members m
                      join public.user_daily_activity a on a.account_id = m.account_id and a.day = c.day + o.n
                      where m.day = c.day) end as kept
    from cohorts c cross join offsets o cross join params p
  )
  select jsonb_build_object(
    'today', (select today from params),
    'daily', coalesce((select jsonb_agg(jsonb_build_object(
                 'day', day, 'total', total, 'new', new_users, 'returning', total - new_users, 'comeback', comeback) order by day)
               from daily), '[]'::jsonb),
    'offsets', (select jsonb_agg(n order by n) from offsets),
    'retention', coalesce((select jsonb_agg(jsonb_build_object(
                     'day', c.day, 'size', c.size,
                     'kept', (select jsonb_agg(k.kept order by k.n) from kept k where k.day = c.day)) order by c.day desc)
                   from cohorts c), '[]'::jsonb),
    'first_day', (select min(day) from public.user_daily_activity),
    -- 이 기간에 기록이 있는 가입 플랫폼(거르기 전 기준) — 콘솔이 이것만 버튼으로 보인다. 모르는 계정은 'unknown'.
    'signup_platforms', (select coalesce(jsonb_agg(distinct coalesce(a.signup_platform, 'unknown')), '[]'::jsonb)
                           from public.user_daily_activity a, params p where a.day >= p.today - p.days + 1)
  );
$$;


-- 콘솔 "통계 › 매출" — 최근 p_days 일(게임 시간대 날짜) 결제를 가입 국가별로 더한다. 환불은 뺀다(대시보드와 같은 기준).
-- 국가는 가입할 때 IP 로 정한 user_profiles.country_code. 탈퇴로 계정이 지워진 결제(account_id 없음)는 user_id 로 잇는다.
create or replace function public.ts_admin_revenue_by_country(p_days integer)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select least(365, greatest(1, coalesce(p_days, 30))) as days,
           (((now() at time zone public.ts_game_time_zone())::date - (least(365, greatest(1, coalesce(p_days, 30))) - 1))::timestamp
             at time zone public.ts_game_time_zone()) as since
  ),
  paid as (
    select coalesce(nullif(prof.country_code, ''), 'unknown') as country,
           coalesce(pu.price_amount_krw, 0) as krw,
           pu.price_amount_krw is null as amount_unknown,
           coalesce(pu.account_id::text, pu.user_id) as payer
    from public.purchases pu
    cross join params p
    left join lateral (
      select pr.country_code from public.user_profiles pr
      where (pu.account_id is not null and pr.account_id = pu.account_id)
         or (pu.account_id is null and pr.user_id = pu.user_id)
      limit 1
    ) prof on true
    where pu.verified_at >= p.since and pu.refunded_at is null and pu.is_test is not true and pu.is_free is not true
  ),
  by_country as (
    select country, sum(krw)::bigint as revenue_krw, count(*) as purchases, count(distinct payer) as payers
    from paid group by country
  )
  select jsonb_build_object(
    'days', (select days from params),
    'total_krw', coalesce((select sum(krw) from paid), 0)::bigint,
    'purchases', (select count(*) from paid),
    'payers', (select count(distinct payer) from paid),
    -- 금액을 모르는 결제(원화 값이 빈 것). 합계에 0원으로 들어가 있어 화면이 따로 알린다.
    'unknown_amount', (select count(*) from paid where amount_unknown),
    'countries', coalesce((select jsonb_agg(jsonb_build_object(
                     'country', country, 'revenue_krw', revenue_krw, 'purchases', purchases, 'payers', payers)
                   order by revenue_krw desc, country) from by_country), '[]'::jsonb)
  );
$$;

comment on function public.ts_admin_revenue_by_country(integer) is '콘솔 통계 — 최근 p_days 일(게임 시간대 날짜) 결제를 가입 국가별로(금액 KRW·건수·결제자 수). 환불·시험 결제 제외. service_role 전용.';
revoke all on function public.ts_admin_revenue_by_country(integer) from public, anon, authenticated;
grant execute on function public.ts_admin_revenue_by_country(integer) to service_role;

-- 옛 "통계 › 테스트 결제" 탭의 함수 — 테스트 결제는 구매 내역의 "테스트 결제" 보기로 옮겼다(2026-10-29).
drop function if exists public.ts_admin_test_purchase_stats(integer);

comment on function public.ts_admin_activity_stats(integer, text) is '콘솔 통계 — 일일 사용자(전체·신규·재방문·복귀)와 가입일별 리텐션(D1~D14·21·30·45·60). 게임 시간대 날짜. 가입 플랫폼으로 거를 수 있다. service_role 전용.';
revoke all on function public.ts_admin_activity_stats(integer, text) from public, anon, authenticated;
grant execute on function public.ts_admin_activity_stats(integer, text) to service_role;

comment on function public.ts_admin_ccu(integer) is '콘솔 동시접속자 — 지금 접속 중(전체·서버별·플랫폼별)과 최근 p_hours 시간 추이·최고치. 90일 넘는 기간은 일별 요약으로 그린다. service_role 전용.';
revoke all on function public.ts_admin_ccu(integer) from public, anon, authenticated;
grant execute on function public.ts_admin_ccu(integer) to service_role;

-- 콘솔 "자동 작업" 화면 — pg_cron 작업마다 마지막 실행·마지막 성공·최근 24시간 실패 수.
-- cron.job_run_details 는 저절로 지워지지 않아 수십만 줄이 쌓이고 runid 말고는 색인이 없다.
-- 그래서 최근 실행 5만 건(매분 작업 셋 기준 약 11일치) 안에서만 본다 — 그보다 오래 성공이 없으면 null.
create or replace function public.ts_admin_cron_jobs()
returns jsonb
language sql
stable
security definer
set search_path = public, cron
as $$
  -- 최근 구간을 한 번만 훑어 작업별로 모은다(작업마다 다시 훑으면 작업 수만큼 느려진다).
  with agg as (
    select r.jobid,
           max(r.runid) as last_runid,
           max(r.end_time) filter (where r.status = 'succeeded') as last_ok,
           count(*) filter (where r.start_time > now() - interval '24 hours') as total,
           count(*) filter (where r.start_time > now() - interval '24 hours' and r.status = 'failed') as failed,
           (array_agg(r.return_message order by r.runid desc)
              filter (where r.start_time > now() - interval '24 hours' and r.status = 'failed'))[1] as last_failed_message
    from cron.job_run_details r
    where r.runid > (select coalesce(max(runid), 0) - 50000 from cron.job_run_details)
    group by r.jobid
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'jobname',      j.jobname,
           'schedule',     j.schedule,
           'active',       j.active,
           'last_start',   l.start_time,
           'last_end',     l.end_time,
           'last_status',  l.status,
           'last_message', l.return_message,
           'last_success', a.last_ok,
           'runs_24h',     coalesce(a.total, 0),
           'failures_24h', coalesce(a.failed, 0),
           'last_failure_message', a.last_failed_message
         ) order by j.jobname), '[]'::jsonb)
  from cron.job j
  left join agg a on a.jobid = j.jobid
  left join cron.job_run_details l on l.runid = a.last_runid;
$$;

comment on function public.ts_admin_cron_jobs() is '자동 작업 상태(마지막 실행·마지막 성공·24시간 실패 수). 운영 콘솔 "자동 작업" 화면 전용. service_role 전용.';
revoke all on function public.ts_admin_cron_jobs() from public, anon, authenticated;
grant execute on function public.ts_admin_cron_jobs() to service_role;

-- ---------------------------------------------------------------------------
-- 운영 기록 — 운영 도구에서 누가 언제 무엇을 바꿨는지
-- ---------------------------------------------------------------------------
-- 운영 도구 백엔드(admin-api)가 조회가 아닌 요청이 성공할 때마다 한 줄씩 남긴다.
-- 지우거나 고치는 함수는 두지 않는다 — 고칠 수 있는 기록은 근거가 못 된다.
create table if not exists public.ts_admin_audit_logs (
  id         bigserial   primary key,
  email      text        not null,
  action     text        not null,
  params     jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 누가 직접 했는지(null = 콘솔 화면) 아니면 운영자가 연결한 AI 가 했는지('ai').
alter table public.ts_admin_audit_logs add column if not exists via text;

create index if not exists ts_admin_audit_logs_created_idx on public.ts_admin_audit_logs (created_at desc);

alter table public.ts_admin_audit_logs enable row level security;
-- [의도적] 정책 없음 — service_role 전용. 클라이언트는 이 표에 닿지 않는다.
revoke all on table public.ts_admin_audit_logs from anon, authenticated;

comment on table public.ts_admin_audit_logs is
  '운영 도구의 변경 요청 기록. admin-api 가 성공한 변경마다 남긴다. 비밀번호 값은 남기지 않는다.';

-- 인자를 더한 판과 옛 판이 함께 있으면 이름으로 부를 때 어느 쪽인지 정하지 못해 실패한다 — 옛 판을 지운다.
drop function if exists public.ts_admin_audit_write(text, text, jsonb);
drop function if exists public.ts_admin_audit_list(text, text, date, date, int, int);
drop function if exists public.ts_admin_audit_list(text, text, date, date, int, int, text);

create or replace function public.ts_admin_audit_write(
  p_email  text,
  p_action text,
  p_params jsonb default '{}'::jsonb,
  p_via    text  default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.ts_admin_audit_logs (email, action, params, via)
  values (lower(coalesce(p_email, '')), coalesce(p_action, ''), coalesce(p_params, '{}'::jsonb), nullif(btrim(coalesce(p_via, '')), ''));
$$;

create or replace function public.ts_admin_audit_list(
  p_search     text default null,
  p_category   text default null,
  p_start_date date default null,
  p_end_date   date default null,
  p_page       int  default 1,
  p_page_size  int  default 50,
  p_via        text default null,
  p_sort       text default null,
  p_asc        boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_search   text := nullif(btrim(coalesce(p_search, '')), '');
  v_category text := nullif(btrim(coalesce(p_category, '')), '');
  v_via      text := nullif(btrim(coalesce(p_via, '')), '');
  v_page     int  := greatest(1, coalesce(p_page, 1));
  v_size     int  := least(200, greatest(1, coalesce(p_page_size, 50)));
  v_total    int;
  v_rows     jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(t) - 'total'
                            order by case when p_asc is true then t.created_at end asc, case when p_asc is true then t.id end asc,
                                     t.created_at desc, t.id desc), '[]'::jsonb),
         coalesce(max(t.total), 0)
    into v_rows, v_total
  from (
    select l.id, l.email, l.action, l.params, l.via, l.created_at, count(*) over() as total
      from public.ts_admin_audit_logs l
     where (v_search is null
            or l.email ilike '%' || v_search || '%'
            or l.params::text ilike '%' || v_search || '%')
       and (v_category is null or l.action like v_category || '.%')
       -- 'console' = 콘솔 화면에서 직접 한 것(via 없음), 그 밖의 값은 그 값과 같은 줄.
       and (v_via is null or (v_via = 'console' and l.via is null) or l.via = v_via)
       -- 콘솔의 날짜는 게임 시간대 날짜다(ts_admin_search_mails 와 같은 이유).
       and (p_start_date is null or l.created_at >= (p_start_date::timestamp at time zone public.ts_game_time_zone()))
       and (p_end_date   is null or l.created_at <  ((p_end_date + 1)::timestamp at time zone public.ts_game_time_zone()))
     order by case when p_asc is true then l.created_at end asc, case when p_asc is true then l.id end asc,
              l.created_at desc, l.id desc
     limit v_size offset (v_page - 1) * v_size
  ) t;

  -- 끝 쪽을 넘긴 요청은 줄이 없어 건수도 0 이 된다. 건수는 첫 쪽으로 다시 물어 "기록 없음"처럼 보이지 않게 한다.
  if v_total = 0 and v_page > 1 then
    v_total := (public.ts_admin_audit_list(p_search, p_category, p_start_date, p_end_date, 1, 1, p_via)->>'total')::int;
  end if;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'pageSize', v_size);
end;
$$;

comment on function public.ts_admin_audit_write(text,text,jsonb,text) is
  '운영 기록 한 줄 추가. p_via 는 운영자가 연결한 AI 가 한 일이면 ''ai'', 콘솔 화면이면 null. admin-api 전용.';
comment on function public.ts_admin_audit_list(text,text,date,date,int,int,text,text,boolean) is
  '운영 기록 검색. p_category 는 action 앞부분(mails·players 등), p_via 는 ''ai''·''console''(직접). service_role 전용.';

revoke all on function public.ts_admin_audit_write(text,text,jsonb,text)               from public, anon, authenticated;
revoke all on function public.ts_admin_audit_list(text,text,date,date,int,int,text,text,boolean)    from public, anon, authenticated;
grant execute on function public.ts_admin_audit_write(text,text,jsonb,text)            to service_role;
grant execute on function public.ts_admin_audit_list(text,text,date,date,int,int,text,text,boolean) to service_role;

-- AI 연결 승인 대기 — AI 가 부른 플레이어에게 닿는 변경은 바로 실행하지 않고 여기 쌓였다가 운영자가 콘솔에서 승인하면 admin-api 가 실행한다.
-- 운영 기록과 같은 성격이라 지우지 않고, 전체 초기화에서도 남긴다. running 은 승인 실행 중(두 사람 동시 승인 방지).
create table if not exists public.ai_pending_actions (
  id bigserial primary key,
  action text not null,
  params jsonb not null,
  snapshot jsonb,
  requested_by text not null,
  requested_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','running','approved','rejected','failed')),
  decided_by text,
  decided_at timestamptz,
  result jsonb,
  error text
);
create index if not exists ai_pending_actions_status_id on public.ai_pending_actions (status, id desc);
alter table public.ai_pending_actions enable row level security;
revoke all on table public.ai_pending_actions from public, anon, authenticated;
revoke all on sequence public.ai_pending_actions_id_seq from public, anon, authenticated;

create or replace function public.ts_admin_ai_pending_create(p_action text, p_params jsonb, p_snapshot jsonb, p_by text)
returns bigint language sql security definer set search_path = public as $$
  insert into public.ai_pending_actions (action, params, snapshot, requested_by)
  values (p_action, coalesce(p_params, '{}'::jsonb), p_snapshot, p_by)
  returning id;
$$;

drop function if exists public.ts_admin_ai_pending_list(text, int, int);
create or replace function public.ts_admin_ai_pending_list(p_status text default null, p_offset int default 0, p_limit int default 30,
                                                           p_sort text default null, p_asc boolean default false)
returns table(id bigint, action text, params jsonb, snapshot jsonb, requested_by text, requested_at timestamptz,
              status text, decided_by text, decided_at timestamptz, result jsonb, error text, total bigint)
language sql stable security definer set search_path = public as $$
  select a.id, a.action, a.params, a.snapshot, a.requested_by, a.requested_at,
         a.status, a.decided_by, a.decided_at, a.result, a.error, count(*) over()
  from public.ai_pending_actions a
  where p_status is null or a.status = p_status
  order by case when p_asc is true then a.id end asc, a.id desc
  offset greatest(p_offset, 0)
  limit least(greatest(p_limit, 1), 100);
$$;

create or replace function public.ts_admin_ai_pending_get(p_id bigint)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(a) from public.ai_pending_actions a where a.id = p_id;
$$;

create or replace function public.ts_admin_ai_pending_claim(p_id bigint, p_by text)
returns jsonb language sql security definer set search_path = public as $$
  update public.ai_pending_actions a
     set status = 'running', decided_by = p_by, decided_at = now()
   where a.id = p_id and a.status = 'pending'
  returning to_jsonb(a);
$$;

create or replace function public.ts_admin_ai_pending_finish(p_id bigint, p_status text, p_result jsonb, p_error text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('approved','failed') then
    raise exception 'invalid_status';
  end if;
  update public.ai_pending_actions
     set status = p_status, result = p_result, error = p_error
   where id = p_id and status = 'running';
end;
$$;

create or replace function public.ts_admin_ai_pending_reject(p_id bigint, p_by text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.ai_pending_actions
     set status = 'rejected', decided_by = p_by, decided_at = now()
   where id = p_id and status = 'pending';
  return found;
end;
$$;

create or replace function public.ts_admin_ai_pending_count()
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from public.ai_pending_actions where status = 'pending';
$$;

revoke all on function public.ts_admin_ai_pending_create(text,jsonb,jsonb,text)    from public, anon, authenticated;
revoke all on function public.ts_admin_ai_pending_list(text,int,int,text,boolean)               from public, anon, authenticated;
revoke all on function public.ts_admin_ai_pending_get(bigint)                      from public, anon, authenticated;
revoke all on function public.ts_admin_ai_pending_claim(bigint,text)               from public, anon, authenticated;
revoke all on function public.ts_admin_ai_pending_finish(bigint,text,jsonb,text)   from public, anon, authenticated;
revoke all on function public.ts_admin_ai_pending_reject(bigint,text)              from public, anon, authenticated;
revoke all on function public.ts_admin_ai_pending_count()                          from public, anon, authenticated;
grant execute on function public.ts_admin_ai_pending_create(text,jsonb,jsonb,text)  to service_role;
grant execute on function public.ts_admin_ai_pending_list(text,int,int,text,boolean)             to service_role;
grant execute on function public.ts_admin_ai_pending_get(bigint)                    to service_role;
grant execute on function public.ts_admin_ai_pending_claim(bigint,text)             to service_role;
grant execute on function public.ts_admin_ai_pending_finish(bigint,text,jsonb,text) to service_role;
grant execute on function public.ts_admin_ai_pending_reject(bigint,text)            to service_role;
grant execute on function public.ts_admin_ai_pending_count()                        to service_role;

-- 실행 중 서버 함수가 죽어 running 으로 남은 요청을 실패로 돌린다. 목록을 읽기 전에 admin-api 가 부른다.
create or replace function public.ts_admin_ai_pending_expire_running(p_minutes int default 10)
returns int language sql security definer set search_path = public as $$
  with x as (
    update public.ai_pending_actions
       set status = 'failed', error = coalesce(error, '실행 결과를 확인하지 못했습니다(응답 없이 시간이 지남). 실제로 바뀌었는지 해당 화면에서 확인해 주세요.')
     where status = 'running' and decided_at < now() - make_interval(mins => greatest(p_minutes, 1))
    returning 1)
  select count(*)::int from x;
$$;
revoke all on function public.ts_admin_ai_pending_expire_running(int) from public, anon, authenticated;
grant execute on function public.ts_admin_ai_pending_expire_running(int) to service_role;

-- ---------------------------------------------------------------------------
-- 프로젝트 정보 — 운영 콘솔·고객센터 창에서 이 프로젝트를 나타내는 색·이름·아이콘(콘솔 "설정 › 프로젝트 정보")
-- ---------------------------------------------------------------------------
-- 운영자가 엉뚱한 게임에서 작업하지 않도록 메뉴·상단 띠·확인 창에 게임마다 다른 색을 쓴다.
-- 색·아이콘이 null 이면 콘솔 코드의 기본색·이름 첫 글자를 쓴다. 이름은 기본값이 없어 운영자가 꼭 정한다.
-- icon 은 콘솔이 128px 로 줄여 보낸 그림(data URL)이다. 로그인 전 화면에서도 읽으므로 파일 저장소를 두지 않았다.
create table if not exists public.ts_admin_console_settings (
  id           int primary key default 1 check (id = 1),
  color        text check (color ~ '^#[0-9a-f]{6}$'),
  display_name text check (char_length(display_name) between 1 and 40),
  icon         text check (icon ~ '^data:image/(png|jpeg|webp);base64,' and length(icon) <= 120000),
  activated_at timestamptz,
  updated_at   timestamptz not null default now(),
  updated_by   text
);

-- 색만 있던 시절에 만든 표에 칸을 더한다.
alter table public.ts_admin_console_settings
  add column if not exists display_name text check (char_length(display_name) between 1 and 40),
  add column if not exists icon         text check (icon ~ '^data:image/(png|jpeg|webp);base64,' and length(icon) <= 120000);

-- 콘솔에 보이는 프로젝트인지. 새로 설치한 프로젝트는 대기(null)로 숨겨 두고, 마스터가 콘솔의 "새 프로젝트 만들기"에서
-- 이름을 정하는 순간 켠다. 이 칸이 생기기 전부터 쓰던 프로젝트는 이름이 정해져 있으니 그때부터 쓰던 것으로 본다 —
-- 설치를 다시 돌려도 운영 중인 게임이 콘솔에서 사라지지 않게.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'ts_admin_console_settings'
                    and column_name = 'activated_at') then
    alter table public.ts_admin_console_settings add column activated_at timestamptz;
    update public.ts_admin_console_settings set activated_at = updated_at where display_name is not null;
  end if;
end $$;

insert into public.ts_admin_console_settings (id) values (1) on conflict (id) do nothing;

alter table public.ts_admin_console_settings enable row level security;
-- [의도적] 정책 없음 — service_role 전용.

comment on table public.ts_admin_console_settings is
  '프로젝트 정보(행 하나, 콘솔 "설정 › 프로젝트 정보"). color=콘솔 색(#rrggbb 소문자), display_name=콘솔에 보이는 프로젝트 이름, icon=프로젝트 아이콘(data URL), activated_at=콘솔에 꺼낸 시각(null 이면 대기 — 콘솔 목록에 안 보임). 색·아이콘 null 은 콘솔 기본값, 이름 null 은 아직 안 정한 것.';

create or replace function public.ts_admin_console_settings_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
           (select jsonb_build_object('color', c.color, 'display_name', c.display_name, 'icon', c.icon,
                                      'active', c.activated_at is not null, 'activated_at', c.activated_at,
                                      'updated_at', c.updated_at, 'updated_by', c.updated_by)
              from public.ts_admin_console_settings c where c.id = 1),
           jsonb_build_object('color', null, 'display_name', null, 'icon', null, 'active', false, 'activated_at', null,
                              'updated_at', null, 'updated_by', null));
$$;

-- 대기 중인 프로젝트를 콘솔에 꺼낸다(콘솔 "새 프로젝트 만들기", 마스터 전용). 이름은 꼭 정한다.
create or replace function public.ts_admin_project_activate(
  p_display_name text,
  p_color        text default null,
  p_by           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name  text := nullif(btrim(coalesce(p_display_name, '')), '');
  v_color text := nullif(lower(btrim(coalesce(p_color, ''))), '');
  v_row   public.ts_admin_console_settings%rowtype;
begin
  if v_name is null then
    raise exception 'console_name_required';
  end if;
  if char_length(v_name) > 40 then
    raise exception 'console_name_too_long';
  end if;
  if v_color is not null and v_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'console_color_invalid';
  end if;

  insert into public.ts_admin_console_settings (id) values (1) on conflict (id) do nothing;
  select * into v_row from public.ts_admin_console_settings where id = 1 for update;
  if v_row.activated_at is not null then
    raise exception 'project_already_active';
  end if;

  update public.ts_admin_console_settings
     set display_name = v_name,
         color        = coalesce(v_color, color),
         activated_at = now(),
         updated_at   = now(),
         updated_by   = p_by
   where id = 1;

  return public.ts_admin_console_settings_get();
end;
$$;

create or replace function public.ts_admin_console_identity_update(
  p_display_name text,
  p_icon         text,
  p_by           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := nullif(btrim(coalesce(p_display_name, '')), '');
  v_icon text := nullif(btrim(coalesce(p_icon, '')), '');
begin
  -- 이름은 기본값이 없어 운영자가 꼭 정한다. 아직 정하지 않은 새 프로젝트만 표에 null 로 남는다.
  if v_name is null then
    raise exception 'console_name_required';
  end if;
  if char_length(v_name) > 40 then
    raise exception 'console_name_too_long';
  end if;
  if v_icon is not null and (v_icon !~ '^data:image/(png|jpeg|webp);base64,' or length(v_icon) > 120000) then
    raise exception 'console_icon_invalid';
  end if;

  insert into public.ts_admin_console_settings (id, display_name, icon, updated_at, updated_by)
  values (1, v_name, v_icon, now(), p_by)
  on conflict (id) do update
    set display_name = excluded.display_name,
        icon         = excluded.icon,
        updated_at   = now(),
        updated_by   = excluded.updated_by;

  return public.ts_admin_console_settings_get();
end;
$$;

create or replace function public.ts_admin_console_settings_update(
  p_color text,
  p_by    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_color text := nullif(lower(btrim(coalesce(p_color, ''))), '');
begin
  if v_color is not null and v_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'console_color_invalid';
  end if;

  insert into public.ts_admin_console_settings (id, color, updated_at, updated_by)
  values (1, v_color, now(), p_by)
  on conflict (id) do update
    set color      = excluded.color,
        updated_at = now(),
        updated_by = excluded.updated_by;

  return public.ts_admin_console_settings_get();
end;
$$;

comment on function public.ts_admin_console_settings_get() is
  '게임 정보 조회. admin-api 가 로그인 전 화면에도 색을 보여 주려고 인증 없이 부른다. service_role 전용.';
comment on function public.ts_admin_console_settings_update(text, text) is
  '콘솔 색 변경(#rrggbb, 빈 값이면 기본색으로). 형식이 틀리면 console_color_invalid. service_role 전용.';
comment on function public.ts_admin_console_identity_update(text, text, text) is
  '콘솔에 보이는 게임 이름·아이콘 변경(빈 값이면 기본값으로). 이름 40자 초과는 console_name_too_long, 그림 형식·크기가 틀리면 console_icon_invalid. service_role 전용.';

revoke all on table    public.ts_admin_console_settings from anon, authenticated;
revoke all on function public.ts_admin_console_settings_get()                       from public, anon, authenticated;
revoke all on function public.ts_admin_console_settings_update(text, text)          from public, anon, authenticated;
revoke all on function public.ts_admin_console_identity_update(text, text, text)    from public, anon, authenticated;
revoke all on function public.ts_admin_project_activate(text, text, text)           from public, anon, authenticated;
grant execute on function public.ts_admin_console_settings_get()                    to service_role;
grant execute on function public.ts_admin_console_settings_update(text, text)       to service_role;
grant execute on function public.ts_admin_console_identity_update(text, text, text) to service_role;
grant execute on function public.ts_admin_project_activate(text, text, text)        to service_role;

comment on function public.ts_admin_project_activate(text, text, text) is
  '대기 중인 프로젝트를 콘솔에 꺼낸다(이름 필수, 색은 선택). 이미 꺼낸 프로젝트면 project_already_active. service_role 전용.';

-- ---------------------------------------------------------------------------
-- 콘솔 로그인 표 서명 비밀값 — admin-api 가 운영자 로그인 표를 서명한다.
-- 설치 때 무작위로 만들어 Vault 에 둔다 — 새 프로젝트는 Supabase Secrets 에 따로 넣지 않는다.
-- admin-api 는 Secrets 의 ADMIN_SESSION_SECRET 을 먼저 쓴다(이미 넣어 둔 게임은 그 값 그대로 — 바꾸면
-- 운영자가 모두 다시 로그인해야 한다). 이미 있으면 다시 만들지 않는다.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'admin_session_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'admin_session_secret',
      '운영 콘솔 로그인 표 서명용. admin-api 전용.');
  end if;
end $$;

create or replace function public.ts_admin_session_secret()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'admin_session_secret';
$$;

comment on function public.ts_admin_session_secret() is
  '운영 콘솔 로그인 표 서명 비밀값(복호화). admin-api 전용 — service_role 만.';

revoke all on function public.ts_admin_session_secret() from public, anon, authenticated;
grant execute on function public.ts_admin_session_secret() to service_role;

notify pgrst, 'reload schema';


-- #############################################################################
-- 17. 쿠폰
-- #############################################################################

-- 쿠폰 기능을 제공합니다.
-- 쿠폰 정의·발급은 운영(service_role)이 하고, 게임은 코드를 보내 사용하는 것만 합니다.
-- 보상은 게임에 직접 주지 않고 우편(mails)으로 넣습니다 — 실제 지급은 우편 받기 경로(서버 지급·게임의 우편 아이템 핸들러)를 그대로 씁니다.
--
-- 쿠폰은 두 종류입니다.
--   normal  : 발급 수량만큼 랜덤 코드를 만들고, 코드 1개당 1회만 쓸 수 있습니다.
--   keyword : 운영자가 코드를 직접 정하고, 최대 횟수까지 여러 명이 씁니다(한 플레이어는 1회).
--
-- =============================================================================
-- 쿠폰 — coupons + coupon_codes + coupon_redemptions + RPC
-- 선행: 02_profiles.sql(user_profiles), 06_mails.sql(mails), 12_admin_mail.sql(game_items)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- coupons — 쿠폰 정의. 보상·유효기간·사용 규칙이 모두 이 행의 데이터다.
--   expires_at 이 null 이면 무기한, max_uses 가 null 이면 무제한(keyword 전용).
-- ---------------------------------------------------------------------------
create table if not exists public.coupons (
  id                uuid        primary key default gen_random_uuid(),
  kind              text        not null default 'normal',
  title             text        not null default '',
  content           text        not null default '',
  category          text        not null default 'default',
  items             jsonb,
  localized         jsonb,
  expires_at        timestamptz,
  mail_expires_days int         not null default 7,
  max_uses          int,
  used_count        int         not null default 0,
  is_active         boolean     not null default true,
  created_by        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

alter table public.coupons add column if not exists kind              text        not null default 'normal';
alter table public.coupons add column if not exists title             text        not null default '';
alter table public.coupons add column if not exists content           text        not null default '';
alter table public.coupons add column if not exists category          text        not null default 'default';
alter table public.coupons add column if not exists items             jsonb;
alter table public.coupons add column if not exists localized         jsonb;
alter table public.coupons add column if not exists expires_at        timestamptz;
alter table public.coupons add column if not exists mail_expires_days int         not null default 7;
alter table public.coupons add column if not exists max_uses          int;
alter table public.coupons add column if not exists used_count        int         not null default 0;
alter table public.coupons add column if not exists is_active         boolean     not null default true;
alter table public.coupons add column if not exists created_by        text;
alter table public.coupons add column if not exists created_at        timestamptz not null default now();
alter table public.coupons add column if not exists updated_at        timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'coupons_kind_chk') then
    alter table public.coupons
      add constraint coupons_kind_chk check (kind in ('normal', 'keyword'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'coupons_mail_expires_days_chk') then
    alter table public.coupons
      add constraint coupons_mail_expires_days_chk check (mail_expires_days > 0);
  end if;
end $$;

create index if not exists coupons_active_idx  on public.coupons (is_active, expires_at);
create index if not exists coupons_created_idx on public.coupons (created_at desc);

comment on table  public.coupons is
  '쿠폰 정의. 보상은 items(jsonb 배열 [{key,count}])이며 사용 시 mails 로 지급된다. kind=normal 은 코드 1회, keyword 는 1인 1회.';
comment on column public.coupons.expires_at is '쿠폰 사용 마감. null 이면 무기한.';
comment on column public.coupons.max_uses   is 'keyword 전용 최대 사용 횟수. null 이면 무제한.';
comment on column public.coupons.mail_expires_days is '지급 우편의 수령 기한(일). 쿠폰 만료와 별개다.';

-- ---------------------------------------------------------------------------
-- coupon_codes — 발급된 코드. normal 은 수량만큼, keyword 는 1개.
--   코드는 항상 대문자로 정규화해 저장한다(입력도 대문자로 맞춰 비교).
-- ---------------------------------------------------------------------------
create table if not exists public.coupon_codes (
  code       text        primary key,
  coupon_id  uuid        not null references public.coupons(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.coupon_codes add column if not exists created_at timestamptz not null default now();

create index if not exists coupon_codes_coupon_idx on public.coupon_codes (coupon_id);

comment on table public.coupon_codes is '발급된 쿠폰 코드. 대문자 정규화. 쿠폰 삭제 시 함께 삭제된다.';

-- ---------------------------------------------------------------------------
-- coupon_redemptions — 사용 이력 전체.
--   중복 사용 차단을 이 테이블의 부분 유니크 인덱스로 표현한다. 종류마다 규칙이 다르므로
--   kind 를 비정규화해 둔다.
--     normal  : 코드 1개는 한 번만       → unique (code)
--     keyword : 한 플레이어는 1회         → unique (coupon_id, account_id)
--   normal 은 같은 쿠폰의 다른 코드를 여러 장 받았다면 각각 쓸 수 있다(코드 = 개별 선물).
-- ---------------------------------------------------------------------------
create table if not exists public.coupon_redemptions (
  id          bigserial   primary key,
  coupon_id   uuid        not null references public.coupons(id) on delete cascade,
  code        text        not null,
  kind        text        not null,
  account_id  uuid        not null,
  user_id     text        not null default '',
  mail_id     uuid,
  redeemed_at timestamptz not null default now()
);

alter table public.coupon_redemptions add column if not exists kind        text        not null default 'normal';
alter table public.coupon_redemptions add column if not exists user_id     text        not null default '';
alter table public.coupon_redemptions add column if not exists mail_id     uuid;
alter table public.coupon_redemptions add column if not exists redeemed_at timestamptz not null default now();

create unique index if not exists coupon_redemptions_code_uidx
  on public.coupon_redemptions (code) where kind = 'normal';
create unique index if not exists coupon_redemptions_keyword_uidx
  on public.coupon_redemptions (coupon_id, account_id) where kind = 'keyword';

create index if not exists coupon_redemptions_coupon_idx  on public.coupon_redemptions (coupon_id, redeemed_at desc);
create index if not exists coupon_redemptions_account_idx on public.coupon_redemptions (account_id, redeemed_at desc);

comment on table public.coupon_redemptions is
  '쿠폰 사용 이력. 부분 유니크 인덱스가 중복 사용을 막는다(normal=코드 1회, keyword=1인 1회).';

-- ---------------------------------------------------------------------------
-- 권한 — 세 테이블 모두 클라이언트 직접 접근 없음. 사용은 ts_coupon_redeem RPC 로만.
-- ---------------------------------------------------------------------------
alter table public.coupons            enable row level security;
alter table public.coupon_codes       enable row level security;
alter table public.coupon_redemptions enable row level security;

revoke all on table public.coupons            from anon, authenticated;
revoke all on table public.coupon_codes       from anon, authenticated;
revoke all on table public.coupon_redemptions from anon, authenticated;


-- =============================================================================
-- 클라이언트 RPC
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_coupon_redeem — 쿠폰 사용. 성공하면 보상 우편이 생성된다.
--   실패 사유: coupon_not_found · coupon_inactive · coupon_expired
--              coupon_already_used · coupon_exhausted
--   [주의] 위 사유는 예외로 끝내지 않고 PostgREST 오류와 같은 꼴의 본문 + 상태 400 을 "값으로" 돌려준다.
--          예외로 끝내면 트랜잭션째 되돌려져 요청 제한(10절)의 시도 수까지 사라지고, 틀린 코드를 수백 번 넣는
--          대입 공격을 셀 수 없다(2026-10-29 사용자 결정). 앱이 받는 응답은 예외 때와 같아 SDK 는 그대로다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_coupon_redeem(text);

-- 실제 사용 처리. 계정을 받는다 — 게임은 아래 ts_coupon_redeem 이 로그인 계정으로, 고객센터 창은 support-api 가
-- 확인한 계정으로 부른다(service_role 전용). 실패는 위 사유로 예외를 던진다.
create or replace function public.ts_coupon_redeem_as(p_uid uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := p_uid;
  v_user   text;
  v_code   text;
  c        public.coupons%rowtype;
  v_red_id bigint;
  v_mail   uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  v_code := upper(btrim(coalesce(p_code, '')));
  if v_code = '' then
    raise exception 'coupon_not_found';
  end if;

  select cp.* into c
    from public.coupon_codes cc
    join public.coupons cp on cp.id = cc.coupon_id
   where cc.code = v_code;
  if not found then
    raise exception 'coupon_not_found';
  end if;

  if not c.is_active then
    raise exception 'coupon_inactive';
  end if;
  if c.expires_at is not null and c.expires_at <= now() then
    raise exception 'coupon_expired';
  end if;

  select p.user_id into v_user from public.user_profiles p where p.account_id = v_uid;
  v_user := coalesce(v_user, v_uid::text);

  -- 이력을 먼저 넣어 중복 사용을 유니크 인덱스로 잡는다.
  -- 뒤에서 예외가 나면 블록 전체가 롤백되므로 이력만 남는 일은 없다.
  begin
    insert into public.coupon_redemptions (coupon_id, code, kind, account_id, user_id)
    values (c.id, v_code, c.kind, v_uid, v_user)
    returning id into v_red_id;
  exception when unique_violation then
    raise exception 'coupon_already_used';
  end;

  -- 키워드는 최대 횟수를 원자적으로 확인·증가한다(동시 요청에서 초과 지급 방지).
  if c.kind = 'keyword' then
    update public.coupons
       set used_count = used_count + 1, updated_at = now()
     where id = c.id
       and (max_uses is null or used_count < max_uses);
    if not found then
      raise exception 'coupon_exhausted';
    end if;
  else
    update public.coupons
       set used_count = used_count + 1, updated_at = now()
     where id = c.id;
  end if;

  -- 발신자 이름은 저장하지 않는다. sender_type='system' 이면 게임이 자기 로케일로 표기하므로
  -- DB에 특정 언어 문자열을 박으면 다른 언어권 플레이어에게 그대로 나간다.
  insert into public.mails
    (account_id, user_id, sender_type, title, content,
     expires_at, created_at, items, category, localized)
  values
    (v_uid, v_user, 'system', c.title, c.content,
     now() + make_interval(days => c.mail_expires_days), now(), c.items, c.category, c.localized)
  returning id into v_mail;

  update public.coupon_redemptions set mail_id = v_mail where id = v_red_id;

  return jsonb_build_object('mail_id', v_mail);
end;
$$;

comment on function public.ts_coupon_redeem_as(uuid, text) is
  '쿠폰 사용 처리(계정 지정). 게임은 ts_coupon_redeem, 고객센터 창은 support-api 가 부른다. service_role 전용.';
revoke all on function public.ts_coupon_redeem_as(uuid, text) from public, anon, authenticated;
grant execute on function public.ts_coupon_redeem_as(uuid, text) to service_role;

create or replace function public.ts_coupon_redeem(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  -- 이 블록 안의 쓰기(이력·횟수·우편)는 실패하면 블록째 되돌려진다 — 요청 제한의 시도 수는 블록 밖이라 남는다.
  begin
    return public.ts_coupon_redeem_as(v_uid, p_code);
  exception when raise_exception then
    if sqlerrm not in ('coupon_not_found', 'coupon_inactive', 'coupon_expired', 'coupon_already_used', 'coupon_exhausted') then
      raise;
    end if;
    perform set_config('response.status', '400', true);
    return jsonb_build_object('code', 'P0001', 'message', sqlerrm, 'details', null, 'hint', null);
  end;
end;
$$;

comment on function public.ts_coupon_redeem(text) is
  '쿠폰 사용. 코드 검증 후 보상을 우편으로 지급하고 이력을 남긴다. 중복 사용은 부분 유니크 인덱스로 차단.';

revoke all on function public.ts_coupon_redeem(text) from public, anon;
grant execute on function public.ts_coupon_redeem(text) to authenticated;


-- =============================================================================
-- 운영자 RPC (service_role 전용)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_admin_coupon_create — 쿠폰 생성. kind 로 분기한다.
--   normal  : p_prefix + 랜덤 p_random_len 자리로 p_quantity 개 생성
--   keyword : p_code 1개 생성, p_max_uses 로 최대 횟수 지정(null=무제한)
--   랜덤 문자셋에서 혼동하기 쉬운 0·O·1·I 는 뺀다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_admin_coupon_create(text,text,text,text,text,jsonb,jsonb,timestamptz,int,boolean,text,int,text,int,int,text);
drop function if exists public.ts_admin_coupon_create(text,text,text,text,jsonb,jsonb,timestamptz,int,boolean,text,int,text,int,int,text);

create or replace function public.ts_admin_coupon_create(
  p_kind              text,
  p_title             text,
  p_content           text    default '',
  p_category          text    default 'default',
  p_items             jsonb   default null,
  p_localized         jsonb   default null,
  p_expires_at        timestamptz default null,
  p_mail_expires_days int     default 7,
  p_is_active         boolean default true,
  p_code              text    default null,
  p_max_uses          int     default null,
  p_prefix            text    default '',
  p_random_len        int     default 6,
  p_quantity          int     default 1,
  p_created_by        text    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charset  constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_id       uuid;
  v_key      text;
  v_cnt      text;
  v_prefix   text;
  v_code     text;
  v_made     int := 0;
  v_attempts int := 0;
  v_max_try  int;
  i          int;
begin
  if p_kind not in ('normal', 'keyword') then
    raise exception 'invalid_coupon_kind: %', p_kind;
  end if;
  if coalesce(btrim(p_title), '') = '' then
    raise exception 'title_empty';
  end if;
  if coalesce(p_mail_expires_days, 0) <= 0 then
    raise exception 'invalid_mail_expires_days';
  end if;

  -- 보상 아이템은 카탈로그에 있는 키만 허용한다(우편 발송과 같은 규칙).
  if p_items is not null then
    if jsonb_typeof(p_items) <> 'array' then
      raise exception 'items_not_array';
    end if;
    for v_key, v_cnt in
      select e->>'key', e->>'count' from jsonb_array_elements(p_items) e
    loop
      if coalesce(btrim(v_key), '') = '' then
        raise exception 'item_key_empty';
      end if;
      if v_cnt !~ '^[0-9]+$' or v_cnt::bigint <= 0 then
        raise exception 'item_count_invalid: %', v_key;
      end if;
      if not exists (select 1 from public.game_items g where g.key = v_key) then
        raise exception 'unknown_item_key: %', v_key;
      end if;
    end loop;
  end if;

  insert into public.coupons
    (kind, title, content, category, items, localized,
     expires_at, mail_expires_days, max_uses, is_active, created_by)
  values
    (p_kind, btrim(p_title), coalesce(p_content, ''),
     coalesce(nullif(btrim(p_category), ''), 'default'), p_items, p_localized,
     p_expires_at, p_mail_expires_days,
     case when p_kind = 'keyword' then p_max_uses else null end,
     coalesce(p_is_active, true), p_created_by)
  returning id into v_id;

  if p_kind = 'keyword' then
    v_code := upper(btrim(coalesce(p_code, '')));
    if v_code = '' then
      raise exception 'coupon_code_required';
    end if;
    if v_code !~ '^[A-Z0-9_-]+$' then
      raise exception 'invalid_coupon_code: %', v_code;
    end if;
    if exists (select 1 from public.coupon_codes where code = v_code) then
      raise exception 'coupon_code_taken: %', v_code;
    end if;

    insert into public.coupon_codes (code, coupon_id) values (v_code, v_id);
    return jsonb_build_object('coupon_id', v_id, 'code', v_code, 'issued', 1);
  end if;

  -- normal — 접두사 + 랜덤
  if coalesce(p_quantity, 0) <= 0 then
    raise exception 'invalid_quantity';
  end if;
  if coalesce(p_random_len, 0) <= 0 then
    raise exception 'invalid_random_len';
  end if;

  v_prefix := upper(btrim(coalesce(p_prefix, '')));
  if v_prefix <> '' and v_prefix !~ '^[A-Z0-9_-]+$' then
    raise exception 'invalid_coupon_prefix: %', v_prefix;
  end if;

  -- 충돌로 무한 반복하지 않도록 시도 횟수를 제한한다.
  v_max_try := greatest(p_quantity * 20, 1000);

  while v_made < p_quantity and v_attempts < v_max_try loop
    v_code := v_prefix;
    for i in 1..p_random_len loop
      v_code := v_code || substr(v_charset, 1 + floor(random() * length(v_charset))::int, 1);
    end loop;

    insert into public.coupon_codes (code, coupon_id)
    values (v_code, v_id)
    on conflict (code) do nothing;

    if found then
      v_made := v_made + 1;
    end if;
    v_attempts := v_attempts + 1;
  end loop;

  if v_made < p_quantity then
    raise exception 'coupon_code_space_exhausted: made % of %', v_made, p_quantity;
  end if;

  return jsonb_build_object('coupon_id', v_id, 'issued', v_made);
end;
$$;

comment on function public.ts_admin_coupon_create(text,text,text,text,jsonb,jsonb,timestamptz,int,boolean,text,int,text,int,int,text) is
  '쿠폰 생성(어드민). normal 은 접두사+랜덤으로 수량만큼, keyword 는 지정 코드 1개. items 는 game_items 검증.';

revoke all on function public.ts_admin_coupon_create(text,text,text,text,jsonb,jsonb,timestamptz,int,boolean,text,int,text,int,int,text) from public, anon, authenticated;
grant execute on function public.ts_admin_coupon_create(text,text,text,text,jsonb,jsonb,timestamptz,int,boolean,text,int,text,int,int,text) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_coupon_update — 쿠폰 수정. 코드는 바꾸지 않는다(이미 배포됐을 수 있음).
-- ---------------------------------------------------------------------------
drop function if exists public.ts_admin_coupon_update(uuid,text,text,text,text,jsonb,jsonb,timestamptz,int,int,boolean);
drop function if exists public.ts_admin_coupon_update(uuid,text,text,text,jsonb,jsonb,timestamptz,int,int,boolean);

create or replace function public.ts_admin_coupon_update(
  p_id                uuid,
  p_title             text,
  p_content           text    default '',
  p_category          text    default 'default',
  p_items             jsonb   default null,
  p_localized         jsonb   default null,
  p_expires_at        timestamptz default null,
  p_mail_expires_days int     default 7,
  p_max_uses          int     default null,
  p_is_active         boolean default true
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text;
  v_key  text;
  v_cnt  text;
begin
  select kind into v_kind from public.coupons where id = p_id;
  if not found then
    raise exception 'coupon_not_found';
  end if;
  if coalesce(btrim(p_title), '') = '' then
    raise exception 'title_empty';
  end if;
  if coalesce(p_mail_expires_days, 0) <= 0 then
    raise exception 'invalid_mail_expires_days';
  end if;

  if p_items is not null then
    if jsonb_typeof(p_items) <> 'array' then
      raise exception 'items_not_array';
    end if;
    for v_key, v_cnt in
      select e->>'key', e->>'count' from jsonb_array_elements(p_items) e
    loop
      if coalesce(btrim(v_key), '') = '' then
        raise exception 'item_key_empty';
      end if;
      if v_cnt !~ '^[0-9]+$' or v_cnt::bigint <= 0 then
        raise exception 'item_count_invalid: %', v_key;
      end if;
      if not exists (select 1 from public.game_items g where g.key = v_key) then
        raise exception 'unknown_item_key: %', v_key;
      end if;
    end loop;
  end if;

  update public.coupons
     set title             = btrim(p_title),
         content           = coalesce(p_content, ''),
         category          = coalesce(nullif(btrim(p_category), ''), 'default'),
         items             = p_items,
         localized         = p_localized,
         expires_at        = p_expires_at,
         mail_expires_days = p_mail_expires_days,
         max_uses          = case when v_kind = 'keyword' then p_max_uses else null end,
         is_active         = coalesce(p_is_active, true),
         updated_at        = now()
   where id = p_id;
end;
$$;

comment on function public.ts_admin_coupon_update(uuid,text,text,text,jsonb,jsonb,timestamptz,int,int,boolean) is
  '쿠폰 수정(어드민). 발급된 코드는 건드리지 않는다.';

revoke all on function public.ts_admin_coupon_update(uuid,text,text,text,jsonb,jsonb,timestamptz,int,int,boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_coupon_update(uuid,text,text,text,jsonb,jsonb,timestamptz,int,int,boolean) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_coupon_delete — 쿠폰 삭제. 코드·이력도 함께 사라진다(cascade).
-- ---------------------------------------------------------------------------
drop function if exists public.ts_admin_coupon_delete(uuid);

create or replace function public.ts_admin_coupon_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.coupons where id = p_id;
  if not found then
    raise exception 'coupon_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_coupon_delete(uuid) is
  '쿠폰 삭제(어드민). coupon_codes·coupon_redemptions 도 cascade 로 함께 삭제된다.';

revoke all on function public.ts_admin_coupon_delete(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_coupon_delete(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_coupon_list · ts_admin_coupon_codes — 운영 콘솔 쿠폰 목록·발급 코드
-- ---------------------------------------------------------------------------
-- 라이브 DB 에만 있고 이 파일에 빠져 있던 것을 옮겨 왔다(2026-10-23) — 없으면 새 프로젝트에서 콘솔 쿠폰 화면이 안 열린다.
create or replace function public.ts_admin_coupon_list(p_search text default '')
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'title', c.title, 'content', c.content,
    'category', c.category, 'items', c.items, 'localized', c.localized,
    'expires_at', c.expires_at, 'mail_expires_days', c.mail_expires_days,
    'max_uses', c.max_uses, 'used_count', c.used_count, 'is_active', c.is_active,
    'created_by', c.created_by, 'created_at', c.created_at,
    'code', (select cc.code from public.coupon_codes cc where cc.coupon_id = c.id and c.kind = 'keyword' limit 1),
    'issued_count', (select count(*) from public.coupon_codes cc where cc.coupon_id = c.id)
  ) order by c.created_at desc), '[]'::jsonb)
  from public.coupons c
  where coalesce(btrim(p_search), '') = '' or c.title ilike '%' || btrim(p_search) || '%';
$$;

-- 코드마다 사용 이력을 붙인다. 키워드 쿠폰은 코드 하나를 여러 명이 쓰므로 사용한 사람 수만큼 줄이 나온다.
-- p_limit 는 돌려주는 줄 수 상한이다 — 코드만 세면 키워드 쿠폰은 쓴 사람 수만큼(수만 줄) 나온다.
-- CSV 내려받기는 크게 넘긴다.
create or replace function public.ts_admin_coupon_codes(p_coupon_id uuid, p_limit int default 500)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'code', t.code, 'redeemed_at', t.redeemed_at, 'account_id', t.account_id, 'user_id', t.user_id
  ) order by t.code, t.redeemed_at), '[]'::jsonb)
  from (
    select cc.code, r.redeemed_at, r.account_id, r.user_id
      from (
        select code from public.coupon_codes where coupon_id = p_coupon_id order by code limit p_limit
      ) cc
      left join public.coupon_redemptions r on r.code = cc.code and r.coupon_id = p_coupon_id
     order by cc.code, r.redeemed_at
     limit p_limit
  ) t;
$$;

revoke all on function public.ts_admin_coupon_list(text)       from public, anon, authenticated;
revoke all on function public.ts_admin_coupon_codes(uuid, int) from public, anon, authenticated;
grant execute on function public.ts_admin_coupon_list(text)       to service_role;
grant execute on function public.ts_admin_coupon_codes(uuid, int) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_player_coupons — 플레이어 1명의 쿠폰 사용 이력(최근 순)
-- ---------------------------------------------------------------------------
-- 쿠폰을 지우면 이력도 함께 사라진다(cascade) — 여기 안 보이면 지운 쿠폰일 수 있다.
create or replace function public.ts_admin_player_coupons(p_account_id uuid, p_limit int default 100)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.redeemed_at desc), '[]'::jsonb)
    from (
      select r.code, r.kind, c.title, r.mail_id, r.redeemed_at
        from public.coupon_redemptions r
        join public.coupons c on c.id = r.coupon_id
       where r.account_id = p_account_id
       order by r.redeemed_at desc
       limit least(500, greatest(1, coalesce(p_limit, 100)))
    ) t;
$$;

comment on function public.ts_admin_player_coupons(uuid,int) is '플레이어 1명의 쿠폰 사용 이력. service_role 전용.';
revoke all on function public.ts_admin_player_coupons(uuid,int) from public, anon, authenticated;
grant execute on function public.ts_admin_player_coupons(uuid,int) to service_role;

-- ts_admin_game_item_usage — 아이템 키마다 아직 플레이어에게 갈 곳이 몇 개인지(운영 콘솔 아이템 카탈로그).
-- 지급이 막힌 아이템(필드 없음·형식 다름)을 회수할지 고칠지 정하라고 센다. 우편·예약·쿠폰을 모두 보므로
-- 12·13절(우편)이 아니라 쿠폰 뒤에 둔다. 우편 표에 items 색인이 없어 키마다 남은 우편을 훑는다 — 화면은 막힌 키만 넘긴다.
create or replace function public.ts_admin_game_item_usage(p_keys text[])
returns table (key text, pending_mails bigint, open_batches bigint, active_schedules bigint, active_coupons bigint)
language sql
stable
security definer
set search_path = public
as $$
  select k,
         (select count(*) from public.mails m
           where m.items_claimed_at is null and m.deleted_at is null and m.expires_at > now()
             and m.items @> jsonb_build_array(jsonb_build_object('key', k))),
         (select count(*) from public.mail_batches b
           where b.open_until > now() and b.recalled_at is null
             and b.items @> jsonb_build_array(jsonb_build_object('key', k))),
         (select count(*) from public.mail_schedules s
           where s.is_active and s.items @> jsonb_build_array(jsonb_build_object('key', k))),
         (select count(*) from public.coupons c
           where c.is_active and (c.expires_at is null or c.expires_at > now())
             and c.items @> jsonb_build_array(jsonb_build_object('key', k)))
    from unnest(coalesce(p_keys, '{}'::text[])) k
$$;

comment on function public.ts_admin_game_item_usage(text[]) is
  '아이템 키마다 안 받은 우편·배달 중인 발송·켜진 예약·쓸 수 있는 쿠폰 수(어드민 전용).';
revoke all on function public.ts_admin_game_item_usage(text[]) from public, anon, authenticated;
grant execute on function public.ts_admin_game_item_usage(text[]) to service_role;


notify pgrst, 'reload schema';


-- #############################################################################
-- 18. 채팅
-- #############################################################################

-- 게임 내 채팅을 제공합니다.
-- 채널 정의(chat_channels) + 메시지(chat_messages) + 뮤트(chat_mutes) 구조입니다.
--
-- 채널은 종류(kind)와 범위(scope_key) 두 축으로 갈립니다. 채널 행은 "정의"일 뿐이고,
-- 실제로 대화가 갈라지는 단위는 메시지의 scope_key 입니다.
--   global : scope_key = ''                  누구나 같은 방
--   server : scope_key = 서버 id             같은 서버끼리
--   group  : scope_key = 게임이 정한 키       길드·파티 (미구현)
--   direct : scope_key = 정렬된 계정쌍         귓속말 (미구현)
-- 서버가 늘어도 채널 행을 추가할 필요가 없습니다.
--
-- =============================================================================
-- 채팅 — chat_channels + chat_messages + chat_mutes + RPC
-- 선행: 01(game_servers, auth_user_server_id), 02(user_profiles, display_names)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- chat_channels — 채널 정의. 운영자가 Retool 에서 만들고 설정을 바꾼다.
--   slow_mode_seconds = 0 이면 도배 제한 없음. 값을 넣으면 그때부터 적용된다.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_channels (
  id                uuid        primary key default gen_random_uuid(),
  kind              text        not null default 'global',
  code              text        not null default '',
  display_name      text        not null default '',
  is_active         boolean     not null default true,
  slow_mode_seconds int         not null default 0,
  max_length        int         not null default 200,
  retention_days    int         not null default 7,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

alter table public.chat_channels add column if not exists kind              text        not null default 'global';
alter table public.chat_channels add column if not exists code              text        not null default '';
alter table public.chat_channels add column if not exists display_name      text        not null default '';
alter table public.chat_channels add column if not exists is_active         boolean     not null default true;
alter table public.chat_channels add column if not exists slow_mode_seconds int         not null default 0;
alter table public.chat_channels add column if not exists max_length        int         not null default 200;
alter table public.chat_channels add column if not exists retention_days    int         not null default 7;
alter table public.chat_channels add column if not exists created_at        timestamptz not null default now();
alter table public.chat_channels add column if not exists updated_at        timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chat_channels_kind_chk') then
    alter table public.chat_channels
      add constraint chat_channels_kind_chk check (kind in ('global','server','group','direct'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chat_channels_slow_chk') then
    alter table public.chat_channels
      add constraint chat_channels_slow_chk check (slow_mode_seconds >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chat_channels_len_chk') then
    alter table public.chat_channels
      add constraint chat_channels_len_chk check (max_length between 1 and 4000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chat_channels_retention_chk') then
    alter table public.chat_channels
      add constraint chat_channels_retention_chk check (retention_days > 0);
  end if;
end $$;

create unique index if not exists chat_channels_code_uidx on public.chat_channels (code);

comment on table  public.chat_channels is
  '채팅 채널 정의. 대화가 실제로 갈라지는 단위는 chat_messages.scope_key 다. 서버별 채널을 따로 만들 필요가 없다.';
comment on column public.chat_channels.slow_mode_seconds is '같은 사람의 연속 채팅 최소 간격(초). 0 이면 제한 없음.';
comment on column public.chat_channels.retention_days    is '메시지 보관 기간(일). 지난 메시지는 크론이 지운다.';

-- ---------------------------------------------------------------------------
-- chat_messages — 메시지. id 가 조회 커서다.
--   시각이 아니라 bigserial 을 커서로 쓰는 이유: 같은 시각의 메시지가 겹치면
--   경계에서 빠뜨리거나 중복해서 받는다.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_messages (
  id         bigserial   primary key,
  channel_id uuid        not null references public.chat_channels(id) on delete cascade,
  scope_key  text        not null default '',
  account_id   uuid        not null,
  user_id      text        not null default '',
  display_name text        not null default '',
  content      text        not null,
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  deleted_by   text
);

alter table public.chat_messages add column if not exists scope_key    text not null default '';
alter table public.chat_messages add column if not exists user_id      text not null default '';
alter table public.chat_messages add column if not exists display_name text not null default '';
alter table public.chat_messages add column if not exists deleted_at   timestamptz;
alter table public.chat_messages add column if not exists deleted_by   text;
-- 운영자 공지. 보낸 사람이 없어 account_id 는 0 UUID, 닉네임은 빈 값 — 게임은 is_notice 로 구분해 표시한다.
alter table public.chat_messages add column if not exists is_notice    boolean not null default false;

-- 쓰기가 잦은 테이블이라 인덱스를 최소로 둔다.
--   커서 조회는 항상 (채널, 범위, id > 커서) 형태고, 정리 작업은 채널별 created_at 범위다.
create index if not exists chat_messages_cursor_idx  on public.chat_messages (channel_id, scope_key, id);
create index if not exists chat_messages_cleanup_idx on public.chat_messages (channel_id, created_at);

-- 일일 채팅 개수 — 날짜(게임 시간대)·채널 종류별 보낸 메시지 수. 메시지는 채널 보관 기간이 지나면 지워지므로
-- 보낼 때 세어 둔다. 운영자 공지는 세지 않는다. 지우지 않는다.
-- shard: 같은 날·종류를 8줄로 나눠 센다 — 한 줄에 모든 메시지가 +1 하면 채팅이 몰릴 때 그 줄을 기다리느라 보내기가 밀린다.
create table if not exists public.chat_daily_stats (
  day      date     not null,
  kind     text     not null,
  shard    smallint not null default 0,
  messages integer  not null default 0,
  primary key (day, kind, shard)
);
alter table public.chat_daily_stats add column if not exists shard smallint not null default 0;
do $$
begin
  if not exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
                  where i.indrelid = 'public.chat_daily_stats'::regclass and i.indisprimary and a.attname = 'shard') then
    alter table public.chat_daily_stats drop constraint chat_daily_stats_pkey;
    alter table public.chat_daily_stats add primary key (day, kind, shard);
  end if;
end $$;
alter table public.chat_daily_stats enable row level security;
-- [의도적] 정책 없음 — 운영 콘솔이 ts_admin_chat_stats 로만 읽는다.
revoke all on table public.chat_daily_stats from anon, authenticated;

create or replace function public.ts_chat_count_daily()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_notice then return null; end if;
  insert into public.chat_daily_stats (day, kind, shard, messages)
  select (new.created_at at time zone public.ts_game_time_zone())::date, c.kind, (new.id % 8)::smallint, 1
    from public.chat_channels c where c.id = new.channel_id
  on conflict (day, kind, shard) do update set messages = public.chat_daily_stats.messages + 1;
  return null;
end;
$$;
revoke all on function public.ts_chat_count_daily() from public, anon, authenticated;

drop trigger if exists trg_chat_count_daily on public.chat_messages;
create trigger trg_chat_count_daily
after insert on public.chat_messages
for each row execute function public.ts_chat_count_daily();

-- 처음 설치할 때 이미 남아 있던 메시지도 센다(보관 기간 안의 것만 남아 있다). 이미 센 날·종류는 건드리지 않는다.
insert into public.chat_daily_stats (day, kind, shard, messages)
select x.day, x.kind, 0, x.n
  from (select (m.created_at at time zone public.ts_game_time_zone())::date as day, c.kind, count(*) as n
          from public.chat_messages m join public.chat_channels c on c.id = m.channel_id
         where not m.is_notice
         group by 1, 2) x
 where not exists (select 1 from public.chat_daily_stats s where s.day = x.day and s.kind = x.kind);

-- 콘솔 "통계 › 채팅" — 최근 p_days 일(게임 시간대 날짜)의 일일 채팅 개수, 채널 종류별(global·server·group·direct).
create or replace function public.ts_admin_chat_stats(p_days integer)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select least(365, greatest(1, coalesce(p_days, 30))) as days, (now() at time zone public.ts_game_time_zone())::date as today
  ),
  days as (
    select generate_series(p.today - p.days + 1, p.today, interval '1 day')::date as day from params p
  ),
  per_kind as (
    select s.day, s.kind, sum(s.messages)::bigint as messages
      from public.chat_daily_stats s, params p
     where s.day > p.today - p.days
     group by s.day, s.kind
  )
  select jsonb_build_object(
    'daily', coalesce((select jsonb_agg(jsonb_build_object(
                 'day', d.day,
                 'total', coalesce((select sum(k.messages) from per_kind k where k.day = d.day), 0),
                 'by_kind', coalesce((select jsonb_object_agg(k.kind, k.messages) from per_kind k where k.day = d.day), '{}'::jsonb))
               order by d.day) from days d), '[]'::jsonb),
    'first_day', (select min(day) from public.chat_daily_stats)
  );
$$;

comment on function public.ts_admin_chat_stats(integer) is '콘솔 통계 — 일일 채팅 개수(공지 제외), 채널 종류별. 게임 시간대 날짜. service_role 전용.';
revoke all on function public.ts_admin_chat_stats(integer) from public, anon, authenticated;
grant execute on function public.ts_admin_chat_stats(integer) to service_role;

comment on table public.chat_messages is
  '채팅 메시지. id 가 조회 커서. scope_key 로 전체·서버·길드·귓속말이 갈린다.';
comment on column public.chat_messages.scope_key is
  'global='''' · server=서버 id · group=게임이 정한 키 · direct=정렬된 계정쌍.';
comment on column public.chat_messages.display_name is
  '보낸 시점의 닉네임 스냅샷. 개명해도 과거 대화는 그때 이름으로 남는다. 조회에서 조인을 없애려는 목적도 있다.';

-- ---------------------------------------------------------------------------
-- chat_mutes — 채팅 차단. channel_id 가 null 이면 전 채널.
--   도배 제한(slow_mode)을 끈 상태에서 악용을 막는 실질적인 수단이다.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_mutes (
  id         bigserial   primary key,
  account_id uuid        not null,
  channel_id uuid        references public.chat_channels(id) on delete cascade,
  until      timestamptz not null,
  reason     text        not null default '',
  created_by text,
  created_at timestamptz not null default now()
);

create index if not exists chat_mutes_lookup_idx on public.chat_mutes (account_id, until desc);

comment on table public.chat_mutes is '채팅 차단. channel_id 가 null 이면 모든 채널에 적용된다.';

-- ---------------------------------------------------------------------------
-- 권한 — 클라이언트 직접 접근 없음. 발송·조회는 RPC 로만.
--   메시지를 테이블로 직접 열면 삭제된 메시지·다른 서버 대화가 새어 나간다.
-- ---------------------------------------------------------------------------
alter table public.chat_channels enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_mutes    enable row level security;

revoke all on table public.chat_channels from anon, authenticated;
revoke all on table public.chat_messages from anon, authenticated;
revoke all on table public.chat_mutes    from anon, authenticated;


-- =============================================================================
-- 내부 헬퍼
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_chat_scope_key — 채널 종류에 맞는 내 범위 키를 만든다.
--   호출자가 범위를 지정하지 못하게 서버에서 계산한다. 클라이언트가 넘기면
--   다른 서버 대화에 끼어들 수 있다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_chat_scope_key(p_kind text, p_uid uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_server uuid;
begin
  if p_kind = 'global' then
    return '';
  elsif p_kind = 'server' then
    select server_id into v_server from public.user_profiles where account_id = p_uid;
    if v_server is null then
      raise exception 'chat_scope_unavailable';
    end if;
    return v_server::text;
  end if;

  -- group·direct 는 아직 구현하지 않았다. 채널 종류를 바꾸면 여기부터 손댄다.
  raise exception 'chat_kind_unsupported: %', p_kind;
end;
$$;

comment on function public.ts_chat_scope_key(text, uuid) is
  '채널 종류별 범위 키. 클라이언트가 지정하지 못하도록 서버에서 계산한다.';

revoke all on function public.ts_chat_scope_key(text, uuid) from public, anon, authenticated;


-- =============================================================================
-- 클라이언트 RPC
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_chat_send — 메시지 발송.
--   실패 사유: chat_channel_not_found · chat_channel_inactive · chat_muted
--              chat_message_empty · chat_message_too_long · chat_too_fast
-- ---------------------------------------------------------------------------
drop function if exists public.ts_chat_send(text, text);

create or replace function public.ts_chat_send(p_code text, p_content text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_user   text;
  v_name   text;
  c        public.chat_channels%rowtype;
  v_scope  text;
  v_text   text;
  v_last   timestamptz;
  v_id     bigint;
  v_at     timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into c from public.chat_channels where code = btrim(coalesce(p_code, ''));
  if not found then
    raise exception 'chat_channel_not_found';
  end if;
  if not c.is_active then
    raise exception 'chat_channel_inactive';
  end if;

  v_text := btrim(coalesce(p_content, ''));
  if v_text = '' then
    raise exception 'chat_message_empty';
  end if;
  if char_length(v_text) > c.max_length then
    raise exception 'chat_message_too_long';
  end if;
  v_text := public.ts_mask_banned_words(v_text);

  if exists (
    select 1 from public.chat_mutes m
     where m.account_id = v_uid
       and m.until > now()
       and (m.channel_id is null or m.channel_id = c.id)
  ) then
    raise exception 'chat_muted';
  end if;

  v_scope := public.ts_chat_scope_key(c.kind, v_uid);

  -- 도배 제한은 값이 설정된 채널에서만 동작한다. 기본값 0 = 제한 없음.
  if c.slow_mode_seconds > 0 then
    select max(created_at) into v_last
      from public.chat_messages
     where channel_id = c.id and scope_key = v_scope and account_id = v_uid;
    if v_last is not null and v_last > now() - make_interval(secs => c.slow_mode_seconds) then
      raise exception 'chat_too_fast';
    end if;
  end if;

  select user_id into v_user from public.user_profiles  where account_id = v_uid;
  select display_name into v_name from public.display_names where account_id = v_uid;

  insert into public.chat_messages (channel_id, scope_key, account_id, user_id, display_name, content)
  values (c.id, v_scope, v_uid, coalesce(v_user, v_uid::text), coalesce(v_name, ''), v_text)
  returning id, created_at into v_id, v_at;

  return jsonb_build_object('id', v_id, 'created_at', v_at);
end;
$$;

comment on function public.ts_chat_send(text, text) is
  '채팅 발송. 채널 상태·길이·뮤트·도배를 검사한 뒤 저장한다. 범위는 서버가 계산한다.';

revoke all on function public.ts_chat_send(text, text) from public, anon;
grant execute on function public.ts_chat_send(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_chat_fetch_many — 여러 채널을 한 번에 커서 조회.
--   {"shout": 120, "server": 87} 를 받아 {"shout": [...], "server": [...]} 로 돌려준다.
--   채널마다 따로 부르면 폴링 요청이 채널 수만큼 늘어나므로 한 번에 묶는다.
--   after_id 가 0 이면 그 채널의 최근 p_limit 개를 준다(첫 진입).
--   채널 설정(max_length 등)은 싣지 않는다 — 정적인 값이라 ts_chat_channels 로 한 번만 받는다.
--   삭제된 메시지는 내용 없이 deleted 로 표시해 내려보낸다 — 클라이언트가
--   이미 표시 중인 말풍선을 지울 수 있어야 하기 때문이다.
--   내가 차단한 플레이어(20절 player_blocks)의 메시지는 내려보내지 않는다 — 로비 대화도 같다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_chat_fetch(text, bigint, int);
drop function if exists public.ts_chat_fetch_many(jsonb, int);

create or replace function public.ts_chat_fetch_many(p_cursors jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid        uuid := auth.uid();
  v_limit      int;
  v_server     uuid;
  v_server_got boolean := false;
  v_out        jsonb := '{}'::jsonb;
  v_code       text;
  v_after      bigint;
  c            public.chat_channels%rowtype;
  v_scope      text;
  v_rows       jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_cursors is null or jsonb_typeof(p_cursors) <> 'object' then
    raise exception 'chat_cursors_invalid';
  end if;

  v_limit := least(greatest(coalesce(p_limit, 50), 1), 200);

  for v_code, v_after in
    select key, coalesce((value #>> '{}')::bigint, 0) from jsonb_each(p_cursors)
  loop
    select * into c from public.chat_channels where code = v_code;
    if not found then
      raise exception 'chat_channel_not_found: %', v_code;
    end if;

    -- 서버 범위는 한 번만 읽어 모든 서버 채널에 재사용한다.
    if c.kind = 'server' then
      if not v_server_got then
        select server_id into v_server from public.user_profiles where account_id = v_uid;
        v_server_got := true;
      end if;
      if v_server is null then
        raise exception 'chat_scope_unavailable';
      end if;
      v_scope := v_server::text;
    elsif c.kind = 'global' then
      v_scope := '';
    else
      raise exception 'chat_kind_unsupported: %', c.kind;
    end if;

    if v_after <= 0 then
      select coalesce(jsonb_agg(t order by t.id), '[]'::jsonb) into v_rows
      from (
        select m.id, m.account_id, m.user_id, m.display_name,
               case when m.deleted_at is null then m.content else null end as content,
               (m.deleted_at is not null) as deleted, m.created_at, m.is_notice
          from public.chat_messages m
         where m.channel_id = c.id and m.scope_key = v_scope
           and not exists (select 1 from public.player_blocks b where b.blocker_account_id = v_uid and b.blocked_account_id = m.account_id)
         order by m.id desc limit v_limit
      ) t;
    else
      select coalesce(jsonb_agg(t order by t.id), '[]'::jsonb) into v_rows
      from (
        select m.id, m.account_id, m.user_id, m.display_name,
               case when m.deleted_at is null then m.content else null end as content,
               (m.deleted_at is not null) as deleted, m.created_at, m.is_notice
          from public.chat_messages m
         where m.channel_id = c.id and m.scope_key = v_scope and m.id > v_after
           and not exists (select 1 from public.player_blocks b where b.blocker_account_id = v_uid and b.blocked_account_id = m.account_id)
         order by m.id limit v_limit
      ) t;
    end if;

    v_out := v_out || jsonb_build_object(v_code, v_rows);
  end loop;

  return v_out;
end;
$$;

comment on function public.ts_chat_fetch_many(jsonb, int) is
  '여러 채널을 한 번에 커서 조회. {"code": after_id} 를 받아 {"code": [메시지]} 로 반환.';

revoke all on function public.ts_chat_fetch_many(jsonb, int) from public, anon;
grant execute on function public.ts_chat_fetch_many(jsonb, int) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_chat_channels — 내가 쓸 수 있는 채널 목록.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_chat_channels();

create or replace function public.ts_chat_channels()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'code', code, 'kind', kind, 'display_name', display_name,
             'max_length', max_length, 'slow_mode_seconds', slow_mode_seconds)
           order by code)
      from public.chat_channels
     where is_active and kind in ('global','server')
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_chat_channels() is '사용 가능한 채팅 채널 목록. 비활성 채널은 제외.';

revoke all on function public.ts_chat_channels() from public, anon;
grant execute on function public.ts_chat_channels() to authenticated;


-- =============================================================================
-- 운영자 RPC (service_role 전용)
-- =============================================================================

drop function if exists public.ts_admin_chat_delete_message(bigint, text);

create or replace function public.ts_admin_chat_delete_message(p_id bigint, p_by text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.chat_messages
     set deleted_at = now(), deleted_by = p_by
   where id = p_id and deleted_at is null;
  if not found then
    raise exception 'chat_message_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_chat_delete_message(bigint, text) is
  '메시지 숨김(어드민). 행은 남기고 표시만 지운다 — 신고 처리 이력을 위해서다.';

revoke all on function public.ts_admin_chat_delete_message(bigint, text) from public, anon, authenticated;
grant execute on function public.ts_admin_chat_delete_message(bigint, text) to service_role;

-- 공지는 전체·서버 채널에만 보낸다(귓속말·로비는 대상이 정해진 대화라 뺀다).
-- 서버 채널에서 p_server_id 가 null 이면 모든 서버에 한 줄씩 넣는다. 넣은 줄 수를 돌려준다.
create or replace function public.ts_admin_chat_notice(
  p_channel_id uuid,
  p_content    text,
  p_server_id  uuid default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  c       public.chat_channels%rowtype;
  v_body  text := btrim(coalesce(p_content, ''));
  v_count int;
begin
  select * into c from public.chat_channels where id = p_channel_id;
  if not found then
    raise exception 'chat_channel_not_found';
  end if;
  if c.kind not in ('global', 'server') then
    raise exception 'chat_kind_unsupported: %', c.kind;
  end if;
  if v_body = '' then
    raise exception 'chat_empty';
  end if;
  if char_length(v_body) > 1000 then
    raise exception 'chat_too_long';
  end if;

  if c.kind = 'global' then
    insert into public.chat_messages (channel_id, scope_key, account_id, content, is_notice)
    values (c.id, '', '00000000-0000-0000-0000-000000000000', v_body, true);
    v_count := 1;
  else
    insert into public.chat_messages (channel_id, scope_key, account_id, content, is_notice)
    select c.id, gs.id::text, '00000000-0000-0000-0000-000000000000', v_body, true
      from public.game_servers gs
     where p_server_id is null or gs.id = p_server_id;
    get diagnostics v_count = row_count;
    if v_count = 0 then
      raise exception 'server_not_found';
    end if;
  end if;
  return v_count;
end;
$$;

comment on function public.ts_admin_chat_notice(uuid, text, uuid) is
  '채팅 공지(어드민). 전체·서버 채널에 운영자 공지를 넣는다. service_role 전용.';

revoke all on function public.ts_admin_chat_notice(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_chat_notice(uuid, text, uuid) to service_role;

drop function if exists public.ts_admin_chat_mute(uuid, uuid, int, text, text);

create or replace function public.ts_admin_chat_mute(
  p_account_id uuid,
  p_channel_id uuid default null,
  p_minutes    int  default 60,
  p_reason     text default '',
  p_by         text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(p_minutes, 0) <= 0 then
    raise exception 'invalid_mute_minutes';
  end if;

  insert into public.chat_mutes (account_id, channel_id, until, reason, created_by)
  values (p_account_id, p_channel_id, now() + make_interval(mins => p_minutes), coalesce(p_reason, ''), p_by);
end;
$$;

comment on function public.ts_admin_chat_mute(uuid, uuid, int, text, text) is
  '채팅 차단(어드민). channel_id 가 null 이면 전 채널.';

revoke all on function public.ts_admin_chat_mute(uuid, uuid, int, text, text) from public, anon, authenticated;
grant execute on function public.ts_admin_chat_mute(uuid, uuid, int, text, text) to service_role;

create or replace function public.ts_admin_chat_unmute(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.chat_mutes where id = p_id;
  if not found then
    raise exception 'chat_mute_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_chat_unmute(bigint) is '채팅 차단 해제(행 삭제). service_role 전용.';

revoke all on function public.ts_admin_chat_unmute(bigint) from public, anon, authenticated;
grant execute on function public.ts_admin_chat_unmute(bigint) to service_role;

-- ---------------------------------------------------------------------------
-- ts_chat_cleanup — 보존 기간이 지난 메시지 삭제. 크론이 부른다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_chat_cleanup();
drop function if exists public.ts_chat_cleanup(int, int);

create or replace function public.ts_chat_cleanup(p_batch int default 5000, p_max_batches int default 50)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  c       record;
  v_total int := 0;
  v_n     int;
  v_runs  int := 0;
begin
  -- 한 번에 다 지우면 대량일 때 긴 트랜잭션이 되어 락을 오래 잡고 WAL 이 튄다.
  -- 배치로 끊어 지우고, 한 실행에서 처리할 최대치를 둔다. 남은 것은 다음 실행이 가져간다.
  for c in select id, retention_days from public.chat_channels loop
    loop
      exit when v_runs >= p_max_batches;

      delete from public.chat_messages
       where ctid in (
         select ctid from public.chat_messages
          where channel_id = c.id
            and created_at < now() - make_interval(days => c.retention_days)
          limit p_batch
       );
      get diagnostics v_n = row_count;

      v_total := v_total + v_n;
      v_runs  := v_runs + 1;
      exit when v_n = 0;
    end loop;
  end loop;

  return v_total;
end;
$$;

comment on function public.ts_chat_cleanup(int, int) is
  '보존 기간이 지난 채팅 메시지를 배치로 삭제. 한 실행의 상한은 p_batch * p_max_batches 건. cron 이 매시간 호출한다.';

revoke all on function public.ts_chat_cleanup(int, int) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ts_chat_cleanup') where exists (select 1 from cron.job where jobname = 'ts_chat_cleanup');
    perform cron.schedule('ts_chat_cleanup', '17 * * * *', $cron$ select public.ts_chat_cleanup(); $cron$);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 기본 채널 — 없을 때만 만든다. 운영자가 Retool 에서 이름·설정을 바꾼다.
-- ---------------------------------------------------------------------------
insert into public.chat_channels (kind, code, display_name, max_length, retention_days)
values ('global', 'shout',  '외치기',   100, 3),
       ('server', 'server', '서버 채팅', 200, 7)
on conflict (code) do nothing;

notify pgrst, 'reload schema';


-- #############################################################################
-- 19. 매치 결과 신고
-- #############################################################################

-- 참가자 각자가 자기 쪽 결과를 신고합니다(ts_match_report_result). 기록 전용이다 — 보상은 보내지 않고, 상대의 신고와
-- 상호 지목·승패(또는 협동 결과)가 맞는지만 가려 고객 응대·전적용 기록으로 남깁니다.
-- 보상을 서버가 보내던 때는 계정 둘로 서로 신고해 보상을 받아 가는 길이 있었다(2026-11-12 사용자 결정으로 지급을 없앰).
-- game_code 는 match_reward_configs 에 등록된 것만 받고(오타 방지), 그 행의 mode 로 결과가 맞는지 본다.
-- 표 이름과 win_items·mail_* 칸은 옛 콘솔·옛 데이터 호환으로 남아 있을 뿐 쓰지 않는다.
-- game_code 로 프로젝트·모드를 구분하므로 여러 게임이 이 한 벌의 테이블·RPC 를 함께 씁니다.
--
-- 상대가 없는 판(봇·혼자 하는 판)은 ts_match_report_solo_result 로 기록만 남깁니다(status='solo').
-- 쌓인 기록은 본인 것만 ts_match_stats(승·패·점수 요약)·ts_match_history(최근 목록)로 읽습니다.
-- 확인 단계(verified·pending·solo)를 나눠 돌려주므로, 어디까지 믿을지는 게임이 고릅니다.
-- 랭킹·시즌은 15절 리더보드가 맡습니다.

create table if not exists public.match_reward_configs (
  game_code         text primary key,
  mode              text not null default 'competitive' check (mode in ('competitive', 'coop')),
  win_items         jsonb not null default '[]'::jsonb,
  mail_title        text not null default '매치 보상',
  mail_content      text not null default '',
  mail_expires_days int not null default 7,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  updated_by        text null
);

alter table public.match_reward_configs add column if not exists updated_by text;

comment on table public.match_reward_configs is
  'game_code 별 매치 보상 정책. mode=competitive 는 승패가 반대여야, coop 는 결과가 같아야 검증 통과. 운영 콘솔 매치 보상 화면에서 값만 바꿉니다(코드 변경 불필요).';
comment on column public.match_reward_configs.win_items is '승리 보상 아이템 배열 [{key,count}, ...]. mails.items 와 같은 형식.';

create table if not exists public.match_results (
  id                    uuid primary key default gen_random_uuid(),
  session_id            text not null,
  game_code             text not null,
  account_id            uuid not null references auth.users (id) on delete cascade,
  user_id               text not null,
  is_win                boolean not null,
  opponent_account_id   uuid null,
  score                 double precision null,
  status                text not null default 'pending',
  paid_mail_id          uuid null references public.mails (id) on delete set null,
  rewarded_at           timestamptz null,
  reported_at           timestamptz not null default now(),
  resolved_at           timestamptz null
);

-- 상대 없는 판(status='solo')은 상대 계정이 없다. 이미 설치된 프로젝트는 아래 alter 로 같은 모양에 수렴한다.
alter table public.match_results add column if not exists score double precision;
-- 보상 우편은 기한이 지나면 지워져 paid_mail_id 가 null 이 된다. 지급 여부는 이 칸으로 남긴다.
alter table public.match_results add column if not exists rewarded_at timestamptz;
update public.match_results set rewarded_at = resolved_at
 where paid_mail_id is not null and rewarded_at is null;
alter table public.match_results alter column opponent_account_id drop not null;
alter table public.match_results drop constraint if exists match_results_status_check;
alter table public.match_results
  add constraint match_results_status_check check (status in ('pending', 'paid', 'mismatch', 'solo'));
alter table public.match_results drop constraint if exists match_results_bot_opponent_check;
alter table public.match_results drop constraint if exists match_results_solo_opponent_check;
alter table public.match_results
  add constraint match_results_solo_opponent_check check ((status = 'solo') = (opponent_account_id is null));

comment on table public.match_results is
  '참가자별 매치 기록. (session_id, account_id) 유니크로 재신고를 멱등하게 만듭니다. status=solo 는 상대 없는 판(봇·혼자)으로, 교차검증·지급 없이 기록만 남깁니다.';
comment on column public.match_results.score is
  '게임이 정하는 판 점수(웨이브·점수·시간 등). 선택. 상대 신고와 맞춰 보지 않으므로 믿을 수 있는 정도는 그 판의 status 를 따릅니다.';
comment on column public.match_results.rewarded_at is
  '이 참가자에게 보상 우편을 보낸 시각. 우편이 만료돼 지워져도 남는다(paid_mail_id 는 null 이 된다).';

create unique index if not exists match_results_session_account_key
  on public.match_results (session_id, account_id);
create index if not exists match_results_session_idx on public.match_results (session_id);
drop index if exists public.match_results_account_game_idx;
create index if not exists match_results_account_game_reported_idx
  on public.match_results (account_id, game_code, reported_at desc);
create index if not exists match_results_game_account_idx
  on public.match_results (game_code, account_id);

alter table public.match_reward_configs enable row level security;
alter table public.match_results        enable row level security;

-- 두 테이블 모두 SECURITY DEFINER RPC 경유로만 읽고 쓴다 — 클라이언트 직접 접근 없음(RLS 정책 없이 grant 만 회수).
revoke all on table public.match_reward_configs from anon, authenticated;
revoke all on table public.match_results        from anon, authenticated;

-- p_score 를 붙이며 인자 개수가 바뀌었다. 옛 4인자판이 남으면 PostgREST 가 어느 쪽을 부를지 헷갈린다.
drop function if exists public.ts_match_report_result(text, text, boolean, uuid);

create or replace function public.ts_match_report_result(
  p_session_id          text,
  p_game_code           text,
  p_is_win              boolean,
  p_opponent_account_id uuid,
  p_score               double precision default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid          uuid := auth.uid();
  v_user         text;
  v_cfg          public.match_reward_configs%rowtype;
  v_mine         public.match_results%rowtype;
  v_opp          public.match_results%rowtype;
  v_now          timestamptz := now();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_session_id is null or btrim(p_session_id) = '' then
    raise exception 'match_session_id_empty';
  end if;
  if p_game_code is null or btrim(p_game_code) = '' then
    raise exception 'match_game_code_empty';
  end if;
  if p_opponent_account_id is null then
    raise exception 'match_opponent_required';
  end if;
  if p_opponent_account_id = v_uid then
    raise exception 'match_opponent_invalid';
  end if;
  -- NaN 이 한 판이라도 들어가면 그 단계의 최댓값이 영영 NaN 이 된다(Postgres 는 NaN 을 가장 큰 값으로 친다).
  if p_score is not null and (p_score = 'NaN'::float8 or p_score in ('Infinity'::float8, '-Infinity'::float8)) then
    raise exception 'match_score_invalid';
  end if;

  -- 세션 단위 직렬화 — 두 참가자가 거의 동시에 불러도 한 쪽씩 처리되어 판정이 엇갈리지 않는다.
  perform pg_advisory_xact_lock(hashtextextended(btrim(p_session_id), 0));

  select * into v_mine from public.match_results
  where session_id = btrim(p_session_id) and account_id = v_uid
  for update;

  -- 게임 코드 등록은 새로 기록할 때만 본다 — 이미 끝난 판의 재시도는 그사이 설정이 지워져도 같은 답을 받아야 한다.
  if not found then
    if not exists (select 1 from public.match_reward_configs where game_code = btrim(p_game_code)) then
      raise exception 'match_reward_config_not_found';
    end if;

    select p.user_id into v_user from public.user_profiles p where p.account_id = v_uid;
    v_user := coalesce(v_user, v_uid::text);

    insert into public.match_results
      (session_id, game_code, account_id, user_id, is_win, opponent_account_id, score)
    values
      (btrim(p_session_id), btrim(p_game_code), v_uid, v_user, p_is_win, p_opponent_account_id, p_score)
    returning * into v_mine;

    -- 이 세션에서 나를 지목하고 기다리던 다른 사람의 기록은, 내가 다른 상대를 지목했으므로 맞춰 볼 신고가
    -- 영영 오지 않는다 — 무효로 끝낸다. 내가 지목한 상대의 기록은 아래에서 맞춰 본다.
    update public.match_results set status = 'mismatch', resolved_at = v_now
    where session_id = btrim(p_session_id) and opponent_account_id = v_uid
      and account_id <> p_opponent_account_id and status = 'pending';
  end if;

  -- 상대 없는 판으로 이미 기록한 세션을 대인전으로 다시 신고하면, 상대 없는 판이 확인된 판으로 바뀌는 길이 열린다.
  -- 처음과 다른 상대·게임 코드로 재신고하는 것도 같다 — 판정은 처음 신고를 기준으로만 한다.
  if v_mine.status = 'solo'
     or v_mine.opponent_account_id is distinct from p_opponent_account_id
     or v_mine.game_code is distinct from btrim(p_game_code) then
    raise exception 'match_result_mismatch';
  end if;

  -- 이미 끝난 처리는 재신고해도 그대로 반환한다 — 멱등.
  if v_mine.status = 'paid' then
    return jsonb_build_object('status', 'already_paid', 'rewarded', v_mine.rewarded_at is not null);
  end if;
  if v_mine.status = 'mismatch' then
    return jsonb_build_object('status', 'mismatch', 'rewarded', false);
  end if;

  select * into v_opp from public.match_results
  where session_id = btrim(p_session_id) and account_id = v_mine.opponent_account_id
  for update;

  if not found then
    return jsonb_build_object('status', 'pending', 'rewarded', false);
  end if;

  -- 무효는 예외 대신 상태로 돌려준다 — raise 하면 같은 호출의 쓰기가 전부 되돌려져 무효 표시가 남지 않는다.
  -- 상대가 나를 지목하지 않았거나 상대 기록이 이미 다른 판정으로 끝났으면(확인·무효·상대 없는 판)
  -- 상대 기록은 다른 판의 것이다 — 내 기록만 무효로 한다.
  if v_opp.opponent_account_id is distinct from v_uid or v_opp.status <> 'pending' then
    update public.match_results set status = 'mismatch', resolved_at = v_now
    where id = v_mine.id;
    return jsonb_build_object('status', 'mismatch', 'rewarded', false);
  end if;
  -- 서로 지목했는데 게임 코드가 다르면 같은 판에 대한 엇갈린 신고다 — 둘 다 무효로 해야 먼저 신고한 쪽이
  -- 대기로 영영 남지 않는다(승패가 엇갈릴 때와 같다).
  if v_opp.game_code is distinct from v_mine.game_code then
    update public.match_results set status = 'mismatch', resolved_at = v_now
    where id in (v_mine.id, v_opp.id);
    return jsonb_build_object('status', 'mismatch', 'rewarded', false);
  end if;

  -- 확인 방식은 저장된 기록의 game_code 로 읽는다(이번 호출 인자가 아니라).
  select * into v_cfg from public.match_reward_configs where game_code = v_mine.game_code;
  if not found then
    raise exception 'match_reward_config_not_found';
  end if;

  -- 결과 일치 확인 — 경쟁은 승패가 반대, 협동은 결과가 같아야 한다.
  if (v_cfg.mode = 'competitive' and v_mine.is_win = v_opp.is_win)
     or (v_cfg.mode = 'coop' and v_mine.is_win is distinct from v_opp.is_win) then
    update public.match_results set status = 'mismatch', resolved_at = v_now
    where id in (v_mine.id, v_opp.id);
    return jsonb_build_object('status', 'mismatch', 'rewarded', false);
  end if;

  -- 검증 통과 — 양쪽 모두 확인 완료로 표시한다. 보상은 보내지 않는다.
  -- 상태 이름 'paid'·응답의 rewarded 는 깔린 게임이 읽는 모양이라 그대로 둔다(뜻은 "확인됨", rewarded 는 늘 false).
  update public.match_results
  set status = 'paid', resolved_at = v_now
  where id in (v_mine.id, v_opp.id);

  return jsonb_build_object('status', 'paid', 'rewarded', false);
end;
$$;

comment on function public.ts_match_report_result(text, text, boolean, uuid, double precision) is
  '본인 매치 결과 신고. 상대 신고와 교차검증해 기록만 남긴다(보상 없음). 재신고는 멱등(점수도 처음 값 유지). SECURITY DEFINER.';

revoke all on function public.ts_match_report_result(text, text, boolean, uuid, double precision) from public, anon;
grant execute on function public.ts_match_report_result(text, text, boolean, uuid, double precision) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_report_solo_result — 상대 없는 판(봇·혼자)을 기록한다. 맞춰 볼 상대 신고가 없어 검증하지 않는다.
-- game_code 는 콘솔에 등록된 것만 받는다(오타로 다른 코드에 쌓이지 않게).
-- ---------------------------------------------------------------------------

drop function if exists public.ts_match_report_bot_result(text, text, boolean);

create or replace function public.ts_match_report_solo_result(
  p_session_id text,
  p_game_code  text,
  p_is_win     boolean,
  p_score      double precision default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_user text;
  v_mine public.match_results%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_session_id is null or btrim(p_session_id) = '' then
    raise exception 'match_session_id_empty';
  end if;
  if p_game_code is null or btrim(p_game_code) = '' then
    raise exception 'match_game_code_empty';
  end if;
  if p_score is not null and (p_score = 'NaN'::float8 or p_score in ('Infinity'::float8, '-Infinity'::float8)) then
    raise exception 'match_score_invalid';
  end if;

  -- 대인전 신고와 같은 세션 잠금 — 상대의 대기 기록을 무효로 바꾸는 아래 처리가 그 신고와 엇갈리지 않게.
  perform pg_advisory_xact_lock(hashtextextended(btrim(p_session_id), 0));

  -- 재신고는 멱등. 같은 세션을 대인전으로 이미 신고했으면 두 신고가 서로 다른 판을 가리킨 것이다.
  select * into v_mine from public.match_results
  where session_id = btrim(p_session_id) and account_id = v_uid;
  if found then
    if v_mine.status <> 'solo' or v_mine.game_code is distinct from btrim(p_game_code) then
      raise exception 'match_result_mismatch';
    end if;
    return;
  end if;

  -- 게임 코드 등록은 새로 기록할 때만 본다 — 이미 남긴 판의 재시도는 그사이 설정이 지워져도 성공해야 한다.
  if not exists (select 1 from public.match_reward_configs where game_code = btrim(p_game_code)) then
    raise exception 'match_reward_config_not_found';
  end if;

  select p.user_id into v_user from public.user_profiles p where p.account_id = v_uid;
  v_user := coalesce(v_user, v_uid::text);

  insert into public.match_results
    (session_id, game_code, account_id, user_id, is_win, opponent_account_id, score, status, resolved_at)
  values
    (btrim(p_session_id), btrim(p_game_code), v_uid, v_user, p_is_win, null, p_score, 'solo', now());

  -- 이 세션에서 나를 상대로 지목하고 기다리는 기록은 맞춰 볼 신고가 영영 오지 않는다 — 무효로 끝낸다.
  update public.match_results set status = 'mismatch', resolved_at = now()
  where session_id = btrim(p_session_id) and opponent_account_id = v_uid and status = 'pending';
end;
$$;

comment on function public.ts_match_report_solo_result(text, text, boolean, double precision) is
  '상대 없는 판(봇·혼자) 기록. 교차검증 없음. 재신고는 멱등. SECURITY DEFINER.';

revoke all on function public.ts_match_report_solo_result(text, text, boolean, double precision) from public, anon;
grant execute on function public.ts_match_report_solo_result(text, text, boolean, double precision) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_stats — 내 승·패 수와 점수 최댓값·최솟값을 확인 단계별로 나눠 돌려준다. 어디까지 믿을지는 게임이 고른다:
-- verified 만 상대 신고와 맞춰 본 판이고, pending(상대 미신고)·solo 는 본인 신고뿐이라 조작할 수 있다.
-- 점수는 어느 단계든 본인이 보낸 값이다. mismatch 는 세지 않는다. 판이 없는 단계는 키가 빠진다.
-- ---------------------------------------------------------------------------

drop function if exists public.ts_match_win_count(text);

create or replace function public.ts_match_stats(p_game_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_game_code is null or btrim(p_game_code) = '' then
    raise exception 'match_game_code_empty';
  end if;

  return (
    select coalesce(jsonb_object_agg(b.trust, jsonb_build_object(
             'wins', b.wins, 'losses', b.losses, 'max_score', b.max_score, 'min_score', b.min_score)), '{}'::jsonb)
    from (
      select case r.status when 'paid' then 'verified' else r.status end as trust,
             count(*) filter (where r.is_win)     as wins,
             count(*) filter (where not r.is_win) as losses,
             max(r.score)                         as max_score,
             min(r.score)                         as min_score
      from public.match_results r
      where r.account_id = v_uid and r.game_code = btrim(p_game_code)
        and r.status in ('paid', 'pending', 'solo')
      group by 1
    ) b
  );
end;
$$;

comment on function public.ts_match_stats(text) is
  '내 매치 요약(verified·pending·solo 별 승·패·점수 최대·최소). mismatch 제외. SECURITY DEFINER.';

revoke all on function public.ts_match_stats(text) from public, anon;
grant execute on function public.ts_match_stats(text) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_history — 내 매치 기록을 최근 순으로 돌려준다. p_game_code 가 비면 모든 게임 코드.
-- 다음 쪽은 마지막 행의 reported_at 을 p_before 로 넘겨 받는다. 한 번에 최대 100개.
-- ---------------------------------------------------------------------------

create or replace function public.ts_match_history(
  p_game_code text        default null,
  p_limit     int         default 20,
  p_before    timestamptz default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_code  text := nullif(btrim(coalesce(p_game_code, '')), '');
  v_limit int  := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'session_id',          t.session_id,
             'game_code',           t.game_code,
             'is_win',              t.is_win,
             'score',               t.score,
             'status',              case t.status when 'paid' then 'verified' else t.status end,
             'opponent_account_id', t.opponent_account_id,
             'reported_at',         t.reported_at) order by t.reported_at desc), '[]'::jsonb)
    from (
      select r.session_id, r.game_code, r.is_win, r.score, r.status, r.opponent_account_id, r.reported_at
      from public.match_results r
      where r.account_id = v_uid
        and (v_code is null or r.game_code = v_code)
        and (p_before is null or r.reported_at < p_before)
      order by r.reported_at desc
      limit v_limit
    ) t
  );
end;
$$;

comment on function public.ts_match_history(text, int, timestamptz) is
  '내 매치 기록 최근 순(최대 100개, p_before 로 다음 쪽). status 는 verified·pending·mismatch·solo. SECURITY DEFINER.';

revoke all on function public.ts_match_history(text, int, timestamptz) from public, anon;
grant execute on function public.ts_match_history(text, int, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- 운영 전용 — 보상 설정 조회·등록·삭제, 플레이어 대전 기록 조회(운영 콘솔, service_role)
-- ---------------------------------------------------------------------------

create or replace function public.ts_admin_match_reward_config_list()
returns setof public.match_reward_configs
language sql
security definer
set search_path = public
as $$
  select * from public.match_reward_configs order by game_code;
$$;

-- p_create_only·p_by 를 붙이며 인자 개수가 바뀌었다. 옛 6인자판이 남으면 PostgREST 가 어느 쪽을 부를지 헷갈린다.
drop function if exists public.ts_admin_match_reward_config_upsert(text, text, jsonb, text, text, int);

-- p_create_only 가 true 면 이미 있는 코드에 대해 match_reward_config_exists 로 거절한다 —
-- 콘솔의 "추가"가 목록이 낡았거나 불러오기에 실패한 채로 기존 설정을 덮어쓰지 않게.
create or replace function public.ts_admin_match_reward_config_upsert(
  p_game_code         text,
  p_mode              text,
  p_win_items         jsonb,
  p_mail_title        text    default '매치 보상',
  p_mail_content      text    default '',
  p_mail_expires_days int     default 7,
  p_create_only       boolean default false,
  p_by                text    default null
)
returns public.match_reward_configs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.match_reward_configs%rowtype;
  v_key text;
  v_cnt text;
begin
  if p_game_code is null or btrim(p_game_code) = '' then
    raise exception 'match_game_code_empty';
  end if;
  -- 게임이 코드에 박아 넣는 값이라 공백·대문자가 섞이면 신고가 조용히 다른 코드로 간다.
  if btrim(p_game_code) !~ '^[a-z0-9_]{1,64}$' then
    raise exception 'match_game_code_invalid: %', p_game_code;
  end if;
  if p_mode not in ('competitive', 'coop') then
    raise exception 'invalid_match_mode: %', p_mode;
  end if;
  if coalesce(p_mail_expires_days, 7) not between 1 and 365 then
    raise exception 'invalid_mail_expires_days';
  end if;
  if p_win_items is null or jsonb_typeof(p_win_items) <> 'array' then
    raise exception 'items_not_array';
  end if;
  -- 보상 아이템은 카탈로그에 있는 키만 허용한다. 수량은 SDK 가 int 로 읽으므로 int 범위로 자른다
  -- (넘으면 그 플레이어의 우편함 목록 해석이 통째로 실패한다).
  for v_key, v_cnt in
    select e->>'key', e->>'count' from jsonb_array_elements(p_win_items) e
  loop
    if coalesce(btrim(v_key), '') = '' then
      raise exception 'item_key_empty';
    end if;
    if v_cnt is null or v_cnt !~ '^[0-9]{1,10}$' or v_cnt::bigint not between 1 and 2147483647 then
      raise exception 'item_count_invalid: %', v_key;
    end if;
    if not exists (select 1 from public.game_items g where g.key = v_key) then
      raise exception 'unknown_item_key: %', v_key;
    end if;
  end loop;

  -- 추가는 확인과 저장을 한 문장으로 한다 — 둘이 거의 동시에 같은 코드를 추가해도 뒤쪽이 덮어쓰지 않는다.
  if p_create_only then
    insert into public.match_reward_configs
      (game_code, mode, win_items, mail_title, mail_content, mail_expires_days, updated_at, updated_by)
    values
      (btrim(p_game_code), p_mode, p_win_items, coalesce(p_mail_title, '매치 보상'),
       coalesce(p_mail_content, ''), coalesce(p_mail_expires_days, 7), now(), p_by)
    on conflict (game_code) do nothing
    returning * into v_row;
    if not found then
      raise exception 'match_reward_config_exists: %', btrim(p_game_code);
    end if;
    return v_row;
  end if;

  insert into public.match_reward_configs
    (game_code, mode, win_items, mail_title, mail_content, mail_expires_days, updated_at, updated_by)
  values
    (btrim(p_game_code), p_mode, p_win_items, coalesce(p_mail_title, '매치 보상'),
     coalesce(p_mail_content, ''), coalesce(p_mail_expires_days, 7), now(), p_by)
  on conflict (game_code) do update set
    mode              = excluded.mode,
    win_items         = excluded.win_items,
    mail_title        = excluded.mail_title,
    mail_content      = excluded.mail_content,
    mail_expires_days = excluded.mail_expires_days,
    updated_at        = now(),
    updated_by        = excluded.updated_by
  returning * into v_row;

  return v_row;
end;
$$;

comment on function public.ts_admin_match_reward_config_list() is '매치 보상 설정 전체 조회. service_role 전용.';
comment on function public.ts_admin_match_reward_config_upsert(text, text, jsonb, text, text, int, boolean, text) is
  '매치 보상 설정 등록·수정. p_create_only 면 이미 있는 코드를 거절. service_role 전용.';

revoke all on function public.ts_admin_match_reward_config_list() from public, anon, authenticated;
revoke all on function public.ts_admin_match_reward_config_upsert(text, text, jsonb, text, text, int, boolean, text) from public, anon, authenticated;
grant execute on function public.ts_admin_match_reward_config_list() to service_role;
grant execute on function public.ts_admin_match_reward_config_upsert(text, text, jsonb, text, text, int, boolean, text) to service_role;

-- ts_admin_match_reward_overview — 보상 설정과 게임 코드별 기록 수를 함께 돌려준다.
-- 설정을 지운 뒤에도 기록이 남은 코드는 config 가 null 인 줄로 나온다(그 코드의 신고는 지금 실패한다).
create or replace function public.ts_admin_match_reward_overview()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'game_code',        coalesce(c.game_code, s.game_code),
           'config',           case when c.game_code is null then null else jsonb_build_object(
                                 'mode', c.mode, 'win_items', c.win_items, 'mail_title', c.mail_title,
                                 'mail_content', c.mail_content, 'mail_expires_days', c.mail_expires_days,
                                 'updated_at', c.updated_at, 'updated_by', c.updated_by) end,
           'record_count',     coalesce(s.record_count, 0),
           'player_count',     coalesce(s.player_count, 0),
           'pending_count',    coalesce(s.pending_count, 0),
           'last_reported_at', s.last_reported_at)
         order by coalesce(c.game_code, s.game_code)), '[]'::jsonb)
  from public.match_reward_configs c
  full outer join (
    select game_code, count(*) as record_count, count(distinct account_id) as player_count,
           count(*) filter (where status = 'pending') as pending_count,
           max(reported_at) as last_reported_at
    from public.match_results
    group by game_code
  ) s on s.game_code = c.game_code;
$$;

comment on function public.ts_admin_match_reward_overview() is
  '매치 보상 설정 + 게임 코드별 기록 수·플레이어 수·상대 미신고 수·최근 신고 시각. service_role 전용.';

revoke all on function public.ts_admin_match_reward_overview() from public, anon, authenticated;
grant execute on function public.ts_admin_match_reward_overview() to service_role;

-- ts_admin_match_reward_config_delete — 설정만 지운다. 쌓인 기록은 남고, 이 코드로 오는 신고는 그때부터 실패한다.
create or replace function public.ts_admin_match_reward_config_delete(p_game_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.match_reward_configs where game_code = btrim(coalesce(p_game_code, ''));
  get diagnostics v_deleted = row_count;
  return jsonb_build_object('deleted', v_deleted > 0);
end;
$$;

comment on function public.ts_admin_match_reward_config_delete(text) is
  '매치 보상 설정 삭제. 기록은 남는다. service_role 전용.';

revoke all on function public.ts_admin_match_reward_config_delete(text) from public, anon, authenticated;
grant execute on function public.ts_admin_match_reward_config_delete(text) to service_role;

-- ts_admin_match_player_records — 플레이어 한 명의 대전 기록. 요약은 게임 코드·확인 단계별(무효 포함),
-- 목록은 최근 순으로 p_offset 부터 p_limit 개(1~100). p_game_code 가 비면 모든 코드.
drop function if exists public.ts_admin_match_player_records(uuid, text, int, int);
create or replace function public.ts_admin_match_player_records(
  p_account_id uuid,
  p_game_code  text    default null,
  p_limit      int     default 20,
  p_offset     int     default 0,
  p_sort       text    default null,
  p_asc        boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_code   text := nullif(btrim(coalesce(p_game_code, '')), '');
  v_limit  int  := greatest(1, least(coalesce(p_limit, 20), 100));
  v_offset int  := greatest(0, coalesce(p_offset, 0));
begin
  return jsonb_build_object(
    'summary', coalesce((
      select jsonb_agg(jsonb_build_object(
               'game_code', b.game_code, 'status', b.status,
               'wins', b.wins, 'losses', b.losses, 'max_score', b.max_score, 'min_score', b.min_score)
             order by b.game_code, b.status)
      from (
        select r.game_code,
               case r.status when 'paid' then 'verified' else r.status end as status,
               count(*) filter (where r.is_win)     as wins,
               count(*) filter (where not r.is_win) as losses,
               max(r.score) as max_score,
               min(r.score) as min_score
        from public.match_results r
        where r.account_id = p_account_id
        group by 1, 2
      ) b
    ), '[]'::jsonb),
    'total', (
      select count(*) from public.match_results r
      where r.account_id = p_account_id and (v_code is null or r.game_code = v_code)
    ),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'session_id',          t.session_id,
               'game_code',           t.game_code,
               'is_win',              t.is_win,
               'score',               t.score,
               'status',              case t.status when 'paid' then 'verified' else t.status end,
               'rewarded',            t.rewarded_at is not null,
               'opponent_account_id', t.opponent_account_id,
               'opponent_exists',     exists (select 1 from auth.users u where u.id = t.opponent_account_id),
               'opponent_name',       coalesce(d.display_name, ''),
               'reported_at',         t.reported_at,
               'resolved_at',         t.resolved_at)
             order by case when p_asc is true then t.reported_at end asc, t.reported_at desc, t.session_id)
      from (
        select r.* from public.match_results r
        where r.account_id = p_account_id and (v_code is null or r.game_code = v_code)
        order by case when p_asc is true then r.reported_at end asc, r.reported_at desc, r.session_id
        limit v_limit offset v_offset
      ) t
      left join public.display_names d on d.account_id = t.opponent_account_id
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.ts_admin_match_player_records(uuid, text, int, int, text, boolean) is
  '플레이어 대전 기록(게임 코드·확인 단계별 요약 + 최근 순 목록). service_role 전용.';

revoke all on function public.ts_admin_match_player_records(uuid, text, int, int, text, boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_match_player_records(uuid, text, int, int, text, boolean) to service_role;

notify pgrst, 'reload schema';


-- #############################################################################
-- 20. 친구
-- #############################################################################

-- 닉네임으로 검색해 친구 요청을 보내고, 수락하면 친구가 됩니다. 친구 관계는 요청 행 하나가
-- status='accepted'로 남는 것으로 표현합니다(A→B든 B→A든 한 행). 클라이언트는 이 테이블에
-- 직접 접근하지 않고 전부 SECURITY DEFINER RPC를 거칩니다(정책 0개, mail_batches 등과 같은 패턴).
--
-- 두 사람이 동시에 서로에게 요청을 보내면, 나중 요청은 새 행을 만들지 않고 상대의 기존 pending
-- 행을 즉시 accepted로 전환합니다 — 안 그러면 양쪽 다 "요청 보냄"인 상태로 서로를 못 보고
-- 영원히 pending으로 남습니다.
--
-- 이 절 끝에 플레이어 차단(player_blocks)·신고(player_reports)·공개 데이터(player_public_data)도 있습니다.
-- =============================================================================
-- 친구 — friend_requests + RPC
-- 선행: 02(user_profiles, display_names)
-- =============================================================================

create table if not exists public.friend_requests (
  id                    uuid primary key default gen_random_uuid(),
  requester_account_id  uuid not null references auth.users (id) on delete cascade,
  addressee_account_id  uuid not null references auth.users (id) on delete cascade,
  status                text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at            timestamptz not null default now(),
  responded_at          timestamptz null,
  constraint friend_requests_not_self check (requester_account_id <> addressee_account_id)
);

comment on table public.friend_requests is
  '친구 요청/친구 관계. status=accepted인 행이 곧 친구 관계다. 조회·응답은 전부 RPC 경유(SECURITY DEFINER), 클라이언트 직접 접근 없음.';

-- 같은 방향 중복 pending 방지. 반대 방향 pending은 RPC가 즉시 accepted로 합친다(위 설명).
create unique index if not exists friend_requests_pending_pair_uidx
  on public.friend_requests (requester_account_id, addressee_account_id)
  where status = 'pending';

create index if not exists friend_requests_addressee_idx on public.friend_requests (addressee_account_id, status);
create index if not exists friend_requests_requester_idx on public.friend_requests (requester_account_id, status);

alter table public.friend_requests enable row level security;

revoke all on table public.friend_requests from anon, authenticated;

-- ---------------------------------------------------------------------------
-- friend_settings — 친구 기능 제한값. 행 하나만 두고 운영자가 값만 바꾼다.
--   제한이 없으면 봇 하나가 전체 유저에게 친구 요청을 도배할 수 있어 기본값을 둔다.
-- ---------------------------------------------------------------------------
create table if not exists public.friend_settings (
  id                       int primary key default 1 check (id = 1),
  max_friends              int not null default 100 check (max_friends > 0),
  max_pending_sent         int not null default 50  check (max_pending_sent > 0),
  request_cooldown_seconds int not null default 3   check (request_cooldown_seconds >= 0),
  updated_at               timestamptz not null default now(),
  updated_by               text
);

alter table public.friend_settings add column if not exists updated_by text;

insert into public.friend_settings (id) values (1) on conflict (id) do nothing;

comment on table public.friend_settings is
  '친구 기능 제한값(행 하나). max_friends=친구 수 상한, max_pending_sent=보낸 대기 요청 상한, request_cooldown_seconds=연속 요청 최소 간격. 기본값은 여기 한 곳에만 둔다.';

alter table public.friend_settings enable row level security;

revoke all on table public.friend_settings from anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_settings — 제한값을 읽는다.
--   기본값을 여기 다시 적지 않는다. 적어 두면 테이블 DEFAULT 와 두 벌이 되어 한쪽만
--   고쳤을 때 조용히 갈라진다. 설정 행은 위 insert 가 만들고 지울 수 있는 경로가 없으므로
--   (delete 권한을 가진 롤도, 지우는 RPC 도 없다) 없으면 설치가 깨진 것이다 — 무제한으로
--   열어 두지 않고 곧바로 실패시킨다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_settings()
returns public.friend_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_cfg public.friend_settings%rowtype;
begin
  select * into v_cfg from public.friend_settings where id = 1;
  if not found then
    raise exception 'friend_settings_missing';
  end if;
  return v_cfg;
end;
$$;

revoke all on function public.ts_friend_settings() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_count — 그 계정의 현재 친구 수. 상한 검사가 여러 곳에 있어 함수로 뺐다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_count(p_account_id uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int from public.friend_requests
   where status = 'accepted'
     and (requester_account_id = p_account_id or addressee_account_id = p_account_id);
$$;

revoke all on function public.ts_friend_count(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_are_friends — 두 계정이 친구인지(status=accepted). 방향은 무관하다. 검색·귓속말·
-- 로비 초대 등 여러 곳에서 반복되던 조건이라 여기 하나로 뺐다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_are_friends(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.friend_requests
     where status = 'accepted'
       and ((requester_account_id = p_a and addressee_account_id = p_b)
         or (requester_account_id = p_b and addressee_account_id = p_a))
  );
$$;

revoke all on function public.ts_are_friends(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_search — 닉네임 정확 일치(대소문자 무시) 검색. 부분 검색은 전체 유저 스캔이
-- 가능해져 열지 않는다. 이미 친구·요청 중인지 status도 같이 돌려준다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_search(p_nickname text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_target uuid;
  v_status text;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_nickname is null or btrim(p_nickname) = '' then
    raise exception 'friend_nickname_empty';
  end if;

  select account_id into v_target
    from public.display_names
   where lower(trim(display_name)) = lower(trim(p_nickname));

  if not found then
    raise exception 'friend_nickname_not_found';
  end if;
  if v_target = v_uid then
    raise exception 'friend_self_request';
  end if;
  -- 나를 차단한 사람은 검색에 나오지 않는다 — 닉네임을 알아도 접속 시각을 볼 수 없게.
  if exists (select 1 from public.player_blocks where blocker_account_id = v_target and blocked_account_id = v_uid) then
    raise exception 'friend_nickname_not_found';
  end if;

  select case
           when status = 'accepted' then 'friends'
           when status = 'pending' and requester_account_id = v_uid then 'request_sent'
           when status = 'pending' and addressee_account_id = v_uid then 'request_received'
           else 'none'
         end
    into v_status
    from public.friend_requests
   where status in ('pending', 'accepted')
     and ((requester_account_id = v_uid and addressee_account_id = v_target)
       or (requester_account_id = v_target and addressee_account_id = v_uid))
   order by created_at desc
   limit 1;

  -- 내가 차단한 상대. 차단하면 친구 관계·요청이 정리되므로 위 결과보다 앞선다.
  if exists (select 1 from public.player_blocks where blocker_account_id = v_uid and blocked_account_id = v_target) then
    v_status := 'blocked';
  end if;

  return jsonb_build_object(
    'account_id', v_target,
    'display_name', (select display_name from public.display_names where account_id = v_target),
    'status', coalesce(v_status, 'none'),
    -- 검색은 닉네임 정확 일치라 이미 닉네임을 아는 사람만 조회할 수 있다(부분 검색·목록 열람 불가).
    -- 그 전제 위에서 노출하기로 한 값이다 — 보이기 싫으면 차단한다(차단한 사람에게는 검색되지 않는다).
    'last_activity_at', (select last_activity_at from public.user_profiles where account_id = v_target)
  );
end;
$$;

comment on function public.ts_friend_search(text) is
  '닉네임 정확 일치(대소문자 무시)로 유저 검색. 친구·요청 상태도 같이 반환.';

revoke all on function public.ts_friend_search(text) from public, anon;
grant execute on function public.ts_friend_search(text) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_request_send — 친구 요청 전송. 상대가 이미 나에게 보낸 pending이 있으면
-- 즉시 상호 수락으로 전환한다(상호 요청 교착 방지).
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_request_send(p_target_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_now      timestamptz := now();
  v_existing public.friend_requests%rowtype;
  v_cfg      public.friend_settings%rowtype;
  v_new_id   uuid;
  v_last     timestamptz;
  v_count    int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_target_account_id is null then
    raise exception 'friend_target_required';
  end if;
  if p_target_account_id = v_uid then
    raise exception 'friend_self_request';
  end if;

  v_cfg := public.ts_friend_settings();

  -- 아직 행이 없으면 아래 FOR UPDATE가 잠글 대상이 없어 동시 요청이 안 걸린다 — A→B·B→A가
  -- 정확히 동시에 들어오면 둘 다 "없음"을 보고 각자 pending 행을 만들어 영원히 안 합쳐질 수
  -- 있다. 쌍 자체를 advisory lock으로 잠가 한쪽씩 처리되게 한다.
  perform pg_advisory_xact_lock(hashtextextended(
    least(v_uid, p_target_account_id)::text || ':' || greatest(v_uid, p_target_account_id)::text, 0));

  -- 차단은 같은 쌍 잠금 안에서 본다 — 차단과 친구 요청이 엇갈려 들어와도 순서가 선다.
  perform public.ts_player_block_guard(v_uid, p_target_account_id);

  -- 두 사람 사이의 최신 유효 행(가는 방향 무관)을 잠근다 — 동시 요청·중복 요청을 직렬화.
  select * into v_existing
    from public.friend_requests
   where status in ('pending', 'accepted')
     and ((requester_account_id = v_uid and addressee_account_id = p_target_account_id)
       or (requester_account_id = p_target_account_id and addressee_account_id = v_uid))
   order by created_at desc
   limit 1
   for update;

  if found then
    if v_existing.status = 'accepted' then
      raise exception 'friend_already_friends';
    end if;
    if v_existing.requester_account_id = p_target_account_id then
      -- 상호 요청이라 여기서 친구가 된다 — 양쪽 상한을 모두 확인한다.
      if public.ts_friend_count(v_uid) >= v_cfg.max_friends then
        raise exception 'friend_limit_reached';
      end if;
      if public.ts_friend_count(p_target_account_id) >= v_cfg.max_friends then
        raise exception 'friend_target_limit_reached';
      end if;
      update public.friend_requests set status = 'accepted', responded_at = v_now where id = v_existing.id;
      return jsonb_build_object('status', 'accepted', 'request_id', v_existing.id);
    end if;
    raise exception 'friend_request_already_sent';
  end if;

  -- 새 요청을 만들 때만 도배·상한을 본다. 위 상호 수락 경로는 요청을 새로 만드는 게 아니라
  -- 이미 온 요청을 받는 것이라 쿨다운·대기 상한 대상이 아니다.
  if v_cfg.request_cooldown_seconds > 0 then
    select max(created_at) into v_last
      from public.friend_requests where requester_account_id = v_uid;
    if v_last is not null and v_last > v_now - make_interval(secs => v_cfg.request_cooldown_seconds) then
      raise exception 'friend_request_too_fast';
    end if;
  end if;

  if public.ts_friend_count(v_uid) >= v_cfg.max_friends then
    raise exception 'friend_limit_reached';
  end if;

  -- 상대가 꽉 찼으면 여기서 거절한다. 안 그러면 요청은 들어가지만 상대가 수락을 누를 때
  -- 거절되고, 그 요청은 pending 으로 남아 보낸 쪽의 대기 상한만 영구히 갉아먹는다.
  if public.ts_friend_count(p_target_account_id) >= v_cfg.max_friends then
    raise exception 'friend_target_limit_reached';
  end if;

  select count(*) into v_count
    from public.friend_requests
   where requester_account_id = v_uid and status = 'pending';
  if v_count >= v_cfg.max_pending_sent then
    raise exception 'friend_pending_limit_reached';
  end if;

  insert into public.friend_requests (requester_account_id, addressee_account_id)
  values (v_uid, p_target_account_id)
  returning id into v_new_id;

  return jsonb_build_object('status', 'pending', 'request_id', v_new_id);
end;
$$;

comment on function public.ts_friend_request_send(uuid) is
  '친구 요청 전송. 상대가 이미 나에게 보낸 pending이 있으면 즉시 상호 수락으로 전환.';

revoke all on function public.ts_friend_request_send(uuid) from public, anon;
grant execute on function public.ts_friend_request_send(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_requests_list — 내가 받은/보낸 대기 중 요청 목록.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_requests_list(p_direction text default 'incoming')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_direction not in ('incoming', 'outgoing') then
    raise exception 'friend_direction_invalid';
  end if;

  if p_direction = 'incoming' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
               'request_id', r.id, 'account_id', r.requester_account_id,
               'display_name', coalesce(d.display_name, ''), 'created_at', r.created_at,
               'last_activity_at', p.last_activity_at)
             order by r.created_at desc)
        from public.friend_requests r
        left join public.display_names d on d.account_id = r.requester_account_id
        left join public.user_profiles p on p.account_id = r.requester_account_id
       where r.addressee_account_id = v_uid and r.status = 'pending'
    ), '[]'::jsonb);
  else
    return coalesce((
      select jsonb_agg(jsonb_build_object(
               'request_id', r.id, 'account_id', r.addressee_account_id,
               'display_name', coalesce(d.display_name, ''), 'created_at', r.created_at,
               'last_activity_at', p.last_activity_at)
             order by r.created_at desc)
        from public.friend_requests r
        left join public.display_names d on d.account_id = r.addressee_account_id
        left join public.user_profiles p on p.account_id = r.addressee_account_id
       where r.requester_account_id = v_uid and r.status = 'pending'
    ), '[]'::jsonb);
  end if;
end;
$$;

comment on function public.ts_friend_requests_list(text) is
  '내 대기 중 친구 요청 목록. p_direction: incoming(받은)/outgoing(보낸).';

revoke all on function public.ts_friend_requests_list(text) from public, anon;
grant execute on function public.ts_friend_requests_list(text) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_request_respond — 받은 요청을 수락/거절한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_request_respond(p_request_id uuid, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.friend_requests%rowtype;
  v_cfg public.friend_settings%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_req from public.friend_requests where id = p_request_id for update;
  if not found or v_req.addressee_account_id <> v_uid then
    raise exception 'friend_request_not_found';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'friend_request_not_pending';
  end if;

  -- 요청을 보낸 뒤 그 사이에 양쪽 중 한 명이 상한을 채웠을 수 있어 수락 시점에 다시 본다.
  if p_accept then
    perform public.ts_player_block_guard(v_uid, v_req.requester_account_id);
    v_cfg := public.ts_friend_settings();
    if public.ts_friend_count(v_uid) >= v_cfg.max_friends then
      raise exception 'friend_limit_reached';
    end if;
    if public.ts_friend_count(v_req.requester_account_id) >= v_cfg.max_friends then
      raise exception 'friend_target_limit_reached';
    end if;
  end if;

  update public.friend_requests
     set status = case when p_accept then 'accepted' else 'declined' end,
         responded_at = now()
   where id = p_request_id;

  return jsonb_build_object('status', case when p_accept then 'accepted' else 'declined' end);
end;
$$;

comment on function public.ts_friend_request_respond(uuid, boolean) is
  '받은 친구 요청 수락/거절. 본인이 addressee인 pending 요청만 처리.';

revoke all on function public.ts_friend_request_respond(uuid, boolean) from public, anon;
grant execute on function public.ts_friend_request_respond(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_request_cancel — 내가 보낸 pending 요청을 취소한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_request_cancel(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.friend_requests%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_req from public.friend_requests where id = p_request_id for update;
  if not found or v_req.requester_account_id <> v_uid then
    raise exception 'friend_request_not_found';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'friend_request_not_pending';
  end if;

  update public.friend_requests set status = 'cancelled', responded_at = now() where id = p_request_id;

  return jsonb_build_object('status', 'cancelled');
end;
$$;

comment on function public.ts_friend_request_cancel(uuid) is
  '내가 보낸 pending 친구 요청 취소.';

revoke all on function public.ts_friend_request_cancel(uuid) from public, anon;
grant execute on function public.ts_friend_request_cancel(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friends_list — 내 친구 목록.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friends_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'account_id', r.other_id, 'display_name', coalesce(d.display_name, ''), 'since', r.responded_at,
             'last_activity_at', p.last_activity_at)
           order by r.responded_at desc)
      from (
        select responded_at,
               case when requester_account_id = v_uid then addressee_account_id else requester_account_id end as other_id
          from public.friend_requests
         where status = 'accepted' and (requester_account_id = v_uid or addressee_account_id = v_uid)
      ) r
      left join public.display_names d on d.account_id = r.other_id
      left join public.user_profiles p on p.account_id = r.other_id
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_friends_list() is
  '내 친구 목록(닉네임 포함).';

revoke all on function public.ts_friends_list() from public, anon;
grant execute on function public.ts_friends_list() to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_remove — 친구를 삭제한다(관계 행을 지워 다시 요청 가능한 상태로 되돌린다).
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_remove(p_friend_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n   int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  delete from public.friend_requests
   where status = 'accepted'
     and ((requester_account_id = v_uid and addressee_account_id = p_friend_account_id)
       or (requester_account_id = p_friend_account_id and addressee_account_id = v_uid));
  get diagnostics v_n = row_count;

  if v_n = 0 then
    raise exception 'friend_not_found';
  end if;

  return jsonb_build_object('status', 'removed');
end;
$$;

comment on function public.ts_friend_remove(uuid) is
  '친구 삭제. 관계 행을 지워 다시 요청 가능한 상태로 되돌린다.';

revoke all on function public.ts_friend_remove(uuid) from public, anon;
grant execute on function public.ts_friend_remove(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_limits — 게임이 화면에 "1 / 100" 같은 분모를 띄우려면 상한을 알아야 한다.
--   운영 콘솔에서 바꾸는 값이라 게임에 박아 두면 바꾸는 순간 화면이 틀려진다.
--   ts_friend_settings() 는 운영 전용이라 클라이언트용으로 따로 연다(읽기만, 세 값뿐).
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_limits()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'max_friends',              c.max_friends,
           'max_pending_sent',         c.max_pending_sent,
           'request_cooldown_seconds', c.request_cooldown_seconds)
    from public.ts_friend_settings() c;
$$;

comment on function public.ts_friend_limits() is
  '친구 기능 제한값 읽기(클라이언트용). 값만 돌려주고 수정은 운영 전용이다.';

revoke all on function public.ts_friend_limits() from public, anon;
grant execute on function public.ts_friend_limits() to authenticated;

-- ---------------------------------------------------------------------------
-- 친구 1:1 채팅(귓속말) — 18절 채팅 인프라(chat_channels·chat_messages)를 그대로 쓴다.
-- kind='direct' 채널은 18절 주석에 "미구현"으로 남아 있던 것을 여기서 채운다: 채널 행은
-- 하나뿐이고, 실제로 대화를 가르는 건 scope_key(정렬된 계정쌍)다. 친구가 아니면 보낼 수 없다.
-- ---------------------------------------------------------------------------

insert into public.chat_channels (kind, code, display_name, max_length, slow_mode_seconds, retention_days)
values ('direct', 'direct', '귓속말', 500, 0, 30)
on conflict (code) do nothing;

create or replace function public.ts_chat_direct_scope_key(p_a uuid, p_b uuid)
returns text
language sql
immutable
set search_path = public
as $$
  select least(p_a, p_b)::text || ':' || greatest(p_a, p_b)::text;
$$;

revoke all on function public.ts_chat_direct_scope_key(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_chat_send_direct — 친구에게 귓속말 발송. 길이·뮤트·도배 검사는 18절 ts_chat_send와 동일.
-- ---------------------------------------------------------------------------
create or replace function public.ts_chat_send_direct(p_target_account_id uuid, p_content text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_user  text;
  v_name  text;
  c       public.chat_channels%rowtype;
  v_scope text;
  v_text  text;
  v_last  timestamptz;
  v_id    bigint;
  v_at    timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_target_account_id is null then
    raise exception 'friend_target_required';
  end if;
  if p_target_account_id = v_uid then
    raise exception 'friend_self_request';
  end if;
  if not public.ts_are_friends(v_uid, p_target_account_id) then
    raise exception 'friend_not_found';
  end if;

  select * into c from public.chat_channels where code = 'direct';
  if not found or not c.is_active then
    raise exception 'chat_channel_inactive';
  end if;

  v_text := btrim(coalesce(p_content, ''));
  if v_text = '' then
    raise exception 'chat_message_empty';
  end if;
  if char_length(v_text) > c.max_length then
    raise exception 'chat_message_too_long';
  end if;
  v_text := public.ts_mask_banned_words(v_text);

  if exists (
    select 1 from public.chat_mutes m
     where m.account_id = v_uid and m.until > now()
       and (m.channel_id is null or m.channel_id = c.id)
  ) then
    raise exception 'chat_muted';
  end if;

  v_scope := public.ts_chat_direct_scope_key(v_uid, p_target_account_id);

  if c.slow_mode_seconds > 0 then
    select max(created_at) into v_last
      from public.chat_messages
     where channel_id = c.id and scope_key = v_scope and account_id = v_uid;
    if v_last is not null and v_last > now() - make_interval(secs => c.slow_mode_seconds) then
      raise exception 'chat_too_fast';
    end if;
  end if;

  select user_id into v_user from public.user_profiles  where account_id = v_uid;
  select display_name into v_name from public.display_names where account_id = v_uid;

  insert into public.chat_messages (channel_id, scope_key, account_id, user_id, display_name, content)
  values (c.id, v_scope, v_uid, coalesce(v_user, v_uid::text), coalesce(v_name, ''), v_text)
  returning id, created_at into v_id, v_at;

  return jsonb_build_object('id', v_id, 'created_at', v_at);
end;
$$;

comment on function public.ts_chat_send_direct(uuid, text) is
  '친구에게 귓속말 발송. 친구가 아니면 friend_not_found로 실패.';

revoke all on function public.ts_chat_send_direct(uuid, text) from public, anon;
grant execute on function public.ts_chat_send_direct(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_chat_fetch_direct — 특정 친구와의 대화를 커서 조회. after_id<=0이면 최근 p_limit개.
-- ---------------------------------------------------------------------------
create or replace function public.ts_chat_fetch_direct(p_target_account_id uuid, p_after_id bigint default 0, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_scope text;
  c       public.chat_channels%rowtype;
  v_limit int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_target_account_id is null then
    raise exception 'friend_target_required';
  end if;

  select * into c from public.chat_channels where code = 'direct';
  if not found then
    raise exception 'chat_channel_inactive';
  end if;

  -- 내가 차단한 상대와의 대화는 보이지 않는다.
  if exists (select 1 from public.player_blocks where blocker_account_id = v_uid and blocked_account_id = p_target_account_id) then
    return '[]'::jsonb;
  end if;

  v_scope := public.ts_chat_direct_scope_key(v_uid, p_target_account_id);
  v_limit := least(greatest(coalesce(p_limit, 50), 1), 200);

  if coalesce(p_after_id, 0) <= 0 then
    return coalesce((
      select jsonb_agg(t order by t.id)
        from (
          select m.id, m.account_id, m.user_id, m.display_name,
                 case when m.deleted_at is null then m.content else null end as content,
                 (m.deleted_at is not null) as deleted, m.created_at
            from public.chat_messages m
           where m.channel_id = c.id and m.scope_key = v_scope
           order by m.id desc limit v_limit
        ) t
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(t order by t.id)
      from (
        select m.id, m.account_id, m.user_id, m.display_name,
               case when m.deleted_at is null then m.content else null end as content,
               (m.deleted_at is not null) as deleted, m.created_at
          from public.chat_messages m
         where m.channel_id = c.id and m.scope_key = v_scope and m.id > p_after_id
         order by m.id limit v_limit
      ) t
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_chat_fetch_direct(uuid, bigint, int) is
  '특정 친구와의 귓속말 커서 조회. after_id<=0이면 최근 메시지부터.';

revoke all on function public.ts_chat_fetch_direct(uuid, bigint, int) from public, anon;
grant execute on function public.ts_chat_fetch_direct(uuid, bigint, int) to authenticated;

-- ---------------------------------------------------------------------------
-- 로비 채팅 — 18절 채팅 인프라를 재사용한다. kind='group' 채널 하나에 로비 id를 범위 키로
-- 써서, 그 로비 사람들끼리만 보이는 대화가 된다. 귓속말과 같은 방식이라 글자 수 제한·도배
-- 방지·운영자 삭제·보관 기간 정리가 그대로 따라온다.
--   초대가 친구로 제한되지 않으므로 로비에는 친구가 아닌 사람이 섞인다 — 귓속말(친구 전용)로는
--   대화가 안 되는 조합이라 이 채널이 필요하다.
--   보관 1일: 로비는 10분이면 닫히므로 대화를 길게 남길 이유가 없다.
-- ---------------------------------------------------------------------------
insert into public.chat_channels (kind, code, display_name, max_length, slow_mode_seconds, retention_days)
values ('group', 'lobby', '로비 채팅', 300, 1, 1)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_chat_member — 그 로비에서 대화할 자격이 있는지. 없으면 예외.
--   수락해서 실제로 방에 들어온 사람만이다. 초대만 받은 상태는 막는다 — 열어 두면 초대가
--   "모르는 사람에게 말을 거는 통로"가 되어, 귓속말을 친구로 제한한 것이 그대로 뚫린다.
--   수락 전에 물어볼 일이 있으면 들어와서 묻고 나가면 된다(나가기는 되돌릴 수 있다).
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_chat_member(p_lobby_id uuid, p_account_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_status text;
begin
  if not exists (select 1 from public.match_lobbies
                  where id = p_lobby_id and status in ('open', 'started')) then
    raise exception 'match_lobby_not_open';
  end if;

  select status into v_status from public.match_lobby_members
   where lobby_id = p_lobby_id and account_id = p_account_id;

  if not found or v_status <> 'accepted' then
    raise exception 'match_lobby_member_not_found';
  end if;
end;
$$;

revoke all on function public.ts_match_lobby_chat_member(uuid, uuid) from public, anon, authenticated;

create or replace function public.ts_chat_send_lobby(p_lobby_id uuid, p_content text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_user  text;
  v_name  text;
  c       public.chat_channels%rowtype;
  v_scope text;
  v_text  text;
  v_last  timestamptz;
  v_id    bigint;
  v_at    timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_lobby_id is null then
    raise exception 'match_lobby_not_found';
  end if;

  perform public.ts_match_lobby_chat_member(p_lobby_id, v_uid);

  select * into c from public.chat_channels where code = 'lobby';
  if not found or not c.is_active then
    raise exception 'chat_channel_inactive';
  end if;

  v_text := btrim(coalesce(p_content, ''));
  if v_text = '' then
    raise exception 'chat_message_empty';
  end if;
  if char_length(v_text) > c.max_length then
    raise exception 'chat_message_too_long';
  end if;
  v_text := public.ts_mask_banned_words(v_text);

  if exists (
    select 1 from public.chat_mutes m
     where m.account_id = v_uid and m.until > now()
       and (m.channel_id is null or m.channel_id = c.id)
  ) then
    raise exception 'chat_muted';
  end if;

  v_scope := p_lobby_id::text;

  if c.slow_mode_seconds > 0 then
    select max(created_at) into v_last
      from public.chat_messages
     where channel_id = c.id and scope_key = v_scope and account_id = v_uid;
    if v_last is not null and v_last > now() - make_interval(secs => c.slow_mode_seconds) then
      raise exception 'chat_too_fast';
    end if;
  end if;

  select user_id into v_user from public.user_profiles  where account_id = v_uid;
  select display_name into v_name from public.display_names where account_id = v_uid;

  insert into public.chat_messages (channel_id, scope_key, account_id, user_id, display_name, content)
  values (c.id, v_scope, v_uid, coalesce(v_user, v_uid::text), coalesce(v_name, ''), v_text)
  returning id, created_at into v_id, v_at;

  return jsonb_build_object('id', v_id, 'created_at', v_at);
end;
$$;

comment on function public.ts_chat_send_lobby(uuid, text) is
  '로비 대화 보내기. 수락한 멤버만 가능하고(초대만 받은 상태는 불가) 로비가 닫히면 막힌다.';

revoke all on function public.ts_chat_send_lobby(uuid, text) from public, anon;
grant execute on function public.ts_chat_send_lobby(uuid, text) to authenticated;

create or replace function public.ts_chat_fetch_lobby(
  p_lobby_id uuid,
  p_after_id bigint default 0,
  p_limit    int    default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  c       public.chat_channels%rowtype;
  v_scope text;
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_lobby_id is null then
    raise exception 'match_lobby_not_found';
  end if;

  perform public.ts_match_lobby_chat_member(p_lobby_id, v_uid);

  select * into c from public.chat_channels where code = 'lobby';
  if not found then
    raise exception 'chat_channel_not_found';
  end if;

  v_scope := p_lobby_id::text;

  if coalesce(p_after_id, 0) <= 0 then
    return coalesce((
      select jsonb_agg(t order by t.id)
        from (
          select m.id, m.account_id, m.user_id, m.display_name,
                 case when m.deleted_at is null then m.content else null end as content,
                 (m.deleted_at is not null) as deleted, m.created_at
            from public.chat_messages m
           where m.channel_id = c.id and m.scope_key = v_scope
             and not exists (select 1 from public.player_blocks b where b.blocker_account_id = v_uid and b.blocked_account_id = m.account_id)
           order by m.id desc limit v_limit
        ) t
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(t order by t.id)
      from (
        select m.id, m.account_id, m.user_id, m.display_name,
               case when m.deleted_at is null then m.content else null end as content,
               (m.deleted_at is not null) as deleted, m.created_at
          from public.chat_messages m
         where m.channel_id = c.id and m.scope_key = v_scope and m.id > p_after_id
           and not exists (select 1 from public.player_blocks b where b.blocker_account_id = v_uid and b.blocked_account_id = m.account_id)
         order by m.id limit v_limit
      ) t
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_chat_fetch_lobby(uuid, bigint, int) is
  '로비 대화 커서 조회. after_id<=0이면 최근 메시지부터.';

revoke all on function public.ts_chat_fetch_lobby(uuid, bigint, int) from public, anon;
grant execute on function public.ts_chat_fetch_lobby(uuid, bigint, int) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_friend_request_cleanup — 오래 방치된 대기 요청을 취소로 돌린다. cron이 호출.
--   대기 상한(max_pending_sent)은 pending 개수로 세므로, 무시된 요청이 영원히 남으면
--   그 상한이 "평생 보낼 수 있는 요청 수"가 되어 버린다. 요청을 무시하는 건 흔한 행동이라
--   서버가 스스로 회복시켜 준다 — 로비의 expires_at·cleanup과 같은 역할이다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_friend_request_cleanup(p_days int default 30)
returns int
language sql
security definer
set search_path = public
as $$
  with stale as (
    update public.friend_requests
       set status = 'cancelled', responded_at = now()
     where status = 'pending'
       and created_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
    returning id
  )
  select count(*)::int from stale;
$$;

comment on function public.ts_friend_request_cleanup(int) is
  '30일 넘게 방치된 pending 친구 요청을 cancelled로 전환. cron이 하루 한 번 호출.';

revoke all on function public.ts_friend_request_cleanup(int) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ts_friend_request_cleanup') where exists (select 1 from cron.job where jobname = 'ts_friend_request_cleanup');
    perform cron.schedule('ts_friend_request_cleanup', '20 4 * * *', $cron$ select public.ts_friend_request_cleanup(); $cron$);
  end if;
end $$;

-- =============================================================================
-- 운영자 RPC (service_role 전용)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_admin_friend_overview — 특정 플레이어의 친구 관계 한눈에 보기.
--   "친구가 사라졌다" 같은 문의를 확인하려면 친구 목록과 대기 중 요청을 같이 봐야 한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_friend_overview(p_account_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'account_id',   p_account_id,
    'display_name', coalesce((select display_name from public.display_names where account_id = p_account_id), ''),
    'friend_count', public.ts_friend_count(p_account_id),
    'max_friends',  (public.ts_friend_settings()).max_friends,
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
               'account_id', r.other_id, 'display_name', coalesce(d.display_name, ''),
               'since', r.responded_at)
             order by r.responded_at desc)
        from (
          select responded_at,
                 case when requester_account_id = p_account_id then addressee_account_id else requester_account_id end as other_id
            from public.friend_requests
           where status = 'accepted'
             and (requester_account_id = p_account_id or addressee_account_id = p_account_id)
        ) r
        left join public.display_names d on d.account_id = r.other_id
    ), '[]'::jsonb),
    'incoming', coalesce((
      select jsonb_agg(jsonb_build_object(
               'request_id', r.id, 'account_id', r.requester_account_id,
               'display_name', coalesce(d.display_name, ''), 'created_at', r.created_at)
             order by r.created_at desc)
        from public.friend_requests r
        left join public.display_names d on d.account_id = r.requester_account_id
       where r.addressee_account_id = p_account_id and r.status = 'pending'
    ), '[]'::jsonb),
    'outgoing', coalesce((
      select jsonb_agg(jsonb_build_object(
               'request_id', r.id, 'account_id', r.addressee_account_id,
               'display_name', coalesce(d.display_name, ''), 'created_at', r.created_at)
             order by r.created_at desc)
        from public.friend_requests r
        left join public.display_names d on d.account_id = r.addressee_account_id
       where r.requester_account_id = p_account_id and r.status = 'pending'
    ), '[]'::jsonb)
  );
$$;

comment on function public.ts_admin_friend_overview(uuid) is
  '플레이어 한 명의 친구 목록·대기 요청·상한 현황. service_role 전용.';

revoke all on function public.ts_admin_friend_overview(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_friend_overview(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_friend_settings_get / _update — 제한값 조회·수정.
-- ---------------------------------------------------------------------------
-- 둘 다 jsonb 로 돌려준다. 행 타입(returns public.friend_settings)으로 두면 PostgREST 가
-- "여러 줄이 될 수 있는 것"으로 보고 배열로 감싸 보내, 운영 콘솔이 값을 못 읽는다.
-- 이 파일의 다른 운영 RPC 도 전부 jsonb 다.
drop function if exists public.ts_admin_friend_settings_get();
drop function if exists public.ts_admin_friend_settings_update(int, int, int);

create or replace function public.ts_admin_friend_settings_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'max_friends',              c.max_friends,
           'max_pending_sent',         c.max_pending_sent,
           'request_cooldown_seconds', c.request_cooldown_seconds,
           'updated_at',               c.updated_at,
           'updated_by',               c.updated_by)
    from public.ts_friend_settings() c;
$$;

comment on function public.ts_admin_friend_settings_get() is
  '친구 제한값 조회. service_role 전용.';

revoke all on function public.ts_admin_friend_settings_get() from public, anon, authenticated;
grant execute on function public.ts_admin_friend_settings_get() to service_role;

create or replace function public.ts_admin_friend_settings_update(
  p_max_friends              int,
  p_max_pending_sent         int,
  p_request_cooldown_seconds int,
  p_by                       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_row public.friend_settings%rowtype;
begin
  -- 테이블 CHECK 는 하한만 본다. 상한이 없으면 오타 하나로 기능이 멈춘다 — 간격은 초 단위라
  -- 3600 을 넣으면 "최근 1시간 안에 요청한 모든 유저"가 차단되고, 그 실패는 정상 거절로
  -- 분류돼 로그에도 빨갛게 안 뜬다. 그래서 여기서 범위를 먼저 막는다.
  --   친구 수 1~1000 · 대기 요청 1~500 · 간격 0~300초(0은 "제한 없음", 화면 안내와 같다).
  -- 값을 더 키워야 하면 이 세 줄만 고치면 된다.
  if p_max_friends is null or p_max_pending_sent is null or p_request_cooldown_seconds is null
     or p_max_friends              not between 1 and 1000
     or p_max_pending_sent         not between 1 and 500
     or p_request_cooldown_seconds not between 0 and 300 then
    raise exception 'friend_settings_out_of_range';
  end if;

  insert into public.friend_settings (id, max_friends, max_pending_sent, request_cooldown_seconds, updated_at, updated_by)
  values (1, p_max_friends, p_max_pending_sent, p_request_cooldown_seconds, now(), p_by)
  on conflict (id) do update
    set max_friends              = excluded.max_friends,
        max_pending_sent         = excluded.max_pending_sent,
        request_cooldown_seconds = excluded.request_cooldown_seconds,
        updated_at               = now(),
        updated_by               = excluded.updated_by
  returning * into v_row;

  return jsonb_build_object(
           'max_friends',              v_row.max_friends,
           'max_pending_sent',         v_row.max_pending_sent,
           'request_cooldown_seconds', v_row.request_cooldown_seconds,
           'updated_at',               v_row.updated_at,
           'updated_by',               v_row.updated_by);
end;
$$;

comment on function public.ts_admin_friend_settings_update(int, int, int, text) is
  '친구 제한값 수정. 범위를 벗어나면 friend_settings_out_of_range. service_role 전용.';

revoke all on function public.ts_admin_friend_settings_update(int, int, int, text) from public, anon, authenticated;
grant execute on function public.ts_admin_friend_settings_update(int, int, int, text) to service_role;

-- ---------------------------------------------------------------------------
-- 플레이어 차단 — player_blocks
--   차단한 사람(blocker)이 차단당한 사람(blocked)을 한 줄로 남긴다. 효과는 서버가 지킨다:
--     · 친구 요청·로비 초대는 어느 쪽이 차단했든 거절(ts_player_block_guard)
--     · 차단하는 순간 둘 사이의 친구 관계·대기 요청·대기 초대를 정리(ts_player_block)
--     · 차단한 사람에게는 상대의 채팅이 내려가지 않음(채팅 조회 함수들이 거른다)
--     · 상대가 나를 차단했으면 닉네임 검색에서 나오지 않음(ts_friend_search)
--   깔린 옛 빌드도 이 효과를 그대로 받는다 — 전부 서버 함수 안에서 거르기 때문이다.
--   계정을 지우면 FK 로 함께 지워진다.
-- ---------------------------------------------------------------------------
create table if not exists public.player_blocks (
  blocker_account_id uuid not null references auth.users (id) on delete cascade,
  blocked_account_id uuid not null references auth.users (id) on delete cascade,
  created_at         timestamptz not null default now(),
  primary key (blocker_account_id, blocked_account_id),
  constraint player_blocks_not_self check (blocker_account_id <> blocked_account_id)
);

-- 「나를 차단한 사람」을 찾는 반대 방향 조회(검색·초대 판정)용.
create index if not exists player_blocks_blocked_idx on public.player_blocks (blocked_account_id);

comment on table public.player_blocks is
  '플레이어 간 차단. 효과(친구 요청·초대 거절, 채팅 숨김, 검색 숨김)는 서버 함수가 지킨다. 클라이언트 직접 접근 없음.';

alter table public.player_blocks enable row level security;
revoke all on table public.player_blocks from anon, authenticated;

-- ts_player_block_guard — 나(p_me)와 상대 사이에 차단이 있으면 예외. 친구 요청·로비 초대가 함께 쓴다.
--   내가 막았으면 player_blocked(게임이 "차단을 풀어야 한다"고 안내), 상대가 막았으면 blocked_by_player.
create or replace function public.ts_player_block_guard(p_me uuid, p_other uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_me is null or p_other is null or p_me = p_other then
    return;
  end if;
  if exists (select 1 from public.player_blocks where blocker_account_id = p_me and blocked_account_id = p_other) then
    raise exception 'player_blocked';
  end if;
  if exists (select 1 from public.player_blocks where blocker_account_id = p_other and blocked_account_id = p_me) then
    raise exception 'blocked_by_player';
  end if;
end;
$$;

revoke all on function public.ts_player_block_guard(uuid, uuid) from public, anon, authenticated;

-- ts_player_block — 상대를 차단한다. 이미 차단했으면 그대로 성공.
--   한 계정이 차단할 수 있는 수는 500 — 채팅 조회마다 이 목록을 거르므로 끝없이 늘지 않게 둔다.
create or replace function public.ts_player_block(p_target_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_target_account_id is null then
    raise exception 'player_target_required';
  end if;
  if p_target_account_id = v_uid then
    raise exception 'player_target_self';
  end if;
  if not exists (select 1 from auth.users where id = p_target_account_id) then
    raise exception 'player_not_found';
  end if;

  -- 친구 요청과 같은 쌍 잠금 — 차단과 친구 요청·수락이 엇갈려 들어와도 한쪽씩 처리된다.
  perform pg_advisory_xact_lock(hashtextextended(
    least(v_uid, p_target_account_id)::text || ':' || greatest(v_uid, p_target_account_id)::text, 0));

  if not exists (select 1 from public.player_blocks
                  where blocker_account_id = v_uid and blocked_account_id = p_target_account_id) then
    if (select count(*) from public.player_blocks where blocker_account_id = v_uid) >= 500 then
      raise exception 'player_block_limit_reached';
    end if;
    insert into public.player_blocks (blocker_account_id, blocked_account_id)
    values (v_uid, p_target_account_id)
    on conflict do nothing;
  end if;

  -- 친구였으면 끊는다(행을 지우는 것은 친구 삭제와 같다). 오가던 대기 요청도 닫는다.
  delete from public.friend_requests
   where status = 'accepted'
     and ((requester_account_id = v_uid and addressee_account_id = p_target_account_id)
       or (requester_account_id = p_target_account_id and addressee_account_id = v_uid));
  update public.friend_requests
     set status = 'cancelled', responded_at = now()
   where status = 'pending'
     and ((requester_account_id = v_uid and addressee_account_id = p_target_account_id)
       or (requester_account_id = p_target_account_id and addressee_account_id = v_uid));

  -- 열린 로비에서 한쪽이 방장이고 다른 쪽이 아직 초대만 받은 상태면 그 초대를 거절로 닫는다.
  update public.match_lobby_members m
     set status = 'declined', responded_at = now()
    from public.match_lobbies l
   where l.id = m.lobby_id and l.status = 'open' and m.status = 'invited'
     and ((l.host_account_id = v_uid and m.account_id = p_target_account_id)
       or (l.host_account_id = p_target_account_id and m.account_id = v_uid));

  return jsonb_build_object('status', 'blocked');
end;
$$;

comment on function public.ts_player_block(uuid) is
  '플레이어 차단. 친구 관계·대기 요청·대기 초대를 함께 정리한다. 이미 차단했으면 그대로 성공.';

revoke all on function public.ts_player_block(uuid) from public, anon;
grant execute on function public.ts_player_block(uuid) to authenticated;

-- ts_player_unblock — 차단을 푼다. 끊긴 친구 관계는 되살리지 않는다.
create or replace function public.ts_player_unblock(p_target_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n   int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_target_account_id is null then
    raise exception 'player_target_required';
  end if;

  delete from public.player_blocks
   where blocker_account_id = v_uid and blocked_account_id = p_target_account_id;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'player_block_not_found';
  end if;

  return jsonb_build_object('status', 'unblocked');
end;
$$;

comment on function public.ts_player_unblock(uuid) is
  '플레이어 차단 해제. 차단 때 끊긴 친구 관계는 되살리지 않는다.';

revoke all on function public.ts_player_unblock(uuid) from public, anon;
grant execute on function public.ts_player_unblock(uuid) to authenticated;

-- ts_player_blocks_list — 내가 차단한 플레이어 목록(최근 차단 순).
create or replace function public.ts_player_blocks_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'account_id', b.blocked_account_id,
             'display_name', coalesce(d.display_name, ''),
             'blocked_at', b.created_at)
           order by b.created_at desc)
      from public.player_blocks b
      left join public.display_names d on d.account_id = b.blocked_account_id
     where b.blocker_account_id = v_uid
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_player_blocks_list() is
  '내가 차단한 플레이어 목록(닉네임 포함, 최근 차단 순).';

revoke all on function public.ts_player_blocks_list() from public, anon;
grant execute on function public.ts_player_blocks_list() to authenticated;

-- ts_player_blocked_among — 넘긴 계정들 중 나와 어느 방향이든 차단이 걸린 계정만 돌려준다.
--   게임이 자체 매칭에서 짝을 고를 때 쓴다. 방향은 알려 주지 않는다 — 누가 나를 막았는지까지
--   드러내지 않으려는 것이다. 한 번에 200개까지.
create or replace function public.ts_player_blocked_among(p_account_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if coalesce(array_length(p_account_ids, 1), 0) > 200 then
    raise exception 'player_ids_too_many';
  end if;

  return coalesce((
    select jsonb_agg(distinct t.id)
      from unnest(coalesce(p_account_ids, '{}')) as t(id)
     where t.id is not null and t.id <> v_uid
       and exists (select 1 from public.player_blocks b
                    where (b.blocker_account_id = v_uid and b.blocked_account_id = t.id)
                       or (b.blocker_account_id = t.id and b.blocked_account_id = v_uid))
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_player_blocked_among(uuid[]) is
  '넘긴 계정 중 나와 차단이 걸린 계정(방향 무관). 게임 자체 매칭용. 200개까지.';

revoke all on function public.ts_player_blocked_among(uuid[]) from public, anon;
grant execute on function public.ts_player_blocked_among(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 플레이어 신고 — player_reports
--   사유는 게임이 정한 짧은 코드 여러 개(욕설·방해·닉네임 등)라 게임마다 다를 수 있다. 운영 콘솔은
--   대상별·사유별 횟수를 모아 보여 주고, 운영자가 처리 상태를 적는다.
--   신고는 증거라 계정이 지워져도 남긴다 — 그래서 FK 없이 계정 번호·유저 ID·닉네임을 그때 값으로 적는다.
--   채팅 신고면 그 메시지 내용도 그때 값으로 적는다(메시지는 보관 기간이 지나면 지워진다).
--   같은 상대는 24시간에 한 번, 한 사람이 하루에 보낼 수 있는 신고는 20건.
-- ---------------------------------------------------------------------------
create table if not exists public.player_reports (
  id                    uuid primary key default gen_random_uuid(),
  reporter_account_id   uuid not null,
  reporter_user_id      text not null default '',
  target_account_id     uuid not null,
  target_user_id        text not null default '',
  target_display_name   text not null default '',
  reasons               text[] not null,
  memo                  text null,
  chat_message_id       bigint null,
  chat_content          text null,
  status                text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  handled_at            timestamptz null,
  handled_by            text null,
  handled_note          text null,
  created_at            timestamptz not null default now()
);

create index if not exists player_reports_target_idx   on public.player_reports (target_account_id, created_at desc);
create index if not exists player_reports_reporter_idx on public.player_reports (reporter_account_id, created_at desc);
create index if not exists player_reports_status_idx   on public.player_reports (status, created_at desc);

comment on table public.player_reports is
  '플레이어 신고. 증거라 계정 삭제·전체 초기화에도 남긴다. 운영 콘솔이 처리 상태(open·resolved·dismissed)를 적는다.';

alter table public.player_reports enable row level security;
revoke all on table public.player_reports from anon, authenticated;

create or replace function public.ts_player_report(
  p_target_account_id uuid,
  p_reasons           text[],
  p_memo              text   default null,
  p_chat_message_id   bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_reasons text[];
  v_memo    text;
  v_chat    text;
  v_id      uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_target_account_id is null then
    raise exception 'player_target_required';
  end if;
  if p_target_account_id = v_uid then
    raise exception 'player_target_self';
  end if;
  if not exists (select 1 from auth.users where id = p_target_account_id) then
    raise exception 'player_not_found';
  end if;

  -- 사유: 1~10개, 각 1~40자, 같은 사유는 하나로.
  select array_agg(distinct btrim(r)) into v_reasons
    from unnest(coalesce(p_reasons, '{}')) as r
   where r is not null and btrim(r) <> '';
  if v_reasons is null or array_length(v_reasons, 1) > 10
     or exists (select 1 from unnest(v_reasons) r where char_length(r) > 40) then
    raise exception 'player_report_reason_invalid';
  end if;

  v_memo := nullif(btrim(coalesce(p_memo, '')), '');
  if v_memo is not null and char_length(v_memo) > 500 then
    raise exception 'player_report_memo_too_long';
  end if;

  if p_chat_message_id is not null then
    select content into v_chat from public.chat_messages
     where id = p_chat_message_id and account_id = p_target_account_id and not is_notice;
    if not found then
      raise exception 'player_report_message_invalid';
    end if;
  end if;

  -- 같은 사람이 동시에 두 번 눌러도 한 건만 들어가게 신고자 단위로 줄 세운다.
  perform pg_advisory_xact_lock(hashtextextended('ts_player_report:' || v_uid::text, 0));

  if exists (select 1 from public.player_reports
              where reporter_account_id = v_uid and target_account_id = p_target_account_id
                and created_at > now() - interval '24 hours') then
    raise exception 'player_report_too_soon';
  end if;
  if (select count(*) from public.player_reports
       where reporter_account_id = v_uid and created_at > now() - interval '24 hours') >= 20 then
    raise exception 'player_report_limit_reached';
  end if;

  insert into public.player_reports (
    reporter_account_id, reporter_user_id, target_account_id, target_user_id, target_display_name,
    reasons, memo, chat_message_id, chat_content)
  values (
    v_uid,
    coalesce((select user_id from public.user_profiles where account_id = v_uid), v_uid::text),
    p_target_account_id,
    coalesce((select user_id from public.user_profiles where account_id = p_target_account_id), p_target_account_id::text),
    coalesce((select display_name from public.display_names where account_id = p_target_account_id), ''),
    v_reasons, v_memo, p_chat_message_id, v_chat)
  returning id into v_id;

  return jsonb_build_object('report_id', v_id);
end;
$$;

comment on function public.ts_player_report(uuid, text[], text, bigint) is
  '플레이어 신고. 사유 1~10개(각 40자), 메모 500자, 채팅 메시지 id 를 주면 내용을 함께 남긴다. 같은 상대 24시간 1회·하루 20건.';

revoke all on function public.ts_player_report(uuid, text[], text, bigint) from public, anon;
grant execute on function public.ts_player_report(uuid, text[], text, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 운영 콘솔 — 신고 목록·대상별 모음·처리 상태·플레이어별 요약. service_role 전용.
-- ---------------------------------------------------------------------------

-- ts_admin_player_reports_list — 신고 목록(최근 순). p_status 가 null 이면 전부.
--   p_target·p_reporter 는 계정 번호나 유저 ID — 플레이어 상세에서 그 사람 것만 볼 때 쓴다.
drop function if exists public.ts_admin_player_reports_list(text, text, text, int, int);
create or replace function public.ts_admin_player_reports_list(
  p_status   text    default 'open',
  p_target   text    default null,
  p_reporter text    default null,
  p_limit    int     default 50,
  p_offset   int     default 0,
  p_sort     text    default null,
  p_asc      boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit  int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
begin
  if p_status is not null and p_status not in ('open', 'resolved', 'dismissed') then
    raise exception 'player_report_status_invalid';
  end if;

  return (
    with f as (
      select r.*
        from public.player_reports r
       where (p_status is null or r.status = p_status)
         and (p_target is null or r.target_account_id::text = p_target or r.target_user_id = p_target)
         and (p_reporter is null or r.reporter_account_id::text = p_reporter or r.reporter_user_id = p_reporter)
    )
    select jsonb_build_object(
      'total', (select count(*) from f),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'created_at', x.created_at, 'status', x.status,
                 'reasons', to_jsonb(x.reasons), 'memo', x.memo,
                 'chat_message_id', x.chat_message_id, 'chat_content', x.chat_content,
                 'target_account_id', x.target_account_id, 'target_user_id', x.target_user_id,
                 'target_display_name', coalesce(dt.display_name, x.target_display_name),
                 'reporter_account_id', x.reporter_account_id, 'reporter_user_id', x.reporter_user_id,
                 'reporter_display_name', coalesce(dr.display_name, ''),
                 'handled_at', x.handled_at, 'handled_by', x.handled_by, 'handled_note', x.handled_note)
               order by case when p_asc is true then x.created_at end asc, x.created_at desc, x.id)
          from (select * from f order by case when p_asc is true then created_at end asc, created_at desc, id
                limit v_limit offset v_offset) x
          left join public.display_names dt on dt.account_id = x.target_account_id
          left join public.display_names dr on dr.account_id = x.reporter_account_id
      ), '[]'::jsonb)
    )
  );
end;
$$;

comment on function public.ts_admin_player_reports_list(text, text, text, int, int, text, boolean) is
  '신고 목록(최근 순). 상태·대상·신고자로 거른다. service_role 전용.';

revoke all on function public.ts_admin_player_reports_list(text, text, text, int, int, text, boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_player_reports_list(text, text, text, int, int, text, boolean) to service_role;

-- ts_admin_player_report_targets — 최근 p_days 일 동안 신고받은 플레이어별 모음. 사유별 횟수·처리 안 된 수·
--   신고한 사람 수(같은 사람이 여러 번 낸 것은 한 명). 처리 안 된 신고가 많은 순.
create or replace function public.ts_admin_player_report_targets(p_days int default 30, p_limit int default 50)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with f as (
    select * from public.player_reports
     where created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 3650))
  ),
  t as (
    select target_account_id,
           max(target_user_id) as target_user_id,
           count(*) as total,
           count(*) filter (where status = 'open') as open,
           count(distinct reporter_account_id) as reporters,
           max(created_at) as last_at
      from f group by target_account_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'target_account_id', t.target_account_id,
           'target_user_id', t.target_user_id,
           'target_display_name', coalesce(d.display_name,
              (select f2.target_display_name from f f2 where f2.target_account_id = t.target_account_id
                order by f2.created_at desc limit 1), ''),
           'total', t.total, 'open', t.open, 'reporters', t.reporters, 'last_at', t.last_at,
           'by_reason', (select jsonb_object_agg(x.reason, x.n) from (
                           select r as reason, count(*) as n
                             from f f3, unnest(f3.reasons) r
                            where f3.target_account_id = t.target_account_id
                            group by r) x))
         order by t.open desc, t.total desc, t.last_at desc), '[]'::jsonb)
    from (select * from t order by open desc, total desc, last_at desc
           limit least(greatest(coalesce(p_limit, 50), 1), 200)) t
    left join public.display_names d on d.account_id = t.target_account_id;
$$;

comment on function public.ts_admin_player_report_targets(int, int) is
  '최근 p_days 일 신고받은 플레이어별 모음(사유별 횟수·처리 안 된 수·신고한 사람 수). service_role 전용.';

revoke all on function public.ts_admin_player_report_targets(int, int) from public, anon, authenticated;
grant execute on function public.ts_admin_player_report_targets(int, int) to service_role;

-- ts_admin_player_report_set_status — 신고 처리 상태를 적는다(여러 건 한 번에). 되돌리기(open)도 된다.
create or replace function public.ts_admin_player_report_set_status(
  p_ids    uuid[],
  p_status text,
  p_note   text default null,
  p_by     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_n int;
begin
  if p_status not in ('open', 'resolved', 'dismissed') then
    raise exception 'player_report_status_invalid';
  end if;
  if coalesce(array_length(p_ids, 1), 0) = 0 then
    raise exception 'player_report_ids_required';
  end if;

  update public.player_reports
     set status       = p_status,
         handled_at   = case when p_status = 'open' then null else now() end,
         handled_by   = case when p_status = 'open' then null else p_by end,
         handled_note = case when p_status = 'open' then null else nullif(btrim(coalesce(p_note, '')), '') end
   where id = any(p_ids);
  get diagnostics v_n = row_count;

  return jsonb_build_object('updated', v_n);
end;
$$;

comment on function public.ts_admin_player_report_set_status(uuid[], text, text, text) is
  '신고 처리 상태 변경(open·resolved·dismissed). service_role 전용.';

revoke all on function public.ts_admin_player_report_set_status(uuid[], text, text, text) from public, anon, authenticated;
grant execute on function public.ts_admin_player_report_set_status(uuid[], text, text, text) to service_role;

-- ts_admin_player_safety_summary — 플레이어 상세용. 받은 신고(사유별)·보낸 신고 수, 차단한·차단당한 수.
create or replace function public.ts_admin_player_safety_summary(p_account_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'reports_received', (select count(*) from public.player_reports where target_account_id = p_account_id),
    'reports_received_open', (select count(*) from public.player_reports where target_account_id = p_account_id and status = 'open'),
    'reports_by_reason', coalesce((select jsonb_object_agg(x.reason, x.n) from (
                            select r as reason, count(*) as n
                              from public.player_reports p, unnest(p.reasons) r
                             where p.target_account_id = p_account_id group by r) x), '{}'::jsonb),
    'reports_sent', (select count(*) from public.player_reports where reporter_account_id = p_account_id),
    'blocking', (select count(*) from public.player_blocks where blocker_account_id = p_account_id),
    'blocked_by', (select count(*) from public.player_blocks where blocked_account_id = p_account_id)
  );
$$;

comment on function public.ts_admin_player_safety_summary(uuid) is
  '플레이어 상세용 신고·차단 요약. service_role 전용.';

revoke all on function public.ts_admin_player_safety_summary(uuid) from public, anon, authenticated;
grant execute on function public.ts_admin_player_safety_summary(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 신고 사유 이름 — player_report_reasons
--   게임은 사유를 짧은 코드("abuse")로 보낸다. 운영 콘솔이 코드마다 보여 줄 이름을 붙여 둔다.
--   이름이 없는 코드는 콘솔이 코드를 그대로 보인다. 신고 기록은 코드로 남아 이름을 바꿔도 그대로다.
-- ---------------------------------------------------------------------------
create table if not exists public.player_report_reasons (
  code       text primary key,
  label      text not null check (char_length(label) between 1 and 40),
  updated_at timestamptz not null default now()
);

comment on table public.player_report_reasons is
  '신고 사유 코드의 콘솔 표시 이름. service_role 전용.';

alter table public.player_report_reasons enable row level security;
revoke all on table public.player_report_reasons from public, anon, authenticated;
grant all on table public.player_report_reasons to service_role;

-- 이름을 붙인 코드 + 신고에 나온 코드 전부(이름 없으면 label null), 받은 횟수와 함께.
create or replace function public.ts_admin_report_reasons_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', c.code, 'label', l.label, 'count', coalesce(n.n, 0))
                            order by coalesce(n.n, 0) desc, c.code), '[]'::jsonb)
    from (select code from public.player_report_reasons
          union
          select distinct r from public.player_reports p, unnest(p.reasons) r) c
    left join public.player_report_reasons l on l.code = c.code
    left join (select r, count(*) as n from public.player_reports p, unnest(p.reasons) r group by r) n on n.r = c.code;
$$;

comment on function public.ts_admin_report_reasons_list() is
  '신고 사유 코드·표시 이름·받은 횟수. service_role 전용.';

revoke all on function public.ts_admin_report_reasons_list() from public, anon, authenticated;
grant execute on function public.ts_admin_report_reasons_list() to service_role;

-- 이름을 비우면(null·공백) 지운다 — 코드가 그대로 보인다.
create or replace function public.ts_admin_report_reason_set(p_code text, p_label text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code  text := btrim(coalesce(p_code, ''));
  v_label text := btrim(coalesce(p_label, ''));
begin
  if v_code = '' or char_length(v_code) > 40 then
    raise exception 'invalid_reason_code';
  end if;
  if v_label = '' then
    delete from public.player_report_reasons where code = v_code;
    return;
  end if;
  if char_length(v_label) > 40 then
    raise exception 'reason_label_too_long';
  end if;
  insert into public.player_report_reasons (code, label) values (v_code, v_label)
  on conflict (code) do update set label = excluded.label, updated_at = now();
end;
$$;

comment on function public.ts_admin_report_reason_set(text, text) is
  '신고 사유 코드의 표시 이름 저장(비우면 삭제). service_role 전용.';

revoke all on function public.ts_admin_report_reason_set(text, text) from public, anon, authenticated;
grant execute on function public.ts_admin_report_reason_set(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 공개 데이터 — player_public_data
--   다른 플레이어에게 보여 줄 값(대표 캐릭터·모드별 기록 등)을 플레이어가 자기 몫만 JSON 객체로 써 두고,
--   다른 플레이어가 계정 번호로 읽는다. 무엇을 넣을지는 게임이 정하고 서버는 해석하지 않는다.
--   쓸 때마다 통째로 바꾼다(16KB 까지). 나를 차단한 사람에게는 보이지 않는다.
--   계정을 지우면 FK 로 함께 지워진다.
-- ---------------------------------------------------------------------------
create table if not exists public.player_public_data (
  account_id uuid primary key references auth.users (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

comment on table public.player_public_data is
  '플레이어 공개 데이터(게임이 정한 JSON 객체). 본인만 쓰고 다른 플레이어가 읽는다. 클라이언트 직접 접근 없음.';

alter table public.player_public_data enable row level security;
revoke all on table public.player_public_data from anon, authenticated;

create or replace function public.ts_public_data_set(p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_at  timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'public_data_invalid';
  end if;
  if octet_length(p_data::text) > 16384 then
    raise exception 'public_data_too_large';
  end if;

  insert into public.player_public_data (account_id, data, updated_at)
  values (v_uid, p_data, now())
  on conflict (account_id) do update set data = excluded.data, updated_at = excluded.updated_at
  returning updated_at into v_at;

  return jsonb_build_object('updated_at', v_at);
end;
$$;

comment on function public.ts_public_data_set(jsonb) is
  '내 공개 데이터를 통째로 바꾼다. JSON 객체, 16KB 까지.';

revoke all on function public.ts_public_data_set(jsonb) from public, anon;
grant execute on function public.ts_public_data_set(jsonb) to authenticated;

-- ts_public_data_get — 한 플레이어의 공개 데이터와 닉네임. 써 둔 것이 없으면 빈 객체.
--   그 플레이어가 나를 차단했거나 계정이 없으면 player_not_found — 둘을 가르지 않는다.
create or replace function public.ts_public_data_get(p_account_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_account_id is null then
    raise exception 'player_target_required';
  end if;
  if not exists (select 1 from auth.users where id = p_account_id)
     or exists (select 1 from public.player_blocks where blocker_account_id = p_account_id and blocked_account_id = v_uid) then
    raise exception 'player_not_found';
  end if;

  return jsonb_build_object(
    'account_id', p_account_id,
    'display_name', coalesce((select display_name from public.display_names where account_id = p_account_id), ''),
    'data', coalesce((select data from public.player_public_data where account_id = p_account_id), '{}'::jsonb),
    'updated_at', (select updated_at from public.player_public_data where account_id = p_account_id)
  );
end;
$$;

comment on function public.ts_public_data_get(uuid) is
  '플레이어 공개 데이터 읽기(닉네임 포함). 나를 차단했거나 없는 계정이면 player_not_found.';

revoke all on function public.ts_public_data_get(uuid) from public, anon;
grant execute on function public.ts_public_data_get(uuid) to authenticated;

notify pgrst, 'reload schema';


-- #############################################################################
-- 21. 매치 로비(초대)
-- #############################################################################

-- 사람을 초대해 같은 대기방(로비)에 모읍니다. 초대 대상은 친구가 아니어도 됩니다 — 닉네임으로
-- 찾아 바로 부르는 흐름을 막지 않으려는 것이고, 도배는 match_lobby_settings 가 막습니다.
-- 팀·상대·그냥 같은 방인지는 게임마다 다르므로 이 SDK는 "누가 로비에 있고 어떤 상태인지"만
-- 관리하고, 방 이름·참가자 칸(metadata) 의 의미와 실제 게임 연결은 게임이 정합니다.
-- 로비 id를 문자열로 캐스팅하면 그대로 기존 매치 결과 신고(19절, session_id)에 넘길 수 있습니다.
-- 알림은 폴링이 전제입니다 — ts_match_lobby_list_my()를 주기적으로 불러 상태 변화를 감지합니다.
-- =============================================================================
-- 매치 로비 — match_lobbies + match_lobby_members + RPC
-- 선행: 02(user_profiles, display_names), 18(chat_channels, 로비 대화에 사용)
-- =============================================================================

create table if not exists public.match_lobbies (
  id              uuid primary key default gen_random_uuid(),
  game_code       text not null,
  host_account_id uuid not null references auth.users (id) on delete cascade,
  name            text null,
  -- 게임이 자유롭게 담는 칸(맵·규칙·모드 세부 등). 서버는 내용을 해석하지 않는다.
  -- 프로젝트마다 다른 값은 컬럼을 늘리지 말고 여기에 넣는다.
  metadata        jsonb not null default '{}'::jsonb,
  status          text not null default 'open' check (status in ('open', 'started', 'cancelled', 'expired')),
  max_members     int not null default 8 check (max_members between 2 and 64),
  created_at      timestamptz not null default now(),
  -- 실제 값은 ts_match_lobby_create 가 match_lobby_settings.lobby_expire_minutes 로 덮어쓴다.
  -- 이 기본값은 그 경로를 안 타는 INSERT 를 위한 마지막 방어선일 뿐이니 운영 설정과 맞추려 하지 말 것.
  expires_at      timestamptz not null default (now() + interval '10 minutes'),
  started_at      timestamptz null,
  ended_at        timestamptz null
);

comment on table public.match_lobbies is
  '매치 로비. 초대는 친구가 아니어도 된다. id를 text로 캐스팅하면 그대로 match_results.session_id로 쓸 수 있다. name·metadata 해석은 게임 몫.';

create table if not exists public.match_lobby_members (
  lobby_id     uuid not null references public.match_lobbies (id) on delete cascade,
  account_id   uuid not null references auth.users (id) on delete cascade,
  status       text not null default 'invited' check (status in ('invited', 'accepted', 'declined', 'left')),
  -- 게임이 참가자마다 담는 칸(팀·진영·캐릭터·준비 상태 등). 서버는 내용을 해석하지 않는다.
  metadata     jsonb not null default '{}'::jsonb,
  invited_at   timestamptz not null default now(),
  responded_at timestamptz null,
  primary key (lobby_id, account_id)
);

-- 기존 설치본에서 올라오는 경로. role_tag 는 metadata 로 대체됐다.
alter table public.match_lobbies       add column if not exists name     text;
alter table public.match_lobbies       add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.match_lobby_members add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.match_lobby_members drop column if exists role_tag;

comment on table public.match_lobby_members is
  '로비 참가자. metadata는 서버가 의미를 두지 않는 자유 칸 — 팀이든 진영이든 게임이 정해서 쓴다.';

create index if not exists match_lobbies_host_idx on public.match_lobbies (host_account_id, status);
create index if not exists match_lobby_members_account_idx on public.match_lobby_members (account_id, status);

alter table public.match_lobbies       enable row level security;
alter table public.match_lobby_members enable row level security;

-- 두 테이블 모두 SECURITY DEFINER RPC 경유로만 접근(정책 0개) — friend_requests와 같은 패턴.
revoke all on table public.match_lobbies       from anon, authenticated;
revoke all on table public.match_lobby_members from anon, authenticated;

-- ---------------------------------------------------------------------------
-- match_lobby_settings — 초대 도배를 막는 값. 행 하나만 두고 운영자가 값만 바꾼다.
--   초대는 친구가 아니어도 보낼 수 있다(닉네임으로 찾아 바로 부르는 흐름을 막지 않으려고).
--   그래서 "아무나 부를 수 있다"가 성립하므로, 받는 쪽이 감당할 양을 여기서 제한한다.
-- ---------------------------------------------------------------------------
create table if not exists public.match_lobby_settings (
  id                           int primary key default 1 check (id = 1),
  max_pending_invites_received int not null default 20 check (max_pending_invites_received > 0),
  invite_cooldown_seconds      int not null default 2  check (invite_cooldown_seconds >= 0),
  -- 아무도 수락하지 않은 방을 언제 닫을지. 게임이 정하지 않고 운영이 정한다 — 적정 대기 시간은
  -- 플레이 패턴을 보고 조정할 값이지 클라이언트가 매번 넘길 값이 아니다.
  lobby_expire_minutes         int not null default 10 check (lobby_expire_minutes between 1 and 1440),
  updated_at                   timestamptz not null default now(),
  updated_by                   text
);

-- 아래 두 칸은 이 테이블을 만든 뒤에 추가했다. 중간 판으로 이미 설치한 DB 에는 없으므로 채운다.
alter table public.match_lobby_settings add column if not exists updated_by           text;
alter table public.match_lobby_settings add column if not exists lobby_expire_minutes int not null default 10;

-- add column 은 CHECK 를 붙여 주지 않는다. 기존 설치본에도 같은 범위가 걸리도록 따로 건다.
do $$
begin
  if not exists (
    select 1 from pg_constraint c
    join pg_class t on c.conrelid = t.oid
    join pg_namespace n on t.relnamespace = n.oid
    where n.nspname = 'public'
      and t.relname = 'match_lobby_settings'
      and c.conname = 'match_lobby_settings_lobby_expire_minutes_check'
  ) then
    alter table public.match_lobby_settings
      add constraint match_lobby_settings_lobby_expire_minutes_check
      check (lobby_expire_minutes between 1 and 1440);
  end if;
end $$;

insert into public.match_lobby_settings (id) values (1) on conflict (id) do nothing;

comment on table public.match_lobby_settings is
  '로비 운영 설정(행 하나). max_pending_invites_received=받는 쪽이 동시에 쌓아 둘 수 있는 대기 초대 수, invite_cooldown_seconds=같은 사람이 연달아 초대를 보낼 때의 최소 간격, lobby_expire_minutes=아무도 수락하지 않은 방이 닫히기까지의 시간. 기본값은 여기 한 곳에만 둔다.';

alter table public.match_lobby_settings enable row level security;

revoke all on table public.match_lobby_settings from anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_settings — 제한값을 읽는다. 기본값을 여기 다시 적지 않는다(친구 쪽과 같은 이유).
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_settings()
returns public.match_lobby_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_cfg public.match_lobby_settings%rowtype;
begin
  select * into v_cfg from public.match_lobby_settings where id = 1;
  if not found then
    raise exception 'match_lobby_settings_missing';
  end if;
  return v_cfg;
end;
$$;

revoke all on function public.ts_match_lobby_settings() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_guard_invite — 초대 한 건이 허용되는지 보고, 아니면 예외를 던진다.
--   로비 생성(여러 명 한꺼번에)과 추가 초대 두 곳에서 같은 판정을 써야 해서 함수로 뺐다.
-- ---------------------------------------------------------------------------
-- p_lobby_id 가 붙어 시그니처가 바뀌었다. create or replace 는 인자 목록이 다르면 오버로드를
-- 만들 뿐이라, 기존 2인자 호출이 옛 함수로 계속 가 버린다. 먼저 지운다.
drop function if exists public.ts_match_lobby_guard_invite(uuid, uuid);

create or replace function public.ts_match_lobby_guard_invite(
  p_inviter  uuid,
  p_target   uuid,
  p_lobby_id uuid default null   -- 지금 채우고 있는 로비. 이 방 건은 도배로 세지 않는다.
)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg   public.match_lobby_settings%rowtype;
  v_count int;
  v_last  timestamptz;
begin
  if p_target = p_inviter then
    return;  -- 방장 자신은 초대가 아니라 참가다.
  end if;

  perform public.ts_player_block_guard(p_inviter, p_target);

  v_cfg := public.ts_match_lobby_settings();

  -- 받는 쪽이 지금 떠안고 있는 대기 초대. 끝난 로비 것은 자리를 차지하지 않으므로 뺀다.
  -- 이 방 건도 뺀다 — 안 그러면 같은 사람을 다시 초대하는 재시도가 자기 자신 때문에 막힌다.
  select count(*) into v_count
    from public.match_lobby_members m
    join public.match_lobbies l on l.id = m.lobby_id
   where m.account_id = p_target and m.status = 'invited' and l.status = 'open'
     and (p_lobby_id is null or l.id <> p_lobby_id);
  if v_count >= v_cfg.max_pending_invites_received then
    raise exception 'match_lobby_invite_limit_reached';
  end if;

  if v_cfg.invite_cooldown_seconds > 0 then
    -- 한 방을 채우는 건 한 번의 행동이다. 추가 초대 API 가 한 명씩만 받으므로, 이 방 건을
    -- 빼지 않으면 "세 명 골라 부르기" 같은 정상 흐름이 두 번째부터 전부 거절된다.
    select max(m.invited_at) into v_last
      from public.match_lobby_members m
      join public.match_lobbies l on l.id = m.lobby_id
     where l.host_account_id = p_inviter and m.account_id <> p_inviter
       and (p_lobby_id is null or l.id <> p_lobby_id);
    if v_last is not null and v_last > now() - make_interval(secs => v_cfg.invite_cooldown_seconds) then
      raise exception 'match_lobby_invite_too_fast';
    end if;
  end if;
end;
$$;

revoke all on function public.ts_match_lobby_guard_invite(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_create — 로비를 만들고 나를 accepted로, 초대 대상을 invited로 등록한다.
-- 친구가 아니어도 초대할 수 있다 — 닉네임으로 찾아 바로 부르는 흐름을 막지 않으려는 것이고,
-- 도배는 match_lobby_settings(받는 쪽 대기 초대 상한·보내는 쪽 쿨다운)로 막는다.
-- ---------------------------------------------------------------------------
-- 파라미터가 늘어 시그니처가 바뀌었다. create or replace는 인자 목록이 다르면 교체가 아니라
-- 오버로드를 만들고, 그러면 두 개짜리 호출이 "어느 쪽인지 모르겠다"며 실패한다. 먼저 지운다.
drop function if exists public.ts_match_lobby_create(text, uuid[]);

create or replace function public.ts_match_lobby_create(
  p_game_code           text,
  p_invited_account_ids uuid[] default '{}',
  p_name                text   default null,
  p_max_members         int    default null,
  p_metadata            jsonb  default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_lobby_id uuid;
  v_target   uuid;
  v_cfg      public.match_lobby_settings%rowtype;
  v_max      int;
  v_name     text;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_game_code is null or btrim(p_game_code) = '' then
    raise exception 'match_game_code_empty';
  end if;

  -- 안 넘기면 테이블 기본값과 같은 8. 범위는 컬럼 CHECK 와 같지만 여기서 먼저 걸러 이름 붙은
  -- 사유로 돌려준다 — 안 그러면 게임이 영문 제약조건 오류를 받는다.
  v_max := coalesce(p_max_members, 8);
  if v_max not between 2 and 64 then
    raise exception 'match_lobby_max_members_invalid';
  end if;

  v_name := nullif(btrim(coalesce(p_name, '')), '');
  if v_name is not null and char_length(v_name) > 40 then
    raise exception 'match_lobby_name_too_long';
  end if;

  -- 한 명이라도 막히면 로비 자체를 안 만든다 — 절반만 초대된 방이 남는 것보다 낫다.
  foreach v_target in array coalesce(p_invited_account_ids, '{}')
  loop
    perform public.ts_match_lobby_guard_invite(v_uid, v_target);
  end loop;

  -- 만료까지의 시간은 운영이 정한다(match_lobby_settings). 게임이 매번 넘길 값이 아니다.
  v_cfg := public.ts_match_lobby_settings();

  insert into public.match_lobbies (game_code, host_account_id, name, max_members, metadata, expires_at)
  values (btrim(p_game_code), v_uid, v_name, v_max, coalesce(p_metadata, '{}'::jsonb),
          now() + make_interval(mins => v_cfg.lobby_expire_minutes))
  returning id into v_lobby_id;

  insert into public.match_lobby_members (lobby_id, account_id, status, responded_at)
  values (v_lobby_id, v_uid, 'accepted', now());

  if array_length(p_invited_account_ids, 1) > 0 then
    -- 정원은 여기서도 센다. 추가 초대(ts_match_lobby_invite)만 막아 두면 생성 한 번에 50명을
    -- 넘겨 정원 2인 방을 채울 수 있다. 호스트 자신이 한 자리를 쓰므로 +1, 같은 사람을 여러 번
    -- 넣은 배열은 아래 on conflict 로 한 명이 되니 distinct 로 센다.
    if 1 + (select count(distinct target) from unnest(p_invited_account_ids) as target
             where target is not null and target <> v_uid) > v_max then
      raise exception 'match_lobby_full';
    end if;

    insert into public.match_lobby_members (lobby_id, account_id)
    select v_lobby_id, target from unnest(p_invited_account_ids) as target
     where target is not null and target <> v_uid
    on conflict (lobby_id, account_id) do nothing;
  end if;

  return jsonb_build_object('lobby_id', v_lobby_id, 'session_id', v_lobby_id::text);
end;
$$;

comment on function public.ts_match_lobby_create(text, uuid[], text, int, jsonb) is
  '매치 로비 생성 + 초대. 초대는 친구가 아니어도 되고 도배는 match_lobby_settings가 막는다. name·metadata는 게임이 정하는 값이며 서버는 해석하지 않는다. lobby_id를 그대로 session_id로 쓸 수 있다.';

revoke all on function public.ts_match_lobby_create(text, uuid[], text, int, jsonb) from public, anon;
grant execute on function public.ts_match_lobby_create(text, uuid[], text, int, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_invite — 진행 중(open)인 로비에 한 명을 더 초대한다(호스트 전용, 친구가 아니어도 된다).
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_invite(p_lobby_id uuid, p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_lobby public.match_lobbies%rowtype;
  v_count int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_lobby from public.match_lobbies where id = p_lobby_id for update;
  if not found or v_lobby.host_account_id <> v_uid then
    raise exception 'match_lobby_not_found';
  end if;
  if v_lobby.status <> 'open' then
    raise exception 'match_lobby_not_open';
  end if;
  perform public.ts_match_lobby_guard_invite(v_uid, p_account_id, p_lobby_id);

  -- 정원은 지금 자리를 차지한 인원(초대 대기·수락)만 센다 — 거절·퇴장한 행은 남아있어도
  -- 자리를 차지하지 않는다.
  select count(*) into v_count from public.match_lobby_members
   where lobby_id = p_lobby_id and status in ('invited', 'accepted');
  if v_count >= v_lobby.max_members then
    raise exception 'match_lobby_full';
  end if;

  insert into public.match_lobby_members (lobby_id, account_id)
  values (p_lobby_id, p_account_id)
  on conflict (lobby_id, account_id) do nothing;

  return jsonb_build_object('status', 'invited');
end;
$$;

comment on function public.ts_match_lobby_invite(uuid, uuid) is
  '열려 있는 로비에 추가 초대(호스트 전용). 초대 대상은 친구가 아니어도 된다.';

revoke all on function public.ts_match_lobby_invite(uuid, uuid) from public, anon;
grant execute on function public.ts_match_lobby_invite(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_respond — 초대받은 사람이 수락/거절한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_respond(p_lobby_id uuid, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_member   public.match_lobby_members%rowtype;
  v_lobby    public.match_lobbies%rowtype;
  v_accepted int;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  -- 로비 행을 잠근다. 정원 확인과 수락 사이에 남이 끼어들면 둘 다 "자리 있음"을 보고 같이
  -- 들어가므로, 같은 로비의 수락은 여기서 한 줄로 세운다(ts_match_lobby_invite 도 같은 행을 잠근다).
  select * into v_lobby from public.match_lobbies where id = p_lobby_id for update;
  if not found or v_lobby.status <> 'open' then
    raise exception 'match_lobby_not_open';
  end if;

  select * into v_member from public.match_lobby_members
   where lobby_id = p_lobby_id and account_id = v_uid for update;
  if not found or v_member.status <> 'invited' then
    raise exception 'match_lobby_invite_not_found';
  end if;

  -- 초대받을 때는 자리가 있었어도 그사이 다른 사람들이 먼저 수락했을 수 있다. 수락하는 이 시점에
  -- 다시 센다 — 안 그러면 대기 초대가 정원보다 많을 때 먼저 누른 순서대로 정원을 넘어 들어간다.
  if p_accept then
    perform public.ts_player_block_guard(v_uid, v_lobby.host_account_id);
    select count(*) into v_accepted from public.match_lobby_members
     where lobby_id = p_lobby_id and status = 'accepted';
    if v_accepted >= v_lobby.max_members then
      raise exception 'match_lobby_full';
    end if;
  end if;

  update public.match_lobby_members
     set status = case when p_accept then 'accepted' else 'declined' end,
         responded_at = now()
   where lobby_id = p_lobby_id and account_id = v_uid;

  return jsonb_build_object('status', case when p_accept then 'accepted' else 'declined' end);
end;
$$;

comment on function public.ts_match_lobby_respond(uuid, boolean) is
  '로비 초대 수락/거절.';

revoke all on function public.ts_match_lobby_respond(uuid, boolean) from public, anon;
grant execute on function public.ts_match_lobby_respond(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_leave — 멤버가 로비를 나간다. 호스트가 나가면 로비 전체를 취소한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_leave(p_lobby_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_lobby public.match_lobbies%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_lobby from public.match_lobbies where id = p_lobby_id for update;
  if not found then
    raise exception 'match_lobby_not_found';
  end if;

  if v_lobby.host_account_id = v_uid then
    -- 이미 취소·만료된 로비를 또 "취소했다"고 응답하면 호출부가 실제로 안 바뀐 걸 성공으로
    -- 오인한다 — open·started일 때만 실제로 바꾸고, 아니면 명시적으로 실패시킨다.
    if v_lobby.status not in ('open', 'started') then
      raise exception 'match_lobby_not_open';
    end if;
    update public.match_lobbies set status = 'cancelled', ended_at = now() where id = p_lobby_id;
    return jsonb_build_object('status', 'cancelled');
  end if;

  update public.match_lobby_members set status = 'left', responded_at = now()
   where lobby_id = p_lobby_id and account_id = v_uid;
  if not found then
    raise exception 'match_lobby_member_not_found';
  end if;

  return jsonb_build_object('status', 'left');
end;
$$;

comment on function public.ts_match_lobby_leave(uuid) is
  '로비 나가기. 호스트가 나가면 로비 전체 취소.';

revoke all on function public.ts_match_lobby_leave(uuid) from public, anon;
grant execute on function public.ts_match_lobby_leave(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_set_member_meta — 참가자 칸(metadata)을 통째로 바꾼다.
--   호스트는 누구 것이든, 참가자는 자기 것만. 준비 완료처럼 본인이 바꾸는 값이 있어서
--   호스트 전용으로 두면 쓸 수 없는 흐름이 생긴다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_match_lobby_set_role(uuid, uuid, text);

create or replace function public.ts_match_lobby_set_member_meta(p_lobby_id uuid, p_account_id uuid, p_metadata jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_target uuid := coalesce(p_account_id, auth.uid());
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if v_target <> v_uid
     and not exists (select 1 from public.match_lobbies where id = p_lobby_id and host_account_id = v_uid) then
    raise exception 'match_lobby_not_found';
  end if;

  update public.match_lobby_members set metadata = coalesce(p_metadata, '{}'::jsonb)
   where lobby_id = p_lobby_id and account_id = v_target;

  if not found then
    raise exception 'match_lobby_member_not_found';
  end if;

  return jsonb_build_object('status', 'ok');
end;
$$;

comment on function public.ts_match_lobby_set_member_meta(uuid, uuid, jsonb) is
  '로비 참가자 칸 지정. 호스트는 누구 것이든, 참가자는 자기 것만. 팀·진영·준비 상태 등 의미는 게임이 정한다.';

revoke all on function public.ts_match_lobby_set_member_meta(uuid, uuid, jsonb) from public, anon;
grant execute on function public.ts_match_lobby_set_member_meta(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_start — 호스트가 시작을 알린다. 폴링 중인 멤버가 status='started'로
-- 이를 감지한다. 실제 접속·연결은 게임이 한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_start(p_lobby_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  update public.match_lobbies
     set status = 'started', started_at = now()
   where id = p_lobby_id and host_account_id = v_uid and status = 'open';

  if not found then
    raise exception 'match_lobby_not_open';
  end if;

  return jsonb_build_object('status', 'started');
end;
$$;

comment on function public.ts_match_lobby_start(uuid) is
  '로비 시작 표시(호스트 전용). 실제 게임 연결은 게임이 처리.';

revoke all on function public.ts_match_lobby_start(uuid) from public, anon;
grant execute on function public.ts_match_lobby_start(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_cancel — 호스트가 로비를 취소한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_cancel(p_lobby_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  update public.match_lobbies
     set status = 'cancelled', ended_at = now()
   where id = p_lobby_id and host_account_id = v_uid and status = 'open';

  if not found then
    raise exception 'match_lobby_not_open';
  end if;

  return jsonb_build_object('status', 'cancelled');
end;
$$;

comment on function public.ts_match_lobby_cancel(uuid) is
  '로비 취소(호스트 전용).';

revoke all on function public.ts_match_lobby_cancel(uuid) from public, anon;
grant execute on function public.ts_match_lobby_cancel(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_list_my — 폴링용. 내가 호스트거나 멤버인 로비 + 참가자 상태를 전부 돌려준다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_list_my()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'lobby_id', l.id, 'session_id', l.id::text, 'game_code', l.game_code,
             'name', l.name, 'metadata', l.metadata, 'max_members', l.max_members,
             'host_account_id', l.host_account_id, 'status', l.status,
             'created_at', l.created_at, 'expires_at', l.expires_at, 'started_at', l.started_at,
             'members', (
               select jsonb_agg(jsonb_build_object(
                        'account_id', m.account_id, 'display_name', coalesce(d.display_name, ''),
                        'status', m.status, 'metadata', m.metadata)
                      order by m.invited_at)
                 from public.match_lobby_members m
                 left join public.display_names d on d.account_id = m.account_id
                where m.lobby_id = l.id
             ))
           order by l.created_at desc)
      from public.match_lobbies l
     where l.status in ('open', 'started')
       and (l.host_account_id = v_uid or exists (
             select 1 from public.match_lobby_members
              where lobby_id = l.id and account_id = v_uid and status in ('invited', 'accepted')
           ))
  ), '[]'::jsonb);
end;
$$;

comment on function public.ts_match_lobby_list_my() is
  '내가 호스트·멤버인 진행 중 로비 목록(폴링용). 상태 변화 감지에 쓴다.';

revoke all on function public.ts_match_lobby_list_my() from public, anon;
grant execute on function public.ts_match_lobby_list_my() to authenticated;

-- ---------------------------------------------------------------------------
-- ts_match_lobby_cleanup — 만료된 open 로비를 정리한다. cron이 주기적으로 호출.
-- ---------------------------------------------------------------------------
create or replace function public.ts_match_lobby_cleanup()
returns int
language sql
security definer
set search_path = public
as $$
  with expired as (
    update public.match_lobbies
       set status = 'expired', ended_at = now()
     where status = 'open' and expires_at < now()
    returning id
  )
  select count(*)::int from expired;
$$;

comment on function public.ts_match_lobby_cleanup() is
  '만료된 open 로비를 expired로 전환. cron이 5분마다 호출.';

revoke all on function public.ts_match_lobby_cleanup() from public, anon, authenticated;

-- =============================================================================
-- 운영자 RPC (service_role 전용)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ts_admin_match_lobby_list — 로비 현황. 끝난 로비까지 보이므로 "그때 누가 있었는지"를
--   사후에 확인할 수 있다. p_status 를 주면 그 상태만, 없으면 전부.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_admin_match_lobby_list(text, int, int);
create or replace function public.ts_admin_match_lobby_list(
  p_status text    default null,
  p_limit  int     default 50,
  p_offset int     default 0,
  p_sort   text    default null,
  p_asc    boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with page as (
    select *
      from public.match_lobbies
     where p_status is null or status = p_status
     -- id 보조 정렬이 없으면 created_at 이 같은 로비들의 순서가 조회마다 달라져,
     -- 페이지를 넘길 때 같은 로비가 두 번 보이거나 한 개가 통째로 빠진다.
     order by case when p_asc is true then created_at end asc, case when p_asc is true then id end asc,
              created_at desc, id desc
     limit  least(greatest(coalesce(p_limit, 50), 1), 200)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from public.match_lobbies where p_status is null or status = p_status),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'lobby_id', l.id, 'game_code', l.game_code, 'name', l.name, 'metadata', l.metadata,
               'host_account_id', l.host_account_id, 'status', l.status,
               'max_members', l.max_members, 'created_at', l.created_at,
               'started_at', l.started_at, 'ended_at', l.ended_at, 'expires_at', l.expires_at,
               'members', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'account_id', m.account_id, 'display_name', coalesce(d.display_name, ''),
                          'status', m.status, 'metadata', m.metadata,
                          'invited_at', m.invited_at, 'responded_at', m.responded_at)
                        order by m.invited_at), '[]'::jsonb)
                   from public.match_lobby_members m
                   left join public.display_names d on d.account_id = m.account_id
                  where m.lobby_id = l.id
               ))
             order by case when p_asc is true then l.created_at end asc, case when p_asc is true then l.id end asc,
                      l.created_at desc, l.id desc)
        from page l
    ), '[]'::jsonb)
  );
$$;

comment on function public.ts_admin_match_lobby_list(text, int, int, text, boolean) is
  '매치 로비 현황(멤버 포함). 끝난 로비도 조회된다. service_role 전용.';

revoke all on function public.ts_admin_match_lobby_list(text, int, int, text, boolean) from public, anon, authenticated;
grant execute on function public.ts_admin_match_lobby_list(text, int, int, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- ts_admin_match_lobby_settings_get / _update — 초대 제한값 조회·수정.
--   친구 제한값과 같은 모양이다. 상한을 두는 이유도 같다 — 테이블 CHECK 는 하한만 보므로,
--   운영자가 0 이나 터무니없이 큰 값을 넣어 초대를 통째로 막거나 풀어 버리지 못하게 한다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_match_lobby_settings_get()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'max_pending_invites_received', c.max_pending_invites_received,
           'invite_cooldown_seconds',      c.invite_cooldown_seconds,
           'lobby_expire_minutes',         c.lobby_expire_minutes,
           'updated_at',                   c.updated_at,
           'updated_by',                   c.updated_by)
    from public.ts_match_lobby_settings() c;
$$;

comment on function public.ts_admin_match_lobby_settings_get() is
  '로비 운영 설정 조회. service_role 전용.';

revoke all on function public.ts_admin_match_lobby_settings_get() from public, anon, authenticated;
grant execute on function public.ts_admin_match_lobby_settings_get() to service_role;

drop function if exists public.ts_admin_match_lobby_settings_update(int, int, text);

create or replace function public.ts_admin_match_lobby_settings_update(
  p_max_pending_invites_received int,
  p_invite_cooldown_seconds      int,
  p_lobby_expire_minutes         int,
  p_by                           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_row public.match_lobby_settings%rowtype;
begin
  if p_max_pending_invites_received is null or p_invite_cooldown_seconds is null
     or p_lobby_expire_minutes is null
     or p_max_pending_invites_received not between 1 and 200
     or p_invite_cooldown_seconds      not between 0 and 300
     or p_lobby_expire_minutes         not between 1 and 1440 then
    raise exception 'match_lobby_settings_out_of_range';
  end if;

  insert into public.match_lobby_settings
         (id, max_pending_invites_received, invite_cooldown_seconds, lobby_expire_minutes, updated_at, updated_by)
  values (1, p_max_pending_invites_received, p_invite_cooldown_seconds, p_lobby_expire_minutes, now(), p_by)
  on conflict (id) do update
    set max_pending_invites_received = excluded.max_pending_invites_received,
        invite_cooldown_seconds      = excluded.invite_cooldown_seconds,
        lobby_expire_minutes         = excluded.lobby_expire_minutes,
        updated_at                   = now(),
        updated_by                   = excluded.updated_by
  returning * into v_row;

  return jsonb_build_object(
           'max_pending_invites_received', v_row.max_pending_invites_received,
           'invite_cooldown_seconds',      v_row.invite_cooldown_seconds,
           'lobby_expire_minutes',         v_row.lobby_expire_minutes,
           'updated_at',                   v_row.updated_at,
           'updated_by',                   v_row.updated_by);
end;
$$;

comment on function public.ts_admin_match_lobby_settings_update(int, int, int, text) is
  '로비 운영 설정 수정. 범위를 벗어나면 match_lobby_settings_out_of_range. service_role 전용.';

revoke all on function public.ts_admin_match_lobby_settings_update(int, int, int, text) from public, anon, authenticated;
grant execute on function public.ts_admin_match_lobby_settings_update(int, int, int, text) to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ts_match_lobby_cleanup') where exists (select 1 from cron.job where jobname = 'ts_match_lobby_cleanup');
    perform cron.schedule('ts_match_lobby_cleanup', '*/5 * * * *', $cron$ select public.ts_match_lobby_cleanup(); $cron$);
  end if;
end $$;

notify pgrst, 'reload schema';


-- #############################################################################
-- 22. 고객센터
-- #############################################################################

-- 플레이어 문의와 운영자 답변. 게임은 SDK 의 고객센터 창(웹 페이지)을 띄우기만 하고, 화면이 엣지 함수
-- `support-api` 를 부른다. 이 절의 함수는 전부 service_role 전용이다(ts_support_unread_count 만 예외 —
-- 게임이 새 답변 표시를 띄우려고 직접 부른다). 문의는 대화 꼴이다: 운영자가 답하면 "답변 완료", 플레이어가
-- 덧붙이면 다시 "답변 대기". 운영자가 "종료"하면 더 덧붙일 수 없다.
--
-- 차단된 계정도 문의할 수 있다 — 로그인이 막혀 세션이 없으므로 support-api 가 기기에 남은 로그인 기록이나
-- 차단으로 거절된 구글·애플 로그인의 본인 증명으로 계정을 확인한다(ts_support_account_from_*).
-- 첨부 그림은 비공개 저장소 support-attachments 에 `<계정>/<무작위>.<확장자>` 로 두고, 보여 줄 때만 서명 URL 을 만든다.
-- =============================================================================
-- 고객센터 — support_categories + support_tickets + support_messages + RPC
-- 선행: 02(user_profiles, display_names)
-- =============================================================================

create table if not exists public.support_categories (
  id         serial      primary key,
  name       text        not null check (char_length(btrim(name)) between 1 and 40),
  -- 언어별 이름 {"en": "Payment"}. 없는 언어는 name 을 쓴다.
  localized  jsonb       not null default '{}'::jsonb,
  sort_order int         not null default 0,
  is_active  boolean     not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists support_categories_name_key on public.support_categories (lower(btrim(name)));
alter table public.support_categories enable row level security;
revoke all on table public.support_categories from anon, authenticated;

insert into public.support_categories (name, localized, sort_order)
select v.name, v.localized, v.sort_order
  from (values
    ('결제',      '{"en": "Payment"}'::jsonb,    1),
    ('계정',      '{"en": "Account"}'::jsonb,    2),
    ('버그 신고', '{"en": "Bug report"}'::jsonb, 3),
    ('기타',      '{"en": "Other"}'::jsonb,      4)
  ) as v(name, localized, sort_order)
 where not exists (select 1 from public.support_categories);

create table if not exists public.support_tickets (
  id              uuid        primary key default gen_random_uuid(),
  -- 탈퇴로 계정이 지워져도 문의는 user_id 로 남는다.
  account_id      uuid        references auth.users (id) on delete set null,
  user_id         text        not null,
  category_id     int         references public.support_categories (id) on delete set null,
  status          text        not null default 'open' check (status in ('open', 'answered', 'closed')),
  -- 문의를 연 순간 차단 중이었는지. 콘솔이 차단 관련 문의를 가려 볼 수 있게.
  was_banned      boolean     not null default false,
  -- 기기·앱 정보(플랫폼·앱 버전·OS·기기 모델·언어). SDK 가 보낸 그대로 — 서버는 해석하지 않는다.
  meta            jsonb       not null default '{}'::jsonb,
  -- 운영자 답을 플레이어가 아직 안 읽었는지. 게임의 새 답변 표시가 이걸 센다.
  player_unread   boolean     not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
-- 게임 밖(고객센터 주소)에서 유저 ID 만 적고 보낸 문의. 본인 확인을 안 거쳤으므로 콘솔이 따로 표시한다.
-- 그 길은 없앴고(게임 밖은 이제 구글·애플 로그인) 지난 문의에만 남는다.
alter table public.support_tickets add column if not exists via_web boolean not null default false;
create index if not exists support_tickets_status_idx  on public.support_tickets (status, last_message_at desc);
create index if not exists support_tickets_account_idx on public.support_tickets (account_id, last_message_at desc);
alter table public.support_tickets enable row level security;
revoke all on table public.support_tickets from anon, authenticated;

create table if not exists public.support_messages (
  id          bigint      generated always as identity primary key,
  ticket_id   uuid        not null references public.support_tickets (id) on delete cascade,
  sender      text        not null check (sender in ('player', 'admin')),
  body        text        not null default '',
  -- 저장소 경로 배열. 플레이어 메시지에만 있다.
  attachments jsonb       not null default '[]'::jsonb,
  admin_email text,
  created_at  timestamptz not null default now(),
  check (char_length(body) <= 2000),
  check (char_length(btrim(body)) > 0 or jsonb_array_length(attachments) > 0)
);
create index if not exists support_messages_ticket_idx on public.support_messages (ticket_id, id);
alter table public.support_messages enable row level security;
revoke all on table public.support_messages from anon, authenticated;

-- 첨부 그림 저장소. 비공개 — support-api·admin-api 가 서명 URL 로만 보여 준다.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('support-attachments', 'support-attachments', false, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set
  public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- 고객센터 창 접속 표 서명 비밀값 — support-api 가 확인한 계정을 12시간짜리 표로 서명한다.
-- 설치 때 무작위로 만들어 Vault 에 둔다. 이미 있으면 다시 만들지 않는다.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'support_token_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'support_token_secret',
      '고객센터 창 접속 표 서명용. support-api 전용.');
  end if;
end $$;

create or replace function public.ts_support_token_secret()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'support_token_secret';
$$;

-- ---------------------------------------------------------------------------
-- 차단된 계정의 본인 확인 — 로그인이 막혀 세션이 없을 때 support-api 가 쓴다.
-- ---------------------------------------------------------------------------
-- 기기에 남은 갱신 토큰. 아직 안 쓴(회수 안 된) 토큰만 받는다 — 기기는 마지막으로 받은 것을 들고 있다.
-- [주의] 인증 서버가 갱신 토큰을 표에 그대로 적는 형식일 때만 맞는다(2026-10-29 두 DB 확인, 12자).
--        새 형식(세션별 서명 키)으로 바뀌면 여기서 못 찾아 null 이 되고, 새 SDK 가 함께 보내는
--        마지막 접속 토큰(서명 확인)으로 넘어간다.
create or replace function public.ts_support_account_from_refresh_token(p_token text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select rt.user_id::uuid
    from auth.refresh_tokens rt
   where rt.token = p_token and not rt.revoked
   limit 1;
$$;

-- 구글·애플 계정 연결. p_sub 는 인증 서버가 이미 확인한 ID 토큰의 sub 다(support-api 가 확인 뒤에만 부른다).
create or replace function public.ts_support_account_from_identity(p_provider text, p_sub text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select i.user_id from auth.identities i where i.provider = p_provider and i.provider_id = p_sub limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 플레이어 쪽 — support-api 가 확인한 계정으로 부른다(service_role).
-- ---------------------------------------------------------------------------
-- 분류 이름은 언어 코드(ko·en …)의 localized 값, 없으면 기본 언어(1절)가 아닌 플레이어에게는 영어, 그것도 없으면 name.
create or replace function public.ts_support_categories(p_lang text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', coalesce(nullif(c.localized ->> p_lang, ''), case when p_lang <> public.ts_game_default_language() then nullif(c.localized ->> 'en', '') end, c.name))
                            order by c.sort_order, c.id), '[]'::jsonb)
    from public.support_categories c
   where c.is_active;
$$;

create or replace function public.ts_support_tickets(p_account uuid, p_lang text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'status', t.status, 'unread', t.player_unread,
           'category', coalesce(nullif(c.localized ->> p_lang, ''), case when p_lang <> public.ts_game_default_language() then nullif(c.localized ->> 'en', '') end, c.name),
           'preview', left(f.body, 80), 'created_at', t.created_at, 'last_message_at', t.last_message_at)
           order by t.last_message_at desc), '[]'::jsonb)
    from public.support_tickets t
    left join public.support_categories c on c.id = t.category_id
    left join lateral (
      select m.body from public.support_messages m where m.ticket_id = t.id order by m.id limit 1
    ) f on true
   where t.account_id = p_account;
$$;

-- 문의 하나와 메시지 전부. 읽었으니 새 답변 표시를 끈다.
create or replace function public.ts_support_ticket(p_account uuid, p_ticket uuid, p_lang text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  update public.support_tickets set player_unread = false
   where id = p_ticket and account_id = p_account and player_unread;

  select jsonb_build_object(
           'id', t.id, 'status', t.status, 'created_at', t.created_at,
           'category', coalesce(nullif(c.localized ->> p_lang, ''), case when p_lang <> public.ts_game_default_language() then nullif(c.localized ->> 'en', '') end, c.name),
           'messages', coalesce((
             select jsonb_agg(jsonb_build_object('id', m.id, 'sender', m.sender, 'body', m.body,
                                                 'attachments', m.attachments, 'created_at', m.created_at) order by m.id)
               from public.support_messages m where m.ticket_id = t.id), '[]'::jsonb))
    into v
    from public.support_tickets t
    left join public.support_categories c on c.id = t.category_id
   where t.id = p_ticket and t.account_id = p_account;

  if v is null then
    raise exception 'support_ticket_not_found';
  end if;
  return v;
end;
$$;

-- 첨부 경로가 그 계정 폴더의 것인지(남의 그림을 붙이지 못하게), 3장 이하인지.
-- `web/<계정>/` 은 유저 ID 만 적던 옛 게임 밖 창이 올린 그림이다 — 그 길은 없앴지만 받아 둔다.
create or replace function public.ts_support_check_attachments(p_account uuid, p_attachments jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v jsonb := coalesce(p_attachments, '[]'::jsonb);
  p text;
begin
  if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 3 then
    raise exception 'support_attachments_invalid';
  end if;
  for p in select jsonb_array_elements_text(v) loop
    if p !~ ('^(web/)?' || p_account::text || '/[0-9a-f-]{36}\.(png|jpg|webp)$') then
      raise exception 'support_attachments_invalid';
    end if;
  end loop;
  return v;
end;
$$;

-- 한 계정이 한 시간에 남길 수 있는 메시지 수. 도배 방지.
create or replace function public.ts_support_guard_rate(p_account uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.support_messages m join public.support_tickets t on t.id = m.ticket_id
       where t.account_id = p_account and m.sender = 'player' and m.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'support_too_fast';
  end if;
end;
$$;

create or replace function public.ts_support_create(
  p_account uuid, p_category int, p_body text, p_attachments jsonb, p_meta jsonb, p_was_banned boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user text;
  v_att  jsonb := public.ts_support_check_attachments(p_account, p_attachments);
  v_id   uuid;
begin
  if char_length(coalesce(p_body, '')) > 2000 then
    raise exception 'support_body_too_long';
  end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 and jsonb_array_length(v_att) = 0 then
    raise exception 'support_body_empty';
  end if;
  if not exists (select 1 from public.support_categories where id = p_category and is_active) then
    raise exception 'support_category_invalid';
  end if;
  -- 답을 기다리는 문의가 쌓이면 새로 열지 못하게 한다 — 같은 내용을 여러 번 여는 걸 막는다.
  -- 게임 밖 접수는 빼고 센다 — 남이 그 ID 로 열어 둔 문의 때문에 본인이 게임 안에서 못 열게 되지 않게.
  if (select count(*) from public.support_tickets where account_id = p_account and status = 'open' and not via_web) >= 5 then
    raise exception 'support_too_many_open';
  end if;
  perform public.ts_support_guard_rate(p_account);

  select p.user_id into v_user from public.user_profiles p where p.account_id = p_account;

  insert into public.support_tickets (account_id, user_id, category_id, was_banned, meta)
  values (p_account, coalesce(v_user, p_account::text), p_category, coalesce(p_was_banned, false),
          coalesce(p_meta, '{}'::jsonb))
  returning id into v_id;

  insert into public.support_messages (ticket_id, sender, body, attachments)
  values (v_id, 'player', btrim(coalesce(p_body, '')), v_att);
  return v_id;
end;
$$;

-- 플레이어가 덧붙이기. 종료된 문의에는 못 붙인다. 붙이면 다시 답변 대기.
create or replace function public.ts_support_reply(p_account uuid, p_ticket uuid, p_body text, p_attachments jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_att    jsonb := public.ts_support_check_attachments(p_account, p_attachments);
  v_status text;
begin
  if char_length(coalesce(p_body, '')) > 2000 then
    raise exception 'support_body_too_long';
  end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 and jsonb_array_length(v_att) = 0 then
    raise exception 'support_body_empty';
  end if;
  select status into v_status from public.support_tickets where id = p_ticket and account_id = p_account for update;
  if v_status is null then
    raise exception 'support_ticket_not_found';
  end if;
  if v_status = 'closed' then
    raise exception 'support_ticket_closed';
  end if;
  perform public.ts_support_guard_rate(p_account);

  insert into public.support_messages (ticket_id, sender, body, attachments)
  values (p_ticket, 'player', btrim(coalesce(p_body, '')), v_att);
  update public.support_tickets
     set status = 'open', updated_at = now(), last_message_at = now()
   where id = p_ticket;
end;
$$;

-- 이 계정의 문의에 실제로 붙어 있는 그림 경로. support-api 가 올리기만 하고 안 붙인 그림을 지울 때 남길 것을 가른다.
create or replace function public.ts_support_account_attachments(p_account uuid)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct a.path), '{}')
    from public.support_messages m
    join public.support_tickets t on t.id = m.ticket_id
    cross join lateral jsonb_array_elements_text(m.attachments) as a(path)
   where t.account_id = p_account;
$$;

comment on function public.ts_support_account_attachments(uuid) is '이 계정 문의에 붙은 그림 경로. 안 붙인 그림 정리용. service_role 전용.';
revoke all on function public.ts_support_account_attachments(uuid) from public, anon, authenticated;
grant execute on function public.ts_support_account_attachments(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 게임 밖에서 연 창 — 고객센터 주소를 브라우저로 열면 구글·애플로 로그인한다(support-api web.login).
-- 게임에 연결된 구글·애플 계정만 받고 새 계정은 만들지 않는다. 게스트는 게임 안 고객센터만 쓴다.
-- 유저 ID 만 적어 쿠폰·문의를 받던 길은 본인 확인이 없어 없앴다 — 지난 "게임 밖 접수" 문의는 via_web 으로 남는다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_support_account_from_user_id(text);
drop function if exists public.ts_support_create_web(uuid, int, text, jsonb, jsonb, boolean);

-- 횟수 제한 기록. key 는 support-api 가 만든다(접속 주소의 해시·계정 등). 하루 지난 줄은 기록할 때 지운다.
create table if not exists public.support_web_hits (
  key        text        not null,
  created_at timestamptz not null default now()
);
create index if not exists support_web_hits_key_idx     on public.support_web_hits (key, created_at);
create index if not exists support_web_hits_created_idx on public.support_web_hits (created_at);
alter table public.support_web_hits enable row level security;
revoke all on table public.support_web_hits from anon, authenticated;

-- p_window_seconds 안에 p_max 번 넘게 왔으면 false(기록하지 않음), 아니면 기록하고 true.
create or replace function public.ts_support_web_hit(p_key text, p_window_seconds int, p_max int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 같은 키의 동시 요청이 모두 같은 개수를 보고 통과하지 않게 줄을 세운다.
  perform pg_advisory_xact_lock(hashtextextended(p_key, 0));
  delete from public.support_web_hits where created_at < now() - interval '1 day';
  if (select count(*) from public.support_web_hits
       where key = p_key and created_at > now() - make_interval(secs => p_window_seconds)) >= p_max then
    return false;
  end if;
  insert into public.support_web_hits (key) values (p_key);
  return true;
end;
$$;

comment on function public.ts_support_web_hit(text, int, int) is '고객센터 창의 횟수 제한(게임 밖 로그인·쿠폰). service_role 전용.';
revoke all on function public.ts_support_web_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.ts_support_web_hit(text, int, int) to service_role;

-- ---------------------------------------------------------------------------
-- 계정 삭제 — 고객센터 웹의 「계정 삭제」 화면(스토어에 적는 계정 삭제 요청 주소). 구글·애플로 로그인한 플레이어가
-- 예약한다. 게임 안 탈퇴 예약과 같은 자리(user_profiles.withdrawn_at)라 지우는 것은 9절 withdrawal-cleanup,
-- 예약 뒤 게임에 들어오면 게임의 탈퇴 취소 흐름이 그대로 돈다. 취소는 support-api 가 ts_withdrawal_cancel_redeem 을 부른다.
-- 유예는 게임 안 탈퇴와 같은 운영 콘솔 값(ts_withdrawal_delay_days).
-- ---------------------------------------------------------------------------
create or replace function public.ts_support_withdrawal_status(p_account uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- 삭제 시각이 지났는데 아직 안 지워진 계정(정리 작업 사이 최대 30분)도 예약된 것으로 보인다.
  -- 플레이나누 병행 게임(1절 playnanoo)은 게스트를 지우지 않고(9절 ts_guest_inactive_sweep) 웹에서 예약·취소도 받지 않는다 —
  -- 화면이 안내하는 값을 실제로 적용되는 값으로 돌려준다. support-api 의 취소도 이 web_withdrawal 을 본다.
  select jsonb_build_object(
    'scheduled_at', (select max(p.withdrawn_at) from public.user_profiles p
                      where p.account_id = p_account and p.withdrawn_at is not null),
    'guest_inactive_days', case when g.playnanoo then 0 else g.guest_inactive_days end,
    'withdrawal_delay_days', g.withdrawal_delay_days,
    'web_withdrawal', g.web_withdrawal and not g.playnanoo)
    from public.game_settings g where g.id = 1;
$$;

create or replace function public.ts_support_withdrawal_request(p_account uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_at timestamptz;
begin
  if p_account is null or not exists (select 1 from auth.users where id = p_account) then
    raise exception 'support_account_missing';
  end if;
  if not coalesce((select web_withdrawal and not playnanoo from public.game_settings where id = 1), true) then
    raise exception 'support_withdrawal_disabled';
  end if;
  -- 이미 예약했으면(시각이 지나 지워지기를 기다리는 것 포함) 그 시각을 그대로 돌려준다 — 두 번 눌러도 미뤄지지 않게.
  select max(withdrawn_at) into v_at from public.user_profiles where account_id = p_account and withdrawn_at is not null;
  if v_at is null then
    v_at := public.ts_withdrawal_deadline(public.ts_withdrawal_delay_days());
    insert into public.user_profiles (user_id, account_id, withdrawn_at, withdrawal_requested_at, withdrawal_source)
    values (p_account::text, p_account, v_at, now(), 'web')
    on conflict (account_id) do update set withdrawn_at = excluded.withdrawn_at,
      withdrawal_requested_at = excluded.withdrawal_requested_at, withdrawal_source = excluded.withdrawal_source;
    -- 게임 안 탈퇴 예약과 같이 재설치 복구를 막는다.
    delete from public.anonymous_recovery_tokens where account_id = p_account;
  end if;
  return jsonb_build_object('scheduled_at', v_at);
end;
$$;

comment on function public.ts_support_withdrawal_status(uuid) is '고객센터 웹 계정 삭제 — 예약 시각(없으면 null)·게스트 정리 일수·탈퇴 유예 일수. support-api 전용.';
comment on function public.ts_support_withdrawal_request(uuid) is '고객센터 웹 계정 삭제 예약(탈퇴 유예 일수 뒤 게임 시간대 자정). 이미 예약했으면 그 시각. support-api 전용.';
revoke all on function public.ts_support_withdrawal_status(uuid) from public, anon, authenticated;
revoke all on function public.ts_support_withdrawal_request(uuid) from public, anon, authenticated;
grant execute on function public.ts_support_withdrawal_status(uuid) to service_role;
grant execute on function public.ts_support_withdrawal_request(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 자주 묻는 질문 — 고객센터 창 첫 화면과 문의 쓰기(고른 분류의 것)에 보인다. 운영 콘솔 "고객센터 › 자주 묻는 질문".
-- 공개 정보라 창은 접속 표 없이도 읽는다(support-api faqs). 분류를 지우지 않으므로 분류가 꺼져도 FAQ 는 남는다.
-- ---------------------------------------------------------------------------
create table if not exists public.support_faqs (
  id          serial      primary key,
  category_id int         references public.support_categories (id) on delete set null,
  question    text        not null check (char_length(btrim(question)) between 1 and 200),
  answer      text        not null check (char_length(btrim(answer)) between 1 and 4000),
  -- 언어별 문구 {"en": {"question": "...", "answer": "..."}}. 없는 언어는 기본 언어(1절)가 아니면 en, 그것도 없으면 위 값.
  localized   jsonb       not null default '{}'::jsonb,
  sort_order  int         not null default 0,
  is_active   boolean     not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  text
);
create index if not exists support_faqs_order_idx on public.support_faqs (sort_order, id);
alter table public.support_faqs enable row level security;
revoke all on table public.support_faqs from anon, authenticated;

create or replace function public.ts_support_faqs(p_lang text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with l as (
    select f.*,
           coalesce(f.localized -> p_lang, case when p_lang <> public.ts_game_default_language() then f.localized -> 'en' end) as loc
      from public.support_faqs f
     where f.is_active
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'category_id', l.category_id,
           'question', coalesce(nullif(l.loc ->> 'question', ''), l.question),
           'answer',   coalesce(nullif(l.loc ->> 'answer', ''),   l.answer))
           order by l.sort_order, l.id), '[]'::jsonb)
    from l;
$$;

create or replace function public.ts_admin_support_faqs()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', f.id, 'category_id', f.category_id, 'category', c.name, 'question', f.question, 'answer', f.answer,
           'localized', f.localized, 'sort_order', f.sort_order, 'is_active', f.is_active,
           'updated_at', f.updated_at, 'updated_by', f.updated_by)
           order by f.sort_order, f.id), '[]'::jsonb)
    from public.support_faqs f
    left join public.support_categories c on c.id = f.category_id;
$$;

-- 추가(p_id null)·바꾸기.
create or replace function public.ts_admin_support_faq_upsert(
  p_id int, p_category int, p_question text, p_answer text, p_localized jsonb, p_sort_order int, p_is_active boolean, p_by text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if char_length(btrim(coalesce(p_question, ''))) not between 1 and 200 then
    raise exception 'support_faq_question_invalid';
  end if;
  if char_length(btrim(coalesce(p_answer, ''))) not between 1 and 4000 then
    raise exception 'support_faq_answer_invalid';
  end if;
  if p_category is not null and not exists (select 1 from public.support_categories where id = p_category) then
    raise exception 'support_category_not_found';
  end if;
  if p_id is null then
    insert into public.support_faqs (category_id, question, answer, localized, sort_order, is_active, updated_by)
    values (p_category, btrim(p_question), btrim(p_answer), coalesce(p_localized, '{}'::jsonb),
            coalesce(p_sort_order, 0), coalesce(p_is_active, true), p_by);
  else
    update public.support_faqs
       set category_id = p_category, question = btrim(p_question), answer = btrim(p_answer),
           localized = coalesce(p_localized, '{}'::jsonb), sort_order = coalesce(p_sort_order, sort_order),
           is_active = coalesce(p_is_active, is_active), updated_at = now(), updated_by = p_by
     where id = p_id;
    if not found then
      raise exception 'support_faq_not_found';
    end if;
  end if;
end;
$$;

-- FAQ 는 다른 기록이 가리키지 않아 지울 수 있다.
create or replace function public.ts_admin_support_faq_delete(p_id int)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.support_faqs where id = p_id;
  if not found then
    raise exception 'support_faq_not_found';
  end if;
end;
$$;

-- 순서 바꾸기 — 콘솔에서 끌어 놓은 차례 그대로(p_ids 의 앞이 위). 목록에 없는 FAQ 는 건드리지 않는다.
create or replace function public.ts_admin_support_faq_reorder(p_ids int[], p_by text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.support_faqs f
     set sort_order = o.ord, updated_at = now(), updated_by = p_by
    from unnest(p_ids) with ordinality as o(id, ord)
   where f.id = o.id and f.sort_order is distinct from o.ord;
$$;

comment on function public.ts_admin_support_faq_reorder(int[], text) is '자주 묻는 질문 순서 바꾸기(끌어 놓은 차례). service_role 전용.';
revoke all on function public.ts_admin_support_faq_reorder(int[], text) from public, anon, authenticated;
grant execute on function public.ts_admin_support_faq_reorder(int[], text) to service_role;

-- 켜기·끄기만 — 다른 칸은 건드리지 않는다. 화면이 불러 둔 옛 질문·답을 함께 보내면 다른 운영자의 수정을 덮는다.
create or replace function public.ts_admin_support_faq_set_active(p_id int, p_is_active boolean, p_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.support_faqs set is_active = p_is_active, updated_at = now(), updated_by = p_by where id = p_id;
  if not found then
    raise exception 'support_faq_not_found';
  end if;
end;
$$;

create or replace function public.ts_admin_support_category_set_active(p_id int, p_is_active boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.support_categories set is_active = p_is_active, updated_at = now() where id = p_id;
  if not found then
    raise exception 'support_category_not_found';
  end if;
end;
$$;

comment on function public.ts_admin_support_faq_set_active(int, boolean, text) is '자주 묻는 질문 켜기·끄기만. service_role 전용.';
comment on function public.ts_admin_support_category_set_active(int, boolean) is '고객센터 분류 켜기·끄기만. service_role 전용.';
revoke all on function public.ts_admin_support_faq_set_active(int, boolean, text) from public, anon, authenticated;
revoke all on function public.ts_admin_support_category_set_active(int, boolean)  from public, anon, authenticated;
grant execute on function public.ts_admin_support_faq_set_active(int, boolean, text) to service_role;
grant execute on function public.ts_admin_support_category_set_active(int, boolean)  to service_role;

comment on function public.ts_support_faqs(text) is '고객센터 창의 자주 묻는 질문(켜진 것). service_role 전용.';
comment on function public.ts_admin_support_faqs() is '콘솔 자주 묻는 질문 전부. service_role 전용.';
comment on function public.ts_admin_support_faq_upsert(int, int, text, text, jsonb, int, boolean, text) is '자주 묻는 질문 추가·바꾸기. service_role 전용.';
comment on function public.ts_admin_support_faq_delete(int) is '자주 묻는 질문 지우기. service_role 전용.';

revoke all on function public.ts_support_faqs(text)                                                   from public, anon, authenticated;
revoke all on function public.ts_admin_support_faqs()                                                 from public, anon, authenticated;
revoke all on function public.ts_admin_support_faq_upsert(int, int, text, text, jsonb, int, boolean, text) from public, anon, authenticated;
revoke all on function public.ts_admin_support_faq_delete(int)                                        from public, anon, authenticated;
grant execute on function public.ts_support_faqs(text)                                                   to service_role;
grant execute on function public.ts_admin_support_faqs()                                                 to service_role;
grant execute on function public.ts_admin_support_faq_upsert(int, int, text, text, jsonb, int, boolean, text) to service_role;
grant execute on function public.ts_admin_support_faq_delete(int)                                        to service_role;

notify pgrst, 'reload schema';

-- 게임의 새 답변 표시 — 로그인한 플레이어가 직접 부른다.
create or replace function public.ts_support_unread_count()
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int from public.support_tickets where account_id = auth.uid() and player_unread;
$$;

-- ---------------------------------------------------------------------------
-- 운영 콘솔 "고객센터"
-- ---------------------------------------------------------------------------
-- 목록. p_status null = 전부. p_search 는 닉네임·user_id·계정 ID 일부.
drop function if exists public.ts_admin_support_tickets(text, int, text, int, int);
create or replace function public.ts_admin_support_tickets(
  p_status text, p_category int, p_search text, p_limit int, p_offset int,
  p_sort text default null, p_asc boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select t.*, c.name as category, d.display_name
      from public.support_tickets t
      left join public.support_categories c on c.id = t.category_id
      left join public.display_names d on d.account_id = t.account_id
     where (p_status is null or t.status = p_status)
       and (p_category is null or t.category_id = p_category)
       and (coalesce(btrim(p_search), '') = ''
            or d.display_name ilike '%' || btrim(p_search) || '%'
            or t.user_id ilike '%' || btrim(p_search) || '%'
            or t.account_id::text ilike '%' || btrim(p_search) || '%')
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'counts', (select jsonb_build_object(
                 'open',     count(*) filter (where status = 'open'),
                 'answered', count(*) filter (where status = 'answered'),
                 'closed',   count(*) filter (where status = 'closed'))
               from public.support_tickets),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', b.id, 'account_id', b.account_id, 'user_id', b.user_id, 'display_name', b.display_name,
               'category', b.category, 'status', b.status, 'was_banned', b.was_banned, 'via_web', b.via_web,
               'preview', left((select m.body from public.support_messages m where m.ticket_id = b.id order by m.id limit 1), 80),
               'created_at', b.created_at, 'last_message_at', b.last_message_at)
               order by case when p_asc is true then b.last_message_at end asc, b.last_message_at desc, b.id)
        from (select * from base order by case when p_asc is true then last_message_at end asc, last_message_at desc, id
              limit greatest(1, least(coalesce(p_limit, 50), 200)) offset greatest(coalesce(p_offset, 0), 0)) b),
      '[]'::jsonb));
$$;

create or replace function public.ts_admin_support_ticket(p_ticket uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'id', t.id, 'account_id', t.account_id, 'user_id', t.user_id, 'display_name', d.display_name,
           'category', c.name, 'category_id', t.category_id, 'status', t.status, 'was_banned', t.was_banned,
           'via_web', t.via_web, 'meta', t.meta, 'created_at', t.created_at, 'last_message_at', t.last_message_at,
           'messages', coalesce((
             select jsonb_agg(jsonb_build_object('id', m.id, 'sender', m.sender, 'body', m.body,
                                                 'attachments', m.attachments, 'admin_email', m.admin_email,
                                                 'created_at', m.created_at) order by m.id)
               from public.support_messages m where m.ticket_id = t.id), '[]'::jsonb))
    from public.support_tickets t
    left join public.support_categories c on c.id = t.category_id
    left join public.display_names d on d.account_id = t.account_id
   where t.id = p_ticket;
$$;

-- 운영자 답변. 답하면 "답변 완료"가 되고 플레이어 쪽에 새 답변 표시가 켜진다.
create or replace function public.ts_admin_support_reply(p_ticket uuid, p_body text, p_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if char_length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'support_body_empty';
  end if;
  if char_length(p_body) > 2000 then
    raise exception 'support_body_too_long';
  end if;
  -- 상태를 잠그고 본다 — 다른 운영자가 같은 순간 "종료"하면 답이 그걸 덮어 말없이 다시 열 수 있다.
  select status into v_status from public.support_tickets where id = p_ticket for update;
  if v_status is null then
    raise exception 'support_ticket_not_found';
  end if;
  -- 종료한 문의에 답하면 말없이 다시 열린다 — 콘솔이 먼저 "다시 열기"를 하게 한다.
  if v_status = 'closed' then
    raise exception 'support_ticket_closed';
  end if;
  insert into public.support_messages (ticket_id, sender, body, admin_email)
  values (p_ticket, 'admin', btrim(p_body), p_by);
  update public.support_tickets
     set status = 'answered', player_unread = true, updated_at = now(), last_message_at = now()
   where id = p_ticket;
end;
$$;

-- 상태 바꾸기 — 주로 종료. 다시 열 수도 있다.
create or replace function public.ts_admin_support_set_status(p_ticket uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('open', 'answered', 'closed') then
    raise exception 'support_status_invalid';
  end if;
  update public.support_tickets set status = p_status, updated_at = now() where id = p_ticket;
  if not found then
    raise exception 'support_ticket_not_found';
  end if;
end;
$$;

create or replace function public.ts_admin_support_categories()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'name', c.name, 'localized', c.localized, 'sort_order', c.sort_order, 'is_active', c.is_active,
           'tickets', (select count(*) from public.support_tickets t where t.category_id = c.id))
           order by c.sort_order, c.id), '[]'::jsonb)
    from public.support_categories c;
$$;

-- 분류 추가(p_id null)·바꾸기. 지우지 않는다 — 옛 문의가 분류를 잃지 않게 끄기만 한다.
create or replace function public.ts_admin_support_category_upsert(
  p_id int, p_name text, p_localized jsonb, p_sort_order int, p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 40 then
    raise exception 'support_category_name_invalid';
  end if;
  if exists (select 1 from public.support_categories
              where lower(btrim(name)) = lower(btrim(p_name)) and (p_id is null or id <> p_id)) then
    raise exception 'support_category_name_taken';
  end if;
  if p_id is null then
    insert into public.support_categories (name, localized, sort_order, is_active)
    values (btrim(p_name), coalesce(p_localized, '{}'::jsonb), coalesce(p_sort_order, 0), coalesce(p_is_active, true));
  else
    update public.support_categories
       set name = btrim(p_name), localized = coalesce(p_localized, '{}'::jsonb), sort_order = coalesce(p_sort_order, sort_order),
           is_active = coalesce(p_is_active, is_active), updated_at = now()
     where id = p_id;
    if not found then
      raise exception 'support_category_not_found';
    end if;
  end if;
end;
$$;

comment on function public.ts_support_token_secret() is '고객센터 창 접속 표 서명 비밀값(복호화). support-api 전용 — service_role 만.';
comment on function public.ts_support_account_from_refresh_token(text) is '기기에 남은 갱신 토큰 → 계정. 차단된 계정의 본인 확인용. service_role 전용.';
comment on function public.ts_support_account_from_identity(text, text) is '구글·애플 계정 연결 → 계정. 인증 서버가 확인한 ID 토큰의 sub 로만 부른다. service_role 전용.';
comment on function public.ts_support_categories(text) is '고객센터 분류(켜진 것). service_role 전용.';
comment on function public.ts_support_tickets(uuid, text) is '플레이어 문의 목록. service_role 전용.';
comment on function public.ts_support_ticket(uuid, uuid, text) is '플레이어 문의 하나 + 메시지. 새 답변 표시를 끈다. service_role 전용.';
comment on function public.ts_support_check_attachments(uuid, jsonb) is '첨부 경로 검사(그 계정 폴더·3장 이하). 내부 헬퍼.';
comment on function public.ts_support_guard_rate(uuid) is '한 시간 20개 메시지 제한. 내부 헬퍼.';
comment on function public.ts_support_create(uuid, int, text, jsonb, jsonb, boolean) is '문의 열기. service_role 전용.';
comment on function public.ts_support_reply(uuid, uuid, text, jsonb) is '플레이어 덧붙이기. service_role 전용.';
comment on function public.ts_support_unread_count() is '새 답변이 있는 내 문의 수. 게임이 직접 부른다.';
comment on function public.ts_admin_support_tickets(text, int, text, int, int, text, boolean) is '콘솔 고객센터 목록. service_role 전용.';
comment on function public.ts_admin_support_ticket(uuid) is '콘솔 고객센터 문의 하나. service_role 전용.';
comment on function public.ts_admin_support_reply(uuid, text, text) is '운영자 답변. service_role 전용.';
comment on function public.ts_admin_support_set_status(uuid, text) is '문의 상태 바꾸기. service_role 전용.';
comment on function public.ts_admin_support_categories() is '고객센터 분류 전부. service_role 전용.';
comment on function public.ts_admin_support_category_upsert(int, text, jsonb, int, boolean) is '고객센터 분류 추가·바꾸기. service_role 전용.';

revoke all on function public.ts_support_token_secret()                                      from public, anon, authenticated;
revoke all on function public.ts_support_account_from_refresh_token(text)                    from public, anon, authenticated;
revoke all on function public.ts_support_account_from_identity(text, text)                   from public, anon, authenticated;
revoke all on function public.ts_support_categories(text)                                    from public, anon, authenticated;
revoke all on function public.ts_support_tickets(uuid, text)                                 from public, anon, authenticated;
revoke all on function public.ts_support_ticket(uuid, uuid, text)                            from public, anon, authenticated;
revoke all on function public.ts_support_check_attachments(uuid, jsonb)                      from public, anon, authenticated;
revoke all on function public.ts_support_guard_rate(uuid)                                    from public, anon, authenticated;
revoke all on function public.ts_support_create(uuid, int, text, jsonb, jsonb, boolean)      from public, anon, authenticated;
revoke all on function public.ts_support_reply(uuid, uuid, text, jsonb)                      from public, anon, authenticated;
revoke all on function public.ts_support_unread_count()                                      from public, anon, authenticated;
revoke all on function public.ts_admin_support_tickets(text, int, text, int, int, text, boolean)            from public, anon, authenticated;
revoke all on function public.ts_admin_support_ticket(uuid)                                  from public, anon, authenticated;
revoke all on function public.ts_admin_support_reply(uuid, text, text)                       from public, anon, authenticated;
revoke all on function public.ts_admin_support_set_status(uuid, text)                        from public, anon, authenticated;
revoke all on function public.ts_admin_support_categories()                                  from public, anon, authenticated;
revoke all on function public.ts_admin_support_category_upsert(int, text, jsonb, int, boolean) from public, anon, authenticated;

grant execute on function public.ts_support_token_secret()                                   to service_role;
grant execute on function public.ts_support_account_from_refresh_token(text)                 to service_role;
grant execute on function public.ts_support_account_from_identity(text, text)                to service_role;
grant execute on function public.ts_support_categories(text)                                 to service_role;
grant execute on function public.ts_support_tickets(uuid, text)                              to service_role;
grant execute on function public.ts_support_ticket(uuid, uuid, text)                         to service_role;
grant execute on function public.ts_support_create(uuid, int, text, jsonb, jsonb, boolean)   to service_role;
grant execute on function public.ts_support_reply(uuid, uuid, text, jsonb)                   to service_role;
grant execute on function public.ts_support_unread_count()                                   to authenticated;
grant execute on function public.ts_admin_support_tickets(text, int, text, int, int, text, boolean)         to service_role;
grant execute on function public.ts_admin_support_ticket(uuid)                               to service_role;
grant execute on function public.ts_admin_support_reply(uuid, text, text)                    to service_role;
grant execute on function public.ts_admin_support_set_status(uuid, text)                     to service_role;
grant execute on function public.ts_admin_support_categories()                               to service_role;
grant execute on function public.ts_admin_support_category_upsert(int, text, jsonb, int, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 개인정보처리방침·이용약관 — 스토어에 적는 주소가 가리키는 고객센터 웹 화면(view=privacy·terms)의 본문.
-- 운영 콘솔 "고객센터 › 약관·방침"에서 판(version)을 만들어 쓰고 게시한다. 게시한 판은 고치지 않는다 — 시행일이 지난 판은
-- 지난 판 목록으로 남고(방침을 바꿀 때 예전 내용을 볼 수 있게), 시행일이 오지 않은 판은 웹에 "바뀔 내용"으로 미리 보인다.
-- 본문은 마크다운. 기본 언어(1절) 본문 + localized {"en": "..."}. 없는 언어는 기본 언어가 아니면 en, 그것도 없으면 기본 본문.
-- ---------------------------------------------------------------------------
create table if not exists public.legal_documents (
  id             bigint generated always as identity primary key,
  kind           text        not null check (kind in ('privacy', 'terms')),
  version        int         not null,
  effective_date date        not null,
  body           text        not null default '' check (char_length(body) <= 100000),
  localized      jsonb       not null default '{}'::jsonb,
  published_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  updated_by     text,
  unique (kind, version)
);
alter table public.legal_documents enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.legal_documents from anon, authenticated;

-- 웹 화면 — 지금 시행 중인 판(시행일이 게임 시간대 오늘 이하인 마지막 게시 판), 시행 예정 판, 지난 판 목록.
-- p_version 을 주면 그 게시 판(지난 판 보기). 아직 게시한 판이 없으면 current 가 null.
create or replace function public.ts_support_legal(p_kind text, p_lang text, p_version int default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with pub as (
    select d.*, (d.effective_date <= public.ts_game_today()) as in_force
      from public.legal_documents d
     where d.kind = p_kind and d.published_at is not null
  ),
  cur as (
    select * from pub
     where (p_version is not null and version = p_version)
        or (p_version is null and in_force)
     -- 시행일이 같으면 나중에 게시한 판 — 판 번호는 만든 순서라 게시 순서와 다를 수 있다.
     order by effective_date desc, published_at desc limit 1
  ),
  nxt as (select * from pub where not in_force order by effective_date, published_at desc limit 1)
  select jsonb_build_object(
    'current', (select jsonb_build_object(
                  'version', c.version, 'effective_date', c.effective_date,
                  'body', coalesce(nullif(c.localized ->> p_lang, ''),
                                   case when p_lang <> public.ts_game_default_language() then nullif(c.localized ->> 'en', '') end,
                                   c.body))
                  from cur c),
    'upcoming', (select jsonb_build_object('version', n.version, 'effective_date', n.effective_date) from nxt n),
    'versions', coalesce((select jsonb_agg(jsonb_build_object('version', p.version, 'effective_date', p.effective_date)
                                           order by p.effective_date desc, p.version desc)
                            from pub p where p.in_force), '[]'::jsonb));
$$;

-- 콘솔 — 판 전부(작성 중 포함).
create or replace function public.ts_admin_legal_documents(p_kind text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'kind', d.kind, 'version', d.version, 'effective_date', d.effective_date,
           'body', d.body, 'localized', d.localized, 'published_at', d.published_at,
           'in_force', d.published_at is not null and d.effective_date <= public.ts_game_today(),
           'updated_at', d.updated_at, 'updated_by', d.updated_by)
           order by d.version desc), '[]'::jsonb)
    from public.legal_documents d
   where d.kind = p_kind;
$$;

-- 작성 중인 판 만들기(p_id null — 다음 판 번호, 내용은 넘긴 값)·고치기. 게시한 판은 고치지 못한다.
create or replace function public.ts_admin_legal_save(
  p_id bigint, p_kind text, p_effective_date date, p_body text, p_localized jsonb, p_by text
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  if p_kind not in ('privacy', 'terms') then
    raise exception 'legal_kind_invalid';
  end if;
  if p_effective_date is null then
    raise exception 'legal_effective_date_missing';
  end if;
  if p_localized is not null and jsonb_typeof(p_localized) <> 'object' then
    raise exception 'legal_localized_invalid';
  end if;
  if p_id is null then
    -- 같은 종류의 판 번호를 동시에 둘이 잡지 않게.
    perform pg_advisory_xact_lock(hashtextextended('legal_documents:' || p_kind, 0));
    insert into public.legal_documents (kind, version, effective_date, body, localized, updated_by)
    values (p_kind,
            coalesce((select max(version) from public.legal_documents where kind = p_kind), 0) + 1,
            p_effective_date, coalesce(p_body, ''), coalesce(p_localized, '{}'::jsonb), p_by)
    returning id into v_id;
  else
    update public.legal_documents
       set effective_date = p_effective_date, body = coalesce(p_body, ''), localized = coalesce(p_localized, '{}'::jsonb),
           updated_at = now(), updated_by = p_by
     where id = p_id and kind = p_kind and published_at is null
    returning id into v_id;
    if v_id is null then
      raise exception 'legal_not_editable';
    end if;
  end if;
  return v_id;
end;
$$;

-- 게시 — 본문이 비었거나 시행일이 이미 게시한 판보다 앞이면 거절한다(판 순서와 시행 순서가 어긋나지 않게).
create or replace function public.ts_admin_legal_publish(p_id bigint, p_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.legal_documents;
begin
  select * into d from public.legal_documents where id = p_id;
  -- 같은 종류의 게시를 한 줄로 세운다 — 둘이 동시에 게시하면 아래 시행일 비교가 서로를 못 본다.
  perform pg_advisory_xact_lock(hashtextextended('legal_documents:' || coalesce(d.kind, ''), 0));
  select * into d from public.legal_documents where id = p_id for update;
  if d.id is null or d.published_at is not null then
    raise exception 'legal_not_editable';
  end if;
  if char_length(btrim(d.body)) = 0 then
    raise exception 'legal_body_empty';
  end if;
  if exists (select 1 from public.legal_documents
              where kind = d.kind and published_at is not null and effective_date > d.effective_date) then
    raise exception 'legal_effective_date_before_published';
  end if;
  update public.legal_documents set published_at = now(), updated_at = now(), updated_by = p_by where id = p_id;
end;
$$;

-- 작성 중인 판만 지운다.
create or replace function public.ts_admin_legal_delete(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.legal_documents where id = p_id and published_at is null;
  if not found then
    raise exception 'legal_not_editable';
  end if;
end;
$$;

comment on function public.ts_support_legal(text, text, int) is '고객센터 웹 약관·방침 — 시행 중인 판·시행 예정·지난 판 목록. service_role 전용.';
comment on function public.ts_admin_legal_documents(text) is '콘솔 약관·방침 판 전부. service_role 전용.';
comment on function public.ts_admin_legal_save(bigint, text, date, text, jsonb, text) is '약관·방침 작성 중인 판 만들기·고치기. service_role 전용.';
comment on function public.ts_admin_legal_publish(bigint, text) is '약관·방침 판 게시(이후 고치지 못함). service_role 전용.';
comment on function public.ts_admin_legal_delete(bigint) is '약관·방침 작성 중인 판 지우기. service_role 전용.';
revoke all on function public.ts_support_legal(text, text, int)                       from public, anon, authenticated;
revoke all on function public.ts_admin_legal_documents(text)                          from public, anon, authenticated;
revoke all on function public.ts_admin_legal_save(bigint, text, date, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.ts_admin_legal_publish(bigint, text)                    from public, anon, authenticated;
revoke all on function public.ts_admin_legal_delete(bigint)                           from public, anon, authenticated;
grant execute on function public.ts_support_legal(text, text, int)                       to service_role;
grant execute on function public.ts_admin_legal_documents(text)                          to service_role;
grant execute on function public.ts_admin_legal_save(bigint, text, date, text, jsonb, text) to service_role;
grant execute on function public.ts_admin_legal_publish(bigint, text)                    to service_role;
grant execute on function public.ts_admin_legal_delete(bigint)                           to service_role;

-- ---------------------------------------------------------------------------
-- 약관 동의 기록 — 게임 첫 실행 동의 화면에서 플레이어가 동의한 이용약관·개인정보처리방침 판과 만 14세 이상 확인.
-- 동의 증거라 지우지 않는다: 탈퇴·플레이어 전체 초기화에도 남고(외래 키 없음), 유저 ID 로 찾는다 — 게스트가 연동해
-- 유저 ID 가 바뀌면 그 전 동의는 계정 번호로 찾는다.
-- 바뀔 때만 한 줄 더 쌓는다(같은 판을 다시 보내면 쌓지 않음). 게시한 판이 바뀌면(시행일이 지나면) 다시 묻는다 —
-- 판단은 ts_legal_consent_get 의 needs_consent.
-- 광고성·야간 알림 동의는 23절 push_preferences 가 맡는다.
-- ---------------------------------------------------------------------------
create table if not exists public.legal_consents (
  id              bigint      generated always as identity primary key,
  user_id         text        not null,
  account_id      uuid,
  terms_version   int         not null,
  privacy_version int         not null,
  age_confirmed   boolean     not null default false,
  agreed_at       timestamptz not null default now()
);
create index if not exists legal_consents_user_idx on public.legal_consents (user_id, agreed_at desc);
-- 게스트가 구글·애플을 연동하면 프로필의 유저 ID 가 바뀐다. 계정 번호는 그대로라 게스트 때 동의는 이것으로 찾는다.
create index if not exists legal_consents_account_idx on public.legal_consents (account_id, agreed_at desc);
alter table public.legal_consents enable row level security;
-- [의도적] 정책 없음 — 아래 함수만 쓴다.
revoke all on table public.legal_consents from anon, authenticated;

-- 지금 시행 중인 판(ts_support_legal 의 current 와 같은 기준). 게시한 판이 없으면 null.
create or replace function public.ts_legal_current(p_kind text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('version', d.version, 'effective_date', d.effective_date)
    from public.legal_documents d
   where d.kind = p_kind and d.published_at is not null and d.effective_date <= public.ts_game_today()
   order by d.effective_date desc, d.published_at desc
   limit 1;
$$;

-- 게임이 로그인 전에도 부른다 — 동의 화면을 띄울지 기기에서 먼저 판단한다.
create or replace function public.ts_legal_versions()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('terms', public.ts_legal_current('terms'), 'privacy', public.ts_legal_current('privacy'));
$$;

-- 동의 기록이 묶이는 유저 ID — 프로필의 유저 ID(재가입에도 같음), 프로필이 아직 없으면 계정 번호.
create or replace function public.ts_legal_consent_user_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select p.user_id from public.user_profiles p where p.account_id = auth.uid()), auth.uid()::text);
$$;

-- 내 마지막 동의와 지금 판. needs_consent: 동의가 없거나, 동의한 판이 지금 판과 다르거나(게시한 판이 있는 것만 본다),
-- 만 14세 이상 확인이 없으면 true.
create or replace function public.ts_legal_consent_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_c       public.legal_consents%rowtype;
  v_terms   jsonb := public.ts_legal_current('terms');
  v_privacy jsonb := public.ts_legal_current('privacy');
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  -- 지금 유저 ID 또는 이 계정 번호로 남은 동의(연동 전 게스트 때 것).
  select * into v_c from public.legal_consents
   where user_id = public.ts_legal_consent_user_id() or account_id = auth.uid()
   order by agreed_at desc, id desc limit 1;
  return jsonb_build_object(
    'consent', case when v_c.id is null then null else jsonb_build_object(
                 'terms_version', v_c.terms_version, 'privacy_version', v_c.privacy_version,
                 'age_confirmed', v_c.age_confirmed, 'agreed_at', v_c.agreed_at) end,
    'terms', v_terms, 'privacy', v_privacy,
    'needs_consent', v_c.id is null
                     or not v_c.age_confirmed
                     or (v_terms is not null and v_c.terms_version <> (v_terms ->> 'version')::int)
                     or (v_privacy is not null and v_c.privacy_version <> (v_privacy ->> 'version')::int));
end;
$$;

-- 동의 남기기. 판은 게시한 판이어야 한다(legal_version_not_published) — 시행 중인 판이 없는 종류는 0 을 받는다.
create or replace function public.ts_legal_consent_save(p_terms_version int, p_privacy_version int, p_age_confirmed boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user text;
  v_last public.legal_consents%rowtype;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  -- 0 은 지금 시행 중인 판이 없을 때 받는다 — 첫 판을 앞날 시행으로 게시해 두면 그날까지 게임은 판 0 을 받는다.
  if not ((coalesce(p_terms_version, 0) = 0 and public.ts_legal_current('terms') is null)
          or exists (select 1 from public.legal_documents
                      where kind = 'terms' and version = p_terms_version and published_at is not null))
     or not ((coalesce(p_privacy_version, 0) = 0 and public.ts_legal_current('privacy') is null)
          or exists (select 1 from public.legal_documents
                      where kind = 'privacy' and version = p_privacy_version and published_at is not null)) then
    raise exception 'legal_version_not_published';
  end if;

  v_user := public.ts_legal_consent_user_id();
  select * into v_last from public.legal_consents
   where user_id = v_user or account_id = auth.uid()
   order by agreed_at desc, id desc limit 1;
  if v_last.id is null
     or v_last.terms_version <> coalesce(p_terms_version, 0)
     or v_last.privacy_version <> coalesce(p_privacy_version, 0)
     or v_last.age_confirmed <> coalesce(p_age_confirmed, false) then
    insert into public.legal_consents (user_id, account_id, terms_version, privacy_version, age_confirmed)
    values (v_user, auth.uid(), coalesce(p_terms_version, 0), coalesce(p_privacy_version, 0), coalesce(p_age_confirmed, false));
  end if;
  return public.ts_legal_consent_get();
end;
$$;

-- 콘솔 플레이어 상세 — 그 유저 ID 또는 그 계정 번호(연동 전 게스트 때)의 동의 기록 전부(최근 순).
-- 옛 콘솔 서버는 p_user_id 만 넘긴다.
drop function if exists public.ts_admin_legal_consents(text);
create or replace function public.ts_admin_legal_consents(p_user_id text, p_account_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'terms_version', c.terms_version, 'privacy_version', c.privacy_version,
           'age_confirmed', c.age_confirmed, 'agreed_at', c.agreed_at, 'account_id', c.account_id)
           order by c.agreed_at desc, c.id desc), '[]'::jsonb)
    from public.legal_consents c
   where c.user_id = p_user_id or (p_account_id is not null and c.account_id = p_account_id);
$$;

comment on table public.legal_consents is '약관 동의 기록(동의 증거, 지우지 않음). 유저 ID 로 묶는다.';
comment on function public.ts_legal_current(text) is '지금 시행 중인 약관·방침 판(번호·시행일). 없으면 null.';
comment on function public.ts_legal_versions() is '지금 시행 중인 이용약관·개인정보처리방침 판. 게임이 로그인 전에도 부른다.';
comment on function public.ts_legal_consent_user_id() is '동의 기록을 묶는 유저 ID(프로필 유저 ID, 없으면 계정 번호).';
comment on function public.ts_legal_consent_get() is '내 마지막 약관 동의와 지금 판, 다시 물어야 하는지(needs_consent).';
comment on function public.ts_legal_consent_save(int, int, boolean) is '약관 동의 남기기(게시한 판만, 바뀔 때만 쌓음). 결과는 ts_legal_consent_get 과 같다.';
comment on function public.ts_admin_legal_consents(text, uuid) is '그 유저 ID 또는 그 계정 번호의 약관 동의 기록 전부. service_role 전용.';
revoke all on function public.ts_legal_current(text)                      from public, anon, authenticated;
revoke all on function public.ts_legal_versions()                         from public, anon, authenticated;
revoke all on function public.ts_legal_consent_user_id()                  from public, anon, authenticated;
revoke all on function public.ts_legal_consent_get()                      from public, anon, authenticated;
revoke all on function public.ts_legal_consent_save(int, int, boolean)    from public, anon, authenticated;
revoke all on function public.ts_admin_legal_consents(text, uuid)         from public, anon, authenticated;
grant execute on function public.ts_legal_versions()                      to anon, authenticated;
grant execute on function public.ts_legal_consent_get()                   to authenticated;
grant execute on function public.ts_legal_consent_save(int, int, boolean) to authenticated;
grant execute on function public.ts_admin_legal_consents(text, uuid)      to service_role;

-- ---------------------------------------------------------------------------
-- 문의 보관 기간 — 처리가 끝난 문의는 3년 뒤 문의·답변·첨부 그림을 지운다. 개인정보처리방침에 적는 기간이라
-- 구체적인 값이어야 하고, 전자상거래법 시행령 제6조 제1항 제4호(소비자 불만·분쟁처리 기록 3년)에 맞췄다.
-- 결제 문의도 같다 — 결제 기록 자체(5년)는 7절 purchases 에 따로 남는다.
-- "처리가 끝남" = 운영자 답변을 기다리지 않는 문의(답변 완료·종료)의 마지막 대화나 상태 변경. 답변 대기 문의는 지우지 않는다.
-- 첨부 그림은 저장소 보호 장치 때문에 DB 에서 지울 수 없어, 매일 ts_support_retention_kick 이 support-api 의
-- retention.sweep 을 깨우면 그 함수가 그림을 먼저 지우고 문의를 지운다(ts_support_retention_due → _delete).
-- ---------------------------------------------------------------------------
create or replace function public.ts_support_retention_cutoff()
returns timestamptz
language sql
stable
set search_path = public
as $$
  select now() - interval '3 years';
$$;

create index if not exists support_tickets_retention_idx
  on public.support_tickets (greatest(last_message_at, updated_at)) where status <> 'open';

create or replace function public.ts_support_retention_due(p_limit int default 100)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- 같은 그림이 아직 남길 문의에도 붙어 있으면(다시 보낸 문의 등) 그 그림은 빼고 준다.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id,
           'paths', (select coalesce(jsonb_agg(distinct a.path), '[]'::jsonb)
                       from public.support_messages m
                       cross join lateral jsonb_array_elements_text(m.attachments) as a(path)
                      where m.ticket_id = t.id
                        and not exists (
                          select 1 from public.support_messages m2
                            join public.support_tickets t2 on t2.id = m2.ticket_id
                           where t2.user_id = t.user_id and t2.id <> t.id
                             and m2.attachments ? a.path
                             and (t2.status = 'open'
                                  or greatest(t2.last_message_at, t2.updated_at) >= public.ts_support_retention_cutoff()))))),
           '[]'::jsonb)
    from (select id, user_id from public.support_tickets
           where status <> 'open' and greatest(last_message_at, updated_at) < public.ts_support_retention_cutoff()
           order by greatest(last_message_at, updated_at)
           limit greatest(1, least(coalesce(p_limit, 100), 500))) t;
$$;

-- 그림을 지운 뒤 부른다. 그사이 플레이어가 덧붙여 답변 대기로 돌아간 문의는 남긴다.
create or replace function public.ts_support_retention_delete(p_ids uuid[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  delete from public.support_tickets
   where id = any(coalesce(p_ids, '{}'))
     and status <> 'open' and greatest(last_message_at, updated_at) < public.ts_support_retention_cutoff();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- 보관 기간이 지난 문의는 종료된 것처럼 다룬다 — 정리가 그림을 지운 뒤 행을 지우기 전에 덧붙이기·답변·다시 열기가
-- 끼면 행만 남고 그림이 사라진다. 읽음 표시(player_unread)만 바꾸는 갱신은 통과시킨다.
create or replace function public.ts_support_ticket_retention_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status <> 'open'
     and greatest(old.last_message_at, old.updated_at) < public.ts_support_retention_cutoff()
     and (new.status is distinct from old.status or new.last_message_at is distinct from old.last_message_at
          or new.updated_at is distinct from old.updated_at) then
    raise exception 'support_ticket_closed';
  end if;
  return new;
end;
$$;
revoke all on function public.ts_support_ticket_retention_guard() from public, anon, authenticated;
drop trigger if exists trg_support_ticket_retention_guard on public.support_tickets;
create trigger trg_support_ticket_retention_guard
  before update on public.support_tickets
  for each row execute function public.ts_support_ticket_retention_guard();

-- 인증 없이 받는 정리라 간격 안의 재호출은 건너뛴다(withdrawal-sweep 과 같은 꼴). 기록은 7절 상태 표의 'support_retention' 줄.
create or replace function public.ts_support_retention_try_start(p_min_gap_seconds int default 600)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ok boolean;
begin
  insert into public.purchase_refund_sync as s (store, last_started_at) values ('support_retention', now())
  on conflict (store) do update set last_started_at = now()
   where s.last_started_at is null
      or s.last_started_at < now() - make_interval(secs => greatest(coalesce(p_min_gap_seconds, 600), 0))
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

-- 매일 부른다. 지울 문의가 없으면 support-api 를 부르지 않는다. project_url 이 없으면 실패로 끝내 "자동 작업" 화면에 보인다.
create or replace function public.ts_support_retention_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  if v_url is null or btrim(v_url) = '' then
    raise exception 'project_url_missing';
  end if;
  if not exists (select 1 from public.support_tickets
                  where status <> 'open' and greatest(last_message_at, updated_at) < public.ts_support_retention_cutoff()) then
    return;
  end if;
  -- 함수 쪽이 기간 지난 문의만 지우므로 인증 없이 부른다(support-api 는 verify_jwt 끔).
  perform net.http_post(
    url                  := rtrim(btrim(v_url), '/') || '/functions/v1/support-api',
    body                 := '{"action": "retention.sweep"}'::jsonb,
    headers              := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;

-- 위 호출은 요청을 넣기만 해서 support-api 가 실패해도 성공으로 남는다. 기간이 사흘 넘게 지난 문의가 남아 있으면 실패로 끝낸다.
create or replace function public.ts_support_retention_check()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  select count(*) into v_n from public.support_tickets
   where status <> 'open' and greatest(last_message_at, updated_at) < public.ts_support_retention_cutoff() - interval '3 days';
  if v_n > 0 then
    raise exception 'support_retention_overdue: 보관 기간이 사흘 넘게 지났는데 지워지지 않은 문의 %개 — support-api 배포·로그를 확인하세요', v_n;
  end if;
  return 0;
end;
$$;

comment on function public.ts_support_retention_cutoff() is '이 시각보다 먼저 처리가 끝난 문의는 지울 대상(보관 3년).';
comment on function public.ts_support_retention_due(int) is '보관 기간이 지난 문의와 첨부 그림 경로. support-api retention.sweep 전용. service_role 전용.';
comment on function public.ts_support_retention_delete(uuid[]) is '보관 기간이 지난 문의 지우기(그림을 지운 뒤). service_role 전용.';
comment on function public.ts_support_retention_kick() is '지울 문의가 있으면 support-api retention.sweep 을 부른다. cron 이 매일 부른다.';
comment on function public.ts_support_retention_check() is '문의 보관 기간 정리가 실제로 됐는지 확인(사흘 넘게 남으면 실패). cron 이 매일 부른다.';
revoke all on function public.ts_support_retention_cutoff()        from public, anon, authenticated;
revoke all on function public.ts_support_retention_due(int)        from public, anon, authenticated;
revoke all on function public.ts_support_retention_delete(uuid[])  from public, anon, authenticated;
revoke all on function public.ts_support_retention_kick()          from public, anon, authenticated;
revoke all on function public.ts_support_retention_check()         from public, anon, authenticated;
revoke all on function public.ts_support_retention_try_start(int)  from public, anon, authenticated;
comment on function public.ts_support_retention_try_start(int) is '문의 보관 기간 정리 시작 기록. 간격 안의 재호출이면 false. support-api 전용.';
grant execute on function public.ts_support_retention_try_start(int) to service_role;
grant execute on function public.ts_support_retention_due(int)       to service_role;
grant execute on function public.ts_support_retention_delete(uuid[]) to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('support-retention') where exists (select 1 from cron.job where jobname = 'support-retention');
    perform cron.unschedule('support-retention-check') where exists (select 1 from cron.job where jobname = 'support-retention-check');
    perform cron.schedule('support-retention', '35 4 * * *', $cron$ select public.ts_support_retention_kick(); $cron$);
    perform cron.schedule('support-retention-check', '35 5 * * *', $cron$ select public.ts_support_retention_check(); $cron$);
  end if;
end $$;

notify pgrst, 'reload schema';


-- #############################################################################
-- 23. 푸시 알림
-- #############################################################################

-- 게임이 기기의 푸시 주소(토큰)를 등록해 두면, 우편 발송·고객센터 답변·친구 요청·로비 초대 때 서버가 그 기기로
-- 알림을 보낸다. 상황마다 받을지는 플레이어가 게임 설정에서 정하고(SDK → push_preferences), 문구는 운영 콘솔
-- "설정 › 푸시 알림"에서 정한다. 기기를 등록한 플레이어만 대기열에 넣는다 — 푸시를 안 쓰는 게임에는 줄이 쌓이지 않는다.
--
-- 흐름: 이 절의 함수·트리거가 받을 사람마다 push_outbox 에 한 줄씩 넣고 → ts_push_kick 이 pg_net 으로 엣지 함수
-- `push-send` 를 부르면 → 그 함수가 대기 줄을 가져가(ts_push_claim) 안드로이드는 구글(FCM), 아이폰은 애플(APNs)로
-- 보내고 결과를 남긴다(ts_push_report). 키는 운영 콘솔 "설정 › 서비스 연결 › 푸시 알림"(7절 서버 연결값).
--
-- 광고성 푸시(운영자가 우편을 보낼 때 고른다)는 광고 수신에 동의한 사람에게만 가고, 밤(게임 시간대 21~8시)에는
-- 야간 수신까지 동의한 사람에게만 간다 — 나머지는 아침 8시까지 미룬다. 동의는 게임이 SDK 로 받는다(push_preferences).
-- =============================================================================
-- 선행: 02(user_profiles, display_names) · 12(mails, mail_batches) · 13(mail_schedules) · 20(friend_requests)
--       · 21(match_lobbies, match_lobby_members) · 22(support_tickets, support_messages)
-- =============================================================================

create table if not exists public.push_devices (
  token        text        primary key check (char_length(token) between 16 and 4096),
  account_id   uuid        not null references auth.users (id) on delete cascade,
  user_id      text        not null,
  platform     text        not null check (platform in ('android', 'ios')),
  -- 애플 개발용 빌드의 토큰은 애플의 개발 서버로만 간다. 보내는 함수가 운영 서버에서 "다른 환경 토큰"으로
  -- 거절당하면 이 값을 켜 다음부터 개발 서버로 보낸다.
  apns_sandbox boolean     not null default false,
  language     text,
  app_version  text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  last_sent_at timestamptz,
  last_error   text
);
create index if not exists push_devices_user_idx    on public.push_devices (user_id);
create index if not exists push_devices_account_idx on public.push_devices (account_id);
alter table public.push_devices enable row level security;

-- 플레이어의 수신 설정. 행이 없으면 "알림 켬 · 상황 전부 켬 · 광고 미동의 · 야간 미동의".
-- 상황별 켜기(우편·고객센터 답변·친구 요청·로비 초대)는 플레이어가 게임 설정 화면에서 SDK 로 바꾼다 — 칸 이름이
-- push_triggers.code 와 같아야 한다(ts_push_enqueue·ts_push_claim 이 이름으로 읽는다).
-- 동의·철회 시각은 게임이 동의 결과를 알릴 때 쓴다(광고 수신 동의는 처리 결과를 알려야 한다).
create table if not exists public.push_preferences (
  user_id          text        primary key,
  enabled          boolean     not null default true,
  mail             boolean     not null default true,
  support_reply    boolean     not null default true,
  friend_request   boolean     not null default true,
  lobby_invite     boolean     not null default true,
  ad_consent       boolean     not null default false,
  ad_consent_at    timestamptz,
  night_consent    boolean     not null default false,
  night_consent_at timestamptz,
  updated_at       timestamptz not null default now()
);
alter table public.push_preferences add column if not exists mail           boolean not null default true;
alter table public.push_preferences add column if not exists support_reply  boolean not null default true;
alter table public.push_preferences add column if not exists friend_request boolean not null default true;
alter table public.push_preferences add column if not exists lobby_invite   boolean not null default true;
alter table public.push_preferences enable row level security;

-- 상황별 문구. 문구의 {name}·{title} 은 보낼 때 채운다(친구 요청·초대 = 보낸 사람 닉네임, 우편 = 우편 제목).
-- 켜고 끄기는 운영자가 아니라 플레이어가 한다(push_preferences). 우편은 운영자가 보낼 때마다 "푸시 알림"을 고른다.
create table if not exists public.push_triggers (
  code       text        primary key check (code in ('mail', 'support_reply', 'friend_request', 'lobby_invite')),
  title      text        not null default '' check (char_length(title) <= 100),
  body       text        not null default '' check (char_length(body) <= 300),
  -- 언어별 문구 {"en": {"title": "...", "body": "..."}}. 없는 언어는 title·body 를 쓴다.
  localized  jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);
-- 처음엔 운영자가 상황을 켜고 껐다(2026-10-29) — 플레이어 설정으로 옮겨 칸을 지운다.
alter table public.push_triggers drop column if exists enabled;
alter table public.push_triggers enable row level security;

insert into public.push_triggers (code, title, body, localized) values
  ('mail',           '새 우편',   '{title}',
   '{"en": {"title": "New mail", "body": "{title}"}}'),
  ('support_reply',  '문의 답변', '문의하신 내용에 답변이 도착했습니다.',
   '{"en": {"title": "Support", "body": "You have a reply to your inquiry."}}'),
  ('friend_request', '친구 요청', '{name}님이 친구 요청을 보냈습니다.',
   '{"en": {"title": "Friend request", "body": "{name} sent you a friend request."}}'),
  ('lobby_invite',   '초대',      '{name}님이 함께하자고 초대했습니다.',
   '{"en": {"title": "Invitation", "body": "{name} invited you to play."}}')
on conflict (code) do nothing;

-- 광고성 푸시의 표시. 제목 앞에 붙는 말과 본문 끝에 붙는 수신 거부 방법.
create table if not exists public.push_ad_settings (
  id           int         primary key default 1 check (id = 1),
  title_prefix text        not null default '(광고)' check (char_length(title_prefix) <= 20),
  footer       text        not null default '수신 거부: 게임 설정 › 알림' check (char_length(footer) <= 100),
  -- 언어별 {"en": {"title_prefix": "[Ad]", "footer": "..."}}
  localized    jsonb       not null default '{"en": {"title_prefix": "[Ad]", "footer": "Unsubscribe: Settings › Notifications"}}'::jsonb,
  updated_at   timestamptz not null default now(),
  updated_by   text
);
insert into public.push_ad_settings (id) values (1) on conflict (id) do nothing;
alter table public.push_ad_settings enable row level security;

-- 보낼 줄. 한 사람에 한 줄 — 그 사람의 기기가 여럿이면 보내는 함수가 전부 보낸다.
create table if not exists public.push_outbox (
  id             bigint      generated always as identity primary key,
  user_id        text        not null,
  trigger_code   text        not null,
  -- 문구 자리 값 {"name": "용사김"} · 언어별 {"en": {"title": "..."}}(우편 제목처럼 언어마다 다른 값)
  vars           jsonb       not null default '{}'::jsonb,
  vars_localized jsonb       not null default '{}'::jsonb,
  -- 앱이 알림을 눌러 열렸을 때 받는 값(종류·우편·문의 id 등)
  data           jsonb       not null default '{}'::jsonb,
  is_ad          boolean     not null default false,
  batch_id       uuid,
  not_before     timestamptz not null default now(),
  status         text        not null default 'pending' check (status in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  attempts       int         not null default 0,
  claimed_at     timestamptz,
  -- 보낸 기기 수 · 건너뛴 이유 · 오류
  result         text,
  created_at     timestamptz not null default now(),
  done_at        timestamptz,
  -- 이 시각이 지나면 보내지 않는다(cron 이 멈췄다 풀렸을 때 묵은 알림이 한꺼번에 나가지 않게).
  -- 구글·애플에도 같은 시각을 넘겨, 꺼져 있던 기기가 켜질 때 지난 알림을 받지 않게 한다.
  expires_at     timestamptz not null default (now() + interval '1 day')
);
alter table public.push_outbox add column if not exists expires_at timestamptz not null default (now() + interval '1 day');
create index if not exists push_outbox_due_idx   on public.push_outbox (not_before, id) where status = 'pending';
create index if not exists push_outbox_batch_idx on public.push_outbox (batch_id, user_id) where batch_id is not null;
create index if not exists push_outbox_created_idx on public.push_outbox (created_at);
alter table public.push_outbox enable row level security;

-- 우편 발송·예약에 "푸시도 함께" 표시
alter table public.mail_batches   add column if not exists push         boolean not null default false;
alter table public.mail_batches   add column if not exists push_is_ad   boolean not null default false;
alter table public.mail_schedules add column if not exists push         boolean not null default false;
alter table public.mail_schedules add column if not exists push_is_ad   boolean not null default false;

-- ---------------------------------------------------------------------------
-- 엣지 함수 깨우기. 보낼 줄이 있을 때만 부른다.
--   p_strict: cron 은 주소가 없으면 실패로 끝내 "자동 작업" 화면에 보이게 한다. 친구 요청 같은 플레이어 요청 안에서
--             부를 때는 절대 실패하지 않는다 — 푸시 설정 문제로 친구 요청이 막히면 안 된다(남은 줄은 cron 이 보낸다).
-- ---------------------------------------------------------------------------
create or replace function public.ts_push_kick(p_strict boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  if v_url is null or btrim(v_url) = '' then
    if p_strict then raise exception 'project_url_missing'; end if;
    return;
  end if;
  if not exists (select 1 from public.push_outbox where status = 'pending' and not_before <= now()) then
    return;
  end if;
  -- 함수 쪽은 대기열만 처리하므로 인증 없이 부른다(verify_jwt 끔).
  perform net.http_post(
    url                  := rtrim(btrim(v_url), '/') || '/functions/v1/push-send',
    body                 := '{}'::jsonb,
    headers              := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 60000);
exception
  when others then
    if p_strict then raise; end if;
end;
$$;
comment on function public.ts_push_kick(boolean) is '푸시 보내는 엣지 함수(push-send)를 부른다(보낼 줄이 있을 때만). cron 은 p_strict.';
revoke all on function public.ts_push_kick(boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 대기열에 넣기. 기기가 없거나, 받는 사람이 알림 전체 또는 그 상황을 껐으면 넣지 않는다.
-- 광고 동의·야간은 보낼 때 본다(ts_push_claim) — 밤에 넣은 광고는 아침에 보내야 해서.
-- p_expires_at: 이 뒤로는 보내지 않는다(없으면 하루). 로비 초대는 방이 닫히는 시각을 넘긴다.
-- ---------------------------------------------------------------------------
drop function if exists public.ts_push_enqueue(text[], text, jsonb, jsonb, jsonb, boolean, uuid);
create or replace function public.ts_push_enqueue(
  p_user_ids       text[],
  p_trigger        text,
  p_vars           jsonb       default '{}'::jsonb,
  p_vars_localized jsonb       default '{}'::jsonb,
  p_data           jsonb       default '{}'::jsonb,
  p_is_ad          boolean     default false,
  p_batch_id       uuid        default null,
  p_expires_at     timestamptz default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  if p_user_ids is null or cardinality(p_user_ids) = 0 then return 0; end if;
  if not exists (select 1 from public.push_triggers where code = p_trigger) then return 0; end if;

  if p_expires_at is not null and p_expires_at <= now() then return 0; end if;

  insert into public.push_outbox (user_id, trigger_code, vars, vars_localized, data, is_ad, batch_id, expires_at)
  select u, p_trigger, coalesce(p_vars, '{}'::jsonb), coalesce(p_vars_localized, '{}'::jsonb),
         coalesce(p_data, '{}'::jsonb) || jsonb_build_object('type', p_trigger), coalesce(p_is_ad, false), p_batch_id,
         coalesce(p_expires_at, now() + interval '1 day')
  from (select distinct unnest(p_user_ids) as u) t
  where u is not null
    and exists (select 1 from public.push_devices d where d.user_id = t.u)
    and not exists (select 1 from public.push_preferences pp
                     where pp.user_id = t.u and (not pp.enabled or (to_jsonb(pp) ->> p_trigger)::boolean is false));
  get diagnostics v_n = row_count;

  if v_n > 0 then perform public.ts_push_kick(false); end if;
  return v_n;
end;
$$;
comment on function public.ts_push_enqueue(text[], text, jsonb, jsonb, jsonb, boolean, uuid, timestamptz) is
  '푸시 대기열에 받는 사람마다 한 줄씩 넣는다. 기기 없는 사람·알림이나 그 상황을 끈 사람은 뺀다. 넣었으면 엣지 함수를 깨운다.';
revoke all on function public.ts_push_enqueue(text[], text, jsonb, jsonb, jsonb, boolean, uuid, timestamptz) from public, anon, authenticated;

-- 우편 발송 단위의 정해진 사람들에게 우편 알림을 넣는다(문구 값은 그 발송의 제목). 아래 두 곳이 쓴다.
-- 보낼 기한은 우편 만료와 하루 중 이른 쪽 — 밤에 미뤄 둔 광고 알림이 우편이 없어진 뒤에 가지 않게.
create or replace function public.ts_push_enqueue_mail_users(p_batch_id uuid, p_is_ad boolean, p_users text[])
returns int
language sql
security definer
set search_path = public
as $$
  select coalesce((
    select public.ts_push_enqueue(p_users, 'mail',
             jsonb_build_object('title', b.title),
             coalesce((select jsonb_object_agg(k, jsonb_build_object('title', v->>'title'))
                         from jsonb_each(coalesce(b.localized, '{}'::jsonb)) as l(k, v)
                        where nullif(btrim(v->>'title'), '') is not null), '{}'::jsonb),
             jsonb_build_object('batch_id', b.id, 'category', b.category),
             coalesce(p_is_ad, false), b.id, least(b.expires_at, now() + interval '1 day'))
    from public.mail_batches b where b.id = p_batch_id), 0);
$$;
revoke all on function public.ts_push_enqueue_mail_users(uuid, boolean, text[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 우편 발송 단위에 푸시 붙이기 — 운영 콘솔이 ts_admin_send_mail 다음에, 예약 러너가 발송 직후 부른다.
-- 그때 우편을 받은 사람에게만 넣는다(한 발송에 한 번). "나중에 들어온 플레이어도 받기" 우편을 늦게 받은 사람은
-- 아래 mails 트리거가 그 사람만 넣는다 — 여기서 발송 전체를 다시 훑으면 나중에 기기를 등록한 사람이 옛 우편 알림을 받는다.
-- 절대 실패하지 않는다 — 푸시 때문에 우편 발송이 되돌려지면 안 된다. 넣은 수(못 넣었으면 -1)를 돌려준다.
-- ---------------------------------------------------------------------------
create or replace function public.ts_push_enqueue_mail_batch(p_batch_id uuid, p_is_ad boolean default false)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_users text[];
begin
  update public.mail_batches set push = true, push_is_ad = coalesce(p_is_ad, false)
   where id = p_batch_id and not push;
  if not found then return 0; end if;

  select array_agg(distinct m.user_id) into v_users from public.mails m where m.batch_id = p_batch_id;
  return public.ts_push_enqueue_mail_users(p_batch_id, p_is_ad, v_users);
exception
  when others then
    raise warning '[ts_push_enqueue_mail_batch] %: %', p_batch_id, sqlerrm;
    return -1;
end;
$$;
comment on function public.ts_push_enqueue_mail_batch(uuid, boolean) is
  '우편 발송 단위에 푸시를 붙이고 지금 받은 사람에게 넣는다(발송마다 한 번). 실패해도 예외를 내지 않고 -1.';
revoke all on function public.ts_push_enqueue_mail_batch(uuid, boolean) from public, anon, authenticated;

-- 늦게 받은 사람("나중에 들어온 플레이어도 받기") — 그 발송에 푸시가 붙어 있으면 이번에 우편이 생긴 사람만 넣는다.
-- 한 번에 여러 줄을 넣는 배달 크론을 위해 줄마다가 아니라 묶음째 본다. 한 사람이 한 발송의 우편을 두 번 받지 않으므로
-- 대기열과 대조하지 않는다 — 대조하면 30일 정리로 줄이 지워진 뒤 판단이 바뀐다.
create or replace function public.ts_push_on_mails_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  b record;
begin
  for b in
    select mb.id, mb.push_is_ad, array_agg(distinct n.user_id) as users
    from new_rows n
    join public.mail_batches mb on mb.id = n.batch_id and mb.push
    group by mb.id, mb.push_is_ad
  loop
    perform public.ts_push_enqueue_mail_users(b.id, b.push_is_ad, b.users);
  end loop;
  return null;
exception
  when others then
    raise warning '[ts_push_on_mails_insert] %', sqlerrm;
    return null;
end;
$$;
revoke all on function public.ts_push_on_mails_insert() from public, anon, authenticated;
drop trigger if exists trg_push_on_mails_insert on public.mails;
create trigger trg_push_on_mails_insert
  after insert on public.mails
  referencing new table as new_rows
  for each statement execute function public.ts_push_on_mails_insert();

-- 고객센터 답변 — 운영자가 답하면 그 문의의 플레이어에게.
create or replace function public.ts_push_on_support_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user text;
begin
  if new.sender <> 'admin' then return null; end if;
  select user_id into v_user from public.support_tickets where id = new.ticket_id;
  perform public.ts_push_enqueue(array[v_user], 'support_reply', '{}'::jsonb, '{}'::jsonb,
                                 jsonb_build_object('ticket_id', new.ticket_id));
  return null;
exception
  when others then
    raise warning '[ts_push_on_support_message] %', sqlerrm;
    return null;
end;
$$;
revoke all on function public.ts_push_on_support_message() from public, anon, authenticated;
drop trigger if exists trg_push_on_support_message on public.support_messages;
create trigger trg_push_on_support_message
  after insert on public.support_messages
  for each row execute function public.ts_push_on_support_message();

-- 플레이어끼리 보내는 알림(친구 요청·로비 초대)의 도배 막기. 요청을 취소하고 다시 보내면 줄이 새로 생겨,
-- 막지 않으면 한 사람에게 몇 초마다 알림을 보낼 수 있다. 같은 사람이 10분 안에 또 보낸 것과, 받는 사람에게
-- 같은 종류가 한 시간에 20개를 넘은 것은 넣지 않는다(요청·초대 자체는 그대로 된다).
create or replace function public.ts_push_peer_flooded(p_user text, p_trigger text, p_from uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
           select 1 from public.push_outbox o
            where o.user_id = p_user and o.trigger_code = p_trigger
              and o.created_at > now() - interval '10 minutes'
              and o.data->>'from' = p_from::text)
      or (select count(*) from public.push_outbox o
           where o.user_id = p_user and o.trigger_code = p_trigger
             and o.created_at > now() - interval '1 hour') >= 20
$$;
revoke all on function public.ts_push_peer_flooded(text, text, uuid) from public, anon, authenticated;

-- 친구 요청 — 새 요청을 받은 사람에게. 상호 요청으로 바로 친구가 되는 경우는 새 줄이 생기지 않아 보내지 않는다.
create or replace function public.ts_push_on_friend_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user text;
  v_name text;
begin
  if new.status <> 'pending' then return null; end if;
  select user_id into v_user from public.user_profiles where account_id = new.addressee_account_id;
  if public.ts_push_peer_flooded(v_user, 'friend_request', new.requester_account_id) then return null; end if;
  select display_name into v_name from public.display_names where account_id = new.requester_account_id;
  perform public.ts_push_enqueue(array[v_user], 'friend_request',
                                 jsonb_build_object('name', coalesce(v_name, '')), '{}'::jsonb,
                                 jsonb_build_object('request_id', new.id, 'from', new.requester_account_id));
  return null;
exception
  when others then
    raise warning '[ts_push_on_friend_request] %', sqlerrm;
    return null;
end;
$$;
revoke all on function public.ts_push_on_friend_request() from public, anon, authenticated;
drop trigger if exists trg_push_on_friend_request on public.friend_requests;
create trigger trg_push_on_friend_request
  after insert on public.friend_requests
  for each row execute function public.ts_push_on_friend_request();

-- 로비 초대 — 초대받은 사람에게. 지금 초대 함수는 이미 있는 참가자를 건드리지 않아(거절한 사람 재초대 불가) 새 줄만 온다.
-- 상태가 invited 로 바뀌는 경우도 받아 두는 것은 나중에 재초대를 열 때 알림이 빠지지 않게 하려는 것이다.
create or replace function public.ts_push_on_lobby_invite()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  text;
  v_name  text;
  v_lobby text;
  v_host  uuid;
  v_until timestamptz;
begin
  if new.status <> 'invited' then return null; end if;
  if tg_op = 'UPDATE' and old.status = 'invited' then return null; end if;
  select host_account_id, name, expires_at into v_host, v_lobby, v_until from public.match_lobbies where id = new.lobby_id;
  if v_host = new.account_id then return null; end if;
  select user_id into v_user from public.user_profiles where account_id = new.account_id;
  if public.ts_push_peer_flooded(v_user, 'lobby_invite', v_host) then return null; end if;
  select display_name into v_name from public.display_names where account_id = v_host;
  -- 방이 닫힌 뒤에 도착하는 초대 알림은 소용이 없다.
  perform public.ts_push_enqueue(array[v_user], 'lobby_invite',
                                 jsonb_build_object('name', coalesce(v_name, ''), 'lobby', coalesce(v_lobby, '')), '{}'::jsonb,
                                 jsonb_build_object('lobby_id', new.lobby_id, 'from', v_host), false, null, v_until);
  return null;
exception
  when others then
    raise warning '[ts_push_on_lobby_invite] %', sqlerrm;
    return null;
end;
$$;
revoke all on function public.ts_push_on_lobby_invite() from public, anon, authenticated;
drop trigger if exists trg_push_on_lobby_invite on public.match_lobby_members;
create trigger trg_push_on_lobby_invite
  after insert or update of status on public.match_lobby_members
  for each row execute function public.ts_push_on_lobby_invite();

-- 계정이 지워지면(프로필의 account_id 가 비워진다) 수신 설정도 지운다. 기기는 account_id 로 함께 지워진다.
-- 같은 구글·애플 계정으로 다시 가입하면 user_id 가 같아서, 남겨 두면 옛 광고 수신 동의가 되살아난다.
create or replace function public.ts_push_on_account_deleted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.user_profiles where user_id = old.user_id and account_id is not null) then
    delete from public.push_preferences where user_id = old.user_id;
  end if;
  return null;
exception
  -- 계정 삭제 안에서 돈다 — 푸시 정리가 실패해도 탈퇴 삭제는 막지 않는다.
  when others then
    raise warning '[ts_push_on_account_deleted] %', sqlerrm;
    return null;
end;
$$;
revoke all on function public.ts_push_on_account_deleted() from public, anon, authenticated;
drop trigger if exists trg_push_on_account_deleted on public.user_profiles;
create trigger trg_push_on_account_deleted
  after update on public.user_profiles
  for each row when (old.account_id is not null and new.account_id is null)
  execute function public.ts_push_on_account_deleted();

-- ---------------------------------------------------------------------------
-- 플레이어(SDK) — 기기 등록·해제, 수신 설정
-- ---------------------------------------------------------------------------
create or replace function public.ts_push_register(
  p_token       text,
  p_platform    text,
  p_language    text default null,
  p_app_version text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_user text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_token is null or char_length(btrim(p_token)) < 16 or char_length(p_token) > 4096 then
    raise exception 'push_token_invalid';
  end if;
  if p_platform is null or p_platform not in ('android', 'ios') then raise exception 'push_token_invalid: platform %', p_platform; end if;
  select user_id into v_user from public.user_profiles where account_id = v_uid;
  if v_user is null then raise exception 'profile_not_found'; end if;

  -- 같은 기기를 다른 계정이 쓰게 되면(로그아웃 없이 계정 전환) 토큰의 주인을 바꾼다 — 앞 계정의 알림이 가지 않게.
  insert into public.push_devices (token, account_id, user_id, platform, language, app_version)
  values (btrim(p_token), v_uid, v_user, p_platform, left(nullif(btrim(p_language), ''), 10), left(nullif(btrim(p_app_version), ''), 40))
  on conflict (token) do update
    set account_id  = excluded.account_id,
        user_id     = excluded.user_id,
        platform    = excluded.platform,
        language    = excluded.language,
        app_version = excluded.app_version,
        apns_sandbox = case when push_devices.account_id = excluded.account_id then push_devices.apns_sandbox else false end,
        last_error  = null,
        updated_at  = now();

  -- 한 계정에 기기 10대까지. 오래 안 쓴 것부터 뺀다 — 재설치마다 토큰이 바뀌어 죽은 토큰이 쌓인다.
  delete from public.push_devices
  where account_id = v_uid
    and token not in (select token from public.push_devices where account_id = v_uid order by updated_at desc limit 10);
end;
$$;
comment on function public.ts_push_register(text, text, text, text) is '내 기기의 푸시 토큰 등록(갱신). 기기 언어로 문구를 고른다.';

create or replace function public.ts_push_unregister(p_token text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.push_devices where token = btrim(p_token) and account_id = auth.uid();
$$;
comment on function public.ts_push_unregister(text) is '내 기기의 푸시 토큰 해제(로그아웃 때).';

create or replace function public.ts_push_preferences_row(p_user text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'enabled',          coalesce(pp.enabled, true),
    'mail',             coalesce(pp.mail, true),
    'support_reply',    coalesce(pp.support_reply, true),
    'friend_request',   coalesce(pp.friend_request, true),
    'lobby_invite',     coalesce(pp.lobby_invite, true),
    'ad_consent',       coalesce(pp.ad_consent, false),
    'ad_consent_at',    pp.ad_consent_at,
    'night_consent',    coalesce(pp.night_consent, false),
    'night_consent_at', pp.night_consent_at)
  from (select 1) one
  left join public.push_preferences pp on pp.user_id = p_user;
$$;
revoke all on function public.ts_push_preferences_row(text) from public, anon, authenticated;

create or replace function public.ts_push_preferences_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user text;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select user_id into v_user from public.user_profiles where account_id = auth.uid();
  if v_user is null then raise exception 'profile_not_found'; end if;
  return public.ts_push_preferences_row(v_user);
end;
$$;
comment on function public.ts_push_preferences_get() is '내 푸시 수신 설정(알림·상황별·광고 동의·야간 동의와 그 시각).';

-- null 인 인자는 바꾸지 않는다. 동의 시각은 그 값을 넘길 때마다 새로 적는다 — 같은 값으로 다시 동의해도(주기적인
-- 수신 동의 재확인) 그 시각이 남아야 해서다. 넘기지 않은 값은 바뀔 때(광고 철회로 야간도 철회될 때)만 적는다.
-- 야간 동의는 광고 동의가 있을 때만 의미가 있다 — 광고 동의를 철회하면 야간 동의도 함께 철회하고,
-- 광고 미동의 상태에서 야간만 켜려 하면 push_night_requires_ad_consent 로 거절한다(조용히 꺼 두면 게임이 모른다).
drop function if exists public.ts_push_preferences_set(boolean, boolean, boolean);
create or replace function public.ts_push_preferences_set(
  p_enabled        boolean default null,
  p_ad_consent     boolean default null,
  p_night_consent  boolean default null,
  p_mail           boolean default null,
  p_support_reply  boolean default null,
  p_friend_request boolean default null,
  p_lobby_invite   boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  text;
  v_old   public.push_preferences%rowtype;
  v_ad    boolean;
  v_night boolean;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select user_id into v_user from public.user_profiles where account_id = auth.uid();
  if v_user is null then raise exception 'profile_not_found'; end if;

  select * into v_old from public.push_preferences where user_id = v_user for update;
  v_ad    := coalesce(p_ad_consent, v_old.ad_consent, false);
  if p_night_consent and not v_ad then raise exception 'push_night_requires_ad_consent'; end if;
  v_night := coalesce(p_night_consent, v_old.night_consent, false) and v_ad;

  insert into public.push_preferences as pp
    (user_id, enabled, mail, support_reply, friend_request, lobby_invite, ad_consent, ad_consent_at, night_consent, night_consent_at)
  values (v_user, coalesce(p_enabled, true),
          coalesce(p_mail, true), coalesce(p_support_reply, true), coalesce(p_friend_request, true), coalesce(p_lobby_invite, true),
          -- 처음 적는 행: 그 값을 이번에 정했을 때만 시각을 남긴다 — 알림만 끈 사람에게 "광고 철회 시각"이 생기지 않게.
          v_ad, case when p_ad_consent is not null then now() end,
          -- 야간은 이번에 정했을 때만 — 광고 거부로 처음 적는 행에 켠 적 없는 야간의 철회 시각이 생기지 않게.
          v_night, case when p_night_consent is not null then now() end)
  on conflict (user_id) do update
    set enabled          = coalesce(p_enabled, pp.enabled),
        mail             = coalesce(p_mail, pp.mail),
        support_reply    = coalesce(p_support_reply, pp.support_reply),
        friend_request   = coalesce(p_friend_request, pp.friend_request),
        lobby_invite     = coalesce(p_lobby_invite, pp.lobby_invite),
        ad_consent       = v_ad,
        ad_consent_at    = case when p_ad_consent is not null or pp.ad_consent is distinct from v_ad then now() else pp.ad_consent_at end,
        night_consent    = v_night,
        night_consent_at = case when p_night_consent is not null or pp.night_consent is distinct from v_night then now() else pp.night_consent_at end,
        updated_at       = now();

  return public.ts_push_preferences_row(v_user);
end;
$$;
comment on function public.ts_push_preferences_set(boolean, boolean, boolean, boolean, boolean, boolean, boolean) is
  '내 푸시 수신 설정 변경. null 은 그대로. 광고 동의를 철회하면 야간 동의도 철회된다.';

-- ---------------------------------------------------------------------------
-- 보내는 엣지 함수(push-send) 전용 — service_role
-- ---------------------------------------------------------------------------

-- 지금이 게임 시간대의 밤(21~8시)인지, 그리고 그 밤이 끝나는 아침 8시.
create or replace function public.ts_push_night_end(p_at timestamptz default now())
returns timestamptz
language sql
stable
set search_path = public
as $$
  select case
    when extract(hour from (p_at at time zone public.ts_game_time_zone())) >= 21
      then ((date_trunc('day', p_at at time zone public.ts_game_time_zone()) + interval '1 day 8 hours') at time zone public.ts_game_time_zone())
    when extract(hour from (p_at at time zone public.ts_game_time_zone())) < 8
      then ((date_trunc('day', p_at at time zone public.ts_game_time_zone()) + interval '8 hours') at time zone public.ts_game_time_zone())
  end;
$$;
comment on function public.ts_push_night_end(timestamptz) is '게임 시간대로 밤(21~8시)이면 그 밤이 끝나는 시각, 아니면 null.';
revoke all on function public.ts_push_night_end(timestamptz) from public, anon, authenticated;

-- 보낼 줄을 가져간다. 그 전에 정리한다: 오래 걸린 줄 되돌리기 · 광고 미동의·알림 끔·기기 없음 건너뛰기 · 밤 광고 미루기.
-- 돌려주는 것: 문구(상황별·광고 표시)와 줄마다 받는 사람의 기기 목록.
create or replace function public.ts_push_claim(p_limit int default 200)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_night_end timestamptz := public.ts_push_night_end(now());
  v_ids       bigint[];
begin
  -- 보내는 중에 함수가 죽은 줄 — 10분 지나면 다시 보낸다(세 번까지).
  update public.push_outbox
     set status = case when attempts >= 3 then 'failed' else 'pending' end,
         result = case when attempts >= 3 then '보내는 중 멈춤(3회)' else result end,
         done_at = case when attempts >= 3 then now() end
   where status = 'sending' and claimed_at < now() - interval '10 minutes';

  update public.push_outbox o
     set status = 'skipped', result = '보낼 기한 지남', done_at = now()
   where o.status = 'pending' and o.expires_at <= now();

  update public.push_outbox o
     set status = 'skipped', result = '알림 끔', done_at = now()
   where o.status = 'pending' and o.not_before <= now()
     and exists (select 1 from public.push_preferences pp where pp.user_id = o.user_id and not pp.enabled);

  update public.push_outbox o
     set status = 'skipped', result = '광고 수신 미동의', done_at = now()
   where o.status = 'pending' and o.is_ad and o.not_before <= now()
     and not exists (select 1 from public.push_preferences pp where pp.user_id = o.user_id and pp.ad_consent);

  -- 넣은 뒤(밤에 미뤄 둔 사이 등) 플레이어가 그 상황을 끈 경우.
  update public.push_outbox o
     set status = 'skipped', result = '플레이어가 이 알림 끔', done_at = now()
   where o.status = 'pending' and o.not_before <= now()
     and exists (select 1 from public.push_preferences pp
                  where pp.user_id = o.user_id and (to_jsonb(pp) ->> o.trigger_code)::boolean is false);

  update public.push_outbox o
     set status = 'skipped', result = '등록된 기기 없음', done_at = now()
   where o.status = 'pending' and o.not_before <= now()
     and not exists (select 1 from public.push_devices d where d.user_id = o.user_id);

  if v_night_end is not null then
    update public.push_outbox o
       set not_before = v_night_end
     where o.status = 'pending' and o.is_ad and o.not_before <= now()
       and not exists (select 1 from public.push_preferences pp where pp.user_id = o.user_id and pp.night_consent);
  end if;

  with picked as (
    select id from public.push_outbox
     where status = 'pending' and not_before <= now()
     order by id
     limit greatest(1, least(coalesce(p_limit, 200), 1000))
     for update skip locked
  ), upd as (
    update public.push_outbox o
       set status = 'sending', attempts = o.attempts + 1, claimed_at = now()
      from picked where o.id = picked.id
    returning o.id
  )
  select array_agg(id) into v_ids from upd;

  return jsonb_build_object(
    'default_language', public.ts_game_default_language(),
    'triggers', (select coalesce(jsonb_object_agg(code, jsonb_build_object('title', title, 'body', body, 'localized', localized)), '{}'::jsonb)
                   from public.push_triggers),
    'ad', (select jsonb_build_object('title_prefix', title_prefix, 'footer', footer, 'localized', localized)
             from public.push_ad_settings where id = 1),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'trigger', o.trigger_code, 'vars', o.vars, 'vars_localized', o.vars_localized,
               'data', o.data, 'is_ad', o.is_ad, 'expires_at', o.expires_at,
               'devices', (select coalesce(jsonb_agg(jsonb_build_object(
                                'token', d.token, 'platform', d.platform, 'language', d.language, 'apns_sandbox', d.apns_sandbox)), '[]'::jsonb)
                             from public.push_devices d where d.user_id = o.user_id))
             order by o.id)
        from public.push_outbox o where o.id = any (v_ids)), '[]'::jsonb));
end;
$$;
comment on function public.ts_push_claim(int) is '푸시 보낼 줄을 가져간다(정리 후). push-send 엣지 함수 전용.';
revoke all on function public.ts_push_claim(int) from public, anon, authenticated;

-- 보낸 결과. p_items: [{id, status: sent|failed|retry, result}] · p_devices: [{token, action: delete|sandbox|sent|failed|retry, error}]
-- retry 는 구글·애플이 잠시 바빴던 줄 — 2·4분 뒤 다시 보내고, 세 번째도 안 되면 실패로 끝낸다.
create or replace function public.ts_push_report(p_items jsonb, p_devices jsonb default '[]'::jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.push_outbox o
     set status = case when i->>'status' = 'retry' then case when o.attempts >= 3 then 'failed' else 'pending' end
                       when i->>'status' in ('sent', 'failed', 'skipped') then i->>'status'
                       else 'failed' end,
         result = left(i->>'result', 300),
         not_before = case when i->>'status' = 'retry' and o.attempts < 3
                           then now() + make_interval(mins => 2 * o.attempts) else o.not_before end,
         done_at = case when i->>'status' = 'retry' and o.attempts < 3 then null else now() end
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as i
   where o.id = (i->>'id')::bigint and o.status = 'sending';

  -- 없어진 앱·지운 앱의 토큰은 지운다 — 남겨 두면 매번 실패하며 보내는 시간만 먹는다.
  delete from public.push_devices d
   using jsonb_array_elements(coalesce(p_devices, '[]'::jsonb)) as x
   where d.token = x->>'token' and x->>'action' = 'delete';

  update public.push_devices d
     set apns_sandbox = case when x->>'action' = 'sandbox' then true else d.apns_sandbox end,
         last_sent_at = case when x->>'action' in ('sent', 'sandbox') then now() else d.last_sent_at end,
         last_error   = left(x->>'error', 300)
    from jsonb_array_elements(coalesce(p_devices, '[]'::jsonb)) as x
   where d.token = x->>'token' and x->>'action' <> 'delete';
end;
$$;
comment on function public.ts_push_report(jsonb, jsonb) is '푸시 보낸 결과를 남긴다(죽은 토큰 정리 포함). push-send 엣지 함수 전용.';
revoke all on function public.ts_push_report(jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 운영 콘솔 — service_role
-- ---------------------------------------------------------------------------
create or replace function public.ts_admin_push_settings()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'triggers', (select coalesce(jsonb_agg(jsonb_build_object(
                    'code', t.code, 'title', t.title, 'body', t.body, 'localized', t.localized,
                    'updated_at', t.updated_at, 'updated_by', t.updated_by,
                    -- 이 알림을 끈 플레이어(알림 전체를 끈 사람 포함)
                    'off_count', (select count(*) from public.push_preferences pp
                                   where not pp.enabled or (to_jsonb(pp) ->> t.code)::boolean is false))
                    order by array_position(array['mail', 'support_reply', 'friend_request', 'lobby_invite'], t.code)), '[]'::jsonb)
                   from public.push_triggers t),
    'ad', (select jsonb_build_object('title_prefix', title_prefix, 'footer', footer, 'localized', localized,
                                     'updated_at', updated_at, 'updated_by', updated_by)
             from public.push_ad_settings where id = 1),
    'devices', jsonb_build_object(
      'android', (select count(*) from public.push_devices where platform = 'android'),
      'ios',     (select count(*) from public.push_devices where platform = 'ios'),
      'ad_consent', (select count(*) from public.push_preferences where ad_consent)));
$$;
comment on function public.ts_admin_push_settings() is '푸시 상황별 문구·끈 플레이어 수·광고 표시·등록 기기 수. 운영 콘솔 전용.';

drop function if exists public.ts_admin_push_trigger_update(text, boolean, text, text, jsonb, text);
create or replace function public.ts_admin_push_trigger_update(
  p_code      text,
  p_title     text,
  p_body      text,
  p_localized jsonb,
  p_by        text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_localized is not null and jsonb_typeof(p_localized) <> 'object' then raise exception 'push_localized_invalid'; end if;
  update public.push_triggers
     set title      = coalesce(btrim(p_title), title),
         body       = coalesce(btrim(p_body), body),
         localized  = coalesce(p_localized, localized),
         updated_at = now(),
         updated_by = p_by
   where code = p_code;
  if not found then raise exception 'push_trigger_not_found'; end if;
end;
$$;
comment on function public.ts_admin_push_trigger_update(text, text, text, jsonb, text) is
  '푸시 상황별 문구 수정. null 은 그대로. 운영 콘솔 전용.';

create or replace function public.ts_admin_push_ad_settings_update(p_title_prefix text, p_footer text, p_localized jsonb, p_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_localized is not null and jsonb_typeof(p_localized) <> 'object' then raise exception 'push_localized_invalid'; end if;
  update public.push_ad_settings
     set title_prefix = coalesce(btrim(p_title_prefix), title_prefix),
         footer       = coalesce(btrim(p_footer), footer),
         localized    = coalesce(p_localized, localized),
         updated_at   = now(),
         updated_by   = p_by
   where id = 1;
end;
$$;
comment on function public.ts_admin_push_ad_settings_update(text, text, jsonb, text) is '광고성 푸시 표시 수정. 운영 콘솔 전용.';

-- 최근 N일 상황별·결과별 수와 최근 실패·건너뜀 몇 줄. 날짜는 게임 시간대.
create or replace function public.ts_admin_push_stats(p_days int default 7)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with recent as (
    select * from public.push_outbox
     where created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)))
  )
  select jsonb_build_object(
    'by_trigger', (select coalesce(jsonb_agg(jsonb_build_object('trigger', trigger_code, 'status', status, 'count', n)), '[]'::jsonb)
                     from (select trigger_code, status, count(*) n from recent group by 1, 2) s),
    'pending', (select count(*) from public.push_outbox where status in ('pending', 'sending')),
    'recent_problems', (select coalesce(jsonb_agg(jsonb_build_object(
                           'id', id, 'trigger', trigger_code, 'status', status, 'result', result, 'created_at', created_at)
                           order by id desc), '[]'::jsonb)
                          from (select * from recent where status in ('failed', 'skipped') order by id desc limit 50) p));
$$;
comment on function public.ts_admin_push_stats(int) is '최근 푸시 결과 집계와 최근 실패·건너뜀. 운영 콘솔 전용.';

-- 예약 우편의 "푸시도 함께" — 예약 만들기 다음에 운영 콘솔이 부른다.
create or replace function public.ts_admin_mail_schedule_set_push(p_id uuid, p_push boolean, p_is_ad boolean)
returns void
language sql
security definer
set search_path = public
as $$
  update public.mail_schedules
     set push = coalesce(p_push, false), push_is_ad = coalesce(p_push, false) and coalesce(p_is_ad, false)
   where id = p_id;
$$;
comment on function public.ts_admin_mail_schedule_set_push(uuid, boolean, boolean) is '예약 우편에 푸시를 붙인다. 운영 콘솔 전용.';

-- 정리 — 끝난 줄은 30일 뒤 지운다(콘솔 집계는 최근 30일까지).
create or replace function public.ts_push_outbox_cleanup()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  delete from public.push_outbox where status in ('sent', 'skipped', 'failed') and created_at < now() - interval '30 days';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.ts_push_outbox_cleanup() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('push-send', 'push-outbox-cleanup');
    perform cron.schedule('push-send', '* * * * *', 'select public.ts_push_kick(true)');
    perform cron.schedule('push-outbox-cleanup', '50 3 * * *', 'select public.ts_push_outbox_cleanup()');
  end if;
end;
$$;

revoke all on function public.ts_push_register(text, text, text, text)                 from public, anon, authenticated;
revoke all on function public.ts_push_unregister(text)                                 from public, anon, authenticated;
revoke all on function public.ts_push_preferences_get()                                from public, anon, authenticated;
revoke all on function public.ts_push_preferences_set(boolean, boolean, boolean, boolean, boolean, boolean, boolean)       from public, anon, authenticated;
revoke all on function public.ts_admin_push_settings()                                 from public, anon, authenticated;
revoke all on function public.ts_admin_push_trigger_update(text, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.ts_admin_push_ad_settings_update(text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.ts_admin_push_stats(int)                                 from public, anon, authenticated;
revoke all on function public.ts_admin_mail_schedule_set_push(uuid, boolean, boolean)  from public, anon, authenticated;

grant execute on function public.ts_push_register(text, text, text, text)              to authenticated;
grant execute on function public.ts_push_unregister(text)                              to authenticated;
grant execute on function public.ts_push_preferences_get()                             to authenticated;
grant execute on function public.ts_push_preferences_set(boolean, boolean, boolean, boolean, boolean, boolean, boolean)    to authenticated;
grant execute on function public.ts_push_claim(int)                                    to service_role;
grant execute on function public.ts_push_report(jsonb, jsonb)                          to service_role;
grant execute on function public.ts_push_enqueue_mail_batch(uuid, boolean)             to service_role;
grant execute on function public.ts_admin_push_settings()                              to service_role;
grant execute on function public.ts_admin_push_trigger_update(text, text, text, jsonb, text) to service_role;
grant execute on function public.ts_admin_push_ad_settings_update(text, text, jsonb, text) to service_role;
grant execute on function public.ts_admin_push_stats(int)                              to service_role;
grant execute on function public.ts_admin_mail_schedule_set_push(uuid, boolean, boolean) to service_role;

notify pgrst, 'reload schema';


-- #############################################################################
-- 24. 클라이언트 권한 최소화
-- #############################################################################

-- 클라이언트 롤(anon·authenticated)의 테이블·함수 권한을 실제로 필요한 범위까지 좁힙니다.
--
-- Supabase 기본 권한은 public 스키마의 모든 테이블에 ALL(TRUNCATE 포함), 모든 함수에 EXECUTE 를
-- anon·authenticated 까지 부여합니다. 테이블은 RLS 가 막아 주지만 TRUNCATE 는 RLS 를 우회하고,
-- 함수는 RLS 와 무관하므로 SECURITY DEFINER 관리 함수가 그대로 노출됩니다.
--
-- [주의] `revoke ... from public` 만으로는 부족합니다. PUBLIC 유사롤만 회수될 뿐,
--        기본 권한이 anon·authenticated 에 직접 부여한 권한은 남습니다.
--        반드시 `from public, anon, authenticated` 로 회수해야 합니다.
--
-- =============================================================================
-- 클라이언트 권한 최소화
-- 선행: 01~14 (모든 테이블·함수가 만들어진 뒤 마지막에 실행)
--
-- 재실행 안전합니다. 기본 권한 차단이 함께 적용되므로 이후 테이블·함수를 추가해도
-- 다시 실행할 필요는 없습니다. 새로 추가하는 객체는 권한이 없는 상태로 생성되며,
-- 클라이언트 접근이 필요하면 해당 객체의 SQL 파일에서 명시적으로 grant 하세요.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. 앞으로 만들어지는 객체에 클라이언트 권한이 자동 부여되지 않게 한다
-- ---------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. 테이블 — 전부 회수 후 RLS 정책이 실제로 쓰는 것만 되돌려 준다
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;

-- 로그인 전에도 읽어야 하는 테이블
grant select on table public.game_servers  to anon, authenticated;
grant select on table public.remote_config to anon, authenticated;

-- 로그인 사용자 읽기 전용 — 쓰기는 전부 SECURITY DEFINER RPC 경유
grant select on table public.game_items          to authenticated;
grant select on table public.mails               to authenticated;
grant select on table public.purchases           to authenticated;
grant select on table public.ts_protected_fields to authenticated;

-- leaderboard_scores 는 클라이언트 grant 없음 — 접근은 전부 SECURITY DEFINER RPC(ts_leaderboard_*)를 통한다.
-- (생성기도 ts_leaderboard_columns_meta RPC 로 컬럼을 읽으므로 OpenAPI 노출이 필요 없다.)

-- 본인 행 읽기·쓰기 — RLS 정책이 account_id = auth.uid() 로 제한
grant select, insert, update         on table public.display_names to authenticated;
grant select, insert, update, delete on table public.user_sessions to authenticated;
grant select, insert, update, delete on table public.user_data     to authenticated;

-- 프로필 — 읽기만, 칸 단위(2절과 같은 칸). 쓰기는 전부 SECURITY DEFINER 함수가 한다.
grant select (id, user_id, account_id, server_id, withdrawn_at) on table public.user_profiles to authenticated;

-- 클라이언트 권한을 남기지 않는 테이블(정책 0개 = RLS 가 이미 전면 차단):
--   account_closures, apple_auth_tokens, anonymous_recovery_tokens, mail_batches, mail_categories,
--   mail_schedules, user_ban_messages, user_data_logs,
--   match_reward_configs, match_results, friend_requests, friend_settings,
--   match_lobbies, match_lobby_members, match_lobby_settings

-- ---------------------------------------------------------------------------
-- 3. 함수 — 전부 회수 후 SDK 가 실제로 호출하는 RPC 만 되돌려 준다
--    트리거 함수도 회수한다 — 트리거가 실행될 때는 EXECUTE 를 보지 않으므로 동작은 같고,
--    빼 두면 프로젝트마다 기본 권한 차이가 그대로 남아 두 DB 가 갈라진다.
-- ---------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

-- 로그인 전에도 호출해야 하는 함수
--   auth_user_server_id·ts_default_server_id 는 RLS 정책·컬럼 DEFAULT 평가에 쓰이므로 필수
grant execute on function public.auth_user_server_id()                                       to anon, authenticated;
grant execute on function public.ts_default_server_id()                                      to anon, authenticated;
grant execute on function public.ts_server_now()                                             to anon, authenticated;
grant execute on function public.ts_app_status(text)                                         to anon, authenticated;
grant execute on function public.ts_remote_config_get(text[])                                to anon, authenticated;
grant execute on function public.ts_legal_versions()                                         to anon, authenticated;
grant execute on function public.ts_is_display_name_available(text, uuid)                    to anon, authenticated;
grant execute on function public.ts_display_name_check(text, uuid)                           to authenticated;
grant execute on function public.ts_anon_recovery_get_refresh_token(text, text)              to anon, authenticated;
grant execute on function public.ts_anon_recovery_delete_by_fingerprint(text, text)          to anon, authenticated;
grant execute on function public.ts_anon_recovery_upsert_refresh_token(text, text, uuid, text) to anon, authenticated;
-- 요청 제한 사전 검사(10절) — 모든 데이터 요청 앞에서 돈다. 빠지면 그 역할의 요청이 전부 실패한다.
grant execute on function public.ts_request_limit_check()                                    to anon, authenticated, service_role;
grant execute on function public.ts_request_limit_ping()                                     to authenticated;

-- 로그인 사용자 전용 RPC
grant execute on function public.ts_ensure_my_profile(text, text)          to authenticated;
grant execute on function public.ts_ensure_my_row(text, text)              to authenticated;
grant execute on function public.ts_user_data_reset_pending()               to authenticated;
grant execute on function public.ts_my_server_id()                         to authenticated;
grant execute on function public.ts_my_withdrawal_status()                 to authenticated;
grant execute on function public.ts_after_sign_in(text, text)              to authenticated;
grant execute on function public.ts_session_heartbeat(integer)             to authenticated;
grant execute on function public.ts_request_withdrawal(integer)            to authenticated;
grant execute on function public.ts_withdrawal_delay_days()                to authenticated;
grant execute on function public.ts_transfer_my_server(text, text)         to authenticated;
grant execute on function public.ts_delete_my_anon_recovery_tokens()       to authenticated;
grant execute on function public.ts_view_mail_for_user(uuid)               to authenticated;
grant execute on function public.ts_claim_mail_items(uuid, text[], jsonb)       to authenticated;
grant execute on function public.ts_mail_send_to_self(text, text, jsonb, int, text, text) to authenticated;
grant execute on function public.ts_claim_all_mail_items(text, text[], jsonb)   to authenticated;
grant execute on function public.ts_delete_mail_for_user(uuid)             to authenticated;
grant execute on function public.ts_delete_claimed_mails_for_user(text)    to authenticated;
grant execute on function public.ts_mail_inbox_counts()                    to authenticated;
grant execute on function public.ts_mail_client_settings()                 to authenticated;

-- 본인 우편 RPC는 auth.uid() 기반이라 service_role로는 동작하지 않는다.
-- 프로젝트 기본 권한 차이와 무관하게 같은 상태가 되도록 명시적으로 회수한다.
revoke execute on function public.ts_view_mail_for_user(uuid)   from service_role;
revoke execute on function public.ts_claim_mail_items(uuid, text[], jsonb) from service_role;
revoke execute on function public.ts_delete_mail_for_user(uuid) from service_role;
revoke execute on function public.ts_mail_inbox_counts()        from service_role;

-- 인앱 결제 (07_purchases.sql)
grant execute on function public.ts_mark_purchase_granted(text)                       to authenticated;

-- 리더보드 (16_leaderboard.sql)
grant execute on function public.ts_leaderboard_tables()                              to authenticated;
grant execute on function public.ts_leaderboard_table(text)                           to authenticated;
grant execute on function public.ts_leaderboard_submit_score(text, numeric, jsonb)     to authenticated;
grant execute on function public.ts_leaderboard_range(text, int, int, int)            to authenticated;
grant execute on function public.ts_leaderboard_player(text, uuid, int)               to authenticated;
grant execute on function public.ts_leaderboard_set_player_data(text, jsonb, int)     to authenticated;
grant execute on function public.ts_leaderboard_delete_my_score(text, int)            to authenticated;
-- 클래스 생성기 전용(무인증). 등록 컬럼의 이름+타입만 노출(민감정보 아님) → anon 도 허용.
grant execute on function public.ts_leaderboard_columns_meta(text)                    to anon, authenticated;
grant execute on function public.ts_leaderboard_list_meta()                           to anon, authenticated;

-- 쿠폰
grant execute on function public.ts_coupon_redeem(text)                               to authenticated;

-- 채팅
grant execute on function public.ts_chat_send(text, text)                             to authenticated;
grant execute on function public.ts_chat_fetch_many(jsonb, int)                        to authenticated;
grant execute on function public.ts_chat_channels()                                   to authenticated;
grant execute on function public.ts_chat_send_direct(uuid, text)                      to authenticated;
grant execute on function public.ts_chat_fetch_direct(uuid, bigint, int)              to authenticated;
grant execute on function public.ts_chat_send_lobby(uuid, text)                       to authenticated;
grant execute on function public.ts_chat_fetch_lobby(uuid, bigint, int)               to authenticated;

-- 매치 결과
grant execute on function public.ts_match_report_result(text, text, boolean, uuid, double precision) to authenticated;
grant execute on function public.ts_match_report_solo_result(text, text, boolean, double precision) to authenticated;
grant execute on function public.ts_match_stats(text)                                 to authenticated;
grant execute on function public.ts_match_history(text, int, timestamptz)             to authenticated;

-- 친구
grant execute on function public.ts_friend_search(text)                              to authenticated;
grant execute on function public.ts_friend_request_send(uuid)                        to authenticated;
grant execute on function public.ts_friend_requests_list(text)                       to authenticated;
grant execute on function public.ts_friend_request_respond(uuid, boolean)            to authenticated;
grant execute on function public.ts_friend_request_cancel(uuid)                      to authenticated;
grant execute on function public.ts_friends_list()                                   to authenticated;
grant execute on function public.ts_friend_remove(uuid)                              to authenticated;
grant execute on function public.ts_friend_limits()                                   to authenticated;

-- 차단·신고
grant execute on function public.ts_player_block(uuid)                               to authenticated;
grant execute on function public.ts_player_unblock(uuid)                             to authenticated;
grant execute on function public.ts_player_blocks_list()                             to authenticated;
grant execute on function public.ts_player_blocked_among(uuid[])                     to authenticated;
grant execute on function public.ts_player_report(uuid, text[], text, bigint)        to authenticated;
grant execute on function public.ts_public_data_set(jsonb)                           to authenticated;
grant execute on function public.ts_public_data_get(uuid)                            to authenticated;

-- 매치 로비(초대)
grant execute on function public.ts_match_lobby_create(text, uuid[], text, int, jsonb) to authenticated;
grant execute on function public.ts_match_lobby_invite(uuid, uuid)                   to authenticated;
grant execute on function public.ts_match_lobby_respond(uuid, boolean)               to authenticated;
grant execute on function public.ts_match_lobby_leave(uuid)                          to authenticated;
grant execute on function public.ts_match_lobby_set_member_meta(uuid, uuid, jsonb)   to authenticated;
grant execute on function public.ts_match_lobby_start(uuid)                          to authenticated;
grant execute on function public.ts_match_lobby_cancel(uuid)                         to authenticated;
grant execute on function public.ts_match_lobby_list_my()                            to authenticated;

-- 고객센터 — 게임의 새 답변 표시
grant execute on function public.ts_support_unread_count()                           to authenticated;

-- 약관 동의 기록(지금 판 조회는 로그인 전 함수 묶음에)
grant execute on function public.ts_legal_consent_get()                              to authenticated;
grant execute on function public.ts_legal_consent_save(int, int, boolean)            to authenticated;

-- 푸시 알림 — 기기 등록·해제, 수신 설정
grant execute on function public.ts_push_register(text, text, text, text)           to authenticated;
grant execute on function public.ts_push_unregister(text)                           to authenticated;
grant execute on function public.ts_push_preferences_get()                          to authenticated;
grant execute on function public.ts_push_preferences_set(boolean, boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;

-- 클라이언트에 열지 않는 함수(운영·cron·트리거 전용). postgres·service_role 로만 호출합니다:
--   admin_add_user_data_column / admin_drop_user_data_column / admin_update_user_data_column
--   ts_protect_field / ts_unprotect_field  ← SECURITY DEFINER 로 CHECK 제약을 조작한다.
--                                            열려 있으면 플레이어가 재화 최소값 보호를 해제할 수 있다.
--   ts_run_due_mail_schedules / ts_withdrawal_sweep_kick / ts_cleanup_expired_mails
--   ts_admin_* (우편 발송·카탈로그·리더보드·매치 보상 설정·플레이어 조회), rls_auto_enable, ts_mail_schedule_next_run
--   ts_leaderboard_rotate_due / ts_leaderboard_next_rotation_at / ts_leaderboard_columns_of
--   ts_admin_leaderboard_*  ← 리더보드 정의·점수 정정·컬럼 DDL. 열리면 클라이언트가
--                             리더보드를 지우거나 점수를 조작할 수 있다.
--   ts_match_lobby_cleanup / ts_friend_request_cleanup ← cron 전용(만료 로비·방치 요청 정리).
--   ts_chat_direct_scope_key ← 내부 헬퍼(귓속말 범위 키 계산).
--   ts_are_friends / ts_friend_count / ts_friend_settings ← 내부 헬퍼(친구 판정·수·제한값).
--   ts_match_lobby_settings / ts_match_lobby_guard_invite / ts_match_lobby_chat_member
--                          ← 내부 헬퍼(로비 초대 제한값·초대 판정·대화 자격).
--   ts_admin_friend_overview / ts_admin_friend_settings_* / ts_admin_match_lobby_list ← 운영 콘솔 전용.
--   ts_support_* (ts_support_unread_count 제외) ← 고객센터 창의 엣지 함수(support-api) 전용.
--   ts_push_* (등록·해제·수신 설정 제외) ← 대기열·보내는 엣지 함수(push-send)·트리거 전용.

-- ---------------------------------------------------------------------------
-- 검증
-- ---------------------------------------------------------------------------
-- 1) 남은 테이블 권한 (위 grant 목록과 일치해야 함)
-- select table_name, grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
--   from information_schema.role_table_grants
--  where table_schema = 'public' and grantee in ('anon','authenticated')
--  group by table_name, grantee order by table_name, grantee;
--
-- 2) 클라이언트가 호출 가능한 함수 (위 grant 목록과 일치해야 함)
-- select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') as anon
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public'
--    and (has_function_privilege('anon', p.oid, 'EXECUTE')
--         or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
--  order by anon desc, p.proname;
--
-- 3) 기본 권한에서 anon·authenticated 가 빠졌는지 (postgres 행에 둘이 없어야 함)
-- select defaclrole::regrole::text as grantor, defaclobjtype, defaclacl::text
--   from pg_default_acl where defaclnamespace::regnamespace::text = 'public';
