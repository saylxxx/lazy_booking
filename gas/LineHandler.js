// ==========================================
// 4. LINE 事件路由：群組登記、靜默入列與 1 對 1 私訊權限分流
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
    if (event.type === 'memberJoined') {
      // 完全靜默處理：僅將新加入成員建檔為 pending，嚴禁發送任何群組訊息
      handleMemberJoined(groupId, event);
      return;
    }
    if (event.type === 'memberLeft') {
      handleMemberLeft(groupId, event);
      return;
    }

    const registered = isGroupRegistered(groupId);

    if (event.type === 'join') {
      if (!registered) {
        replyMessages(event.replyToken, [buildUnregisteredGroupCard(groupId)], groupId);
      } else {
        ensureDefaultCourses(groupId);
        replyMessages(event.replyToken, [buildGroupPortalCard(groupId)], groupId);
      }
      return;
    }

    if (event.type === 'postback') {
      handleGroupPostback(groupId, event, registered);
      return;
    }

    if (event.type === 'message' && event.message && event.message.type === 'text') {
      if (registered) {
        ensureDefaultCourses(groupId);
        if (userId) {
          ensureUserRegistered(groupId, userId);
        }
      }
      handleGroupTextMessage(groupId, event, registered);
      return;
    }
  } catch (err) {
    logError(groupId, 'GROUP_' + event.type, err.toString(), JSON.stringify(event));
  }
}

function resolveGroupTextReply(groupId, rawText, precheckedRegistered) {
  const normalized = String(rawText || '').trim().toLowerCase();
  if (!GROUP_TRIGGER_KEYWORDS.includes(normalized)) {
    return [];
  }
  const registered = (precheckedRegistered !== undefined) ? Boolean(precheckedRegistered) : isGroupRegistered(groupId);
  if (!registered) {
    return [buildUnregisteredGroupCard(groupId)];
  }
  return [buildGroupPortalCard(groupId)];
}

function resolveGroupPostbackReply() {
  return [{
    type: 'text',
    text: '💡 為避免群組洗版，個人扣課、查詢餘額與設定請點擊入口卡片的「私訊操作」按鈕，在一對一聊天室中操作喔！'
  }];
}

function handleGroupTextMessage(groupId, event, precheckedRegistered) {
  const rawText = (event && event.message && event.message.text) || '';
  const normalized = String(rawText).trim().toLowerCase();

  // 雙重安全鎖：僅當 isSystemAdmin && isTestGroup（canUseTestTools === true）時才觸發 /test 工具列，其餘一律靜默忽略
  if (normalized === '/test') {
    if (event && event.source && event.source.type === 'group') {
      const userId = event.source.userId || '';
      const user = userId ? ensureUserRegistered(groupId, userId) : null;
      const role = (user && user.role) ? user.role : 'pending';
      const isGrpAdmin = Boolean(user && user.isGroupAdmin);
      const caps = resolveUserCapabilities(role, isGrpAdmin, isSystemAdmin(userId), isTestGroup(groupId));
      if (caps.canUseTestTools && event.replyToken) {
        replyMessages(event.replyToken, [buildTestToolbarCard(groupId, role)], groupId);
      }
    }
    return;
  }

  const replies = resolveGroupTextReply(groupId, rawText, precheckedRegistered);
  if (replies.length > 0 && event.replyToken) {
    replyMessages(event.replyToken, replies, groupId);
  }
}

function switchTestGroupRole(groupId, userId, targetRole) {
  if (!groupId || !userId) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '無效的群組或使用者' };
  }
  const existing = getUser(groupId, userId);
  const currentRole = (existing && existing.role) ? existing.role : 'pending';
  const currentIsGrpAdmin = Boolean(existing && existing.isGroupAdmin);
  const caps = resolveUserCapabilities(currentRole, currentIsGrpAdmin, isSystemAdmin(userId), isTestGroup(groupId));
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
      upsertUser(groupId, TEST_DUMMY_STUDENT_ID, TEST_DUMMY_STUDENT_NAME, 'student', 'active', true, false);
      dummyStudentActivated = true;
      statusNote = '✅ 已切換為「真實教練」（已自動啟用測試學生替身並清除快取），請直接點下方按鈕開啟 LIFF 實測！';
    } else {
      statusNote = '✅ 已切換為「真實教練」並清除快取，請直接點下方按鈕開啟 LIFF 實測！';
    }
  } else {
    // 還原為學生管理員：先停用虛擬替身再還原操作者角色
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
  const caps = resolveUserCapabilities(
    user ? user.role : 'pending',
    Boolean(user && user.isGroupAdmin),
    isSystemAdmin(userId),
    isTestGroup(groupId)
  );
  if (!caps.canUseTestTools) return;

  const fallbackTo = replyFallbackId || groupId;
  const params = parseQueryString((event && event.postback && event.postback.data) || '');
  const action = params.action;

  if (action === 'test_run_all') {
    const cache = CacheService.getScriptCache();
    const runLockKey = typeof SELF_TEST_LOCK_KEY !== 'undefined' ? SELF_TEST_LOCK_KEY : 'self_tests_running_lock';
    const lockTtl = typeof SELF_TEST_LOCK_TTL_SEC !== 'undefined' ? SELF_TEST_LOCK_TTL_SEC : 150;
    if (cache.get(runLockKey)) {
      if (event.replyToken) {
        replyMessages(event.replyToken, [{ type: 'text', text: '⏳ 沙盒全測已在執行中，請稍候自動推播結果（150 秒防重複觸發）。' }], fallbackTo);
      }
      return;
    }
    cache.put(runLockKey, '1', lockTtl);

    // 立即回覆確認，避免 runSelfTests 超過 LINE replyToken 30 秒有效期限而無回應
    if (event.replyToken) {
      replyMessages(event.replyToken, [{
        type: 'text',
        text: '🧪 沙盒全測執行中，完成後將自動推播結果...\n💡 若逾時可改由「⏱ 效能診斷 (?perf=1)」進行分批自測。'
      }], fallbackTo);
    }

    try {
      const report = runSelfTests();
      const text = safeFlexText(report && report.summaryText ? report.summaryText : '測試完成', '測試完成').slice(0, 4500);
      pushMessages(fallbackTo, [{ type: 'text', text: text }]);
    } catch (err) {
      const errMsg = (err && err.message) ? err.message : String(err);
      logError(groupId, 'test_run_all', err.toString(), (err && err.stack) ? String(err.stack) : '');
      pushMessages(fallbackTo, [{ type: 'text', text: `❌ 沙盒全測執行發生例外：${errMsg.slice(0, 500)}` }]);
    } finally {
      cache.remove(runLockKey);
    }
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

function handleMemberCheckin(groupId, userId) {
  if (!groupId || !userId) {
    return { ok: false, silent: true };
  }
  const existing = getUser(groupId, userId);
  if (existing && existing.status === 'active') {
    return { ok: true, alreadyActive: true, silent: true, user: existing };
  }
  const fetchedName = fetchGroupMemberName(groupId, userId);
  const finalName = (fetchedName && fetchedName !== '群組成員')
    ? fetchedName
    : ((existing && existing.displayName) || '群組成員');
  const user = upsertUser(groupId, userId, finalName, 'pending', 'active', true, false);
  return { ok: true, alreadyActive: false, silent: false, user: user };
}

function handleGroupPostback(groupId, event, precheckedRegistered) {
  const params = parseQueryString((event.postback && event.postback.data) || '');
  const action = params.action;
  const userId = (event.source && event.source.userId) || '';

  if (action === 'test_run_all' || action === 'test_switch_role') {
    if (event.replyToken) handleTestPostback(groupId, event, groupId);
    return;
  }

  if (action === 'register_group') {
    if (!userId) return;
    const regRes = registerGroup(groupId, userId);
    if (regRes.ok && event.replyToken) {
      const owner = getUser(groupId, userId);
      const ownerName = (owner && owner.displayName) || '您';
      replyMessages(event.replyToken, [buildGroupRegisteredCard(groupId, regRes.group.groupName, ownerName)], groupId);
    }
    // 已登記時直接靜默忽略，避免洗版
    return;
  }

  const registered = (precheckedRegistered !== undefined) ? Boolean(precheckedRegistered) : isGroupRegistered(groupId);
  if (!registered) {
    if (event.replyToken) {
      replyMessages(event.replyToken, [buildUnregisteredGroupCard(groupId)], groupId);
    }
    return;
  }

  if (action === 'member_checkin') {
    const checkinRes = handleMemberCheckin(groupId, userId);
    if (!checkinRes.silent && event.replyToken) {
      replyMessages(event.replyToken, [{
        type: 'text',
        text: '✅ 已完成報到（待群組管理員指派身分）'
      }], groupId);
    }
    return;
  }

  if (userId) {
    ensureUserRegistered(groupId, userId);
  }
  if (event.replyToken) {
    replyMessages(event.replyToken, resolveGroupPostbackReply(), groupId);
  }
}

function handlePrivateEvent(userId, event) {
  if (!userId) return;

  try {
    if (event.type === 'follow') {
      const res = resolveActiveGroupForUser(userId);
      if (res.status === 'NO_GROUP') {
        replyMessages(event.replyToken, [{
          type: 'text',
          text: '👋 歡迎使用課程排程與堂數小幫手！\n尚未偵測到您的訓練群組，請先將本機器人加入群組並由管理員點擊「📝 登記此群組」，再於群組點擊「🙋 成員報到」或開啟月曆。'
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

  // Postback 連點防呆鎖（3 秒）：命中時直接靜默 return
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
        text: '尚未偵測到您的訓練群組，請先將本機器人加入群組並完成登記與成員報到。'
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
      text: '尚未偵測到您的訓練群組，請先將本機器人加入群組並完成登記與成員報到。'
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
      text: '尚未偵測到您的訓練群組，請先將本機器人加入群組並完成登記與成員報到。'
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
  const members = (event && event.joined && event.joined.members) || [];
  let count = 0;
  members.forEach(m => {
    if (!m || !m.userId) return;
    const name = fetchGroupMemberName(groupId, m.userId);
    upsertUser(groupId, m.userId, name, 'pending', 'active', false, false);
    count++;
  });
  // 極致靜默：絕不發送任何群組歡迎訊息
  return { count: count, silent: true };
}

function handleMemberLeft(groupId, event) {
  const members = (event && event.left && event.left.members) || [];
  members.forEach(m => {
    if (m && m.userId) markUserLeft(groupId, m.userId);
  });
}

function ensureUserRegistered(groupId, userId, fallbackName) {
  let user = getUser(groupId, userId);
  if (user && user.status === 'active') return user;

  const latestName = fallbackName || fetchGroupMemberName(groupId, userId);
  if (!user) {
    user = upsertUser(groupId, userId, latestName, 'pending', 'active', false, false);
  } else {
    user = upsertUser(
      groupId,
      userId,
      latestName !== '群組成員' ? latestName : user.displayName,
      user.role || 'pending',
      'active',
      false,
      user.isGroupAdmin
    );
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

  // 下架舊版自助搶綁：若收到舊卡片點擊則回覆統一提示
  if (action === 'claim_role' || action === 'reclaim_prompt') {
    replyMessages(event.replyToken, [{
      type: 'text',
      text: '⚠️ 身分已改由群組管理員於月曆『👥 成員』統一指派'
    }], fallbackTo);
    return;
  }

  const user = ensureUserRegistered(groupId, userId);
  const caps = resolveUserCapabilities(user.role, Boolean(user.isGroupAdmin), isSystemAdmin(userId), isTestGroup(groupId));

  if (action === 'panel_hub') {
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
    return;
  }

  if (action === 'open_calendar') {
    const openTab = params.view === 'members' ? 'members' : '';
    const calUrl = buildLiffCalendarUrl(groupId, openTab) || buildPersonalCalendarUrl(groupId, userId, params.view || 'calendar');
    if (!calUrl) {
      replyMessages(event.replyToken, [{ type: 'text', text: '⚠️ 無法取得月曆網址，請確認已設定 LIFF_ID' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildDirectCalendarLinkCard(user.displayName, calUrl)], fallbackTo);
    return;
  }

  // pending 使用者不可執行任何課表或帳務操作
  if (user.role === 'pending') {
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
    return;
  }

  if (action === 'sub_status') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 查詢堂數僅限學生操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildStatusSubPanel(groupId, null, caps)], fallbackTo);
    return;
  }
  if (action === 'sub_schedule_overview') {
    if (!caps.canExportSchedule) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 您目前沒有檢視排課現況的權限' }], fallbackTo);
      return;
    }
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
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 今日扣課僅限學生操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildTodayDeductPickerCard(groupId, params.sched_id || '', caps)], fallbackTo);
    return;
  }
  if (action === 'sub_adjust') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 增減堂數僅限學生操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildAdjustSubPanel(groupId, null, caps)], fallbackTo);
    return;
  }
  if (action === 'sub_settings') {
    if (!caps.canManageLedger && !caps.canExportSchedule && !caps.canResetGroupData) {
      replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildSettingsSubPanel(null, caps)], fallbackTo);
    return;
  }
  if (action === 'ack_schedule') {
    replyMessages(event.replyToken, [{ type: 'text', text: `✅ ${user.displayName} 已確認課表異動。` }], fallbackTo);
    return;
  }
  if (action === 'delta') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 扣課與增減堂數僅限學生操作' }], fallbackTo);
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
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 沖銷紀錄僅限學生操作' }], fallbackTo);
      return;
    }
    handleVoidAction(groupId, user, params.tx_id, event.webhookEventId, event.replyToken, fallbackTo);
    return;
  }
  if (action === 'history') {
    if (!caps.canManageLedger) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 歷史明細僅限學生操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildHistoryCard(groupId, 10)], fallbackTo);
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
  if (action === 'reset_ask') {
    if (!caps.canResetGroupData) {
      replyMessages(event.replyToken, [{ type: 'text', text: '🔒 一鍵清空僅限系統管理員操作' }], fallbackTo);
      return;
    }
    replyMessages(event.replyToken, [buildSettingsSubPanel({ type: 'confirm_reset', text: '⚠️ 確定清空本群所有紀錄與排課？' }, caps)], fallbackTo);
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
    replyMessages(event.replyToken, [{ type: 'text', text: '✅ 已清空本群所有紀錄與排課，請返回群組重新點擊「📝 登記此群組」。' }], fallbackTo);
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

  if (rawText === '切換群組') {
    const groups = getUserActiveGroups(userId);
    replyMessages(event.replyToken, [buildGroupSelectorCard(groups)], fallbackTo);
    return;
  }

  const curUser = ensureUserRegistered(groupId, userId);
  const curCaps = resolveUserCapabilities(curUser.role, Boolean(curUser.isGroupAdmin), isSystemAdmin(userId), isTestGroup(groupId));

  // pending 使用者發送任一文字一律顯示待指派狀態卡或群管初始化面板
  if (curUser.role === 'pending') {
    replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
    return;
  }

  const addFlagKey = `add_course_${groupId}_${userId}`;
  if (cache.get(addFlagKey)) {
    cache.remove(addFlagKey);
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
    replyMessages(event.replyToken, [buildAdjustSubPanel(groupId, { text: `✨ 已新增【${cleanName}】` }, curCaps)], fallbackTo);
    return;
  }

  if (GROUP_TRIGGER_KEYWORDS.includes(rawText.toLowerCase())) {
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
      if (!curCaps.canManageLedger) {
        replyMessages(event.replyToken, [{ type: 'text', text: '🔒 批次調整僅限學生操作' }], fallbackTo);
        return;
      }
      const txId = generateTxId();
      const labels = [];
      pairs.forEach(p => {
        const txType = p.delta > 0 ? 'PURCHASE' : 'ADJUST';
        appendLedgerRow(txId, groupId, curUser, txType, p.courseName, p.delta, '快速批次輸入', '', '', event.webhookEventId);
        labels.push(`${p.courseName} ${p.delta > 0 ? '+' + p.delta : p.delta}`);
      });
      replyMessages(event.replyToken, [
        buildAdjustSubPanel(groupId, { text: `✅ ${curUser.displayName}：${labels.join('、')}`, voidTxId: txId }, curCaps)
      ], fallbackTo);
      return;
    }
  }

  // 未命中的一般私訊文字，回覆主選單導引避免石沉大海
  replyMessages(event.replyToken, [buildHubCard(groupId, userId, null)], fallbackTo);
}

// ==========================================
// 10. 扣課增減與沖銷邏輯（含今日排課連動防重複）
// ==========================================
function handleDeltaAction(groupId, user, courseName, val, force, usePool, scheduleId, webhookEventId, replyToken, replyFallbackId) {
  const fallbackTo = replyFallbackId || user.userId || groupId;
  const caps = resolveUserCapabilities(
    user && user.role,
    Boolean(user && user.isGroupAdmin),
    isSystemAdmin(user && user.userId),
    isTestGroup(groupId)
  );
  if (!caps.canManageLedger) {
    replyMessages(replyToken, [{ type: 'text', text: '🔒 扣課與增減堂數僅限學生操作' }], fallbackTo);
    return;
  }
  const courses = getActiveCourses(groupId);
  const targetCourse = courses.find(c => c.courseName === courseName);
  if (!targetCourse) {
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `⚠️ 找不到專項：${courseName}` }, caps)], fallbackTo);
    return;
  }

  if (val > 0) {
    const txId = generateTxId();
    appendLedgerRow(txId, groupId, user, 'PURCHASE', courseName, 1, '面板 +1', '', '', webhookEventId);
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} +1`, voidTxId: txId }, caps)], fallbackTo);
    return;
  }

  if (scheduleId) {
    const existingDeductTx = getScheduleDeductedTx(groupId, scheduleId);
    if (existingDeductTx) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: 'ℹ️ 此堂排課已完成扣款，無需重複操作', voidTxId: existingDeductTx }, caps)], fallbackTo);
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
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} -1 (代扣)`, voidTxId: txId }, caps)], fallbackTo);
      return;
    }
    if (!targetCourse.isPool && poolCourse && poolBal > 0) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { type: 'confirm_pool', text: `💡 ${courseName} 為 0，改由「${poolCourse}」扣？`, course: courseName, scheduleId }, caps)], fallbackTo);
      return;
    }
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `⚠️「${courseName}」餘額為 0` }, caps)], fallbackTo);
    return;
  }

  if (!force && !targetCourse.isPool) {
    const recent = findRecentConsume(groupId, courseName, 3);
    if (recent) {
      replyMessages(replyToken, [buildAdjustSubPanel(groupId, { type: 'confirm_double', text: `⚠️ 3分鐘內已扣過 ${courseName}，再扣？`, course: courseName, scheduleId }, caps)], fallbackTo);
      return;
    }
  }

  const txId = generateTxId();
  const txType = targetCourse.isPool ? 'ADJUST' : 'CONSUME';
  appendLedgerRow(txId, groupId, user, txType, courseName, -1, scheduleId ? '今日課表扣課 -1' : '面板 -1', '', scheduleId, webhookEventId);
  if (scheduleId) markScheduleDeducted(groupId, scheduleId, txId);
  replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `✅ ${user.displayName}：${courseName} -1`, voidTxId: txId }, caps)], fallbackTo);
}

function handleVoidAction(groupId, user, targetTxId, webhookEventId, replyToken, replyFallbackId) {
  const fallbackTo = replyFallbackId || user.userId || groupId;
  const caps = resolveUserCapabilities(
    user && user.role,
    Boolean(user && user.isGroupAdmin),
    isSystemAdmin(user && user.userId),
    isTestGroup(groupId)
  );
  if (!caps.canManageLedger) {
    replyMessages(replyToken, [{ type: 'text', text: '🔒 沖銷紀錄僅限學生操作' }], fallbackTo);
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
    replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: 'ℹ️ 該筆紀錄已撤銷' }, caps)], fallbackTo);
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
  replyMessages(replyToken, [buildAdjustSubPanel(groupId, { text: `↩️ ${user.displayName} 已撤銷` }, caps)], fallbackTo);
}
