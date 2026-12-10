import { DEFAULT_REASON_LABELS } from './reportReasons'
import { own } from './own'
/**
 * 운영 콘솔이 요청 인자 이름 대신 보이는 이름표 — 운영 기록·AI 승인 대기가 함께 쓴다. 화면에 영어 키가 나오지 않게 한 곳에만 둔다.
 * scripts/check-ai-actions.mjs 가 admin-api 의 변경 action 인자 전부(ai-action-params.ts)와 대조해 빠지면 멈춘다 —
 * 인자를 더하면 여기에도 이름표를 더한다. 한 줄에 여러 개를 쓰되 꼴은 `키: '이름',` 로.
 */
export const PARAM_LABELS: Record<string, string> = {
  accountId: '계정 ID', accountIds: '받는 플레이어', bannedUntil: '차단 종료', banMessage: '차단 메시지',
  displayName: '이름', title: '제목', content: '내용', code: '코드', key: '키', email: '이메일',
  id: '번호', kind: '종류', words: '단어', channelId: '채널', minutes: '차단 시간', reason: '사유',
  serverCode: '서버 코드', serverId: '서버', allowTransfers: '이전 받기', disabled: '비활성화',
  category: '분류', items: '보상', expiresAt: '만료', expiresDays: '수령 기한', mailExpiresDays: '우편 수령 기한',
  isActive: '켜짐', maxUses: '최대 사용 횟수', mode: '대상', localized: '언어별 문구',
  scheduleType: '예약 방식', scheduledAt: '예약 시각', repeatTime: '반복 시각', repeatUnit: '반복 단위',
  repeatDow: '반복 요일', repeatDom: '반복 날짜', patch: '바꾼 값', score: '점수', rotationCount: '회차',
  data: '데이터', gameCode: '게임 코드', winItems: '승리 보상', mailTitle: '우편 제목', mailContent: '우편 내용',
  createOnly: '새로 추가만', label: '메모', versionId: '버전', feature: '대상', action: '작업',
  objectName: '이름', params: '세부', itemKey: '항목 키', itemValue: '항목 값', enabled: '켜짐',
  requiresAuth: '로그인 필요', color: '색', icon: '아이콘', secretValue: '값', newPassword: '새 비밀번호',
  userId: '유저 ID', note: '메모', maintenanceBypass: '점검 통과', versionBypass: '버전 통과',
  hideFromStats: '순위·통계 제외', configPreview: '원격 설정 미리 받기', testRecipient: '시험 우편 받기', valueJson: '값',
  expectedUpdatedAt: '불러온 시각', maintenanceEnabled: '점검', maintenanceLocalized: '언어별 점검 안내',
  hubToken: '로그인 표', idToken: '로그인 표', client: '앱',
  name: '이름', type: '타입', defaultValue: '기본값', description: '설명', fieldType: '리스트·딕셔너리 타입', colname: '필드',
  source: '등록 방식', keys: '순서', effectiveDate: '시행일', batchId: '발송 묶음', mailIds: '우편',
  expiredRetentionDays: '만료 우편 보관 일수', maxFriends: '최대 친구 수', maxPendingSent: '보낸 요청 상한',
  requestCooldownSeconds: '요청 간격', maxPendingInvitesReceived: '받은 초대 상한', inviteCooldownSeconds: '초대 간격',
  lobbyExpireMinutes: '로비 유지 시간', projectName: '프로젝트 이름', productId: '상품 ID', meta: '표시 정보',
  ids: '대상', windowSeconds: '세는 시간', maxRequests: '최대 요청 수', blockMinutes: '막는 시간',
  service: '서비스', ticketId: '문의 번호', logId: '기록 번호', columns: '필드',
  body: '본문', status: '상태', sortOrder: '순서', pendingId: '승인 요청 번호',
  prefix: '코드 앞부분', randomLen: '코드 길이', quantity: '수량',
  timeZone: '시간대', defaultLanguage: '기본 언어', withdrawalDelayDays: '탈퇴 유예', guestInactiveDays: '게스트 자동 삭제',
  webWithdrawal: '웹 계정 삭제', playnanoo: '플레이나누 병행',
  openForNew: '나중에 들어온 플레이어', push: '푸시', pushIsAd: '광고성 푸시',
  titlePrefix: '제목 앞 표시', footer: '수신 거부 안내', question: '질문', answer: '답', categoryId: '분류',
}

/** 이름표가 없는 인자는 영어 키 대신 이 이름으로 보인다 — 검사가 막으므로 옛 화면·옛 기록에서만 나온다. */
export const UNKNOWN_PARAM_LABEL = '그 밖의 값'

export const paramLabel = (k: string) => own(PARAM_LABELS, k) ?? UNKNOWN_PARAM_LABEL

/** 코드로 오는 값의 이름표 — 인자 이름마다. 여기 없는 값은 그대로 보인다(이름·제목처럼 사람이 적은 값). */
export const PARAM_VALUE_LABELS: Record<string, Record<string, string>> = {
  mode: { all: '전체 플레이어', server: '서버', players: '플레이어', operators: '테스트 플레이어' },
  kind: { keyword: '공용', normal: '개별' },
  scheduleType: { scheduled: '예약 한 번', repeat: '반복' },
  repeatUnit: { day: '매일', week: '매주', month: '매월' },
  feature: { user_data_field: '데이터 필드', leaderboard_field: '리더보드 필드', leaderboard_table: '리더보드', remote_config: '원격 설정' },
  action: { add: '추가', update: '수정', drop: '삭제', attach: '붙이기', detach: '떼기', create: '만들기', delete: '삭제' },
  source: { save: '데이터 필드', manual: '직접 등록' },
}

/** 같은 인자 이름이라도 action 마다 뜻이 다른 값 — 그 화면의 이름표와 같은 말로. */
export const ACTION_VALUE_LABELS: Record<string, Record<string, Record<string, string>>> = {
  'reports.setStatus': { status: { open: '처리 대기', resolved: '처리 완료', dismissed: '기각' } },
  'support.setStatus': { status: { open: '답변 대기', answered: '답변 완료', closed: '종료' } },
  'reports.setReasonLabel': { code: DEFAULT_REASON_LABELS },
}

/** 숫자 값의 단위 — 운영 기록·승인 대기가 같은 꼴(「14일」)로 보이게. zeroOff 면 0 은 「끔」. */
export const PARAM_UNITS: Record<string, { unit: string; zeroOff?: boolean }> = {
  expiresDays: { unit: '일' }, mailExpiresDays: { unit: '일' }, withdrawalDelayDays: { unit: '일' },
  guestInactiveDays: { unit: '일', zeroOff: true }, expiredRetentionDays: { unit: '일' }, repeatDom: { unit: '일' },
  minutes: { unit: '분' }, lobbyExpireMinutes: { unit: '분' }, blockMinutes: { unit: '분' },
  requestCooldownSeconds: { unit: '초' }, inviteCooldownSeconds: { unit: '초' }, windowSeconds: { unit: '초' },
}

export const paramValueLabel = (k: string, v: string, action?: string) => {
  const byAction = action ? own(ACTION_VALUE_LABELS, action) : undefined
  const coded = (byAction && own(byAction, k) ? own(own(byAction, k)!, v) : undefined) ?? (own(PARAM_VALUE_LABELS, k) ? own(own(PARAM_VALUE_LABELS, k)!, v) : undefined)
  if (coded) return coded
  const u = own(PARAM_UNITS, k)
  if (u && v.trim() !== '' && Number.isFinite(Number(v))) return u.zeroOff && Number(v) === 0 ? '끔' : `${v}${u.unit}`
  return v
}
