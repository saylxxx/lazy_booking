// ==========================================
// 13. 內建自動化驗證測試腳本（執行完畢自動清除所有測試資料，零 LINE 推播）
// ==========================================
function runSelfTests() {
  const TEST_GID = 'TEST_GROUP_SELF_CHECK';
  const TEST_GID_2 = 'TEST_GROUP_SELF_CHECK_B';
  const STU_ID = 'U_TEST_STU';
  const TR1_ID = 'U_TEST_TR1';
  const TR2_ID = 'U_TEST_TR2';
  const MULTI_UID = 'U_TEST_MULTI_GRP';
  const NO_GRP_UID = 'U_TEST_NO_GRP';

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
  cleanupGroupData(TEST_GID_2);
  clearUserPreferredGroup(MULTI_UID);
  clearUserPreferredGroup(NO_GRP_UID);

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
    assert(b1.ok === true && Array.isArray(b1.updatedSlots) && b1.updatedSlots.length === 1 && b1.updatedSlots[0].status === 'BOOKED', '2. 首次認領應成功並回傳 updatedSlots');
    const b2 = apiBookSlot(TEST_GID, TR2_ID, '測試教練B', '2026-11', '2026-11-01', 10, true);
    assert(b2.ok === false && b2.errorCode === 'SLOT_CONFLICT', '2. 同一格不可被第二人重複認領（應回傳 SLOT_CONFLICT）');

    // 測試 3：一鍵復原認領操作
    assert(!!(b1.undoToken || b1.undoId), '3. 認領後應回傳 undoToken/undoId');
    const u1 = apiUndoScheduleAction(TEST_GID, TR1_ID, b1.undoToken || b1.undoId, '2026-11', true);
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
    assert(r1.ok === true && Array.isArray(r1.updatedSlots) && r1.updatedSlots.length === 2, '5. 滿週改期應回傳 2 筆 updatedSlots');
    const r1After = apiGetMonthData(TEST_GID, TR1_ID, '測試教練A', '2026-11', false);
    assert(r1After.slots['2026-11-04_10'].status === 'OPEN' && r1After.slots['2026-11-05_10'].status === 'BOOKED', '5. 滿週改期應正確釋出舊格並預約新格');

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

    // 測試 9：多群組解析與綁定測試（0 群組、單群組自動綁定、多群組 NEED_SELECT 與快取切換）
    const res0 = resolveActiveGroupForUser(NO_GRP_UID);
    assert(res0.status === 'NO_GROUP', '9. 無群組使用者應回傳 NO_GROUP');

    upsertUser(TEST_GID, MULTI_UID, '跨群測試教練', 'trainer', 'active', true);
    const res1 = resolveActiveGroupForUser(MULTI_UID);
    assert(res1.status === 'OK' && res1.groupId === TEST_GID, '9. 單群組使用者應自動綁定唯一群組');

    upsertUser(TEST_GID_2, MULTI_UID, '跨群測試教練', 'student', 'active', true);
    clearUserPreferredGroup(MULTI_UID);
    const resMultiNoCache = resolveActiveGroupForUser(MULTI_UID);
    assert(resMultiNoCache.status === 'NEED_SELECT' && resMultiNoCache.groups.length === 2, '9. 多群組且無快取時應回傳 NEED_SELECT');

    const resRequested = resolveActiveGroupForUser(MULTI_UID, TEST_GID_2);
    assert(resRequested.status === 'OK' && resRequested.groupId === TEST_GID_2, '9. 指定有效 groupId 應綁定並寫入快取');

    const resCached = resolveActiveGroupForUser(MULTI_UID);
    assert(resCached.status === 'OK' && resCached.groupId === TEST_GID_2, '9. 應從快取自動解析最近選定的群組');

    setUserPreferredGroup(MULTI_UID, TEST_GID);
    const resSwitched = resolveActiveGroupForUser(MULTI_UID);
    assert(resSwitched.status === 'OK' && resSwitched.groupId === TEST_GID, '9. 切換偏好群組後應立即生效');

    markUserLeft(TEST_GID_2, MULTI_UID);
    const leftFiltered = getUserActiveGroups(MULTI_UID);
    assert(leftFiltered.length === 1 && leftFiltered[0].groupId === TEST_GID, '9. 已離開的群組不應出現在作用中清單');

    // 測試 10：群組與私訊路由分流測試（群組僅回入口卡片、非關鍵字靜默、doGet 零模板依賴）
    const groupManageReplies = resolveGroupTextReply(TEST_GID, '管理');
    assert(groupManageReplies.length === 1 && groupManageReplies[0].type === 'flex', '10. 群組輸入「管理」應僅回傳 1 張 Flex 入口卡片');
    const portalJson = JSON.stringify(groupManageReplies[0]);
    assert(portalJson.indexOf('課程排程與堂數小幫手') !== -1, '10. 群組入口卡標題應為「課程排程與堂數小幫手」');
    assert(portalJson.indexOf('sub_adjust') === -1 && portalJson.indexOf('sub_status') === -1, '10. 群組回覆不可展開複雜操作面板');

    const groupNoiseReplies = resolveGroupTextReply(TEST_GID, '今天練背好累');
    assert(groupNoiseReplies.length === 0, '10. 群組一般對話不應觸發機器人回覆');

    const groupPbReplies = resolveGroupPostbackReply();
    assert(groupPbReplies.length === 1 && groupPbReplies[0].type === 'text', '10. 群組內點擊舊版卡片應回覆簡短私訊引導文字');

    const getOutput = doGet({});
    const htmlContent = getOutput.getContent();
    assert(htmlContent.indexOf('請透過 LINE 開啟新版月曆') !== -1, '10. doGet 應回傳新版 LIFF 導引頁');
    assert(htmlContent.indexOf('<?!=') === -1 && htmlContent.indexOf('sessionJson') === -1, '10. doGet 不得再依賴舊版 Calendar.html 模板變數');

    // 測試 11：局部列寫入與跨月／跨群組隔離測試（upsertScheduleRow ＋ replaceMonthScheduleRows 連續與非連續）
    function snapshotMonthRows(gid, ym) {
      const info = getScheduleRowsByMonth(gid, ym);
      return JSON.stringify(
        info.rows
          .map(r => [r[0], r[1], formatDateCell(r[2]), Number(r[3]), r[4], r[5] || '', r[6] || '', r[7] || '', r[9] || ''])
          .sort((a, b) => (a[2] + '_' + a[3]).localeCompare(b[2] + '_' + b[3]))
      );
    }

    upsertScheduleRow(TEST_GID_2, { date: '2026-12-08', hour: 11, status: 'OPEN' });
    const novBefore = snapshotMonthRows(TEST_GID, '2026-11');
    const grp2Before = snapshotMonthRows(TEST_GID_2, '2026-12');

    // 11a. upsertScheduleRow 新增與單列覆寫
    const upNew = upsertScheduleRow(TEST_GID, { date: '2026-12-10', hour: 10, status: 'OPEN' });
    assert(upNew.created === true, '11. upsertScheduleRow 首次寫入應為新增列');
    const upEdit = upsertScheduleRow(TEST_GID, {
      scheduleId: upNew.scheduleId,
      date: '2026-12-10',
      hour: 10,
      status: 'BOOKED',
      trainerId: TR1_ID,
      trainerName: '測試教練A'
    });
    assert(upEdit.created === false && upEdit.rowIndex === upNew.rowIndex, '11. upsertScheduleRow 更新既有鍵應原位覆寫同一列');
    const decAfterUpsert = getScheduleRowsByMonth(TEST_GID, '2026-12');
    assert(decAfterUpsert.numRows === 1 && decAfterUpsert.rows[0][4] === 'BOOKED', '11. 2026-12 應僅有 1 列且為 BOOKED');
    assert(snapshotMonthRows(TEST_GID, '2026-11') === novBefore, '11. upsertScheduleRow 不可影響 2026-11 資料');
    assert(snapshotMonthRows(TEST_GID_2, '2026-12') === grp2Before, '11. upsertScheduleRow 不可影響其他群組資料');

    // 11b. replaceMonthScheduleRows 連續區間（擴充與縮減）
    const repGrow = replaceMonthScheduleRows(TEST_GID, '2026-12', [
      { date: '2026-12-10', hour: 10, status: 'OPEN' },
      { date: '2026-12-11', hour: 14, status: 'OPEN' },
      { date: '2026-12-12', hour: 16, status: 'OPEN' }
    ]);
    assert(repGrow.strategy === 'contiguous', '11. 連續區間應走 contiguous 策略');
    const decAfterGrow = getScheduleRowsByMonth(TEST_GID, '2026-12');
    assert(decAfterGrow.numRows === 3 && decAfterGrow.isContiguous === true, '11. 連續區間擴充後應為 3 列且保持連續');

    const repShrink = replaceMonthScheduleRows(TEST_GID, '2026-12', [
      { date: '2026-12-10', hour: 10, status: 'OPEN' },
      { date: '2026-12-11', hour: 14, status: 'OPEN' }
    ]);
    assert(repShrink.strategy === 'contiguous', '11. 連續區間縮減應走 contiguous 策略');
    assert(getScheduleRowsByMonth(TEST_GID, '2026-12').numRows === 2, '11. 連續區間縮減後應為 2 列');
    assert(snapshotMonthRows(TEST_GID, '2026-11') === novBefore, '11. 連續 replaceMonthScheduleRows 不可影響 2026-11');
    assert(snapshotMonthRows(TEST_GID_2, '2026-12') === grp2Before, '11. 連續 replaceMonthScheduleRows 不可影響其他群組');

    // 11c. replaceMonthScheduleRows 非連續區間（穿插其他群組列）
    upsertScheduleRow(TEST_GID_2, { date: '2026-12-20', hour: 15, status: 'OPEN' });
    upsertScheduleRow(TEST_GID, { date: '2026-12-25', hour: 18, status: 'OPEN' });
    const decScattered = getScheduleRowsByMonth(TEST_GID, '2026-12');
    assert(decScattered.isContiguous === false && decScattered.numRows === 3, '11. 穿插其他群組後 2026-12 應為非連續區間');
    const grp2BeforeNonContig = snapshotMonthRows(TEST_GID_2, '2026-12');

    const repNonContig = replaceMonthScheduleRows(TEST_GID, '2026-12', [
      { date: '2026-12-15', hour: 14, status: 'OPEN' }
    ]);
    assert(repNonContig.strategy === 'non_contiguous_batch', '11. 非連續區間應走 non_contiguous_batch 批次策略');
    assert(getScheduleRowsByMonth(TEST_GID, '2026-12').numRows === 1, '11. 非連續覆寫後 2026-12 應為 1 列');
    assert(snapshotMonthRows(TEST_GID, '2026-11') === novBefore, '11. 非連續 replaceMonthScheduleRows 不可影響 2026-11');
    assert(snapshotMonthRows(TEST_GID_2, '2026-12') === grp2BeforeNonContig, '11. 非連續 replaceMonthScheduleRows 不可影響其他群組');

    // 測試 12：月曆快取命中、個人身分隔離、延遲匯出與寫入／扣課失效測試
    invalidateMonthCache(TEST_GID, '2026-12', { includeAdjacent: true });
    const q1 = apiGetMonthData(TEST_GID, STU_ID, '測試學生', '2026-12', false);
    assert(q1._cacheHit === false, '12. 首次查詢 2026-12 應為快取未命中');
    assert(q1.currentUser.userId === STU_ID && q1.currentUser.role === 'student', '12. 首次查詢應回傳學生個人身分');
    assert(q1.exportTextWithOpen === undefined && q1.exportTextBookedOnly === undefined, '12. 預設查詢不應夾帶匯出大字串');

    const rawCached = getCachedMonthPayload(TEST_GID, '2026-12');
    assert(rawCached !== null && !rawCached.currentUser && !rawCached.user && !rawCached.undoToken, '12. 快取物件不可包含 currentUser 或 undoToken');

    const q2 = apiGetMonthData(TEST_GID, TR1_ID, '測試教練A', '2026-12', false);
    assert(q2._cacheHit === true, '12. 第二次查詢同月份應命中快取');
    assert(q2.currentUser.userId === TR1_ID && q2.currentUser.role === 'trainer', '12. 命中快取時不可污染 currentUser');

    const expRes = apiGetExportText(TEST_GID, STU_ID, '2026-12');
    assert(expRes.ok === true && typeof expRes.exportText === 'string' && expRes.exportText.indexOf('12/15') !== -1, '12. apiGetExportText 應即時回傳當月課表文字');

    const b12 = apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-12', '2026-12-15', 14, true);
    assert(b12.ok === true && b12.updatedSlots[0].status === 'BOOKED', '12. 2026-12-15 14:00 預約應成功');
    assert(getCachedMonthPayload(TEST_GID, '2026-12') === null, '12. 預約異動後月度快取應立即失效');

    const q3 = apiGetMonthData(TEST_GID, STU_ID, '測試學生', '2026-12', false);
    assert(q3._cacheHit === false && q3.slots['2026-12-15_14'].status === 'BOOKED', '12. 快取失效後重新查詢應取得 BOOKED 最新狀態');
    assert(getCachedMonthPayload(TEST_GID, '2026-12') !== null, '12. 重新查詢後應重新寫入快取');

    const schedId12 = q3.slots['2026-12-15_14'].scheduleId;
    markScheduleDeducted(TEST_GID, schedId12, 'TX_TEST_DEDUCT_12');
    assert(getCachedMonthPayload(TEST_GID, '2026-12') === null, '12. markScheduleDeducted 後月度快取應立即失效');

    const q4 = apiGetMonthData(TEST_GID, STU_ID, '測試學生', '2026-12', false);
    assert(q4._cacheHit === false && q4.slots['2026-12-15_14'].deductedTxId === 'TX_TEST_DEDUCT_12', '12. 扣課後重新查詢應讀到最新 deductedTxId');

    clearScheduleDeductedByTx(TEST_GID, 'TX_TEST_DEDUCT_12');
    assert(getCachedMonthPayload(TEST_GID, '2026-12') === null, '12. clearScheduleDeductedByTx 後月度快取應立即失效');

    const q5 = apiGetMonthData(TEST_GID, STU_ID, '測試學生', '2026-12', false);
    assert(q5.slots['2026-12-15_14'].deductedTxId === '', '12. 沖銷後重新查詢 deductedTxId 應清空');

    Logger.log('🎉 ALL 12 SELF-TESTS PASSED!');
  } finally {
    cleanupGroupData(TEST_GID);
    cleanupGroupData(TEST_GID_2);
    clearUserPreferredGroup(MULTI_UID);
    clearUserPreferredGroup(NO_GRP_UID);
    const logSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LOGS);
    if (logSheet) {
      const lData = logSheet.getDataRange().getValues();
      for (let i = lData.length - 1; i >= 1; i--) {
        if (lData[i][1] === TEST_GID || lData[i][1] === TEST_GID_2) logSheet.deleteRow(i + 1);
      }
    }
    Logger.log('🧹 測試群組資料已全部自動清除完畢。');
  }
}
