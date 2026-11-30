// ==========================================
// 2. Web 入口：doGet 提供月曆網頁，doPost 處理 API 與 Webhook
// ==========================================
function doGet(e) {
  const params = (e && e.parameter) || {};
  const token = params.token || '';
  let groupId = params.groupId || '';
  let userId = '';
  let deviceAuthToken = '';

  if (token) {
    const rawSess = CacheService.getScriptCache().get('cal_sess_' + token);
    if (rawSess) {
      try {
        const sess = JSON.parse(rawSess);
        groupId = sess.groupId || groupId;
        userId = sess.userId || '';
        if (groupId && userId) {
          deviceAuthToken = signDeviceCredential(groupId, userId);
        }
      } catch (err) {}
    }
  }

  const sessionPayload = {
    groupId: groupId,
    userId: userId,
    deviceAuthToken: deviceAuthToken,
    initialView: params.view || 'calendar',
    execUrl: getWebAppExecUrl()
  };

  const template = HtmlService.createTemplateFromFile('Calendar');
  template.sessionJson = JSON.stringify(sessionPayload).replace(/</g, '\\u003c');

  return template.evaluate()
    .setTitle('課程排課月曆')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    if (body && body.apiAction) {
      return handleCalendarApiPost(body);
    }

    const lock = LockService.getScriptLock();
    try {
      lock.waitLock(15000);
      const events = body.events || [];
      const cache = CacheService.getScriptCache();

      events.forEach(event => {
        const eventId = event.webhookEventId;
        if (eventId) {
          if (cache.get('evt_' + eventId)) return;
          cache.put('evt_' + eventId, '1', 300);
        }
        handleEvent(event);
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    logError('', 'doPost', err.toString(), e && e.postData ? e.postData.contents : '');
  }

  return ContentService.createTextOutput(JSON.stringify({ status: 'ok' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleCalendarApiPost(body) {
  try {
    const verifiedUserId = resolveVerifiedUserId(body.groupId, body.userId, body.deviceAuthToken);

    // 寫入型請求的冪等防重複檢查（避免 Timeout 重試導致重複寫入）
    const writeActions = ['saveStudentMonthChanges', 'saveScheduleSettings', 'saveMyEmoji', 'bookSlot', 'cancelOrReschedule', 'importScheduleText', 'undoScheduleAction'];
    if (body.reqId && writeActions.includes(body.apiAction)) {
      const cachedResp = CacheService.getScriptCache().get('req_' + body.reqId);
      if (cachedResp) {
        return ContentService.createTextOutput(cachedResp).setMimeType(ContentService.MimeType.JSON);
      }
    }

    let data = null;
    switch (body.apiAction) {
      case 'getMonthData':
        data = apiGetMonthData(body.groupId, verifiedUserId, body.displayName, body.monthStr, body.autoJump === true);
        break;
      case 'saveStudentMonthChanges':
        data = apiSaveStudentMonthChanges(body.groupId, verifiedUserId, body.monthStr, body.weeklyOverrides, body.dailyMax, body.changes, body.notifyGroup);
        break;
      case 'saveScheduleSettings':
        data = apiSaveScheduleSettings(body.groupId, verifiedUserId, body.startHour, body.endHour, body.defaultWeeklyMax, body.dailyMax, body.trainerEmojis, body.currentMonthStr);
        break;
      case 'saveMyEmoji':
        data = apiSaveMyEmoji(body.groupId, verifiedUserId, body.displayName, body.emoji, body.currentMonthStr);
        break;
      case 'bookSlot':
        data = apiBookSlot(body.groupId, verifiedUserId, body.displayName, body.monthStr, body.dateStr, body.hour);
        break;
      case 'cancelOrReschedule':
        data = apiCancelOrRescheduleSlot(body.groupId, verifiedUserId, body.displayName, body.monthStr, body.oldDate, body.oldHour, body.newDate, body.newHour);
        break;
      case 'importScheduleText':
        data = apiImportScheduleText(body.groupId, verifiedUserId, body.monthStr, body.rawText, body.dryRun === true);
        break;
      case 'undoScheduleAction':
        data = apiUndoScheduleAction(body.groupId, verifiedUserId, body.undoId, body.monthStr);
        break;
      default:
        throw new Error('未知的月曆操作：' + body.apiAction);
    }

    const jsonStr = JSON.stringify({ ok: true, data: data });
    if (body.reqId && writeActions.includes(body.apiAction)) {
      try {
        if (jsonStr.length < 90000) {
          CacheService.getScriptCache().put('req_' + body.reqId, jsonStr, 300);
        }
      } catch (e) {}
    }

    return ContentService.createTextOutput(jsonStr)
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    logError(body.groupId || '', 'CAL_API_' + body.apiAction, err.toString(), JSON.stringify(body));
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.message || err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// ==========================================
// 3. 裝置無感憑證簽章與驗證（零挑人機制）
// ==========================================
function getSigningSecret() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('DEVICE_SIGN_SECRET');
  if (!secret) {
    secret = Utilities.getUuid() + '_' + Utilities.getUuid();
    props.setProperty('DEVICE_SIGN_SECRET', secret);
  }
  return secret;
}

function signDeviceCredential(groupId, userId) {
  const raw = `${groupId}:${userId}:${getSigningSecret()}`;
  const sigBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw);
  return Utilities.base64EncodeWebSafe(sigBytes);
}

function resolveVerifiedUserId(groupId, userId, deviceAuthToken) {
  if (!groupId) {
    throw new Error('缺少群組資訊，請回到 LINE 群組輸入「管理」並點擊「📅 月曆」開啟。');
  }
  if (!userId) {
    throw new Error('SESSION_EXPIRED');
  }
  if (deviceAuthToken) {
    const expected = signDeviceCredential(groupId, userId);
    if (deviceAuthToken !== expected) {
      throw new Error('SESSION_EXPIRED');
    }
  }
  return userId;
}
