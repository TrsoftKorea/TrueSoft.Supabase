/**
 * 콘솔 「새 기능」 화면의 내용 — 운영자가 화면에서 알아챌 변화만, 게시한 날짜마다 맨 위에 더한다.
 * 내부 정리·검사·가짜 데이터·글자 다듬기는 적지 않는다. 문구는 「무엇이 달라졌는지」를 운영자 말로.
 * 게시 창은 콘솔 화면이 든 묶음에 오늘 날짜 항목이 없으면 알린다(scripts/mock-server.mjs 의 changelogMissing).
 * 날짜는 'YYYY-MM-DD'(한국 날짜) 꼴로만 적는다 — 게시 창이 이 꼴을 글자로 찾는다.
 */
/**
 * 화면에서 보이는 변화면 그 부분을 찍은 그림을 붙인다 — image 는 public/changelog-images/ 의 파일 이름(확장자 빼고).
 * 그림은 scripts/changelog-shots.mjs 로 가짜 데이터 미리보기에서 찍는다. 화면에 안 보이는 변화는 글만.
 */
export type ChangelogItem = string | { text: string; image: string }
export type ChangelogEntry = { date: string; items: ChangelogItem[] }

export const itemText = (i: ChangelogItem) => (typeof i === 'string' ? i : i.text)
// 폴더 이름을 화면 주소(/changelog)와 다르게 둔다 — 같으면 배포처가 주소를 폴더로 볼 수 있다.
export const itemImage = (i: ChangelogItem) => (typeof i === 'string' ? null : `/changelog-images/${i.image}.png`)

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: '2026-12-02',
    items: [
      { text: '커뮤니티 › 신고 화면이 생겼습니다. 신고받은 플레이어마다 사유별 신고 수를 모아 보고, 신고를 한 건씩 또는 여러 건 골라 처리 완료나 기각으로 적습니다.', image: '2026-12-02-player-reports' },
      { text: '플레이어 상세에 신고·차단 카드가 생겼습니다. 받은 신고를 사유별로 보고, 그 플레이어가 받거나 보낸 신고 목록으로 바로 갑니다.', image: '2026-12-02-player-safety' },
      { text: '신고 › 사유 탭에서 게임이 보내는 사유 코드마다 이름을 붙입니다. 이름을 붙이면 신고 목록과 플레이어 상세에 그 이름이 보입니다.', image: '2026-12-02-report-reasons' },
      { text: '메뉴의 신고 옆에 처리 대기 신고 수가, 자동 작업 옆에 확인이 필요한 작업 수가 뜹니다.', image: '2026-12-02-menu-counts' },
    ],
  },
  {
    date: '2026-12-01',
    items: [
      { text: '데이터 필드마다 설명을 적을 수 있습니다. 필드 추가 창에서 함께 넣거나, 필드 수정 창에서 게시 없이 바로 고칩니다.', image: '2026-12-01-data-field-description' },
    ],
  },
  {
    date: '2026-11-30',
    items: [
      { text: '원격 설정 표에 키마다 설명이 보이고, 줄을 드래그해 순서를 바꿀 수 있습니다.', image: '2026-11-30-remote-config-order' },
      { text: '원격 설정 필드마다 설명이 보이고, 필드 목록의 줄을 드래그해 순서를 정할 수 있습니다. 묶음 안의 필드도 들여 써서 함께 보입니다.', image: '2026-11-30-remote-config-fields' },
      { text: '필드 설명은 필드 수정 창에서 값과 함께 고칩니다. 묶음이면 안의 필드 설명도 같은 창에서 고칩니다.', image: '2026-11-30-remote-config-field-edit' },
      { text: '플레이어 목록에 「탈퇴 신청」 탭이 생겨 삭제를 기다리는 계정을 보고 탈퇴를 취소할 수 있습니다.', image: '2026-11-30-withdrawals' },
      { text: '마스터는 플레이어 상세에서 계정을 바로 삭제할 수 있습니다. 탈퇴 신청 중인 계정은 상세에서도 탈퇴를 취소할 수 있습니다.', image: '2026-11-30-player-delete' },
      { text: '설정 › 일반에 「플레이나누 병행」이 생겼습니다. 켜면 탈퇴 취소·계정 삭제·닉네임 변경·전체 초기화처럼 플레이나누와 어긋나는 콘솔 기능이 막히고, 오래 접속하지 않은 게스트도 지우지 않습니다.', image: '2026-11-30-playnanoo' },
      { text: '「플레이나누 병행」은 마스터만 바꿀 수 있습니다. 켜져 있으면 「웹에서 계정 삭제」도 잠기고 고객센터 웹에서 탈퇴를 받지 않습니다.', image: '2026-11-30-playnanoo-web' },
      { text: '최소 버전의 적용 대상 안내를 실제 동작에 맞췄습니다. SDK 0.6.0 이상 빌드는 버전이 낮으면 게임 중에도 1분 안에 막힙니다.', image: '2026-11-30-min-version' },
    ],
  },
  {
    date: '2026-11-27',
    items: [
      { text: '「새 기능」 화면이 생겼습니다. 새 항목이 있으면 메뉴 옆에 점이 뜹니다.', image: '2026-11-27-changelog-menu' },
      { text: '설정의 긴 탭(일반·접속·플레이어)을 작은 탭으로 나눠 한 화면에 보입니다.', image: '2026-11-27-settings-subtabs' },
      { text: '「운영 계정」 이름이 「테스트 플레이어」로 바뀌었습니다.', image: '2026-11-27-test-players' },
      { text: '글자 데이터 필드를 기본값 없이 추가할 수 있습니다. 빈 글자로 시작합니다.', image: '2026-11-27-string-default' },
      { text: '변경 관리의 게시 이름은 직접 넣을 때만 남고, 비우면 변경 종류가 보입니다.', image: '2026-11-27-publish-history' },
    ],
  },
  {
    date: '2026-11-26',
    items: [
      { text: '설정 탭을 서비스 연결·일반·접속·플레이어·푸시 알림 다섯 개로 묶었습니다.', image: '2026-11-26-settings-tabs' },
      { text: '우편 보관 기간은 우편 설정으로, 매치 로비 초대 제한은 매치 로비의 설정 탭으로 옮겼습니다.', image: '2026-11-26-mail-keep' },
      { text: '구매 내역이 결제·보상 메뉴로 옮겨졌습니다.', image: '2026-11-26-purchases-menu' },
    ],
  },
  {
    date: '2026-11-25',
    items: [
      '테스트 플레이어를 정할 수 있습니다. 점검·버전 통과, 순위·통계 제외, 원격 설정 시험값, 시험 우편 받기 권한을 줍니다.',
      { text: '우편 발송 대상에 시험 발송이 생겼습니다.', image: '2026-11-25-test-mail' },
      { text: '설정 › 일반에 플레이어 전체 초기화가 생겼습니다. 마스터만, 점검 중에만 쓸 수 있습니다.', image: '2026-11-25-reset-all' },
      { text: '개별 우편 목록에서 안 받은 우편을 골라 지울 수 있습니다.', image: '2026-11-25-mail-delete' },
      { text: '대시보드에 최근 7일 환불 건수와 금액이 보입니다.', image: '2026-11-25-dashboard-refunds' },
      { text: '플레이어 상세에서 약관 동의 기록을 볼 수 있습니다.', image: '2026-11-25-legal-consents' },
    ],
  },
  {
    date: '2026-11-24',
    items: [
      '우편 내역에서 줄을 누르면 제목·본문 전체와 언어별 내용이 보입니다.',
      '설정에 점검·최소 버전, 탈퇴 유예 기간, 프로젝트 기본 언어가 생겼습니다.',
      '고객센터에 약관·방침 탭이, 고객센터 웹에 계정 삭제 화면이 생겼습니다.',
    ],
  },
  {
    date: '2026-11-23',
    items: [
      '데이터 필드를 리스트·딕셔너리 타입으로 만들 수 있습니다.',
      '아이템 카탈로그에 리스트·딕셔너리 칸도 자동 지급으로 등록할 수 있습니다.',
      '아이템마다 지급 방식이 보이고, 받기에 실패할 아이템은 우편·쿠폰에서 미리 알려 줍니다.',
    ],
  },
  {
    date: '2026-11-16',
    items: [
      '서비스 연결 › Supabase 에서 클래스 생성기 토큰을 발급할 수 있습니다.',
      '휴대폰에서 창의 입력칸이 화면 자판에 가려지지 않습니다.',
    ],
  },
  {
    date: '2026-11-13',
    items: ['휴대폰에서 표가 옆으로 밀리지 않고 줄마다 카드로 보입니다.'],
  },
  {
    date: '2026-11-12',
    items: [
      '매치 보상 화면이 매치 기록으로 바뀌었습니다. 보상 없이 기록만 남깁니다.',
      '화면마다 달랐던 표 모양이 같아졌습니다.',
    ],
  },
  {
    date: '2026-11-10',
    items: [
      '좁은 화면에서는 위 띠의 버튼으로 메뉴를 여닫고, 넓은 화면에서는 메뉴를 접을 수 있습니다.',
      '마스터는 트루베이스 설정에서 구성원을 초대하고, 준비된 빈 프로젝트로 새 프로젝트를 시작할 수 있습니다.',
      '비밀번호는 임시 비밀번호로 초기화하고, 처음 들어올 때 새로 정합니다.',
    ],
  },
  {
    date: '2026-11-06',
    items: ['플레이어 데이터를 기본값으로 초기화할 수 있습니다.'],
  },
  {
    date: '2026-11-05',
    items: [
      '메뉴를 하는 일 기준으로 다시 묶었습니다.',
      '플레이어 이름을 누르면 어느 화면에서나 그 플레이어 상세로 갑니다.',
      '로그인이 7일 동안 유지됩니다.',
    ],
  },
  {
    date: '2026-11-02',
    items: ['모니터링에 서버 상태 화면이 생겼습니다. 데이터 전송량, 서버 함수 호출, 월간 활성 사용자, 저장 용량을 봅니다.'],
  },
  {
    date: '2026-10-30',
    items: [
      '설정에 푸시 알림 탭이 생겼고, 우편을 보낼 때 푸시 알림도 함께 보낼 수 있습니다.',
      '고객센터를 브라우저로 열어 구글·애플 로그인으로 문의하고 쿠폰을 등록할 수 있습니다.',
    ],
  },
]

/** 가장 최근 항목 날짜 — 메뉴 옆 점을 띄울지 가른다. */
export const LATEST_CHANGE = CHANGELOG[0]?.date ?? ''

const SEEN_KEY = 'truebase.changelogSeen'

/** 이 브라우저에서 마지막으로 본 항목 날짜. 저장소를 못 쓰면 빈 값(점이 뜬다). */
export function readSeenChange(): string {
  try { return window.localStorage.getItem(SEEN_KEY) ?? '' } catch { return '' }
}

export function markChangesSeen(): void {
  try { window.localStorage.setItem(SEEN_KEY, LATEST_CHANGE) } catch { /* 저장 못 하면 다음에도 점이 뜰 뿐이다 */ }
  window.dispatchEvent(new Event(SEEN_EVENT))
}

/** 「새 기능」 화면을 열면 메뉴의 점을 지우라고 알린다(같은 탭 안). */
export const SEEN_EVENT = 'truebase:changelog-seen'
