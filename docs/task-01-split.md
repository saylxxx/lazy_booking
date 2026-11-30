# Task 01：將 `gas/程式碼.js` 拆分為多檔案模組（純重構）

## 1. 任務目標與最高原則
* **目標**：將目前單一檔案 `gas/程式碼.js` 依職責拆分為 7 個獨立 `.js` 檔案，提升後續維護與重構效率。
* **最高原則（零邏輯變動）**：本次為純檔案結構重構，**嚴禁修改任何函式名稱、參數、商業邏輯、資料表欄位或字串內容**。
* **GAS 執行環境特性**：Google Apps Script 中所有 `.js`（上傳後為 `.gs`）檔案共用同一個全域命名空間，**不可使用 `import` / `export` 或 `module.exports`**。
* **保留檔案**：`gas/Calendar.html`、`gas/appsscript.json`、`gas/.clasp.json` 維持不動。

---

## 2. 拆檔對應表（從 `gas/程式碼.js` 搬移）

請在 `gas/` 目錄下建立以下 7 個檔案，並將對應的常數與函式完整搬移過去：

### (1) `gas/Config.js`
* 保留檔案頂部註解 `/** @OnlyCurrentDoc */`
* 常數：`SHEETS`、`DEFAULT_COURSES`
* 函式：`initSheets`

### (2) `gas/Main.js`
* Web 入口：`doGet`、`doPost`、`handleCalendarApiPost`
* 裝置憑證驗證：`getSigningSecret`、`signDeviceCredential`、`resolveVerifiedUserId`

### (3) `gas/LineHandler.js`
* 事件路由與成員管理：`handleEvent`、`handleMemberJoined`、`handleMemberLeft`、`ensureUserRegistered`
* 互動處理：`handlePostback`、`handleTextMessage`
* 扣課與沖銷業務邏輯：`handleDeltaAction`、`handleVoidAction`

### (4) `gas/CalendarApi.js`
* 月曆核心 API：`apiGetMonthData`、`saveUndoSnapshot`、`apiUndoScheduleAction`、`apiSaveMyEmoji`、`apiSaveStudentMonthChanges`、`apiSaveScheduleSettings`、`apiBookSlot`、`apiCancelOrRescheduleSlot`
* 課表純文字匯出與匯入：`generateFormattedMonthText`、`generateFormattedMonthTextFromRows`、`apiImportScheduleText`

### (5) `gas/FlexCards.js`
* 排課輪播與推播：`buildScheduleOverviewCarousel`、`pushCompactTextToGroup`
* LINE Flex Message 卡片：`buildWelcomeCard`、`getTodayPendingSchedules`、`buildHubCard`、`buildTodayDeductPickerCard`、`buildDirectCalendarLinkCard`、`buildStatusSubPanel`、`buildAdjustSubPanel`、`buildSettingsSubPanel`、`buildSubPanelNav`、`buildHistoryCard`

### (6) `gas/SheetRepo.js`
* 排課扣課連動：`getScheduleDeductedTx`、`markScheduleDeducted`、`clearScheduleDeductedByTx`
* 網址與快取：`getWebAppExecUrl`、`buildPersonalCalendarUrl`、`invalidateUserCache`、`invalidateConfigCache`、`invalidateGroupCache`
* 資料庫讀寫：`getActiveGroupUsers`、`getScheduleConfig`、`getWeeklyMax`、`upsertWeeklyMax`、`updateDailyMax`、`cleanupGroupData`、`ensureDefaultCourses`、`getActiveCourses`、`getPoolCourseName`、`getBalances`、`findRecentConsume`、`appendLedgerRow`、`getUser`、`getGroupStudent`、`upsertUser`、`markUserLeft`
* LINE Messaging API 呼叫：`getLineToken`、`fetchGroupMemberName`、`replyMessages`、`pushMessages`
* 日期與通用工具：`parseYmd`、`addDaysStr`、`getSundayStr`、`getWeekDateList`、`getMonthDateList`、`formatDateCell`、`formatShortDate`、`padHour`、`parseQueryString`、`generateTxId`、`generateSchedId`、`logError`

### (7) `gas/Tests.js`
* 自動化測試腳本：`runSelfTests`

---

## 3. 清理與驗證步驟
1. 確認 `gas/程式碼.js` 中的所有常數與函式皆已搬移至上述 7 個檔案，且無重複定義後，**刪除 `gas/程式碼.js`**。
2. 確認所有新建檔案均使用 **LF 換行**且不含 `import` / `export` 語法。
3. 切換至 `gas/` 目錄執行推送與原地部署：
   ```powershell
   clasp push
   clasp deploy -i "AKfycbw4y5_ZUWTYtghyreFhTnZAhU5NJgBNxJ1LQSyksSI7Fnvm4ybRVe6wR3y-4ibe1XXN8w" -d "refactor: split monolithic GAS into modules"