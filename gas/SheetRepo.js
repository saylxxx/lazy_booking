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
