// ==========================================
// 7. 月曆後端業務邏輯（統一群組解析、嚴格角色驗證、批次原子寫入＋快照復原）
// ==========================================
function resolveCalendarApiGroup(userId, requestedGroupId) {
  if (!userId) {
    return { ok: false, errorCode: 'AUTH_INVALID_TOKEN', message: '登入已過期，請重新驗證' };
  }
  const grpRes = resolveActiveGroupForUser(userId, requestedGroupId || '');
  if (grpRes.status === 'NO_GROUP') {
    return { ok: false, errorCode: 'NO_GROUP', message: '請先在 LINE 群組中啟用機器人' };
  }
  if (grpRes.status === 'NEED_SELECT') {
    return { ok: true, needSelectGroup: true, groups: grpRes.groups };
  }
  return { ok: true, groupId: grpRes.groupId, groups: grpRes.groups };
}

function requireActiveGroupMember(groupId, userId) {
  const user = getUser(groupId, userId);
  if (!user || user.status !== 'active') {
    throw new Error('尚未偵測到您的群組成員資格，請先在 LINE 群組發言完成綁定。');
  }
  return user;
}

function getUserCapabilitiesForGroup(groupId, user) {
  const isAdmin = isSystemAdmin(user && user.userId);
  const isGroupAdmin = Boolean(user && user.isGroupAdmin);
  const capabilities = resolveUserCapabilities(user && user.role, isGroupAdmin, isAdmin, isTestGroup(groupId));
  return { isAdmin: isAdmin, isGroupAdmin: isGroupAdmin, capabilities: capabilities };
}

function getAffectedMonthsForDate(dateStr) {
  if (!dateStr || String(dateStr).length < 10) return [];
  const cleanDate = formatDateCell(dateStr);
  const months = new Set([cleanDate.slice(0, 7)]);
  const sun = getSundayStr(parseYmd(cleanDate));
  const sat = addDaysStr(sun, 6);
  months.add(sun.slice(0, 7));
  months.add(sat.slice(0, 7));
  return Array.from(months);
}

function buildSharedMonthPayload(groupId, targetMonth, preloadedSchedulesData) {
  const hasStudent = hasActiveStudent(groupId);
  const config = getScheduleConfig(groupId);
  const groupUsers = getActiveGroupUsers(groupId);
  const userTagMap = {};
  groupUsers.forEach(u => {
    userTagMap[u.userId] = u.avatarEmoji || u.displayName;
  });

  const data = preloadedSchedulesData || readSheetValuesTracked(SHEETS.SCHEDULES) || [];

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
        trainerTag: tTag,
        deductedTxId: r[9] || ''
      };
    }
  }

  const weeklyLimits = getWeeklyOverridesMap(groupId);

  return {
    hasStudent: hasStudent,
    trainers: groupUsers
      .filter(u => u.role === 'trainer')
      .map(u => Object.assign({}, u, { isTemp: isTempCoachId(u.userId) })),
    config: config,
    monthStr: targetMonth,
    monthDates: monthDates,
    weeklyLimits: weeklyLimits,
    slots: slots,
    dayNotes: dayNotes
  };
}

function apiGetMonthData(groupId, userId, displayName, monthStr, autoJump, includeExportText) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const user = requireActiveGroupMember(groupId, userId);
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  let targetMonth = monthStr || todayStr.slice(0, 7);
  const groupName = getGroupDisplayName(groupId, false);
  const auth = getUserCapabilitiesForGroup(groupId, user);

  const currentUser = {
    userId: user.userId,
    displayName: user.displayName,
    role: user.role,
    avatarEmoji: user.avatarEmoji || '',
    isAdmin: auth.isAdmin,
    isGroupAdmin: auth.isGroupAdmin,
    capabilities: auth.capabilities
  };

  // pending 成員僅回傳群組資訊與權限（供降級畫面或群管開啟成員管理），不回傳敏感課表與備註
  if (user.role === 'pending') {
    const config = getScheduleConfig(groupId);
    return {
      ok: true,
      activeGroupId: groupId,
      groupName: groupName,
      groups: grp.groups,
      currentUser: currentUser,
      user: Object.assign({}, currentUser),
      hasStudent: hasActiveStudent(groupId),
      trainers: [],
      config: config,
      monthStr: targetMonth,
      monthDates: getMonthDateList(targetMonth),
      weeklyLimits: {},
      slots: {},
      dayNotes: {},
      myBusySlots: {},
      _cacheHit: false
    };
  }

  let preloadedData = null;
  let shared = null;
  let cacheHit = false;

  // 教練首次進入未指定月份時，若本月今日起已無待認領空檔且下月有空檔，智慧跳轉至下月
  if (autoJump && !monthStr && user.role === 'trainer') {
    const curMonthPrefix = targetMonth;
    const nextMonthPrefix = shiftYearMonth(curMonthPrefix, 1);
    const cachedCur = getCachedMonthPayload(groupId, curMonthPrefix);

    if (cachedCur) {
      const hasCurOpen = Object.keys(cachedCur.slots || {}).some(k => {
        const s = cachedCur.slots[k];
        return s && s.status === 'OPEN' && s.date && s.date.startsWith(curMonthPrefix) && s.date >= todayStr;
      });
      if (hasCurOpen) {
        shared = cachedCur;
        cacheHit = true;
      } else {
        const cachedNext = getCachedMonthPayload(groupId, nextMonthPrefix);
        if (cachedNext) {
          const hasNextOpen = Object.keys(cachedNext.slots || {}).some(k => {
            const s = cachedNext.slots[k];
            return s && s.status === 'OPEN' && s.date && s.date.startsWith(nextMonthPrefix);
          });
          if (hasNextOpen) {
            targetMonth = nextMonthPrefix;
            shared = cachedNext;
            cacheHit = true;
          } else {
            shared = cachedCur;
            cacheHit = true;
          }
        } else {
          preloadedData = readSheetValuesTracked(SHEETS.SCHEDULES) || [];
          let hasNextOpen = false;
          for (let i = 1; i < preloadedData.length; i++) {
            const r = preloadedData[i];
            if (r[1] !== groupId || r[4] !== 'OPEN') continue;
            if (formatDateCell(r[2]).startsWith(nextMonthPrefix)) {
              hasNextOpen = true;
              break;
            }
          }
          if (hasNextOpen) {
            targetMonth = nextMonthPrefix;
          } else {
            shared = cachedCur;
            cacheHit = true;
          }
        }
      }
    } else {
      preloadedData = readSheetValuesTracked(SHEETS.SCHEDULES) || [];
      let hasCurOpen = false;
      let hasNextOpen = false;
      for (let i = 1; i < preloadedData.length; i++) {
        const r = preloadedData[i];
        if (r[1] !== groupId || r[4] !== 'OPEN') continue;
        const dStr = formatDateCell(r[2]);
        if (dStr.startsWith(curMonthPrefix) && dStr >= todayStr) hasCurOpen = true;
        if (dStr.startsWith(nextMonthPrefix)) hasNextOpen = true;
      }
      if (!hasCurOpen && hasNextOpen) {
        targetMonth = nextMonthPrefix;
      }
    }
  }

  if (!shared) {
    shared = getCachedMonthPayload(groupId, targetMonth);
    if (shared) {
      cacheHit = true;
    } else {
      shared = buildSharedMonthPayload(groupId, targetMonth, preloadedData);
      setCachedMonthPayload(groupId, targetMonth, shared);
    }
  }

  // 個人跨群組忙碌時段（動態注入，嚴禁寫入群組共享快取 cal_month_*）
  const myBusySlots = (user.role === 'student' || user.role === 'trainer')
    ? getUserBusySlotsInOtherGroups(user.userId, groupId, targetMonth, preloadedData)
    : {};

  const result = {
    ok: true,
    activeGroupId: groupId,
    groupName: groupName,
    groups: grp.groups,
    currentUser: currentUser,
    user: Object.assign({}, currentUser),
    hasStudent: shared.hasStudent,
    trainers: shared.trainers,
    config: shared.config,
    monthStr: shared.monthStr,
    monthDates: shared.monthDates,
    weeklyLimits: shared.weeklyLimits,
    slots: shared.slots,
    dayNotes: shared.dayNotes,
    myBusySlots: myBusySlots,
    _cacheHit: cacheHit
  };

  if (includeExportText === true) {
    const groupUsers = getActiveGroupUsers(groupId);
    const userTagMap = {};
    groupUsers.forEach(u => {
      userTagMap[u.userId] = u.avatarEmoji || u.displayName;
    });
    const exportRows = preloadedData || readSheetValuesTracked(SHEETS.SCHEDULES) || [];
    result.exportTextWithOpen = generateFormattedMonthTextFromRows(exportRows, groupId, targetMonth, true, shared.config, userTagMap);
    result.exportTextBookedOnly = generateFormattedMonthTextFromRows(exportRows, groupId, targetMonth, false, shared.config, userTagMap);
  }

  return result;
}

function apiGetExportText(groupId, userId, yearMonth) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const user = requireActiveGroupMember(groupId, userId);
  const auth = getUserCapabilitiesForGroup(groupId, user);
  if (!auth.capabilities.canExportSchedule) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '您目前沒有匯出課表的權限' };
  }
  const targetMonth = yearMonth || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  const config = getScheduleConfig(groupId);
  const groupUsers = getActiveGroupUsers(groupId);
  const tagMap = {};
  groupUsers.forEach(u => {
    tagMap[u.userId] = u.avatarEmoji || u.displayName;
  });

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet.getDataRange().getValues();
  const exportTextWithOpen = generateFormattedMonthTextFromRows(data, groupId, targetMonth, true, config, tagMap);
  const exportTextBookedOnly = generateFormattedMonthTextFromRows(data, groupId, targetMonth, false, config, tagMap);

  return {
    ok: true,
    monthStr: targetMonth,
    exportText: exportTextWithOpen,
    exportTextWithOpen: exportTextWithOpen,
    exportTextBookedOnly: exportTextBookedOnly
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
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    if (!undoId) throw new Error('已超過復原時限或無可復原的操作。');
    const cache = CacheService.getScriptCache();
    const raw = cache.get('undo_' + undoId);
    if (!raw) throw new Error('復原連結已過期（超過 10 分鐘）或已使用過。');

    const snap = JSON.parse(raw);
    if (snap.groupId !== groupId) throw new Error('群組不符，無法執行復原。');

    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (snap.userId !== user.userId && !auth.capabilities.canManageSchedule) {
      throw new Error('僅限原操作者或學生管理員可復原此操作。');
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(11, sheet.getLastColumn());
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

    const affectedMonthsSet = new Set();
    const affectedDates = [];
    snap.entries.forEach(ent => {
      if (ent.date) {
        affectedDates.push(ent.date);
        getAffectedMonthsForDate(ent.date).forEach(m => affectedMonthsSet.add(m));
      }
    });
    if (monthStr) affectedMonthsSet.add(monthStr);

    if (snap.entries.length <= 2) {
      const ctx = { sheet: sheet, data: data, lastCol: numCols };
      snap.entries.forEach(ent => {
        const idx = rowIndexMap[ent.key];
        if (idx !== undefined) {
          upsertScheduleRow(groupId, {
            scheduleId: data[idx][0],
            date: ent.date,
            hour: Number(ent.hour),
            status: ent.beforeStatus,
            trainerId: ent.beforeTrainerId || '',
            trainerName: ent.beforeTrainerName || '',
            courseName: ent.beforeCourseName || '未定',
            updatedAt: now,
            deductedTxId: data[idx][9] || ''
          }, ctx);
        } else if (ent.beforeStatus && ent.beforeStatus !== 'NONE') {
          upsertScheduleRow(groupId, {
            scheduleId: generateSchedId(),
            date: ent.date,
            hour: Number(ent.hour),
            status: ent.beforeStatus,
            trainerId: ent.beforeTrainerId || '',
            trainerName: ent.beforeTrainerName || '',
            courseName: ent.beforeCourseName || '未定',
            updatedAt: now,
            deductedTxId: ''
          }, ctx);
        }
      });
    } else {
      const entriesByMonth = {};
      snap.entries.forEach(ent => {
        const ym = String(ent.date || '').slice(0, 7);
        if (!ym) return;
        if (!entriesByMonth[ym]) entriesByMonth[ym] = [];
        entriesByMonth[ym].push(ent);
      });

      Object.keys(entriesByMonth).forEach(ym => {
        const monthRows = [];
        const localMap = {};
        for (let i = 1; i < data.length; i++) {
          if (data[i][1] !== groupId) continue;
          const dStr = formatDateCell(data[i][2]);
          if (dStr.slice(0, 7) !== ym) continue;
          const copyRow = data[i].slice();
          localMap[`${dStr}_${Number(copyRow[3])}`] = monthRows.length;
          monthRows.push(copyRow);
        }

        entriesByMonth[ym].forEach(ent => {
          const localIdx = localMap[ent.key];
          if (localIdx !== undefined) {
            monthRows[localIdx][4] = ent.beforeStatus;
            monthRows[localIdx][5] = ent.beforeTrainerId || '';
            monthRows[localIdx][6] = ent.beforeTrainerName || '';
            monthRows[localIdx][7] = ent.beforeCourseName || '未定';
            monthRows[localIdx][8] = now;
          } else if (ent.beforeStatus && ent.beforeStatus !== 'NONE') {
            monthRows.push([
              generateSchedId(),
              groupId,
              "'" + ent.date,
              Number(ent.hour),
              ent.beforeStatus,
              ent.beforeTrainerId || '',
              ent.beforeTrainerName || '',
              ent.beforeCourseName || '未定',
              now,
              '',
              ''
            ]);
          }
        });

        replaceMonthScheduleRows(groupId, ym, monthRows);
      });
    }

    cache.remove('undo_' + undoId);
    const affectedMonths = Array.from(affectedMonthsSet);
    invalidateMonthCache(groupId, monthStr || affectedMonths[0], {
      dates: affectedDates,
      months: affectedMonths
    });

    const tag = user.avatarEmoji || user.displayName;
    if (!silentPush) {
      pushCompactTextToGroup(groupId, `↩️ ${tag} 已復原操作（${snap.label}）`);
    }

    const res = apiGetMonthData(groupId, userId, user.displayName, monthStr || affectedMonths[0], false);
    res.ok = true;
    res.requireRefresh = true;
    res.affectedMonths = affectedMonths;
    res.toastMessage = `↩️ 已復原：${snap.label}`;
    return res;
  } finally {
    lock.releaseLock();
  }
}

function apiSaveMyEmoji(groupId, userId, displayName, emoji, currentMonthStr) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canSetEmoji) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限教練可設定個人代表符號' };
    }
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
    const uNumCols = Math.max(8, uSheet.getLastColumn());
    let targetIdx = -1;
    for (let i = 1; i < uData.length; i++) {
      if (uData[i][0] === groupId && uData[i][1] === userId) {
        targetIdx = i;
        break;
      }
    }
    if (targetIdx !== -1) {
      const updatedRow = uData[targetIdx].slice();
      while (updatedRow.length < uNumCols) updatedRow.push('');
      updatedRow[6] = cleanEmoji;
      uSheet.getRange(targetIdx + 1, 1, 1, uNumCols).setValues([updatedRow.slice(0, uNumCols)]);
    }
    invalidateUserCache(groupId, userId);
    const targetYm = currentMonthStr || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    invalidateMonthCache(groupId, targetYm, { includeAdjacent: true });

    const res = apiGetMonthData(groupId, userId, user.displayName, currentMonthStr, false);
    res.ok = true;
    res.affectedMonths = [shiftYearMonth(targetYm, -1), targetYm, shiftYearMonth(targetYm, 1)];
    return res;
  } finally {
    lock.releaseLock();
  }
}

function apiSaveStudentMonthChanges(groupId, userId, monthStr, weeklyOverrides, dailyMax, changes, notifyGroup, silentPush) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageSchedule) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限學生管理員可修改開放與禁排時段' };
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(11, sheet.getLastColumn());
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

    // 學生開課跨群組嚴格防撞（防線 3：寫必穿透，直讀最新 Users 與 Schedules；關閉/封鎖時段不檢查）
    const openingConflicts = [];
    const openingChanges = (changes || []).filter(ch => ch && (ch.status === 'OPEN' || ch.status === 'BOOKED'));
    const studentActiveGroups = openingChanges.length > 0 ? getUserActiveGroups(user.userId, { bypassCache: true }) : [];
    openingChanges.forEach(ch => {
      const found = findCrossGroupConflicts(user.userId, groupId, ch.date, Number(ch.hour), data, studentActiveGroups);
      if (found.length > 0) {
        found.forEach(c => openingConflicts.push(c));
      }
    });
    if (openingConflicts.length > 0) {
      return {
        ok: false,
        errorCode: 'CROSS_GROUP_CONFLICT',
        conflictTarget: 'self',
        message: '您在同時段於其他群組已有排課，無法開放此時段',
        conflicts: openingConflicts
      };
    }

    if (dailyMax !== undefined && dailyMax !== null) {
      updateDailyMax(groupId, targetDailyMax);
    }
    if (weeklyOverrides && typeof weeklyOverrides === 'object') {
      batchUpsertWeeklyMax(groupId, weeklyOverrides);
    }

    const cancelledBookings = [];
    const undoEntries = [];
    const now = new Date();
    const changesByMonth = {};

    (changes || []).forEach(ch => {
      const key = `${ch.date}_${ch.hour}`;
      const idx = rowIndexMap[key];
      const ym = String(ch.date || '').slice(0, 7);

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

        if (!changesByMonth[ym]) changesByMonth[ym] = [];
        changesByMonth[ym].push({ key: key, ch: ch, isExisting: true });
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

        if (!changesByMonth[ym]) changesByMonth[ym] = [];
        changesByMonth[ym].push({ key: key, ch: ch, isExisting: false });
      }
    });

    const modifiedMonths = Object.keys(changesByMonth);
    modifiedMonths.forEach(ym => {
      const monthRows = [];
      const localMap = {};
      for (let i = 1; i < data.length; i++) {
        if (data[i][1] !== groupId) continue;
        const dStr = formatDateCell(data[i][2]);
        if (dStr.slice(0, 7) !== ym) continue;
        const copyRow = data[i].slice();
        localMap[`${dStr}_${Number(copyRow[3])}`] = monthRows.length;
        monthRows.push(copyRow);
      }

      changesByMonth[ym].forEach(item => {
        const localIdx = localMap[item.key];
        if (localIdx !== undefined) {
          monthRows[localIdx][4] = item.ch.status;
          monthRows[localIdx][5] = '';
          monthRows[localIdx][6] = '';
          monthRows[localIdx][7] = '未定';
          monthRows[localIdx][8] = now;
        } else if (item.ch.status === 'OPEN') {
          monthRows.push([
            generateSchedId(),
            groupId,
            "'" + item.ch.date,
            Number(item.ch.hour),
            'OPEN',
            '',
            '',
            '未定',
            now,
            '',
            formatStudentIds([user.userId])
          ]);
        }
      });

      replaceMonthScheduleRows(groupId, ym, monthRows);
    });

    const targetYm = monthStr || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    const allMonthsToInvalidate = new Set([targetYm, ...modifiedMonths]);
    if (weeklyOverrides && typeof weeklyOverrides === 'object') {
      Object.keys(weeklyOverrides).forEach(wk => {
        if (wk && wk.length >= 7) allMonthsToInvalidate.add(wk.slice(0, 7));
      });
    }
    invalidateMonthCache(groupId, targetYm, {
      includeAdjacent: true,
      months: Array.from(allMonthsToInvalidate)
    });

    const undoId = saveUndoSnapshot(groupId, userId, `調整 ${undoEntries.length} 個時段`, undoEntries);

    if (!silentPush) {
      if (cancelledBookings.length > 0) {
        const cancelDesc = cancelledBookings.map(b => `${formatShortDate(b.date)} ${padHour(b.hour)} (${b.trainerName})`).join('、');
        pushCompactTextToGroup(groupId, `⛔ 學生已將時段設回禁排並取消預約：${cancelDesc}`);
      } else if (notifyGroup) {
        pushCompactTextToGroup(groupId, `📅 ${user.displayName} 已更新 ${monthStr.replace('-', ' 年 ')} 月可排時段，請教練前往認領！`);
      }
    }

    const affectedMonths = Array.from(new Set([
      shiftYearMonth(targetYm, -1),
      targetYm,
      shiftYearMonth(targetYm, 1),
      ...modifiedMonths
    ]));
    const res = apiGetMonthData(groupId, userId, user.displayName, monthStr, false);
    res.ok = true;
    res.requireRefresh = true;
    res.affectedMonths = affectedMonths;
    if (undoId) {
      res.undoId = undoId;
      res.undoToken = undoId;
      res.undoLabel = `已儲存 ${undoEntries.length} 項時段變更`;
    }
    return res;
  } finally {
    lock.releaseLock();
  }
}

function apiSaveScheduleSettings(groupId, userId, startHour, endHour, defaultWeeklyMax, dailyMax, trainerEmojis, currentMonthStr) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageSchedule) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限學生管理員可修改排課設定' };
    }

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
      const uNumCols = Math.max(8, uSheet.getLastColumn());
      const usedSet = new Set();
      Object.keys(trainerEmojis).forEach(uid => {
        const em = String(trainerEmojis[uid] || '').trim();
        if (em) {
          if (usedSet.has(em)) throw new Error(`代表符號「${em}」重複設定，請為每位教練指定不同符號`);
          usedSet.add(em);
        }
      });

      let emojiChanged = false;
      for (let i = 1; i < uData.length; i++) {
        while (uData[i].length < uNumCols) uData[i].push('');
        if (uData[i][0] === groupId && trainerEmojis[uData[i][1]] !== undefined) {
          const cleanEmoji = String(trainerEmojis[uData[i][1]] || '').trim();
          uData[i][6] = cleanEmoji;
          emojiChanged = true;
        }
      }
      if (emojiChanged) {
        uSheet.getRange(1, 1, uData.length, uNumCols).setValues(uData);
      }
      invalidateGroupMembersActiveGroupsCache(groupId, Object.keys(trainerEmojis));
      invalidateUserCache(groupId);
    }

    const targetYm = currentMonthStr || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    invalidateMonthCache(groupId, targetYm, { includeAdjacent: true });

    const res = apiGetMonthData(groupId, userId, user.displayName, currentMonthStr, false);
    res.ok = true;
    res.affectedMonths = [shiftYearMonth(targetYm, -1), targetYm, shiftYearMonth(targetYm, 1)];
    return res;
  } finally {
    lock.releaseLock();
  }
}

function validateSlotBookingConstraints_(groupId, targetTrainerId, dateStr, hour, data, numCols, options) {
  const opts = options || {};
  const config = getScheduleConfig(groupId);
  const weekStartStr = getSundayStr(parseYmd(dateStr));
  const weeklyMax = getWeeklyMax(groupId, weekStartStr, config.defaultWeeklyMax, { bypassCache: true });
  const weekDates = getWeekDateList(weekStartStr);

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
    return {
      ok: false,
      errorCode: 'SLOT_CONFLICT',
      message: opts.isProxyAssign
        ? '此時段未開放或已被指派，無法指派教練'
        : '此時段剛剛已被預約，已為您更新最新課表'
    };
  }
  if (weeklyBookedCount >= weeklyMax) {
    return {
      ok: false,
      errorCode: 'LIMIT_EXCEEDED',
      message: `該週已達上限（${weeklyMax} 堂），無法再預約。`
    };
  }
  if (dailyBookedCount >= config.dailyMax) {
    return {
      ok: false,
      errorCode: 'LIMIT_EXCEEDED',
      message: `當日已達單日上限（${config.dailyMax} 堂），請改選其他日期。`
    };
  }

  const oldRow = data[targetIdx];

  // 雙向跨群組嚴格禁止撞課（不接受任何 forceConflict 繞過）
  const crossBlock = checkBookingCrossGroupConflict(groupId, targetTrainerId, oldRow, dateStr, Number(hour), data);
  if (crossBlock) {
    if (opts.isProxyAssign && crossBlock.conflictTarget === 'trainer') {
      return Object.assign({}, crossBlock, {
        message: '該教練在同時段於其他群組已有排課，無法指派'
      });
    }
    return crossBlock;
  }

  return {
    ok: true,
    targetIdx: targetIdx,
    oldRow: oldRow,
    weeklyBookedCount: weeklyBookedCount,
    dailyBookedCount: dailyBookedCount,
    weeklyMax: weeklyMax,
    config: config
  };
}

function apiBookSlot(groupId, userId, displayName, monthStr, dateStr, hour, silentPush) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canBookSlots && !auth.capabilities.canPreviewTrainerView) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限教練可認領預約時段' };
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(11, sheet.getLastColumn());

    const check = validateSlotBookingConstraints_(groupId, user.userId, dateStr, hour, data, numCols, { isProxyAssign: false });
    if (!check.ok) {
      if (check.errorCode === 'LIMIT_EXCEEDED') {
        throw new Error(check.message);
      }
      return check;
    }

    const oldRow = check.oldRow;
    const weeklyBookedCount = check.weeklyBookedCount;
    const weeklyMax = check.weeklyMax;

    const now = new Date();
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

    const upsertRes = upsertScheduleRow(groupId, {
      scheduleId: oldRow[0],
      date: dateStr,
      hour: Number(hour),
      status: 'BOOKED',
      trainerId: user.userId,
      trainerName: user.displayName,
      courseName: '未定',
      updatedAt: now,
      deductedTxId: oldRow[9] || '',
      studentIds: oldRow[10] || ''
    }, { sheet: sheet, data: data, lastCol: numCols });

    const affectedMonths = getAffectedMonthsForDate(dateStr);
    invalidateMonthCache(groupId, dateStr.slice(0, 7), {
      dateStr: dateStr,
      months: affectedMonths
    });

    const label = `認領 ${formatShortDate(dateStr)} ${padHour(hour)}`;
    const undoId = saveUndoSnapshot(groupId, user.userId, label, undoEntries);
    const tag = user.avatarEmoji || user.displayName;

    if (!silentPush) {
      pushCompactTextToGroup(
        groupId,
        `✅ 新預約：${tag} 認領 ${formatShortDate(dateStr)} ${padHour(hour)}（本週 ${weeklyBookedCount + 1}/${weeklyMax} 堂）`
      );
    }

    const updatedSlot = {
      scheduleId: upsertRes.scheduleId,
      date: dateStr,
      hour: Number(hour),
      status: 'BOOKED',
      trainerId: user.userId,
      trainerName: user.displayName,
      trainerTag: tag,
      deductedTxId: oldRow[9] || ''
    };

    return {
      ok: true,
      updatedSlots: [updatedSlot],
      affectedMonths: affectedMonths,
      undoToken: undoId,
      undoId: undoId,
      undoLabel: `已${label}`,
      serverTimestamp: Date.now()
    };
  } finally {
    lock.releaseLock();
  }
}

function apiCancelOrRescheduleSlot(groupId, userId, displayName, monthStr, oldDateStr, oldHour, newDateStr, newHour, silentPush) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canBookSlots && !auth.capabilities.canManageSchedule && !auth.capabilities.canPreviewTrainerView) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '您目前沒有異動預約時段的權限' };
    }
    const config = getScheduleConfig(groupId);
    const targetWeekStart = getSundayStr(parseYmd(newDateStr || oldDateStr));
    const weeklyMax = getWeeklyMax(groupId, targetWeekStart, config.defaultWeeklyMax, { bypassCache: true });
    const weekDates = getWeekDateList(targetWeekStart);

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(11, sheet.getLastColumn());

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
      return {
        ok: false,
        errorCode: 'SLOT_CONFLICT',
        message: '找不到原預約紀錄，可能已被取消，已為您更新最新課表'
      };
    }
    const oldRow = data[oldIdx];
    if (oldRow[5] !== user.userId && !auth.capabilities.canManageSchedule) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限原預約教練或學生管理員可異動此時段。' };
    }

    const now = new Date();
    const trainerName = oldRow[6] || user.displayName;
    const trainerId = oldRow[5] || user.userId;
    const tUser = trainerId ? getUser(groupId, trainerId) : null;
    const tag = (tUser && tUser.avatarEmoji) ? tUser.avatarEmoji : trainerName;
    const undoEntries = [];
    const updatedSlots = [];
    const ctx = { sheet: sheet, data: data, lastCol: numCols };
    let actionLabel = '';

    const affectedMonthsSet = new Set(getAffectedMonthsForDate(oldDateStr));

    if (newDateStr) {
      if (newIdx === -1 || data[newIdx][4] !== 'OPEN') {
        return {
          ok: false,
          errorCode: 'SLOT_CONFLICT',
          message: '目標新時段已被佔用或未開放，已為您更新最新課表'
        };
      }
      if (weeklyBookedExclOld >= weeklyMax) {
        throw new Error(`目標週次已達每週上限（${weeklyMax} 堂）。`);
      }
      if (newDayBookedExclOld >= config.dailyMax) {
        throw new Error(`目標日期已達單日上限（${config.dailyMax} 堂）。`);
      }

      const newRowBefore = data[newIdx];

      // 改期目標時段雙向跨群組嚴格禁止撞課（不接受任何 forceConflict 繞過）
      const reschedCrossBlock = checkBookingCrossGroupConflict(groupId, trainerId, newRowBefore, newDateStr, Number(newHour), data);
      if (reschedCrossBlock) {
        return reschedCrossBlock;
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
        beforeCourseName: newRowBefore[7] || '未定',
        expectedAfterStatus: 'BOOKED',
        expectedAfterTrainerId: trainerId
      });

      const oldUpsert = upsertScheduleRow(groupId, {
        scheduleId: oldRow[0],
        date: oldDateStr,
        hour: Number(oldHour),
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        courseName: '未定',
        updatedAt: now,
        deductedTxId: oldRow[9] || '',
        studentIds: oldRow[10] || ''
      }, ctx);

      const newUpsert = upsertScheduleRow(groupId, {
        scheduleId: newRowBefore[0],
        date: newDateStr,
        hour: Number(newHour),
        status: 'BOOKED',
        trainerId: trainerId,
        trainerName: trainerName,
        courseName: '未定',
        updatedAt: now,
        deductedTxId: newRowBefore[9] || '',
        studentIds: newRowBefore[10] || ''
      }, ctx);

      updatedSlots.push({
        scheduleId: oldUpsert.scheduleId,
        date: oldDateStr,
        hour: Number(oldHour),
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: oldRow[9] || ''
      });
      updatedSlots.push({
        scheduleId: newUpsert.scheduleId,
        date: newDateStr,
        hour: Number(newHour),
        status: 'BOOKED',
        trainerId: trainerId,
        trainerName: trainerName,
        trainerTag: tag,
        deductedTxId: newRowBefore[9] || ''
      });

      getAffectedMonthsForDate(newDateStr).forEach(m => affectedMonthsSet.add(m));
      const affectedMonths = Array.from(affectedMonthsSet);
      invalidateMonthCache(groupId, oldDateStr.slice(0, 7), { dateStr: oldDateStr, months: affectedMonths });
      invalidateMonthCache(groupId, newDateStr.slice(0, 7), { dateStr: newDateStr, months: affectedMonths });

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

      const oldUpsert = upsertScheduleRow(groupId, {
        scheduleId: oldRow[0],
        date: oldDateStr,
        hour: Number(oldHour),
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        courseName: '未定',
        updatedAt: now,
        deductedTxId: oldRow[9] || '',
        studentIds: oldRow[10] || ''
      }, ctx);

      updatedSlots.push({
        scheduleId: oldUpsert.scheduleId,
        date: oldDateStr,
        hour: Number(oldHour),
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: oldRow[9] || ''
      });

      const affectedMonths = Array.from(affectedMonthsSet);
      invalidateMonthCache(groupId, oldDateStr.slice(0, 7), { dateStr: oldDateStr, months: affectedMonths });

      actionLabel = `取消 ${formatShortDate(oldDateStr)} ${padHour(oldHour)}`;

      if (!silentPush) {
        pushCompactTextToGroup(
          groupId,
          `❌ 取消釋出：${tag} 取消了 ${formatShortDate(oldDateStr)} ${padHour(oldHour)}（額度已釋出）`
        );
      }
    }

    const affectedMonths = Array.from(affectedMonthsSet);
    const undoId = saveUndoSnapshot(groupId, user.userId, actionLabel, undoEntries);
    return {
      ok: true,
      updatedSlots: updatedSlots,
      affectedMonths: affectedMonths,
      undoToken: undoId,
      undoId: undoId,
      undoLabel: `已${actionLabel}`,
      serverTimestamp: Date.now()
    };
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
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageSchedule) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限學生管理員可執行課表匯入' };
    }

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
    const numCols = Math.max(11, sheet.getLastColumn());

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
        const wMax = getWeeklyMax(groupId, wk, config.defaultWeeklyMax, { bypassCache: true });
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

    // 學生課表匯入跨群組嚴格防撞（防線 3：寫必穿透，直讀最新 Users 與 Schedules）
    const importConflicts = [];
    const importCheckSlots = parsedSlots.filter(ps => ps.status === 'OPEN' || ps.status === 'BOOKED');
    const studentActiveGroups = importCheckSlots.length > 0 ? getUserActiveGroups(user.userId, { bypassCache: true }) : [];
    importCheckSlots.forEach(ps => {
      const found = findCrossGroupConflicts(user.userId, groupId, ps.date, Number(ps.hour), sheetData, studentActiveGroups);
      if (found.length > 0) {
        found.forEach(c => importConflicts.push(c));
      }
    });
    if (importConflicts.length > 0) {
      if (dryRun) {
        const conflictMsgs = importConflicts.map(c => `${formatShortDate(c.date)} ${padHour(c.hour)} 與他群「${c.groupName}」已排課程撞課`);
        return {
          valid: false,
          errorCode: 'CROSS_GROUP_CONFLICT',
          conflictTarget: 'self',
          conflicts: importConflicts,
          errors: conflictMsgs,
          warnings: warnings,
          summary: `檢核發現 ${importConflicts.length} 項跨群組撞課衝突，尚未寫入任何資料`
        };
      }
      return {
        ok: false,
        errorCode: 'CROSS_GROUP_CONFLICT',
        conflictTarget: 'self',
        message: '您在同時段於其他群組已有排課，無法開放此時段',
        conflicts: importConflicts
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
    const modifiedMonthsSet = new Set();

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
        modifiedMonthsSet.add(ps.date.slice(0, 7));
      }
    });

    const newDayNotesByMonth = {};
    parsedDayNotes.forEach(dn => {
      const key = `${dn.date}_-1`;
      const existing = dbSlots[key];
      const ym = dn.date.slice(0, 7);
      modifiedMonthsSet.add(ym);
      if (existing) {
        const idx = existing.idx;
        sheetData[idx][4] = 'DAY_NOTE';
        sheetData[idx][5] = '';
        sheetData[idx][6] = '';
        sheetData[idx][7] = dn.note;
        sheetData[idx][8] = now;
      } else {
        if (!newDayNotesByMonth[ym]) newDayNotesByMonth[ym] = [];
        newDayNotesByMonth[ym].push([generateSchedId(), groupId, "'" + dn.date, -1, 'DAY_NOTE', '', '', dn.note, now, '', '']);
      }
    });

    const modifiedMonths = Array.from(modifiedMonthsSet);
    modifiedMonths.forEach(ym => {
      const monthRows = [];
      for (let i = 1; i < sheetData.length; i++) {
        if (sheetData[i][1] !== groupId) continue;
        if (formatDateCell(sheetData[i][2]).slice(0, 7) !== ym) continue;
        monthRows.push(sheetData[i].slice());
      }
      (newDayNotesByMonth[ym] || []).forEach(nr => monthRows.push(nr));
      replaceMonthScheduleRows(groupId, ym, monthRows);
    });

    invalidateMonthCache(groupId, resolvedMonthStr, {
      includeAdjacent: true,
      months: modifiedMonths
    });

    const undoId = saveUndoSnapshot(groupId, userId, `匯入 ${resolvedMonthStr} 課表`, undoEntries);

    if (!silentPush) {
      pushCompactTextToGroup(
        groupId,
        `📥 ${user.displayName} 已匯入並更新 ${resolvedMonthStr.replace('-', ' 年 ')} 月課表`
      );
    }

    const affectedMonths = Array.from(new Set([
      shiftYearMonth(resolvedMonthStr, -1),
      resolvedMonthStr,
      shiftYearMonth(resolvedMonthStr, 1),
      ...modifiedMonths
    ]));
    const updatedMonth = apiGetMonthData(groupId, userId, user.displayName, resolvedMonthStr, false);
    if (undoId) {
      updatedMonth.undoId = undoId;
      updatedMonth.undoToken = undoId;
      updatedMonth.undoLabel = `已匯入 ${resolvedMonthStr} 課表`;
    }
    return {
      ok: true,
      valid: true,
      errors: [],
      warnings: warnings,
      summary: '✅ 課表已成功匯入並同步更新！',
      affectedMonths: affectedMonths,
      monthData: updatedMonth
    };
  } finally {
    lock.releaseLock();
  }
}

// ==========================================
// 8.5 LIFF 群組成員管理與群組名稱同步 API（純靜默寫入，0 則 LINE 推送）
// ==========================================
function formatGroupMembersList(groupId) {
  const activeUsers = getActiveGroupUsers(groupId);
  return activeUsers
    .filter(u => u && u.userId && u.userId !== TEST_DUMMY_STUDENT_ID && !isTempCoachId(u.userId))
    .map(u => ({
      userId: u.userId,
      displayName: u.displayName || '群組成員',
      role: u.role || 'pending',
      isGroupAdmin: Boolean(u.isGroupAdmin),
      avatarEmoji: u.avatarEmoji || '',
      status: 'active',
      updatedAt: u.updatedAt || ''
    }));
}

function apiGetGroupMembers(groupId, userId) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const user = requireActiveGroupMember(groupId, userId);
  const auth = getUserCapabilitiesForGroup(groupId, user);
  if (!auth.capabilities.canManageMembers) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '您沒有管理群組成員的權限' };
  }

  return {
    ok: true,
    groupId: groupId,
    groupName: getGroupDisplayName(groupId, false),
    members: formatGroupMembersList(groupId)
  };
}

function apiBatchUpdateGroupMembers(groupId, userId, updates) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const user = requireActiveGroupMember(groupId, userId);
  const auth = getUserCapabilitiesForGroup(groupId, user);
  if (!auth.capabilities.canManageMembers) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '您沒有管理群組成員的權限' };
  }

  if (!Array.isArray(updates)) {
    return { ok: false, errorCode: 'INVALID_PARAMS', message: '缺少有效的成員更新清單' };
  }

  const updateRes = batchUpdateGroupMembers(groupId, updates);
  if (!updateRes.ok) {
    return updateRes;
  }

  const refreshedUser = getUser(groupId, userId) || user;
  const refreshedAuth = getUserCapabilitiesForGroup(groupId, refreshedUser);
  const currentUser = {
    userId: refreshedUser.userId,
    displayName: refreshedUser.displayName,
    role: refreshedUser.role,
    avatarEmoji: refreshedUser.avatarEmoji || '',
    isAdmin: refreshedAuth.isAdmin,
    isGroupAdmin: refreshedAuth.isGroupAdmin,
    capabilities: refreshedAuth.capabilities
  };

  return {
    ok: true,
    updatedCount: updateRes.updatedCount,
    groupId: groupId,
    groupName: getGroupDisplayName(groupId, false),
    members: formatGroupMembersList(groupId),
    currentUser: currentUser
  };
}

function apiSyncGroupName(groupId, userId) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const user = requireActiveGroupMember(groupId, userId);
  const auth = getUserCapabilitiesForGroup(groupId, user);
  if (!auth.capabilities.canSyncGroupInfo) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '您沒有同步群組名稱的權限' };
  }

  const syncRes = syncGroupName(groupId);
  return {
    ok: true,
    groupId: groupId,
    groupName: syncRes.groupName,
    synced: Boolean(syncRes.synced)
  };
}

// ==========================================
// 8.6 跨群組個人總課表與雙向撞課阻擋核心（Task 07）
// ==========================================
function resolveSlotAssociatedStudentIds(groupId, slotRow) {
  const explicit = parseStudentIds(slotRow && slotRow[10]);
  if (explicit.length > 0) {
    return explicit.filter(id => id !== TEST_DUMMY_STUDENT_ID);
  }
  return getGroupStudents(groupId, { bypassCache: true })
    .map(s => s.userId)
    .filter(id => id && id !== TEST_DUMMY_STUDENT_ID);
}

function checkBookingCrossGroupConflict(groupId, trainerUserId, targetSlotRow, dateStr, hour, sheetData) {
  // 1. 檢查教練自己在其他群組是否已有 BOOKED 課程
  const trainerConflicts = findCrossGroupConflicts(trainerUserId, groupId, dateStr, hour, sheetData);
  if (trainerConflicts.length > 0) {
    return {
      ok: false,
      errorCode: 'CROSS_GROUP_CONFLICT',
      conflictTarget: 'trainer',
      message: '您在同時段於其他群組已有排課，無法重複預約',
      conflicts: trainerConflicts
    };
  }

  // 2. 檢查該時段關聯學生在其他群組是否已有 BOOKED 課程
  const studentIds = resolveSlotAssociatedStudentIds(groupId, targetSlotRow);
  const studentConflicts = [];
  for (let i = 0; i < studentIds.length; i++) {
    const stuId = studentIds[i];
    if (!stuId || stuId === trainerUserId) continue;
    const found = findCrossGroupConflicts(stuId, groupId, dateStr, hour, sheetData);
    if (found.length > 0) {
      found.forEach(c => studentConflicts.push(c));
    }
  }
  if (studentConflicts.length > 0) {
    return {
      ok: false,
      errorCode: 'CROSS_GROUP_CONFLICT',
      conflictTarget: 'student',
      message: '該時段學生於其他群組已有排課，無法預約',
      conflicts: studentConflicts
    };
  }

  return null;
}

function apiGetPersonalSchedule(userId, yearMonth) {
  if (!userId) {
    return {
      ok: false,
      errorCode: 'AUTH_INVALID_TOKEN',
      message: '登入已過期，請重新驗證'
    };
  }
  const targetYm = yearMonth || Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  const groups = getUserActiveGroups(userId);
  const result = getUserCrossGroupSchedules(userId, targetYm, { includeOpen: false });
  return {
    ok: true,
    yearMonth: result.yearMonth,
    groups: groups,
    items: result.items,
    conflictSlots: result.conflictSlots,
    summary: result.summary
  };
}

// ==========================================
// 8.7 臨時教練代表、管理者代排與帳號綁定轉移（Task 09，純靜默 0 推播）
// ==========================================
function buildGroupTrainersList_(groupId) {
  return getActiveGroupUsers(groupId)
    .filter(u => u && u.role === 'trainer')
    .map(u => Object.assign({}, u, { isTemp: isTempCoachId(u.userId) }));
}

function pickDefaultTempCoachEmoji_(activeUsers) {
  const usedSet = new Set();
  (activeUsers || []).forEach(u => {
    const em = String((u && u.avatarEmoji) || '').trim();
    if (em) usedSet.add(em);
  });
  for (let i = 0; i < DEFAULT_TEMP_COACH_EMOJIS.length; i++) {
    if (!usedSet.has(DEFAULT_TEMP_COACH_EMOJIS[i])) {
      return DEFAULT_TEMP_COACH_EMOJIS[i];
    }
  }
  for (let n = 1; n <= 99; n++) {
    const fallback = '👤' + n;
    if (!usedSet.has(fallback)) return fallback;
  }
  return '👤';
}

function apiGetTempCoaches(groupId, userId, monthStr) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const user = requireActiveGroupMember(groupId, userId);
  const auth = getUserCapabilitiesForGroup(groupId, user);
  if (!auth.capabilities.canManageMembers) {
    return { ok: false, errorCode: 'FORBIDDEN', message: '僅限群組管理員可管理臨時教練' };
  }

  const rawMonthStr = String(monthStr || '').trim();
  const targetMonthStr = /^\d{4}-\d{2}$/.test(rawMonthStr)
    ? rawMonthStr
    : Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');

  const activeUsers = getActiveGroupUsers(groupId);
  const schedulesData = readSheetValuesTracked(SHEETS.SCHEDULES) || [];
  const bookedCountMap = {};
  const monthBookedCountMap = {};
  for (let i = 1; i < schedulesData.length; i++) {
    const r = schedulesData[i];
    if (r[1] !== groupId || r[4] !== 'BOOKED') continue;
    const tid = String(r[5] || '').trim();
    if (!tid) continue;
    bookedCountMap[tid] = (bookedCountMap[tid] || 0) + 1;
    const dStr = formatDateCell(r[2]);
    if (dStr && dStr.slice(0, 7) === targetMonthStr) {
      monthBookedCountMap[tid] = (monthBookedCountMap[tid] || 0) + 1;
    }
  }

  const tempCoaches = [];
  const realCoaches = [];
  activeUsers.forEach(u => {
    if (!u || u.role !== 'trainer') return;
    if (isTempCoachId(u.userId)) {
      tempCoaches.push({
        userId: u.userId,
        displayName: u.displayName || '臨時教練',
        emoji: u.avatarEmoji || '',
        avatarEmoji: u.avatarEmoji || '',
        isTemp: true,
        bookedCount: bookedCountMap[u.userId] || 0,
        monthBookedCount: monthBookedCountMap[u.userId] || 0
      });
    } else {
      realCoaches.push({
        userId: u.userId,
        displayName: u.displayName || '教練',
        emoji: u.avatarEmoji || '',
        avatarEmoji: u.avatarEmoji || '',
        isTemp: false
      });
    }
  });

  return {
    ok: true,
    groupId: groupId,
    monthStr: targetMonthStr,
    tempCoaches: tempCoaches,
    realCoaches: realCoaches
  };
}

function apiCreateTempCoach(groupId, userId, displayName, emoji, currentMonthStr) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageMembers) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限群組管理員可建立臨時教練' };
    }

    const cleanName = String(displayName || '').trim();
    if (!cleanName || cleanName.length > 20) {
      return { ok: false, errorCode: 'INVALID_PARAMS', message: '請輸入臨時教練名稱（1～20 字）' };
    }

    const activeUsers = getActiveGroupUsers(groupId, { bypassCache: true });
    const rawEmoji = String(emoji || '').trim();
    let finalEmoji = '';

    if (rawEmoji) {
      if (rawEmoji.length > 8) {
        return { ok: false, errorCode: 'INVALID_PARAMS', message: '代表符號請控制在 8 個字元以內' };
      }
      const conflict = activeUsers.find(u => u && String(u.avatarEmoji || '').trim() === rawEmoji);
      if (conflict) {
        return {
          ok: false,
          errorCode: 'EMOJI_CONFLICT',
          message: `符號「${rawEmoji}」已被「${conflict.displayName}」使用，請換一個符號`
        };
      }
      finalEmoji = rawEmoji;
    } else {
      finalEmoji = pickDefaultTempCoachEmoji_(activeUsers);
    }

    const tempCoachId = generateTempCoachId();
    const now = new Date();
    const uSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
    uSheet.appendRow([groupId, tempCoachId, cleanName, 'trainer', 'active', now, finalEmoji, false]);

    invalidateUserCache(groupId, tempCoachId);
    const todayYm = Utilities.formatDate(now, 'Asia/Taipei', 'yyyy-MM');
    const targetYm = currentMonthStr || todayYm;
    invalidateMonthCache(groupId, targetYm, {
      includeAdjacent: true,
      months: [todayYm, targetYm],
      skipUsersLookup: true
    });

    return {
      ok: true,
      coach: {
        userId: tempCoachId,
        displayName: cleanName,
        emoji: finalEmoji,
        avatarEmoji: finalEmoji,
        role: 'trainer',
        isTemp: true,
        bookedCount: 0,
        monthBookedCount: 0
      },
      trainers: buildGroupTrainersList_(groupId)
    };
  } finally {
    lock.releaseLock();
  }
}

function apiDeleteTempCoach(groupId, userId, tempCoachId, currentMonthStr) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageMembers) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限群組管理員可刪除臨時教練' };
    }

    const cleanTempId = String(tempCoachId || '').trim();
    if (!isTempCoachId(cleanTempId)) {
      return { ok: false, errorCode: 'INVALID_PARAMS', message: '無效的臨時教練 ID' };
    }

    const target = getUser(groupId, cleanTempId, { bypassCache: true });
    if (!target || target.status !== 'active' || target.role !== 'trainer') {
      return { ok: false, errorCode: 'NOT_FOUND', message: '找不到該臨時教練或已被移除' };
    }

    const sSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const sData = sSheet ? sSheet.getDataRange().getValues() : [];
    let bookedCount = 0;
    for (let i = 1; i < sData.length; i++) {
      const r = sData[i];
      if (r[1] === groupId && r[4] === 'BOOKED' && String(r[5] || '').trim() === cleanTempId) {
        bookedCount++;
      }
    }
    if (bookedCount > 0) {
      return {
        ok: false,
        errorCode: 'TEMP_COACH_HAS_SCHEDULES',
        message: `該臨時教練名下仍有 ${bookedCount} 堂已排課表，請先取消排課或綁定至真實教練`
      };
    }

    deleteUserRow(groupId, cleanTempId);
    invalidateUserCache(groupId, cleanTempId);
    const todayYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
    const targetYm = currentMonthStr || todayYm;
    invalidateMonthCache(groupId, targetYm, {
      includeAdjacent: true,
      months: [todayYm, targetYm],
      skipUsersLookup: true
    });

    return {
      ok: true,
      deletedCoachId: cleanTempId,
      trainers: buildGroupTrainersList_(groupId)
    };
  } finally {
    lock.releaseLock();
  }
}

function apiAdminAssignSlot(groupId, userId, monthStr, dateStr, hour, targetCoachId) {
  const cleanCoachId = String(targetCoachId || '').trim();
  if (!cleanCoachId) {
    return apiAdminUnassignSlot(groupId, userId, monthStr, dateStr, hour);
  }

  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageMembers) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限群組管理員可代為指派教練' };
    }

    const cleanDate = formatDateCell(dateStr);
    const hr = Number(hour);
    if (!cleanDate || cleanDate.length < 10 || isNaN(hr)) {
      return { ok: false, errorCode: 'INVALID_PARAMS', message: '無效的日期或時段參數' };
    }

    const targetCoach = getUser(groupId, cleanCoachId, { bypassCache: true });
    if (!targetCoach || targetCoach.status !== 'active' || targetCoach.role !== 'trainer') {
      return { ok: false, errorCode: 'INVALID_COACH', message: '指定的教練不存在或非本群組有效教練' };
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(11, sheet.getLastColumn());

    const check = validateSlotBookingConstraints_(groupId, targetCoach.userId, cleanDate, hr, data, numCols, { isProxyAssign: true });
    if (!check.ok) {
      return check;
    }

    const oldRow = check.oldRow;
    const now = new Date();
    const upsertRes = upsertScheduleRow(groupId, {
      scheduleId: oldRow[0],
      date: cleanDate,
      hour: hr,
      status: 'BOOKED',
      trainerId: targetCoach.userId,
      trainerName: targetCoach.displayName,
      courseName: oldRow[7] || '未定',
      updatedAt: now,
      deductedTxId: oldRow[9] || '',
      studentIds: oldRow[10] || ''
    }, { sheet: sheet, data: data, lastCol: numCols });

    const affectedMonths = getAffectedMonthsForDate(cleanDate);
    invalidateMonthCache(groupId, cleanDate.slice(0, 7), {
      dateStr: cleanDate,
      months: affectedMonths,
      extraUserIds: isTempCoachId(targetCoach.userId) ? [] : [targetCoach.userId]
    });

    const coachTag = targetCoach.avatarEmoji || targetCoach.displayName;
    const updatedSlot = {
      scheduleId: upsertRes.scheduleId,
      date: cleanDate,
      hour: hr,
      status: 'BOOKED',
      trainerId: targetCoach.userId,
      trainerName: targetCoach.displayName,
      trainerTag: coachTag,
      deductedTxId: oldRow[9] || ''
    };

    return {
      ok: true,
      updatedSlots: [updatedSlot],
      affectedMonths: affectedMonths,
      serverTimestamp: Date.now()
    };
  } finally {
    lock.releaseLock();
  }
}

function apiAdminUnassignSlot(groupId, userId, monthStr, dateStr, hour) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageMembers) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限群組管理員可取消指派教練' };
    }

    const cleanDate = formatDateCell(dateStr);
    const hr = Number(hour);
    if (!cleanDate || cleanDate.length < 10 || isNaN(hr)) {
      return { ok: false, errorCode: 'INVALID_PARAMS', message: '無效的日期或時段參數' };
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet.getDataRange().getValues();
    const numCols = Math.max(11, sheet.getLastColumn());

    let targetIdx = -1;
    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      const r = data[i];
      if (r[1] === groupId && formatDateCell(r[2]) === cleanDate && Number(r[3]) === hr) {
        targetIdx = i;
        break;
      }
    }

    if (targetIdx === -1 || data[targetIdx][4] !== 'BOOKED') {
      return {
        ok: false,
        errorCode: 'SLOT_CONFLICT',
        message: '此時段目前未指派教練或狀態已變更，已為您更新最新課表'
      };
    }

    const oldRow = data[targetIdx];
    if (String(oldRow[9] || '').trim()) {
      return {
        ok: false,
        errorCode: 'SLOT_ALREADY_DEDUCTED',
        message: '此時段已完成扣課，請先撤銷扣課紀錄後再取消指派'
      };
    }

    const prevTrainerId = String(oldRow[5] || '').trim();
    const now = new Date();
    const upsertRes = upsertScheduleRow(groupId, {
      scheduleId: oldRow[0],
      date: cleanDate,
      hour: hr,
      status: 'OPEN',
      trainerId: '',
      trainerName: '',
      courseName: '未定',
      updatedAt: now,
      deductedTxId: '',
      studentIds: oldRow[10] || ''
    }, { sheet: sheet, data: data, lastCol: numCols });

    const affectedMonths = getAffectedMonthsForDate(cleanDate);
    invalidateMonthCache(groupId, cleanDate.slice(0, 7), {
      dateStr: cleanDate,
      months: affectedMonths,
      extraUserIds: (prevTrainerId && !isTempCoachId(prevTrainerId)) ? [prevTrainerId] : []
    });

    const updatedSlot = {
      scheduleId: upsertRes.scheduleId,
      date: cleanDate,
      hour: hr,
      status: 'OPEN',
      trainerId: '',
      trainerName: '',
      trainerTag: '',
      deductedTxId: ''
    };

    return {
      ok: true,
      updatedSlots: [updatedSlot],
      affectedMonths: affectedMonths,
      serverTimestamp: Date.now()
    };
  } finally {
    lock.releaseLock();
  }
}

function apiBindTempCoach(groupId, userId, tempCoachId, realCoachId, monthStr) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('系統忙碌中，請稍後再試');
  try {
    const user = requireActiveGroupMember(groupId, userId);
    const auth = getUserCapabilitiesForGroup(groupId, user);
    if (!auth.capabilities.canManageMembers) {
      return { ok: false, errorCode: 'FORBIDDEN', message: '僅限群組管理員可執行臨時教練綁定轉移' };
    }

    const cleanTempId = String(tempCoachId || '').trim();
    const cleanRealId = String(realCoachId || '').trim();
    if (!isTempCoachId(cleanTempId) || !cleanRealId || isTempCoachId(cleanRealId)) {
      return { ok: false, errorCode: 'INVALID_PARAMS', message: '請選擇有效的臨時教練與真實教練' };
    }

    const now = new Date();
    const todayStr = Utilities.formatDate(now, 'Asia/Taipei', 'yyyy-MM-dd');
    const todayYm = todayStr.slice(0, 7);
    const rawMonthStr = String(monthStr || '').trim();
    if (rawMonthStr && !/^\d{4}-\d{2}$/.test(rawMonthStr)) {
      return { ok: false, errorCode: 'INVALID_PARAMS', message: '無效的月份格式（需為 yyyy-MM）' };
    }
    const targetMonthStr = rawMonthStr || todayYm;

    const tempCoach = getUser(groupId, cleanTempId, { bypassCache: true });
    if (!tempCoach || tempCoach.status !== 'active' || tempCoach.role !== 'trainer') {
      return { ok: false, errorCode: 'NOT_FOUND', message: '找不到該臨時教練或已被移除' };
    }

    const realCoach = getUser(groupId, cleanRealId, { bypassCache: true });
    if (!realCoach || realCoach.status !== 'active' || realCoach.role !== 'trainer') {
      return { ok: false, errorCode: 'INVALID_COACH', message: '目標真實教練不存在或尚未於本群組設為教練' };
    }

    // 穿透快取直讀最新 Schedules
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
    const data = sheet ? sheet.getDataRange().getValues() : [];
    const numCols = Math.max(11, sheet ? sheet.getLastColumn() : 11);

    const monthTempSlots = [];
    const sameGroupRealSlotKeys = new Set();
    for (let i = 1; i < data.length; i++) {
      while (data[i].length < numCols) data[i].push('');
      const r = data[i];
      if (r[1] !== groupId || r[4] !== 'BOOKED') continue;
      const dStr = formatDateCell(r[2]);
      if (!dStr || dStr.slice(0, 7) !== targetMonthStr) continue;
      const hr = Number(r[3]);
      const tid = String(r[5] || '').trim();
      if (tid === cleanTempId) {
        monthTempSlots.push({ idx: i, date: dStr, hour: hr });
      } else if (tid === cleanRealId) {
        sameGroupRealSlotKeys.add(`${dStr}_${hr}`);
      }
    }

    // 衝堂前置檢查：僅針對 targetMonthStr 內「今天及未來（>= todayStr）」時段，檢查同群與跨群 BOOKED 衝堂
    const conflicts = [];
    const upcomingSlots = monthTempSlots.filter(slot => slot.date >= todayStr);
    if (upcomingSlots.length > 0) {
      const realCoachGroups = getUserActiveGroups(cleanRealId, { bypassCache: true });
      const currentGroupName = getGroupDisplayName(groupId, false);
      upcomingSlots.forEach(slot => {
        const key = `${slot.date}_${slot.hour}`;
        if (sameGroupRealSlotKeys.has(key)) {
          conflicts.push({
            groupId: groupId,
            groupName: currentGroupName,
            myRole: 'trainer',
            date: slot.date,
            hour: slot.hour,
            trainerName: realCoach.displayName
          });
        }
        const crossFound = findCrossGroupConflicts(cleanRealId, groupId, slot.date, slot.hour, data, realCoachGroups);
        crossFound.forEach(c => conflicts.push(c));
      });
    }

    if (conflicts.length > 0) {
      return {
        ok: false,
        errorCode: 'BIND_CONFLICT',
        conflictTarget: 'trainer',
        message: `目標教練在 ${targetMonthStr} 有 ${conflicts.length} 個今天或未來時段衝堂，已中斷轉移`,
        conflicts: conflicts
      };
    }

    // 按月合併轉移：僅更新 targetMonthStr 內該臨時教練的 BOOKED 列，完全保留真實教練原有排程與其他月份資料
    const allAffectedMonthsSet = new Set([
      shiftYearMonth(targetMonthStr, -1),
      targetMonthStr,
      shiftYearMonth(targetMonthStr, 1)
    ]);

    if (monthTempSlots.length > 0) {
      monthTempSlots.forEach(slot => {
        data[slot.idx][5] = realCoach.userId;
        data[slot.idx][6] = realCoach.displayName;
        data[slot.idx][8] = now;
        getAffectedMonthsForDate(slot.date).forEach(m => allAffectedMonthsSet.add(m));
      });

      const monthRows = [];
      for (let i = 1; i < data.length; i++) {
        if (data[i][1] !== groupId) continue;
        if (formatDateCell(data[i][2]).slice(0, 7) !== targetMonthStr) continue;
        monthRows.push(data[i].slice());
      }
      replaceMonthScheduleRows(groupId, targetMonthStr, monthRows);
    }

    // 掃描 Schedules（所有月份）計算該臨時教練是否仍有剩餘 BOOKED 課表；無殘留才刪除
    let remainingCount = 0;
    for (let i = 1; i < data.length; i++) {
      const r = data[i];
      if (r[1] === groupId && r[4] === 'BOOKED' && String(r[5] || '').trim() === cleanTempId) {
        remainingCount++;
      }
    }

    let deletedTempCoach = false;
    if (remainingCount === 0) {
      deleteUserRow(groupId, cleanTempId);
      invalidateUserCache(groupId, cleanTempId);
      deletedTempCoach = true;
    }

    const allAffectedMonths = Array.from(allAffectedMonthsSet);
    invalidateMonthCache(groupId, targetMonthStr, {
      includeAdjacent: true,
      months: allAffectedMonths,
      extraUserIds: [cleanRealId]
    });

    return {
      ok: true,
      monthStr: targetMonthStr,
      transferredCount: monthTempSlots.length,
      remainingCount: remainingCount,
      deletedTempCoach: deletedTempCoach,
      tempCoachId: cleanTempId,
      realCoachId: cleanRealId,
      affectedMonths: allAffectedMonths,
      trainers: buildGroupTrainersList_(groupId)
    };
  } finally {
    lock.releaseLock();
  }
}
