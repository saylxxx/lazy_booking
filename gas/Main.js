// ==========================================
// 2. Web 入口：doGet 提供 LIFF 導引頁，doPost 處理 API 與 Webhook
// ==========================================
function doGet(e) {
  resetRequestCache(false, false, Date.now());
  try {
    const params = (e && e.parameter) || {};
    const groupId = params.groupId || '';
    const openTab = params.openTab || '';
    const liffUrl = buildLiffCalendarUrl(groupId, openTab);
    const safeHref = liffUrl ? liffUrl.replace(/"/g, '&quot;') : '';

    const actionHtml = safeHref
      ? `<a class="btn" href="${safeHref}">前往 LINE 開啟排課月曆</a>`
      : `<div class="warn">尚未設定 LIFF_ID，請管理員於 GAS 指令碼屬性補齊 LIFF_ID。</div>`;

    const html = `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>課程排課月曆</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: flex; justify-content: center; align-items: center; padding: 24px; background: #F1F5F9; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0F172A; }
    .card { width: 100%; max-width: 420px; background: #FFFFFF; border-radius: 16px; padding: 28px 22px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08); text-align: center; }
    .icon { font-size: 40px; margin-bottom: 12px; }
    h1 { margin: 0 0 10px; font-size: 20px; color: #0F172A; }
    p { margin: 0 0 22px; font-size: 14px; line-height: 1.6; color: #475569; }
    .btn { display: inline-block; width: 100%; padding: 13px 16px; border-radius: 10px; background: #06C755; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; }
    .warn { background: #FEF3C7; color: #92400E; padding: 12px; border-radius: 8px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">📅</div>
    <h1>請透過 LINE 開啟新版月曆</h1>
    <p>排課月曆已升級為 LINE LIFF 靜態網頁版本，請點擊下方按鈕以您的 LINE 身分安全登入並檢視課表。</p>
    ${actionHtml}
  </div>
</body>
</html>`;

    return HtmlService.createHtmlOutput(html)
      .setTitle('課程排課月曆')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  } finally {
    clearRequestCache();
  }
}

function doPost(e) {
  const reqStartedAt = Date.now();
  const isColdStart = !_GAS_INSTANCE_WARM;
  _GAS_INSTANCE_WARM = true;
  resetRequestCache(false, isColdStart, reqStartedAt);

  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    if (body && (body.action || body.apiAction) && !Array.isArray(body.events)) {
      if (body.perf === true) {
        enableRequestPerf();
      }
      return handleCalendarApiPost(body);
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) {
      logError('', 'doPost', 'Lock timeout while processing webhook events', raw);
      return ContentService.createTextOutput(JSON.stringify({ status: 'busy' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    try {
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
  } finally {
    clearRequestCache();
  }

  return ContentService.createTextOutput(JSON.stringify({ status: 'ok' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function attachPerfIfEnabled_(respObj, payload) {
  if (payload && payload.perf === true && isRequestPerfEnabled()) {
    const report = buildPerfReport();
    if (report) {
      respObj._perf = report;
    }
  }
  return respObj;
}

function handleCalendarApiPost(payload) {
  const action = (payload && (payload.action || payload.apiAction)) || '';
  const perfRequested = Boolean(payload && payload.perf === true);
  const ownsReqScope = !isRequestCacheActive();
  if (ownsReqScope) {
    const isColdStart = !_GAS_INSTANCE_WARM;
    _GAS_INSTANCE_WARM = true;
    resetRequestCache(perfRequested, isColdStart, Date.now());
  } else if (perfRequested) {
    enableRequestPerf();
  }

  try {
    const authStartedAt = Date.now();
    let verifiedUserId = null;
    try {
      verifiedUserId = resolveVerifiedUserId(payload);
    } catch (authErr) {
      setPerfAuthMs(Date.now() - authStartedAt);
      if (authErr && authErr.message === 'AUTH_INVALID_TOKEN') {
        return jsonResponse(attachPerfIfEnabled_({
          ok: false,
          errorCode: 'AUTH_INVALID_TOKEN',
          message: '登入已過期，請重新驗證',
          error: '登入已過期，請重新驗證'
        }, payload));
      }
      throw authErr;
    }

    if (!verifiedUserId) {
      setPerfAuthMs(Date.now() - authStartedAt);
      return jsonResponse(attachPerfIfEnabled_({
        ok: false,
        errorCode: 'AUTH_INVALID_TOKEN',
        message: '登入已過期，請重新驗證',
        error: '登入已過期，請重新驗證'
      }, payload));
    }

    const requestedGroupId = String(payload.groupId || '').trim();
    const resolvedDisplayName = payload._verifiedName || payload.displayName || '';

    // LIFF 進入自動靜默報到：若帶入已登記的 groupId 且該使用者尚未建檔（或為 left），靜默入列為 pending
    if (requestedGroupId && !isTempCoachId(verifiedUserId) && isGroupRegistered(requestedGroupId)) {
      const existingMember = getUser(requestedGroupId, verifiedUserId);
      if (!existingMember || existingMember.status !== 'active') {
        const memberName = resolvedDisplayName || fetchGroupMemberName(requestedGroupId, verifiedUserId);
        const finalName = (memberName && memberName !== '群組成員')
          ? memberName
          : ((existingMember && existingMember.displayName) || '群組成員');
        upsertUser(requestedGroupId, verifiedUserId, finalName, 'pending', 'active', false, false);
      }
    }

    const grpRes = resolveActiveGroupForUser(verifiedUserId, requestedGroupId);
    setPerfAuthMs(Date.now() - authStartedAt);

    if (action === 'getPersonalSchedule' || action === 'apiGetPersonalSchedule') {
      // 允許在 NEED_SELECT（多群組尚未選定單一群組）時直接讀取個人跨群組總課表
      const personalData = apiGetPersonalSchedule(verifiedUserId, payload.yearMonth || payload.monthStr);
      if (personalData && personalData.ok === false && personalData.errorCode) {
        return jsonResponse(attachPerfIfEnabled_({
          ok: false,
          errorCode: personalData.errorCode,
          message: personalData.message || '讀取個人總課表失敗',
          error: personalData.message || '讀取個人總課表失敗'
        }, payload));
      }
      return jsonResponse(attachPerfIfEnabled_({
        ok: true,
        activeGroupId: grpRes.groupId || requestedGroupId || '',
        groups: grpRes.groups || (personalData && personalData.groups) || [],
        data: personalData
      }, payload));
    }

    if (grpRes.status === 'NO_GROUP') {
      return jsonResponse(attachPerfIfEnabled_({
        ok: false,
        errorCode: 'NO_GROUP',
        message: '請先在 LINE 群組中啟用機器人並完成登記或成員報到',
        error: '請先在 LINE 群組中啟用機器人並完成登記或成員報到'
      }, payload));
    }
    if (grpRes.status === 'NEED_SELECT') {
      return jsonResponse(attachPerfIfEnabled_({
        ok: true,
        needSelectGroup: true,
        groups: grpRes.groups
      }, payload));
    }

    const resolvedGroupId = grpRes.groupId;

    // 寫入型請求的冪等防重複檢查（避免 Timeout 重試導致重複寫入）
    const writeActions = [
      'saveStudentMonthChanges', 'apiSaveStudentMonthChanges',
      'saveScheduleSettings', 'apiSaveScheduleSettings',
      'saveMyEmoji', 'apiSaveMyEmoji',
      'bookSlot', 'apiBookSlot',
      'cancelOrReschedule', 'apiCancelOrRescheduleSlot',
      'importScheduleText', 'apiImportScheduleText',
      'undoScheduleAction', 'apiUndoScheduleAction',
      'batchUpdateGroupMembers', 'apiBatchUpdateGroupMembers',
      'syncGroupName', 'apiSyncGroupName',
      'createTempCoach', 'apiCreateTempCoach',
      'deleteTempCoach', 'apiDeleteTempCoach',
      'adminAssignSlot', 'apiAdminAssignSlot',
      'adminUnassignSlot', 'apiAdminUnassignSlot',
      'bindTempCoach', 'apiBindTempCoach'
    ];
    if (payload.reqId && writeActions.includes(action)) {
      const cachedResp = CacheService.getScriptCache().get('req_' + payload.reqId);
      if (cachedResp) {
        if (perfRequested) {
          try {
            const parsedCached = JSON.parse(cachedResp);
            return jsonResponse(attachPerfIfEnabled_(parsedCached, payload));
          } catch (e) {}
        }
        return ContentService.createTextOutput(cachedResp).setMimeType(ContentService.MimeType.JSON);
      }
    }

    let data = null;
    switch (action) {
      case 'getMonthData':
      case 'apiGetMonthData':
        data = apiGetMonthData(
          resolvedGroupId,
          verifiedUserId,
          resolvedDisplayName,
          payload.monthStr || payload.yearMonth,
          payload.autoJump === true,
          payload.includeExportText === true
        );
        break;
      case 'getExportText':
      case 'apiGetExportText':
        data = apiGetExportText(resolvedGroupId, verifiedUserId, payload.yearMonth || payload.monthStr);
        break;
      case 'saveStudentMonthChanges':
      case 'apiSaveStudentMonthChanges':
        data = apiSaveStudentMonthChanges(resolvedGroupId, verifiedUserId, payload.monthStr, payload.weeklyOverrides, payload.dailyMax, payload.changes, payload.notifyGroup);
        break;
      case 'saveScheduleSettings':
      case 'apiSaveScheduleSettings':
        data = apiSaveScheduleSettings(resolvedGroupId, verifiedUserId, payload.startHour, payload.endHour, payload.defaultWeeklyMax, payload.dailyMax, payload.trainerEmojis, payload.currentMonthStr);
        break;
      case 'saveMyEmoji':
      case 'apiSaveMyEmoji':
        data = apiSaveMyEmoji(resolvedGroupId, verifiedUserId, resolvedDisplayName, payload.emoji, payload.currentMonthStr);
        break;
      case 'bookSlot':
      case 'apiBookSlot':
        data = apiBookSlot(resolvedGroupId, verifiedUserId, resolvedDisplayName, payload.monthStr, payload.dateStr, payload.hour);
        break;
      case 'cancelOrReschedule':
      case 'apiCancelOrRescheduleSlot':
        data = apiCancelOrRescheduleSlot(resolvedGroupId, verifiedUserId, resolvedDisplayName, payload.monthStr, payload.oldDate, payload.oldHour, payload.newDate, payload.newHour);
        break;
      case 'importScheduleText':
      case 'apiImportScheduleText':
        data = apiImportScheduleText(resolvedGroupId, verifiedUserId, payload.monthStr, payload.rawText, payload.dryRun === true);
        break;
      case 'undoScheduleAction':
      case 'apiUndoScheduleAction':
        data = apiUndoScheduleAction(resolvedGroupId, verifiedUserId, payload.undoId, payload.monthStr);
        break;
      case 'getGroupMembers':
      case 'apiGetGroupMembers':
        data = apiGetGroupMembers(resolvedGroupId, verifiedUserId);
        break;
      case 'batchUpdateGroupMembers':
      case 'apiBatchUpdateGroupMembers':
        data = apiBatchUpdateGroupMembers(resolvedGroupId, verifiedUserId, payload.updates);
        break;
      case 'syncGroupName':
      case 'apiSyncGroupName':
        data = apiSyncGroupName(resolvedGroupId, verifiedUserId);
        break;
      case 'getTempCoaches':
      case 'apiGetTempCoaches':
        data = apiGetTempCoaches(resolvedGroupId, verifiedUserId, payload.monthStr || payload.yearMonth || payload.currentMonthStr);
        break;
      case 'createTempCoach':
      case 'apiCreateTempCoach':
        data = apiCreateTempCoach(resolvedGroupId, verifiedUserId, payload.displayName, payload.emoji, payload.currentMonthStr || payload.monthStr);
        break;
      case 'deleteTempCoach':
      case 'apiDeleteTempCoach':
        data = apiDeleteTempCoach(resolvedGroupId, verifiedUserId, payload.tempCoachId, payload.currentMonthStr || payload.monthStr);
        break;
      case 'adminAssignSlot':
      case 'apiAdminAssignSlot':
        data = apiAdminAssignSlot(
          resolvedGroupId,
          verifiedUserId,
          payload.monthStr || payload.yearMonth,
          payload.date || payload.dateStr,
          payload.hour,
          payload.targetCoachId
        );
        break;
      case 'adminUnassignSlot':
      case 'apiAdminUnassignSlot':
        data = apiAdminUnassignSlot(
          resolvedGroupId,
          verifiedUserId,
          payload.monthStr || payload.yearMonth,
          payload.date || payload.dateStr,
          payload.hour
        );
        break;
      case 'bindTempCoach':
      case 'apiBindTempCoach':
        data = apiBindTempCoach(
          resolvedGroupId,
          verifiedUserId,
          payload.tempCoachId,
          payload.realCoachId,
          payload.monthStr || payload.yearMonth || payload.currentMonthStr
        );
        break;
      case 'runSelfTestsBatch':
      case 'apiRunSelfTestsBatch':
        data = apiRunSelfTestsBatch(
          resolvedGroupId,
          verifiedUserId,
          payload.start,
          payload.end,
          payload.softTimeoutMs
        );
        break;
      default:
        throw new Error('未知的月曆操作：' + action);
    }

    if (data && data.needSelectGroup === true) {
      return jsonResponse(attachPerfIfEnabled_({ ok: true, needSelectGroup: true, groups: data.groups || [] }, payload));
    }
    if (data && data.ok === false && data.errorCode) {
      const errResp = {
        ok: false,
        errorCode: data.errorCode,
        message: data.message || '操作失敗',
        error: data.message || '操作失敗'
      };
      if (data.conflictTarget) errResp.conflictTarget = data.conflictTarget;
      if (Array.isArray(data.conflicts)) errResp.conflicts = data.conflicts;
      if (data.authDebug && typeof data.authDebug === 'object') errResp.authDebug = data.authDebug;
      return jsonResponse(attachPerfIfEnabled_(errResp, payload));
    }

    const respObj = {
      ok: true,
      activeGroupId: resolvedGroupId,
      groups: grpRes.groups,
      data: data
    };
    const jsonStrWithoutPerf = JSON.stringify(respObj);
    if (payload.reqId && writeActions.includes(action)) {
      try {
        if (jsonStrWithoutPerf.length < 90000) {
          CacheService.getScriptCache().put('req_' + payload.reqId, jsonStrWithoutPerf, 300);
        }
      } catch (e) {}
    }

    if (perfRequested) {
      attachPerfIfEnabled_(respObj, payload);
      return jsonResponse(respObj);
    }

    return ContentService.createTextOutput(jsonStrWithoutPerf)
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    const safeLogPayload = payload ? Object.assign({}, payload, { idToken: payload.idToken ? '[REDACTED]' : '' }) : {};
    logError((payload && payload.groupId) || '', 'CAL_API_' + action, err.toString(), JSON.stringify(safeLogPayload));
    const msg = (err && err.message) ? err.message : String(err);
    return jsonResponse(attachPerfIfEnabled_({
      ok: false,
      errorCode: msg === 'AUTH_INVALID_TOKEN' ? 'AUTH_INVALID_TOKEN' : 'API_ERROR',
      message: msg,
      error: msg
    }, payload));
  } finally {
    if (ownsReqScope) {
      clearRequestCache();
    }
  }
}

// ==========================================
// 3. LIFF ID Token 驗證與舊版裝置簽章相容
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

function resolveVerifiedUserId(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  // 1. 優先驗證 LIFF ID Token
  if (payload.idToken) {
    const verified = verifyLiffIdToken(payload.idToken);
    payload._verifiedName = verified.name || '';
    return verified.userId;
  }

  // 2. 過渡相容：舊版 userId + sig / deviceAuthToken 簽章驗證
  const legacySig = payload.sig || payload.deviceAuthToken || '';
  if (payload.groupId && payload.userId && legacySig) {
    const expected = signDeviceCredential(payload.groupId, payload.userId);
    if (legacySig === expected) {
      return payload.userId;
    }
    throw new Error('AUTH_INVALID_TOKEN');
  }

  return null;
}
