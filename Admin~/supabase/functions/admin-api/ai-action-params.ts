// 자동 생성 — scripts/gen-ai-params.mjs 가 index.ts 에서 뽑는다. 손으로 고치지 않는다.
// 값의 꼴: "string" 필수 글자 · "string?" 선택 글자 · "boolean?" 참이면 켜짐 · "integer a~b" 정수 · "any" 꼴을 코드가 따로 본다.
// via: 인자를 넘겨받는 함수 — 그 안에서 읽는 인자는 여기 없다.
export const AI_ACTION_PARAMS: Record<string, { params: Record<string, string>; via?: string[] }> = {
  "activity.stats": {
    "params": {
      "signupPlatform": "string?",
      "days": "integer 7~365"
    }
  },
  "aiPending.approve": {
    "params": {
      "id": "any"
    },
    "via": [
      "Number",
      "userDataBefore",
      "handleAction"
    ]
  },
  "aiPending.get": {
    "params": {
      "id": "any"
    },
    "via": [
      "Number"
    ]
  },
  "aiPending.getCount": {
    "params": {}
  },
  "aiPending.list": {
    "params": {
      "status": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "aiPending.reject": {
    "params": {
      "id": "any"
    },
    "via": [
      "Number"
    ]
  },
  "appGate.get": {
    "params": {}
  },
  "appGate.update": {
    "params": {
      "expectedUpdatedAt": "string?",
      "maintenanceEnabled": "boolean?",
      "maintenanceLocalized": "any"
    }
  },
  "audit.list": {
    "params": {
      "search": "string?",
      "category": "string?",
      "startDate": "string?",
      "endDate": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "via": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "auth.activateProject": {
    "params": {
      "hubToken": "string",
      "displayName": "string?",
      "color": "string?"
    },
    "via": [
      "hubVerify"
    ]
  },
  "auth.consoleColor": {
    "params": {}
  },
  "auth.consoleLook": {
    "params": {}
  },
  "auth.googleLogin": {
    "params": {
      "idToken": "string"
    },
    "via": [
      "verifyGoogleIdToken"
    ]
  },
  "auth.hubLogin": {
    "params": {
      "hubToken": "string",
      "client": "any"
    },
    "via": [
      "issueSessionToken"
    ]
  },
  "bannedWords.add": {
    "params": {
      "kind": "string",
      "words": "any"
    }
  },
  "bannedWords.delete": {
    "params": {
      "kind": "string",
      "words": "any"
    }
  },
  "bannedWords.list": {
    "params": {}
  },
  "ccu.stats": {
    "params": {}
  },
  "chat.channels": {
    "params": {}
  },
  "chat.deleteMessage": {
    "params": {
      "id": "string"
    },
    "via": [
      "Number"
    ]
  },
  "chat.messages": {
    "params": {
      "accountId": "string?",
      "search": "string?",
      "includeDeleted": "boolean?",
      "pageSize": "integer 1~100",
      "page": "any",
      "order": "any",
      "channelId": "any"
    },
    "via": [
      "sanitizeSearchTerm"
    ]
  },
  "chat.mute": {
    "params": {
      "accountId": "string",
      "channelId": "string?",
      "reason": "string?",
      "minutes": "any"
    }
  },
  "chat.mutes": {
    "params": {
      "pageSize": "integer 1~100",
      "page": "any",
      "order": "any"
    }
  },
  "chat.notice": {
    "params": {
      "channelId": "string",
      "content": "string",
      "serverId": "string?"
    }
  },
  "chat.stats": {
    "params": {
      "days": "integer 1~365"
    }
  },
  "chat.unmute": {
    "params": {
      "id": "string"
    },
    "via": [
      "Number"
    ]
  },
  "coupons.codes": {
    "params": {
      "id": "string",
      "all": "boolean?"
    }
  },
  "coupons.create": {
    "params": {
      "kind": "string",
      "title": "string",
      "content": "string?",
      "category": "string?",
      "code": "string?",
      "prefix": "string?",
      "isActive": "boolean?",
      "items": "any",
      "expiresAt": "any",
      "mailExpiresDays": "any",
      "maxUses": "any",
      "randomLen": "any",
      "quantity": "any"
    }
  },
  "coupons.delete": {
    "params": {
      "id": "string"
    }
  },
  "coupons.list": {
    "params": {
      "search": "string?"
    }
  },
  "coupons.update": {
    "params": {
      "id": "string",
      "title": "string",
      "content": "string?",
      "category": "string?",
      "isActive": "boolean?",
      "items": "any",
      "expiresAt": "any",
      "mailExpiresDays": "any",
      "maxUses": "any"
    }
  },
  "dashboard.stats": {
    "params": {}
  },
  "dataFields.add": {
    "params": {
      "name": "string",
      "type": "string",
      "defaultValue": "string?",
      "description": "string?"
    }
  },
  "dataFields.update": {
    "params": {
      "name": "string",
      "defaultValue": "string?",
      "fieldType": "string?"
    }
  },
  "dataLogs.list": {
    "params": {
      "accountId": "string?",
      "search": "string?",
      "source": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "startDate": "any",
      "endDate": "any",
      "fields": "any",
      "order": "any",
      "sortKey": "any"
    },
    "via": [
      "sanitizeSearchTerm"
    ]
  },
  "dataManagement.searchPlayers": {
    "params": {
      "search": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "friends.overview": {
    "params": {
      "accountId": "string"
    }
  },
  "friends.settingsGet": {
    "params": {}
  },
  "friends.settingsUpdate": {
    "params": {
      "maxFriends": "integer 1~1000",
      "maxPendingSent": "integer 1~500",
      "requestCooldownSeconds": "integer 0~300"
    }
  },
  "game.settingsGet": {
    "params": {}
  },
  "game.settingsUpdate": {
    "params": {
      "timeZone": "string?",
      "defaultLanguage": "string?",
      "withdrawalDelayDays": "any",
      "guestInactiveDays": "any",
      "webWithdrawal": "any",
      "playnanoo": "any"
    }
  },
  "gameItems.columns": {
    "params": {}
  },
  "gameItems.delete": {
    "params": {
      "key": "string"
    }
  },
  "gameItems.list": {
    "params": {
      "search": "string?"
    }
  },
  "gameItems.upsert": {
    "params": {
      "key": "string",
      "source": "string?",
      "displayName": "string?"
    }
  },
  "gameItems.usage": {
    "params": {
      "keys": "any"
    }
  },
  "generator.getOpenApi": {
    "params": {}
  },
  "generator.getRemoteConfig": {
    "params": {}
  },
  "jobs.list": {
    "params": {}
  },
  "leaderboard.columns": {
    "params": {
      "code": "string"
    }
  },
  "leaderboard.deleteScore": {
    "params": {
      "code": "string",
      "accountId": "string",
      "rotationCount": "any"
    }
  },
  "leaderboard.list": {
    "params": {}
  },
  "leaderboard.rotate": {
    "params": {
      "code": "string"
    }
  },
  "leaderboard.scores": {
    "params": {
      "code": "string",
      "search": "string?",
      "pageSize": "integer 1~100",
      "rotationCount": "any",
      "serverId": "any",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "leaderboard.setPlayerData": {
    "params": {
      "code": "string",
      "accountId": "string",
      "data": "any",
      "rotationCount": "any"
    }
  },
  "leaderboard.setScore": {
    "params": {
      "code": "string",
      "accountId": "string",
      "score": "any",
      "rotationCount": "any"
    }
  },
  "leaderboardFields.add": {
    "params": {
      "name": "string",
      "type": "string",
      "defaultValue": "string?"
    }
  },
  "leaderboardFields.update": {
    "params": {
      "name": "string",
      "defaultValue": "string?"
    }
  },
  "legal.delete": {
    "params": {}
  },
  "legal.list": {
    "params": {
      "kind": "string"
    }
  },
  "legal.publish": {
    "params": {}
  },
  "legal.save": {
    "params": {
      "kind": "string",
      "effectiveDate": "string",
      "body": "string?",
      "localized": "any",
      "id": "any"
    }
  },
  "legalConsents.list": {
    "params": {
      "accountId": "string"
    }
  },
  "mails.closeBatch": {
    "params": {
      "batchId": "string"
    }
  },
  "mails.createSchedule": {
    "params": {
      "scheduleType": "string",
      "mode": "string",
      "title": "string",
      "scheduledAt": "string?",
      "content": "string?",
      "category": "string?",
      "repeatUnit": "string?",
      "openForNew": "boolean?",
      "expiresDays": "integer 1~3650",
      "accountIds": "any",
      "serverId": "any",
      "items": "any",
      "localized": "any",
      "repeatTime": "any",
      "repeatDow": "any",
      "repeatDom": "any",
      "push": "any",
      "pushIsAd": "any"
    }
  },
  "mails.deleteCategory": {
    "params": {
      "key": "string"
    }
  },
  "mails.deleteMails": {
    "params": {
      "mailIds": "any"
    }
  },
  "mails.deleteSchedule": {
    "params": {
      "id": "string"
    }
  },
  "mails.getBatchDetail": {
    "params": {
      "batchId": "string"
    }
  },
  "mails.getBatches": {
    "params": {
      "search": "string?",
      "category": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "mails.getCategories": {
    "params": {}
  },
  "mails.getRecipientCount": {
    "params": {
      "mode": "string",
      "serverId": "any"
    }
  },
  "mails.getRecords": {
    "params": {
      "search": "string?",
      "status": "string?",
      "category": "string?",
      "pageSize": "integer 1~100",
      "startDate": "any",
      "endDate": "any",
      "batchId": "any",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "mails.getSchedules": {
    "params": {}
  },
  "mails.getServers": {
    "params": {}
  },
  "mails.recallBatch": {
    "params": {
      "batchId": "string"
    }
  },
  "mails.send": {
    "params": {
      "mode": "string",
      "title": "string",
      "content": "string?",
      "category": "string?",
      "openForNew": "boolean?",
      "expiresDays": "integer 1~3650",
      "accountIds": "any",
      "serverId": "any",
      "items": "any",
      "localized": "any",
      "push": "any",
      "pushIsAd": "any"
    }
  },
  "mails.setScheduleActive": {
    "params": {
      "id": "string",
      "isActive": "boolean?"
    }
  },
  "mails.settingsGet": {
    "params": {}
  },
  "mails.settingsUpdate": {
    "params": {
      "expiredRetentionDays": "integer 0~30"
    }
  },
  "mails.upsertCategory": {
    "params": {
      "key": "string",
      "displayName": "string?"
    }
  },
  "maintenanceAllow.add": {
    "params": {
      "userId": "string",
      "note": "string?"
    }
  },
  "maintenanceAllow.list": {
    "params": {}
  },
  "maintenanceAllow.remove": {
    "params": {
      "userId": "string"
    }
  },
  "matchLobby.list": {
    "params": {
      "status": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "matchLobby.settingsGet": {
    "params": {}
  },
  "matchLobby.settingsUpdate": {
    "params": {
      "maxPendingInvitesReceived": "integer 1~200",
      "inviteCooldownSeconds": "integer 0~300",
      "lobbyExpireMinutes": "integer 1~1440"
    }
  },
  "matchRecords.player": {
    "params": {
      "accountId": "string",
      "gameCode": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "matchRewards.delete": {
    "params": {
      "gameCode": "string"
    }
  },
  "matchRewards.list": {
    "params": {}
  },
  "matchRewards.upsert": {
    "params": {
      "gameCode": "string",
      "mode": "string",
      "createOnly": "any"
    }
  },
  "operatorAccounts.list": {
    "params": {}
  },
  "operatorAccounts.remove": {
    "params": {
      "userId": "string"
    }
  },
  "operatorAccounts.set": {
    "params": {
      "userId": "string",
      "note": "string?",
      "maintenanceBypass": "any",
      "versionBypass": "any",
      "hideFromStats": "any",
      "configPreview": "any",
      "testRecipient": "any"
    }
  },
  "operators.delete": {
    "params": {
      "email": "string"
    }
  },
  "operators.list": {
    "params": {}
  },
  "operators.setDisabled": {
    "params": {
      "email": "string",
      "disabled": "boolean?"
    }
  },
  "operators.upsert": {
    "params": {
      "email": "string",
      "hubToken": "string",
      "displayName": "string?"
    }
  },
  "players.ban": {
    "params": {
      "accountId": "string",
      "bannedUntil": "string",
      "banMessage": "string?"
    }
  },
  "players.banInfo": {
    "params": {
      "accountId": "string"
    }
  },
  "players.coupons": {
    "params": {
      "accountId": "string"
    }
  },
  "players.getNames": {
    "params": {
      "accountIds": "any"
    }
  },
  "players.list": {
    "params": {
      "search": "string?",
      "bannedOnly": "boolean?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "players.profile": {
    "params": {
      "accountId": "string"
    }
  },
  "players.resetAll": {
    "params": {
      "projectName": "string?"
    }
  },
  "players.setDisplayName": {
    "params": {
      "accountId": "string",
      "displayName": "string"
    }
  },
  "players.unban": {
    "params": {
      "accountId": "string"
    }
  },
  "project.getConnection": {
    "params": {}
  },
  "project.issueGeneratorToken": {
    "params": {}
  },
  "purchaseProducts.delete": {
    "params": {
      "productId": "string"
    }
  },
  "purchaseProducts.list": {
    "params": {}
  },
  "purchaseProducts.set": {
    "params": {
      "productId": "string",
      "title": "string",
      "content": "string?",
      "items": "any",
      "localized": "any"
    }
  },
  "purchases.getRefundStatus": {
    "params": {}
  },
  "purchases.list": {
    "params": {
      "search": "string?",
      "accountId": "string?",
      "test": "string?",
      "refundedOnly": "boolean?",
      "all": "boolean?",
      "pageSize": "integer 1~100",
      "startDate": "any",
      "endDate": "any",
      "order": "any",
      "page": "any"
    },
    "via": [
      "sanitizeSearchTerm"
    ]
  },
  "purchases.syncRefunds": {
    "params": {}
  },
  "push.get": {
    "params": {}
  },
  "push.stats": {
    "params": {
      "days": "any"
    }
  },
  "push.updateAd": {
    "params": {
      "localized": "any",
      "titlePrefix": "any",
      "footer": "any"
    }
  },
  "push.updateTrigger": {
    "params": {
      "code": "string",
      "localized": "any",
      "title": "any",
      "body": "any"
    }
  },
  "remoteConfig.getOperatorValues": {
    "params": {}
  },
  "remoteConfig.list": {
    "params": {}
  },
  "remoteConfig.reorder": {
    "params": {
      "keys": "any"
    }
  },
  "remoteConfig.setDescription": {
    "params": {
      "key": "string",
      "description": "any"
    }
  },
  "remoteConfig.setFieldMeta": {
    "params": {
      "key": "string",
      "meta": "any"
    }
  },
  "remoteConfig.setOperatorValue": {
    "params": {
      "key": "string",
      "valueJson": "any"
    }
  },
  "remoteConfig.stageDelete": {
    "params": {
      "key": "string"
    }
  },
  "remoteConfig.stageItem": {
    "params": {
      "key": "string",
      "itemKey": "string",
      "itemValue": "any"
    }
  },
  "remoteConfig.stageItemDelete": {
    "params": {
      "key": "string",
      "itemKey": "string"
    }
  },
  "remoteConfig.stageMeta": {
    "params": {
      "key": "string",
      "enabled": "boolean?",
      "requiresAuth": "boolean?"
    }
  },
  "remoteConfig.stageNew": {
    "params": {
      "key": "string",
      "enabled": "boolean?",
      "requiresAuth": "boolean?"
    }
  },
  "reports.getPlayerSummary": {
    "params": {
      "accountId": "string"
    }
  },
  "reports.getReasons": {
    "params": {}
  },
  "reports.getTargets": {
    "params": {
      "days": "any"
    }
  },
  "reports.list": {
    "params": {
      "status": "string?",
      "accountId": "string?",
      "role": "string?",
      "pageSize": "integer 1~100",
      "page": "any",
      "sortKey": "any",
      "order": "any"
    }
  },
  "reports.setReasonLabel": {
    "params": {
      "code": "string",
      "label": "string?"
    }
  },
  "reports.setStatus": {
    "params": {
      "status": "string",
      "note": "string?",
      "ids": "any"
    }
  },
  "requestLimit.list": {
    "params": {}
  },
  "requestLimit.settingsGet": {
    "params": {}
  },
  "requestLimit.settingsUpdate": {
    "params": {
      "windowSeconds": "integer 1~600",
      "maxRequests": "integer 10~10000",
      "blockMinutes": "integer 1~1440",
      "enabled": "any"
    }
  },
  "requestLimit.unblock": {
    "params": {
      "key": "string"
    }
  },
  "revenue.stats": {
    "params": {
      "days": "integer 1~365"
    }
  },
  "schema.discardDraft": {
    "params": {
      "id": "any"
    }
  },
  "schema.getDraft": {
    "params": {}
  },
  "schema.getVersions": {
    "params": {}
  },
  "schema.publish": {
    "params": {
      "label": "any"
    }
  },
  "schema.revertVersion": {
    "params": {
      "versionId": "any"
    }
  },
  "schema.stage": {
    "params": {
      "feature": "string",
      "action": "string",
      "objectName": "string",
      "params": "any"
    }
  },
  "servers.list": {
    "params": {}
  },
  "servers.upsert": {
    "params": {
      "displayName": "string",
      "id": "string?",
      "serverCode": "string?",
      "allowTransfers": "boolean?"
    }
  },
  "session.me": {
    "params": {}
  },
  "settings.getConsole": {
    "params": {}
  },
  "settings.getStoreStatus": {
    "params": {}
  },
  "settings.setConsoleColor": {
    "params": {
      "color": "string?"
    }
  },
  "settings.setConsoleIdentity": {
    "params": {
      "displayName": "string?",
      "icon": "string?"
    }
  },
  "settings.setServerConfig": {
    "params": {
      "key": "string",
      "secretValue": "string?"
    }
  },
  "settings.setServiceEnabled": {
    "params": {
      "service": "string",
      "enabled": "any"
    }
  },
  "settings.syncAuth": {
    "params": {}
  },
  "support.get": {
    "params": {
      "ticketId": "string"
    }
  },
  "support.list": {
    "params": {
      "status": "string?",
      "accountId": "string?",
      "search": "string?",
      "categoryId": "integer 1~2147483647",
      "limit": "integer 1~100",
      "sortKey": "any",
      "order": "any"
    }
  },
  "support.reply": {
    "params": {
      "body": "string",
      "ticketId": "string"
    }
  },
  "support.setStatus": {
    "params": {
      "status": "string",
      "ticketId": "string"
    }
  },
  "supportCategories.list": {
    "params": {}
  },
  "supportCategories.setActive": {
    "params": {
      "id": "integer 1~2147483647",
      "isActive": "any"
    }
  },
  "supportCategories.upsert": {
    "params": {
      "name": "string",
      "id": "integer 1~2147483647",
      "sortOrder": "integer 0~10000",
      "localized": "any",
      "isActive": "any"
    }
  },
  "supportFaqs.delete": {
    "params": {
      "id": "integer 1~2147483647"
    }
  },
  "supportFaqs.list": {
    "params": {}
  },
  "supportFaqs.reorder": {
    "params": {
      "ids": "any"
    }
  },
  "supportFaqs.setActive": {
    "params": {
      "id": "integer 1~2147483647",
      "isActive": "any"
    }
  },
  "supportFaqs.upsert": {
    "params": {
      "question": "string",
      "answer": "string",
      "id": "integer 1~2147483647",
      "categoryId": "integer 1~2147483647",
      "sortOrder": "integer 0~10000",
      "localized": "any",
      "isActive": "any"
    }
  },
  "usage.stats": {
    "params": {}
  },
  "userData.columns": {
    "params": {}
  },
  "userData.get": {
    "params": {
      "accountId": "string"
    }
  },
  "userData.getRestorePreview": {
    "params": {
      "accountId": "string",
      "logId": "any"
    }
  },
  "userData.logs": {
    "params": {
      "accountId": "string",
      "limit": "integer 1~100"
    }
  },
  "userData.reset": {
    "params": {
      "accountId": "string"
    }
  },
  "userData.restore": {
    "params": {
      "accountId": "string",
      "columns": "any",
      "logId": "any"
    }
  },
  "userData.setDescription": {
    "params": {
      "colname": "string",
      "description": "string?"
    }
  },
  "userData.update": {
    "params": {
      "accountId": "string",
      "patch": "any"
    }
  },
  "withdrawals.cancel": {
    "params": {
      "accountId": "string"
    }
  },
  "withdrawals.deleteNow": {
    "params": {
      "accountId": "string"
    }
  },
  "withdrawals.list": {
    "params": {}
  }
};
