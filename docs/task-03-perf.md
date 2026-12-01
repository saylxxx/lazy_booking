# Task 03：後端局部讀寫與前端樂觀更新效能優化規格（修訂版）

## 1. 任務目標與現存效能瓶頸

在 Task 02 完成前後端分離後，前端載入速度已大幅提升，但使用者在執行**點擊預約、取消預約、復原（Undo）或批次儲存月曆變更**時，仍需等待 GAS 後端完成「全表讀取 → 全表覆寫 → 重新組裝整月課表文字 → 前端再次拉取整月資料」的完整循環（單次操作耗時約 2～4 秒）。

本階段目標是將高頻率互動操作的體感延遲壓低至 **200ms 以內（瞬時反應）**，並大幅降低 Google Sheets API 的 I/O 負載：
1. **後端局部範圍寫入（Targeted Range Write）**：淘汰整張 `Schedules` 工作表無條件全清全寫的模式，改以「目標單列更新」或「智慧分支批次寫入」。
2. **延遲計算課表匯出文字（Lazy Export Calculation）**：解除「每次 HTTP 寫入回傳都夾帶整月課表純文字」的耦合，僅在切換至「文字匯出分頁」或明確呼叫匯出 API 時才即時組裝回傳（**保留原有 LINE 群組推播通知邏輯**）。
3. **後端月曆資料快取（Cache-Aside 策略）**：針對 `apiGetMonthData` 建立以 `(groupId, yearMonth)` 為維度的短期快取（TTL `60` 秒），並在所有寫入與扣課端點精準失效。
4. **前端樂觀更新（Optimistic UI）**：使用者點擊預約／取消時，前端立即在記憶體更新該時段畫面狀態，背景非同步呼叫 GAS API；僅在後端回傳衝突或失敗時以**單格層級快照**回滾（Rollback）並提示錯誤。

---

## 2. 最高開發鐵律與角色邊界（承襲 `GEMINI.md`）

* **GAS 執行環境限制**：`gas/` 內所有 `.js` 共用全域命名空間，**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**。
* **角色權限邊界（重要提醒）**：沿用現行實作，**`student`（學生）為排課管理員**（可開放時段、改設定、匯入課表、切換教練視角預覽），**`trainer`（教練）為認領預約方**。不可更改現有權限方向。
* **批次陣列操作鐵律**：局部讀寫仍必須使用 `getRange(startRow, 1, numRows, numCols).getValues()` 與 `setValues()` 進行批次操作，**嚴禁在迴圈內逐格讀寫儲存格**。
* **併發鎖定不可省略**：所有修改 `Schedules` 或 `Users` 的寫入操作，仍必須包覆在 `LockService.getScriptLock()`（`tryLock(10000)`）內執行，且列號定位必須在取得鎖之後即時計算，**嚴禁信任快取中的舊列號**。

---

## 3. 後端效能重構規格（`gas/` 模組異動明細）

### 3.1 `gas/SheetRepo.js`（月度快取、局部寫入與扣課連動）

1. **新增月曆查詢快取管理**：
   * `getMonthCacheKey(groupId, yearMonth)`：產生標準快取鍵 `cal_month_${groupId}_${yearMonth}`。
   * `getCachedMonthPayload(groupId, yearMonth)` / `setCachedMonthPayload(groupId, yearMonth, data)`：
     * 使用 `CacheService.getScriptCache()` 存取序列化後的 JSON（TTL 設為 `60` 秒；若超過單一快取 100KB 上限則自動略過寫入，不拋出例外）。
     * **嚴禁快取污染**：寫入快取的物件**不可包含** `currentUser` 或個人 `undoToken`，僅可快取該群組共享的月曆與設定資料。
   * `invalidateMonthCache(groupId, yearMonth, options)`：
     * 清除目標 `yearMonth` 的快取；若 `options.includeAdjacent === true`（或異動日期落在月初 1～6 號、月底 25～31 號，因每週上限 `weeklyMax` 會跨月計算），同步清除前一個月與後一個月的快取。
     * 若為影響全群組的設定異動（如修改 Emoji、每週上限、群組設定），同步清除當月與前後各 1 個月的快取。
2. **扣課與沖銷快取連動**：
   * 在 `markScheduleDeducted` 與 `clearScheduleDeductedByTx` 成功寫入試算表後，主動依受影響的日期呼叫 `invalidateMonthCache(groupId, yearMonth)`，確保從 LINE 1 對 1 私訊扣課或沖銷後，打開月曆能立即看到最新扣課狀態。
3. **新增 `Schedules` 局部列定位與智慧寫入函式**：
   * `getScheduleRowsByMonth(groupId, yearMonth)`：
     * 一次讀取 `Schedules` 資料（`getValues()`），找出屬於目標 `(groupId, yearMonth)` 的所有實體列號（1-based row index）與列資料陣列。
     * 同時回傳區間資訊 `{ rows, rowIndices, isContiguous, startRow, numRows }`。
   * `upsertScheduleRow(groupId, slotRecord)`（單筆預約／取消／改期專用，**必須在 `LockService` 內呼叫**）：
     * 以業務鍵 `(groupId, date, timeSlot)` 即時定位實體列號。
     * 若該列已存在，**僅對該單一列執行 `sheet.getRange(rowIndex, 1, 1, lastCol).setValues([newRow])`**（僅 1 列寫入）。
     * 若該列不存在，使用 `sheet.appendRow(newRow)` 新增一列。
   * `replaceMonthScheduleRows(groupId, yearMonth, newMonthRows)`（批次儲存整月變更專用，**必須在 `LockService` 內呼叫**）：
     * **智慧分支策略（避免離散 `deleteRow` 效能災難）**：
       * 若 `isContiguous === true`（目標月份在表中為完全連續區間）：直接原位覆寫等長區塊，僅對多出或不足的差額列執行一次 `deleteRows` 或 `insertRowsAfter`。
       * 若 `isContiguous === false`（因零星預約導致該月份列號散落於表中）：**嚴禁在迴圈內多次呼叫 `deleteRow()`**，改為在記憶體中保留其他群組與其他月份的列、替換目標月份資料後，以**單次批次 `setValues()`** 覆寫有效區間並清除尾部多餘空白列。

### 3.2 `gas/CalendarApi.js`（延遲匯出、精簡回傳與完整快取失效）

1. **導入快取與輕量回傳模式**：
   * `apiGetMonthData(payload)`：
     * 取得 `verifiedUserId` 與 `groupId` 後，優先讀取 `getCachedMonthPayload(groupId, yearMonth)`。
     * 若命中快取，直接補上當前使用者的個人狀態（`currentUser` 與個人 `undoToken`）後回傳。
     * 若未命中，組裝群組共享資料並寫入快取，再補上個人狀態回傳（**預設不再於 HTTP 回傳中夾帶 `exportText` 大字串**，將 `includeExportText` 設為可選參數，預設 `false`）。
2. **新增按需文字匯出端點 `apiGetExportText(payload)`**：
   * 驗證 `verifiedUserId` 與 `groupId` 後，即時組裝當月課表純文字並回傳 `{ ok: true, exportText }`。
   * **保留推播通知**：移除 `apiBookSlot`、`apiCancelOrRescheduleSlot`、`apiSaveStudentMonthChanges` 與 `apiUndoScheduleAction` 的 **HTTP 回傳 `exportText` 欄位**，但**不可刪除**原本用於 LINE 群組推播通知（如 `pushCompactTextToGroup`）所需的組裝邏輯。
3. **精簡寫入 API 回傳結構（Delta Response 陣列化）**：
   * `apiBookSlot` 與 `apiCancelOrRescheduleSlot` 在寫入完成後，回傳陣列格式的異動結果（支援「改期」同時異動舊時段與新時段）：
     ```javascript
     {
       ok: true,
       updatedSlots: [updatedSlotObj1, updatedSlotObj2], // 單筆預約為 1 筆，改期為 2 筆
       affectedMonths: ["2026-12"],                      // 跨月改期時會包含 2 個月份
       undoToken: newUndoToken,
       serverTimestamp: Date.now()
     }
     ```
   * `apiUndoScheduleAction`（可能一次復原整批時段）與 `apiSaveStudentMonthChanges` 維持回傳 `{ ok: true, requireRefresh: true, affectedMonths: [...] }` 或輕量月資料，並確保 `saveUndoSnapshot` 與局部寫入完全相容。
   * 發生搶時段衝突時，回傳 `{ ok: false, errorCode: 'SLOT_CONFLICT', message: '此時段剛剛已被預約，已為您更新最新課表' }`。
4. **強制快取失效清單（不可遺漏）**：
   * 以下所有寫入 API 成功後，皆須呼叫 `invalidateMonthCache`：
     * `apiBookSlot`（依日期判斷是否連帶清相鄰月）
     * `apiCancelOrRescheduleSlot`（跨月改期須同時清兩個月，並依日期判斷相鄰月）
     * `apiUndoScheduleAction`（清除所有受影響月份）
     * `apiSaveStudentMonthChanges`（清除當月及相鄰月）
     * `apiImportScheduleText`（清除當月及相鄰月）
     * `apiSaveScheduleSettings`（清除當月及前後各 1 個月）
     * `apiSaveMyEmoji`（清除當月及前後各 1 個月）

### 3.3 `gas/Main.js`（註冊新 API 路由）

* 在 `handleCalendarApiPost(payload)` 的 `action` 路由分發中，**新增註冊 `apiGetExportText`**，確保前端呼叫 `{ action: 'apiGetExportText', yearMonth }` 時能正確導向 `CalendarApi.js`。

### 3.4 `gas/Tests.js`（擴充效能與局部寫入測試）

保留原有 10 項測試並新增以下 2 項測試（共 12 項）：
* **Test 11（局部列寫入與跨月隔離測試）**：驗證呼叫 `upsertScheduleRow` 與 `replaceMonthScheduleRows`（包含連續與非連續兩種情境）修改「2026-12」資料時，「2026-11」與其他群組的資料內容 100% 保持原樣不被破壞。
* **Test 12（月曆快取命中、隔離與寫入失效測試）**：驗證連續兩次查詢同月份資料時第二次命中快取且不污染 `currentUser`；執行預約異動與 `markScheduleDeducted` 後快取立即失效，下次查詢能取得最新狀態。

---

## 4. 前端樂觀更新規格（`web/app.js` & `web/style.css`）

### 4.1 單格層級快照與安全回滾機制（Slot-Level Snapshot & Rollback）

1. **避免連點互相覆蓋（禁止整月覆寫回滾）**：
   * 使用者點擊單一時段進行「認領預約」或「取消預約」時，**僅針對該單一時段保存操作前快照（`prevSlotSnapshot`）**，不可在失敗時將整份 `state.monthData` 蓋回舊快照（避免連點 A、B 兩格時，A 失敗把已成功的 B 洗掉）。
2. **樂觀預約／取消流程**：
   1. **立即更新記憶體狀態**：修改 `state.monthData` 中對應時段的狀態，並立即呼叫 `renderCalendar()` 重繪畫面（無全螢幕阻塞 Loading 遮罩，改在頂部顯示極簡狀態列「同步中...」）。
   2. **時段層級細粒度鎖定**：僅在「正在同步的那一格時段卡片」加上 `.is-syncing` 樣式與防連點標記（同一格同步中不可重複點擊，但允許繼續瀏覽或操作其他日期）。
   3. **背景送出請求**：呼叫 `callGasApi('apiBookSlot', ...)` 或 `callGasApi('apiCancelOrRescheduleSlot', ...)`。
   4. **成功校準與快取同步**：收到 `{ ok: true, updatedSlots, affectedMonths }` 後，逐筆將 `updatedSlots` 覆蓋本地對應時段、移除 `.is-syncing` 標記，並**同步更新或清除前端 `state.monthCache` 中所有受影響的月份**。
   5. **失敗與衝突精準回滾**：若網路失敗或收到 `SLOT_CONFLICT`，僅將該時段還原為 `prevSlotSnapshot`、重繪畫面、跳出 Toast 錯誤提示，並於背景靜默重新呼叫一次 `apiGetMonthData`（強制略過前端快取）對齊最新狀態。
   6. **改期與 Undo 處理**：若後端回傳 `requireRefresh: true` 或跨月異動，清除前端對應月份快取並背景靜默重拉最新月資料。

### 4.2 延遲載入課表文字匯出（Lazy Load Export Tab）

* 使用者點擊「匯出課表文字」分頁或按鈕時，先顯示「正在產生最新課表文字...」提示，並呼叫 `callGasApi('apiGetExportText', { yearMonth: state.currentYearMonth })`。
* 取得 `exportText` 後填入文字框並啟用「一鍵複製」按鈕。

### 4.3 相鄰月份預載（Adjacent Month Prefetch）

* 當 `apiGetMonthData` 完成當月渲染後，在 `setTimeout(..., 1800)`（1.8 秒後）檢查目前**沒有任何寫入請求正在進行中（`activeWrites === 0`）**，再於背景靜默預載下個月的 `apiGetMonthData` 並存入 `state.monthCache[nextYearMonth]`。
* 使用者點擊「下個月」箭頭時，優先從 `state.monthCache` 瞬間渲染，同時在背景靜默向後端確認是否有新變更（Stale-While-Revalidate）。
* **前端快取失效鐵律**：任何寫入操作（預約、取消、改期、Undo、批次儲存、匯入、改設定、改 Emoji）完成後，必須同步清除 `state.monthCache` 內受影響的月份，確保切月再切回時絕不顯示舊資料。

---

## 5. 執行與驗收標準（給 AI Agent 的施工檢查表）

1. **程式碼實作**：
   * 依第 3 節更新 `gas/SheetRepo.js`、`gas/CalendarApi.js`、`gas/Main.js` 與 `gas/Tests.js`（確保無 `import` / `export` 語法，且所有寫入保有 `LockService`）。
   * 依第 4 節更新 `web/app.js` 與 `web/style.css`（加入 `.is-syncing` 同步中微互動樣式與回滾 Toast 提示）。
2. **本地靜態檢查**：
   * 確認 `gas/*.js` 無非法模組語法，無硬編碼機密，且 `student` 為排課管理員的權限方向未被改動。
3. **部署與雲端測試**：
   * 切換至 `gas/` 執行 `clasp push` 並使用固定部署 ID 原地更新：
     ```powershell
     clasp deploy -i "<DEPLOYMENT_ID>" -d "perf: implement targeted sheet writes, month cache, and optimistic UI"
     ```
   * 於 GAS 編輯器執行 `runSelfTests()`，確認 **12 項測試全數通過**。
4. **實機體感驗收**：
   * 推送 `web/` 至 GitHub Pages 後，於 LINE LIFF 開啟月曆點擊預約／取消，確認畫面在 **0.2 秒內即時切換狀態**；連續點擊兩個不同時段、切換「下個月」再切回、以及點擊「匯出文字」功能皆正常運作且與試算表資料完全一致。