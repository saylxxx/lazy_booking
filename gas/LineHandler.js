// ==========================================
// 4. LINE 事件路由：群組與 1 對 1 私訊雙軌分流（方案 A）
// ==========================================
const GROUP_TRIGGER_KEYWORDS = ['管理', '選單', '課表', '預約', '扣課', '設定', 'menu'];
const TEST_DUMMY_STUDENT_ID = '__TEST_DUMMY_STUDENT__';
const TEST_DUMMY_STUDENT_NAME = '測試學生替身';

function handleEvent(event) {
  const source = (event && event.source) || {};
  const sourceType = source.type || (source.groupId ? 'group' : (source.roomId ? 'room' : 'user'));

  if (sourceType === 'group' || sourceType === 'room') {
    handleGroupEvent(source.groupId || source.roomId, event);
    return;
  }

  if (sourceType === 'user') {
    handlePrivateEvent(source.userId, event);
    return;
  }
}

function handleGroupEvent(groupId, event) {
  if (!groupId) return;
  const userId = (event.source && event.source.userId) || '';

  try {
    ensureDefaultCourses(groupId);

    // 任何群組事件進來時，確保發言或互動成員已建檔於 Users 表（離開事件除外）
    if (userId && event.type !== 'memberLeft') {
      ensureUserRegistered(groupId, userId);
    }

    if (event.type === 'join') {
      replyMessages(event.replyToken, [buildGroupPortalCard(groupId)], groupId);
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
      handleGroupPostback(groupId, event);
      return;
    }
    if (event.type === 'message' && event.message && event.message.type === 'text') {
      handleGroupTextMessage(groupId, event);
      return;
    }
  } catch (err) {
    logError(groupId, 'GROUP_' + event.type, err.toString(), JSON.stringify(event));
  }
}

function resolveGroupTextReply(groupId, rawText) {
  const normalized = String(rawText || '').trim().toLowerCase();
  if (!GROUP_TRIGGER_KEYWORDS.includes(normalized)) {
    return [];
  }
  return [buildGroupPortalCard(groupId)];
}

function resolveGroupPostbackReply() {
  return [{
    type: 'text',
    text: '💡 為避免群組洗版，個人扣課、查詢餘額與設定請點擊入口卡片的「私訊操作」按鈕，在一對一聊天室中操作喔！'
  }];
}

function handleGroupTextMessage(groupId, event) {
  const rawText = (event && event.message && event.message.text) || '';
  const normalized = String(rawText).trim().toLowerCase();

  // 雙重安全鎖：僅當 isAdmin && isTestGroup（canUseTestTools === true）時才觸發 /test 工具列，其餘一律靜默忽略
  if (normalized === '/test') {
    if (event && event.source && event.source.type === 'group') {
      const userId = event.source.userId || '';
      const user = userId ? ensureUserRegistered(groupId, userId) : null;
      const role = (user && user.role) ? user.role : 'trainer';
      const caps = resolveUserCapabilities(role, isSystemAdmin(userId), isTestGroup(groupId));
      if (caps.canUseTestTools && event.replyToken) {
        replyMessages(event.replyToken, [buildTestToolbarCard(groupId, role)], groupId);
      }
    }
    return;
  }

  const replies = resolveGroupTextReply(groupId, rawText);
  if (replies.length > 0 && event.replyToken) {
    replyMessages(event.replyToken, replies, groupId);
  }
}

function switchTestGroupRole(groupId, userId, targetRole) {
  if (!groupId || !userId) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '無效的群組或使用者' };
  }
  const existing = getUser(groupId, userId);
  const currentRole = (existing && existing.role) ? existing.role : 'trainer';
  const caps = resolveUserCapabilities(currentRole, isSystemAdmin(userId), isTestGroup(groupId));
  if (!caps.canUseTestTools) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '僅限系統管理員於測試群組操作' };
  }

  const normalizedRole = targetRole === 'student' ? 'student' : 'trainer';
  const displayName = (existing && existing.displayName) ? existing.displayName : fetchGroupMemberName(groupId, userId);
  let statusNote = '';
  let dummyStudentActivated = false;
  let dummyStudentCleared = false;

  if (normalizedRole === 'trainer') {
    // 1. 將操作者切換為真實教練
    upsertUser(groupId, userId, displayName, 'trainer', 'active', true);

    // 2. 檢查該測試群組是否已有其他 active 學生；若無則自動建立或啟用虛擬學生替身
    const activeUsers = getActiveGroupUsers(groupId);
    const hasOtherActiveStudent = activeUsers.some(u => u.role === 'student' && u.userId !== userId);
    if (!hasOtherActiveStudent) {
      upsertUser(groupId, TEST_DUMMY_STUDENT_ID, TEST_DUMMY_STUDENT_NAME, 'student', 'active', true);
      dummyStudentActivated = true;
      statusNote = '✅ 已切換為「真實教練」（已自動啟用測試學生替身並清除快取），請直接點下方按鈕開啟 LIFF 實測！';
    } else {
      statusNote = '✅ 已切換為「真實教練」並清除快取，請直接點下方按鈕開啟 LIFF 實測！';
    }
  } else {
    // 還原為學生管理員：嚴禁被「尚未設定學生管理員」檢查擋下，先停用虛擬替身再還原操作者角色
    if (getUser(groupId, TEST_DUMMY_STUDENT_ID)) {
      markUserLeft(groupId, TEST_DUMMY_STUDENT_ID);
      dummyStudentCleared = true;
    }
    upsertUser(groupId, userId, displayName, 'student', 'active', true);
    statusNote = '✅ 已還原為「學生管理員」（已停用測試學生替身並清除快取），隨時可開啟 LIFF 管理課表！';
  }

  invalidateUserCache(groupId, userId);
  invalidateUserCache(groupId, TEST_DUMMY_STUDENT_ID);
  invalidateGroupCache(groupId);
  const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  invalidateMonthCache(groupId, todayYm, { includeAdjacent: true });

  return {
    ok: true,
    role: normalizedRole,
    dummyStudentActivated: dummyStudentActivated,
    dummyStudentCleared: dummyStudentCleared,
    statusNote: statusNote
  };
}

function handleTestPostback(groupId, event, replyFallbackId) {
  const userId = (event && event.source && event.source.userId) || '';
  const user = userId ? getUser(groupId, userId) : null;
  const caps = resolveUserCapabilities(user ? user.role : 'trainer', isSystemAdmin(userId), isTestGroup(groupId));
  if (!caps.canUseTestTools) return;

  const fallbackTo = replyFallbackId || groupId;
  const params = parseQueryString((event && event.postback && event.postback.data) || '');
  const action = params.action;

  if (action === 'test_run_all') {
    const report = runSelfTests();
    const text = safeFlexText(report && report.summaryText ? report.summaryText : '測試完成', '測試完成').slice(0, 4500);
    replyMessages(event.replyToken, [{ type: 'text', text: text }], fallbackTo);
    return;
  }

  if (action === 'test_switch_role') {
    if (!userId) return;
    const targetRole = params.role === 'student' ? 'student' : 'trainer';
    const res = switchTestGroupRole(groupId, userId, targetRole);
    if (!res.ok) return;
    replyMessages(event.replyToken, [buildTestToolbarCard(groupId, res.role, res.statusNote)], fallbackTo);
  }
}

function handleGroupPostback(groupId, event) {
  if (!event.replyToken) return;
  const params = parseQueryString((event.postback && event.postback.data) || '');
  if (params.action === 'test_run_all' || params.action === 'test_switch_role') {
    handleTestPostback(groupId, event, groupId);
    return;
  }
  replyMessages(event.replyToken, resolveGroupPostbackReply(), groupId);
}

function handlePrivateEvent(userId, event) {
  if (!userId) return;

  try {
    if (event.type === 'follow') {
      const res = resolveActiveGroupForUser(userId);
      if (res.status === 'NO_GROUP') {
        replyMessages(event.replyToken, [{
          type: 'text',
          text: '👋 歡迎使用課程排程與堂數小幫手！\n尚未偵測到您的訓練群組，請先將本機器人加入群組並在群組中發送任一訊息完成綁定。'
        }], userId);
      } else if (res.status === 'NEED_SELECT') {
        replyMessages(event.replyToken, [buildGroupSelectorCard(res.groups)], userId);
      } else {
        ensureDefaultCourses(res.groupId);
        replyMessages(event.replyToken, [buildHubCard(res.groupId, userId, null)], userId);
      }
      return;
    }

    if (event.type === 'postback') {
      handlePrivatePostback(userId, event);
      return;
    }

    if (event.type === 'message' && event.message && event.message.type === 'text') {
      handlePrivateTextMessage(userId, event);
      return;
    }
  } catch (err) {
    logError(userId, 'PRIVATE_' + event.type, err.toString(), JSON.stringify(event));
  }
}

function handlePrivatePostback(userId, event) {
  const rawData = (event.postback && event.postback.data) || '';
  const cache = CacheService.getScriptCache();

  // Postback 連點防呆鎖（3 秒）
  const dataHash = computeSha256Hex(rawData).slice(0, 16);
  const lockKey = `pb_lock_${userId}_${dataHash}`;
  if (cache.get(lockKey)) return;
  cache.put(lockKey, '1', 3);

  const params = parseQueryString(rawData);
  const action = params.action;

  // 群組切換動作
  if (action === 'switch_group' && params.groupId) {
    const groups = getUserActiveGroups(userId);
    const matched = groups.find(g => g.groupId === params.groupId);
    if (!matched) {
      replyMessages(event.replyToken, [{ type: 'text', text: '⚠️ 找不到該訓練群組，或您已不在該群組中。' }], userId);
      return;
    }
    setUserPreferredGroup(userId, matched.groupId);
    ensureDefaultCourses(matched.groupId);
    replyMessages(event.replyToken, [buildHubCard(matched.groupId, userId, { text: `✅ 已切換至 ${matched.groupName}` })], userId);
    return;
  }

  if (action === 'select_group_prompt') {
    const groups = getUserActiveGroups(userId);
    if (groups.length === 0) {
      replyMessages(event.replyToken, [{
        type: 'text',
        text: '尚未偵測到您的訓練群組，請先將本機器人加入群組並在群組中發送任一訊息完成綁定。'
      }], userId);
      return;
    }
    replyMessages(event.replyToken, [buildGroupSelectorCard(groups)], userId);
    return;
  }

  // 自動解析使用者作用中群組
  const res = resolveActiveGroupForUser(userId, params.groupId || '');
  if (res.status === 'NO_GROUP') {
    replyMessages(event.replyToken, [{
      type: 'text',
      text: '尚未偵測到您的訓練群組，請先將本機器人加入群組並在群組中發送任一訊息完成綁定。'
    }], userId);
    return;
  }
  if (res.status === 'NEED_SELECT') {
    replyMessages(event.replyToken, [buildGroupSelectorCard(res.groups)], userId);
    return;
  }

  ensureDefaultCourses(res.groupId);
  handlePostback(res.groupId, event, userId);
}

function handlePrivateTextMessage(userId, event) {
  const res = resolveActiveGroupForUser(userId);
  if (res.status === 'NO_GROUP') {
    replyMessages(event.replyToken, [{
      type: 'text',
      text: '尚未偵測到您的訓練群組，請先將本機器人加入群組並在群組中發送任一訊息完成綁定。'
    }], userId);
    return;
  }
  if (res.status === 'NEED_SELECT') {
    replyMessages(event.replyToken, [buildGroupSelectorCard(res.groups)], userId);
    return;
  }

  ensureDefaultCourses(res.groupId);
  handleTextMessage(res.groupId, event, userId);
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
      { type: 'text', text: `👋 歡迎 ${names.join('、')} 加入！（輸入「管理」可開啟課程入口）` }
    ], groupId);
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
// 5. LINE 1 對 1 Postback 按鈕業務路由
// ==========================================
function handlePostback(groupId, event, replyFallbackId) {
  const userId = event.source.userId;
  const fallbackTo = replyFallbackId || userId || groupId;
  const params = parseQueryString(event.postback.data);
  const action = params.action;
  const cache = CacheService.getScriptCache();

  if (action === 'test_run_all' || action === 'test_switch_role') {
    handleTestPostback(groupId, event, fallbackTo);
    return;
  }

  if (action === 'claim_role') {
    const targetRole = params.role;
    const name = fetchGroupMemberName(groupId, userId);
    const existingStudent = getGroupStudent(groupId);

    if (targetRole === 'student') {
      if (isTestGroup(groupId) && existingStudent && existingStudent.userId === TEST_DUMMY_STUDENT_ID) {
        markUserLeft(groupId, TEST_DUMMY_STUDENT_ID);
      } else if (existingStudent && existingStudent.userId !== userId) {
        replyMessages(event.replyToken, [{ type: 'text', text: `⚠️ 學生已由「${existingStudent.displayName}」綁定` }], fallbackTo);
        return;
      }
      upsertUser(groupId, userId, name, 'student', 'active', true);
      replyMessages(event.replyToken, [buildHubCard(groupId, userId, { text: `✅ 已綁定「${name}」為學生` })], fallbackTo);
    } else {
      upsertUser(groupId, userId, name, 'trainer', 'active', true);
      replyMessages(event.replyToken, [buildHubCard(groupId, userId, { text: `✅ 已切換「${name}」為教練` })], fallbackTo);
    }
    return;
  }

  const user = ensureUserRegistered(groupId, userId);
  const caps = resolveUserCapabilities(user.role, isSystemAdmin(userId), isTestGroup(groupId));

  if (action === 'panel_hub') {
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
    return;
  }
  if (action === 'sub_status') {
    replyMessages(event.replyToken, [buildStatusSubPanel(groupId, null)], fallbackTo);
    return;
  }
  if (action === 'sub_schedule_overview') {
    replyMessages(event.replyToken, [buildScheduleOverviewCarousel(groupId, userId)], fallbackTo);
    return;
  }
  if (action === 'export_week_text') {
    if (!caps.canExportSchedule) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 您目前沒有匯出課表的權限' }], fallbackTo);
      return;
    }
    const monthParam = params.month || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    const includeOpen = params.open !== '0';
    const txt = generateFormattedMonthText(groupId, monthParam, includeOpen);
    replyMessages(event.replyToken, [{ type: 'text', text: txt }], fallbackTo);
    return;
  }
  if (action === 'today_deduct_menu') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 今日扣課僅限學生管理員操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildTodayDeductPickerCard(groupId, params.sched_id || '')], fallbackTo);
    return;
  }
  if (action === 'sub_adjust') {
    replyMessages(event.replyToken, [buildAdjustSubPanel(groupId, null)], fallbackTo);
    return;
  }
  if (action === 'sub_settings') {
    replyMessages(event.replyToken, [buildSettingsSubPanel(null)], fallbackTo);
    return;
  }
  if (action === 'open_calendar') {
    const calUrl = buildLiffCalendarUrl(groupId) || buildPersonalCalendarUrl(groupId, userId, params.view || 'calendar');
    if (!calUrl) {
      replyMessages(event.replyToken, [{ type: 'text', text: '⚠️ 無法取得月曆網址，請確認已設定 LIFF_ID' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildDirectCalendarLinkCard(user.displayName, calUrl)], fallbackTo);
    return;
  }
  if (action === 'ack_schedule') {
    replyMessages(event.replyToken, [{ type: 'text', text: `✅ ${user.displayName} 已確認課表異動。` }], fallbackTo);
    return;
  }
  if (action === 'delta') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 扣課與增減堂數僅限學生管理員操作' }], fallbackTo);
      return;
    }
    handleDeltaAction(
      groupId,
      user,
      params.course,
      Number(params.val),
      params.force === '1',
      params.pool === '1',
      params.sched_id || '',
      event.webhookEventId,
      event.replyToken,
      fallbackTo
    );
    return;
  }
  if (action === 'void') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 沖銷紀錄僅限學生管理員操作' }], fallbackTo);
      return;
    }
    handleVoidAction(groupId, user, params.tx_id, event.webhookEventId, event.replyToken, fallbackTo);
    return;
  }
  if (action === 'history') {
    replyMessages(event.replyToken, [buildHistoryCard(groupId, 10)], fallbackTo);
    return;
  }
  if (action === 'reclaim_prompt') {
    replyMessages(event.replyToken, [buildWelcomeCard()], fallbackTo);
    return;
  }
  if (action === 'add_course_prompt') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 新增專項僅限學生操作' }], fallbackTo);
      return;
    }
    cache.put(`add_course_${groupId}_${userId}`, '1', 300);
    replyMessages(event.replyToken, [{ type: 'text', text: '✏️ 請直接輸入新專項名稱（例如：HYROX），或輸入「取消」：' }], fallbackTo);
    return;
  }
  if (action === 'demo_seed') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵測試僅限學生操作' }], fallbackTo);
      return;
    }
    const initTx = generateTxId();
    appendLedgerRow(initTx, groupId, user, 'INIT', '重訓', 10, '一鍵測試開帳', '', '', event.webhookEventId);
    appendLedgerRow(initTx, groupId, user, 'INIT', '放鬆', 4, '一鍵測試開帳', '', '', event.webhookEventId);
    appendLedgerRow(initTx, groupId, user, 'INIT', '拳擊', 6, '一鍵測試開帳', '', '', event.webhookEventId);
    appendLedgerRow(initTx, groupId, user, 'INIT', '未分配', 12, '一鍵測試開帳', '', '', event.webhookEventId);
    const consumeTx = generateTxId();
    appendLedgerRow(consumeTx, groupId, user, 'CONSUME', '重訓', -1, '一鍵測試模擬扣課', '', '', event.webhookEventId);
    replyMessages(event.replyToken, [buildStatusSubPanel(groupId, { text: '🧪 已灌入測試資料' })], fallbackTo);
    return;
  }
  if (action === 'reset_ask') {
    if (!caps.canResetGroupData) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵清空僅限系統管理員操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildSettingsSubPanel({ type: 'confirm_reset', text: '⚠️ 確定清空本群所有紀錄與排課？' })], fallbackTo);
    return;
  }
  if (action === 'reset_confirm') {
    if (!caps.canResetGroupData) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵清空僅限系統管理員操作' }], fallbackTo);
      return;
    }
    initSheets();
    cleanupGroupData(groupId);
    ensureDefaultCourses(groupId);
    replyMessages(event.replyToken, [buildWelcomeCard()], fallbackTo);
  }
}

// ==========================================
// 6. LINE 1 對 1 私訊文字處理
// ==========================================
function handleTextMessage(groupId, event, replyFallbackId) {
  const rawText = event.message.text.trim();
  const userId = event.source.userId;
  const fallbackTo = replyFallbackId || userId || groupId;
  const cache = CacheService.getScriptCache();

  const addFlagKey = `add_course_${groupId}_${userId}`;
  if (cache.get(addFlagKey)) {
    cache.remove(addFlagKey);
    const curUser = ensureUserRegistered(groupId, userId);
    const curCaps = resolveUserCapabilities(curUser.role, isSystemAdmin(userId), isTestGroup(groupId));
    if (!curCaps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 新增專項僅限學生操作' }], fallbackTo);
      return;
    }
    if (['取消', 'cancel'].includes(rawText.toLowerCase())) {
      replyMessages(event.replyToken, [{ type: 'text', text: '❎ 已取消新增專項' }], fallbackTo);
      return;
    }
    const cleanName = rawText.replace(/\s+/g, '');
    if (cleanName.length === 0 || cleanName.length > 10) {
      replyMessages(event.replyToken, [{ type: 'text', text: '⚠️ 專項名稱請在 1～10 字以內' }], fallbackTo);
      return;
    }
    const exists = getActiveCourses(groupId).some(c => c.courseName.toLowerCase() === cleanName.toLowerCase());
    if (exists) {
      replyMessages(event.replyToken, [{ type: 'text', text: `⚠️「${cleanName}」已經存在` }], fallbackTo);
      return;
    }
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.COURSES);
    sheet.appendRow([groupId, cleanName, false, 3, true]);
    invalidateGroupCache(groupId);
    replyMessages(event.replyToken, [buildAdjustSubPanel(groupId, { text: `✨ 已新增【${cleanName}】` })], fallbackTo);
    return;
  }

  if (rawText === '切換群組') {
    const groups = getUserActiveGroups(userId);
    replyMessages(event.replyToken, [buildGroupSelectorCard(groups)], fallbackTo);
    return;
  }

  if (GROUP_TRIGGER_KEYWORDS.includes(rawText.toLowerCase())) {
    ensureUserRegistered(groupId, userId);
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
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
      const caps = resolveUserCapabilities(user.role, isSystemAdmin(userId), isTestGroup(groupId));
      if (!caps.canManageLedger) {
        replyMessages(event.replyToken, [{ type: 'text', text: '🔒 批次調整僅限學生操作' }], fallbackTo);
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
      ], fallbackTo);
      return;
    }
  }

  // 未命中的一般私訊文字，回覆主選單導引避免石沉大海
  ensureUserRegistered(groupId, userId);
  replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
}

// ==========================================
// 10. 扣課增減與沖銷邏輯（含今日排課連動防重複）
// ==========================================
function handleDeltaAction(groupId, user, courseName, val, force, usePool, scheduleId, webhookEventId, replyToken, replyFallbackId) {
  const fallbackTo = replyFallbackId || user.userId || groupId;
  const caps = resolveUserCapabilities(user && user.role, isSystemAdmin(user && user.userId), isTestGroup(groupId));
  if (!caps.canManageLedger) {
    replyMessages(replyToken, [{ type: 'text', text: '🔒 扣課與增減堂數僅限學生管理員操作' }], fallbackTo);
    return;
  }
  const courses = getActiveCourses(groupId);
  const targetCourse = courses.find(c => c.courseName === courseName);
  if (!targetCourse) {
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `⚠️ 找不到專項：${courseName}` })], fallbackTo);
    return;
  }

  if (val > 0) {
    const txId = generateTxId();
    appendLedgerRow(txId, groupId, user, 'PURCHASE', courseName, 1, '面板 +1', '', '', webhookEventId);
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} +1`, voidTxId: txId })], fallbackTo);
    return;
  }

  if (scheduleId) {
    const existingDeductTx = getScheduleDeductedTx(groupId, scheduleId);
    if (existingDeductTx) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: 'ℹ️ 此堂排課已完成扣款，無需重複操作', voidTxId: existingDeductTx })], fallbackTo);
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
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} -1 (代扣)`, voidTxId: txId })], fallbackTo);
      return;
    }
    if (!targetCourse.isPool && poolCourse && poolBal > 0) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { type: 'confirm_pool', text: `💡 ${courseName} 為 0，改由「${poolCourse}」扣？`, course: courseName, scheduleId })], fallbackTo);
      return;
    }
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `⚠️「${courseName}」餘額為 0` })], fallbackTo);
    return;
  }

  if (!force && !targetCourse.isPool) {
    const recent = findRecentConsume(groupId, courseName, 3);
    if (recent) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { type: 'confirm_double', text: `⚠️ 3分鐘內已扣過 ${courseName}，再扣？`, course: courseName, scheduleId })], fallbackTo);
      return;
    }
  }

  const txId = generateTxId();
  const txType = targetCourse.isPool ? 'ADJUST' : 'CONSUME';
  appendLedgerRow(txId, groupId, user, txType, courseName, -1, scheduleId ? '今日課表扣課 -1' : '面板 -1', '', scheduleId, webhookEventId);
  if (scheduleId) markScheduleDeducted(groupId, scheduleId, txId);
  replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} -1`, voidTxId: txId })], fallbackTo);
}

function handleVoidAction(groupId, user, targetTxId, webhookEventId, replyToken, replyFallbackId) {
  const fallbackTo = replyFallbackId || user.userId || groupId;
  const caps = resolveUserCapabilities(user && user.role, isSystemAdmin(user && user.userId), isTestGroup(groupId));
  if (!caps.canManageLedger) {
    replyMessages(replyToken, [{ type: 'text', text: '🔒 沖銷紀錄僅限學生管理員操作' }], fallbackTo);
    return;
  }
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
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: 'ℹ️ 該筆紀錄已撤銷' })], fallbackTo);
    return;
  }

  const isAdminTx = targetRows.some(r => r[5] === 'PURCHASE' || r[5] === 'INIT' || r[5] === 'REFUND');
  if (isAdminTx && user.role !== 'student') {
    replyMessages(replyToken, [{ type: 'text', text: '🔒 撤銷加課僅限學生操作' }], fallbackTo);
    return;
  }

  const voidTxId = generateTxId();
  targetRows.forEach(r => {
    appendLedgerRow(voidTxId, groupId, user, 'VOID', r[6], -Number(r[7]), `撤銷 ${targetTxId}`, targetTxId, r[10] || '', webhookEventId);
  });

  clearScheduleDeductedByTx(groupId, targetTxId);
  replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `↩️ ${user.displayName} 已撤銷` })], fallbackTo);
}
