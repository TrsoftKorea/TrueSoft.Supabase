// 손으로 쓰는 인자 설명 — 생성기(gen-ai-params)가 꼴을 "any" 로만 뽑는 인자의 허용 값·형식·예시.
// describe_actions 가 ai-action-params.ts 의 꼴 옆에 붙여 보인다. 생성기가 덮지 않는다.
// 승인 대상의 "any" 인자는 여기 설명이 있어야 check:ai 를 통과한다. 없는 인자를 적어도 check:ai 가 막는다.

const ITEMS = '아이템 배열. [{"key":"gold","count":100}] — key 는 gameItems.list 의 코드, count 는 1 이상 정수. 없으면 생략.'
const MAIL_LOCALIZED = '언어별 제목·본문. {"en":{"title":"Gift","content":"Enjoy"}} — 키는 영문 소문자 두 글자 언어 코드. 없으면 생략.'
const MAIL_MODE = 'all(모두)·server(서버 하나, serverId 필요)·players(지정 플레이어, accountIds 필요)·operators(우편 시험 발송 권한이 있는 테스트 플레이어)'
const ACCOUNT_IDS = '계정 ID(uuid) 배열 — mode 가 players 일 때만. 예: ["3f2c…"]'
const SERVER_ID = 'servers.list 의 서버 id — mode 가 server 일 때만'
const FIELD_NAME = '칸 이름 — 영문·숫자·_, 숫자로 시작 못 함. id·user_id·account_id·server_id·updated_at 은 못 쓴다'
// 리더보드 칸 예약어 — install.sql ts_admin_schema_stage 의 leaderboard_field 목록과 같다.
const LB_FIELD_NAME = '칸 이름 — 영문·숫자·_, 숫자로 시작 못 함. id·table_code·rotation_count·account_id·user_id·server_id·score·score_achieved_at·first_recorded_at·score_count·updated_at 은 못 쓴다'
const FIELD_DEFAULT = '기본값 글 — 숫자 "0", 참거짓 "true"·"false", 날짜 시각 "2026-01-01T00:00"·지금 "now()", 날짜 "2026-01-01"·오늘 "CURRENT_DATE", 시각 "12:00". 글자(string)는 비우면 빈 글자, 그 밖은 꼭 넣는다.'
const MAIL_COMMON = {
  mode: MAIL_MODE,
  accountIds: ACCOUNT_IDS,
  serverId: SERVER_ID,
  items: ITEMS,
  localized: MAIL_LOCALIZED,
  category: '우편 분류 코드. 생략하면 default',
  openForNew: 'true 면 기한 안에 새로 들어온 플레이어도 받음 — mode all·server 이고 반복 예약이 아닐 때만 켜지고, 그 밖에는 무시된다',
  push: 'true 면 푸시 알림도 보냄',
  pushIsAd: 'true 면 광고성 푸시(광고 수신 동의한 플레이어만)',
}

// 목록의 시각 정렬 — order 는 모든 정렬 목록, sortKey 는 정렬할 시각 칸이 둘 이상인 목록만 값이 있다.
const LIST_ORDER = {
  order: '시각 정렬 방향 — "desc"(늦은 시각 먼저)·"asc"(이른 시각 먼저). 생략하면 목록의 원래 순서. 그 밖의 값은 거절된다',
}
const LIST_SORT = {
  order: '시각 정렬 방향 — "desc"(늦은 시각 먼저)·"asc"(이른 시각 먼저). 생략하면 목록의 원래 순서. 그 밖의 값은 거절된다',
  sortKey: '정렬할 시각 칸 — 이 목록은 시각 칸이 하나라 생략한다',
}

export const AI_ACTION_NOTES: Record<string, Record<string, string>> = {
  'mails.send': {
    ...MAIL_COMMON,
    expiresDays: '수령 기한 일수(정수 1~3650) — 보내는 순간부터 센다. 예: 7',
  },
  'mails.createSchedule': {
    ...MAIL_COMMON,
    mode: 'all(모두)·server(서버 하나, serverId 필요)·players(지정 플레이어, accountIds 필요). 예약 발송은 operators 를 받지 않는다',
    scheduleType: 'scheduled(한 번 예약) 또는 repeat(반복)',
    scheduledAt: 'scheduleType 이 scheduled 일 때 보낼 시각. ISO 8601. 예: "2026-12-24T00:00:00+09:00"',
    repeatUnit: 'repeat 일 때 day·week·month. 생략하면 day',
    repeatTime: 'repeat 일 때 보낼 시각 "HH:MM"(게임 시간대). 예: "12:00"',
    repeatDow: 'repeatUnit 이 week 일 때 요일 0(일)~6(토)',
    repeatDom: 'repeatUnit 이 month 일 때 날짜 1~31',
    expiresDays: '받은 뒤 수령 기한 일수(정수 1~3650). 생략하면 7',
  },
  'coupons.create': {
    kind: 'normal(개별 — 무작위 코드를 quantity 개 발급, 코드마다 한 번) 또는 keyword(공용 — code 하나를 여러 플레이어가 씀)',
    code: 'keyword 일 때 코드. 영문 대문자·숫자·_·- 만. 예: "WELCOME2026"',
    prefix: 'normal 일 때 코드 앞부분(선택)',
    randomLen: 'normal 일 때 무작위 부분 길이(정수). 생략하면 6',
    quantity: 'normal 일 때 발급 수(정수). 생략하면 1',
    maxUses: 'keyword 일 때 전체 사용 횟수 상한(정수). 생략·null 이면 무제한',
    items: ITEMS,
    expiresAt: '사용 기한. ISO 8601 시각 문자열 또는 null(무기한)',
    mailExpiresDays: '쿠폰으로 받은 우편의 수령 기한 일수(정수). 생략하면 7',
  },
  'chat.notice': {
    channelId: 'chat.channels 로 찾은 채널 id',
    serverId: '서버별 채널이면 servers.list 의 서버 id',
  },
  'remoteConfig.setOperatorValue': {
    valueJson: '테스트 플레이어에게 덮을 값. JSON 객체 — 키의 맨 위 항목 이름을 그대로 쓴다. 예: {"stamina":{"max":200}}. null 이면 지움',
  },
  'game.settingsUpdate': {
    withdrawalDelayDays: '탈퇴 유예 일수. 1~90 정수',
    guestInactiveDays: '게스트 자동 삭제 일수. 0(끔) 또는 30~3650 정수',
    webWithdrawal: '고객센터 웹 계정 삭제 사용 여부(true/false)',
    playnanoo: '플레이나누 병행 여부(true/false)',
  },
  'push.updateTrigger': {
    code: 'mail·support_reply·friend_request·lobby_invite 중 하나',
    title: '기본 언어 제목(글자)',
    body: '기본 언어 본문(글자)',
    localized: '언어별 문구. {"en":{"title":"New mail","body":"Check your mailbox"}} — 키는 언어 코드',
  },
  'push.updateAd': {
    titlePrefix: '광고성 푸시 제목 앞 표시(글자). 예: "(광고)"',
    footer: '수신 거부 안내(글자)',
    localized: '언어별 문구. {"en":{"title_prefix":"(Ad)","footer":"Turn off in settings"}}',
  },
  'supportFaqs.upsert': {
    localized: '언어별 질문·답. {"en":{"question":"…","answer":"…"}} — 둘을 함께 넣거나 함께 비움',
    isActive: 'true/false. 생략하면 그대로(새 질문은 켜짐)',
  },
  'supportFaqs.setActive': {
    isActive: 'true(켬)·false(끔)',
  },
  'supportCategories.upsert': {
    localized: '언어별 분류 이름(40자까지). {"en":"Payment"}',
    isActive: 'true/false',
  },
  'supportCategories.setActive': {
    isActive: 'true(켬)·false(끔)',
  },
  'supportFaqs.reorder': {
    ids: '질문 id 전체를 보일 순서대로 담은 정수 배열',
  },
  'remoteConfig.stageItem': {
    itemValue: '항목 값. 아무 JSON 값 — 숫자·글자·true/false·객체·배열. 예: 200, "event", {"max":200}',
  },
  'remoteConfig.setDescription': {
    description: '설명 글(200자까지) 또는 null(지움)',
  },
  'remoteConfig.setFieldMeta': {
    meta: '항목별 설명. {"항목 이름":"설명"} — 설명은 200자까지',
  },
  'remoteConfig.reorder': {
    keys: '키 이름 전체를 보일 순서대로 담은 배열',
  },
  'schema.stage': {
    feature: 'user_data_field(플레이어 데이터 칸) · leaderboard_field(리더보드 칸) · leaderboard_table(리더보드) 중 하나. 칸 추가·수정은 dataFields.add·update, leaderboardFields.add·update 를 쓴다. remote_config(원격 설정)는 remoteConfig.stageItem 을 쓴다',
    action: 'user_data_field 는 drop, leaderboard_field 는 drop·attach(리더보드에 붙이기)·detach, leaderboard_table 은 create·update·delete. add·update 는 칸 추가·수정 전용 동작(dataFields·leaderboardFields)으로 한다',
    objectName: '칸이면 칸 이름 — params.colname 과 같아야 한다. 리더보드면 리더보드 코드',
    params: '칸 삭제 {"colname":"gold"}. 리더보드 칸 attach {"code":"weekly","colname":"stage","sort_order":0}, detach {"code":"weekly","colname":"stage"}. 리더보드 create·update {"code":"weekly","display_name":"주간","scope":"global","record_type":"highest","sort_type":"desc","rotation":"weekly","period_seconds":null,"anchor_at":"2026-12-01T00:00:00+09:00","tz":"Asia/Seoul","ends_at":null,"is_active":true} — scope global·server, record_type highest·lowest·last·sum, sort_type desc·asc, rotation none·daily·weekly·monthly·custom(custom 이면 period_seconds 필요), delete {"code":"weekly"}',
  },
  'dataFields.add': {
    name: FIELD_NAME,
    type: 'string·short·int·long·float·double·decimal·bool·DateTimeOffset·DateTime·DateOnly·TimeOnly 중 하나, 또는 리스트·딕셔너리 AutoList<T>·AutoList2D<T>·AutoDict<K, V>·AutoDict2D<K1, K2, V>(예: "AutoList<int>", "AutoDict<string, int>")',
    defaultValue: FIELD_DEFAULT + ' 리스트·딕셔너리는 받지 않는다',
    description: '칸 설명 한 줄, 200자 이내',
  },
  'dataFields.update': {
    name: '바꿀 칸 이름 — userData.columns 로 본다. 타입은 못 바꾼다',
    defaultValue: FIELD_DEFAULT + ' 리스트·딕셔너리 칸은 받지 않는다. 생략하면 그대로',
    fieldType: '리스트·딕셔너리 칸의 새 타입. 예: "AutoDict<string, int>". 그 밖의 칸은 받지 않는다',
  },
  'leaderboardFields.add': {
    name: LB_FIELD_NAME,
    type: 'string·short·int·long·float·double·decimal·bool·DateTimeOffset·DateTime·DateOnly·TimeOnly·JSON 중 하나',
    defaultValue: FIELD_DEFAULT + ' JSON 은 받지 않는다',
  },
  'leaderboardFields.update': {
    name: '바꿀 리더보드 칸 이름. 타입은 못 바꾼다',
    defaultValue: FIELD_DEFAULT + ' JSON 칸은 받지 않는다',
  },
  'gameItems.upsert': {
    source: 'save(데이터 필드 — 같은 이름의 숫자 데이터 필드에 서버가 더해 지급)·manual(직접 등록 — 게임 처리기가 지급). 생략하면 그대로 둔다',
  },
  'reports.list': {
    ...LIST_SORT,
    status: 'open(처리 대기)·resolved(처리 완료)·dismissed(기각)·all(전체). 생략하면 open',
  },
  'reports.setStatus': {
    ids: '신고 id(uuid) 배열',
    status: 'open(처리 대기)·resolved(처리 완료)·dismissed(기각)',
  },
  'userData.update': {
    patch: '바꿀 칸과 새 값. {"gold":500,"level":10} — 칸 이름은 userData.columns 로 본다',
  },
  'aiPending.list': {
    ...LIST_SORT,
  },
  'audit.list': {
    ...LIST_SORT,
  },
  'dataLogs.list': {
    ...LIST_SORT,
  },
  'matchLobby.list': {
    ...LIST_SORT,
  },
  'mails.getBatches': {
    ...LIST_SORT,
  },
  'support.list': {
    ...LIST_SORT,
  },
  'dataManagement.searchPlayers': {
    ...LIST_SORT,
  },
  'matchRecords.player': {
    ...LIST_SORT,
  },
  'players.list': {
    ...LIST_SORT,
    sortKey: '정렬할 시각 칸 — "created"(가입 시각). 생략하면 마지막 활동 시각',
  },
  'mails.getRecords': {
    ...LIST_SORT,
    sortKey: '정렬할 시각 칸 — "expires"(수령 기한). 생략하면 보낸 시각',
  },
  'leaderboard.scores': {
    ...LIST_SORT,
    sortKey: '"achieved" 면 점수 달성 시각으로 정렬(방향은 order). 생략하면 순위 순이고 order 는 무시된다',
  },
  'chat.messages': {
    ...LIST_ORDER,
  },
  'chat.mutes': {
    order: '해제 시각 정렬 방향 — "desc"(늦은 시각 먼저)·"asc"(이른 시각 먼저). 생략하면 등록한 순서(최신 먼저). 그 밖의 값은 거절된다',
  },
  'purchases.list': {
    ...LIST_ORDER,
  },
}
