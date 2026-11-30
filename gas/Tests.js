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
