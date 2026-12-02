# 채팅

플레이어끼리 대화하는 기능입니다. 채널은 운영 콘솔에서 만들고, 게임은 구독해서 읽고 보내기만 합니다.

## 채널 종류 {#kinds}

| 종류 | 대화 범위 | 쓰임새 |
|------|-----------|--------|
| 전체 | 모든&nbsp;플레이어가&nbsp;같은&nbsp;방 | 외치기 |
| 서버 | 같은&nbsp;서버에&nbsp;있는&nbsp;플레이어끼리 | 서버 채팅 |

설치하면 외치기 채널 `shout`과 서버 채팅 채널 `server` 두 채널이 기본으로 들어 있습니다. 운영자가 이름·최대 글자 수·보관 기간을 바꾸거나 채널을 더 만들 수 있습니다.

대화가 갈리는 기준은 **서버가 정합니다.** 게임이 "어느 서버의 대화를 달라"고 지정할 수 없으므로, 다른 서버 대화를 들여다볼 방법이 없습니다.

## 새 메시지 받기 {#subscribe}

채팅창을 열 때 [구독](/guide/chat/subscribe)하고, 닫을 때 해제합니다. 구독하는 동안 SDK가 주기적으로 새 메시지를 확인해 콜백으로 넘깁니다.

```csharp
private ChatSubscription _sub;

void OpenChatWindow()
{
    var r = Supabase.SubscribeChat(new[] { "shout", "server" }, OnMessages);
    if (r.IsSuccess) _sub = r.Data;
}

void CloseChatWindow()
{
    _sub?.Dispose();
    _sub = null;
}
```

채널을 여러 개 구독해도 **서버에는 한 번만 요청**합니다. 조회 간격은 대화가 오갈 때 짧아지고 조용하면 길어집니다.

::: warning 구독은 반드시 해제하세요
`Dispose`를 부르지 않으면 채팅창을 닫아도 조회가 계속 돕니다. 씬을 떠날 때도 정리되도록 `OnDestroy`에 넣어 두세요.
:::

## 도배 제한과 채팅 차단 {#moderation}

두 가지가 따로 있습니다.

**채팅 간격**은 채널 설정입니다. 기본값 0이라 제한이 없고, 운영자가 값을 넣으면 그때부터 같은 사람의 연속 채팅을 막습니다.

**채팅 차단**은 특정 플레이어를 기간을 정해 막는 것입니다. 운영자가 운영 콘솔에서 지정하며, 전 채널 또는 특정 채널만 고를 수 있습니다.

둘 다 서버가 판정하므로 게임이 우회할 수 없습니다.

플레이어가 직접 막는 [차단](/guide/block/)도 있습니다. 차단한 플레이어의 메시지는 채널·로비 대화·귓속말 모두 그 사람에게 내려오지 않습니다.

## 친구와 귓속말 {#direct}

[친구](/guide/friend/) 사이의 1:1 대화입니다. 채널 구독 대상이 아니라 대화창을 열 때·주기적으로 [직접 조회](/guide/chat/fetch-direct)합니다. 친구가 아니면 보낼 수 없습니다.

## 로비 안에서만 보이는 대화 {#lobby}

[매치 로비](/guide/match-lobby/) 참가자끼리의 대화입니다. 로비 초대는 친구가 아니어도 되므로 귓속말로는 말이 안 통하는 조합이 생기는데, 그 자리를 이 대화가 채웁니다. 방이 취소·만료되면 함께 닫히고 하루 뒤 지워집니다.

## 메서드

| 메서드 | 설명 |
|--------|------|
| [`GetChatChannelsAsync`](/guide/chat/channels) | 사용 가능한 채널 목록 |
| [`SubscribeChat`](/guide/chat/subscribe) | 채널 구독 · 새 메시지 수신 |
| [`SendChatAsync`](/guide/chat/send) | 메시지 발송 |
| [`SendDirectChatAsync`](/guide/chat/send-direct) | 친구에게 귓속말 발송 |
| [`GetDirectChatAsync`](/guide/chat/fetch-direct) | 친구와의 대화 조회 |
| [`SendLobbyChatAsync`](/guide/chat/send-lobby) | 로비 대화 발송 |
| [`GetLobbyChatAsync`](/guide/chat/fetch-lobby) | 로비 대화 조회 |

채널 생성·설정, 대화 삭제, 채팅 차단은 운영 콘솔에서만 하므로 SDK에 없습니다.

::: info 지운 대화가 반영되는 시점
운영자가 지운 채팅은 화면에 이미 떠 있는 동안에는 그대로 남고, 플레이어가 채팅창을 다시 열 때 삭제 표시로 바뀝니다.
:::
