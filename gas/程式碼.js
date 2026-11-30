/** @OnlyCurrentDoc */
/**
 * 健身房課堂與排課管理 LINE Bot (Phase 3.3 完整版：效能提速・防洗版・今日下課選專項扣課・角色切換修復・一鍵復原・自動化測試)
 */

const SHEETS = {
  USERS: 'Users',
  COURSES: 'Courses',
  LEDGER: 'Ledger',
  LOGS: 'ErrorLogs',
  SCHED_CONFIG: 'ScheduleConfig',
  WEEKLY_RULES: 'WeeklyOverrides',
  SCHEDULES: 'Schedules'
};

const DEFAULT_COURSES = [
  { name: '重訓', isPool: false, lowThreshold: 3 },
  { name: '放鬆', isPool: false, lowThreshold: 3 },
  { name: '拳擊', isPool: false, lowThreshold: 3 },
  { name: '未分配', isPool: true, lowThreshold: 0 }
];

// ==========================================
// 1. 初始化試算表（僅於首次安裝或重置時執行，日常 API 不重複執行）
// ==========================================
function initSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const schemas = {
    [SHEETS.USERS]: ['group_id', 'user_id', 'display_name', 'role', 'status', 'updated_at', 'avatar_emoji'],
    [SHEETS.COURSES]: ['group_id', 'course_name', 'is_pool', 'low_threshold', 'is_active'],
    [SHEETS.LEDGER]: ['tx_id', 'timestamp', 'group_id', 'user_id', 'operator_name', 'tx_type', 'course_name', 'delta', 'note', 'ref_tx_id', 'schedule_id', 'webhook_event_id'],
    [SHEETS.LOGS]: ['timestamp', 'group_id', 'event_type', 'error_message', 'raw_payload'],
    [SHEETS.SCHED_CONFIG]: ['group_id', 'start_hour', 'end_hour', 'default_weekly_max', 'daily_max', 'fixed_blocks_json'],
    [SHEETS.WEEKLY_RULES]: ['group_id', 'week_start', 'max_sessions'],
    [SHEETS.SCHEDULES]: ['schedule_id', 'group_id', 'date', 'hour', 'status', 'trainer_id', 'trainer_name', 'course_name', 'updated_at', 'deducted_tx_id']
  };

  Object.keys(schemas).forEach(name => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(schemas[name]);
      sheet.getRange(1, 1, 1, schemas[name].length).setFontWeight('bold').setBackground('#f3f3f3');
      sheet.setFrozenRows(1);
    } else {
      const existingCols = sheet.getLastColumn();
      const targetCols = schemas[name].length;
      if (existingCols < targetCols) {
        const missing = schemas[name].slice(existingCols);
        sheet.getRange(1, existingCols + 1, 1, missing.length)
          .setValues([missing])
          .setFontWeight('bold')
          .setBackground('#f3f3f3');
      }
    }
  });

  ['工作表1', 'Sheet1'].forEach(defaultName => {
    const s = ss.getSheetByName(defaultName);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });
}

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

// ==========================================
// 4. LINE 事件路由與成員自動建檔
// ==========================================
function handleEvent(event) {
  const source = event.source || {};
  const groupId = source.groupId || source.roomId;

  if (!groupId) {
    if (event.replyToken && event.type === 'message') {
      replyMessages(event.replyToken, [{ type: 'text', text: '請將我邀請進「學生與教練的 LINE 群組」中使用喔！' }]);
    }
    return;
  }

  try {
    ensureDefaultCourses(groupId);

    if (event.type === 'join') {
      replyMessages(event.replyToken, [buildWelcomeCard()]);
      return;
    }
    if (event.type === 'memberJoined') {
      handleMemberJoined(groupId, event);
      return;
    }
    if (event.type === 'memberLeft') {
      handleMemberLeft(groupId, event);
      return;
    }
    if (event.type === 'postback') {
      handlePostback(groupId, event);
      return;
    }
    if (event.type === 'message' && event.message.type === 'text') {
      handleTextMessage(groupId, event);
      return;
    }
  } catch (err) {
    logError(groupId, event.type, err.toString(), JSON.stringify(event));
  }
}

function handleMemberJoined(groupId, event) {
  const members = (event.joined && event.joined.members) || [];
  const names = [];
  members.forEach(m => {
    if (!m.userId) return;
    const name = fetchGroupMemberName(groupId, m.userId);
    upsertUser(groupId, m.userId, name, 'trainer', 'active', false);
    names.push(name);
  });
  if (names.length > 0 && event.replyToken) {
    replyMessages(event.replyToken, [
      { type: 'text', text: `👋 歡迎 ${names.join('、')} 加入！（輸入「管理」開啟面板）` }
    ]);
  }
}

function handleMemberLeft(groupId, event) {
  const members = (event.left && event.left.members) || [];
  members.forEach(m => {
    if (m.userId) markUserLeft(groupId, m.userId);
  });
}

function ensureUserRegistered(groupId, userId, fallbackName) {
  let user = getUser(groupId, userId);
  if (user && user.status === 'active') return user;

  const latestName = fallbackName || fetchGroupMemberName(groupId, userId);
  if (!user) {
    user = upsertUser(groupId, userId, latestName, 'trainer', 'active', false);
  } else {
    user = upsertUser(groupId, userId, latestName !== '群組成員' ? latestName : user.displayName, user.role, 'active', false);
  }
  return user;
}

// ==========================================
// 5. LINE Postback 按鈕路由（含連點防抖、角色切換修復與今日專項扣課選單）
// ==========================================
function handlePostback(groupId, event) {
  const userId = event.source.userId;
  const params = parseQueryString(event.postback.data);
  const action = params.action;
  const cache = CacheService.getScriptCache();

  // 同一人 2 秒內連點同一動作防抖（開啟月曆與角色切換除外）
  if (action !== 'open_calendar' && action !== 'claim_role') {
    const debounceKey = `db_${groupId}_${userId}_${action}`;
    if (cache.get(debounceKey)) return;
    cache.put(debounceKey, '1', 2);
  }

  if (action === 'claim_role') {
    const targetRole = params.role;
    const name = fetchGroupMemberName(groupId, userId);
    const existingStudent = getGroupStudent(groupId);

    if (targetRole === 'student') {
      if (existingStudent && existingStudent.userId !== userId) {
        replyMessages(event.replyToken, [{ type: 'text', text: `⚠️ 學生已由「${existingStudent.displayName}」綁定` }], groupId);
        return;
      }
      upsertUser(groupId, userId, name, 'student', 'active', true);
      replyMessages(event.replyToken, [buildHubCard(groupId, userId, { text: `✅ 已綁定「${name}」為學生` })], groupId);
    } else {
      // 允許切換為教練（overwriteRole = true）
      upsertUser(groupId, userId, name, 'trainer', 'active', true);
      replyMessages(event.replyToken, [buildHubCard(groupId, userId, { text: `✅ 已切換「${name}」為教練` })], groupId);
    }
    return;
  }

  const user = ensureUserRegistered(groupId, userId);

  if (action === 'panel_hub') {
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], groupId);
    return;
  }
  if (action === 'sub_status') {
    replyMessages(event.replyToken, [buildStatusSubPanel(groupId, null)], groupId);
    return;
  }
  if (action === 'sub_schedule_overview') {
    replyMessages(event.replyToken, [buildScheduleOverviewCarousel(groupId, userId)], groupId);
    return;
  }
  if (action === 'export_week_text') {
    const monthParam = params.month || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    const includeOpen = params.open !== '0';
    const txt = generateFormattedMonthText(groupId, monthParam, includeOpen);
    replyMessages(event.replyToken, [{ type: 'text', text: txt }], groupId);
    return;
  }
  if (action === 'today_deduct_menu') {
    replyMessages(event.replyToken, [buildTodayDeductPickerCard(groupId, params.sched_id || '')], groupId);
    return;
  }
  if (action === 'sub_adjust') {
    replyMessages(event.replyToken, [buildAdjustSubPanel(groupId, null)], groupId);
    return;
  }
  if (action === 'sub_settings') {
    replyMessages(event.replyToken, [buildSettingsSubPanel(null)], groupId);
    return;
  }
  if (action === 'open_calendar') {
    const calUrl = buildPersonalCalendarUrl(groupId, userId, params.view || 'calendar');
    if (!calUrl) {
      replyMessages(event.replyToken, [{ type: 'text', text: '⚠️ 無法取得網頁網址，請確認已部署' }], groupId);
      return;
    }
    replyMessages(event.replyToken, [buildDirectCalendarLinkCard(user.displayName, calUrl)], groupId);
    return;
  }
  if (action === 'ack_schedule') {
    replyMessages(event.replyToken, [{ type: 'text', text: `✅ ${user.displayName} 已確認課表異動。` }], groupId);
    return;
  }
  if (action === 'delta') {
    handleDeltaAction(
      groupId,
      user,
      params.course,
      Number(params.val),
      params.force === '1',
      params.pool === '1',
      params.sched_id || '',
      event.webhookEventId,
      event.replyToken
    );
    return;
  }
  if (action === 'void') {
    handleVoidAction(groupId, user, params.tx_id, event.webhookEventId, event.replyToken);
    return;
  }
  if (action === 'history') {
    replyMessages(event.replyToken, [buildHistoryCard(groupId, 10)], groupId);
    return;
  }
  if (action === 'reclaim_prompt') {
    replyMessages(event.replyToken, [buildWelcomeCard()], groupId);
    return;
  }
  if (action === 'add_course_prompt') {
    if (user.role !== 'student') {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 新增專項僅限學生操作' }], groupId);
      return;
    }
    cache.put(`add_course_${groupId}_${userId}`, '1', 300);
    replyMessages(event.replyToken, [{ type: 'text', text: '✏️ 請直接輸入新專項名稱（例如：HYROX），或輸入「取消」：' }], groupId);
    return;
  }
  if (action === 'demo_seed') {
    if (user.role !== 'student') {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵測試僅限學生操作' }], groupId);
      return;
    }
    const initTx = generateTxId();
    appendLedgerRow(initTx, groupId, user, 'INIT', '重訓', 10, '一鍵測試開帳', '', '', event.webhookEventId);
    appendLedgerRow(initTx, groupId, user, 'INIT', '放鬆', 4, '一鍵測試開帳', '', '', event.webhookEventId);
    appendLedgerRow(initTx, groupId, user, 'INIT', '拳擊', 6, '一鍵測試開帳', '', '', event.webhookEventId);
    appendLedgerRow(initTx, groupId, user, 'INIT', '未分配', 12, '一鍵測試開帳', '', '', event.webhookEventId);
    const consumeTx = generateTxId();
    appendLedgerRow(consumeTx, groupId, user, 'CONSUME', '重訓', -1, '一鍵測試模擬扣課', '', '', event.webhookEventId);
    replyMessages(event.replyToken, [buildStatusSubPanel(groupId, { text: '🧪 已灌入測試資料' })], groupId);
    return;
  }
  if (action === 'reset_ask') {
    if (user.role !== 'student') {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵清空僅限學生操作' }], groupId);
      return;
    }
    replyMessages(event.replyToken, [buildSettingsSubPanel({ type: 'confirm_reset', text: '⚠️ 確定清空本群所有紀錄與排課？' })], groupId);
    return;
  }
  if (action === 'reset_confirm') {
    if (user.role !== 'student') {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵清空僅限學生操作' }], groupId);
      return;
    }
    initSheets();
    cleanupGroupData(groupId);
    ensureDefaultCourses(groupId);
    replyMessages(event.replyToken, [buildWelcomeCard()], groupId);
  }
}

// ==========================================
// 6. LINE 文字訊息處理（統一入口：「管理」）
// ==========================================
function handleTextMessage(groupId, event) {
  const rawText = event.message.text.trim();
  const userId = event.source.userId;
  const cache = CacheService.getScriptCache();

  const addFlagKey = `add_course_${groupId}_${userId}`;
  if (cache.get(addFlagKey)) {
    cache.remove(addFlagKey);
    if (['取消', 'cancel'].includes(rawText.toLowerCase())) {
      replyMessages(event.replyToken, [{ type: 'text', text: '❎ 已取消新增專項' }], groupId);
      return;
    }
    const cleanName = rawText.replace(/\s+/g, '');
    if (cleanName.length === 0 || cleanName.length > 10) {
      replyMessages(event.replyToken, [{ type: 'text', text: '⚠️ 專項名稱請在 1～10 字以內' }], groupId);
      return;
    }
    const exists = getActiveCourses(groupId).some(c => c.courseName.toLowerCase() === cleanName.toLowerCase());
    if (exists) {
      replyMessages(event.replyToken, [{ type: 'text', text: `⚠️「${cleanName}」已經存在` }], groupId);
      return;
    }
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.COURSES);
    sheet.appendRow([groupId, cleanName, false, 3, true]);
    invalidateGroupCache(groupId);
    replyMessages(event.replyToken, [buildAdjustSubPanel(groupId, { text: `✨ 已新增【${cleanName}】` })], groupId);
    return;
  }

  if (['管理', 'menu'].includes(rawText.toLowerCase())) {
    ensureUserRegistered(groupId, userId);
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], groupId);
    return;
  }

  const normalized = rawText.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  const tokens = normalized.split(/\s+/);
  if (tokens.length >= 2 && tokens.length % 2 === 0) {
    const activeNames = getActiveCourses(groupId).map(c => c.courseName);
    const pairs = [];
    let isBatchCmd = true;

    for (let i = 0; i < tokens.length; i += 2) {
      const cName = tokens[i];
      const numStr = tokens[i + 1].replace(/堂/g, '');
      if (!activeNames.includes(cName) || !/^[+-]?\d+$/.test(numStr)) {
        isBatchCmd = false;
        break;
      }
      const delta = Number(numStr);
      if (delta !== 0) pairs.push({ courseName: cName, delta });
    }

    if (isBatchCmd && pairs.length > 0) {
      const user = ensureUserRegistered(groupId, userId);
      if (user.role !== 'student') {
        replyMessages(event.replyToken, [{ type: 'text', text: '🔒 批次調整僅限學生操作' }], groupId);
        return;
      }
      const txId = generateTxId();
      const labels = [];
      pairs.forEach(p => {
        const txType = p.delta > 0 ? 'PURCHASE' : 'ADJUST';
        appendLedgerRow(txId, groupId, user, txType, p.courseName, p.delta, '快速批次輸入', '', '', event.webhookEventId);
        labels.push(`${p.courseName} ${p.delta > 0 ? '+' + p.delta : p.delta}`);
      });
      replyMessages(event.replyToken, [
        buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${labels.join('、')}`, voidTxId: txId })
      ], groupId);
    }
  }
}

// ==========================================
// 7. 月曆後端業務邏輯（讀取無鎖高速、寫入原子整批處理＋快照復原）
// ==========================================
function apiGetMonthData(groupId, userId, displayName, monthStr, autoJump) {
  if (!groupId || !userId) throw new Error('SESSION_EXPIRED');

  const user = ensureUserRegistered(groupId, userId, displayName);
  const hasStudent = !!getGroupStudent(groupId);
  const config = getScheduleConfig(groupId);
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  let targetMonth = monthStr || todayStr.slice(0, 7);

  const groupUsers = getActiveGroupUsers(groupId);
  const userTagMap = {};
  groupUsers.forEach(u => {
    userTagMap[u.userId] = u.avatarEmoji || u.displayName;
  });

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();

  // 教練首次進入未指定月份時，若本月今日起已無待認領空檔且下月有空檔，智慧跳轉至下月
  if (autoJump && !monthStr && user.role === 'trainer') {
    const curMonthPrefix = targetMonth;
    const dObj = new Date(Number(targetMonth.slice(0, 4)), Number(targetMonth.slice(5, 7)), 1, 12, 0, 0);
    const nextMonthPrefix = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}`;
    let hasCurOpen = false;
    let hasNextOpen = false;

    for (let i = 1; i < data.length; i++) {
      const r = data[i];
      if (r[1] !== groupId || r[4] !== 'OPEN') continue;
      const dStr = formatDateCell(r[2]);
      if (dStr.startsWith(curMonthPrefix) && dStr >= todayStr) hasCurOpen = true;
      if (dStr.startsWith(nextMonthPrefix)) hasNextOpen = true;
    }
    if (!hasCurOpen && hasNextOpen) {
      targetMonth = nextMonthPrefix;
    }
  }

  const monthDates = getMonthDateList(targetMonth);
  const firstSunday = getSundayStr(parseYmd(monthDates[0]));
  const lastSunday = getSundayStr(parseYmd(monthDates[monthDates.length - 1]));

  const relevantDatesSet = new Set();
  let curSun = firstSunday;
  while (curSun <= lastSunday) {
    getWeekDateList(curSun).forEach(d => relevantDatesSet.add(d));
    curSun = addDaysStr(curSun, 7);
  }

  const slots = {};
  const dayNotes = {};

  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    const dStr = formatDateCell(r[2]);
    if (!relevantDatesSet.has(dStr)) continue;
    const st = r[4];
    const hr = Number(r[3]);

    if (st === 'DAY_NOTE' && hr === -1) {
      dayNotes[dStr] = r[7] || '';
      continue;
    }

    if (st === 'OPEN' || st === 'BOOKED') {
      const tId = r[5] || '';
      const tName = r[6] || '';
      const tTag = (tId && userTagMap[tId]) ? userTagMap[tId] : tName;
      slots[`${dStr}_${hr}`] = {
        scheduleId: r[0],
        date: dStr,
        hour: hr,
        status: st,
        trainerId: tId,
        trainerName: tName,
        trainerTag: tTag
      };
    }
  }

  const wSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.WEEKLY_RULES);
  const wData = wSheet.getDataRange().getValues();
  const weeklyLimits = {};
  for (let i = 1; i < wData.length; i++) {
    if (wData[i][0] === groupId) {
      weeklyLimits[formatDateCell(wData[i][1])] = Number(wData[i][2]);
    }
  }

  const exportTextWithOpen = generateFormattedMonthTextFromRows(data, groupId, targetMonth, true, config, userTagMap);
  const exportTextBookedOnly = generateFormattedMonthTextFromRows(data, groupId, targetMonth, false, config, userTagMap);

  return {
    user: {
      userId: user.userId,
      displayName: user.displayName,
      role: user.role,
      avatarEmoji: user.avatarEmoji || '',
      deviceAuthToken: signDeviceCredential(groupId, user.userId)
    },
    hasStudent,
    trainers: groupUsers.filter(u => u.role === 'trainer'),
    config,
    monthStr: targetMonth,
    monthDates,
    weeklyLimits,
    slots,
    dayNotes,
    exportTextWithOpen,
    exportTextBookedOnly
  };
}

function saveUndoSnapshot(groupId, userId, label, slotEntries) {
  if (!slotEntries || slotEntries.length === 0) return '';
  const undoId = 'UNDO_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  const payload = {
    groupId,
    userId,
    label,
    entries: slotEntries
  };
  CacheService.getScriptCache().put('undo_' + undoId, JSON.stringify(payload), 600);
  return undoId;
}

function apiUndoScheduleAction(groupId, userId, undoId, monthStr, silentPush) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (!undoId) throw new Error('已超過復原時限或無可復原的操作。');
    const cache = CacheService.getScriptCache();
    const raw = cache.get('undo_' + undoId);
    if (!raw) throw new Error('復原連結已過期（超過 10 分鐘）或已使用過。');

    const snap = JSON.parse(raw);
    if (snap.groupId !== groupId) throw new Error('群組不符，無法執行復原。');

    const user = ensureUserRegistered(groupId, userId);
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(10, sheet.getLastColumn());
    const now = new Date();

    const rowIndexMap = {};
    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      if (data[i][1] === groupId) {
        const key = `${formatDateCell(data[i][2])}_${Number(data[i][3])}`;
        rowIndexMap[key] = i;
      }
    }

    snap.entries.forEach(ent => {
      const idx = rowIndexMap[ent.key];
      if (idx !== undefined) {
        const curRow = data[idx];
        if (curRow[4] !== ent.expectedAfterStatus || (curRow[5] || '') !== (ent.expectedAfterTrainerId || '')) {
          throw new Error(`時段 ${formatShortDate(ent.date)} ${padHour(ent.hour)} 已被其他人更新過，為避免覆蓋已中止復原。`);
        }
      }
    });

    snap.entries.forEach(ent => {
      const idx = rowIndexMap[ent.key];
      if (idx !== undefined) {
        data[idx][4] = ent.beforeStatus;
        data[idx][5] = ent.beforeTrainerId || '';
        data[idx][6] = ent.beforeTrainerName || '';
        data[idx][7] = ent.beforeCourseName || '未定';
        data[idx][8] = now;
      } else if (ent.beforeStatus && ent.beforeStatus !== 'NONE') {
        const newRow = [
          generateSchedId(),
          groupId,
          "'" + ent.date,
          Number(ent.hour),
          ent.beforeStatus,
          ent.beforeTrainerId || '',
          ent.beforeTrainerName || '',
          ent.beforeCourseName || '未定',
          now,
          ''
        ];
        data.push(newRow);
      }
    });

    sheet.getRange(1, 1, data.length, numCols).setValues(data);
    cache.remove('undo_' + undoId);

    const tag = user.avatarEmoji || user.displayName;
    if (!silentPush) {
      pushCompactTextToGroup(groupId, `↩️ ${tag} 已復原操作（${snap.label}）`);
    }

    const res = apiGetMonthData(groupId, userId, user.displayName, monthStr, false);
    res.toastMessage = `↩️ 已復原：${snap.label}`;
    return res;
  } finally {
    lock.releaseLock();
  }
}

function apiSaveMyEmoji(groupId, userId, displayName, emoji, currentMonthStr) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const user = ensureUserRegistered(groupId, userId, displayName);
    const cleanEmoji = String(emoji || '').trim();

    if (cleanEmoji.length > 8) {
      throw new Error('代表符號請控制在 8 個字元以內');
    }

    if (cleanEmoji) {
      const allUsers = getActiveGroupUsers(groupId);
      const conflict = allUsers.find(u => u.userId !== userId && u.avatarEmoji === cleanEmoji);
      if (conflict) {
        throw new Error(`符號「${cleanEmoji}」已被「${conflict.displayName}」使用，請換一個符號`);
      }
    }

    const uSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
    const uData = uSheet.getDataRange().getValues();
    for (let i = 1; i < uData.length; i++) {
      if (uData[i][0] === groupId && uData[i][1] === userId) {
        uSheet.getRange(i + 1, 7).setValue(cleanEmoji);
        break;
      }
    }
    invalidateUserCache(groupId);

    return apiGetMonthData(groupId, userId, user.displayName, currentMonthStr, false);
  } finally {
    lock.releaseLock();
  }
}

function apiSaveStudentMonthChanges(groupId, userId, monthStr, weeklyOverrides, dailyMax, changes, notifyGroup, silentPush) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const user = getUser(groupId, userId);
    if (!user || user.role !== 'student') throw new Error('僅限學生管理員可修改開放與禁排時段');

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(10, sheet.getLastColumn());
    const rowIndexMap = {};

    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      if (data[i][1] === groupId) {
        const key = `${formatDateCell(data[i][2])}_${Number(data[i][3])}`;
        rowIndexMap[key] = i;
      }
    }

    const simBookedByDay = {};
    const simBookedByWeek = {};
    const changeMap = {};
    (changes || []).forEach(ch => {
      changeMap[`${ch.date}_${ch.hour}`] = ch.status;
    });

    for (let i = 1; i < data.length; i++) {
      const r = data[i];
      if (r[1] !== groupId) continue;
      const dStr = formatDateCell(r[2]);
      const hr = Number(r[3]);
      const key = `${dStr}_${hr}`;
      const finalSt = changeMap[key] !== undefined ? changeMap[key] : r[4];
      if (finalSt === 'BOOKED') {
        simBookedByDay[dStr] = (simBookedByDay[dStr] || 0) + 1;
        const wk = getSundayStr(parseYmd(dStr));
        simBookedByWeek[wk] = (simBookedByWeek[wk] || 0) + 1;
      }
    }

    const config = getScheduleConfig(groupId);
    const targetDailyMax = (dailyMax !== undefined && dailyMax !== null) ? Number(dailyMax) : config.dailyMax;
    Object.keys(simBookedByDay).forEach(dStr => {
      if (simBookedByDay[dStr] > targetDailyMax) {
        throw new Error(`${formatShortDate(dStr)} 已有 ${simBookedByDay[dStr]} 堂預約，單日上限不可低於此數量`);
      }
    });

    if (weeklyOverrides && typeof weeklyOverrides === 'object') {
      Object.keys(weeklyOverrides).forEach(wkStart => {
        const newWMax = Number(weeklyOverrides[wkStart]);
        const curBooked = simBookedByWeek[wkStart] || 0;
        if (curBooked > newWMax) {
          throw new Error(`${formatShortDate(wkStart)} 當週已有 ${curBooked} 堂預約，週上限不可低於此數量`);
        }
      });
    }

    if (dailyMax !== undefined && dailyMax !== null) {
      updateDailyMax(groupId, targetDailyMax);
    }
    if (weeklyOverrides && typeof weeklyOverrides === 'object') {
      Object.keys(weeklyOverrides).forEach(wkStart => {
        upsertWeeklyMax(groupId, wkStart, Number(weeklyOverrides[wkStart]));
      });
    }

    const cancelledBookings = [];
    const undoEntries = [];
    const now = new Date();

    (changes || []).forEach(ch => {
      const key = `${ch.date}_${ch.hour}`;
      const idx = rowIndexMap[key];

      if (idx !== undefined) {
        const oldRow = data[idx];
        const oldStatus = oldRow[4];
        if (oldStatus === ch.status) return;

        if (oldStatus === 'BOOKED' && ch.status !== 'BOOKED') {
          cancelledBookings.push({
            date: ch.date,
            hour: ch.hour,
            trainerName: oldRow[6]
          });
        }

        undoEntries.push({
          key,
          date: ch.date,
          hour: ch.hour,
          beforeStatus: oldStatus,
          beforeTrainerId: oldRow[5] || '',
          beforeTrainerName: oldRow[6] || '',
          beforeCourseName: oldRow[7] || '未定',
          expectedAfterStatus: ch.status,
          expectedAfterTrainerId: ''
        });

        data[idx][4] = ch.status;
        data[idx][5] = '';
        data[idx][6] = '';
        data[idx][7] = '未定';
        data[idx][8] = now;
      } else if (ch.status === 'OPEN') {
        undoEntries.push({
          key,
          date: ch.date,
          hour: ch.hour,
          beforeStatus: 'BLOCKED',
          beforeTrainerId: '',
          beforeTrainerName: '',
          beforeCourseName: '未定',
          expectedAfterStatus: 'OPEN',
          expectedAfterTrainerId: ''
        });

        data.push([
          generateSchedId(),
          groupId,
          "'" + ch.date,
          Number(ch.hour),
          'OPEN',
          '',
          '',
          '未定',
          now,
          ''
        ]);
      }
    });

    if (undoEntries.length > 0) {
      sheet.getRange(1, 1, data.length, numCols).setValues(data);
    }

    const undoId = saveUndoSnapshot(groupId, userId, `調整 ${undoEntries.length} 個時段`, undoEntries);

    if (!silentPush) {
      if (cancelledBookings.length > 0) {
        const cancelDesc = cancelledBookings.map(b => `${formatShortDate(b.date)} ${padHour(b.hour)} (${b.trainerName})`).join('、');
        pushCompactTextToGroup(groupId, `⛔ 學生已將時段設回禁排並取消預約：${cancelDesc}`);
      } else if (notifyGroup) {
        pushCompactTextToGroup(groupId, `📅 ${user.displayName} 已更新 ${monthStr.replace('-', ' 年 ')} 月可排時段，請教練前往認領！`);
      }
    }

    const res = apiGetMonthData(groupId, userId, user.displayName, monthStr, false);
    if (undoId) {
      res.undoId = undoId;
      res.undoLabel = `已儲存 ${undoEntries.length} 項時段變更`;
    }
    return res;
  } finally {
    lock.releaseLock();
  }
}

function apiSaveScheduleSettings(groupId, userId, startHour, endHour, defaultWeeklyMax, dailyMax, trainerEmojis, currentMonthStr) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const user = getUser(groupId, userId);
    if (!user || user.role !== 'student') throw new Error('僅限學生管理員可修改排課設定');

    const sH = Math.max(0, Math.min(23, Number(startHour)));
    const eH = Math.max(sH, Math.min(23, Number(endHour)));
    const wMax = Math.max(0, Math.min(21, Number(defaultWeeklyMax)));
    const dMax = Math.max(1, Math.min(8, Number(dailyMax)));

    const sSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const sData = sSheet.getDataRange().getValues();
    for (let i = 1; i < sData.length; i++) {
      if (sData[i][1] === groupId && sData[i][4] === 'BOOKED') {
        const hr = Number(sData[i][3]);
        if (hr < sH || hr > eH) {
          throw new Error(`${formatShortDate(formatDateCell(sData[i][2]))} ${padHour(hr)} 已有預約，請先取消該預約再縮短營業時段`);
        }
      }
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHED_CONFIG);
    const data = sheet.getDataRange().getValues();
    let targetRow = -1;
    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === groupId) {
        targetRow = i + 1;
        break;
      }
    }
    const rowVals = [groupId, sH, eH, wMax, dMax, '[]'];
    if (targetRow > 0) {
      sheet.getRange(targetRow, 1, 1, 6).setValues([rowVals]);
    } else {
      sheet.appendRow(rowVals);
    }
    invalidateConfigCache(groupId);

    if (trainerEmojis && typeof trainerEmojis === 'object') {
      const uSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
      const uData = uSheet.getDataRange().getValues();
      const usedSet = new Set();
      Object.keys(trainerEmojis).forEach(uid => {
        const em = String(trainerEmojis[uid] || '').trim();
        if (em) {
          if (usedSet.has(em)) throw new Error(`代表符號「${em}」重複設定，請為每位教練指定不同符號`);
          usedSet.add(em);
        }
      });

      for (let i = 1; i < uData.length; i++) {
        if (uData[i][0] === groupId && trainerEmojis[uData[i][1]] !== undefined) {
          const cleanEmoji = String(trainerEmojis[uData[i][1]] || '').trim();
          uSheet.getRange(i + 1, 7).setValue(cleanEmoji);
        }
      }
      invalidateUserCache(groupId);
    }

    return apiGetMonthData(groupId, userId, user.displayName, currentMonthStr, false);
  } finally {
    lock.releaseLock();
  }
}

function apiBookSlot(groupId, userId, displayName, monthStr, dateStr, hour, silentPush) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const user = ensureUserRegistered(groupId, userId, displayName);
    const config = getScheduleConfig(groupId);
    const weekStartStr = getSundayStr(parseYmd(dateStr));
    const weeklyMax = getWeeklyMax(groupId, weekStartStr, config.defaultWeeklyMax);
    const weekDates = getWeekDateList(weekStartStr);

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(10, sheet.getLastColumn());

    let targetIdx = -1;
    let weeklyBookedCount = 0;
    let dailyBookedCount = 0;

    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      const r = data[i];
      if (r[1] !== groupId) continue;
      const dStr = formatDateCell(r[2]);
      const hr = Number(r[3]);
      const st = r[4];

      if (dStr === dateStr && hr === Number(hour)) {
        targetIdx = i;
      }
      if (st === 'BOOKED') {
        if (weekDates.includes(dStr)) weeklyBookedCount++;
        if (dStr === dateStr) dailyBookedCount++;
      }
    }

    if (targetIdx === -1 || data[targetIdx][4] !== 'OPEN') {
      throw new Error('此時段已被搶走或尚未開放，畫面將自動刷新。');
    }
    if (weeklyBookedCount >= weeklyMax) {
      throw new Error(`該週已達上限（${weeklyMax} 堂），無法再預約。`);
    }
    if (dailyBookedCount >= config.dailyMax) {
      throw new Error(`當日已達單日上限（${config.dailyMax} 堂），請改選其他日期。`);
    }

    const oldRow = data[targetIdx];
    const undoEntries = [{
      key: `${dateStr}_${hour}`,
      date: dateStr,
      hour: Number(hour),
      beforeStatus: 'OPEN',
      beforeTrainerId: '',
      beforeTrainerName: '',
      beforeCourseName: oldRow[7] || '未定',
      expectedAfterStatus: 'BOOKED',
      expectedAfterTrainerId: user.userId
    }];

    data[targetIdx][4] = 'BOOKED';
    data[targetIdx][5] = user.userId;
    data[targetIdx][6] = user.displayName;
    data[targetIdx][7] = '未定';
    data[targetIdx][8] = new Date();

    sheet.getRange(1, 1, data.length, numCols).setValues(data);

    const label = `認領 ${formatShortDate(dateStr)} ${padHour(hour)}`;
    const undoId = saveUndoSnapshot(groupId, user.userId, label, undoEntries);
    const tag = user.avatarEmoji || user.displayName;

    if (!silentPush) {
      pushCompactTextToGroup(
        groupId,
        `✅ 新預約：${tag} 認領 ${formatShortDate(dateStr)} ${padHour(hour)}（本週 ${weeklyBookedCount + 1}/${weeklyMax} 堂）`
      );
    }

    const res = apiGetMonthData(groupId, userId, user.displayName, monthStr, false);
    res.undoId = undoId;
    res.undoLabel = `已${label}`;
    return res;
  } finally {
    lock.releaseLock();
  }
}

function apiCancelOrRescheduleSlot(groupId, userId, displayName, monthStr, oldDateStr, oldHour, newDateStr, newHour, silentPush) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const user = ensureUserRegistered(groupId, userId, displayName);
    const config = getScheduleConfig(groupId);
    const targetWeekStart = getSundayStr(parseYmd(newDateStr || oldDateStr));
    const weeklyMax = getWeeklyMax(groupId, targetWeekStart, config.defaultWeeklyMax);
    const weekDates = getWeekDateList(targetWeekStart);

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(10, sheet.getLastColumn());

    let oldIdx = -1;
    let newIdx = -1;
    let weeklyBookedExclOld = 0;
    let newDayBookedExclOld = 0;

    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      const r = data[i];
      if (r[1] !== groupId) continue;
      const dStr = formatDateCell(r[2]);
      const hr = Number(r[3]);
      const st = r[4];

      const isOld = (dStr === oldDateStr && hr === Number(oldHour));
      const isNew = newDateStr && (dStr === newDateStr && hr === Number(newHour));

      if (isOld) oldIdx = i;
      if (isNew) newIdx = i;

      if (st === 'BOOKED' && !isOld) {
        if (weekDates.includes(dStr)) weeklyBookedExclOld++;
        if (newDateStr && dStr === newDateStr) newDayBookedExclOld++;
      }
    }

    if (oldIdx === -1 || data[oldIdx][4] !== 'BOOKED') {
      throw new Error('找不到原預約紀錄，可能已被取消。');
    }
    const oldRow = data[oldIdx];
    if (oldRow[5] !== user.userId && user.role !== 'student') {
      throw new Error('僅限原預約教練或學生管理員可異動此時段。');
    }

    const now = new Date();
    const trainerName = oldRow[6] || user.displayName;
    const trainerId = oldRow[5] || user.userId;
    const tUser = trainerId ? getUser(groupId, trainerId) : null;
    const tag = (tUser && tUser.avatarEmoji) ? tUser.avatarEmoji : trainerName;
    const undoEntries = [];
    let actionLabel = '';

    if (newDateStr) {
      if (newIdx === -1 || data[newIdx][4] !== 'OPEN') {
        throw new Error('目標新時段已被佔用或未開放。');
      }
      if (weeklyBookedExclOld >= weeklyMax) {
        throw new Error(`目標週次已達每週上限（${weeklyMax} 堂）。`);
      }
      if (newDayBookedExclOld >= config.dailyMax) {
        throw new Error(`目標日期已達單日上限（${config.dailyMax} 堂）。`);
      }

      undoEntries.push({
        key: `${oldDateStr}_${oldHour}`,
        date: oldDateStr,
        hour: Number(oldHour),
        beforeStatus: 'BOOKED',
        beforeTrainerId: trainerId,
        beforeTrainerName: trainerName,
        beforeCourseName: oldRow[7] || '未定',
        expectedAfterStatus: 'OPEN',
        expectedAfterTrainerId: ''
      });
      undoEntries.push({
        key: `${newDateStr}_${newHour}`,
        date: newDateStr,
        hour: Number(newHour),
        beforeStatus: 'OPEN',
        beforeTrainerId: '',
        beforeTrainerName: '',
        beforeCourseName: data[newIdx][7] || '未定',
        expectedAfterStatus: 'BOOKED',
        expectedAfterTrainerId: trainerId
      });

      data[oldIdx][4] = 'OPEN';
      data[oldIdx][5] = '';
      data[oldIdx][6] = '';
      data[oldIdx][7] = '未定';
      data[oldIdx][8] = now;

      data[newIdx][4] = 'BOOKED';
      data[newIdx][5] = trainerId;
      data[newIdx][6] = trainerName;
      data[newIdx][7] = '未定';
      data[newIdx][8] = now;

      sheet.getRange(1, 1, data.length, numCols).setValues(data);
      actionLabel = `改期 ${formatShortDate(oldDateStr)} ${padHour(oldHour)} → ${formatShortDate(newDateStr)} ${padHour(newHour)}`;

      if (!silentPush) {
        pushCompactTextToGroup(
          groupId,
          `🔄 改期異動：${tag} 將 ${formatShortDate(oldDateStr)} ${padHour(oldHour)} 改至 ${formatShortDate(newDateStr)} ${padHour(newHour)}`
        );
      }
    } else {
      undoEntries.push({
        key: `${oldDateStr}_${oldHour}`,
        date: oldDateStr,
        hour: Number(oldHour),
        beforeStatus: 'BOOKED',
        beforeTrainerId: trainerId,
        beforeTrainerName: trainerName,
        beforeCourseName: oldRow[7] || '未定',
        expectedAfterStatus: 'OPEN',
        expectedAfterTrainerId: ''
      });

      data[oldIdx][4] = 'OPEN';
      data[oldIdx][5] = '';
      data[oldIdx][6] = '';
      data[oldIdx][7] = '未定';
      data[oldIdx][8] = now;

      sheet.getRange(1, 1, data.length, numCols).setValues(data);
      actionLabel = `取消 ${formatShortDate(oldDateStr)} ${padHour(oldHour)}`;

      if (!silentPush) {
        pushCompactTextToGroup(
          groupId,
          `❌ 取消釋出：${tag} 取消了 ${formatShortDate(oldDateStr)} ${padHour(oldHour)}（額度已釋出）`
        );
      }
    }

    const undoId = saveUndoSnapshot(groupId, user.userId, actionLabel, undoEntries);
    const res = apiGetMonthData(groupId, userId, user.displayName, monthStr, false);
    res.undoId = undoId;
    res.undoLabel = `已${actionLabel}`;
    return res;
  } finally {
    lock.releaseLock();
  }
}

// ==========================================
// 8. 雙模式純文字匯出（範本一）與 衝突隔離預檢匯入（含覆蓋警告與快照復原）
// ==========================================
function generateFormattedMonthText(groupId, monthStr, includeOpen) {
  const config = getScheduleConfig(groupId);
  const groupUsers = getActiveGroupUsers(groupId);
  const tagMap = {};
  groupUsers.forEach(u => {
    tagMap[u.userId] = u.avatarEmoji || u.displayName;
  });
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  return generateFormattedMonthTextFromRows(data, groupId, monthStr, includeOpen, config, tagMap);
}

function generateFormattedMonthTextFromRows(data, groupId, monthStr, includeOpen, config, tagMap) {
  const showOpen = includeOpen !== false;
  const monthDates = getMonthDateList(monthStr);
  const byDate = {};
  const dayNotes = {};

  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    const dStr = formatDateCell(r[2]);
    if (!monthDates.includes(dStr)) continue;
    const st = r[4];
    const hr = Number(r[3]);

    if (st === 'DAY_NOTE' && hr === -1) {
      dayNotes[dStr] = r[7] || '';
      continue;
    }
    if (st === 'BOOKED' || (showOpen && st === 'OPEN')) {
      if (!byDate[dStr]) byDate[dStr] = [];
      const tId = r[5] || '';
      const tTag = (tId && tagMap[tId]) ? tagMap[tId] : (r[6] || '');
      byDate[dStr].push({ hour: hr, status: st, tag: tTag });
    }
  }

  const mNum = Number(monthStr.split('-')[1]);
  const modeTag = showOpen ? '含待認領空檔' : '僅已排定課程';
  const lines = [
    `🗓️ ${mNum}月訓練行事曆（${monthStr}｜${modeTag}）`,
    `⚠️ 每週最多 ${config.defaultWeeklyMax} 堂｜單日最多 ${config.dailyMax} 堂`,
    ''
  ];

  const weeks = [];
  let curWeek = null;
  monthDates.forEach(dStr => {
    const sun = getSundayStr(parseYmd(dStr));
    if (!curWeek || curWeek.weekStart !== sun) {
      curWeek = { weekStart: sun, dates: [] };
      weeks.push(curWeek);
    }
    curWeek.dates.push(dStr);
  });

  const dayNames = ['日', '一', '二', '三', '四', '五', '六'];

  weeks.forEach((wk, wIdx) => {
    const weekLines = [];
    wk.dates.forEach(dStr => {
      const p = dStr.split('-').map(Number);
      const dow = new Date(p[0], p[1] - 1, p[2], 12, 0, 0).getDay();
      const dateHeader = `📅 ${p[1]}/${p[2]}（${dayNames[dow]}）`;

      if (dayNotes[dStr]) {
        weekLines.push(`${dateHeader}${dayNotes[dStr]}`);
        return;
      }

      const items = (byDate[dStr] || []).sort((a, b) => a.hour - b.hour);
      if (items.length === 0) return;

      weekLines.push(dateHeader);
      items.forEach(it => {
        const slotVal = it.status === 'BOOKED' ? `${padHour(it.hour)} ${it.tag}` : `${padHour(it.hour)} 🟢`;
        weekLines.push(`  • ${slotVal}`);
      });
    });

    if (weekLines.length > 0) {
      lines.push(`【第 ${wIdx + 1} 週】`);
      weekLines.forEach(l => lines.push(l));
      lines.push('');
    }
  });

  if (lines.length <= 3) {
    lines.push(showOpen ? '（本月尚無開放或已排時段）' : '（本月尚無已排定課程）');
  }

  return lines.join('\n').trim();
}

function apiImportScheduleText(groupId, userId, fallbackMonthStr, rawText, dryRun, silentPush) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const user = getUser(groupId, userId);
    if (!user || user.role !== 'student') throw new Error('僅限學生管理員可執行課表匯入');

    const text = String(rawText || '').trim();
    if (!text) throw new Error('請貼上要匯入的課表文字');

    let targetYear = Number((fallbackMonthStr || '').split('-')[0]) || new Date().getFullYear();
    let targetMonth = Number((fallbackMonthStr || '').split('-')[1]) || (new Date().getMonth() + 1);

    const ymMatch = text.match(/(20\d{2})[-\/年](\d{1,2})/);
    if (ymMatch) {
      targetYear = Number(ymMatch[1]);
      targetMonth = Number(ymMatch[2]);
    } else {
      const mOnlyMatch = text.match(/(\d{1,2})\s*月/);
      if (mOnlyMatch) targetMonth = Number(mOnlyMatch[1]);
    }
    const resolvedMonthStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;

    const groupUsers = getActiveGroupUsers(groupId);
    const trainers = groupUsers.filter(u => u.role === 'trainer');
    const lookupList = [];
    trainers.forEach(t => {
      if (t.avatarEmoji) lookupList.push({ token: t.avatarEmoji, trainer: t });
      if (t.displayName) lookupList.push({ token: t.displayName, trainer: t });
    });
    lookupList.sort((a, b) => b.token.length - a.token.length);

    function resolveTrainer(rawTag) {
      const clean = String(rawTag || '').trim();
      if (!clean || clean === '🟢' || clean === '待認領' || clean === '空檔') {
        return { isOpen: true };
      }
      for (let i = 0; i < lookupList.length; i++) {
        if (clean.includes(lookupList[i].token)) {
          return { isOpen: false, trainer: lookupList[i].trainer };
        }
      }
      return { unknown: clean };
    }

    const config = getScheduleConfig(groupId);
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const sheetData = sheet.getDataRange().getValues();
    const numCols = Math.max(10, sheet.getLastColumn());

    const dbSlots = {};
    for (let i = 1; i < sheetData.length; i++) {
      while (sheetData[i].length < numCols) sheetData[i].push('');
      const r = sheetData[i];
      if (r[1] !== groupId) continue;
      const dStr = formatDateCell(r[2]);
      const hr = Number(r[3]);
      dbSlots[`${dStr}_${hr}`] = {
        idx: i,
        status: r[4],
        trainerId: r[5] || '',
        trainerName: r[6] || '',
        courseName: r[7] || '未定'
      };
    }

    const lines = text.split(/\r?\n/);
    const errors = [];
    const warnings = [];
    const parsedSlots = [];
    const parsedDayNotes = [];
    const seenKeys = new Set();
    let currentDateStr = '';
    let currentShortDate = '';

    lines.forEach((rawLine, idx) => {
      const lineNo = idx + 1;
      const line = rawLine.trim();
      if (!line) return;

      if (line.startsWith('🗓') || line.startsWith('⚠') || /^【?第\s*[一二三四五六\d]+\s*週】?/.test(line)) {
        currentDateStr = '';
        return;
      }

      let rest = '';
      const noIconLine = line.replace(/^📅\s*/, '');
      const dateMatch = noIconLine.match(/^(\d{1,2})\/(\d{1,2})(?:\s*[（(]?[日一二三四五六][）)]?)?\s*[｜|]?\s*(.*)$/);

      if (dateMatch) {
        const m = Number(dateMatch[1]);
        const d = Number(dateMatch[2]);
        currentDateStr = `${targetYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        currentShortDate = `${m}/${d}`;
        rest = dateMatch[3].trim();
        if (!rest) return;
      } else if (currentDateStr && (/^[•\-*▪▸↳｜|]/.test(line) || /^\d{1,2}:\d{2}/.test(line))) {
        rest = line.replace(/^[•\-*▪▸↳｜|]+\s*/, '').trim();
      } else {
        return;
      }

      if (!rest || !currentDateStr) return;

      if (!/\d{1,2}:\d{2}/.test(rest)) {
        parsedDayNotes.push({ date: currentDateStr, note: rest });
        return;
      }

      const segments = rest.split(/[｜|]/);
      segments.forEach(seg => {
        const s = seg.trim();
        if (!s) return;
        const timeMatch = s.match(/^(\d{1,2}):(\d{2})\s*(.*)$/);
        if (!timeMatch) {
          errors.push(`第 ${lineNo} 行（${currentShortDate}）：無法辨識時段格式「${s}」`);
          return;
        }
        const hr = Number(timeMatch[1]);
        const min = Number(timeMatch[2]);
        const tagPart = timeMatch[3].trim();

        if (min !== 0 || hr < config.startHour || hr > config.endHour) {
          errors.push(`第 ${lineNo} 行（${currentShortDate} ${padHour(hr)}）：超出設定排課時間（${padHour(config.startHour)}～${padHour(config.endHour)}）`);
          return;
        }

        const key = `${currentDateStr}_${hr}`;
        if (seenKeys.has(key)) {
          errors.push(`第 ${lineNo} 行（${currentShortDate} ${padHour(hr)}）：重複出現相同日期與時間`);
          return;
        }
        seenKeys.add(key);

        const resolved = resolveTrainer(tagPart);
        if (resolved.unknown) {
          errors.push(`第 ${lineNo} 行（${currentShortDate} ${padHour(hr)}）：找不到「${resolved.unknown}」對應的教練，請教練先在月曆點擊「🎨 我的符號」設定`);
          return;
        }

        const existing = dbSlots[key];
        if (!existing || (existing.status !== 'OPEN' && existing.status !== 'BOOKED')) {
          errors.push(`第 ${lineNo} 行（${currentShortDate} ${padHour(hr)}）：此時段目前為「禁排（未開放）」，不可安排`);
          return;
        }

        if (existing.status === 'BOOKED') {
          if (resolved.isOpen) {
            warnings.push(`${currentShortDate} ${padHour(hr)} 原由「${existing.trainerName}」預約，將退回待認領`);
          } else if (existing.trainerId !== resolved.trainer.userId) {
            warnings.push(`${currentShortDate} ${padHour(hr)} 將由「${existing.trainerName}」改為「${resolved.trainer.displayName}」`);
          }
        }

        if (resolved.isOpen) {
          parsedSlots.push({ date: currentDateStr, hour: hr, status: 'OPEN', trainerId: '', trainerName: '', lineNo });
        } else {
          parsedSlots.push({
            date: currentDateStr,
            hour: hr,
            status: 'BOOKED',
            trainerId: resolved.trainer.userId,
            trainerName: resolved.trainer.displayName,
            lineNo
          });
        }
      });
    });

    if (parsedSlots.length === 0 && parsedDayNotes.length === 0 && errors.length === 0) {
      errors.push('未偵測到任何有效的日期與時間（範例格式：📅 11/3（二）換行 • 14:00 🧚‍♀️）');
    }

    if (errors.length === 0) {
      const simulated = {};
      Object.keys(dbSlots).forEach(k => {
        if (dbSlots[k].status === 'BOOKED') simulated[k] = 'BOOKED';
      });
      parsedSlots.forEach(ps => {
        const k = `${ps.date}_${ps.hour}`;
        if (ps.status === 'BOOKED') simulated[k] = 'BOOKED';
        else delete simulated[k];
      });

      const dayCounts = {};
      const weekCounts = {};
      Object.keys(simulated).forEach(k => {
        const dStr = k.split('_')[0];
        dayCounts[dStr] = (dayCounts[dStr] || 0) + 1;
        const wk = getSundayStr(parseYmd(dStr));
        weekCounts[wk] = (weekCounts[wk] || 0) + 1;
      });

      Object.keys(dayCounts).forEach(dStr => {
        if (dayCounts[dStr] > config.dailyMax) {
          errors.push(`單日上限衝突：${formatShortDate(dStr)} 共排了 ${dayCounts[dStr]} 堂，超過單日上限（${config.dailyMax} 堂）`);
        }
      });

      Object.keys(weekCounts).forEach(wk => {
        const wMax = getWeeklyMax(groupId, wk, config.defaultWeeklyMax);
        if (weekCounts[wk] > wMax) {
          errors.push(`每週上限衝突：${formatShortDate(wk)} 當週共排了 ${weekCounts[wk]} 堂，超過該週上限（${wMax} 堂）`);
        }
      });
    }

    if (errors.length > 0) {
      return {
        valid: false,
        errors: errors,
        warnings: warnings,
        summary: `檢核發現 ${errors.length} 項衝突，尚未寫入任何資料`
      };
    }

    if (dryRun) {
      const bookedCount = parsedSlots.filter(x => x.status === 'BOOKED').length;
      const openCount = parsedSlots.filter(x => x.status === 'OPEN').length;
      return {
        valid: true,
        errors: [],
        warnings: warnings,
        summary: `檢核通過！共 ${bookedCount} 堂已認領、${openCount} 堂待認領，無上限衝突，可安全匯入。`
      };
    }

    const now = new Date();
    const undoEntries = [];

    parsedSlots.forEach(ps => {
      const key = `${ps.date}_${ps.hour}`;
      const existing = dbSlots[key];
      if (existing) {
        if (existing.status !== ps.status || existing.trainerId !== ps.trainerId) {
          undoEntries.push({
            key,
            date: ps.date,
            hour: ps.hour,
            beforeStatus: existing.status,
            beforeTrainerId: existing.trainerId,
            beforeTrainerName: existing.trainerName,
            beforeCourseName: existing.courseName,
            expectedAfterStatus: ps.status,
            expectedAfterTrainerId: ps.trainerId
          });
        }
        const idx = existing.idx;
        sheetData[idx][4] = ps.status;
        sheetData[idx][5] = ps.trainerId;
        sheetData[idx][6] = ps.trainerName;
        sheetData[idx][7] = '未定';
        sheetData[idx][8] = now;
      }
    });

    parsedDayNotes.forEach(dn => {
      const key = `${dn.date}_-1`;
      const existing = dbSlots[key];
      if (existing) {
        const idx = existing.idx;
        sheetData[idx][4] = 'DAY_NOTE';
        sheetData[idx][5] = '';
        sheetData[idx][6] = '';
        sheetData[idx][7] = dn.note;
        sheetData[idx][8] = now;
      } else {
        sheetData.push([generateSchedId(), groupId, "'" + dn.date, -1, 'DAY_NOTE', '', '', dn.note, now, '']);
      }
    });

    sheet.getRange(1, 1, sheetData.length, numCols).setValues(sheetData);
    const undoId = saveUndoSnapshot(groupId, userId, `匯入 ${resolvedMonthStr} 課表`, undoEntries);

    if (!silentPush) {
      pushCompactTextToGroup(
        groupId,
        `📥 ${user.displayName} 已匯入並更新 ${resolvedMonthStr.replace('-', ' 年 ')} 月課表`
      );
    }

    const updatedMonth = apiGetMonthData(groupId, userId, user.displayName, resolvedMonthStr, false);
    if (undoId) {
      updatedMonth.undoId = undoId;
      updatedMonth.undoLabel = `已匯入 ${resolvedMonthStr} 課表`;
    }
    return {
      valid: true,
      errors: [],
      warnings: warnings,
      summary: '✅ 課表已成功匯入並同步更新！',
      monthData: updatedMonth
    };
  } finally {
    lock.releaseLock();
  }
}

// ==========================================
// 9. 多週橫向滑動輪播（Carousel）現況卡片
// ==========================================
function buildScheduleOverviewCarousel(groupId, userId) {
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  const limitStr = addDaysStr(todayStr, 45);

  const groupUsers = getActiveGroupUsers(groupId);
  const tagMap = {};
  groupUsers.forEach(u => {
    tagMap[u.userId] = u.avatarEmoji || u.displayName;
  });

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet ? sheet.getDataRange().getValues() : [];
  const byDate = {};

  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    const st = r[4];
    if (st !== 'OPEN' && st !== 'BOOKED') continue;
    const dStr = formatDateCell(r[2]);
    if (dStr < todayStr || dStr > limitStr) continue;

    if (!byDate[dStr]) byDate[dStr] = [];
    const tId = r[5] || '';
    const tTag = (tId && tagMap[tId]) ? tagMap[tId] : (r[6] || '');
    byDate[dStr].push({ hour: Number(r[3]), status: st, tag: tTag });
  }

  const activeDates = Object.keys(byDate).sort();
  const calUrl = (groupId && userId) ? buildPersonalCalendarUrl(groupId, userId, 'calendar') : '';

  if (activeDates.length === 0) {
    return {
      type: 'flex',
      altText: '目前排課現況',
      contents: {
        type: 'bubble',
        body: {
          type: 'box',
          layout: 'vertical',
          spacing: 'sm',
          contents: [
            { type: 'text', text: '📋 目前排課現況', weight: 'bold', size: 'md' },
            { type: 'text', text: '近期尚無開放可排或已預約時段，請先進入「月曆」設定開放時段。', size: 'xs', color: '#64748B', wrap: true }
          ]
        },
        footer: {
          type: 'box',
          layout: 'horizontal',
          spacing: 'sm',
          contents: [
            calUrl
              ? { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', flex: 1, action: { type: 'uri', label: '月曆', uri: calUrl } }
              : { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', flex: 1, action: { type: 'postback', label: '月曆', data: 'action=open_calendar' } },
            { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '主選單', data: 'action=panel_hub' } }
          ]
        }
      }
    };
  }

  const weekGroups = [];
  let curGroup = null;
  activeDates.forEach(dStr => {
    const sun = getSundayStr(parseYmd(dStr));
    if (!curGroup || curGroup.weekStart !== sun) {
      curGroup = { weekStart: sun, dates: [] };
      weekGroups.push(curGroup);
    }
    curGroup.dates.push(dStr);
  });

  const bubbles = weekGroups.slice(0, 10).map(wg => {
    const weekEnd = addDaysStr(wg.weekStart, 6);
    const bodyItems = [];

    wg.dates.forEach((dStr, idx) => {
      if (idx > 0) bodyItems.push({ type: 'separator', margin: 'sm' });
      const items = byDate[dStr].sort((a, b) => a.hour - b.hour);
      const slotText = items.map(it => it.status === 'BOOKED' ? `${padHour(it.hour)} ${it.tag}` : `${padHour(it.hour)} 🟢`).join('｜');

      bodyItems.push({
        type: 'text',
        text: `${formatShortDate(dStr)}`,
        weight: 'bold',
        size: 'xs',
        color: '#0F172A',
        margin: idx === 0 ? 'none' : 'sm'
      });
      bodyItems.push({
        type: 'text',
        text: slotText,
        size: 'xs',
        color: items.some(x => x.status === 'OPEN') ? '#0F766E' : '#1E40AF',
        weight: 'bold',
        wrap: true
      });
    });

    const mStr = wg.dates[0].slice(0, 7);

    return {
      type: 'bubble',
      size: 'kilo',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0369A1',
        paddingAll: '10px',
        contents: [
          { type: 'text', text: `📋 ${formatShortDate(wg.weekStart)}～${formatShortDate(weekEnd)}`, weight: 'bold', color: '#FFFFFF', size: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '10px',
        contents: bodyItems
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '8px',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'xs',
            contents: [
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '匯出(含空檔)', data: `action=export_week_text&month=${mStr}&open=1` } },
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '匯出(已排)', data: `action=export_week_text&month=${mStr}&open=0` } }
            ]
          },
          calUrl
            ? { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', action: { type: 'uri', label: '開啟月曆', uri: calUrl } }
            : { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', action: { type: 'postback', label: '開啟月曆', data: 'action=open_calendar' } }
        ]
      }
    };
  });

  if (bubbles.length === 1) {
    return { type: 'flex', altText: '目前排課現況', contents: bubbles[0] };
  }
  return {
    type: 'flex',
    altText: '目前排課現況（左右滑動查看各週）',
    contents: { type: 'carousel', contents: bubbles }
  };
}

function pushCompactTextToGroup(groupId, text) {
  pushMessages(groupId, [{ type: 'text', text: text }]);
}

// ==========================================
// 10. 扣課增減與沖銷邏輯（含今日排課連動防重複）
// ==========================================
function handleDeltaAction(groupId, user, courseName, val, force, usePool, scheduleId, webhookEventId, replyToken) {
  const courses = getActiveCourses(groupId);
  const targetCourse = courses.find(c => c.courseName === courseName);
  if (!targetCourse) {
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `⚠️ 找不到專項：${courseName}` })], groupId);
    return;
  }

  if (val > 0) {
    if (user.role !== 'student') {
      replyMessages(replyToken, [{ type: 'text', text: '🔒 加課 (+1) 僅限學生操作' }], groupId);
      return;
    }
    const txId = generateTxId();
    appendLedgerRow(txId, groupId, user, 'PURCHASE', courseName, 1, '面板 +1', '', '', webhookEventId);
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} +1`, voidTxId: txId })], groupId);
    return;
  }

  if (scheduleId) {
    const existingDeductTx = getScheduleDeductedTx(groupId, scheduleId);
    if (existingDeductTx) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: 'ℹ️ 此堂排課已完成扣款，無需重複操作', voidTxId: existingDeductTx })], groupId);
      return;
    }
  }

  const balances = getBalances(groupId);
  const currentBal = balances[courseName] || 0;
  const poolCourse = getPoolCourseName(groupId);
  const poolBal = poolCourse ? (balances[poolCourse] || 0) : 0;

  if (currentBal <= 0) {
    if (usePool && !targetCourse.isPool && poolCourse && poolBal > 0) {
      const txId = generateTxId();
      appendLedgerRow(txId, groupId, user, 'TRANSFER', poolCourse, -1, `代扣轉入${courseName}`, '', scheduleId, webhookEventId);
      appendLedgerRow(txId, groupId, user, 'TRANSFER', courseName, 1, `由${poolCourse}代扣`, '', scheduleId, webhookEventId);
      appendLedgerRow(txId, groupId, user, 'CONSUME', courseName, -1, `面板 -1 (由${poolCourse}代扣)`, '', scheduleId, webhookEventId);
      if (scheduleId) markScheduleDeducted(groupId, scheduleId, txId);
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} -1 (代扣)`, voidTxId: txId })], groupId);
      return;
    }
    if (!targetCourse.isPool && poolCourse && poolBal > 0) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { type: 'confirm_pool', text: `💡 ${courseName} 為 0，改由「${poolCourse}」扣？`, course: courseName, scheduleId })], groupId);
      return;
    }
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `⚠️「${courseName}」餘額為 0` })], groupId);
    return;
  }

  if (!force && !targetCourse.isPool) {
    const recent = findRecentConsume(groupId, courseName, 3);
    if (recent) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { type: 'confirm_double', text: `⚠️ 3分鐘內已扣過 ${courseName}，再扣？`, course: courseName, scheduleId })], groupId);
      return;
    }
  }

  const txId = generateTxId();
  const txType = targetCourse.isPool ? 'ADJUST' : 'CONSUME';
  appendLedgerRow(txId, groupId, user, txType, courseName, -1, scheduleId ? '今日課表扣課 -1' : '面板 -1', '', scheduleId, webhookEventId);
  if (scheduleId) markScheduleDeducted(groupId, scheduleId, txId);
  replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} -1`, voidTxId: txId })], groupId);
}

function handleVoidAction(groupId, user, targetTxId, webhookEventId, replyToken) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LEDGER);
  const data = sheet.getDataRange().getValues();
  const targetRows = [];
  let alreadyVoided = false;

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (row[2] !== groupId) continue;
    if (row[0] === targetTxId) targetRows.push(row);
    if (row[5] === 'VOID' && row[9] === targetTxId) alreadyVoided = true;
  }

  if (targetRows.length === 0 || alreadyVoided) {
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: 'ℹ️ 該筆紀錄已撤銷' })], groupId);
    return;
  }

  const isAdminTx = targetRows.some(r => r[5] === 'PURCHASE' || r[5] === 'INIT' || r[5] === 'REFUND');
  if (isAdminTx && user.role !== 'student') {
    replyMessages(replyToken, [{ type: 'text', text: '🔒 撤銷加課僅限學生操作' }], groupId);
    return;
  }

  const voidTxId = generateTxId();
  targetRows.forEach(r => {
    appendLedgerRow(voidTxId, groupId, user, 'VOID', r[6], -Number(r[7]), `撤銷 ${targetTxId}`, targetTxId, r[10] || '', webhookEventId);
  });

  clearScheduleDeductedByTx(groupId, targetTxId);
  replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `↩️ ${user.displayName} 已撤銷` })], groupId);
}

function getScheduleDeductedTx(groupId, scheduleId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === groupId && data[i][0] === scheduleId) {
      return data[i][9] || '';
    }
  }
  return '';
}

function markScheduleDeducted(groupId, scheduleId, txId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === groupId && data[i][0] === scheduleId) {
      sheet.getRange(i + 1, 10).setValue(txId);
      break;
    }
  }
}

function clearScheduleDeductedByTx(groupId, txId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === groupId && data[i][9] === txId) {
      sheet.getRange(i + 1, 10).setValue('');
      break;
    }
  }
}

// ==========================================
// 11. Flex Message 卡片產生器（小螢幕精簡短字＋今日下課選專項扣課）
// ==========================================
function buildWelcomeCard() {
  return {
    type: 'flex',
    altText: '請點選您的身分',
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          { type: 'text', text: '🏋️ 課程管理系統已就緒', weight: 'bold', size: 'md', color: '#0F172A' },
          { type: 'text', text: '請先點選您的身分（綁定後輸入「管理」即可開啟面板）：', wrap: true, size: 'xs', color: '#475569' }
        ]
      },
      footer: {
        type: 'box',
        layout: 'horizontal',
        spacing: 'sm',
        contents: [
          { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '我是學生', data: 'action=claim_role&role=student' } },
          { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '我是教練', data: 'action=claim_role&role=trainer' } }
        ]
      }
    }
  };
}

function getTodayPendingSchedules(groupId) {
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  const groupUsers = getActiveGroupUsers(groupId);
  const tagMap = {};
  groupUsers.forEach(u => { tagMap[u.userId] = u.avatarEmoji || u.displayName; });

  const list = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    if (formatDateCell(r[2]) !== todayStr) continue;
    if (r[4] !== 'BOOKED') continue;
    if (r[9]) continue;
    const tId = r[5] || '';
    list.push({
      scheduleId: r[0],
      hour: Number(r[3]),
      trainerTag: (tId && tagMap[tId]) ? tagMap[tId] : (r[6] || '')
    });
  }
  return list.sort((a, b) => a.hour - b.hour);
}

function buildHubCard(groupId, userId, status) {
  const headerContents = [
    { type: 'text', text: '🎛️ 課程管理面板', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];
  if (status && status.text) {
    headerContents.push({ type: 'text', text: status.text, size: 'xs', color: '#CBD5E1', wrap: true, margin: 'xs' });
  }

  const calendarBtn = {
    type: 'button',
    style: 'primary',
    color: '#0369A1',
    height: 'sm',
    flex: 1,
    action: { type: 'postback', label: '📅 月曆', data: 'action=open_calendar&view=calendar' }
  };

  const footerRows = [];

  // 若今日有尚未扣款的已排定課程，在面板最上方提供「下課選專項扣課」入口
  const todayPending = getTodayPendingSchedules(groupId);
  todayPending.slice(0, 2).forEach(slot => {
    footerRows.push({
      type: 'button',
      style: 'primary',
      color: '#D97706',
      height: 'sm',
      action: {
        type: 'postback',
        label: `✅ 今日 ${padHour(slot.hour)} 下課扣課`,
        data: `action=today_deduct_menu&sched_id=${encodeURIComponent(slot.scheduleId)}`
      }
    });
  });

  footerRows.push({
    type: 'box',
    layout: 'horizontal',
    spacing: 'sm',
    contents: [
      { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '📊 堂數', data: 'action=sub_status' } },
      { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '📋 排課', data: 'action=sub_schedule_overview' } }
    ]
  });

  footerRows.push({
    type: 'box',
    layout: 'horizontal',
    spacing: 'sm',
    contents: [
      { type: 'button', style: 'primary', color: '#1E293B', height: 'sm', flex: 1, action: { type: 'postback', label: '🔢 增減', data: 'action=sub_adjust' } },
      calendarBtn
    ]
  });

  footerRows.push({
    type: 'button',
    style: 'secondary',
    height: 'sm',
    action: { type: 'postback', label: '⚙️ 設定', data: 'action=sub_settings' }
  });

  return {
    type: 'flex',
    altText: '課程管理面板',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E293B',
        paddingAll: '12px',
        contents: headerContents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: footerRows
      }
    }
  };
}

// 今日下課專項選擇扣課卡片（完整列出所有非通用池專項，綁定 schedule_id 防重複）
function buildTodayDeductPickerCard(groupId, scheduleId) {
  const courses = getActiveCourses(groupId).filter(c => !c.isPool);
  const balances = getBalances(groupId);
  const poolCourse = getPoolCourseName(groupId);
  const poolBal = poolCourse ? (balances[poolCourse] || 0) : 0;

  const schedParam = scheduleId ? `&sched_id=${encodeURIComponent(scheduleId)}` : '';

  const courseRows = courses.map((c, idx) => {
    const bal = balances[c.courseName] || 0;
    const isLow = bal <= c.lowThreshold;
    return {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: idx === 0 ? 'none' : 'md',
      contents: [
        { type: 'text', text: c.courseName, size: 'md', weight: 'bold', color: '#1E293B', flex: 3 },
        { type: 'text', text: `剩 ${bal} 堂`, size: 'sm', weight: 'bold', align: 'end', color: isLow ? '#DC2626' : '#475569', flex: 3 },
        {
          type: 'button',
          style: 'primary',
          color: '#D97706',
          height: 'sm',
          flex: 3,
          action: {
            type: 'postback',
            label: `${c.courseName} -1`,
            data: `action=delta&course=${encodeURIComponent(c.courseName)}&val=-1${schedParam}`
          }
        }
      ]
    };
  });

  if (poolCourse) {
    courseRows.push({ type: 'separator', margin: 'md' });
    courseRows.push({
      type: 'text',
      text: `💡 ${poolCourse}通用池目前剩餘：${poolBal} 堂`,
      size: 'xs',
      color: '#64748B',
      margin: 'sm'
    });
  }

  return {
    type: 'flex',
    altText: '請選擇今日上課專項進行扣課',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#D97706',
        paddingAll: '12px',
        contents: [
          { type: 'text', text: '✅ 選擇今日上課專項', weight: 'bold', color: '#FFFFFF', size: 'md' },
          { type: 'text', text: '點選實際上課項目扣 1 堂（已自動綁定防重複）：', size: 'xs', color: '#FEF3C7', wrap: true, margin: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '12px',
        contents: courseRows
      },
      footer: buildSubPanelNav('adjust')
    }
  };
}

function buildDirectCalendarLinkCard(displayName, calUrl) {
  return {
    type: 'flex',
    altText: `開啟 ${displayName} 的排課月曆`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '12px',
        contents: [
          { type: 'text', text: `📅 ${displayName} 的專屬月曆`, weight: 'bold', size: 'sm', color: '#0F172A' },
          { type: 'text', text: '點下方按鈕進入（首次開啟後手機將自動記住您的身分）：', size: 'xs', color: '#64748B', wrap: true }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '10px',
        contents: [
          { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', action: { type: 'uri', label: '開啟月曆', uri: calUrl } }
        ]
      }
    }
  };
}

function buildStatusSubPanel(groupId, status) {
  const courses = getActiveCourses(groupId);
  const balances = getBalances(groupId);

  const headerContents = [
    { type: 'text', text: '📊 目前剩餘堂數', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];
  if (status && status.text) {
    headerContents.push({ type: 'text', text: status.text, size: 'xs', color: '#CBD5E1', wrap: true, margin: 'xs' });
  }

  const rows = courses.map((c, idx) => {
    const bal = balances[c.courseName] || 0;
    const isLow = !c.isPool && bal <= c.lowThreshold;
    return {
      type: 'box',
      layout: 'horizontal',
      margin: idx === 0 ? 'none' : 'md',
      contents: [
        { type: 'text', text: c.courseName, size: 'md', weight: 'bold', color: '#1E293B', flex: 3 },
        { type: 'text', text: `${bal} 堂${isLow ? ' ⚠️' : ''}`, size: 'md', weight: 'bold', align: 'end', color: isLow ? '#DC2626' : '#0F172A', flex: 2 }
      ]
    };
  });

  return {
    type: 'flex',
    altText: '目前剩餘堂數',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F766E',
        paddingAll: '12px',
        contents: headerContents
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '14px',
        contents: rows
      },
      footer: buildSubPanelNav('status')
    }
  };
}

function buildAdjustSubPanel(groupId, status) {
  const courses = getActiveCourses(groupId);
  const balances = getBalances(groupId);

  const headerContents = [
    { type: 'text', text: '🔢 增減堂數', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];

  if (status && status.text) {
    const statusRow = {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: 'xs',
      contents: [
        { type: 'text', text: status.text, size: 'xs', color: '#E2E8F0', wrap: true, flex: 4 }
      ]
    };

    const schedParam = status.scheduleId ? `&sched_id=${encodeURIComponent(status.scheduleId)}` : '';
    if (status.voidTxId) {
      statusRow.contents.push({ type: 'button', style: 'secondary', height: 'sm', flex: 2, action: { type: 'postback', label: '撤銷', data: `action=void&tx_id=${status.voidTxId}` } });
    } else if (status.type === 'confirm_double') {
      statusRow.contents.push({ type: 'button', style: 'primary', color: '#D97706', height: 'sm', flex: 2, action: { type: 'postback', label: '再扣', data: `action=delta&course=${encodeURIComponent(status.course)}&val=-1&force=1${schedParam}` } });
    } else if (status.type === 'confirm_pool') {
      statusRow.contents.push({ type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 2, action: { type: 'postback', label: '代扣', data: `action=delta&course=${encodeURIComponent(status.course)}&val=-1&pool=1${schedParam}` } });
    }

    headerContents.push(statusRow);
  }

  const courseRows = courses.map((c, idx) => {
    const bal = balances[c.courseName] || 0;
    const isLow = !c.isPool && bal <= c.lowThreshold;

    return {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: idx === 0 ? 'none' : 'md',
      contents: [
        { type: 'text', text: c.courseName, size: 'md', weight: 'bold', color: '#1E293B', flex: 3 },
        { type: 'text', text: `${bal} 堂`, size: 'sm', weight: 'bold', align: 'end', color: isLow ? '#DC2626' : '#475569', flex: 2 },
        {
          type: 'box',
          layout: 'horizontal',
          spacing: 'xs',
          flex: 4,
          contents: [
            { type: 'button', style: 'primary', color: '#1E293B', height: 'sm', flex: 1, action: { type: 'postback', label: '-1', data: `action=delta&course=${encodeURIComponent(c.courseName)}&val=-1` } },
            { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '+1', data: `action=delta&course=${encodeURIComponent(c.courseName)}&val=1` } }
          ]
        }
      ]
    };
  });

  return {
    type: 'flex',
    altText: '增減堂數',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E293B',
        paddingAll: '12px',
        contents: headerContents
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '12px',
        contents: courseRows
      },
      footer: buildSubPanelNav('adjust')
    }
  };
}

function buildSettingsSubPanel(status) {
  const headerContents = [
    { type: 'text', text: '⚙️ 系統設定', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];

  if (status && status.text) {
    const statusRow = {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: 'xs',
      contents: [
        { type: 'text', text: status.text, size: 'xs', color: '#FDE68A', wrap: true, flex: 4 }
      ]
    };
    if (status.type === 'confirm_reset') {
      statusRow.contents.push({ type: 'button', style: 'primary', color: '#DC2626', height: 'sm', flex: 2, action: { type: 'postback', label: '確定', data: 'action=reset_confirm' } });
    }
    headerContents.push(statusRow);
  }

  return {
    type: 'flex',
    altText: '系統設定',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#334155',
        paddingAll: '12px',
        contents: headerContents
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '新增專項', data: 'action=add_course_prompt' } },
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '歷史明細', data: 'action=history' } }
            ]
          },
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '一鍵測試', data: 'action=demo_seed' } },
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '一鍵清空', data: 'action=reset_ask' } }
            ]
          },
          { type: 'button', style: 'link', height: 'sm', action: { type: 'postback', label: '重新認領身分', data: 'action=reclaim_prompt' } }
        ]
      },
      footer: buildSubPanelNav('settings')
    }
  };
}

function buildSubPanelNav(currentTab) {
  const buttons = [];
  if (currentTab !== 'status') buttons.push({ type: 'button', style: 'link', height: 'sm', flex: 1, action: { type: 'postback', label: '堂數', data: 'action=sub_status' } });
  buttons.push({ type: 'button', style: 'link', height: 'sm', flex: 1, action: { type: 'postback', label: '排課', data: 'action=sub_schedule_overview' } });
  if (currentTab !== 'adjust') buttons.push({ type: 'button', style: 'link', height: 'sm', flex: 1, action: { type: 'postback', label: '增減', data: 'action=sub_adjust' } });
  if (currentTab !== 'settings') buttons.push({ type: 'button', style: 'link', height: 'sm', flex: 1, action: { type: 'postback', label: '設定', data: 'action=sub_settings' } });

  return {
    type: 'box',
    layout: 'horizontal',
    spacing: 'xs',
    paddingAll: '6px',
    contents: buttons
  };
}

function buildHistoryCard(groupId, limit) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LEDGER);
  const data = sheet.getDataRange().getValues();
  const rows = [];

  for (let i = data.length - 1; i >= 1 && rows.length < limit; i--) {
    if (data[i][2] === groupId) rows.push(data[i]);
  }

  const lines = rows.length === 0
    ? [{ type: 'text', text: '目前尚無異動紀錄', size: 'xs', color: '#64748B' }]
    : rows.map(r => {
      const timeStr = Utilities.formatDate(new Date(r[1]), 'Asia/Taipei', 'MM/dd HH:mm');
      const sign = Number(r[7]) > 0 ? '+' : '';
      return { type: 'text', text: `${timeStr}｜${r[6]} ${sign}${r[7]}（${r[4]}）`, size: 'xs', color: '#334155', wrap: true };
    });

  return {
    type: 'flex',
    altText: '最近異動明細',
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        contents: [
          { type: 'text', text: `🧾 最近 ${rows.length} 筆明細`, weight: 'bold', size: 'sm' },
          { type: 'separator', margin: 'xs' },
          ...lines
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: '返回設定', data: 'action=sub_settings' } }]
      }
    }
  };
}

// ==========================================
// 12. 資料存取與快取工具函式
// ==========================================
function getWebAppExecUrl() {
  const url = ScriptApp.getService().getUrl() || '';
  return url.replace(/\/dev$/, '/exec');
}

function buildPersonalCalendarUrl(groupId, userId, view) {
  const execUrl = getWebAppExecUrl();
  if (!execUrl) return '';
  const token = Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put(
    'cal_sess_' + token,
    JSON.stringify({ groupId: groupId, userId: userId }),
    21600
  );
  return `${execUrl}?token=${token}&groupId=${encodeURIComponent(groupId)}&view=${encodeURIComponent(view || 'calendar')}`;
}

function invalidateUserCache(groupId) {
  CacheService.getScriptCache().remove(`users_${groupId}`);
}

function invalidateConfigCache(groupId) {
  CacheService.getScriptCache().remove(`cfg_${groupId}`);
}

function getActiveGroupUsers(groupId) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(`users_${groupId}`);
  if (cached) return JSON.parse(cached);

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  const list = [];
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId && data[i][4] === 'active') {
      list.push({
        userId: data[i][1],
        displayName: data[i][2],
        role: data[i][3],
        avatarEmoji: data[i][6] || ''
      });
    }
  }
  if (list.length > 0) cache.put(`users_${groupId}`, JSON.stringify(list), 300);
  return list;
}

function getScheduleConfig(groupId) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(`cfg_${groupId}`);
  if (cached) return JSON.parse(cached);

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHED_CONFIG);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId) {
      const cfg = {
        startHour: Number(data[i][1]) || 9,
        endHour: Number(data[i][2]) || 22,
        defaultWeeklyMax: data[i][3] === '' ? 5 : Number(data[i][3]),
        dailyMax: data[i][4] === '' ? 2 : Number(data[i][4])
      };
      cache.put(`cfg_${groupId}`, JSON.stringify(cfg), 300);
      return cfg;
    }
  }
  sheet.appendRow([groupId, 9, 22, 5, 2, '[]']);
  const def = { startHour: 9, endHour: 22, defaultWeeklyMax: 5, dailyMax: 2 };
  cache.put(`cfg_${groupId}`, JSON.stringify(def), 300);
  return def;
}

function getWeeklyMax(groupId, weekStartStr, defaultMax) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.WEEKLY_RULES);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId && formatDateCell(data[i][1]) === weekStartStr) {
      return Number(data[i][2]);
    }
  }
  return defaultMax;
}

function upsertWeeklyMax(groupId, weekStartStr, weeklyMax) {
  const wSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.WEEKLY_RULES);
  const wData = wSheet.getDataRange().getValues();
  for (let i = 1; i < wData.length; i++) {
    if (wData[i][0] === groupId && formatDateCell(wData[i][1]) === weekStartStr) {
      wSheet.getRange(i + 1, 3).setValue(weeklyMax);
      return;
    }
  }
  wSheet.appendRow([groupId, "'" + weekStartStr, weeklyMax]);
}

function updateDailyMax(groupId, dailyMax) {
  const cSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHED_CONFIG);
  const cData = cSheet.getDataRange().getValues();
  for (let i = 1; i < cData.length; i++) {
    if (cData[i][0] === groupId) {
      cSheet.getRange(i + 1, 5).setValue(dailyMax);
      invalidateConfigCache(groupId);
      return;
    }
  }
  cSheet.appendRow([groupId, 9, 22, 5, dailyMax, '[]']);
  invalidateConfigCache(groupId);
}

function parseYmd(yyyyMmDd) {
  const p = yyyyMmDd.split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12, 0, 0);
}

function addDaysStr(yyyyMmDd, days) {
  const d = parseYmd(yyyyMmDd);
  d.setDate(d.getDate() + days);
  return Utilities.formatDate(d, 'Asia/Taipei', 'yyyy-MM-dd');
}

function getSundayStr(dateObj) {
  const d = new Date(dateObj);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  return Utilities.formatDate(d, 'Asia/Taipei', 'yyyy-MM-dd');
}

function getWeekDateList(sundayStr) {
  const list = [];
  for (let i = 0; i < 7; i++) {
    list.push(addDaysStr(sundayStr, i));
  }
  return list;
}

function getMonthDateList(yyyyMm) {
  const p = yyyyMm.split('-').map(Number);
  const year = p[0];
  const month = p[1];
  const lastDay = new Date(year, month, 0).getDate();
  const list = [];
  for (let day = 1; day <= lastDay; day++) {
    list.push(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return list;
}

function formatDateCell(val) {
  if (val instanceof Date) return Utilities.formatDate(val, 'Asia/Taipei', 'yyyy-MM-dd');
  return String(val || '').replace(/^'/, '').slice(0, 10);
}

function formatShortDate(yyyyMmDd) {
  const d = parseYmd(yyyyMmDd);
  const days = ['日', '一', '二', '三', '四', '五', '六'];
  return `${d.getMonth() + 1}/${d.getDate()}（${days[d.getDay()]}）`;
}

function padHour(h) {
  return (Number(h) < 10 ? '0' : '') + Number(h) + ':00';
}

function invalidateGroupCache(groupId) {
  const cache = CacheService.getScriptCache();
  cache.remove(`courses_${groupId}`);
  cache.remove(`users_${groupId}`);
  cache.remove(`cfg_${groupId}`);
}

function cleanupGroupData(groupId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  [SHEETS.LEDGER, SHEETS.USERS, SHEETS.COURSES, SHEETS.SCHEDULES, SHEETS.WEEKLY_RULES, SHEETS.SCHED_CONFIG].forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return;
    const data = sheet.getDataRange().getValues();
    const gCol = (name === SHEETS.LEDGER) ? 2 : (name === SHEETS.SCHEDULES ? 1 : 0);
    for (let i = data.length - 1; i >= 1; i--) {
      if (data[i][gCol] === groupId) sheet.deleteRow(i + 1);
    }
  });
  invalidateGroupCache(groupId);
}

function ensureDefaultCourses(groupId) {
  if (getActiveCourses(groupId).length > 0) return;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.COURSES);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId) return;
  }
  DEFAULT_COURSES.forEach(c => sheet.appendRow([groupId, c.name, c.isPool, c.lowThreshold, true]));
  invalidateGroupCache(groupId);
}

function getActiveCourses(groupId) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(`courses_${groupId}`);
  if (cached) return JSON.parse(cached);

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.COURSES);
  const data = sheet.getDataRange().getValues();
  const list = [];
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId && data[i][4] === true) {
      list.push({ courseName: data[i][1], isPool: data[i][2] === true, lowThreshold: Number(data[i][3]) || 0 });
    }
  }
  if (list.length > 0) cache.put(`courses_${groupId}`, JSON.stringify(list), 300);
  return list;
}

function getPoolCourseName(groupId) {
  const pool = getActiveCourses(groupId).find(c => c.isPool);
  return pool ? pool.courseName : null;
}

function getBalances(groupId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LEDGER);
  const data = sheet.getDataRange().getValues();
  const map = {};
  for (let i = 1; i < data.length; i++) {
    if (data[i][2] === groupId) {
      const course = data[i][6];
      map[course] = (map[course] || 0) + Number(data[i][7]);
    }
  }
  return map;
}

function findRecentConsume(groupId, courseName, minutes) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LEDGER);
  const data = sheet.getDataRange().getValues();
  const now = new Date().getTime();
  const voidedIds = new Set();

  for (let i = data.length - 1; i >= 1; i--) {
    const r = data[i];
    if (r[2] !== groupId) continue;
    if (r[5] === 'VOID' && r[9]) voidedIds.add(r[9]);
    if (r[5] === 'CONSUME' && r[6] === courseName && !voidedIds.has(r[0])) {
      const diffMin = (now - new Date(r[1]).getTime()) / 60000;
      if (diffMin <= minutes) return { txId: r[0], operatorName: r[4] };
      break;
    }
  }
  return null;
}

function appendLedgerRow(txId, groupId, user, txType, courseName, delta, note, refTxId, scheduleId, webhookEventId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LEDGER);
  sheet.appendRow([txId, new Date(), groupId, user.userId, user.displayName, txType, courseName, delta, note || '', refTxId || '', scheduleId || '', webhookEventId || '']);
}

function getUser(groupId, userId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId && data[i][1] === userId) {
      return {
        row: i + 1,
        groupId: data[i][0],
        userId: data[i][1],
        displayName: data[i][2],
        role: data[i][3],
        status: data[i][4],
        avatarEmoji: data[i][6] || ''
      };
    }
  }
  return null;
}

function getGroupStudent(groupId) {
  const users = getActiveGroupUsers(groupId);
  const s = users.find(u => u.role === 'student');
  return s ? { userId: s.userId, displayName: s.displayName } : null;
}

function upsertUser(groupId, userId, displayName, role, status, overwriteRole) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  const existing = getUser(groupId, userId);
  const now = new Date();
  if (existing) {
    const finalRole = overwriteRole ? role : existing.role;
    sheet.getRange(existing.row, 3, 1, 4).setValues([[displayName, finalRole, status, now]]);
    invalidateUserCache(groupId);
    return { groupId, userId, displayName, role: finalRole, status, avatarEmoji: existing.avatarEmoji || '' };
  }
  sheet.appendRow([groupId, userId, displayName, role, status, now, '']);
  invalidateUserCache(groupId);
  return { groupId, userId, displayName, role, status, avatarEmoji: '' };
}

function markUserLeft(groupId, userId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  const existing = getUser(groupId, userId);
  if (existing) {
    sheet.getRange(existing.row, 5, 1, 2).setValues([['left', new Date()]]);
    invalidateUserCache(groupId);
  }
}

function getLineToken() {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token) throw new Error('尚未設定指令碼屬性 LINE_CHANNEL_ACCESS_TOKEN');
  return token;
}

function fetchGroupMemberName(groupId, userId) {
  try {
    const url = `https://api.line.me/v2/bot/group/${groupId}/member/${userId}`;
    const res = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: { Authorization: 'Bearer ' + getLineToken() },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() === 200) return JSON.parse(res.getContentText()).displayName || '群組成員';
  } catch (e) {}
  return '群組成員';
}

function replyMessages(replyToken, messages, fallbackGroupId) {
  if (!replyToken) return;
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getLineToken() },
    payload: JSON.stringify({ replyToken, messages }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    logError(fallbackGroupId || '', 'LINE_REPLY_ERROR', `HTTP ${res.getResponseCode()}: ${res.getContentText()}`, JSON.stringify(messages));
    if (fallbackGroupId) {
      pushMessages(fallbackGroupId, messages);
    }
  }
}

function pushMessages(toId, messages) {
  if (!toId) return;
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getLineToken() },
    payload: JSON.stringify({ to: toId, messages }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    logError(toId, 'LINE_PUSH_ERROR', `HTTP ${res.getResponseCode()}: ${res.getContentText()}`, JSON.stringify(messages));
  }
}

function parseQueryString(str) {
  const obj = {};
  (str || '').split('&').forEach(pair => {
    const [k, v] = pair.split('=');
    if (k) obj[decodeURIComponent(k)] = decodeURIComponent(v || '');
  });
  return obj;
}

function generateTxId() {
  return 'TX_' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMddHHmmss') + '_' + Math.floor(Math.random() * 1000);
}

function generateSchedId() {
  return 'SC_' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMddHHmmss') + '_' + Math.floor(Math.random() * 1000);
}

function logError(groupId, eventType, message, payload) {
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LOGS);
    if (sheet) sheet.appendRow([new Date(), groupId, eventType, message, payload]);
  } catch (e) {}
}

// ==========================================
// 13. 內建自動化驗證測試腳本（執行完畢自動清除所有測試資料，零 LINE 推播）
// ==========================================
function runSelfTests() {
  const TEST_GID = 'TEST_GROUP_SELF_CHECK';
  const STU_ID = 'U_TEST_STU';
  const TR1_ID = 'U_TEST_TR1';
  const TR2_ID = 'U_TEST_TR2';

  function assert(cond, msg) {
    if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  }

  function assertThrows(fn, msg) {
    let threw = false;
    try {
      fn();
    } catch (e) {
      threw = true;
    }
    if (!threw) throw new Error('EXPECTED THROW BUT SUCCEEDED: ' + msg);
  }

  initSheets();
  cleanupGroupData(TEST_GID);

  try {
    ensureDefaultCourses(TEST_GID);
    upsertUser(TEST_GID, STU_ID, '測試學生', 'student', 'active', true);
    upsertUser(TEST_GID, TR1_ID, '測試教練A', 'trainer', 'active', true);
    upsertUser(TEST_GID, TR2_ID, '測試教練B', 'trainer', 'active', true);
    apiSaveMyEmoji(TEST_GID, TR1_ID, '測試教練A', '🧚‍♀️', '2026-11');
    apiSaveMyEmoji(TEST_GID, TR2_ID, '測試教練B', '🐯', '2026-11');

    // 測試 1：學生批量開放 2026-11-01 ~ 2026-11-05 時段
    const openChanges = [
      { date: '2026-11-01', hour: 10, status: 'OPEN' },
      { date: '2026-11-01', hour: 11, status: 'OPEN' },
      { date: '2026-11-01', hour: 14, status: 'OPEN' },
      { date: '2026-11-02', hour: 10, status: 'OPEN' },
      { date: '2026-11-03', hour: 10, status: 'OPEN' },
      { date: '2026-11-04', hour: 10, status: 'OPEN' },
      { date: '2026-11-05', hour: 10, status: 'OPEN' }
    ];
    const m1 = apiSaveStudentMonthChanges(TEST_GID, STU_ID, '2026-11', {}, 2, openChanges, false, true);
    assert(m1.slots['2026-11-01_10'].status === 'OPEN', '1. 開放時段應為 OPEN');

    // 測試 2：併發搶課防超賣
    const b1 = apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-01', 10, true);
    assert(b1.slots['2026-11-01_10'].status === 'BOOKED', '2. 首次認領應成功');
    assertThrows(() => {
      apiBookSlot(TEST_GID, TR2_ID, '測試教練B', '2026-11', '2026-11-01', 10, true);
    }, '2. 同一格不可被第二人重複認領');

    // 測試 3：一鍵復原認領操作
    assert(!!b1.undoId, '3. 認領後應回傳 undoId');
    const u1 = apiUndoScheduleAction(TEST_GID, TR1_ID, b1.undoId, '2026-11', true);
    assert(u1.slots['2026-11-01_10'].status === 'OPEN', '3. 復原後應還原為 OPEN');

    // 測試 4：單日上限（2 堂）與每週上限（5 堂）鎖定
    apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-01', 10, true);
    apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-01', 11, true);
    assertThrows(() => {
      apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-01', 14, true);
    }, '4. 超過單日上限 2 堂必須擋下');

    apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-02', 10, true);
    apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-03', 10, true);
    apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-04', 10, true);
    assertThrows(() => {
      apiBookSlot(TEST_GID, TR2_ID, '測試教練B', '2026-11', '2026-11-05', 10, true);
    }, '4. 超過每週上限 5 堂必須擋下');

    // 測試 5：滿週上限狀態下的同週改期（扣除原時段額度）
    const r1 = apiCancelOrRescheduleSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-04', 10, '2026-11-05', 10, true);
    assert(r1.slots['2026-11-04_10'].status === 'OPEN' && r1.slots['2026-11-05_10'].status === 'BOOKED', '5. 滿週改期應正確釋出舊格並預約新格');

    // 測試 6：規則調降防矛盾（當週已排 5 堂，不可將週上限調為 4 堂）
    assertThrows(() => {
      apiSaveStudentMonthChanges(TEST_GID, STU_ID, '2026-11', { '2026-11-01': 4 }, 2, [], false, true);
    }, '6. 週上限不可調低於已預約堂數');

    // 測試 7：匯入預檢隔離性（含禁排時段整批擋下，且偵測教練變更警告）
    const badText = '📅 11/5（四）\n  • 10:00 🐯\n  • 20:00 🧚‍♀️';
    const dryBad = apiImportScheduleText(TEST_GID, STU_ID, '2026-11', badText, true, true);
    assert(dryBad.valid === false && dryBad.errors.length === 1, '7. 禁排時段應整批擋下');
    assert(dryBad.warnings.length === 1, '7. 應偵測到 11/5 10:00 教練變更警告');

    // 測試 8：帳務通用池代扣與 VOID 沖銷還原
    const stuUser = getUser(TEST_GID, STU_ID);
    const initTx = generateTxId();
    appendLedgerRow(initTx, TEST_GID, stuUser, 'INIT', '未分配', 5, '測試開帳', '', '', '');
    const txConsume = generateTxId();
    appendLedgerRow(txConsume, TEST_GID, stuUser, 'TRANSFER', '未分配', -1, '代扣', '', '', '');
    appendLedgerRow(txConsume, TEST_GID, stuUser, 'TRANSFER', '重訓', 1, '代扣', '', '', '');
    appendLedgerRow(txConsume, TEST_GID, stuUser, 'CONSUME', '重訓', -1, '扣課', '', '', '');
    let bal = getBalances(TEST_GID);
    assert(bal['重訓'] === 0 && bal['未分配'] === 4, '8. 代扣後重訓應為 0、未分配應為 4');

    const voidTx = generateTxId();
    appendLedgerRow(voidTx, TEST_GID, stuUser, 'VOID', '未分配', 1, '撤銷', txConsume, '', '');
    appendLedgerRow(voidTx, TEST_GID, stuUser, 'VOID', '重訓', -1, '撤銷', txConsume, '', '');
    appendLedgerRow(voidTx, TEST_GID, stuUser, 'VOID', '重訓', 1, '撤銷', txConsume, '', '');
    bal = getBalances(TEST_GID);
    assert(bal['重訓'] === 0 && bal['未分配'] === 5, '8. VOID 沖銷後餘額應精準還原');

    Logger.log('🎉 ALL 8 SELF-TESTS PASSED!');
  } finally {
    cleanupGroupData(TEST_GID);
    const logSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LOGS);
    if (logSheet) {
      const lData = logSheet.getDataRange().getValues();
      for (let i = lData.length - 1; i >= 1; i--) {
        if (lData[i][1] === TEST_GID) logSheet.deleteRow(i + 1);
      }
    }
    Logger.log('🧹 測試群組資料已全部自動清除完畢。');
  }
}