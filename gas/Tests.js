// ==========================================
// 13. 內建自動化驗證測試腳本（支援 { start, end } 分批與獨立 Suite 清場，零 LINE 推播）
// ==========================================
const SELF_TEST_LOCK_KEY = 'self_tests_running_lock';
const SELF_TEST_LOCK_TTL_SEC = 150;
const SELF_TEST_DEFAULT_SOFT_TIMEOUT_MS = 90000;
const SELF_TEST_TOTAL_COUNT = 37;
const SELF_TEST_BATCHES = [
  { id: 'batch_1', label: '核心排課、上限與匯入', start: 1, end: 7 },
  { id: 'batch_2', label: '帳務沖銷、多群與快取', start: 8, end: 12 },
  { id: 'batch_3', label: '角色沙盒與虛擬替身', start: 13, end: 17 },
  { id: 'batch_4', label: '群組登記、RBAC 與備份', start: 18, end: 24 },
  { id: 'batch_5', label: '跨群撞課與效能埋點', start: 25, end: 31 },
  { id: 'batch_6', label: '臨時教練與管理者代排', start: 32, end: 35 },
  { id: 'batch_7', label: '按月綁定轉移與 LINE 防呆', start: 36, end: 37 }
];

function cleanupTestErrorLogs_(targetGroupIds) {
  if (!Array.isArray(targetGroupIds) || targetGroupIds.length === 0) return;
  const logSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LOGS);
  if (!logSheet) return;
  const lData = logSheet.getDataRange().getValues();
  for (let i = lData.length - 1; i >= 1; i--) {
    if (targetGroupIds.includes(lData[i][1])) {
      logSheet.deleteRow(i + 1);
    }
  }
}

function runSelfTests(options) {
  const startedAt = Date.now();
  const opts = (options && typeof options === 'object') ? options : {};
  const rawStart = Number(opts.start);
  const rawEnd = Number(opts.end);
  const startId = (isFinite(rawStart) && rawStart >= 1)
    ? Math.min(SELF_TEST_TOTAL_COUNT, Math.floor(rawStart))
    : 1;
  const endId = (isFinite(rawEnd) && rawEnd >= 1)
    ? Math.max(startId, Math.min(SELF_TEST_TOTAL_COUNT, Math.floor(rawEnd)))
    : SELF_TEST_TOTAL_COUNT;
  const rawSoftTimeout = Number(opts.softTimeoutMs);
  const softTimeoutMs = (isFinite(rawSoftTimeout) && rawSoftTimeout > 0) ? Math.floor(rawSoftTimeout) : 0;
  const isFullRun = (startId === 1 && endId === SELF_TEST_TOTAL_COUNT);

  let timedOut = false;
  let stoppedBeforeId = null;
  let preCleanupMs = 0;
  let postCleanupMs = 0;

  // 隔離請求層級快取，避免經 handleCalendarApiPost 呼叫時干擾 Test 28/31 驗證
  if (typeof clearRequestCache === 'function') {
    clearRequestCache();
  }
  const TEST_GID = 'TEST_GROUP_SELF_CHECK';
  const TEST_GID_2 = 'TEST_GROUP_SELF_CHECK_B';
  const SANDBOX_GID = '__E2E_SANDBOX__';
  const SANDBOX_SOLO_GID = '__E2E_SANDBOX_SOLO__';
  const SANDBOX_REG_GID = '__E2E_SANDBOX_RBAC__';
  const SANDBOX_CROSS_G1 = '__E2E_SANDBOX_CROSS_1__';
  const SANDBOX_CROSS_G2 = '__E2E_SANDBOX_CROSS_2__';
  const SANDBOX_TEMP_G1 = '__E2E_SANDBOX_TEMP_1__';
  const SANDBOX_TEMP_G2 = '__E2E_SANDBOX_TEMP_2__';
  const SANDBOX_TEMP_B_G1 = '__E2E_SANDBOX_TEMP_B1__';
  const SANDBOX_TEMP_B_G2 = '__E2E_SANDBOX_TEMP_B2__';
  const STU_ID = 'U_TEST_STU';
  const TR1_ID = 'U_TEST_TR1';
  const TR2_ID = 'U_TEST_TR2';
  const MULTI_UID = 'U_TEST_MULTI_GRP';
  const NO_GRP_UID = 'U_TEST_NO_GRP';
  const SIM_STU = '__SIM_STUDENT__';
  const SIM_T1 = '__SIM_T1__';
  const SIM_T2 = '__SIM_T2__';
  const SIM_ADMIN = '__SIM_ADMIN__';
  const REG_OWNER = '__SIM_REG_OWNER__';
  const REG_MEMBER_1 = '__SIM_REG_M1__';
  const REG_MEMBER_2 = '__SIM_REG_M2__';
  const REG_MEMBER_3 = '__SIM_REG_M3__';
  const REG_PENDING = '__SIM_REG_PENDING__';
  const CROSS_HYBRID_UID = '__SIM_CROSS_HYBRID__';
  const CROSS_STU_B = '__SIM_CROSS_STU_B__';
  const CROSS_TR_1 = '__SIM_CROSS_TR1__';
  const CROSS_TR_2 = '__SIM_CROSS_TR2__';
  const TEMP_ADMIN_STU = '__SIM_TEMP_ADMIN__';
  const TEMP_REG_STU = '__SIM_TEMP_REG_STU__';
  const TEMP_REAL_COACH = '__SIM_TEMP_REAL_COACH__';
  const TEMP_OTHER_STU = '__SIM_TEMP_OTHER_STU__';
  const TEMP_B_ADMIN_STU = '__SIM_TEMP_B_ADMIN__';
  const TEMP_B_REAL_COACH = '__SIM_TEMP_B_REAL_COACH__';
  const TEMP_B_OTHER_STU = '__SIM_TEMP_B_OTHER_STU__';

  const results = [];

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

  function runCase(id, name, fn) {
    if (id > endId || timedOut) return;
    const isPrereq = id < startId;
    if (softTimeoutMs > 0 && (Date.now() - startedAt) >= softTimeoutMs) {
      timedOut = true;
      stoppedBeforeId = id;
      const timeoutLine = `⏱️ Soft timeout reached before Test ${id} (${Date.now() - startedAt}ms >= ${softTimeoutMs}ms)`;
      Logger.log(timeoutLine);
      if (typeof console !== 'undefined' && typeof console.log === 'function') {
        console.log(timeoutLine);
      }
      return;
    }
    const caseStart = Date.now();
    try {
      fn();
      const durationMs = Date.now() - caseStart;
      if (!isPrereq) {
        results.push({ id: id, name: name, ok: true, error: '', durationMs: durationMs });
        const passLine = `✅ Test ${id} (${name}) PASS (${durationMs}ms)`;
        Logger.log(passLine);
        if (typeof console !== 'undefined' && typeof console.log === 'function') {
          console.log(passLine);
        }
      }
    } catch (err) {
      const durationMs = Date.now() - caseStart;
      const errMsg = (err && err.message) ? err.message : String(err);
      if (!isPrereq) {
        results.push({ id: id, name: name, ok: false, error: errMsg, durationMs: durationMs });
        const failLine = `❌ Test ${id} (${name}) FAILED (${durationMs}ms): ${errMsg}`;
        Logger.log(failLine);
        if (typeof console !== 'undefined' && typeof console.log === 'function') {
          console.log(failLine);
        }
      } else {
        const preLine = `⚠️ Prereq Test ${id} (${name}) FAILED (${durationMs}ms): ${errMsg}`;
        Logger.log(preLine);
        if (typeof console !== 'undefined' && typeof console.log === 'function') {
          console.log(preLine);
        }
      }
    }
  }

  function hasOverlap_(suiteStart, suiteEnd) {
    return !timedOut && !(suiteEnd < startId || suiteStart > endId);
  }

  const touchedGroupIds = new Set();
  function markAndCleanGroups_(groupIds) {
    (groupIds || []).forEach(gid => {
      if (!gid) return;
      touchedGroupIds.add(gid);
      cleanupGroupData(gid);
    });
  }

  function runPreCleanup_(groupIds, extraFn) {
    const t0 = Date.now();
    markAndCleanGroups_(groupIds);
    if (typeof extraFn === 'function') extraFn();
    preCleanupMs += (Date.now() - t0);
  }

  function runPostCleanup_(groupIds, extraFn) {
    const t0 = Date.now();
    markAndCleanGroups_(groupIds);
    if (typeof extraFn === 'function') extraFn();
    postCleanupMs += (Date.now() - t0);
  }

  function snapshotMonthRows(gid, ym) {
    const info = getScheduleRowsByMonth(gid, ym);
    return JSON.stringify(
      info.rows
        .map(r => [r[0], r[1], formatDateCell(r[2]), Number(r[3]), r[4], r[5] || '', r[6] || '', r[7] || '', r[9] || ''])
        .sort((a, b) => (a[2] + '_' + a[3]).localeCompare(b[2] + '_' + b[3]))
    );
  }

  initSheets();

  let b1 = null;

  try {
    // ==========================================
    // Suite 1A（Test 1～7）：核心排課、上限、改期與文字匯入預檢
    // ==========================================
    if (hasOverlap_(1, 7)) {
      runPreCleanup_([TEST_GID]);
      try {
        ensureDefaultCourses(TEST_GID);
        upsertUser(TEST_GID, STU_ID, '測試學生', 'student', 'active', true, true);
        upsertUser(TEST_GID, TR1_ID, '測試教練A', 'trainer', 'active', true, false);
        upsertUser(TEST_GID, TR2_ID, '測試教練B', 'trainer', 'active', true, false);
        apiSaveMyEmoji(TEST_GID, TR1_ID, '測試教練A', '🧚‍♀️', '2026-11');
        apiSaveMyEmoji(TEST_GID, TR2_ID, '測試教練B', '🐯', '2026-11');

    // 測試 1：學生批量開放 2026-11-01 ~ 2026-11-05 時段
    runCase(1, '學生批量開放時段', () => {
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
    });

    // 測試 2：併發搶課防超賣
    runCase(2, '併發搶課防超賣', () => {
      b1 = apiBookSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-01', 10, true);
      assert(b1.ok === true && Array.isArray(b1.updatedSlots) && b1.updatedSlots.length === 1 && b1.updatedSlots[0].status === 'BOOKED', '2. 首次認領應成功並回傳 updatedSlots');
      const b2 = apiBookSlot(TEST_GID, TR2_ID, '測試教練B', '2026-11', '2026-11-01', 10, true);
      assert(b2.ok === false && b2.errorCode === 'SLOT_CONFLICT', '2. 同一格不可被第二人重複認領（應回傳 SLOT_CONFLICT）');
    });

    // 測試 3：一鍵復原認領操作
    runCase(3, '一鍵復原認領操作', () => {
      assert(!!(b1 && (b1.undoToken || b1.undoId)), '3. 認領後應回傳 undoToken/undoId');
      const u1 = apiUndoScheduleAction(TEST_GID, TR1_ID, b1.undoToken || b1.undoId, '2026-11', true);
      assert(u1.slots['2026-11-01_10'].status === 'OPEN', '3. 復原後應還原為 OPEN');
    });

    // 測試 4：單日上限（2 堂）與每週上限（5 堂）鎖定
    runCase(4, '單日與每週上限鎖定', () => {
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
    });

    // 測試 5：滿週上限狀態下的同週改期（扣除原時段額度）
    runCase(5, '滿週上限同週改期', () => {
      const r1 = apiCancelOrRescheduleSlot(TEST_GID, TR1_ID, '測試教練A', '2026-11', '2026-11-04', 10, '2026-11-05', 10, true);
      assert(r1.ok === true && Array.isArray(r1.updatedSlots) && r1.updatedSlots.length === 2, '5. 滿週改期應回傳 2 筆 updatedSlots');
      const r1After = apiGetMonthData(TEST_GID, TR1_ID, '測試教練A', '2026-11', false);
      assert(r1After.slots['2026-11-04_10'].status === 'OPEN' && r1After.slots['2026-11-05_10'].status === 'BOOKED', '5. 滿週改期應正確釋出舊格並預約新格');
    });

    // 測試 6：規則調降防矛盾（當週已排 5 堂，不可將週上限調為 4 堂）
    runCase(6, '規則調降防矛盾', () => {
      assertThrows(() => {
        apiSaveStudentMonthChanges(TEST_GID, STU_ID, '2026-11', { '2026-11-01': 4 }, 2, [], false, true);
      }, '6. 週上限不可調低於已預約堂數');
    });

    // 測試 7：匯入預檢隔離性（含禁排時段整批擋下，且偵測教練變更警告）
    runCase(7, '課表文字匯入預檢隔離', () => {
      const badText = '📅 11/5（四）\n  • 10:00 🐯\n  • 20:00 🧚‍♀️';
      const dryBad = apiImportScheduleText(TEST_GID, STU_ID, '2026-11', badText, true, true);
      assert(dryBad.valid === false && dryBad.errors.length === 1, '7. 禁排時段應整批擋下');
      assert(dryBad.warnings.length === 1, '7. 應偵測到 11/5 10:00 教練變更警告');
    });
      } finally {
        runPostCleanup_([TEST_GID]);
      }
    }

    // ==========================================
    // Suite 1B（Test 8～12）：帳務沖銷、多群組、路由分流、局部寫入與月快取
    // ==========================================
    if (hasOverlap_(8, 12)) {
      runPreCleanup_([TEST_GID, TEST_GID_2], () => {
        clearUserPreferredGroup(MULTI_UID);
        clearUserPreferredGroup(NO_GRP_UID);
      });
      try {
        ensureDefaultCourses(TEST_GID);
        upsertUser(TEST_GID, STU_ID, '測試學生', 'student', 'active', true, true);
        upsertUser(TEST_GID, TR1_ID, '測試教練A', 'trainer', 'active', true, false);
        upsertUser(TEST_GID, TR2_ID, '測試教練B', 'trainer', 'active', true, false);
        upsertScheduleRow(TEST_GID, { date: '2026-11-01', hour: 10, status: 'OPEN' });

    // 測試 8：帳務通用池代扣與 VOID 沖銷還原
    runCase(8, '帳務通用池代扣與沖銷', () => {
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
    });

    // 測試 9：多群組解析與綁定測試（0 群組、單群組自動綁定、多群組 NEED_SELECT 與快取切換）
    runCase(9, '多群組解析與快取切換', () => {
      const res0 = resolveActiveGroupForUser(NO_GRP_UID);
      assert(res0.status === 'NO_GROUP', '9. 無群組使用者應回傳 NO_GROUP');

      upsertUser(TEST_GID, MULTI_UID, '跨群測試教練', 'trainer', 'active', true, false);
      const res1 = resolveActiveGroupForUser(MULTI_UID);
      assert(res1.status === 'OK' && res1.groupId === TEST_GID, '9. 單群組使用者應自動綁定唯一群組');

      upsertUser(TEST_GID_2, MULTI_UID, '跨群測試教練', 'student', 'active', true, true);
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
    });

    // 測試 10：群組與私訊路由分流測試（群組僅回入口卡片、非關鍵字靜默、doGet 零模板依賴）
    runCase(10, '群組私訊路由與 LIFF 導引', () => {
      const groupManageReplies = resolveGroupTextReply(TEST_GID, '管理');
      assert(groupManageReplies.length === 1 && groupManageReplies[0].type === 'flex', '10. 群組輸入「管理」應僅回傳 1 張 Flex 入口卡片');
      const portalJson = JSON.stringify(groupManageReplies[0]);
      assert(portalJson.indexOf('課程排程與堂數小幫手') !== -1, '10. 群組入口卡應含「課程排程與堂數小幫手」');
      assert(portalJson.indexOf('member_checkin') !== -1, '10. 群組入口卡應含成員報到按鈕');
      assert(portalJson.indexOf('sub_adjust') === -1 && portalJson.indexOf('sub_status') === -1, '10. 群組回覆不可展開複雜操作面板');

      const groupNoiseReplies = resolveGroupTextReply(TEST_GID, '今天練背好累');
      assert(groupNoiseReplies.length === 0, '10. 群組一般對話不應觸發機器人回覆');

      const groupPbReplies = resolveGroupPostbackReply();
      assert(groupPbReplies.length === 1 && groupPbReplies[0].type === 'text', '10. 群組內點擊舊版卡片應回覆簡短私訊引導文字');

      const getOutput = doGet({});
      const htmlContent = getOutput.getContent();
      assert(htmlContent.indexOf('請透過 LINE 開啟新版月曆') !== -1, '10. doGet 應回傳新版 LIFF 導引頁');
      assert(htmlContent.indexOf('<?!=') === -1 && htmlContent.indexOf('sessionJson') === -1, '10. doGet 不得再依賴舊版 Calendar.html 模板變數');
    });

    // 測試 11：局部列寫入與跨月／跨群組隔離測試（upsertScheduleRow ＋ replaceMonthScheduleRows 連續與非連續）
    runCase(11, '局部列寫入與跨月隔離', () => {
      upsertScheduleRow(TEST_GID_2, { date: '2026-12-08', hour: 11, status: 'OPEN' });
      const novBefore = snapshotMonthRows(TEST_GID, '2026-11');
      const grp2Before = snapshotMonthRows(TEST_GID_2, '2026-12');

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
    });

    // 測試 12：月曆快取命中、個人身分隔離、延遲匯出與寫入／扣課失效測試
    runCase(12, '月曆快取命中與扣課失效', () => {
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
    });
      } finally {
        runPostCleanup_([TEST_GID, TEST_GID_2], () => {
          clearUserPreferredGroup(MULTI_UID);
          clearUserPreferredGroup(NO_GRP_UID);
        });
      }
    }

    // ==========================================
    // Suite 2（Test 13～17）：獨立虛擬群組沙盒測試（1 學生 + 2 教練）
    // ==========================================
    if (hasOverlap_(13, 17)) {
      runPreCleanup_([SANDBOX_GID, SANDBOX_SOLO_GID]);
      try {
      ensureDefaultCourses(SANDBOX_GID);
      upsertUser(SANDBOX_GID, SIM_STU, '沙盒學生', 'student', 'active', true, false);
      upsertUser(SANDBOX_GID, SIM_T1, '沙盒教練1', 'trainer', 'active', true, false);
      upsertUser(SANDBOX_GID, SIM_T2, '沙盒教練2', 'trainer', 'active', true, false);

      // 測試 13：嚴格角色權限邊界攔截（教練不可修改設定、匯入或開放時段）
      runCase(13, '嚴格角色權限邊界攔截', () => {
        const cfgBefore = getScheduleConfig(SANDBOX_GID);

        const denySettings = apiSaveScheduleSettings(SANDBOX_GID, SIM_T1, 7, 18, 2, 1, {}, '2026-12');
        assert(denySettings && denySettings.ok === false, '13. 教練呼叫 apiSaveScheduleSettings 必須回傳 ok: false');

        const denyImport = apiImportScheduleText(SANDBOX_GID, SIM_T1, '2026-12', '📅 12/10（四）\n  • 10:00 🟢', false, true);
        assert(denyImport && denyImport.ok === false, '13. 教練呼叫 apiImportScheduleText 必須回傳 ok: false');

        const denyChanges = apiSaveStudentMonthChanges(
          SANDBOX_GID,
          SIM_T1,
          '2026-12',
          {},
          1,
          [{ date: '2026-12-10', hour: 10, status: 'OPEN' }],
          false,
          true
        );
        assert(denyChanges && denyChanges.ok === false, '13. 教練呼叫 apiSaveStudentMonthChanges 必須回傳 ok: false');

        invalidateConfigCache(SANDBOX_GID);
        const cfgAfter = getScheduleConfig(SANDBOX_GID);
        assert(
          cfgAfter.startHour === cfgBefore.startHour &&
          cfgAfter.endHour === cfgBefore.endHour &&
          cfgAfter.defaultWeeklyMax === cfgBefore.defaultWeeklyMax &&
          cfgAfter.dailyMax === cfgBefore.dailyMax,
          '13. 被攔截後試算表設定不可被修改'
        );
        assert(getScheduleRowsByMonth(SANDBOX_GID, '2026-12').numRows === 0, '13. 被攔截後不可寫入任何排課列');
      });

      // 測試 14：雙教練搶課衝突與防重複列
      runCase(14, '雙教練搶課衝突與防重複列', () => {
        const openRes = apiSaveStudentMonthChanges(
          SANDBOX_GID,
          SIM_STU,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-10', hour: 10, status: 'OPEN' }],
          false,
          true
        );
        assert(openRes.ok === true && openRes.slots['2026-12-10_10'].status === 'OPEN', '14. 學生開放空檔應成功');

        const t1Book = apiBookSlot(SANDBOX_GID, SIM_T1, '沙盒教練1', '2026-12', '2026-12-10', 10, true);
        assert(t1Book.ok === true && t1Book.updatedSlots[0].trainerId === SIM_T1, '14. 教練 1 認領應成功');

        const t2Book = apiBookSlot(SANDBOX_GID, SIM_T2, '沙盒教練2', '2026-12', '2026-12-10', 10, true);
        assert(t2Book.ok === false && t2Book.errorCode === 'SLOT_CONFLICT', '14. 教練 2 搶課必須回傳 SLOT_CONFLICT');

        const monthInfo = getScheduleRowsByMonth(SANDBOX_GID, '2026-12');
        const matchedRows = monthInfo.rows.filter(r => formatDateCell(r[2]) === '2026-12-10' && Number(r[3]) === 10);
        assert(matchedRows.length === 1, '14. Schedules 該時段必須僅有 1 列（無重複列）');
        assert(matchedRows[0][4] === 'BOOKED' && matchedRows[0][5] === SIM_T1, '14. 認領人必須維持為 __SIM_T1__');
      });

      // 測試 15：週／日上限攔截與完整快取連動
      runCase(15, '週上限攔截與完整快取連動', () => {
        const setupRes = apiSaveStudentMonthChanges(
          SANDBOX_GID,
          SIM_STU,
          '2026-12',
          { '2026-12-13': 1 },
          2,
          [
            { date: '2026-12-14', hour: 10, status: 'OPEN' },
            { date: '2026-12-15', hour: 10, status: 'OPEN' }
          ],
          false,
          true
        );
        assert(setupRes.ok === true, '15. 設定週上限為 1 堂並開放 2 個時段應成功');

        const warm1 = apiGetMonthData(SANDBOX_GID, SIM_STU, '沙盒學生', '2026-12', false);
        assert(warm1.slots['2026-12-14_10'].status === 'OPEN', '15. 12/14 10:00 應為 OPEN');
        assert(getCachedMonthPayload(SANDBOX_GID, '2026-12') !== null, '15. 查詢後應建立月快取');

        const book1 = apiBookSlot(SANDBOX_GID, SIM_T1, '沙盒教練1', '2026-12', '2026-12-14', 10, true);
        assert(book1.ok === true, '15. 認領第 1 堂應成功');
        assert(getCachedMonthPayload(SANDBOX_GID, '2026-12') === null, '15. 認領後月快取應失效');

        assertThrows(() => {
          apiBookSlot(SANDBOX_GID, SIM_T1, '沙盒教練1', '2026-12', '2026-12-15', 10, true);
        }, '15. 同週已達週上限 1 堂，認領第 2 堂必須攔截');

        const afterBook = apiGetMonthData(SANDBOX_GID, SIM_T1, '沙盒教練1', '2026-12', false);
        assert(afterBook.slots['2026-12-14_10'].status === 'BOOKED', '15. 重新查詢應取得最新 BOOKED 狀態');
        assert(getCachedMonthPayload(SANDBOX_GID, '2026-12') !== null, '15. 重新查詢後應重建月快取');

        const resched = apiCancelOrRescheduleSlot(SANDBOX_GID, SIM_T1, '沙盒教練1', '2026-12', '2026-12-14', 10, '2026-12-15', 10, true);
        assert(resched.ok === true && resched.updatedSlots.length === 2, '15. 改期應成功');
        assert(getCachedMonthPayload(SANDBOX_GID, '2026-12') === null, '15. 改期後月快取應失效');

        const afterResched = apiGetMonthData(SANDBOX_GID, SIM_STU, '沙盒學生', '2026-12', false);
        assert(afterResched.slots['2026-12-14_10'].status === 'OPEN' && afterResched.slots['2026-12-15_10'].status === 'BOOKED', '15. 改期後查詢應反映最新時段');

        const schedId15 = afterResched.slots['2026-12-15_10'].scheduleId;
        markScheduleDeducted(SANDBOX_GID, schedId15, 'TX_SANDBOX_15');
        assert(getCachedMonthPayload(SANDBOX_GID, '2026-12') === null, '15. markScheduleDeducted 後月快取應失效');
        const afterDeduct = apiGetMonthData(SANDBOX_GID, SIM_STU, '沙盒學生', '2026-12', false);
        assert(afterDeduct.slots['2026-12-15_10'].deductedTxId === 'TX_SANDBOX_15', '15. 扣課後查詢應取得最新 deductedTxId');

        const cancelRes = apiCancelOrRescheduleSlot(SANDBOX_GID, SIM_T1, '沙盒教練1', '2026-12', '2026-12-15', 10, null, null, true);
        assert(cancelRes.ok === true && cancelRes.updatedSlots[0].status === 'OPEN', '15. 取消預約應成功');
        assert(getCachedMonthPayload(SANDBOX_GID, '2026-12') === null, '15. 取消後月快取應失效');
        const afterCancel = apiGetMonthData(SANDBOX_GID, SIM_STU, '沙盒學生', '2026-12', false);
        assert(afterCancel.slots['2026-12-15_10'].status === 'OPEN', '15. 取消後查詢應還原為 OPEN');
      });

      // 測試 16 & 17：權限能力分層、快取防污染、單人測試替身與雙鎖防呆
      const scriptProps = PropertiesService.getScriptProperties();
      const origAdminIds = scriptProps.getProperty('ADMIN_USER_IDS');
      const origTestGroupId = scriptProps.getProperty('TEST_GROUP_ID');
      cleanupGroupData(SANDBOX_SOLO_GID);

      try {
        const mergedAdmins = origAdminIds ? (origAdminIds + ',' + SIM_ADMIN) : SIM_ADMIN;
        scriptProps.setProperty('ADMIN_USER_IDS', mergedAdmins);
        scriptProps.setProperty('TEST_GROUP_ID', SANDBOX_SOLO_GID);

        // 測試 16：能力映射（含舊版 3 參數相容）、權限攔截與快取隔離測試
        runCase(16, '能力映射、權限攔截與快取隔離', () => {
          const capStu = resolveUserCapabilities('student', false, false);
          assert(
            capStu.canManageSchedule === true &&
            capStu.canBookSlots === false &&
            capStu.canSetEmoji === false &&
            capStu.canExportSchedule === true &&
            capStu.canManageLedger === true &&
            capStu.canManageMembers === false &&
            capStu.canSyncGroupInfo === false &&
            capStu.canPreviewTrainerView === false &&
            capStu.canUseTestTools === false &&
            capStu.canResetGroupData === false,
            '16. 一般學生 10 個能力開關不符規格'
          );

          const capAdminTest = resolveUserCapabilities('student', true, true);
          assert(
            capAdminTest.canManageMembers === true &&
            capAdminTest.canSyncGroupInfo === true &&
            capAdminTest.canPreviewTrainerView === true &&
            capAdminTest.canUseTestTools === true &&
            capAdminTest.canResetGroupData === true,
            '16. 舊版 3 參數 Admin 呼叫向下相容不符規格'
          );

          const denyEmoji = apiSaveMyEmoji(SANDBOX_GID, SIM_STU, '沙盒學生', '🎯', '2026-12');
          assert(denyEmoji && denyEmoji.ok === false && denyEmoji.errorCode === 'FORBIDDEN', '16. 非 Admin 學生不可呼叫 apiSaveMyEmoji');
          const denyBook = apiBookSlot(SANDBOX_GID, SIM_STU, '沙盒學生', '2026-12', '2026-12-15', 10, true);
          assert(denyBook && denyBook.ok === false && denyBook.errorCode === 'FORBIDDEN', '16. 非 Admin 學生不可呼叫 apiBookSlot');

          upsertUser(SANDBOX_GID, SIM_ADMIN, '沙盒系統管理員', 'student', 'active', true, false);
          invalidateMonthCache(SANDBOX_GID, '2026-12', { includeAdjacent: true });

          const mAdmin = apiGetMonthData(SANDBOX_GID, SIM_ADMIN, '沙盒系統管理員', '2026-12', false);
          assert(mAdmin._cacheHit === false, '16. Admin 首次查詢應建立快取');
          assert(mAdmin.currentUser.isAdmin === true && mAdmin.currentUser.capabilities.canPreviewTrainerView === true, '16. Admin 應取得 canPreviewTrainerView: true');

          const rawSharedCache = getCachedMonthPayload(SANDBOX_GID, '2026-12');
          assert(rawSharedCache !== null && !rawSharedCache.currentUser && !rawSharedCache.isAdmin && !rawSharedCache.isGroupAdmin && !rawSharedCache.capabilities, '16. 共享月快取不可包含 isAdmin、isGroupAdmin 或 capabilities');

          const mStu = apiGetMonthData(SANDBOX_GID, SIM_STU, '沙盒學生', '2026-12', false);
          assert(mStu._cacheHit === true, '16. 一般學生緊接著查詢應命中共享快取');
          assert(mStu.currentUser.isAdmin === false && mStu.currentUser.capabilities.canPreviewTrainerView === false, '16. 命中共享快取時一般學生不可被污染取得 Admin 能力');
        });

        // 測試 17：測試群組虛擬學生替身與雙鎖防呆測試
        runCase(17, '測試群組虛擬替身與雙鎖防呆', () => {
          ensureDefaultCourses(SANDBOX_SOLO_GID);
          upsertUser(SANDBOX_SOLO_GID, SIM_ADMIN, '單人測試Admin', 'student', 'active', true, true);

          const nonAdminInTest = resolveUserCapabilities('student', false, isSystemAdmin(SIM_STU), isTestGroup(SANDBOX_SOLO_GID));
          assert(nonAdminInTest.canUseTestTools === false, '17. 非 Admin 在測試群組 canUseTestTools 必須為 false');
          const denyNonAdminSwitch = switchTestGroupRole(SANDBOX_SOLO_GID, SIM_STU, 'trainer');
          assert(denyNonAdminSwitch && denyNonAdminSwitch.ok === false, '17. 非 Admin 不可觸發測試群組角色切換');

          const adminInProd = resolveUserCapabilities('student', false, isSystemAdmin(SIM_ADMIN), isTestGroup(SANDBOX_GID));
          assert(adminInProd.canUseTestTools === false, '17. Admin 在非測試群組 canUseTestTools 必須為 false');
          const denyProdSwitch = switchTestGroupRole(SANDBOX_GID, SIM_ADMIN, 'trainer');
          assert(denyProdSwitch && denyProdSwitch.ok === false, '17. 正式群組不可觸發測試角色切換與虛擬替身');

          const swTrainer = switchTestGroupRole(SANDBOX_SOLO_GID, SIM_ADMIN, 'trainer');
          assert(swTrainer.ok === true && swTrainer.role === 'trainer' && swTrainer.dummyStudentActivated === true, '17. 單人測試群組切換為教練應自動建立虛擬學生替身');
          assert(getUser(SANDBOX_SOLO_GID, SIM_ADMIN).role === 'trainer', '17. 操作者角色應更新為 trainer');

          const activeStudentAfterTrainer = getGroupStudent(SANDBOX_SOLO_GID);
          assert(activeStudentAfterTrainer !== null && activeStudentAfterTrainer.userId === TEST_DUMMY_STUDENT_ID, '17. 切換教練後 getGroupStudent() 應回傳 __TEST_DUMMY_STUDENT__');
          const soloMonthData = apiGetMonthData(SANDBOX_SOLO_GID, SIM_ADMIN, '單人測試Admin', '2026-12', false);
          assert(soloMonthData.hasStudent === true && soloMonthData.currentUser.role === 'trainer', '17. 開啟 LIFF 時 hasStudent 應為 true 且角色為真實教練');

          const swStudent = switchTestGroupRole(SANDBOX_SOLO_GID, SIM_ADMIN, 'student');
          assert(swStudent.ok === true && swStudent.role === 'student' && swStudent.dummyStudentCleared === true, '17. 還原為學生管理員應成功並停用虛擬替身');
          assert(getUser(SANDBOX_SOLO_GID, SIM_ADMIN).role === 'student', '17. 操作者角色應還原為 student');
          const dummyRow = getUser(SANDBOX_SOLO_GID, TEST_DUMMY_STUDENT_ID);
          assert(dummyRow && dummyRow.status === 'left', '17. 虛擬學生替身應已標記為 left 不再作用');
          const activeStudentRestored = getGroupStudent(SANDBOX_SOLO_GID);
          assert(activeStudentRestored && activeStudentRestored.userId === SIM_ADMIN, '17. 還原後 getGroupStudent() 應回到操作者本人');

          // 驗證 /test 工具列包含「⏱ 效能診斷 (?perf=1)」URI 按鈕，且不影響一般群組入口卡
          const origLiffId = scriptProps.getProperty('LIFF_ID');
          try {
            scriptProps.setProperty('LIFF_ID', 'TEST_LIFF_ID');
            const toolbarWithGroup = buildTestToolbarCard(SANDBOX_SOLO_GID, 'student');
            const footerBtns = (toolbarWithGroup && toolbarWithGroup.contents && toolbarWithGroup.contents.footer && toolbarWithGroup.contents.footer.contents) || [];
            const perfBtn = footerBtns.find(b => b && b.action && b.action.label === '⏱ 效能診斷 (?perf=1)');
            assert(
              perfBtn &&
              perfBtn.action.type === 'uri' &&
              perfBtn.action.uri === `https://liff.line.me/TEST_LIFF_ID?groupId=${encodeURIComponent(SANDBOX_SOLO_GID)}&perf=1`,
              '17. /test 工具列應包含指向 ?groupId=...&perf=1 的效能診斷按鈕'
            );

            const toolbarNoGroup = buildTestToolbarCard('', 'student');
            const noGroupBtns = (toolbarNoGroup && toolbarNoGroup.contents && toolbarNoGroup.contents.footer && toolbarNoGroup.contents.footer.contents) || [];
            const perfBtnNoGroup = noGroupBtns.find(b => b && b.action && b.action.label === '⏱ 效能診斷 (?perf=1)');
            assert(
              perfBtnNoGroup && perfBtnNoGroup.action.uri === 'https://liff.line.me/TEST_LIFF_ID?perf=1',
              '17. 無 groupId 時效能診斷按鈕應退回 https://liff.line.me/{LIFF_ID}?perf=1'
            );

            const normalPortalStr = JSON.stringify(buildGroupPortalCard(SANDBOX_GID));
            assert(normalPortalStr.indexOf('perf=1') === -1, '17. 一般群組入口卡片不可出現 perf=1 診斷按鈕');
          } finally {
            if (origLiffId === null) scriptProps.deleteProperty('LIFF_ID');
            else scriptProps.setProperty('LIFF_ID', origLiffId);
          }
        });
      } finally {
        if (origAdminIds === null) scriptProps.deleteProperty('ADMIN_USER_IDS');
        else scriptProps.setProperty('ADMIN_USER_IDS', origAdminIds);
        if (origTestGroupId === null) scriptProps.deleteProperty('TEST_GROUP_ID');
        else scriptProps.setProperty('TEST_GROUP_ID', origTestGroupId);
        cleanupGroupData(SANDBOX_SOLO_GID);
      }
      } finally {
        runPostCleanup_([SANDBOX_GID, SANDBOX_SOLO_GID]);
      }
    }

    // ==========================================
    // Suite 3（Test 18～24）：群組登記、靜默入列、RBAC、多對多與 Backup
    // ==========================================
    if (hasOverlap_(18, 24)) {
      runPreCleanup_([SANDBOX_REG_GID]);
      try {
      // 測試 18：群組登記流程測試（首次登記成功為 pending + isGroupAdmin，重複登記擋下）
      runCase(18, '群組登記流程與重複擋下', () => {
        assert(isGroupRegistered(SANDBOX_REG_GID) === false, '18. 未登記群組應回傳 false');
        const unregReplies = resolveGroupTextReply(SANDBOX_REG_GID, '管理');
        assert(unregReplies.length === 1 && JSON.stringify(unregReplies[0]).indexOf('register_group') !== -1, '18. 未登記群組輸入關鍵字應回傳登記入口卡');

        const firstReg = registerGroup(SANDBOX_REG_GID, REG_OWNER);
        assert(firstReg.ok === true && firstReg.group && firstReg.group.status === 'active', '18. 首次登記群組應成功');
        assert(isGroupRegistered(SANDBOX_REG_GID) === true, '18. 登記後 isGroupRegistered 應為 true');

        const ownerRow = getUser(SANDBOX_REG_GID, REG_OWNER);
        assert(ownerRow && ownerRow.role === 'pending' && ownerRow.isGroupAdmin === true && ownerRow.status === 'active', '18. 首位登記者應為 role=pending 且 isGroupAdmin=true');

        const dupReg = registerGroup(SANDBOX_REG_GID, REG_MEMBER_1);
        assert(dupReg.ok === false && dupReg.alreadyRegistered === true, '18. 重複登記必須被擋下並回傳 alreadyRegistered: true');
      });

      // 測試 19：靜默入列測試（memberJoined 不發訊息、重複 member_checkin 靜默）
      runCase(19, '靜默入列與重複報到靜默', () => {
        const joinRes = handleMemberJoined(SANDBOX_REG_GID, {
          joined: { members: [{ userId: REG_MEMBER_1 }] }
        });
        assert(joinRes && joinRes.count === 1 && joinRes.silent === true, '19. memberJoined 應靜默建檔且不回覆訊息');
        const joinedUser = getUser(SANDBOX_REG_GID, REG_MEMBER_1);
        assert(joinedUser && joinedUser.role === 'pending' && joinedUser.status === 'active' && joinedUser.isGroupAdmin === false, '19. memberJoined 新成員應為 pending 且非群管');

        const firstCheckin = handleMemberCheckin(SANDBOX_REG_GID, REG_MEMBER_2);
        assert(firstCheckin.ok === true && firstCheckin.alreadyActive === false && firstCheckin.silent === false, '19. 首次成員報到應完成建檔');
        const checkedUser = getUser(SANDBOX_REG_GID, REG_MEMBER_2);
        assert(checkedUser && checkedUser.role === 'pending' && checkedUser.status === 'active', '19. 報到成員應為 pending');

        const secondCheckin = handleMemberCheckin(SANDBOX_REG_GID, REG_MEMBER_2);
        assert(secondCheckin.ok === true && secondCheckin.alreadyActive === true && secondCheckin.silent === true, '19. 已建檔成員重複點擊報到必須靜默忽略');
      });

      // 測試 20：權限能力矩陣測試（6 種組合 × 10 個開關）
      runCase(20, '權限能力矩陣（6 組合 × 10 開關）', () => {
        const cPending = resolveUserCapabilities('pending', false, false, false);
        assert(
          !cPending.canManageSchedule && !cPending.canBookSlots && !cPending.canSetEmoji &&
          !cPending.canExportSchedule && !cPending.canManageLedger && !cPending.canManageMembers &&
          !cPending.canSyncGroupInfo && !cPending.canPreviewTrainerView && !cPending.canUseTestTools &&
          !cPending.canResetGroupData,
          '20. 一般 pending 全部 10 項能力須為 false'
        );

        const cPendingAdmin = resolveUserCapabilities('pending', true, false, false);
        assert(
          !cPendingAdmin.canManageSchedule && !cPendingAdmin.canBookSlots && !cPendingAdmin.canSetEmoji &&
          !cPendingAdmin.canExportSchedule && !cPendingAdmin.canManageLedger &&
          cPendingAdmin.canManageMembers === true && cPendingAdmin.canSyncGroupInfo === true &&
          !cPendingAdmin.canPreviewTrainerView && !cPendingAdmin.canUseTestTools && !cPendingAdmin.canResetGroupData,
          '20. pending + isGroupAdmin 僅可管理成員與同步名稱'
        );

        const cStudent = resolveUserCapabilities('student', false, false, false);
        assert(
          cStudent.canManageSchedule === true && !cStudent.canBookSlots && !cStudent.canSetEmoji &&
          cStudent.canExportSchedule === true && cStudent.canManageLedger === true &&
          !cStudent.canManageMembers && !cStudent.canSyncGroupInfo &&
          !cStudent.canPreviewTrainerView && !cStudent.canUseTestTools && !cStudent.canResetGroupData,
          '20. 一般 student 10 項能力不符規格'
        );

        const cTrainer = resolveUserCapabilities('trainer', false, false, false);
        assert(
          !cTrainer.canManageSchedule && cTrainer.canBookSlots === true && cTrainer.canSetEmoji === true &&
          cTrainer.canExportSchedule === true && !cTrainer.canManageLedger &&
          !cTrainer.canManageMembers && !cTrainer.canSyncGroupInfo &&
          !cTrainer.canPreviewTrainerView && !cTrainer.canUseTestTools && !cTrainer.canResetGroupData,
          '20. 一般 trainer 10 項能力不符規格'
        );

        const cStudentAdmin = resolveUserCapabilities('student', true, false, false);
        assert(
          cStudentAdmin.canManageSchedule === true && !cStudentAdmin.canBookSlots && !cStudentAdmin.canSetEmoji &&
          cStudentAdmin.canExportSchedule === true && cStudentAdmin.canManageLedger === true &&
          cStudentAdmin.canManageMembers === true && cStudentAdmin.canSyncGroupInfo === true &&
          !cStudentAdmin.canPreviewTrainerView && !cStudentAdmin.canUseTestTools && !cStudentAdmin.canResetGroupData,
          '20. student + isGroupAdmin 10 項能力不符規格'
        );

        const cSysAdmin = resolveUserCapabilities('student', false, true, true);
        assert(
          cSysAdmin.canManageSchedule === true && !cSysAdmin.canBookSlots && !cSysAdmin.canSetEmoji &&
          cSysAdmin.canExportSchedule === true && cSysAdmin.canManageLedger === true &&
          cSysAdmin.canManageMembers === true && cSysAdmin.canSyncGroupInfo === true &&
          cSysAdmin.canPreviewTrainerView === true && cSysAdmin.canUseTestTools === true &&
          cSysAdmin.canResetGroupData === true,
          '20. System Admin（測試群組）10 項能力不符規格'
        );

        // 驗證設定子面板與導覽列依 capabilities 嚴格過濾且已全面淘汰 demo_seed 與 style: 'link'
        const stuSettingsJson = JSON.stringify(buildSettingsSubPanel(null, cStudent));
        assert(stuSettingsJson.indexOf('demo_seed') === -1, '20. 設定面板不可殘留 demo_seed 按鈕');
        assert(stuSettingsJson.indexOf('reset_ask') === -1, '20. 非系統管理員不可看到一鍵清空按鈕');
        assert(stuSettingsJson.indexOf('"style":"link"') === -1, '20. 設定面板不可使用 style: link');

        const adminSettingsJson = JSON.stringify(buildSettingsSubPanel(null, cSysAdmin));
        assert(adminSettingsJson.indexOf('demo_seed') === -1, '20. 系統管理員設定面板亦不可殘留 demo_seed');
        assert(adminSettingsJson.indexOf('reset_ask') !== -1, '20. 系統管理員設定面板應顯示一鍵清空按鈕');
        assert(adminSettingsJson.indexOf('"style":"link"') === -1, '20. 系統管理員設定面板不可使用 style: link');

        const trainerNavJson = JSON.stringify(buildSubPanelNav('settings', cTrainer));
        assert(trainerNavJson.indexOf('sub_status') === -1 && trainerNavJson.indexOf('sub_adjust') === -1, '20. 教練導覽列不可顯示堂數與增減按鈕');
        assert(trainerNavJson.indexOf('"style":"link"') === -1, '20. 子面板導覽列不可使用 style: link');

        const pendingNavJson = JSON.stringify(buildSubPanelNav('status', cPending));
        assert(pendingNavJson.indexOf('sub_status') === -1 && pendingNavJson.indexOf('sub_adjust') === -1 && pendingNavJson.indexOf('sub_schedule_overview') === -1 && pendingNavJson.indexOf('sub_settings') === -1, '20. pending 導覽列不可顯示任何課表或帳務按鈕');
      });

      // 測試 21：多學生共存測試（同群可指派 2 位 student 與 2 位 trainer）
      runCase(21, '多對多同群多學生與多教練共存', () => {
        upsertUser(SANDBOX_REG_GID, REG_MEMBER_3, '沙盒成員3', 'pending', 'active', true, false);
        upsertUser(SANDBOX_REG_GID, REG_PENDING, '待指派成員', 'pending', 'active', true, false);

        const batchRes = apiBatchUpdateGroupMembers(SANDBOX_REG_GID, REG_OWNER, [
          { userId: REG_OWNER, role: 'student', isGroupAdmin: true },
          { userId: REG_MEMBER_1, role: 'student', isGroupAdmin: false },
          { userId: REG_MEMBER_2, role: 'trainer', isGroupAdmin: false },
          { userId: REG_MEMBER_3, role: 'trainer', isGroupAdmin: false }
        ]);
        assert(batchRes.ok === true, '21. 群管批次指派多學生與多教練應成功');

        const students = getGroupStudents(SANDBOX_REG_GID);
        const trainers = getActiveGroupUsers(SANDBOX_REG_GID).filter(u => u.role === 'trainer');
        assert(students.length === 2, '21. getGroupStudents 應回傳 2 位學生，不互相覆蓋');
        assert(trainers.length === 2, '21. 同群應共存 2 位教練');
        assert(hasActiveStudent(SANDBOX_REG_GID) === true, '21. hasActiveStudent 應為 true');
      });

      // 測試 22：成員批次更新與最後群管保護測試
      runCase(22, '成員批次更新權限與最後群管保護', () => {
        const denyRead = apiGetGroupMembers(SANDBOX_REG_GID, REG_MEMBER_1);
        assert(denyRead.ok === false && denyRead.errorCode === 'FORBIDDEN', '22. 非群管呼叫 apiGetGroupMembers 須回傳 FORBIDDEN');

        const denyWrite = apiBatchUpdateGroupMembers(SANDBOX_REG_GID, REG_MEMBER_1, [
          { userId: REG_MEMBER_2, role: 'student', isGroupAdmin: false }
        ]);
        assert(denyWrite.ok === false && denyWrite.errorCode === 'FORBIDDEN', '22. 非群管呼叫 apiBatchUpdateGroupMembers 須回傳 FORBIDDEN');

        const lastAdminBlocked = apiBatchUpdateGroupMembers(SANDBOX_REG_GID, REG_OWNER, [
          { userId: REG_OWNER, role: 'student', isGroupAdmin: false }
        ]);
        assert(lastAdminBlocked.ok === false && lastAdminBlocked.errorCode === 'LAST_ADMIN_REQUIRED', '22. 嘗試拔除最後一位群管須回傳 LAST_ADMIN_REQUIRED');

        const promoteAndUpdate = apiBatchUpdateGroupMembers(SANDBOX_REG_GID, REG_OWNER, [
          { userId: REG_MEMBER_1, role: 'student', isGroupAdmin: true }
        ]);
        assert(promoteAndUpdate.ok === true, '22. 正常指派第二位群管應成功');
        const m1Fresh = getUser(SANDBOX_REG_GID, REG_MEMBER_1);
        assert(m1Fresh && m1Fresh.isGroupAdmin === true, '22. Users 表應更新 is_group_admin 為 true');
      });

      // 測試 23：快取防污染測試（共享快取不含 isGroupAdmin／isAdmin／capabilities，pending 不外洩課表）
      runCase(23, '共享快取防污染與 pending 資料隔離', () => {
        // 先建立一筆排課資料並將 REG_MEMBER_1 改回非群管一般學生
        apiBatchUpdateGroupMembers(SANDBOX_REG_GID, REG_OWNER, [
          { userId: REG_MEMBER_1, role: 'student', isGroupAdmin: false }
        ]);
        apiSaveStudentMonthChanges(
          SANDBOX_REG_GID,
          REG_OWNER,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-20', hour: 10, status: 'OPEN' }],
          false,
          true
        );
        invalidateMonthCache(SANDBOX_REG_GID, '2026-12', { includeAdjacent: true });

        const qOwner = apiGetMonthData(SANDBOX_REG_GID, REG_OWNER, '創群學生', '2026-12', false);
        assert(qOwner._cacheHit === false && qOwner.currentUser.isGroupAdmin === true && qOwner.currentUser.capabilities.canManageMembers === true, '23. 群管查詢應回傳 isGroupAdmin: true');

        const rawCache = getCachedMonthPayload(SANDBOX_REG_GID, '2026-12');
        assert(
          rawCache !== null &&
          rawCache.isGroupAdmin === undefined &&
          rawCache.isAdmin === undefined &&
          rawCache.capabilities === undefined &&
          rawCache.currentUser === undefined,
          '23. 共享快取嚴禁包含 isGroupAdmin、isAdmin 或 capabilities'
        );

        const qMember = apiGetMonthData(SANDBOX_REG_GID, REG_MEMBER_1, '一般學生', '2026-12', false);
        assert(qMember._cacheHit === true && qMember.currentUser.isGroupAdmin === false && qMember.currentUser.capabilities.canManageMembers === false, '23. 一般學生命中快取時不可污染取得群管權限');

        const qPending = apiGetMonthData(SANDBOX_REG_GID, REG_PENDING, '待指派成員', '2026-12', false);
        assert(qPending.ok === true && qPending.currentUser.role === 'pending', '23. pending 成員應可取得降級畫面所需基本資訊');
        assert(Object.keys(qPending.slots || {}).length === 0 && Object.keys(qPending.dayNotes || {}).length === 0, '23. pending 成員不可取得敏感課表 slots 與 dayNotes');
      });

      // 測試 24：Backup.js 單元測試（不實際寄信）
      runCase(24, 'Backup.js 格式化、RFC 4180 CSV 與檔名清理', () => {
        const sampleDate = new Date('2026-12-01T00:00:00Z');
        const normalized = normalizeSheetValues_([[sampleDate, null, undefined, '文字', 123]], 'Asia/Taipei');
        assert(normalized.length === 1 && normalized[0][0] === '2026-12-01 08:00:00', '24. normalizeSheetValues_ 應將 Date 轉為固定時區字串');
        assert(normalized[0][1] === '' && normalized[0][2] === '' && normalized[0][3] === '文字' && normalized[0][4] === 123, '24. normalizeSheetValues_ 應正確處理 null/undefined 與基本型別');

        const csv = rowsToCsv_([
          ['欄位A', '含,逗號', '含"雙引號"', '含\n換行'],
          ['純文字', '100', '', 'OK']
        ]);
        const expectedCsv = '欄位A,"含,逗號","含""雙引號""","含\n換行"\r\n純文字,100,,OK';
        assert(csv === expectedCsv, '24. rowsToCsv_ 應符合 RFC 4180 跳脫規格');

        assert(sanitizeBackupFileName_('A/B\\C:D*E?F"G<H>I|J') === 'A_B_C_D_E_F_G_H_I_J', '24. sanitizeBackupFileName_ 應替換所有非法字元');
        assert(sanitizeBackupFileName_('   ') === 'sheet', '24. sanitizeBackupFileName_ 空白輸入應回退為 sheet');
      });
      } finally {
        runPostCleanup_([SANDBOX_REG_GID]);
      }
    }

    // ==========================================
    // Suite 4（Test 25～31）：跨群組個人總課表、雙向嚴格防撞與 Task 08 快取／perf
    // ==========================================
    if (hasOverlap_(25, 31)) {
      runPreCleanup_([SANDBOX_CROSS_G1, SANDBOX_CROSS_G2]);
      try {
      ensureDefaultCourses(SANDBOX_CROSS_G1);
      ensureDefaultCourses(SANDBOX_CROSS_G2);
      upsertUser(SANDBOX_CROSS_G1, CROSS_HYBRID_UID, '跨群混合者', 'student', 'active', true, true);
      upsertUser(SANDBOX_CROSS_G1, CROSS_TR_1, '跨群教練1', 'trainer', 'active', true, false);
      upsertUser(SANDBOX_CROSS_G2, CROSS_STU_B, '跨群學生B', 'student', 'active', true, true);
      upsertUser(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', 'trainer', 'active', true, false);
      upsertUser(SANDBOX_CROSS_G2, CROSS_TR_2, '跨群教練2', 'trainer', 'active', true, false);

      // 測試 25：跨群組個人總課表聚合與舊資料相容測試
      runCase(25, '跨群組個人總課表聚合與舊資料相容', () => {
        // G1：1 筆 student_ids 為空的舊格式 BOOKED 課（12/05 19:00）＋ 1 筆明確帶 student_ids 的 BOOKED 課（12/06 10:00）
        upsertScheduleRow(SANDBOX_CROSS_G1, {
          date: '2026-12-05',
          hour: 19,
          status: 'BOOKED',
          trainerId: CROSS_TR_1,
          trainerName: '跨群教練1',
          studentIds: ''
        });
        upsertScheduleRow(SANDBOX_CROSS_G1, {
          date: '2026-12-06',
          hour: 10,
          status: 'BOOKED',
          trainerId: CROSS_TR_1,
          trainerName: '跨群教練1',
          studentIds: CROSS_HYBRID_UID
        });
        // G2：1 筆該帳號為教練的 BOOKED 課，刻意與 G1 12/05 19:00 撞課
        upsertScheduleRow(SANDBOX_CROSS_G2, {
          date: '2026-12-05',
          hour: 19,
          status: 'BOOKED',
          trainerId: CROSS_HYBRID_UID,
          trainerName: '跨群混合者',
          studentIds: CROSS_STU_B
        });

        const personal = apiGetPersonalSchedule(CROSS_HYBRID_UID, '2026-12');
        assert(personal.ok === true && Array.isArray(personal.items) && personal.items.length === 3, '25. 個人總課表應彙整跨 2 群組共 3 筆課程');
        assert(
          personal.summary.totalBooked === 3 &&
          personal.summary.asStudentCount === 2 &&
          personal.summary.asTrainerCount === 1 &&
          personal.summary.conflictCount === 1,
          '25. 統計數應為 total=3, student=2, trainer=1, conflict=1'
        );
        const conflictItems = personal.items.filter(it => it.hasConflict === true);
        assert(conflictItems.length === 2, '25. 撞課的 2 筆紀錄皆須標記 hasConflict: true');
        assert(personal.conflictSlots.includes('2026-12-05_19'), '25. conflictSlots 應包含 2026-12-05_19');
      });

      // 測試 26：雙向跨群組撞課嚴格禁止測試（教練自撞、改期撞課、學生開課撞課、雙群 OPEN 搶課連帶擋下）
      runCase(26, '雙向跨群組撞課嚴格禁止與學生連帶檢查', () => {
        // 26a. 教練自撞：G2 開放 12/06 10:00（CROSS_HYBRID_UID 在 G1 已有課）-> 教練認領被擋下且維持 OPEN
        const g2Open = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G2,
          CROSS_STU_B,
          '2026-12',
          {},
          2,
          [
            { date: '2026-12-06', hour: 10, status: 'OPEN' },
            { date: '2026-12-07', hour: 10, status: 'OPEN' }
          ],
          false,
          true
        );
        assert(g2Open.ok === true, '26a. G2 學生開放未撞課時段應成功');

        const trainerBlocked = apiBookSlot(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', '2026-12-06', 10, true);
        assert(
          trainerBlocked.ok === false &&
          trainerBlocked.errorCode === 'CROSS_GROUP_CONFLICT' &&
          trainerBlocked.conflictTarget === 'trainer' &&
          Array.isArray(trainerBlocked.conflicts) && trainerBlocked.conflicts.length > 0,
          '26a. 教練自撞必須回傳 CROSS_GROUP_CONFLICT (conflictTarget: trainer)'
        );
        const g2AfterDeny = apiGetMonthData(SANDBOX_CROSS_G2, CROSS_STU_B, '跨群學生B', '2026-12', false);
        assert(g2AfterDeny.slots['2026-12-06_10'].status === 'OPEN', '26a. 被擋下後該時段須維持 OPEN');

        // 26b. 教練改期撞課防繞過：先正常認領 12/07 10:00，再企圖改期至衝突的 12/06 10:00 -> 被擋下
        const normalBook = apiBookSlot(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', '2026-12-07', 10, true);
        assert(normalBook.ok === true, '26b. 未撞課時段 12/07 10:00 認領應成功');
        const reschedBlocked = apiCancelOrRescheduleSlot(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', '2026-12-07', 10, '2026-12-06', 10, true);
        assert(
          reschedBlocked.ok === false &&
          reschedBlocked.errorCode === 'CROSS_GROUP_CONFLICT' &&
          reschedBlocked.conflictTarget === 'trainer',
          '26b. 透過改期移至衝突時段亦必須回傳 CROSS_GROUP_CONFLICT'
        );

        // 26c. 學生開課防撞：將 CROSS_STU_B 也加入 G1 為學生，嘗試於 G1 開放 12/07 10:00（他在 G2 已 BOOKED）-> 被擋下
        upsertUser(SANDBOX_CROSS_G1, CROSS_STU_B, '跨群學生B', 'student', 'active', true, false);
        const stuOpenBlocked = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G1,
          CROSS_STU_B,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-07', hour: 10, status: 'OPEN' }],
          false,
          true
        );
        assert(
          stuOpenBlocked.ok === false &&
          stuOpenBlocked.errorCode === 'CROSS_GROUP_CONFLICT' &&
          stuOpenBlocked.conflictTarget === 'self',
          '26c. 學生開課與他群 BOOKED 重疊必須回傳 CROSS_GROUP_CONFLICT (conflictTarget: self)'
        );

        // 26d. 雙群同時 OPEN 允許，但 G1 先被認領為 BOOKED 後，G2 無課教練認領同時段須因學生撞課被擋下
        const openG1 = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G1,
          CROSS_STU_B,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-08', hour: 15, status: 'OPEN' }],
          false,
          true
        );
        const openG2 = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G2,
          CROSS_STU_B,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-08', hour: 15, status: 'OPEN' }],
          false,
          true
        );
        assert(openG1.ok === true && openG2.ok === true, '26d. 雙群同時開放 OPEN 不視為撞課，皆應成功');

        const g1Booked = apiBookSlot(SANDBOX_CROSS_G1, CROSS_TR_1, '跨群教練1', '2026-12', '2026-12-08', 15, true);
        assert(g1Booked.ok === true, '26d. G1 教練先認領 12/08 15:00 應成功');

        const g2StudentBlocked = apiBookSlot(SANDBOX_CROSS_G2, CROSS_TR_2, '跨群教練2', '2026-12', '2026-12-08', 15, true);
        assert(
          g2StudentBlocked.ok === false &&
          g2StudentBlocked.errorCode === 'CROSS_GROUP_CONFLICT' &&
          g2StudentBlocked.conflictTarget === 'student',
          '26d. 即使 G2 教練本人無課，因該時段學生在 G1 已有課須回傳 CROSS_GROUP_CONFLICT (conflictTarget: student)'
        );
      });

      // 測試 27：myBusySlots 動態注入與快取防污染測試
      runCase(27, 'myBusySlots 動態注入與共享快取防污染', () => {
        invalidateMonthCache(SANDBOX_CROSS_G2, '2026-12', { includeAdjacent: true });
        const qHybrid = apiGetMonthData(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', false);
        assert(qHybrid._cacheHit === false, '27. 首次查詢應建立群組共享快取');
        assert(
          qHybrid.myBusySlots &&
          Array.isArray(qHybrid.myBusySlots['2026-12-06_10']) &&
          qHybrid.myBusySlots['2026-12-06_10'].some(b => b.groupId === SANDBOX_CROSS_G1),
          '27. 回傳的 myBusySlots 應包含他在 G1 的已排時段 2026-12-06_10'
        );

        const rawCacheStr = CacheService.getScriptCache().get(getMonthCacheKey(SANDBOX_CROSS_G2, '2026-12')) || '';
        assert(rawCacheStr.length > 0 && rawCacheStr.indexOf('myBusySlots') === -1, '27. cal_month_* 共享快取字串絕不可包含 myBusySlots');

        const qOtherTrainer = apiGetMonthData(SANDBOX_CROSS_G2, CROSS_TR_2, '跨群教練2', '2026-12', false);
        assert(qOtherTrainer._cacheHit === true, '27. 其他成員查詢同月份應命中共享快取');
        assert(
          qOtherTrainer.myBusySlots && Object.keys(qOtherTrainer.myBusySlots).length === 0,
          '27. 其他成員命中共享快取時不可污染取得前一位使用者的 myBusySlots'
        );
      });

      // 測試 28：Task 08 防線 2 & 4 — liff_tok_* TTL 受 exp 上限約束與請求層級快取清理
      runCase(28, 'Token 快取 TTL 受 exp 限制與請求快取隔離', () => {
        const nowSec = 1700000000;
        assert(computeTokenCacheTtl(nowSec + 600, nowSec) === 300, '28. 剩餘 >305 秒時 TTL 上限應為 300 秒');
        assert(computeTokenCacheTtl(nowSec + 120, nowSec) === 115, '28. 剩餘 120 秒時應扣 5 秒緩衝為 115 秒');
        assert(computeTokenCacheTtl(nowSec + 5, nowSec) === 0, '28. 剩餘 <=5 秒時 TTL 應為 0（不快取）');
        assert(computeTokenCacheTtl(nowSec - 10, nowSec) === 0, '28. 已過期 Token TTL 應為 0');
        assert(computeTokenCacheTtl(0, nowSec) === 0, '28. 缺少 exp 時 TTL 應為 0');

        resetRequestCache(true, false, Date.now());
        assert(isRequestCacheActive() === true && isRequestPerfEnabled() === true, '28. resetRequestCache 應啟動請求層級快取與 perf');
        clearRequestCache();
        assert(isRequestCacheActive() === false && isRequestPerfEnabled() === false, '28. clearRequestCache 必須徹底清空請求快取防熱實例汙染');
      });

      // 測試 29：Task 08 快取建立與失效一致性（users / ugrps / busy / wov）
      runCase(29, 'Users/ugrps/busy/wov 快取建立與寫入失效一致性', () => {
        const cache = CacheService.getScriptCache();
        invalidateGroupCache(SANDBOX_CROSS_G1);
        invalidateGroupCache(SANDBOX_CROSS_G2);
        invalidateUserCache(SANDBOX_CROSS_G2, CROSS_HYBRID_UID);
        invalidateMonthCache(SANDBOX_CROSS_G2, '2026-12', { includeAdjacent: true });

        // 首次查詢建立 users / ugrps / cal_month / busy / wov
        const firstRead = apiGetMonthData(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', false);
        assert(firstRead.ok === true, '29. 首次查詢應成功');
        assert(Boolean(cache.get(`users_${SANDBOX_CROSS_G2}`)), '29. 應建立 users_{groupId} 快取');
        assert(Boolean(cache.get(getUserActiveGroupsCacheKey(CROSS_HYBRID_UID))), '29. 應建立 ugrps_{userId} 快取');
        assert(Boolean(cache.get(getBusyCacheKey(CROSS_HYBRID_UID, '2026-12'))), '29. 應建立 busy_{userId}_{ym} 快取');
        assert(Boolean(cache.get(getWeeklyOverridesCacheKey(SANDBOX_CROSS_G2))), '29. 應建立 wov_{groupId} 快取');

        // 1. 週覆寫寫入後 wov_{groupId} 應立即失效且讀取反映新上限
        const saveWov = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G2,
          CROSS_STU_B,
          '2026-12',
          { '2026-12-06': 4 },
          2,
          [],
          false,
          true
        );
        assert(saveWov.ok === true && saveWov.weeklyLimits['2026-12-06'] === 4, '29. 週覆寫更新後應使 wov 快取失效並立即反映新值 4');

        // 2. 在 G1 新增一筆可排並由 CROSS_HYBRID_UID 認領前，先重建 G2 的 busy 快取；認領 G1 後 G2 應立即看到新的跨群忙碌
        apiGetMonthData(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', false);
        assert(Boolean(cache.get(getBusyCacheKey(CROSS_HYBRID_UID, '2026-12'))), '29. 應存在 CROSS_HYBRID_UID 2026-12 busy 快取');

        const openNewG1 = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G1,
          CROSS_HYBRID_UID,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-10', hour: 16, status: 'OPEN' }],
          false,
          true
        );
        assert(openNewG1.ok === true, '29. G1 開放 12/10 16:00 應成功');
        const bookNewG1 = apiBookSlot(SANDBOX_CROSS_G1, CROSS_TR_1, '跨群教練1', '2026-12', '2026-12-10', 16, true);
        assert(bookNewG1.ok === true, '29. G1 教練認領 12/10 16:00 應成功');
        assert(cache.get(getBusyCacheKey(CROSS_HYBRID_UID, '2026-12')) === null, '29. G1 排課異動後應同步清除群組成員的 busy_{uid}_{ym} 快取');

        const g2AfterBook = apiGetMonthData(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', false);
        assert(
          g2AfterBook.myBusySlots &&
          Array.isArray(g2AfterBook.myBusySlots['2026-12-10_16']) &&
          g2AfterBook.myBusySlots['2026-12-10_16'].some(b => b.groupId === SANDBOX_CROSS_G1),
          '29. busy 快取失效後重讀 G2 應立即顯示 G1 12/10 16:00 忙碌'
        );

        // 3. 成員權限異動應同步清除 ugrps 與 users 快取
        const ugrpsBefore = cache.get(getUserActiveGroupsCacheKey(CROSS_TR_2));
        if (!ugrpsBefore) getUserActiveGroups(CROSS_TR_2);
        assert(Boolean(cache.get(getUserActiveGroupsCacheKey(CROSS_TR_2))), '29. 應先建立 CROSS_TR_2 的 ugrps 快取');
        const memUpd = batchUpdateGroupMembers(SANDBOX_CROSS_G2, [
          { userId: CROSS_TR_2, role: 'trainer', isGroupAdmin: true }
        ]);
        assert(memUpd.ok === true, '29. 批次更新成員權限應成功');
        assert(cache.get(getUserActiveGroupsCacheKey(CROSS_TR_2)) === null, '29. 成員異動後應立即清除 ugrps_{uid} 快取');
        assert(cache.get(`users_${SANDBOX_CROSS_G2}`) === null, '29. 成員異動後應立即清除 users_{groupId} 快取');
      });

      // 測試 30：Task 08 防線 3 — 寫入 API 撞課檢核必穿透快取
      runCase(30, '寫入 API 撞課檢核不依賴快取（防線 3 穿透驗證）', () => {
        const cache = CacheService.getScriptCache();
        // 刻意汙染快取：把 CROSS_HYBRID_UID 與 CROSS_STU_B 的 busy 與 ugrps 寫成空值／單群舊資料
        cache.put(getBusyCacheKey(CROSS_HYBRID_UID, '2026-12'), '{}', 300);
        cache.put(getUserActiveGroupsCacheKey(CROSS_HYBRID_UID), JSON.stringify([
          { groupId: SANDBOX_CROSS_G2, groupName: '汙染假快取', role: 'trainer', isGroupAdmin: false }
        ]), 300);
        cache.put(getBusyCacheKey(CROSS_STU_B, '2026-12'), '{}', 300);
        cache.put(getUserActiveGroupsCacheKey(CROSS_STU_B), JSON.stringify([
          { groupId: SANDBOX_CROSS_G1, groupName: '汙染假快取', role: 'student', isGroupAdmin: false }
        ]), 300);

        // 即使快取被刻意塞空，教練於 G2 認領與 G1 撞課的 12/06 10:00 仍必須直讀最新表並攔截
        const blockedBook = apiBookSlot(SANDBOX_CROSS_G2, CROSS_HYBRID_UID, '跨群混合者', '2026-12', '2026-12-06', 10, true);
        assert(
          blockedBook.ok === false &&
          blockedBook.errorCode === 'CROSS_GROUP_CONFLICT' &&
          blockedBook.conflictTarget === 'trainer',
          '30. 即使 busy/ugrps 快取被汙染為空，apiBookSlot 仍必須直讀試算表擋下教練撞課'
        );

        // 即使快取被刻意塞空，學生於 G1 開放與 G2 撞課的 12/07 10:00 仍必須直讀最新表並攔截
        const blockedOpen = apiSaveStudentMonthChanges(
          SANDBOX_CROSS_G1,
          CROSS_STU_B,
          '2026-12',
          {},
          2,
          [{ date: '2026-12-07', hour: 10, status: 'OPEN' }],
          false,
          true
        );
        assert(
          blockedOpen.ok === false &&
          blockedOpen.errorCode === 'CROSS_GROUP_CONFLICT' &&
          blockedOpen.conflictTarget === 'self',
          '30. 即使 busy/ugrps 快取被汙染為空，apiSaveStudentMonthChanges 仍必須直讀試算表擋下學生開課撞課'
        );

        // 清除刻意寫入的汙染快取
        invalidateUserCache(SANDBOX_CROSS_G1, CROSS_HYBRID_UID);
        invalidateUserCache(SANDBOX_CROSS_G2, CROSS_HYBRID_UID);
        invalidateUserCache(SANDBOX_CROSS_G1, CROSS_STU_B);
        invalidateUserCache(SANDBOX_CROSS_G2, CROSS_STU_B);
        invalidateMonthCache(SANDBOX_CROSS_G2, '2026-12', { includeAdjacent: true });
      });

      // 測試 31：Task 08 ?perf=1 零干擾、隱私邊界與熱快取 0 讀表驗證
      runCase(31, 'perf 埋點零干擾、隱私邊界與熱快取 0 讀表', () => {
        const sig = signDeviceCredential(SANDBOX_CROSS_G2, CROSS_HYBRID_UID);

        // 第 1 次請求（未帶 perf）：預熱所有快取，且回應絕不可含 _perf
        const firstOut = handleCalendarApiPost({
          action: 'apiGetMonthData',
          groupId: SANDBOX_CROSS_G2,
          userId: CROSS_HYBRID_UID,
          sig: sig,
          monthStr: '2026-12',
          autoJump: false
        });
        const firstJson = JSON.parse(firstOut.getContent());
        assert(firstJson.ok === true, '31. 未帶 perf 的首次 API 請求應成功');
        assert(!Object.prototype.hasOwnProperty.call(firstJson, '_perf'), '31. 預設未帶 perf 時回應嚴禁包含 _perf');
        assert(isRequestCacheActive() === false, '31. 請求結束後請求層級快取必須已清空');

        // 第 2 次請求（帶 perf: true，熱快取命中）：必須回傳完整 _perf、不含敏感個資、且 sheetReads.length === 0
        const warmOut = handleCalendarApiPost({
          action: 'apiGetMonthData',
          groupId: SANDBOX_CROSS_G2,
          userId: CROSS_HYBRID_UID,
          sig: sig,
          monthStr: '2026-12',
          autoJump: false,
          perf: true
        });
        const warmJson = JSON.parse(warmOut.getContent());
        assert(warmJson.ok === true, '31. 帶 perf: true 的熱快取查詢應成功');
        assert(warmJson._perf && typeof warmJson._perf === 'object', '31. 帶 perf: true 時應回傳 _perf 物件');
        assert(typeof warmJson._perf.coldStart === 'boolean', '31. _perf.coldStart 應為 boolean');
        assert(typeof warmJson._perf.serverTotalMs === 'number', '31. _perf.serverTotalMs 應為 number');
        assert(typeof warmJson._perf.authMs === 'number', '31. _perf.authMs 應為 number');
        assert(Array.isArray(warmJson._perf.sheetReads) && warmJson._perf.sheetReads.length === 0, '31. 熱快取二次查詢 apiGetMonthData 時 sheetReads.length 必須為 0');
        assert(
          warmJson._perf.cacheHits &&
          warmJson._perf.cacheHits.cal_month === 'HIT' &&
          warmJson._perf.cacheHits.busy === 'HIT' &&
          warmJson._perf.cacheHits.ugrps === 'HIT' &&
          warmJson._perf.cacheHits.users === 'HIT',
          '31. 熱快取命中時 cal_month/busy/ugrps/users 皆應標記為 HIT'
        );

        const perfStr = JSON.stringify(warmJson._perf);
        assert(
          perfStr.indexOf(CROSS_HYBRID_UID) === -1 &&
          perfStr.indexOf(SANDBOX_CROSS_G2) === -1 &&
          perfStr.indexOf(SANDBOX_CROSS_G1) === -1 &&
          perfStr.indexOf('跨群混合者') === -1 &&
          perfStr.indexOf(sig) === -1,
          '31. _perf 嚴禁包含 userId、groupId、姓名或簽章等個資'
        );
        assert(isRequestCacheActive() === false && isRequestPerfEnabled() === false, '31. perf 請求結束後必須重置請求快取與埋點上下文');
      });
      } finally {
        runPostCleanup_([SANDBOX_CROSS_G1, SANDBOX_CROSS_G2]);
      }
    }

    // ==========================================
    // Suite 5A / Batch 6（Test 32～35）：Task 09 臨時教練管理與管理者代排／取消指派
    // ==========================================
    if (hasOverlap_(32, 35)) {
      runPreCleanup_([SANDBOX_TEMP_G1, SANDBOX_TEMP_G2]);
      try {
      ensureDefaultCourses(SANDBOX_TEMP_G1);
      ensureDefaultCourses(SANDBOX_TEMP_G2);
      upsertUser(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時測群管學生', 'student', 'active', true, true);
      upsertUser(SANDBOX_TEMP_G1, TEMP_REG_STU, '臨時測一般學生', 'student', 'active', true, false);
      upsertUser(SANDBOX_TEMP_G1, TEMP_REAL_COACH, '真實教練小明', 'trainer', 'active', true, false);
      apiSaveMyEmoji(SANDBOX_TEMP_G1, TEMP_REAL_COACH, '真實教練小明', '🐯', '2026-12');

      upsertUser(SANDBOX_TEMP_G2, TEMP_OTHER_STU, '他群學生', 'student', 'active', true, true);
      upsertUser(SANDBOX_TEMP_G2, TEMP_REAL_COACH, '真實教練小明', 'trainer', 'active', true, false);

      let tempCoachIdA = '';
      let tempCoachIdB = '';

      // 測試 32：createTempCoach 權限攔截、建立虛擬教練、Emoji 防重／預設池與成員隔離
      runCase(32, 'createTempCoach 建立、權限攔截與成員隔離', () => {
        const denyStu = apiCreateTempCoach(SANDBOX_TEMP_G1, TEMP_REG_STU, '未授權教練', '🦁', '2026-12');
        assert(denyStu && denyStu.ok === false && denyStu.errorCode === 'FORBIDDEN', '32. 一般非群管學生呼叫 createTempCoach 必須回傳 FORBIDDEN');
        const denyCoach = apiCreateTempCoach(SANDBOX_TEMP_G1, TEMP_REAL_COACH, '未授權教練', '🦁', '2026-12');
        assert(denyCoach && denyCoach.ok === false && denyCoach.errorCode === 'FORBIDDEN', '32. 一般非群管教練呼叫 createTempCoach 必須回傳 FORBIDDEN');

        // 先建立月快取，再驗證建立臨時教練會清除 cal_month_* 並即時反映新教練
        apiGetMonthData(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時測群管學生', '2026-12', false);
        assert(getCachedMonthPayload(SANDBOX_TEMP_G1, '2026-12') !== null, '32. 應先建立 2026-12 月快取');

        const dupEmoji = apiCreateTempCoach(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '重複符號教練', '🐯', '2026-12');
        assert(dupEmoji && dupEmoji.ok === false && dupEmoji.errorCode === 'EMOJI_CONFLICT', '32. 使用已被佔用的 Emoji 應回傳 EMOJI_CONFLICT');

        const createdA = apiCreateTempCoach(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時重訓阿強', '🦁', '2026-12');
        assert(createdA && createdA.ok === true && createdA.coach && isTempCoachId(createdA.coach.userId), '32. 建立臨時教練應回傳 TEMP_COACH_ 前綴 ID');
        assert(createdA.coach.role === 'trainer' && createdA.coach.isTemp === true && createdA.coach.emoji === '🦁', '32. 臨時教練角色應為 trainer 且具 isTemp: true');
        assert(getCachedMonthPayload(SANDBOX_TEMP_G1, '2026-12') === null, '32. createTempCoach 後應清除 cal_month_* 快取');
        tempCoachIdA = createdA.coach.userId;

        const createdB = apiCreateTempCoach(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時拳擊阿美', '', '2026-12');
        assert(createdB && createdB.ok === true && createdB.coach && Boolean(createdB.coach.emoji), '32. 未填 Emoji 時應自動從預設池挑選可用符號');
        tempCoachIdB = createdB.coach.userId;

        // 確認「👥 成員」列表排除臨時教練，但 apiGetMonthData.trainers 與 apiGetTempCoaches 正確包含
        const membersList = formatGroupMembersList(SANDBOX_TEMP_G1);
        assert(!membersList.some(m => isTempCoachId(m.userId)), '32. formatGroupMembersList 必須排除 TEMP_COACH_');

        const monthAfter = apiGetMonthData(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時測群管學生', '2026-12', false);
        assert(monthAfter.trainers.some(t => t.userId === tempCoachIdA && t.isTemp === true), '32. apiGetMonthData.trainers 應包含臨時教練並標記 isTemp: true');

        const tempListRes = apiGetTempCoaches(SANDBOX_TEMP_G1, TEMP_ADMIN_STU);
        assert(tempListRes.ok === true && tempListRes.tempCoaches.length === 2 && tempListRes.realCoaches.length === 1, '32. apiGetTempCoaches 應回傳 2 位臨時與 1 位真實教練');
      });

      // 測試 33：deleteTempCoach 無課表可刪、有課表拒絕刪除與清快取
      runCase(33, 'deleteTempCoach 無課表刪除與有課表防呆', () => {
        const denyDel = apiDeleteTempCoach(SANDBOX_TEMP_G1, TEMP_REG_STU, tempCoachIdB, '2026-12');
        assert(denyDel && denyDel.ok === false && denyDel.errorCode === 'FORBIDDEN', '33. 非管理者呼叫 deleteTempCoach 必須回傳 FORBIDDEN');

        // 刪除無課表的臨時教練 B
        apiGetMonthData(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時測群管學生', '2026-12', false);
        const delOk = apiDeleteTempCoach(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, tempCoachIdB, '2026-12');
        assert(delOk && delOk.ok === true && delOk.deletedCoachId === tempCoachIdB, '33. 無課表臨時教練應可刪除');
        assert(getUser(SANDBOX_TEMP_G1, tempCoachIdB, { bypassCache: true }) === null, '33. 刪除後 Users 表不應再存在該臨時教練');
        assert(getCachedMonthPayload(SANDBOX_TEMP_G1, '2026-12') === null, '33. deleteTempCoach 後應清除 cal_month_* 快取');

        // 幫臨時教練 A 建立一筆排課，驗證刪除被拒
        apiSaveStudentMonthChanges(
          SANDBOX_TEMP_G1,
          TEMP_ADMIN_STU,
          '2026-12',
          { '2026-12-06': 2 },
          1,
          [
            { date: '2026-12-08', hour: 10, status: 'OPEN' },
            { date: '2026-12-08', hour: 11, status: 'OPEN' },
            { date: '2026-12-09', hour: 10, status: 'OPEN' },
            { date: '2026-12-10', hour: 10, status: 'OPEN' },
            { date: '2026-12-11', hour: 10, status: 'OPEN' }
          ],
          false,
          true
        );
        const assignForDel = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-08', 10, tempCoachIdA);
        assert(assignForDel && assignForDel.ok === true, '33. 指派臨時教練 A 至 12/08 10:00 應成功');

        const delBlocked = apiDeleteTempCoach(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, tempCoachIdA, '2026-12');
        assert(delBlocked && delBlocked.ok === false && delBlocked.errorCode === 'TEMP_COACH_HAS_SCHEDULES', '33. 名下仍有課表時必須拒絕刪除並回傳 TEMP_COACH_HAS_SCHEDULES');
        assert(getUser(SANDBOX_TEMP_G1, tempCoachIdA, { bypassCache: true }) !== null, '33. 被拒絕刪除後該臨時教練須完整保留');
      });

      // 測試 34：adminAssignSlot 代排真實／臨時教練、未開放／日週上限／跨群衝堂與權限檢核
      runCase(34, 'adminAssignSlot 代排與上限／跨群衝堂檢核', () => {
        const denyAssign = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_REG_STU, '2026-12', '2026-12-09', 10, tempCoachIdA);
        assert(denyAssign && denyAssign.ok === false && denyAssign.errorCode === 'FORBIDDEN', '34. 非管理者不可呼叫 adminAssignSlot');

        // 不可指派至學生未開放時段
        const notOpenRes = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-08', 19, tempCoachIdA);
        assert(notOpenRes && notOpenRes.ok === false && notOpenRes.errorCode === 'SLOT_CONFLICT', '34. 學生未開放時段必須拒絕指派');

        // 單日上限攔截（12/08 已達 1 堂上限，11:00 必須擋下）
        const dailyLimitRes = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-08', 11, TEMP_REAL_COACH);
        assert(dailyLimitRes && dailyLimitRes.ok === false && dailyLimitRes.errorCode === 'LIMIT_EXCEEDED', '34. 超過單日上限必須回傳 LIMIT_EXCEEDED');

        // 真實教練跨群衝堂攔截：先在 G2 讓真實教練 12/09 10:00 BOOKED
        upsertScheduleRow(SANDBOX_TEMP_G2, {
          date: '2026-12-09',
          hour: 10,
          status: 'BOOKED',
          trainerId: TEMP_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_OTHER_STU
        });
        const crossBlocked = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-09', 10, TEMP_REAL_COACH);
        assert(
          crossBlocked && crossBlocked.ok === false &&
          crossBlocked.errorCode === 'CROSS_GROUP_CONFLICT' &&
          crossBlocked.conflictTarget === 'trainer',
          '34. 真實教練他群同時段有課必須回傳 CROSS_GROUP_CONFLICT'
        );

        // 正常指派真實教練至無衝堂時段 12/10 10:00（同週第 2 堂）
        const cache = CacheService.getScriptCache();
        apiGetMonthData(SANDBOX_TEMP_G1, TEMP_REAL_COACH, '真實教練小明', '2026-12', false);
        const realAssignOk = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-10', 10, TEMP_REAL_COACH);
        assert(realAssignOk && realAssignOk.ok === true && realAssignOk.updatedSlots[0].trainerId === TEMP_REAL_COACH, '34. 指派真實教練至無衝堂時段應成功');
        assert(getCachedMonthPayload(SANDBOX_TEMP_G1, '2026-12') === null, '34. adminAssignSlot 後應清除月快取');
        assert(cache.get(getBusyCacheKey(TEMP_REAL_COACH, '2026-12')) === null, '34. adminAssignSlot 後應清除目標真實教練 busy_* 快取');

        // 每週上限攔截（該週上限 2 堂已滿，12/11 10:00 必須擋下）
        const weeklyLimitRes = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-11', 10, tempCoachIdA);
        assert(weeklyLimitRes && weeklyLimitRes.ok === false && weeklyLimitRes.errorCode === 'LIMIT_EXCEEDED', '34. 超過每週上限必須回傳 LIMIT_EXCEEDED');
      });

      // 測試 35：管理者取消指派（含已扣課防呆與清快取）
      runCase(35, '管理者取消指派退回 OPEN、已扣課防呆與清快取', () => {
        const denyUnassign = apiAdminUnassignSlot(SANDBOX_TEMP_G1, TEMP_REG_STU, '2026-12', '2026-12-08', 10);
        assert(denyUnassign && denyUnassign.ok === false && denyUnassign.errorCode === 'FORBIDDEN', '35. 非管理者呼叫 adminUnassignSlot 必須回傳 FORBIDDEN');

        // 已扣課時段禁止取消指派
        const beforeDeduct = apiGetMonthData(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時測群管學生', '2026-12', false);
        const schedIdReal = beforeDeduct.slots['2026-12-10_10'].scheduleId;
        markScheduleDeducted(SANDBOX_TEMP_G1, schedIdReal, 'TX_TEMP_DEDUCT_35');
        const deductedBlock = apiAdminUnassignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-10', 10);
        assert(deductedBlock && deductedBlock.ok === false && deductedBlock.errorCode === 'SLOT_ALREADY_DEDUCTED', '35. 已扣課時段必須拒絕取消指派');
        clearScheduleDeductedByTx(SANDBOX_TEMP_G1, 'TX_TEMP_DEDUCT_35');

        // 透過 adminAssignSlot(..., '') 取消真實教練指派並檢查快取清除
        const cache = CacheService.getScriptCache();
        apiGetMonthData(SANDBOX_TEMP_G1, TEMP_REAL_COACH, '真實教練小明', '2026-12', false);
        const unassignReal = apiAdminAssignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-10', 10, '');
        assert(unassignReal && unassignReal.ok === true && unassignReal.updatedSlots[0].status === 'OPEN', '35. adminAssignSlot 帶空 targetCoachId 應退回 OPEN');
        assert(getCachedMonthPayload(SANDBOX_TEMP_G1, '2026-12') === null, '35. 取消指派後應清除月快取');
        assert(cache.get(getBusyCacheKey(TEMP_REAL_COACH, '2026-12')) === null, '35. 取消指派後應清除原真實教練 busy_* 快取');

        // 透過 adminUnassignSlot 取消臨時教練指派（退回 OPEN，不可刪除原開放列）
        const unassignTemp = apiAdminUnassignSlot(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '2026-12', '2026-12-08', 10);
        assert(unassignTemp && unassignTemp.ok === true && unassignTemp.updatedSlots[0].status === 'OPEN', '35. adminUnassignSlot 取消臨時教練應退回 OPEN');
        const afterUnassign = apiGetMonthData(SANDBOX_TEMP_G1, TEMP_ADMIN_STU, '臨時測群管學生', '2026-12', false);
        assert(afterUnassign.slots['2026-12-08_10'] && afterUnassign.slots['2026-12-08_10'].status === 'OPEN' && afterUnassign.slots['2026-12-08_10'].trainerId === '', '35. 取消後應保留學生原本的開放時段且清空教練資訊');
      });
      } finally {
        runPostCleanup_([SANDBOX_TEMP_G1, SANDBOX_TEMP_G2]);
      }
    }

    // ==========================================
    // Suite 5B / Batch 7（Test 36～37）：Task 09 按月綁定轉移與 LINE API 防呆（獨立沙盒）
    // ==========================================
    if (hasOverlap_(36, 37)) {
      runPreCleanup_([SANDBOX_TEMP_B_G1, SANDBOX_TEMP_B_G2]);
      try {
      ensureDefaultCourses(SANDBOX_TEMP_B_G1);
      ensureDefaultCourses(SANDBOX_TEMP_B_G2);
      upsertUser(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '臨時測群管學生B', 'student', 'active', true, true);
      upsertUser(SANDBOX_TEMP_B_G1, TEMP_B_REAL_COACH, '真實教練小明', 'trainer', 'active', true, false);
      apiSaveMyEmoji(SANDBOX_TEMP_B_G1, TEMP_B_REAL_COACH, '真實教練小明', '🐯', '2026-12');

      upsertUser(SANDBOX_TEMP_B_G2, TEMP_B_OTHER_STU, '他群學生B', 'student', 'active', true, true);
      upsertUser(SANDBOX_TEMP_B_G2, TEMP_B_REAL_COACH, '真實教練小明', 'trainer', 'active', true, false);

      // 測試 36：bindTempCoach 按月合併轉移（不動過去重疊、攔截今天／未來衝堂、有殘留保留虛擬教練、無殘留才刪除）
      runCase(36, 'bindTempCoach 按月合併轉移、今日未來衝堂攔截與殘留判定', () => {
        const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
        const todayYm = todayStr.slice(0, 7);
        const pastYm = shiftYearMonth(todayYm, -1);
        const futureYm = shiftYearMonth(todayYm, 1);
        const pastDate = `${pastYm}-10`;
        const pastRealDate = `${pastYm}-12`;
        const futureDateA = `${futureYm}-15`;
        const futureDateB = `${futureYm}-16`;
        const futureRealDate = `${futureYm}-18`;

        const createdTemp36 = apiCreateTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '臨時重訓阿強', '🦁', todayYm);
        assert(createdTemp36 && createdTemp36.ok === true && createdTemp36.coach, '36. 建立獨立測試臨時教練應成功');
        const tempCoachId36 = createdTemp36.coach.userId;

        // 1. 準備跨三個月的課表：
        // - pastYm：臨教 10:00（與真實教練他群過去同日重疊，不應擋綁定）＋ 真實教練原有 14:00（應合併保留）
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: pastDate,
          hour: 10,
          status: 'BOOKED',
          trainerId: tempCoachId36,
          trainerName: '臨時重訓阿強',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: pastRealDate,
          hour: 14,
          status: 'BOOKED',
          trainerId: TEMP_B_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G2, {
          date: pastDate,
          hour: 10,
          status: 'BOOKED',
          trainerId: TEMP_B_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_B_OTHER_STU
        });

        // - todayYm（今天）：臨教 18:00（與真實教練他群今天衝堂）＋ 真實教練原有 19:00（應合併保留）
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: todayStr,
          hour: 18,
          status: 'BOOKED',
          trainerId: tempCoachId36,
          trainerName: '臨時重訓阿強',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: todayStr,
          hour: 19,
          status: 'BOOKED',
          trainerId: TEMP_B_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G2, {
          date: todayStr,
          hour: 18,
          status: 'BOOKED',
          trainerId: TEMP_B_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_B_OTHER_STU
        });

        // - futureYm：臨教 2 堂（其中一堂與真實教練他群未來衝堂）＋ 真實教練原有 1 堂（應合併保留）
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: futureDateA,
          hour: 10,
          status: 'BOOKED',
          trainerId: tempCoachId36,
          trainerName: '臨時重訓阿強',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: futureDateB,
          hour: 11,
          status: 'BOOKED',
          trainerId: tempCoachId36,
          trainerName: '臨時重訓阿強',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: futureRealDate,
          hour: 15,
          status: 'BOOKED',
          trainerId: TEMP_B_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_B_ADMIN_STU
        });
        upsertScheduleRow(SANDBOX_TEMP_B_G2, {
          date: futureDateA,
          hour: 10,
          status: 'BOOKED',
          trainerId: TEMP_B_REAL_COACH,
          trainerName: '真實教練小明',
          studentIds: TEMP_B_OTHER_STU
        });

        // 驗證 apiGetTempCoaches(monthStr) 正確回傳當月 monthBookedCount 與全期 bookedCount
        const tempStatPast = apiGetTempCoaches(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, pastYm);
        const coachStatPast = tempStatPast.tempCoaches.find(c => c.userId === tempCoachId36);
        assert(
          tempStatPast.ok === true && tempStatPast.monthStr === pastYm &&
          coachStatPast && coachStatPast.monthBookedCount === 1 && coachStatPast.bookedCount === 4,
          '36. apiGetTempCoaches(pastYm) 應回傳 monthBookedCount=1 與 bookedCount=4'
        );
        const tempStatFuture = apiGetTempCoaches(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, futureYm);
        const coachStatFuture = tempStatFuture.tempCoaches.find(c => c.userId === tempCoachId36);
        assert(
          tempStatFuture.ok === true && coachStatFuture &&
          coachStatFuture.monthBookedCount === 2 && coachStatFuture.bookedCount === 4,
          '36. apiGetTempCoaches(futureYm) 應回傳 monthBookedCount=2 與 bookedCount=4'
        );

        const cache = CacheService.getScriptCache();

        // 2. 情境 A：轉移 pastYm -> 過去日期跨群重疊不擋下綁定；合併保留真實教練原有課表；因尚有他月課表而保留虛擬教練
        apiGetMonthData(SANDBOX_TEMP_B_G1, TEMP_B_REAL_COACH, '真實教練小明', pastYm, false);
        const bindPast = apiBindTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, tempCoachId36, TEMP_B_REAL_COACH, pastYm);
        assert(
          bindPast && bindPast.ok === true &&
          bindPast.monthStr === pastYm &&
          bindPast.transferredCount === 1 &&
          bindPast.remainingCount === 3 &&
          bindPast.deletedTempCoach === false,
          '36. 過去月份跨群重疊不應擋下綁定，且因尚有 3 堂他月課表應回傳 deletedTempCoach=false, remainingCount=3'
        );
        assert(getUser(SANDBOX_TEMP_B_G1, tempCoachId36, { bypassCache: true }) !== null, '36. 尚有他月課表時不可刪除臨時教練');
        assert(getCachedMonthPayload(SANDBOX_TEMP_B_G1, pastYm) === null, '36. 按月轉移後應清除該月 cal_month 快取');
        assert(cache.get(getBusyCacheKey(TEMP_B_REAL_COACH, pastYm)) === null, '36. 按月轉移後應清除真實教練該月 busy_* 快取');

        const pastAfter = apiGetMonthData(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '臨時測群管學生B', pastYm, false);
        assert(
          pastAfter.slots[`${pastDate}_10`] &&
          pastAfter.slots[`${pastDate}_10`].trainerId === TEMP_B_REAL_COACH &&
          pastAfter.slots[`${pastDate}_10`].trainerName === '真實教練小明',
          '36. pastYm 臨時教練課表應成功轉移給真實教練'
        );
        assert(
          pastAfter.slots[`${pastRealDate}_14`] &&
          pastAfter.slots[`${pastRealDate}_14`].trainerId === TEMP_B_REAL_COACH,
          '36. 合併轉移必須完整保留真實教練在 pastYm 原有課表'
        );

        // 3. 情境 B：省略 monthStr（預設台灣當月 todayYm）-> 今天衝堂仍須攔截，解除後合併轉移並保留臨時教練
        const bindTodayConflict = apiBindTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, tempCoachId36, TEMP_B_REAL_COACH);
        assert(
          bindTodayConflict && bindTodayConflict.ok === false &&
          bindTodayConflict.errorCode === 'BIND_CONFLICT' &&
          Array.isArray(bindTodayConflict.conflicts) && bindTodayConflict.conflicts.length === 1 &&
          bindTodayConflict.conflicts[0].date === todayStr && bindTodayConflict.conflicts[0].hour === 18,
          '36. 未傳 monthStr 應預設當月並攔截今天同時段跨群衝堂'
        );
        replaceMonthScheduleRows(SANDBOX_TEMP_B_G2, todayYm, []);
        const bindTodayOk = apiBindTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, tempCoachId36, TEMP_B_REAL_COACH);
        assert(
          bindTodayOk && bindTodayOk.ok === true &&
          bindTodayOk.monthStr === todayYm &&
          bindTodayOk.transferredCount === 1 &&
          bindTodayOk.remainingCount === 2 &&
          bindTodayOk.deletedTempCoach === false,
          '36. 解除今天衝堂後應成功轉移當月 1 堂並因 futureYm 尚有 2 堂保留臨時教練'
        );
        const todayAfter = apiGetMonthData(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '臨時測群管學生B', todayYm, false);
        assert(
          todayAfter.slots[`${todayStr}_18`].trainerId === TEMP_B_REAL_COACH &&
          todayAfter.slots[`${todayStr}_19`].trainerId === TEMP_B_REAL_COACH,
          '36. 當月轉移後新轉移課表與真實教練原有課表皆應保留'
        );

        // 4. 情境 C：轉移 futureYm 時遇未來跨群衝堂 -> 整批中斷、0 寫入、保留臨時教練
        const bindFutureConflict = apiBindTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, tempCoachId36, TEMP_B_REAL_COACH, futureYm);
        assert(
          bindFutureConflict && bindFutureConflict.ok === false &&
          bindFutureConflict.errorCode === 'BIND_CONFLICT' &&
          Array.isArray(bindFutureConflict.conflicts) && bindFutureConflict.conflicts.length === 1 &&
          bindFutureConflict.conflicts[0].date === futureDateA && bindFutureConflict.conflicts[0].hour === 10,
          '36. 未來月份跨群衝堂必須整批中斷並回傳 BIND_CONFLICT'
        );
        assert(getUser(SANDBOX_TEMP_B_G1, tempCoachId36, { bypassCache: true }) !== null, '36. 綁定中斷後臨時教練不可被刪除');
        const futureUnchanged = apiGetMonthData(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '臨時測群管學生B', futureYm, false);
        assert(futureUnchanged.slots[`${futureDateB}_11`].trainerId === tempCoachId36, '36. 綁定中斷時同月其他時段不可產生部分轉移');

        // 5. 情境 D：移除未來他群衝堂後轉移 futureYm -> 最後 2 堂轉空，remainingCount=0, deletedTempCoach=true，自動刪除虛擬教練並清快取
        replaceMonthScheduleRows(SANDBOX_TEMP_B_G2, futureYm, []);
        apiGetMonthData(SANDBOX_TEMP_B_G1, TEMP_B_REAL_COACH, '真實教練小明', futureYm, false);
        getActiveGroupUsers(SANDBOX_TEMP_B_G1);

        const bindFutureOk = apiBindTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, tempCoachId36, TEMP_B_REAL_COACH, futureYm);
        assert(
          bindFutureOk && bindFutureOk.ok === true &&
          bindFutureOk.monthStr === futureYm &&
          bindFutureOk.transferredCount === 2 &&
          bindFutureOk.remainingCount === 0 &&
          bindFutureOk.deletedTempCoach === true,
          '36. 最後殘留月份轉空後應回傳 transferredCount=2, remainingCount=0, deletedTempCoach=true'
        );
        assert(getUser(SANDBOX_TEMP_B_G1, tempCoachId36, { bypassCache: true }) === null, '36. 無剩餘課表後臨時教練應自 Users 表自動刪除');
        assert(getCachedMonthPayload(SANDBOX_TEMP_B_G1, futureYm) === null, '36. 刪除虛擬教練後應清除該月 cal_month 快取');
        assert(cache.get(getBusyCacheKey(TEMP_B_REAL_COACH, futureYm)) === null, '36. 轉移完成後應清除真實教練該月 busy_* 快取');
        assert(
          !getActiveGroupUsers(SANDBOX_TEMP_B_G1).some(u => u.userId === tempCoachId36) &&
          getUser(SANDBOX_TEMP_B_G1, tempCoachId36) === null,
          '36. deletedTempCoach=true 時應清除舊 users 快取，快取讀取不可再包含已移除虛擬教練'
        );

        const futureAfter = apiGetMonthData(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '臨時測群管學生B', futureYm, false);
        assert(
          futureAfter.slots[`${futureDateA}_10`].trainerId === TEMP_B_REAL_COACH &&
          futureAfter.slots[`${futureDateB}_11`].trainerId === TEMP_B_REAL_COACH &&
          futureAfter.slots[`${futureRealDate}_15`].trainerId === TEMP_B_REAL_COACH,
          '36. futureYm 全部轉移課表與真實教練原有課表皆應完整合併保留'
        );
      });

      // 測試 37：TEMP_COACH_ LINE API 底層防呆隔離與下游匯出／Flex 卡片相容
      runCase(37, 'TEMP_COACH_ LINE API 防呆與下游匯出相容', () => {
        const fakeTempId = 'TEMP_COACH_999999999_TEST';
        assert(isTempCoachId(fakeTempId) === true && isTempCoachId(TEMP_B_REAL_COACH) === false, '37. isTempCoachId 判斷不符規格');
        assert(fetchGroupMemberName(SANDBOX_TEMP_B_G1, fakeTempId) === '臨時教練', '37. fetchGroupMemberName 遇 TEMP_COACH_ 應安全略過不呼叫 LINE API');
        // pushMessages 遇 TEMP_COACH_ 必須安全略過不拋錯且不發送請求
        pushMessages(fakeTempId, [{ type: 'text', text: 'should be skipped' }]);

        upsertScheduleRow(SANDBOX_TEMP_B_G1, {
          date: '2026-12-08',
          hour: 10,
          status: 'OPEN',
          studentIds: TEMP_B_ADMIN_STU
        });

        const c37 = apiCreateTempCoach(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '匯出驗收臨教', '🦊', '2026-12');
        assert(c37 && c37.ok === true, '37. 建立驗收臨時教練應成功');
        const assign37 = apiAdminAssignSlot(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '2026-12', '2026-12-08', 10, c37.coach.userId);
        assert(assign37 && assign37.ok === true, '37. 指派臨時教練應成功');

        const exp37 = apiGetExportText(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU, '2026-12');
        assert(exp37.ok === true && exp37.exportTextBookedOnly.indexOf('🦊') !== -1 && exp37.exportTextBookedOnly.indexOf('undefined') === -1, '37. 純文字課表匯出應正確顯示臨時教練 Emoji 且無 undefined');

        const carousel37 = buildScheduleOverviewCarousel(SANDBOX_TEMP_B_G1, TEMP_B_ADMIN_STU);
        const carouselJson = JSON.stringify(carousel37);
        assert(carouselJson.indexOf('undefined') === -1, '37. LINE 排課輪播卡片不可包含 undefined');
      });
      } finally {
        runPostCleanup_([SANDBOX_TEMP_B_G1, SANDBOX_TEMP_B_G2]);
      }
    }
  } finally {
    const logCleanStart = Date.now();
    cleanupTestErrorLogs_(Array.from(touchedGroupIds));
    postCleanupMs += (Date.now() - logCleanStart);
    if (typeof clearRequestCache === 'function') {
      clearRequestCache();
    }
    Logger.log('🧹 本次執行之測試沙盒資料已全部自動清除完畢。');
  }

  const total = results.length;
  const expectedTotal = endId - startId + 1;
  const passed = results.filter(r => r.ok).length;
  const failedItems = results.filter(r => !r.ok);
  const failed = failedItems.length;
  const ok = !timedOut && failed === 0 && total === expectedTotal;
  const elapsedMs = Date.now() - startedAt;
  const elapsedSec = (elapsedMs / 1000).toFixed(1);
  const slowestTop3 = results
    .slice()
    .sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0))
    .slice(0, 3);
  const slowestText = slowestTop3
    .map(item => `Test ${item.id}（${item.name}，${item.durationMs}ms）`)
    .join('、');

  const rangeTag = isFullRun ? '' : `（Test ${startId}～${endId}）`;
  const lines = [
    `🧪 後端自動化測試報告${rangeTag}`,
    timedOut
      ? `⏱️ 軟時限中止於 Test ${stoppedBeforeId}：已完成 ${passed}/${total}（預期 ${expectedTotal}，總耗時 ${elapsedSec}s）`
      : (ok
        ? `✅ 結果：${passed}/${total} 全部通過（總耗時 ${elapsedSec}s）`
        : `❌ 結果：${passed}/${total} 通過，${failed} 項失敗（總耗時 ${elapsedSec}s）`)
  ];

  if (ok) {
    if (isFullRun) {
      lines.push('• Test 1～7：核心排課、上限、改期與文字匯入預檢 PASS');
      lines.push('• Test 8～12：帳務沖銷、多群、局部寫入與月度快取失效 PASS');
      lines.push('• Test 13～17：多角色沙盒權限、能力隔離與虛擬替身 PASS');
      lines.push('• Test 18～24：群組登記、靜默入列、RBAC 成員管理、防污染與 Backup PASS');
      lines.push('• Test 25～31：跨群總課表、雙向防撞、Task 08 快取失效與 perf 0 讀表 PASS');
      lines.push('• Test 32～35：Task 09 臨時教練管理與管理者代排／取消指派 PASS');
      lines.push('• Test 36～37：Task 09 按月綁定轉移與 LINE 防呆 PASS');
    } else {
      lines.push(`• 區間 Test ${startId}～${endId} 全數 PASS`);
    }
    if (slowestText) {
      lines.push(`⏱️ 最慢前 3 項：${slowestText}`);
    }
    lines.push('🧹 測試資料已全數自動清除');
    const okLog = `🎉 ALL ${total} SELF-TESTS (${startId}..${endId}) PASSED in ${elapsedMs}ms!`;
    Logger.log(okLog);
    if (typeof console !== 'undefined' && typeof console.log === 'function') {
      console.log(okLog);
    }
  } else {
    if (failedItems.length > 0) {
      lines.push('失敗項目：');
      failedItems.forEach(item => {
        lines.push(`• Test ${item.id}（${item.name}）：${item.error}`);
      });
    }
    if (slowestText) {
      lines.push(`⏱️ 最慢前 3 項：${slowestText}`);
    }
    const failLog = timedOut
      ? `⏱️ SELF-TESTS (${startId}..${endId}) SOFT-TIMEOUT BEFORE TEST ${stoppedBeforeId} (${passed}/${total} done) in ${elapsedMs}ms.`
      : `⚠️ SELF-TESTS (${startId}..${endId}) COMPLETED WITH ${failed} FAILURE(S) in ${elapsedMs}ms.`;
    Logger.log(failLog);
    if (typeof console !== 'undefined' && typeof console.log === 'function') {
      console.log(failLog);
    }
  }

  const summaryText = lines.join('\n');
  Logger.log(summaryText);

  return {
    ok: ok,
    partial: timedOut,
    stoppedBeforeId: stoppedBeforeId,
    preCleanupMs: preCleanupMs,
    postCleanupMs: postCleanupMs,
    softTimeoutMs: softTimeoutMs,
    passed: passed,
    failed: failed,
    total: total,
    expectedTotal: expectedTotal,
    totalAvailable: SELF_TEST_TOTAL_COUNT,
    start: startId,
    end: endId,
    isFullRun: isFullRun,
    elapsedMs: elapsedMs,
    results: results,
    slowestTop3: slowestTop3,
    suites: SELF_TEST_BATCHES.slice(),
    summaryText: summaryText
  };
}

function apiRunSelfTestsBatch(groupId, userId, start, end, softTimeoutMs) {
  const grp = resolveCalendarApiGroup(userId, groupId);
  if (!grp.ok || grp.needSelectGroup) return grp;
  groupId = grp.groupId;

  const rawUser = getUser(groupId, userId);
  const hasActiveMember = Boolean(rawUser && rawUser.status === 'active');
  const role = (rawUser && rawUser.role) ? String(rawUser.role) : 'none';
  const isSysAdmin = isSystemAdmin(userId);
  const isTestGrp = isTestGroup(groupId);
  const caps = resolveUserCapabilities(role, Boolean(rawUser && rawUser.isGroupAdmin), isSysAdmin, isTestGrp);

  if (!hasActiveMember || !caps.canUseTestTools) {
    return {
      ok: false,
      errorCode: 'FORBIDDEN',
      message: '僅限系統管理員於測試群組執行後端自測',
      authDebug: {
        isSysAdmin: Boolean(isSysAdmin),
        isTestGrp: Boolean(isTestGrp),
        hasActiveMember: Boolean(hasActiveMember),
        role: role
      }
    };
  }

  const cache = CacheService.getScriptCache();
  if (cache.get(SELF_TEST_LOCK_KEY)) {
    return {
      ok: false,
      errorCode: 'TEST_BUSY',
      message: '後端自測正在執行中，請稍候再試'
    };
  }

  cache.put(SELF_TEST_LOCK_KEY, '1', SELF_TEST_LOCK_TTL_SEC);
  try {
    const opts = {
      softTimeoutMs: (isFinite(Number(softTimeoutMs)) && Number(softTimeoutMs) > 0)
        ? Number(softTimeoutMs)
        : SELF_TEST_DEFAULT_SOFT_TIMEOUT_MS
    };
    if (start !== undefined && start !== null && start !== '') opts.start = Number(start);
    if (end !== undefined && end !== null && end !== '') opts.end = Number(end);
    return runSelfTests(opts);
  } finally {
    try { cache.remove(SELF_TEST_LOCK_KEY); } catch (e) {}
  }
}
