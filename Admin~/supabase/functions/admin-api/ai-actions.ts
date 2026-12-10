// 운영자 AI 연결(MCP)이 부를 수 있는 콘솔 기능 — 하나뿐인 원본이다.
//   admin-api: AI 로그인(via ai)으로 온 요청을 여기 없는 action 이면 거절한다.
//   hub 의 연결 서버(Admin~/hub/functions): 도구 목록과 describe_actions 가 이 파일을 그대로 가져다 쓴다.
// 의존성 없는 순수 TS 로 둔다 — Deno(엣지 함수)와 Cloudflare 함수가 함께 import 한다.
//
// 정한 사람: 사용자(2026-12-09). 조회는 비밀값·연결 정보가 나오는 것만 빼고 전부, 변경은 아래 목록만,
// 게시(schema.publish 등)는 AI 가 하지 않는다. 새 action 을 admin-api 에 더하면 scripts/check-ai-actions.mjs 가
// 여기 어느 쪽에 둘지 정하라고 멈춘다 — 저절로 AI 에 열리지 않게.

export type AiKind = 'read' | 'change' | 'approval' | 'player'

/** 조회 — AI 가 그대로 읽어도 되는 것. 값은 AI 가 읽을 한 줄 설명. */
export const AI_READ: Record<string, string> = {
  'session.me': '지금 연결된 운영자 이메일과 마스터 여부',
  'dashboard.stats': '대시보드 숫자(오늘 접속·매출 등)',
  'activity.stats': '기간별 사용자 수·신규·복귀·리텐션',
  'ccu.stats': '동시 접속자 추이',
  'revenue.stats': '기간별 매출',
  'chat.stats': '채팅 메시지 수 통계',
  'usage.stats': 'Supabase 사용량(전송량·서버 함수 호출·월간 활성 사용자·저장 용량)',
  'audit.list': '운영 기록(누가 언제 무엇을 바꿨는지). via 로 AI·콘솔을 거른다',
  'aiPending.list': 'AI 승인 대기 목록(최신순). status 로 pending·approved·rejected·failed 를 거른다',
  'aiPending.getCount': 'AI 승인 대기 중인 요청 수',
  'aiPending.get':'AI 승인 대기 하나의 상태와 결과(id) — 승인 대기로 올린 요청이 처리됐는지 확인',
  'jobs.list': '자동 작업(크론) 실행 상태',
  'servers.list': '게임 서버 목록',
  'game.settingsGet': '게임 설정(시간대·기본 언어·탈퇴 유예 일수 등)',
  'settings.getConsole': '프로젝트 정보(콘솔 이름·색·아이콘)',
  'operators.list': '운영자 목록',
  'operatorAccounts.list': '테스트 플레이어(점검 통과·통계 제외 등 권한을 받은 플레이어) 목록',
  'maintenanceAllow.list': '점검 중 접속 허용 목록',
  'appGate.get': '점검·최소 버전 설정',
  'requestLimit.list': '요청 제한에 걸린 계정 목록',
  'requestLimit.settingsGet': '요청 제한 설정',
  'players.list': '플레이어 검색·목록(닉네임·계정 ID)',
  'players.profile': '플레이어 한 명의 프로필',
  'players.getNames': '계정 ID 여럿의 닉네임과 계정이 남아 있는지(exists)',
  'players.banInfo': '플레이어의 차단 정보',
  'players.coupons': '플레이어의 쿠폰 사용 이력',
  'withdrawals.list': '탈퇴 신청 목록',
  'dataManagement.searchPlayers': '플레이어 데이터 화면의 플레이어 검색',
  'userData.columns': '플레이어 데이터 칸(필드) 목록과 타입·설명',
  'userData.get': '플레이어 한 명의 저장 데이터 전부',
  'userData.logs': '플레이어 데이터 변경 기록(최근 7일)',
  'userData.getRestorePreview': '데이터 되돌리기 미리보기(되돌리지는 않는다)',
  'dataLogs.list': '플레이어 데이터 변경 기록 검색. fields 에 칸 이름 배열(예: ["gold","level"], 20개까지)을 주면 그중 하나라도 바뀐 기록만. fields 와 source 는 함께 못 씀',
  'schema.getDraft': '게시 전 대기 중인 데이터 구조 변경',
  'schema.getVersions': '데이터 구조 게시 이력',
  'remoteConfig.list': '원격 설정 키와 값(게시된 것과 대기 중인 것)',
  'remoteConfig.getOperatorValues': '원격 설정의 테스트 플레이어 전용 값',
  'gameItems.list': '아이템 카탈로그',
  'gameItems.columns': '아이템으로 쓸 수 있는 데이터 칸',
  'gameItems.usage': '아이템이 쓰인 곳(우편·쿠폰 등)',
  'mails.getRecords': '보낸 우편 개별 내역',
  'mails.getBatches': '우편 발송 묶음 목록',
  'mails.getBatchDetail': '발송 묶음 하나의 자세한 내용',
  'mails.getSchedules': '우편 예약·반복 발송 목록',
  'mails.getCategories': '우편 분류 목록',
  'mails.getServers': '우편 대상 서버 목록',
  'mails.getRecipientCount': '우편 대상 인원 미리 세기',
  'mails.settingsGet': '우편 설정(만료 우편 보관 일수 등)',
  'coupons.list': '쿠폰 목록',
  'coupons.codes': '쿠폰의 코드와 사용 기록',
  'purchases.list': '구매 내역',
  'purchases.getRefundStatus': '환불 확인 작업 상태',
  'purchaseProducts.list': '결제 상품(결제 시 보내는 우편) 목록',
  'leaderboard.list': '리더보드 목록',
  'leaderboard.columns': '리더보드에 쓸 수 있는 칸',
  'leaderboard.scores': '리더보드 순위',
  'matchRewards.list': '매치 결과 기록 설정 목록',
  'matchRecords.player': '플레이어 한 명의 매치 기록',
  'matchLobby.list': '매치 로비 목록',
  'matchLobby.settingsGet': '매치 로비 초대 제한값',
  'friends.overview': '친구 기능 현황',
  'friends.settingsGet': '친구 제한값',
  'chat.channels': '채팅 채널 목록',
  'chat.messages': '채팅 메시지',
  'chat.mutes': '채팅 제재 목록',
  'bannedWords.list': '금칙어 목록',
  'reports.list': '플레이어 신고 목록',
  'reports.getTargets': '신고 대상별 묶음',
  'reports.getReasons': '신고 사유 코드와 이름',
  'reports.getPlayerSummary': '플레이어 한 명의 신고·차단 요약',
  'support.list': '고객센터 문의 목록',
  'support.get': '문의 하나의 대화(첨부 그림은 1시간짜리 주소)',
  'supportFaqs.list': '자주 묻는 질문 목록',
  'supportCategories.list': '문의 분류 목록',
  'push.get': '푸시 알림 문구·광고 설정',
  'push.stats': '푸시 발송 통계',
  'legal.list': '약관·개인정보처리방침 버전 목록',
  'legalConsents.list': '약관 동의 기록',
}

/** 조회지만 AI 에 열지 않는 것 — 비밀값·연결 정보가 나온다. 값은 이유. */
export const AI_READ_EXCLUDED: Record<string, string> = {
  'project.getConnection': '프로젝트 주소와 공개 키(연결 정보)',
  'generator.getOpenApi': '클래스 생성기 전용 — 생성기 열쇠로만 쓰는 연결 정보',
  'generator.getRemoteConfig': '클래스 생성기 전용 — 생성기 열쇠로만 쓰는 연결 정보',
  'settings.getStoreStatus': '서비스 연결 키(스토어·로그인·푸시)의 상태 — 값은 안 나오지만 연결 정보다',
}

/** 변경 — 사용자가 허용한 것만. 값은 AI 가 읽을 한 줄 설명. 게시는 운영자가 콘솔에서 한다. */
export const AI_CHANGE: Record<string, string> = {
  'mails.settingsUpdate': '우편 설정 바꾸기',
  'remoteConfig.stageNew': '원격 설정 새 키를 게시 대기로 더하기',
  'remoteConfig.stageMeta': '원격 설정 키의 정보(타입 등)를 게시 대기로 바꾸기',
  'remoteConfig.stageItem': '원격 설정 값 하나를 게시 대기로 바꾸기',
  'remoteConfig.stageItemDelete': '원격 설정 값 하나를 지우는 것을 게시 대기로',
  'remoteConfig.stageDelete': '원격 설정 키를 지우는 것을 게시 대기로',
  'remoteConfig.setDescription': '원격 설정 키 설명 바꾸기',
  'remoteConfig.setFieldMeta': '원격 설정 항목의 설명·표시 정보 바꾸기',
  'remoteConfig.reorder': '원격 설정 키 순서 바꾸기',
  'schema.stage': '플레이어 데이터 필드 삭제·리더보드 붙이기·리더보드 만들기 등을 게시 대기로 더하기(필드 추가·수정은 dataFields·leaderboardFields)',
  'dataFields.add': '플레이어 데이터 필드 추가를 게시 대기로 더하기',
  'dataFields.update': '플레이어 데이터 필드의 기본값·리스트/딕셔너리 타입 수정을 게시 대기로 더하기',
  'leaderboardFields.add': '리더보드 필드 추가를 게시 대기로 더하기',
  'leaderboardFields.update': '리더보드 필드의 기본값 수정을 게시 대기로 더하기',
  'userData.setDescription': '플레이어 데이터 칸 설명 바꾸기',
  'gameItems.upsert': '아이템 카탈로그에 아이템 더하기·바꾸기',
  'supportFaqs.reorder': '자주 묻는 질문 순서 바꾸기',
  'reports.setStatus': '신고 처리 상태 바꾸기',
  'reports.setReasonLabel': '신고 사유 이름 바꾸기',
}

/**
 * AI 연결 동의 화면의 「바로 바꾸는 것」 묶음 이름 — AI_CHANGE action 이름의 앞부분(점 앞)마다.
 * 화면은 AI_CHANGE 에 실제로 든 앞부분의 이름만 보인다. 앞부분이 새로 생기면 check:ai 가 여기 없다고 멈춘다.
 */
export const AI_CHANGE_GROUP: Record<string, string> = {
  mails: '우편 설정', remoteConfig: '원격 설정',
  schema: '데이터 구조', dataFields: '데이터 구조', leaderboardFields: '데이터 구조', userData: '데이터 구조',
  gameItems: '아이템 카탈로그', supportFaqs: '자주 묻는 질문 순서', reports: '신고',
}

/** 동의 화면에 보일 「바로 바꾸는 것」 — AI_CHANGE 에서 만든다(손으로 적은 목록은 낡는다). */
export const changeGroups = (): string[] =>
  [...new Set(Object.keys(AI_CHANGE).map((a) => (Object.hasOwn(AI_CHANGE_GROUP, a.split('.')[0]!) ? AI_CHANGE_GROUP[a.split('.')[0]!]! : a)))]

/**
 * 승인 대기 — 플레이어에게 바로 닿는 변경. AI 가 부르면 실행하지 않고 승인 대기(ai_pending_actions)로 쌓고,
 * 운영자가 콘솔 「AI 승인 대기」에서 승인하면 그때 같은 인자로 실행한다. 플레이어 데이터 수정(AI_PLAYER_ACTION)도 승인 대기다.
 */
export const AI_APPROVAL: Record<string, string> = {
  'mails.send': '우편 보내기(푸시 알림 선택 포함) — 승인 대기',
  'mails.createSchedule': '우편 예약·반복 발송 등록 — 승인 대기',
  'coupons.create': '쿠폰 발행 — 승인 대기',
  'chat.notice': '채팅 공지 보내기 — 승인 대기',
  'remoteConfig.setOperatorValue': '원격 설정의 테스트 플레이어 전용 값 바꾸기 — 승인 대기',
  'game.settingsUpdate': '게임 설정 바꾸기(시간대·기본 언어·탈퇴 유예 일수 등) — 승인 대기',
  'push.updateTrigger': '푸시 알림 상황별 문구 바꾸기 — 승인 대기',
  'push.updateAd': '광고성 푸시 설정 바꾸기 — 승인 대기',
  'supportFaqs.upsert': '자주 묻는 질문 더하기·바꾸기 — 승인 대기',
  'supportFaqs.delete': '자주 묻는 질문 지우기 — 승인 대기',
  'supportFaqs.setActive': '자주 묻는 질문 켜기·끄기 — 승인 대기',
  'supportCategories.upsert': '문의 분류 더하기·바꾸기 — 승인 대기',
  'supportCategories.setActive': '문의 분류 켜기·끄기 — 승인 대기',
  'friends.settingsUpdate': '친구 제한값 바꾸기 — 승인 대기',
  'matchLobby.settingsUpdate': '매치 로비 초대 제한값 바꾸기 — 승인 대기',
}

/**
 * AI 가 할 수 없는 변경 — 운영자가 콘솔에서만 한다. 새 변경 action 은 AI_CHANGE·AI_APPROVAL·여기 중 한 곳에 넣어야 검사(check-ai)가 통과한다.
 */
export const AI_CHANGE_EXCLUDED: Record<string, string> = {
  'appGate.update': '점검·최소 버전',
  'bannedWords.add': '금칙어',
  'bannedWords.delete': '금칙어',
  'chat.deleteMessage': '채팅 관리',
  'chat.mute': '채팅 차단',
  'chat.unmute': '채팅 차단',
  'coupons.delete': '쿠폰',
  'coupons.update': '쿠폰',
  'gameItems.delete': '아이템 삭제',
  'leaderboard.deleteScore': '리더보드 기록',
  'leaderboard.rotate': '리더보드 회차',
  'leaderboard.setPlayerData': '리더보드 기록',
  'leaderboard.setScore': '리더보드 기록',
  'legal.delete': '약관',
  'legal.publish': '약관 게시',
  'legal.save': '약관',
  'mails.closeBatch': '우편 발송 정리',
  'mails.deleteCategory': '우편 분류',
  'mails.deleteMails': '우편 삭제',
  'mails.deleteSchedule': '우편 예약',
  'mails.recallBatch': '우편 회수',
  'mails.setScheduleActive': '우편 예약',
  'mails.upsertCategory': '우편 분류',
  'maintenanceAllow.add': '점검 통과 계정',
  'maintenanceAllow.remove': '점검 통과 계정',
  'matchRewards.delete': '매치 설정',
  'matchRewards.upsert': '매치 설정',
  'operatorAccounts.remove': '테스트 플레이어 권한',
  'operatorAccounts.set': '테스트 플레이어 권한',
  'operators.delete': '운영자',
  'operators.setDisabled': '운영자',
  'operators.upsert': '운영자',
  'players.ban': '차단',
  'players.resetAll': '전체 초기화',
  'players.setDisplayName': '닉네임',
  'players.unban': '차단',
  'project.issueGeneratorToken': '연결 정보',
  'purchaseProducts.delete': '결제 상품',
  'purchaseProducts.set': '결제 상품',
  'purchases.syncRefunds': '결제',
  'requestLimit.settingsUpdate': '요청 제한',
  'requestLimit.unblock': '요청 제한',
  'schema.discardDraft': '데이터 구조 게시',
  'schema.publish': '데이터 구조 게시',
  'schema.revertVersion': '데이터 구조 되돌리기',
  'servers.upsert': '게임 서버',
  'settings.setConsoleColor': '프로젝트 정보',
  'settings.setConsoleIdentity': '프로젝트 정보',
  'settings.setServerConfig': '서비스 연결 키',
  'settings.setServiceEnabled': '서비스 연결',
  'settings.syncAuth': '서비스 연결',
  'support.reply': '고객 문의 답변',
  'support.setStatus': '고객 문의',
  'userData.reset': '데이터 초기화',
  'userData.restore': '데이터 되돌리기',
  'withdrawals.cancel': '탈퇴',
  'withdrawals.deleteNow': '탈퇴',
  'aiPending.approve': 'AI 승인 대기는 운영자만 승인',
  'aiPending.reject': 'AI 승인 대기는 운영자만 거절',
}

/** 플레이어 데이터 수정 — 따로 둔 도구(update_player_data)만 부른다. 한 번에 한 명이고 승인 대기로 쌓인다. */
export const AI_PLAYER_ACTION = 'userData.update'

/**
 * 승인 대기 action 의 짧은 이름 — 콘솔 「AI 승인 대기」 화면, 동의 화면, 연결 서버 안내 글이 모두 이것으로 목록을 만든다.
 * 승인 대상(AI_APPROVAL + AI_PLAYER_ACTION)과 키가 같아야 한다(check-ai 가 본다).
 */
export const AI_APPROVAL_LABEL: Record<string, string> = {
  'mails.send': '우편 발송',
  'mails.createSchedule': '우편 예약',
  'coupons.create': '쿠폰 발행',
  'chat.notice': '채팅 공지',
  'remoteConfig.setOperatorValue': '원격 설정 테스트 플레이어 값',
  'game.settingsUpdate': '게임 설정 변경',
  'push.updateTrigger': '푸시 문구 변경',
  'push.updateAd': '광고성 푸시 설정 변경',
  'supportFaqs.upsert': '자주 묻는 질문 저장',
  'supportFaqs.delete': '자주 묻는 질문 삭제',
  'supportFaqs.setActive': '자주 묻는 질문 켜기·끄기',
  'supportCategories.upsert': '문의 분류 저장',
  'supportCategories.setActive': '문의 분류 켜기·끄기',
  'friends.settingsUpdate': '친구 제한값 변경',
  'matchLobby.settingsUpdate': '로비 초대 제한값 변경',
  'userData.update': '플레이어 데이터 수정',
}

/** 안내 글에 넣을 승인 대상 목록("우편 발송·우편 예약·…"). */
export const approvalSummary = () => Object.values(AI_APPROVAL_LABEL).join('·')

/** 승인 대기로 쌓는 action 인지. */
export const needsApproval = (action: string) => action === AI_PLAYER_ACTION || Object.hasOwn(AI_APPROVAL, action)

export function aiKindOf(action: string): AiKind | null {
  if (action === AI_PLAYER_ACTION) return 'player'
  if (Object.hasOwn(AI_APPROVAL, action)) return 'approval'
  if (Object.hasOwn(AI_READ, action)) return 'read'
  if (Object.hasOwn(AI_CHANGE, action)) return 'change'
  return null
}
