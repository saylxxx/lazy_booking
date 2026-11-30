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
