// ==========================================
// 請求層級記憶體快取與 ?perf=1 輕量效能埋點（Task 08）
// ==========================================
var _GAS_INSTANCE_WARM = false;
var _REQ_CACHE = null;
var _REQ_META = null;
var _PERF_CTX = null;
const TEMP_COACH_PREFIX = 'TEMP_COACH_';
const DEFAULT_TEMP_COACH_EMOJIS = ['👤', '🏋️', '⚡', '🔥', '🦁', '🦊', '🐻', '🐯', '🦅', '🐺', '🦈', '🎯'];

function isTempCoachId(userId) {
  return typeof userId === 'string' && userId.trim().startsWith(TEMP_COACH_PREFIX);
}

function generateTempCoachId() {
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${TEMP_COACH_PREFIX}${Date.now()}_${rand}`;
}

function createEmptyRequestCache_() {
  return {
    usersByGroup: {},
    userByKey: {},
    userGroupsByUid: {},
    resolvedGroupByKey: {},
    groupRecordById: {},
    groupNameById: {},
    schedConfigByGroup: {},
    weeklyOverridesByGroup: {}
  };
}

function resetRequestCache(enablePerf, isColdStart, startedAt) {
  _REQ_CACHE = createEmptyRequestCache_();
  const startMs = (typeof startedAt === 'number' && isFinite(startedAt)) ? startedAt : Date.now();
  _REQ_META = {
    startedAt: startMs,
    coldStart: Boolean(isColdStart)
  };
  if (enablePerf === true) {
    _PERF_CTX = {
      startedAt: startMs,
      coldStart: Boolean(isColdStart),
      authMs: 0,
      sheetReads: [],
      cacheHits: {}
    };
  } else {
    _PERF_CTX = null;
  }
}

function enableRequestPerf() {
  if (!_REQ_CACHE) {
    _REQ_CACHE = createEmptyRequestCache_();
  }
  const meta = _REQ_META || { startedAt: Date.now(), coldStart: false };
  if (!_PERF_CTX) {
    _PERF_CTX = {
      startedAt: meta.startedAt,
      coldStart: Boolean(meta.coldStart),
      authMs: 0,
      sheetReads: [],
      cacheHits: {}
    };
  }
}

function isRequestCacheActive() {
  return _REQ_CACHE !== null;
}

function isRequestPerfEnabled() {
  return _PERF_CTX !== null;
}

function clearRequestCache() {
  _REQ_CACHE = null;
  _REQ_META = null;
  _PERF_CTX = null;
}

function recordPerfSheetRead(sheetName, rows, ms) {
  if (!_PERF_CTX) return;
  _PERF_CTX.sheetReads.push({
    sheet: String(sheetName || ''),
    rows: Number(rows) || 0,
    ms: Math.max(0, Math.round(Number(ms) || 0))
  });
}

function recordPerfCache(category, status) {
  if (!_PERF_CTX || !category) return;
  const key = String(category);
  const val = status === 'HIT' ? 'HIT' : 'MISS';
  // 同一請求內若已發生 MISS，保持 MISS 以誠實反映快取未命中
  if (_PERF_CTX.cacheHits[key] === 'MISS') return;
  _PERF_CTX.cacheHits[key] = val;
}

function setPerfAuthMs(ms) {
  if (!_PERF_CTX) return;
  _PERF_CTX.authMs = Math.max(0, Math.round(Number(ms) || 0));
}

function buildPerfReport() {
  if (!_PERF_CTX) return null;
  return {
    coldStart: Boolean(_PERF_CTX.coldStart),
    serverTotalMs: Math.max(0, Math.round(Date.now() - _PERF_CTX.startedAt)),
    authMs: _PERF_CTX.authMs,
    sheetReads: _PERF_CTX.sheetReads.slice(),
    cacheHits: Object.assign({}, _PERF_CTX.cacheHits)
  };
}

function readSheetValuesTracked(sheetName) {
  const t0 = Date.now();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) return null;
  const values = sheet.getDataRange().getValues();
  recordPerfSheetRead(sheetName, values.length, Date.now() - t0);
  return values;
}

function readSheetWithHandleTracked(sheetName) {
  const t0 = Date.now();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) return { sheet: null, data: null };
  const data = sheet.getDataRange().getValues();
  recordPerfSheetRead(sheetName, data.length, Date.now() - t0);
  return { sheet: sheet, data: data };
}

function parseSheetBool(val) {
  return val === true || String(val || '').trim().toUpperCase() === 'TRUE';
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

function getBusyCacheKey(userId, yearMonth) {
  return `busy_${userId}_${yearMonth}`;
}

function getCachedMonthPayload(groupId, yearMonth) {
  if (!groupId || !yearMonth) return null;
  try {
    const raw = CacheService.getScriptCache().get(getMonthCacheKey(groupId, yearMonth));
    if (!raw) {
      recordPerfCache('cal_month', 'MISS');
      return null;
    }
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      recordPerfCache('cal_month', 'HIT');
      return parsed;
    }
    recordPerfCache('cal_month', 'MISS');
    return null;
  } catch (e) {
    recordPerfCache('cal_month', 'MISS');
    return null;
  }
}

function setCachedMonthPayload(groupId, yearMonth, data) {
  if (!groupId || !yearMonth || !data || typeof data !== 'object') return false;
  try {
    // 嚴禁快取污染：只快取該群組共享資料，絕不寫入 currentUser、user、isAdmin、isGroupAdmin、capabilities、myBusySlots、_perf 或個人 undoToken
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
    CacheService.getScriptCache().put(getMonthCacheKey(groupId, yearMonth), serialized, 300);
    return true;
  } catch (e) {
    return false;
  }
}

function invalidateUserBusyCache(userId, months) {
  if (!userId) return;
  const cache = CacheService.getScriptCache();
  const targetMonths = new Set();
  if (Array.isArray(months) && months.length > 0) {
    months.forEach(m => {
      if (m && String(m).length >= 7) targetMonths.add(String(m).slice(0, 7));
    });
  } else {
    const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    targetMonths.add(shiftYearMonth(todayYm, -1));
    targetMonths.add(todayYm);
    targetMonths.add(shiftYearMonth(todayYm, 1));
  }
  const keys = Array.from(targetMonths).map(ym => getBusyCacheKey(userId, ym));
  if (keys.length === 0) return;
  try {
    cache.removeAll(keys);
  } catch (e) {
    keys.forEach(k => {
      try { cache.remove(k); } catch (err) {}
    });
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

  const monthList = Array.from(targetMonths);
  const keySet = new Set();
  monthList.forEach(ym => keySet.add(getMonthCacheKey(groupId, ym)));

  // 同步失效該群組所有 active 真實成員（及額外指定真實成員）對應月份的跨群忙碌快取 busy_{uid}_{ym}
  const memberIdSet = new Set();
  if (opts.skipUsersLookup !== true) {
    try {
      const activeUsers = getActiveGroupUsers(groupId);
      activeUsers.forEach(u => {
        if (u && u.userId && !isTempCoachId(u.userId)) memberIdSet.add(u.userId);
      });
    } catch (e) {}
  }
  if (Array.isArray(opts.extraUserIds)) {
    opts.extraUserIds.forEach(uid => {
      const cleanUid = String(uid || '').trim();
      if (cleanUid && !isTempCoachId(cleanUid)) memberIdSet.add(cleanUid);
    });
  }
  memberIdSet.forEach(uid => {
    monthList.forEach(ym => keySet.add(getBusyCacheKey(uid, ym)));
  });

  const keys = Array.from(keySet);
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
  const numCols = Math.max(11, Number(lastCol) || 11);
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
    if (row[10] === undefined) row[10] = existingRow ? (existingRow[10] || '') : '';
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
      rec.deductedTxId !== undefined ? rec.deductedTxId : (existingRow ? existingRow[9] : ''),
      rec.studentIds !== undefined ? rec.studentIds : (existingRow ? (existingRow[10] || '') : '')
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
  const lastCol = Math.max(11, (context && context.lastCol) || sheet.getLastColumn());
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
  const lastCol = Math.max(11, sheet.getLastColumn());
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
// 跨群組個人總課表聚合與雙向撞課查詢核心（Task 07）
// ==========================================
function parseStudentIds(raw) {
  if (Array.isArray(raw)) {
    const seen = new Set();
    const out = [];
    raw.forEach(item => {
      const clean = String(item || '').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    });
    return out;
  }
  const str = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!str) return [];
  const seen = new Set();
  const out = [];
  str.split(',').forEach(part => {
    const clean = String(part || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  });
  return out;
}

function formatStudentIds(list) {
  return parseStudentIds(list).join(',');
}

function matchUserRoleOnScheduleRow(row, userId, groupInfo) {
  if (!row || !userId || !groupInfo || !groupInfo.role || groupInfo.role === 'pending') {
    return '';
  }
  const trainerId = String(row[5] || '').trim();
  if (trainerId && trainerId === userId) {
    return 'trainer';
  }
  if (groupInfo.role === 'student') {
    const studentIds = parseStudentIds(row[10]);
    if (studentIds.length === 0 || studentIds.includes(userId)) {
      return 'student';
    }
  }
  return '';
}

function getUserCrossGroupSchedules(userId, yearMonth, options) {
  const targetYm = yearMonth || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  const opts = options || {};
  const includeOpen = opts.includeOpen === true;
  const excludeGroupId = String(opts.excludeGroupId || '').trim();
  const allowedDatesSet = opts.allowedDatesSet || null;

  const emptyResult = {
    yearMonth: targetYm,
    items: [],
    conflictSlots: [],
    summary: {
      totalBooked: 0,
      asStudentCount: 0,
      asTrainerCount: 0,
      conflictCount: 0
    }
  };

  if (!userId) return emptyResult;

  const activeGroups = getUserActiveGroups(userId).filter(g => g && g.role && g.role !== 'pending');
  const groupMap = {};
  activeGroups.forEach(g => {
    if (excludeGroupId && g.groupId === excludeGroupId) return;
    groupMap[g.groupId] = g;
  });

  if (Object.keys(groupMap).length === 0) {
    return emptyResult;
  }

  let data = opts.preloadedSchedulesData;
  if (!Array.isArray(data)) {
    data = readSheetValuesTracked(SHEETS.SCHEDULES);
    if (!data) return emptyResult;
  }

  const items = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const gid = String(r[1] || '').trim();
    const grp = groupMap[gid];
    if (!grp) continue;

    const status = String(r[4] || '').trim();
    if (status !== 'BOOKED' && !(includeOpen && status === 'OPEN')) continue;

    const dStr = formatDateCell(r[2]);
    if (!dStr) continue;
    if (allowedDatesSet) {
      if (!allowedDatesSet.has(dStr)) continue;
    } else if (dStr.slice(0, 7) !== targetYm) {
      continue;
    }

    const myRole = matchUserRoleOnScheduleRow(r, userId, grp);
    if (!myRole) continue;

    items.push({
      scheduleId: r[0] || '',
      groupId: gid,
      groupName: grp.groupName || getGroupDisplayName(gid, false),
      date: dStr,
      hour: Number(r[3]),
      status: status,
      myRole: myRole,
      trainerId: String(r[5] || '').trim(),
      trainerName: String(r[6] || '').trim(),
      studentIds: parseStudentIds(r[10]),
      hasConflict: false
    });
  }

  items.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.hour !== b.hour) return a.hour - b.hour;
    return String(a.groupName || '').localeCompare(String(b.groupName || ''));
  });

  const bookedCountByKey = {};
  let totalBooked = 0;
  let asStudentCount = 0;
  let asTrainerCount = 0;

  items.forEach(it => {
    if (it.status !== 'BOOKED') return;
    totalBooked++;
    if (it.myRole === 'student') asStudentCount++;
    else if (it.myRole === 'trainer') asTrainerCount++;
    const key = `${it.date}_${it.hour}`;
    bookedCountByKey[key] = (bookedCountByKey[key] || 0) + 1;
  });

  const conflictSlotSet = new Set();
  items.forEach(it => {
    if (it.status !== 'BOOKED') return;
    const key = `${it.date}_${it.hour}`;
    if (bookedCountByKey[key] >= 2) {
      it.hasConflict = true;
      conflictSlotSet.add(key);
    }
  });

  const conflictSlots = Array.from(conflictSlotSet).sort();

  return {
    yearMonth: targetYm,
    items: items,
    conflictSlots: conflictSlots,
    summary: {
      totalBooked: totalBooked,
      asStudentCount: asStudentCount,
      asTrainerCount: asTrainerCount,
      conflictCount: conflictSlots.length
    }
  };
}

function filterBusyMapExcludingGroup_(allBusyMap, excludeGroupId) {
  const cleanExclude = String(excludeGroupId || '').trim();
  const out = {};
  if (!allBusyMap || typeof allBusyMap !== 'object') return out;
  Object.keys(allBusyMap).forEach(key => {
    const entries = Array.isArray(allBusyMap[key]) ? allBusyMap[key] : [];
    const filtered = cleanExclude
      ? entries.filter(e => e && String(e.groupId || '').trim() !== cleanExclude)
      : entries.slice();
    if (filtered.length > 0) {
      out[key] = filtered;
    }
  });
  return out;
}

function getUserBusySlotsInOtherGroups(userId, excludeGroupId, yearMonth, preloadedSchedulesData) {
  if (!userId || !yearMonth || isTempCoachId(userId)) return {};
  const cleanExclude = String(excludeGroupId || '').trim();

  // 單一群組使用者無他群可撞，直接回傳空物件避免無謂查快取或掃描 Schedules
  const activeGroups = getUserActiveGroups(userId).filter(g => (
    g && g.groupId && g.groupId !== cleanExclude && g.role && g.role !== 'pending'
  ));
  if (activeGroups.length === 0) return {};

  const cache = CacheService.getScriptCache();
  const busyKey = getBusyCacheKey(userId, yearMonth);
  try {
    const cachedRaw = cache.get(busyKey);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw);
      if (parsed && typeof parsed === 'object') {
        recordPerfCache('busy', 'HIT');
        return filterBusyMapExcludingGroup_(parsed, cleanExclude);
      }
    }
  } catch (e) {}

  recordPerfCache('busy', 'MISS');

  const monthDates = getMonthDateList(yearMonth);
  if (!monthDates || monthDates.length === 0) return {};

  const firstSunday = getSundayStr(parseYmd(monthDates[0]));
  const lastSunday = getSundayStr(parseYmd(monthDates[monthDates.length - 1]));
  const relevantDatesSet = new Set();
  let curSun = firstSunday;
  while (curSun <= lastSunday) {
    getWeekDateList(curSun).forEach(d => relevantDatesSet.add(d));
    curSun = addDaysStr(curSun, 7);
  }

  // 快取該使用者該月所有群組的 BOOKED 摘要，供同一使用者於不同群組切換時共用，再依 excludeGroupId 過濾
  const crossAll = getUserCrossGroupSchedules(userId, yearMonth, {
    includeOpen: false,
    excludeGroupId: '',
    allowedDatesSet: relevantDatesSet,
    preloadedSchedulesData: preloadedSchedulesData
  });

  const allBusyMap = {};
  (crossAll.items || []).forEach(it => {
    if (it.status !== 'BOOKED') return;
    const key = `${it.date}_${it.hour}`;
    if (!allBusyMap[key]) allBusyMap[key] = [];
    allBusyMap[key].push({
      groupId: it.groupId,
      groupName: it.groupName,
      myRole: it.myRole,
      trainerName: it.trainerName
    });
  });

  try {
    const serialized = JSON.stringify(allBusyMap);
    if (Utilities.newBlob(serialized).getBytes().length < 95000) {
      cache.put(busyKey, serialized, 300);
    }
  } catch (e) {}

  return filterBusyMapExcludingGroup_(allBusyMap, cleanExclude);
}

function findCrossGroupConflicts(userId, excludeGroupId, dateStr, hour, preloadedSchedulesData, preloadedActiveGroups) {
  const cleanUserId = String(userId || '').trim();
  const cleanExclude = String(excludeGroupId || '').trim();
  const targetDate = formatDateCell(dateStr);
  const targetHour = Number(hour);
  if (!cleanUserId || isTempCoachId(cleanUserId) || !targetDate || isNaN(targetHour)) return [];

  // 防線 3（寫必穿透）：寫入型撞課檢核嚴禁依賴快取，強制直讀最新 Users 與 Schedules
  const sourceGroups = Array.isArray(preloadedActiveGroups)
    ? preloadedActiveGroups
    : getUserActiveGroups(cleanUserId, { bypassCache: true });
  const activeGroups = sourceGroups.filter(g => (
    g && g.groupId && g.groupId !== cleanExclude && g.role && g.role !== 'pending'
  ));
  if (activeGroups.length === 0) return [];

  const groupMap = {};
  activeGroups.forEach(g => {
    groupMap[g.groupId] = g;
  });

  let data = preloadedSchedulesData;
  if (!Array.isArray(data)) {
    data = readSheetValuesTracked(SHEETS.SCHEDULES);
    if (!data) return [];
  }

  const conflicts = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const gid = String(r[1] || '').trim();
    const grp = groupMap[gid];
    if (!grp) continue;
    if (String(r[4] || '').trim() !== 'BOOKED') continue;
    if (formatDateCell(r[2]) !== targetDate) continue;
    if (Number(r[3]) !== targetHour) continue;

    const myRole = matchUserRoleOnScheduleRow(r, cleanUserId, grp);
    if (!myRole) continue;

    conflicts.push({
      scheduleId: r[0] || '',
      groupId: gid,
      groupName: grp.groupName || getGroupDisplayName(gid, false),
      myRole: myRole,
      date: targetDate,
      hour: targetHour,
      trainerName: String(r[6] || '').trim()
    });
  }
  return conflicts;
}

// ==========================================
// 12. 環境參數、權限能力分層、群組管理、LIFF 驗票與快取工具函式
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

function resolveUserCapabilities(role, isGroupAdmin, isSystemAdminFlag, isTestGroupFlag) {
  const r = String(role || '').trim();
  let groupAdmin = false;
  let sysAdmin = false;
  let testGrp = false;

  if (arguments.length === 3) {
    // 向下相容舊版 3 參數簽章：(role, isAdmin, isTestGroup)
    groupAdmin = false;
    sysAdmin = Boolean(isGroupAdmin);
    testGrp = Boolean(isSystemAdminFlag);
  } else {
    groupAdmin = Boolean(isGroupAdmin);
    sysAdmin = Boolean(isSystemAdminFlag);
    testGrp = Boolean(isTestGroupFlag);
  }

  return {
    canManageSchedule: r === 'student',
    canBookSlots: r === 'trainer',
    canSetEmoji: r === 'trainer',
    canExportSchedule: r === 'student' || r === 'trainer',
    canManageLedger: r === 'student',
    canManageMembers: Boolean(groupAdmin || sysAdmin),
    canSyncGroupInfo: Boolean(groupAdmin || sysAdmin),
    canPreviewTrainerView: Boolean(sysAdmin),
    canUseTestTools: Boolean(sysAdmin && testGrp),
    canResetGroupData: Boolean(sysAdmin)
  };
}

function computeSha256Hex(rawText) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(rawText || ''));
  return bytes.map(b => ((b < 0 ? b + 256 : b).toString(16).padStart(2, '0'))).join('');
}

function computeTokenCacheTtl(expSec, nowSec) {
  const expNum = Number(expSec);
  if (!isFinite(expNum) || expNum <= 0) return 0;
  const curSec = (nowSec !== undefined && nowSec !== null) ? Number(nowSec) : Math.floor(Date.now() / 1000);
  return Math.min(300, Math.max(0, Math.floor(expNum - curSec - 5)));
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
      const nowSec = Math.floor(Date.now() / 1000);
      if (parsed && parsed.userId && (!parsed.exp || Number(parsed.exp) > nowSec + 5)) {
        recordPerfCache('liff_tok', 'HIT');
        return parsed;
      }
    } catch (e) {}
  }
  recordPerfCache('liff_tok', 'MISS');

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

  const expNum = Number(data.exp) || 0;
  const verified = {
    userId: String(data.sub),
    name: data.name || '',
    picture: data.picture || '',
    exp: expNum
  };
  const ttl = computeTokenCacheTtl(expNum);
  if (ttl > 0) {
    cache.put(cacheKey, JSON.stringify(verified), ttl);
  }
  return verified;
}

// ==========================================
// 群組實體化、LINE Group Summary API 與真實名稱快取
// ==========================================
function isSandboxGroupId(groupId) {
  const gid = String(groupId || '').trim();
  return gid.startsWith('__E2E_SANDBOX') || gid.startsWith('TEST_GROUP_') || gid.startsWith('__TEST_');
}

function fetchLineGroupSummary(groupId) {
  if (!groupId || isSandboxGroupId(groupId)) return null;
  try {
    const url = `https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/summary`;
    const res = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: { Authorization: 'Bearer ' + getLineToken() },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return null;
    const data = JSON.parse(res.getContentText());
    if (!data || typeof data !== 'object') return null;
    return {
      groupId: data.groupId || groupId,
      groupName: String(data.groupName || '').trim(),
      pictureUrl: data.pictureUrl || ''
    };
  } catch (e) {
    return null;
  }
}

function invalidateGroupRecordCache(groupId) {
  if (!groupId) return;
  const cache = CacheService.getScriptCache();
  cache.remove(`grp_rec_${groupId}`);
  cache.remove(`grp_name_${groupId}`);
  if (_REQ_CACHE) {
    delete _REQ_CACHE.groupRecordById[groupId];
    delete _REQ_CACHE.groupNameById[groupId];
  }
}

function getGroupRecord(groupId) {
  if (!groupId) return null;
  if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.groupRecordById, groupId)) {
    return _REQ_CACHE.groupRecordById[groupId];
  }

  const cache = CacheService.getScriptCache();
  const cacheKey = `grp_rec_${groupId}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.groupId) {
        recordPerfCache('grp_rec', 'HIT');
        if (_REQ_CACHE) _REQ_CACHE.groupRecordById[groupId] = parsed;
        return parsed;
      }
    } catch (e) {}
  }
  recordPerfCache('grp_rec', 'MISS');

  const data = readSheetValuesTracked(SHEETS.GROUPS);
  if (!data) return null;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0] || '').trim() === groupId) {
      const rec = {
        row: i + 1,
        groupId: String(data[i][0] || '').trim(),
        groupName: String(data[i][1] || '').trim(),
        status: String(data[i][2] || '').trim(),
        ownerUserId: String(data[i][3] || '').trim(),
        createdAt: data[i][4] || '',
        updatedAt: data[i][5] || ''
      };
      cache.put(cacheKey, JSON.stringify(rec), 3600);
      if (_REQ_CACHE) _REQ_CACHE.groupRecordById[groupId] = rec;
      return rec;
    }
  }
  if (_REQ_CACHE) _REQ_CACHE.groupRecordById[groupId] = null;
  return null;
}

function getGroupDisplayName(groupId, forceRefresh) {
  if (!groupId) return '訓練群組';
  const fallback = `訓練群組 (${String(groupId).slice(-4)})`;
  if (!forceRefresh && _REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.groupNameById, groupId)) {
    return _REQ_CACHE.groupNameById[groupId];
  }

  const cache = CacheService.getScriptCache();
  const nameKey = `grp_name_${groupId}`;

  if (!forceRefresh) {
    const cachedName = cache.get(nameKey);
    if (cachedName) {
      recordPerfCache('grp_name', 'HIT');
      if (_REQ_CACHE) _REQ_CACHE.groupNameById[groupId] = cachedName;
      return cachedName;
    }
    recordPerfCache('grp_name', 'MISS');
  }

  const rec = getGroupRecord(groupId);
  if (!forceRefresh && rec && rec.groupName) {
    cache.put(nameKey, rec.groupName, 21600);
    if (_REQ_CACHE) _REQ_CACHE.groupNameById[groupId] = rec.groupName;
    return rec.groupName;
  }

  const summary = fetchLineGroupSummary(groupId);
  if (summary && summary.groupName) {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.GROUPS);
    if (sheet) {
      const data = sheet.getDataRange().getValues();
      let foundIdx = -1;
      for (let i = 1; i < data.length; i++) {
        if (String(data[i][0] || '').trim() === groupId) {
          foundIdx = i;
          break;
        }
      }
      if (foundIdx !== -1) {
        const updatedRow = data[foundIdx].slice();
        while (updatedRow.length < 6) updatedRow.push('');
        updatedRow[1] = summary.groupName;
        updatedRow[5] = new Date();
        sheet.getRange(foundIdx + 1, 1, 1, 6).setValues([updatedRow.slice(0, 6)]);
      }
    }
    invalidateGroupRecordCache(groupId);
    cache.put(nameKey, summary.groupName, 21600);
    if (_REQ_CACHE) _REQ_CACHE.groupNameById[groupId] = summary.groupName;
    return summary.groupName;
  }

  if (rec && rec.groupName) {
    cache.put(nameKey, rec.groupName, 21600);
    if (_REQ_CACHE) _REQ_CACHE.groupNameById[groupId] = rec.groupName;
    return rec.groupName;
  }

  // 負快取（TTL 600 秒）：避免 LINE API 失敗或沙盒假群組反覆重讀 Groups 表與重打外部 API
  cache.put(nameKey, fallback, 600);
  if (_REQ_CACHE) _REQ_CACHE.groupNameById[groupId] = fallback;
  return fallback;
}

function registerGroup(groupId, ownerUserId) {
  if (!groupId || !ownerUserId) {
    return { ok: false, message: '無效的群組或使用者' };
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    throw new Error('系統忙碌中，請稍後再試');
  }

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName(SHEETS.GROUPS);
    if (!sheet) {
      initSheets();
      sheet = ss.getSheetByName(SHEETS.GROUPS);
    }

    const data = sheet.getDataRange().getValues();
    let existingIdx = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0] || '').trim() === groupId) {
        existingIdx = i;
        break;
      }
    }

    if (existingIdx !== -1 && String(data[existingIdx][2] || '').trim() === 'active') {
      const existingGroup = {
        groupId: groupId,
        groupName: String(data[existingIdx][1] || '').trim() || `訓練群組 (${String(groupId).slice(-4)})`,
        status: 'active',
        ownerUserId: String(data[existingIdx][3] || '').trim()
      };
      return { ok: false, alreadyRegistered: true, group: existingGroup };
    }

    const summary = fetchLineGroupSummary(groupId);
    const fetchedName = (summary && summary.groupName) ? summary.groupName : '';
    const storedName = fetchedName || (existingIdx !== -1 ? String(data[existingIdx][1] || '').trim() : '');
    const now = new Date();

    if (existingIdx !== -1) {
      const createdAt = data[existingIdx][4] || now;
      sheet.getRange(existingIdx + 1, 1, 1, 6).setValues([[groupId, storedName, 'active', ownerUserId, createdAt, now]]);
    } else {
      sheet.appendRow([groupId, storedName, 'active', ownerUserId, now, now]);
    }

    ensureDefaultCourses(groupId);
    const ownerName = fetchGroupMemberName(groupId, ownerUserId);
    upsertUser(groupId, ownerUserId, ownerName, 'pending', 'active', true, true);

    invalidateGroupRecordCache(groupId);
    invalidateUserCache(groupId, ownerUserId);
    if (storedName) {
      CacheService.getScriptCache().put(`grp_name_${groupId}`, storedName, 21600);
    }

    const displayName = storedName || `訓練群組 (${String(groupId).slice(-4)})`;
    return {
      ok: true,
      group: {
        groupId: groupId,
        groupName: displayName,
        status: 'active',
        ownerUserId: ownerUserId
      }
    };
  } finally {
    lock.releaseLock();
  }
}

function syncGroupName(groupId) {
  if (!groupId) return { ok: false, groupName: '訓練群組', synced: false };
  const summary = fetchLineGroupSummary(groupId);
  if (summary && summary.groupName) {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(10000)) {
      try {
        const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.GROUPS);
        if (sheet) {
          const data = sheet.getDataRange().getValues();
          const now = new Date();
          let foundIdx = -1;
          for (let i = 1; i < data.length; i++) {
            if (String(data[i][0] || '').trim() === groupId) {
              foundIdx = i;
              break;
            }
          }
          if (foundIdx !== -1) {
            const updatedRow = data[foundIdx].slice();
            while (updatedRow.length < 6) updatedRow.push('');
            updatedRow[1] = summary.groupName;
            updatedRow[5] = now;
            sheet.getRange(foundIdx + 1, 1, 1, 6).setValues([updatedRow.slice(0, 6)]);
          } else if (isGroupRegistered(groupId)) {
            sheet.appendRow([groupId, summary.groupName, 'active', '', now, now]);
          }
        }
      } finally {
        lock.releaseLock();
      }
    }
    invalidateGroupRecordCache(groupId);
    invalidateGroupMembersActiveGroupsCache(groupId);
    CacheService.getScriptCache().put(`grp_name_${groupId}`, summary.groupName, 21600);
    return { ok: true, groupName: summary.groupName, synced: true };
  }

  invalidateGroupRecordCache(groupId);
  invalidateGroupMembersActiveGroupsCache(groupId);
  return { ok: true, groupName: getGroupDisplayName(groupId, false), synced: false };
}

function isGroupRegistered(groupId) {
  if (!groupId) return false;
  const rec = getGroupRecord(groupId);
  if (rec) {
    return rec.status === 'active';
  }

  // 既有群組無縫補登（Lazy Migration）：若 Groups 查無紀錄，但 Users 已有 active 真實 student/trainer
  const activeUsers = getActiveGroupUsers(groupId);
  const qualified = activeUsers.filter(u => (u.role === 'student' || u.role === 'trainer') && !isTempCoachId(u.userId));
  if (qualified.length === 0) {
    return false;
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return true;
  }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let gSheet = ss.getSheetByName(SHEETS.GROUPS);
    if (!gSheet) {
      initSheets();
      gSheet = ss.getSheetByName(SHEETS.GROUPS);
    }
    const gData = gSheet.getDataRange().getValues();
    for (let i = 1; i < gData.length; i++) {
      if (String(gData[i][0] || '').trim() === groupId) {
        invalidateGroupRecordCache(groupId);
        return String(gData[i][2] || '').trim() === 'active';
      }
    }

    const realStudents = qualified.filter(u => u.role === 'student' && u.userId !== '__TEST_DUMMY_STUDENT__');
    const firstStudent = realStudents[0] || qualified.find(u => u.role === 'student');
    const firstAdmin = qualified.find(u => isSystemAdmin(u.userId));
    const owner = firstStudent || firstAdmin || qualified[0];
    const ownerUserId = owner ? owner.userId : '';

    const summary = fetchLineGroupSummary(groupId);
    const groupName = (summary && summary.groupName) ? summary.groupName : '';
    const now = new Date();
    gSheet.appendRow([groupId, groupName, 'active', ownerUserId, now, now]);

    if (ownerUserId) {
      const uSheet = ss.getSheetByName(SHEETS.USERS);
      if (uSheet) {
        const uData = uSheet.getDataRange().getValues();
        const uCols = Math.max(8, uSheet.getLastColumn());
        for (let i = 1; i < uData.length; i++) {
          if (uData[i][0] === groupId && uData[i][1] === ownerUserId) {
            const rowCopy = uData[i].slice();
            while (rowCopy.length < uCols) rowCopy.push('');
            rowCopy[5] = now;
            rowCopy[7] = true;
            uSheet.getRange(i + 1, 1, 1, uCols).setValues([rowCopy]);
            break;
          }
        }
      }
    }

    invalidateGroupRecordCache(groupId);
    invalidateUserCache(groupId, ownerUserId);
    if (groupName) {
      CacheService.getScriptCache().put(`grp_name_${groupId}`, groupName, 21600);
    }
    return true;
  } finally {
    lock.releaseLock();
  }
}

function getUserActiveGroupsCacheKey(userId) {
  return `ugrps_${userId}`;
}

function invalidateUserActiveGroupsCache(userId) {
  if (!userId) return;
  CacheService.getScriptCache().remove(getUserActiveGroupsCacheKey(userId));
  if (_REQ_CACHE) {
    delete _REQ_CACHE.userGroupsByUid[userId];
    Object.keys(_REQ_CACHE.resolvedGroupByKey).forEach(k => {
      if (k.startsWith(userId + ':')) delete _REQ_CACHE.resolvedGroupByKey[k];
    });
  }
}

function invalidateGroupMembersActiveGroupsCache(groupId, extraUserIds) {
  const uidSet = new Set();
  if (groupId) {
    try {
      const cachedUsersRaw = CacheService.getScriptCache().get(`users_${groupId}`);
      if (cachedUsersRaw) {
        const parsed = JSON.parse(cachedUsersRaw);
        if (Array.isArray(parsed)) {
          parsed.forEach(u => { if (u && u.userId) uidSet.add(u.userId); });
        }
      }
    } catch (e) {}
    if (_REQ_CACHE && Array.isArray(_REQ_CACHE.usersByGroup[groupId])) {
      _REQ_CACHE.usersByGroup[groupId].forEach(u => { if (u && u.userId) uidSet.add(u.userId); });
    }
  }
  if (Array.isArray(extraUserIds)) {
    extraUserIds.forEach(uid => { if (uid) uidSet.add(String(uid).trim()); });
  }
  if (uidSet.size === 0) return;
  const cache = CacheService.getScriptCache();
  const keys = Array.from(uidSet).map(uid => getUserActiveGroupsCacheKey(uid));
  try {
    cache.removeAll(keys);
  } catch (e) {
    keys.forEach(k => { try { cache.remove(k); } catch (err) {} });
  }
  if (_REQ_CACHE) {
    uidSet.forEach(uid => {
      delete _REQ_CACHE.userGroupsByUid[uid];
      Object.keys(_REQ_CACHE.resolvedGroupByKey).forEach(k => {
        if (k.startsWith(uid + ':')) delete _REQ_CACHE.resolvedGroupByKey[k];
      });
    });
  }
}

function getUserActiveGroups(userId, options) {
  if (!userId) return [];
  const bypassCache = Boolean(options && options.bypassCache);

  if (!bypassCache) {
    if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.userGroupsByUid, userId)) {
      return _REQ_CACHE.userGroupsByUid[userId].slice();
    }
    const cache = CacheService.getScriptCache();
    const cachedRaw = cache.get(getUserActiveGroupsCacheKey(userId));
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw);
        if (Array.isArray(parsed)) {
          recordPerfCache('ugrps', 'HIT');
          if (_REQ_CACHE) _REQ_CACHE.userGroupsByUid[userId] = parsed;
          return parsed.slice();
        }
      } catch (e) {}
    }
    recordPerfCache('ugrps', 'MISS');
  }

  const data = readSheetValuesTracked(SHEETS.USERS);
  if (!data) return [];

  const seen = new Set();
  const list = [];

  for (let i = 1; i < data.length; i++) {
    const gid = String(data[i][0] || '').trim();
    const uid = String(data[i][1] || '').trim();
    const status = String(data[i][4] || '').trim();
    if (!gid || uid !== userId || status === 'left') continue;
    if (seen.has(gid)) continue;
    seen.add(gid);

    const groupName = getGroupDisplayName(gid, false);
    list.push({
      groupId: gid,
      groupName: groupName,
      role: data[i][3] || 'pending',
      isGroupAdmin: parseSheetBool(data[i][7]),
      emoji: data[i][6] || '',
      displayName: data[i][2] || ''
    });
  }

  if (!bypassCache) {
    if (list.length > 0) {
      try {
        CacheService.getScriptCache().put(getUserActiveGroupsCacheKey(userId), JSON.stringify(list), 300);
      } catch (e) {}
    }
    if (_REQ_CACHE) _REQ_CACHE.userGroupsByUid[userId] = list;
  }
  return list.slice();
}

function setUserPreferredGroup(userId, groupId) {
  if (!userId || !groupId) return;
  CacheService.getScriptCache().put('active_grp_' + userId, String(groupId), 21600);
  if (_REQ_CACHE) {
    Object.keys(_REQ_CACHE.resolvedGroupByKey).forEach(k => {
      if (k.startsWith(userId + ':')) delete _REQ_CACHE.resolvedGroupByKey[k];
    });
  }
}

function clearUserPreferredGroup(userId) {
  if (!userId) return;
  CacheService.getScriptCache().remove('active_grp_' + userId);
  if (_REQ_CACHE) {
    Object.keys(_REQ_CACHE.resolvedGroupByKey).forEach(k => {
      if (k.startsWith(userId + ':')) delete _REQ_CACHE.resolvedGroupByKey[k];
    });
  }
}

function resolveActiveGroupForUser(userId, requestedGroupId) {
  const reqGid = String(requestedGroupId || '').trim();
  const reqCacheKey = `${userId}:${reqGid}`;
  if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.resolvedGroupByKey, reqCacheKey)) {
    return _REQ_CACHE.resolvedGroupByKey[reqCacheKey];
  }

  const groups = getUserActiveGroups(userId);
  let result;
  if (groups.length === 0) {
    result = { status: 'NO_GROUP', groups: [] };
  } else if (reqGid && groups.some(g => g.groupId === reqGid)) {
    setUserPreferredGroup(userId, reqGid);
    result = { status: 'OK', groupId: reqGid, groups: groups };
  } else if (groups.length === 1) {
    result = { status: 'OK', groupId: groups[0].groupId, groups: groups };
  } else {
    const cachedGid = CacheService.getScriptCache().get('active_grp_' + userId);
    if (cachedGid && groups.some(g => g.groupId === cachedGid)) {
      result = { status: 'OK', groupId: cachedGid, groups: groups };
    } else {
      result = { status: 'NEED_SELECT', groups: groups };
    }
  }

  if (_REQ_CACHE) {
    _REQ_CACHE.resolvedGroupByKey[reqCacheKey] = result;
  }
  return result;
}

function getWebAppExecUrl() {
  const url = ScriptApp.getService().getUrl() || '';
  return url.replace(/\/dev$/, '/exec');
}

function buildLiffCalendarUrl(groupId, openTab, extraParams) {
  const liffId = getLiffId();
  if (!liffId) return '';
  const queryParts = [];
  if (groupId) queryParts.push(`groupId=${encodeURIComponent(groupId)}`);
  if (openTab) queryParts.push(`openTab=${encodeURIComponent(openTab)}`);
  if (extraParams && typeof extraParams === 'object') {
    Object.keys(extraParams).forEach(k => {
      const val = extraParams[k];
      if (val !== undefined && val !== null && val !== '') {
        queryParts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(val))}`);
      }
    });
  }
  if (queryParts.length > 0) {
    return `https://liff.line.me/${liffId}?${queryParts.join('&')}`;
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
  if (groupId && !userId) {
    invalidateGroupMembersActiveGroupsCache(groupId);
  }
  if (groupId) cache.remove(`users_${groupId}`);
  if (groupId && userId) cache.remove(`user_${groupId}_${userId}`);
  if (userId) invalidateUserActiveGroupsCache(userId);
  if (_REQ_CACHE) {
    if (groupId) {
      delete _REQ_CACHE.usersByGroup[groupId];
      Object.keys(_REQ_CACHE.userByKey).forEach(k => {
        if (k.startsWith(groupId + ':')) delete _REQ_CACHE.userByKey[k];
      });
    }
    if (groupId && userId) {
      delete _REQ_CACHE.userByKey[`${groupId}:${userId}`];
    }
  }
}

function getWeeklyOverridesCacheKey(groupId) {
  return `wov_${groupId}`;
}

function invalidateWeeklyOverridesCache(groupId) {
  if (!groupId) return;
  CacheService.getScriptCache().remove(getWeeklyOverridesCacheKey(groupId));
  if (_REQ_CACHE) {
    delete _REQ_CACHE.weeklyOverridesByGroup[groupId];
  }
}

function invalidateConfigCache(groupId) {
  if (!groupId) return;
  CacheService.getScriptCache().remove(`cfg_${groupId}`);
  invalidateWeeklyOverridesCache(groupId);
  if (_REQ_CACHE) {
    delete _REQ_CACHE.schedConfigByGroup[groupId];
  }
}

function getActiveGroupUsers(groupId, options) {
  if (!groupId) return [];
  const bypassCache = Boolean(options && options.bypassCache);

  if (!bypassCache) {
    if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.usersByGroup, groupId)) {
      return _REQ_CACHE.usersByGroup[groupId].slice();
    }
    const cache = CacheService.getScriptCache();
    const cached = cache.get(`users_${groupId}`);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          recordPerfCache('users', 'HIT');
          if (_REQ_CACHE) _REQ_CACHE.usersByGroup[groupId] = parsed;
          return parsed.slice();
        }
      } catch (e) {}
    }
    recordPerfCache('users', 'MISS');
  }

  const data = readSheetValuesTracked(SHEETS.USERS);
  if (!data) return [];
  const list = [];
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId && data[i][4] === 'active') {
      list.push({
        userId: data[i][1],
        displayName: data[i][2],
        role: data[i][3] || 'pending',
        status: data[i][4],
        updatedAt: data[i][5] instanceof Date ? Utilities.formatDate(data[i][5], 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss') : String(data[i][5] || ''),
        avatarEmoji: data[i][6] || '',
        isGroupAdmin: parseSheetBool(data[i][7])
      });
    }
  }
  if (!bypassCache) {
    if (list.length > 0) CacheService.getScriptCache().put(`users_${groupId}`, JSON.stringify(list), 300);
    if (_REQ_CACHE) _REQ_CACHE.usersByGroup[groupId] = list;
  }
  return list.slice();
}

function getGroupStudents(groupId, options) {
  return getActiveGroupUsers(groupId, options).filter(u => u.role === 'student');
}

function hasActiveStudent(groupId) {
  return getGroupStudents(groupId).length > 0;
}

function getGroupStudent(groupId) {
  const students = getGroupStudents(groupId);
  if (students.length === 0) return null;
  const s = students[0];
  return { userId: s.userId, displayName: s.displayName, isGroupAdmin: Boolean(s.isGroupAdmin) };
}

function getScheduleConfig(groupId) {
  if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.schedConfigByGroup, groupId)) {
    return Object.assign({}, _REQ_CACHE.schedConfigByGroup[groupId]);
  }
  const cache = CacheService.getScriptCache();
  const cached = cache.get(`cfg_${groupId}`);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && typeof parsed === 'object') {
        recordPerfCache('cfg', 'HIT');
        if (_REQ_CACHE) _REQ_CACHE.schedConfigByGroup[groupId] = parsed;
        return Object.assign({}, parsed);
      }
    } catch (e) {}
  }
  recordPerfCache('cfg', 'MISS');

  const res = readSheetWithHandleTracked(SHEETS.SCHED_CONFIG);
  const sheet = res.sheet;
  const data = res.data || [];
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId) {
      const cfg = {
        startHour: Number(data[i][1]) || 9,
        endHour: Number(data[i][2]) || 22,
        defaultWeeklyMax: data[i][3] === '' ? 5 : Number(data[i][3]),
        dailyMax: data[i][4] === '' ? 2 : Number(data[i][4])
      };
      cache.put(`cfg_${groupId}`, JSON.stringify(cfg), 300);
      if (_REQ_CACHE) _REQ_CACHE.schedConfigByGroup[groupId] = cfg;
      return Object.assign({}, cfg);
    }
  }
  if (sheet) sheet.appendRow([groupId, 9, 22, 5, 2, '[]']);
  const def = { startHour: 9, endHour: 22, defaultWeeklyMax: 5, dailyMax: 2 };
  cache.put(`cfg_${groupId}`, JSON.stringify(def), 300);
  if (_REQ_CACHE) _REQ_CACHE.schedConfigByGroup[groupId] = def;
  return Object.assign({}, def);
}

function getWeeklyOverridesMap(groupId, options) {
  if (!groupId) return {};
  const bypassCache = Boolean(options && options.bypassCache);

  if (!bypassCache) {
    if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.weeklyOverridesByGroup, groupId)) {
      return Object.assign({}, _REQ_CACHE.weeklyOverridesByGroup[groupId]);
    }
    const cache = CacheService.getScriptCache();
    const cached = cache.get(getWeeklyOverridesCacheKey(groupId));
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed === 'object') {
          recordPerfCache('wov', 'HIT');
          if (_REQ_CACHE) _REQ_CACHE.weeklyOverridesByGroup[groupId] = parsed;
          return Object.assign({}, parsed);
        }
      } catch (e) {}
    }
    recordPerfCache('wov', 'MISS');
  }

  const data = readSheetValuesTracked(SHEETS.WEEKLY_RULES);
  const map = {};
  if (data) {
    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === groupId) {
        map[formatDateCell(data[i][1])] = Number(data[i][2]);
      }
    }
  }
  if (!bypassCache) {
    try {
      CacheService.getScriptCache().put(getWeeklyOverridesCacheKey(groupId), JSON.stringify(map), 300);
    } catch (e) {}
    if (_REQ_CACHE) _REQ_CACHE.weeklyOverridesByGroup[groupId] = map;
  }
  return Object.assign({}, map);
}

function getWeeklyMax(groupId, weekStartStr, defaultMax, options) {
  const map = getWeeklyOverridesMap(groupId, options);
  if (Object.prototype.hasOwnProperty.call(map, weekStartStr)) {
    return Number(map[weekStartStr]);
  }
  return defaultMax;
}

function upsertWeeklyMax(groupId, weekStartStr, weeklyMax) {
  const wSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.WEEKLY_RULES);
  const wData = wSheet.getDataRange().getValues();
  for (let i = 1; i < wData.length; i++) {
    if (wData[i][0] === groupId && formatDateCell(wData[i][1]) === weekStartStr) {
      wSheet.getRange(i + 1, 3).setValue(weeklyMax);
      invalidateWeeklyOverridesCache(groupId);
      return;
    }
  }
  wSheet.appendRow([groupId, "'" + weekStartStr, weeklyMax]);
  invalidateWeeklyOverridesCache(groupId);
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
    invalidateWeeklyOverridesCache(groupId);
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
  invalidateGroupMembersActiveGroupsCache(groupId);
  cache.remove(`courses_${groupId}`);
  cache.remove(`users_${groupId}`);
  cache.remove(`cfg_${groupId}`);
  cache.remove(getWeeklyOverridesCacheKey(groupId));
  cache.remove(`grp_rec_${groupId}`);
  cache.remove(`grp_name_${groupId}`);
  if (_REQ_CACHE) {
    delete _REQ_CACHE.usersByGroup[groupId];
    delete _REQ_CACHE.schedConfigByGroup[groupId];
    delete _REQ_CACHE.weeklyOverridesByGroup[groupId];
    delete _REQ_CACHE.groupRecordById[groupId];
    delete _REQ_CACHE.groupNameById[groupId];
    Object.keys(_REQ_CACHE.userByKey).forEach(k => {
      if (k.startsWith(groupId + ':')) delete _REQ_CACHE.userByKey[k];
    });
  }
}

function cleanupGroupData(groupId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const affectedMonths = new Set();
  const memberIds = new Set();
  [SHEETS.GROUPS, SHEETS.LEDGER, SHEETS.USERS, SHEETS.COURSES, SHEETS.SCHEDULES, SHEETS.WEEKLY_RULES, SHEETS.SCHED_CONFIG].forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return;
    const data = sheet.getDataRange().getValues();
    const gCol = (name === SHEETS.LEDGER) ? 2 : (name === SHEETS.SCHEDULES ? 1 : 0);
    for (let i = data.length - 1; i >= 1; i--) {
      if (data[i][gCol] === groupId) {
        if (name === SHEETS.USERS && data[i][1]) {
          memberIds.add(String(data[i][1]).trim());
        }
        if (name === SHEETS.SCHEDULES) {
          const dStr = formatDateCell(data[i][2]);
          if (dStr && dStr.length >= 7) affectedMonths.add(dStr.slice(0, 7));
        }
        sheet.deleteRow(i + 1);
      }
    }
  });
  const memberIdList = Array.from(memberIds);
  invalidateGroupCache(groupId);
  memberIdList.forEach(uid => invalidateUserCache(groupId, uid));
  const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  invalidateMonthCache(groupId, todayYm, {
    includeAdjacent: true,
    months: Array.from(affectedMonths),
    skipUsersLookup: true,
    extraUserIds: memberIdList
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

function getUser(groupId, userId, options) {
  if (!groupId || !userId) return null;
  const bypassCache = Boolean(options && options.bypassCache);
  const reqKey = `${groupId}:${userId}`;

  if (!bypassCache) {
    if (_REQ_CACHE && Object.prototype.hasOwnProperty.call(_REQ_CACHE.userByKey, reqKey)) {
      return _REQ_CACHE.userByKey[reqKey];
    }
    const activeUsers = getActiveGroupUsers(groupId);
    const matched = activeUsers.find(u => u && u.userId === userId);
    if (matched) {
      const activeRec = {
        groupId: groupId,
        userId: matched.userId,
        displayName: matched.displayName,
        role: matched.role || 'pending',
        status: matched.status || 'active',
        updatedAt: matched.updatedAt || '',
        avatarEmoji: matched.avatarEmoji || '',
        isGroupAdmin: Boolean(matched.isGroupAdmin)
      };
      if (_REQ_CACHE) _REQ_CACHE.userByKey[reqKey] = activeRec;
      return activeRec;
    }
  }

  const data = readSheetValuesTracked(SHEETS.USERS);
  if (!data) return null;
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === groupId && data[i][1] === userId) {
      const rec = {
        row: i + 1,
        groupId: data[i][0],
        userId: data[i][1],
        displayName: data[i][2],
        role: data[i][3] || 'pending',
        status: data[i][4],
        updatedAt: data[i][5] instanceof Date ? Utilities.formatDate(data[i][5], 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss') : String(data[i][5] || ''),
        avatarEmoji: data[i][6] || '',
        isGroupAdmin: parseSheetBool(data[i][7])
      };
      if (!bypassCache && _REQ_CACHE) _REQ_CACHE.userByKey[reqKey] = rec;
      return rec;
    }
  }
  if (!bypassCache && _REQ_CACHE) _REQ_CACHE.userByKey[reqKey] = null;
  return null;
}

function upsertUser(groupId, userId, displayName, role, status, forceRole, isGroupAdmin) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  const existing = getUser(groupId, userId, { bypassCache: true });
  const now = new Date();
  if (existing) {
    const finalRole = forceRole ? role : existing.role;
    const finalIsGroupAdmin = (isGroupAdmin === undefined) ? Boolean(existing.isGroupAdmin) : Boolean(isGroupAdmin);
    const emoji = existing.avatarEmoji || '';
    sheet.getRange(existing.row, 3, 1, 6).setValues([[displayName, finalRole, status, now, emoji, finalIsGroupAdmin]]);
    invalidateUserCache(groupId, userId);
    return {
      groupId: groupId,
      userId: userId,
      displayName: displayName,
      role: finalRole,
      status: status,
      avatarEmoji: emoji,
      isGroupAdmin: finalIsGroupAdmin
    };
  }
  const finalIsGroupAdmin = Boolean(isGroupAdmin);
  sheet.appendRow([groupId, userId, displayName, role, status, now, '', finalIsGroupAdmin]);
  invalidateUserCache(groupId, userId);
  return {
    groupId: groupId,
    userId: userId,
    displayName: displayName,
    role: role,
    status: status,
    avatarEmoji: '',
    isGroupAdmin: finalIsGroupAdmin
  };
}

function batchUpdateGroupMembers(groupId, updates) {
  if (!groupId || !Array.isArray(updates)) {
    return { ok: false, errorCode: 'INVALID_PARAMS', message: '無效的成員更新參數' };
  }

  const allowedRoles = ['pending', 'student', 'trainer'];
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    throw new Error('系統忙碌中，請稍後再試');
  }

  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
    if (!sheet) {
      return { ok: false, errorCode: 'NOT_FOUND', message: '找不到 Users 工作表' };
    }

    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(8, sheet.getLastColumn());
    const activeRowMap = {};

    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      if (data[i][0] === groupId && data[i][4] === 'active') {
        activeRowMap[String(data[i][1])] = i;
      }
    }

    // 整理更新對照表並驗證角色合法性
    const normalizedUpdates = {};
    for (let j = 0; j < updates.length; j++) {
      const item = updates[j];
      if (!item || !item.userId) continue;
      const uid = String(item.userId).trim();
      if (uid === '__TEST_DUMMY_STUDENT__' || isTempCoachId(uid)) continue;
      if (activeRowMap[uid] === undefined) continue;

      const row = data[activeRowMap[uid]];
      const targetRole = (item.role !== undefined && item.role !== null) ? String(item.role).trim() : String(row[3] || 'pending').trim();
      if (!allowedRoles.includes(targetRole)) {
        return { ok: false, errorCode: 'INVALID_ROLE', message: `不支援的角色值：${targetRole}` };
      }
      const targetIsAdmin = (item.isGroupAdmin !== undefined) ? Boolean(item.isGroupAdmin) : parseSheetBool(row[7]);
      normalizedUpdates[uid] = { role: targetRole, isGroupAdmin: targetIsAdmin };
    }

    // 模擬套用後檢查：群組內不可移除最後一位 isGroupAdmin（排除測試替身與臨時教練）
    let remainingAdminCount = 0;
    Object.keys(activeRowMap).forEach(uid => {
      if (uid === '__TEST_DUMMY_STUDENT__' || isTempCoachId(uid)) return;
      const row = data[activeRowMap[uid]];
      const isAdminAfter = normalizedUpdates[uid] !== undefined
        ? normalizedUpdates[uid].isGroupAdmin
        : parseSheetBool(row[7]);
      if (isAdminAfter) remainingAdminCount++;
    });

    if (remainingAdminCount < 1) {
      return {
        ok: false,
        errorCode: 'LAST_ADMIN_REQUIRED',
        message: '群組至少須保留一位群組管理員'
      };
    }

    const now = new Date();
    const affectedUserIds = Object.keys(normalizedUpdates);
    let updatedCount = 0;

    affectedUserIds.forEach(uid => {
      const idx = activeRowMap[uid];
      const upd = normalizedUpdates[uid];
      const curRole = String(data[idx][3] || 'pending').trim();
      const curAdmin = parseSheetBool(data[idx][7]);
      if (curRole !== upd.role || curAdmin !== upd.isGroupAdmin) {
        data[idx][3] = upd.role;
        data[idx][5] = now;
        data[idx][7] = upd.isGroupAdmin;
        updatedCount++;
      }
    });

    if (updatedCount > 0) {
      while (data[0].length < numCols) data[0].push('');
      sheet.getRange(1, 1, data.length, numCols).setValues(data);
    }

    invalidateUserCache(groupId);
    affectedUserIds.forEach(uid => invalidateUserCache(groupId, uid));
    invalidateGroupCache(groupId);
    const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    invalidateMonthCache(groupId, todayYm, {
      includeAdjacent: true,
      skipUsersLookup: true,
      extraUserIds: Object.keys(activeRowMap)
    });

    return { ok: true, updatedCount: updatedCount };
  } finally {
    lock.releaseLock();
  }
}

function markUserLeft(groupId, userId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  const existing = getUser(groupId, userId, { bypassCache: true });
  if (existing) {
    sheet.getRange(existing.row, 5, 1, 2).setValues([['left', new Date()]]);
    invalidateUserCache(groupId, userId);
    invalidateUserBusyCache(userId);
  }
}

function deleteUserRow(groupId, userId) {
  const cleanGid = String(groupId || '').trim();
  const cleanUid = String(userId || '').trim();
  if (!cleanGid || !cleanUid) return { deleted: false };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
  if (!sheet) return { deleted: false };
  const data = sheet.getDataRange().getValues();
  let deleted = false;
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][0] || '').trim() === cleanGid && String(data[i][1] || '').trim() === cleanUid) {
      sheet.deleteRow(i + 1);
      deleted = true;
    }
  }
  if (deleted) {
    invalidateUserCache(cleanGid, cleanUid);
    if (!isTempCoachId(cleanUid)) {
      invalidateUserBusyCache(cleanUid);
    }
  }
  return { deleted: deleted };
}

function fetchGroupMemberName(groupId, userId) {
  if (!userId || isTempCoachId(userId)) return '臨時教練';
  if (isSandboxGroupId(groupId)) return '群組成員';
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
    if (fallbackTargetId && !isTempCoachId(fallbackTargetId)) {
      pushMessages(fallbackTargetId, messages);
    }
  }
}

function pushMessages(toId, messages) {
  if (!toId || isTempCoachId(toId)) return;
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
