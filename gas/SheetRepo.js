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
      const dStr = formatDateCell(data[i][2]);
      if (dStr && dStr.length >= 7) {
        invalidateMonthCache(groupId, dStr.slice(0, 7), { dateStr: dStr });
      }
      break;
    }
  }
}

function clearScheduleDeductedByTx(groupId, txId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  const affectedDates = [];
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === groupId && data[i][9] === txId) {
      sheet.getRange(i + 1, 10).setValue('');
      const dStr = formatDateCell(data[i][2]);
      if (dStr && dStr.length >= 7) {
        affectedDates.push(dStr);
      }
      break;
    }
  }
  affectedDates.forEach(dStr => {
    invalidateMonthCache(groupId, dStr.slice(0, 7), { dateStr: dStr });
  });
}

// ==========================================
// 月曆查詢快取與 Schedules 局部讀寫引擎
// ==========================================
function shiftYearMonth(yearMonth, deltaMonths) {
  const parts = String(yearMonth || '').split('-').map(Number);
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    const nowYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    return shiftYearMonth(nowYm, deltaMonths);
  }
  const d = new Date(parts[0], parts[1] - 1 + Number(deltaMonths || 0), 1, 12, 0, 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthCacheKey(groupId, yearMonth) {
  return `cal_month_${groupId}_${yearMonth}`;
}

function getCachedMonthPayload(groupId, yearMonth) {
  if (!groupId || !yearMonth) return null;
  try {
    const raw = CacheService.getScriptCache().get(getMonthCacheKey(groupId, yearMonth));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch (e) {
    return null;
  }
}

function setCachedMonthPayload(groupId, yearMonth, data) {
  if (!groupId || !yearMonth || !data || typeof data !== 'object') return false;
  try {
    // 嚴禁快取污染：只快取該群組共享資料，絕不寫入 currentUser、user 或個人 undoToken
    const sanitized = {
      hasStudent: !!data.hasStudent,
      trainers: Array.isArray(data.trainers) ? data.trainers : [],
      config: data.config || null,
      monthStr: data.monthStr || yearMonth,
      monthDates: Array.isArray(data.monthDates) ? data.monthDates : [],
      weeklyLimits: data.weeklyLimits || {},
      slots: data.slots || {},
      dayNotes: data.dayNotes || {}
    };
    const serialized = JSON.stringify(sanitized);
    const byteSize = Utilities.newBlob(serialized).getBytes().length;
    if (byteSize >= 98000) {
      return false;
    }
    CacheService.getScriptCache().put(getMonthCacheKey(groupId, yearMonth), serialized, 60);
    return true;
  } catch (e) {
    return false;
  }
}

function invalidateMonthCache(groupId, yearMonth, options) {
  if (!groupId) return;
  const opts = options || {};
  const cache = CacheService.getScriptCache();
  const targetMonths = new Set();

  function addMonthWithAdj(ym, withAdj) {
    if (!ym || ym.length < 7) return;
    const cleanYm = String(ym).slice(0, 7);
    targetMonths.add(cleanYm);
    if (withAdj) {
      targetMonths.add(shiftYearMonth(cleanYm, -1));
      targetMonths.add(shiftYearMonth(cleanYm, 1));
    }
  }

  function isBoundaryDate(dateStr) {
    if (!dateStr || String(dateStr).length < 10) return false;
    const dayNum = Number(String(dateStr).slice(8, 10));
    return (dayNum >= 1 && dayNum <= 6) || (dayNum >= 25 && dayNum <= 31);
  }

  let needAdjacent = opts.includeAdjacent === true;
  if (opts.dateStr && isBoundaryDate(opts.dateStr)) {
    needAdjacent = true;
  }
  if (Array.isArray(opts.dates) && opts.dates.some(isBoundaryDate)) {
    needAdjacent = true;
  }

  if (yearMonth) {
    addMonthWithAdj(yearMonth, needAdjacent);
  } else if (opts.dateStr && String(opts.dateStr).length >= 7) {
    addMonthWithAdj(String(opts.dateStr).slice(0, 7), needAdjacent);
  } else {
    const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    addMonthWithAdj(todayYm, true);
  }

  if (Array.isArray(opts.months)) {
    opts.months.forEach(m => addMonthWithAdj(m, needAdjacent));
  }
  if (Array.isArray(opts.dates)) {
    opts.dates.forEach(d => {
      if (d && String(d).length >= 7) {
        addMonthWithAdj(String(d).slice(0, 7), isBoundaryDate(d) || opts.includeAdjacent === true);
      }
    });
  }

  const keys = Array.from(targetMonths).map(ym => getMonthCacheKey(groupId, ym));
  if (keys.length === 0) return;
  try {
    cache.removeAll(keys);
  } catch (e) {
    keys.forEach(k => {
      try { cache.remove(k); } catch (err) {}
    });
  }
}

function normalizeScheduleRow(groupId, recordOrRow, lastCol, existingRow) {
  const numCols = Math.max(10, Number(lastCol) || 10);
  const now = new Date();
  let row;

  if (Array.isArray(recordOrRow)) {
    row = recordOrRow.slice();
    row[0] = row[0] || (existingRow ? existingRow[0] : generateSchedId());
    row[1] = groupId;
    const formattedDate = formatDateCell(row[2]);
    row[2] = formattedDate ? ("'" + formattedDate) : '';
    row[3] = Number(row[3]);
    row[8] = row[8] || now;
    if (row[9] === undefined) row[9] = existingRow ? (existingRow[9] || '') : '';
  } else {
    const rec = recordOrRow || {};
    const targetHour = (rec.hour !== undefined) ? Number(rec.hour) : Number(rec.timeSlot);
    const formattedDate = formatDateCell(rec.date);
    row = [
      rec.scheduleId || (existingRow ? existingRow[0] : generateSchedId()),
      groupId,
      formattedDate ? ("'" + formattedDate) : '',
      targetHour,
      rec.status !== undefined ? rec.status : (existingRow ? existingRow[4] : 'OPEN'),
      rec.trainerId !== undefined ? rec.trainerId : (existingRow ? existingRow[5] : ''),
      rec.trainerName !== undefined ? rec.trainerName : (existingRow ? existingRow[6] : ''),
      rec.courseName !== undefined ? rec.courseName : (existingRow ? existingRow[7] : '未定'),
      rec.updatedAt || now,
      rec.deductedTxId !== undefined ? rec.deductedTxId : (existingRow ? existingRow[9] : '')
    ];
  }

  while (row.length < numCols) {
    const idx = row.length;
    row.push((existingRow && existingRow[idx] !== undefined) ? existingRow[idx] : '');
  }
  return row.slice(0, numCols);
}

function getScheduleRowsByMonth(groupId, yearMonth) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  if (!sheet) {
    return { rows: [], rowIndices: [], isContiguous: true, startRow: 0, numRows: 0 };
  }
  const data = sheet.getDataRange().getValues();
  const rows = [];
  const rowIndices = [];

  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    const dStr = formatDateCell(r[2]);
    if (dStr.slice(0, 7) === yearMonth) {
      rows.push(r);
      rowIndices.push(i + 1);
    }
  }

  const numRows = rowIndices.length;
  const startRow = numRows > 0 ? rowIndices[0] : 0;
  const isContiguous = numRows <= 1 || (rowIndices[numRows - 1] - rowIndices[0] + 1 === numRows);

  return {
    rows: rows,
    rowIndices: rowIndices,
    isContiguous: isContiguous,
    startRow: startRow,
    numRows: numRows
  };
}

function upsertScheduleRow(groupId, slotRecord, context) {
  const sheet = (context && context.sheet) || SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = (context && Array.isArray(context.data)) ? context.data : sheet.getDataRange().getValues();
  const lastCol = Math.max(10, (context && context.lastCol) || sheet.getLastColumn());
  const targetDate = formatDateCell(slotRecord.date);
  const targetHour = (slotRecord.hour !== undefined) ? Number(slotRecord.hour) : Number(slotRecord.timeSlot);

  let foundIdx = -1;
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === groupId && formatDateCell(data[i][2]) === targetDate && Number(data[i][3]) === targetHour) {
      foundIdx = i;
      break;
    }
  }

  if (foundIdx !== -1) {
    const rowIndex = foundIdx + 1;
    const newRow = normalizeScheduleRow(groupId, slotRecord, lastCol, data[foundIdx]);
    sheet.getRange(rowIndex, 1, 1, lastCol).setValues([newRow]);
    if (context && Array.isArray(context.data)) {
      context.data[foundIdx] = newRow;
    }
    return { rowIndex: rowIndex, created: false, scheduleId: newRow[0], row: newRow };
  }

  const newRow = normalizeScheduleRow(groupId, slotRecord, lastCol, null);
  sheet.appendRow(newRow);
  if (context && Array.isArray(context.data)) {
    context.data.push(newRow);
  }
  return { rowIndex: sheet.getLastRow(), created: true, scheduleId: newRow[0], row: newRow };
}

function replaceMonthScheduleRows(groupId, yearMonth, newMonthRows) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  const lastCol = Math.max(10, sheet.getLastColumn());
  const normalizedRows = (newMonthRows || []).map(item => normalizeScheduleRow(groupId, item, lastCol, null));

  const rowIndices = [];
  const targetIdxSet = new Set();
  for (let i = 1; i < data.length; i++) {
    if (data[i][1] === groupId && formatDateCell(data[i][2]).slice(0, 7) === yearMonth) {
      rowIndices.push(i + 1);
      targetIdxSet.add(i);
    }
  }

  const oldCount = rowIndices.length;
  const newCount = normalizedRows.length;
  const isContiguous = oldCount <= 1 || (rowIndices[oldCount - 1] - rowIndices[0] + 1 === oldCount);

  // 情境 1：原本該月份無資料列，直接批次附加於表尾
  if (oldCount === 0) {
    if (newCount > 0) {
      const appendStart = Math.max(2, sheet.getLastRow() + 1);
      sheet.getRange(appendStart, 1, newCount, lastCol).setValues(normalizedRows);
    }
    return { strategy: 'append', written: newCount, oldCount: 0 };
  }

  // 情境 2：該月份在表中為完全連續區間，原位覆寫並僅對差額執行一次增刪
  if (isContiguous) {
    const startRow = rowIndices[0];
    const lastUsedRow = sheet.getLastRow();

    if (newCount === 0) {
      if (startRow + oldCount - 1 >= lastUsedRow) {
        sheet.getRange(startRow, 1, oldCount, lastCol).clearContent();
      } else {
        sheet.deleteRows(startRow, oldCount);
      }
    } else if (newCount === oldCount) {
      sheet.getRange(startRow, 1, newCount, lastCol).setValues(normalizedRows);
    } else if (newCount < oldCount) {
      sheet.getRange(startRow, 1, newCount, lastCol).setValues(normalizedRows);
      const delStart = startRow + newCount;
      const delCount = oldCount - newCount;
      if (delStart + delCount - 1 >= lastUsedRow) {
        sheet.getRange(delStart, 1, delCount, lastCol).clearContent();
      } else {
        sheet.deleteRows(delStart, delCount);
      }
    } else {
      const extra = newCount - oldCount;
      sheet.insertRowsAfter(startRow + oldCount - 1, extra);
      sheet.getRange(startRow, 1, newCount, lastCol).setValues(normalizedRows);
    }
    return { strategy: 'contiguous', written: newCount, oldCount: oldCount };
  }

  // 情境 3：列號離散分布，記憶體內重組後單次批次 setValues 覆寫並清除尾部多餘空白列
  const headerRow = data[0].slice();
  while (headerRow.length < lastCol) headerRow.push('');
  const keptRows = [headerRow.slice(0, lastCol)];

  for (let i = 1; i < data.length; i++) {
    if (targetIdxSet.has(i)) continue;
    const r = data[i].slice();
    while (r.length < lastCol) r.push('');
    const dStr = formatDateCell(r[2]);
    if (dStr) r[2] = "'" + dStr;
    keptRows.push(r.slice(0, lastCol));
  }

  normalizedRows.forEach(r => keptRows.push(r));

  sheet.getRange(1, 1, keptRows.length, lastCol).setValues(keptRows);
  if (data.length > keptRows.length) {
    const trailingCount = data.length - keptRows.length;
    sheet.getRange(keptRows.length + 1, 1, trailingCount, lastCol).clearContent();
  }
  return { strategy: 'non_contiguous_batch', written: newCount, oldCount: oldCount };
}

// ==========================================
// 12. 環境參數、LIFF 驗票、多群組解析與快取工具函式
// ==========================================
function getLineToken() {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token) throw new Error('尚未設定指令碼屬性 LINE_CHANNEL_ACCESS_TOKEN');
  return token;
}

function getLineLoginChannelId() {
  const channelId = PropertiesService.getScriptProperties().getProperty('LINE_LOGIN_CHANNEL_ID');
  if (!channelId) throw new Error('尚未設定指令碼屬性 LINE_LOGIN_CHANNEL_ID');
  return String(channelId).trim();
}

function getLiffId() {
  return String(PropertiesService.getScriptProperties().getProperty('LIFF_ID') || '').trim();
}

function getBotBasicId() {
  return String(PropertiesService.getScriptProperties().getProperty('BOT_BASIC_ID') || '').trim();
}

function getTestGroupId() {
  return String(PropertiesService.getScriptProperties().getProperty('TEST_GROUP_ID') || '').trim();
}

function isTestGroup(groupId) {
  const testGroupId = getTestGroupId();
  return Boolean(groupId && testGroupId && String(groupId).trim() === testGroupId);
}

function getAdminUserIds() {
  const raw = String(PropertiesService.getScriptProperties().getProperty('ADMIN_USER_IDS') || '');
  return raw
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
}

function isSystemAdmin(userId) {
  const cleanId = String(userId || '').trim();
  if (!cleanId) return false;
  return getAdminUserIds().includes(cleanId);
}

function resolveUserCapabilities(role, isAdmin, isTestGroupFlag) {
  const r = String(role || '').trim();
  const admin = Boolean(isAdmin);
  const testGrp = Boolean(isTestGroupFlag);
  return {
    canManageSchedule: r === 'student',
    canBookSlots: r === 'trainer',
    canSetEmoji: r === 'trainer',
    canExportSchedule: Boolean(r),
    canManageLedger: r === 'student',
    canPreviewTrainerView: admin,
    canUseTestTools: Boolean(admin && testGrp),
    canResetGroupData: admin
  };
}

function computeSha256Hex(rawText) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(rawText || ''));
  return bytes.map(b => ((b < 0 ? b + 256 : b).toString(16).padStart(2, '0'))).join('');
}

function verifyLiffIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('AUTH_INVALID_TOKEN');
  }

  const hash = computeSha256Hex(idToken);
  const cacheKey = 'liff_tok_' + hash;
  const cache = CacheService.getScriptCache();
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.userId) return parsed;
    } catch (e) {}
  }

  const clientId = getLineLoginChannelId();
  const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post',
    payload: {
      id_token: idToken,
      client_id: clientId
    },
    muteHttpExceptions: true
  });

  if (res.getResponseCode() !== 200) {
    throw new Error('AUTH_INVALID_TOKEN');
  }

  let data = null;
  try {
    data = JSON.parse(res.getContentText());
  } catch (e) {
    throw new Error('AUTH_INVALID_TOKEN');
  }

  if (!data || !data.sub) {
    throw new Error('AUTH_INVALID_TOKEN');
  }

  const verified = {
    userId: String(data.sub),
    name: data.name || '',
    picture: data.picture || ''
  };
  cache.put(cacheKey, JSON.stringify(verified), 300);
  return verified;
}

function getUserActiveGroups(userId) {
  if (!userId) return [];
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  if (!sheet) return [];

  const data = sheet.getDataRange().getValues();
  const cache = CacheService.getScriptCache();
  const seen = new Set();
  const list = [];

  for (let i = 1; i < data.length; i++) {
    const gid = String(data[i][0] || '').trim();
    const uid = String(data[i][1] || '').trim();
    const status = String(data[i][4] || '').trim();
    if (!gid || uid !== userId || status === 'left') continue;
    if (seen.has(gid)) continue;
    seen.add(gid);

    const cachedName = cache.get('grp_name_' + gid);
    const groupName = cachedName || ('訓練群組 (' + gid.slice(-4) + ')');
    list.push({
      groupId: gid,
      groupName: groupName,
      role: data[i][3] || 'trainer',
      emoji: data[i][6] || '',
      displayName: data[i][2] || ''
    });
  }
  return list;
}

function setUserPreferredGroup(userId, groupId) {
  if (!userId || !groupId) return;
  CacheService.getScriptCache().put('active_grp_' + userId, String(groupId), 21600);
}

function clearUserPreferredGroup(userId) {
  if (!userId) return;
  CacheService.getScriptCache().remove('active_grp_' + userId);
}

function resolveActiveGroupForUser(userId, requestedGroupId) {
  const groups = getUserActiveGroups(userId);
  if (groups.length === 0) {
    return { status: 'NO_GROUP', groups: [] };
  }

  if (requestedGroupId && groups.some(g => g.groupId === requestedGroupId)) {
    setUserPreferredGroup(userId, requestedGroupId);
    return { status: 'OK', groupId: requestedGroupId, groups: groups };
  }

  if (groups.length === 1) {
    return { status: 'OK', groupId: groups[0].groupId, groups: groups };
  }

  const cachedGid = CacheService.getScriptCache().get('active_grp_' + userId);
  if (cachedGid && groups.some(g => g.groupId === cachedGid)) {
    return { status: 'OK', groupId: cachedGid, groups: groups };
  }

  return { status: 'NEED_SELECT', groups: groups };
}

function getWebAppExecUrl() {
  const url = ScriptApp.getService().getUrl() || '';
  return url.replace(/\/dev$/, '/exec');
}

function buildLiffCalendarUrl(groupId) {
  const liffId = getLiffId();
  if (!liffId) return '';
  if (groupId) {
    return `https://liff.line.me/${liffId}?groupId=${encodeURIComponent(groupId)}`;
  }
  return `https://liff.line.me/${liffId}`;
}

function buildOaMessageUrl(prefillText) {
  const basicId = getBotBasicId();
  if (!basicId) return '';
  const text = prefillText || '選單';
  return `https://line.me/R/oaMessage/${encodeURIComponent(basicId)}/?${encodeURIComponent(text)}`;
}

function buildPersonalCalendarUrl(groupId, userId, view) {
  const liffUrl = buildLiffCalendarUrl(groupId);
  if (liffUrl) return liffUrl;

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

function invalidateUserCache(groupId, userId) {
  const cache = CacheService.getScriptCache();
  if (groupId) cache.remove(`users_${groupId}`);
  if (groupId && userId) cache.remove(`user_${groupId}_${userId}`);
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

function batchUpsertWeeklyMax(groupId, weeklyOverrides) {
  if (!weeklyOverrides || typeof weeklyOverrides !== 'object') return;
  const keys = Object.keys(weeklyOverrides);
  if (keys.length === 0) return;

  const wSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.WEEKLY_RULES);
  const wData = wSheet.getDataRange().getValues();
  const numCols = Math.max(3, wSheet.getLastColumn());
  const rowMap = {};

  for (let i = 1; i < wData.length; i++) {
    while (wData[i].length < numCols) wData[i].push('');
    if (wData[i][0] === groupId) {
      rowMap[formatDateCell(wData[i][1])] = i;
    }
  }

  let changed = false;
  keys.forEach(weekStartStr => {
    const val = Number(weeklyOverrides[weekStartStr]);
    if (rowMap[weekStartStr] !== undefined) {
      wData[rowMap[weekStartStr]][2] = val;
      changed = true;
    } else {
      const newRow = [groupId, "'" + weekStartStr, val];
      while (newRow.length < numCols) newRow.push('');
      wData.push(newRow);
      changed = true;
    }
  });

  if (changed) {
    wSheet.getRange(1, 1, wData.length, numCols).setValues(wData);
  }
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
  const affectedMonths = new Set();
  [SHEETS.LEDGER, SHEETS.USERS, SHEETS.COURSES, SHEETS.SCHEDULES, SHEETS.WEEKLY_RULES, SHEETS.SCHED_CONFIG].forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return;
    const data = sheet.getDataRange().getValues();
    const gCol = (name === SHEETS.LEDGER) ? 2 : (name === SHEETS.SCHEDULES ? 1 : 0);
    for (let i = data.length - 1; i >= 1; i--) {
      if (data[i][gCol] === groupId) {
        if (name === SHEETS.SCHEDULES) {
          const dStr = formatDateCell(data[i][2]);
          if (dStr && dStr.length >= 7) affectedMonths.add(dStr.slice(0, 7));
        }
        sheet.deleteRow(i + 1);
      }
    }
  });
  invalidateGroupCache(groupId);
  const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  invalidateMonthCache(groupId, todayYm, {
    includeAdjacent: true,
    months: Array.from(affectedMonths)
  });
}

function ensureDefaultCourses(groupId) {
  if (getActiveCourses(groupId).length > 0) return;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.COURSES);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId) return;
  }
  const rows = DEFAULT_COURSES.map(c => [groupId, c.name, c.isPool, c.lowThreshold, true]);
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 5).setValues(rows);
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

  try {
    const profileUrl = `https://api.line.me/v2/bot/profile/${userId}`;
    const pRes = UrlFetchApp.fetch(profileUrl, {
      method: 'get',
      headers: { Authorization: 'Bearer ' + getLineToken() },
      muteHttpExceptions: true
    });
    if (pRes.getResponseCode() === 200) return JSON.parse(pRes.getContentText()).displayName || '群組成員';
  } catch (e) {}

  return '群組成員';
}

function replyMessages(replyToken, messages, fallbackTargetId) {
  if (!replyToken) return;
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getLineToken() },
    payload: JSON.stringify({ replyToken, messages }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    logError(fallbackTargetId || '', 'LINE_REPLY_ERROR', `HTTP ${res.getResponseCode()}: ${res.getContentText()}`, JSON.stringify(messages));
    if (fallbackTargetId) {
      pushMessages(fallbackTargetId, messages);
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
