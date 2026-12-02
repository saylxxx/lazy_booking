# Task 07：跨群組個人總課表（My Schedule）與雙向嚴格跨群組撞課防護

## 1. 任務目標與設計原則

在 Task 06 完成多群組真實名稱、多對多 RBAC 與 `Schedules.student_ids` 欄位預留後，本階段正式實作**個人視角的跨群組時間管理**與**雙向嚴格跨群組撞課禁止（Hard Block）**：

1. **單一真相來源（Single Source of Truth）**：不為個別使用者建立獨立工作表，直接以現有 `Schedules`、`Users`、`Groups` 三表做單次批次讀取與記憶體內聚合，確保資料永遠同步且維持 GAS 效能。
2. **LIFF 新增「🌐 我的總課表」分頁**：同一個帳號無論在 A 群是學生、在 B 群是教練，皆可在單一視圖按月瀏覽自己跨所有群組的已排課程（含群組名稱、自身身分、對象與歷史撞課標記），並可一鍵跳轉至對應群組月曆。
3. **雙向嚴格跨群組撞課防護（視覺標示＋後端強制禁止，不提供覆寫）**：
   * **事前視覺標示**：在單一群組月曆中，即時標示操作者在「其他群組」已有 `BOOKED` 課程的時段（`myBusySlots`），避免誤開或誤認領。
   * **學生開課防撞**：學生開放時段（`apiSaveStudentMonthChanges` / `apiImportScheduleText`）時，若自己在其他群組已有 `BOOKED` 課程，後端一律拒絕寫入；**僅比對他群 `BOOKED`**，他群為 `OPEN` 不視為衝突，保留多群組同時開放給教練搶時段的彈性。
   * **教練認領／改期雙重防撞**：教練認領空檔（`apiBookSlot`）或改期（`apiCancelOrRescheduleSlot`）時，後端同步檢查「操作教練自己」與「該時段關聯學生」是否在他群已有 `BOOKED` 課程——任一命中即嚴格拒絕寫入（不接受任何 `forceConflict` 參數繞過）。
4. **極致靜默與零快取污染**：
   * 跨群組查詢與撞課檢測全程於 LIFF 內靜默完成，**0 則 LINE 訊息推送**。
   * 個人忙碌時段（`myBusySlots`）屬於個人隱私與動態資料，**嚴禁寫入群組共享月曆快取（`cal_month_*`）**，必須在組裝回應時動態注入。

---

## 2. 最高開發鐵律與檔案規範（承襲 `GEMINI.md`）

* **GAS 執行環境**：`gas/` 內所有 `.js` 共用全域命名空間，**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**；所有檔案必須為 **UTF-8（無 BOM）** 與 **LF** 換行。
* **8 模組職責邊界**：所有新增函式須歸位至對應模組（資料存取與衝突查詢放 `SheetRepo.js`、排課 API 與回應組裝放 `CalendarApi.js`、路由放 `Main.js`、測試放 `Tests.js`）。
* **零硬編碼機密**：嚴禁在程式碼、測試檔或文件中寫死任何 Token、Secret、Spreadsheet ID 或真實 `userId` / `groupId`。
* **批次讀寫與上鎖**：禁止在迴圈中逐列讀寫儲存格；所有寫入異動須使用 `LockService.getScriptLock()`（`tryLock(10000)`）。

---

## 3. `Schedules.student_ids` 多對多寫入與向下相容規則

### 3.1 寫入規則（`gas/CalendarApi.js`）
* **學生開放時段（`apiSaveStudentMonthChanges` / `apiImportScheduleText`）**：
  * 新增 `OPEN` 或 `BOOKED` 列時，於第 11 欄 `student_ids` 寫入操作學生的 `userId`（既有列更新時保留原本的 `student_ids` 不覆蓋）。
* **教練認領／改期（`apiBookSlot` / `apiCancelOrRescheduleSlot`）**：
  * 認領空檔轉為 `BOOKED` 時，保留原 `OPEN` 列的 `student_ids`；若原列 `student_ids` 為空，保留空字串交由下方相容規則解析。

### 3.2 舊資料向下相容解析規則（`gas/SheetRepo.js`）
判定一筆 `Schedules` 紀錄是否「屬於某位使用者 `userId`」的規則如下：
1. **教練身分命中**：`row.trainerId === userId`（且該使用者在該群組為 `active`）。
2. **學生身分命中**：使用者在該群組為 `active` 且 `role === 'student'`，並符合以下任一條件：
   * `row.studentIds`（以逗號拆分為陣列並去空白）包含 `userId`；**或**
   * `row.studentIds` 為空字串（向下相容 Task 06 之前建立的歷史與既有課表）。

---

## 4. 後端模組異動明細（`gas/`）

### 4.1 `gas/SheetRepo.js`（跨群組聚合與撞課查詢核心）
1. **新增 `parseStudentIds(raw)` / `formatStudentIds(list)`**：
   * 安全解析逗號分隔的 `student_ids` 字串為去重、去空白之陣列，以及反向序列化。
2. **新增 `getUserCrossGroupSchedules(userId, yearMonth, options)`**：
   * 取得使用者所有 `active` 且 `role !== 'pending'` 的群組清單（`getUserActiveGroups(userId)`），建立 `groupMap`（含 `groupName`、`role`、`isGroupAdmin`）。
   * 單次讀取 `Schedules` 工作表（`getValues()`），篩選：
     * `groupId` 存在於 `groupMap`
     * `date` 落在目標 `yearMonth`（個人總課表預設嚴格篩選該 `yearMonth`）
     * `status === 'BOOKED'`（若 `options.includeOpen === true` 則一併納入該使用者所屬之 `OPEN` 時段）
     * 符合第 3.2 節「屬於該使用者」判定規則。
   * 依 `date`、`hour` 升冪排序，並標記每個 `(date, hour)` 在所有 `BOOKED` 紀錄中的出現次數：若同一 `(date, hour)` 有 **≥ 2 筆 `BOOKED`**（例如歷史既存在之重疊），將該時段所有相關紀錄標記 `hasConflict: true`。
   * 回傳結構：
     ```javascript
     {
       yearMonth: '2026-12',
       items: [
         {
           scheduleId, groupId, groupName, date, hour, status,
           myRole,       // 'student' | 'trainer'
           trainerId, trainerName, studentIds,
           hasConflict   // Boolean
         }
       ],
       conflictSlots: ['2026-12-05_19'],
       summary: {
         totalBooked: 12,
         asStudentCount: 8,
         asTrainerCount: 4,
         conflictCount: 1
       }
     }
     ```
3. **新增 `getUserBusySlotsInOtherGroups(userId, excludeGroupId, yearMonth)`**：
   * 複用上述邏輯，回傳使用者在「非 `excludeGroupId`」的其他群組中，於該月份（含前後跨月週）所有 `BOOKED` 時段映射表：
     ```javascript
     {
       "2026-12-05_19": [
         { groupId, groupName, myRole, trainerName }
       ]
     }
     ```
4. **新增 `findCrossGroupConflicts(userId, excludeGroupId, dateStr, hour)`**：
   * 專供寫入前即時檢查使用（在 `LockService` 鎖內呼叫）。
   * 掃描 `Schedules` 表，找出 `userId` 在**其他群組**（`groupId !== excludeGroupId`）於相同 `(dateStr, hour)` 的所有 `BOOKED` 課程。
   * 回傳衝突陣列 `[{ scheduleId, groupId, groupName, myRole, date, hour, trainerName }]`（無衝突則回傳空陣列 `[]`）。

### 4.2 `gas/CalendarApi.js`（個人總課表 API、忙碌時段注入與雙向嚴格撞課阻擋）
1. **新增 `apiGetPersonalSchedule(userId, yearMonth)`**：
   * 驗證 `userId` 有效。
   * 呼叫 `getUserCrossGroupSchedules(userId, targetYm, { includeOpen: false })`。
   * 回傳 `{ ok: true, yearMonth, groups: getUserActiveGroups(userId), ...result }`。
2. **更新 `apiGetMonthData(...)`（動態注入 `myBusySlots`，嚴禁污染共享快取）**：
   * 在共享快取 `cal_month_*` 讀取／組裝完成**之後**，若 `currentUser.role === 'student' || currentUser.role === 'trainer'`，呼叫 `getUserBusySlotsInOtherGroups(userId, groupId, targetMonth)`，動態掛載至回傳物件頂層：`myBusySlots`（`pending` 成員回傳 `{}`）。
3. **更新 `apiSaveStudentMonthChanges(...)` 與 `apiImportScheduleText(...)`（學生開課嚴格防撞）**：
   * 在 `LockService` 鎖內寫入前，針對本次批次中「欲新增或開啟為 `OPEN` / `BOOKED`」的時段（關閉或刪除時段不檢查），逐一呼叫 `findCrossGroupConflicts(userId, groupId, dateStr, hour)`。
   * 只要任一時段與操作學生在**其他群組的 `BOOKED` 課程**重疊：整批拒絕寫入，回傳：
     ```javascript
     {
       ok: false,
       errorCode: 'CROSS_GROUP_CONFLICT',
       conflictTarget: 'self',
       message: '您在同時段於其他群組已有排課，無法開放此時段',
       conflicts: conflicts
     }
     ```
   * **僅比對他群 `BOOKED`**：他群為 `OPEN` 不視為衝突。
4. **更新 `apiBookSlot(...)` 與 `apiCancelOrRescheduleSlot(...)`（教練認領／改期雙重嚴格防撞）**：
   * 在 `LockService` 鎖內、正式寫入 Google Sheets 前，針對教練預約（`apiBookSlot`）或改期至新時段（`apiCancelOrRescheduleSlot` 且 `actionType === 'reschedule'`），依序執行兩道檢查（不接受任何 `forceConflict` 參數繞過）：
     1. **檢查教練自己**：呼叫 `findCrossGroupConflicts(trainerUserId, groupId, targetDate, targetHour)` → 命中即拒絕寫入，回傳 `errorCode: 'CROSS_GROUP_CONFLICT'`、`conflictTarget: 'trainer'`、`message: '您在同時段於其他群組已有排課，無法重複預約'`、`conflicts`。
     2. **檢查該時段關聯學生**：取得該目標時段的 `student_ids`（若為空則取該群組所有 `active` 且 `role === 'student'` 的成員），對每位學生呼叫 `findCrossGroupConflicts(studentId, groupId, targetDate, targetHour)` → 命中即拒絕寫入，回傳 `errorCode: 'CROSS_GROUP_CONFLICT'`、`conflictTarget: 'student'`、`message: '該時段學生於其他群組已有排課，無法預約'`、`conflicts`。
   * 維持「0 則 LINE 訊息推送」原則（不額外發送撞課推播）。

### 4.3 `gas/Main.js`（路由註冊）
* 在 `handleCalendarApiPost` 中：
  * 註冊 `action === 'getPersonalSchedule'` / `'apiGetPersonalSchedule'`：**允許在 `grpRes.status === 'NEED_SELECT'` 時直接執行**（不因尚未選定單一群組而中斷，讓多群組使用者一開就能看個人總課表）。

---

## 5. 前端 LIFF 異動明細（`web/`）

### 5.1 `web/index.html`、`web/style.css`、`web/app.js`
1. **分頁列新增第三頁籤：`🌐 我的總課表`**：
   * 於 `.tabs` 區塊新增 `<button id="tabPersonal" class="tab-btn" onclick="switchTab('personal')">🌐 我的總課表</button>`（對 `student` 與 `trainer` 顯示；`pending` 成員若有其他已啟用群組亦可切換檢視）。
   * 切換至 `personal` 分頁時：
     * 隱藏單一群組專屬的 `studentControls` / `trainerControls` 控制列。
     * 呼叫 `apiGetPersonalSchedule(currentYearMonth)` 載入跨群組資料；切換上月／下月（`shiftMonth`）時自動重新抓取該月個人總課表。
2. **「🌐 我的總課表」畫面設計**：
   * **頂部摘要列**：顯示本月統計徽章（例：`共 12 堂｜🎓 學生 8｜🏋️ 教練 4`；若有歷史撞課額外顯示紅色警示徽章 `⚠️ 撞課 1 處`）。
   * **群組／身分篩選器**（前端即時過濾，不重打 API）：`全部`、`🎓 僅學生`、`🏋️ 僅教練`、`⚠️ 僅看撞課`。
   * **時間軸清單（按日期分組）**：
     * 每張卡片顯示：時間（`19:00`）、群組真實名稱（`📍 週二拳擊群`）、身分標籤（`🎓 學生` 或 `🏋️ 教練`）、教練名稱／符號。
     * 若 `hasConflict === true`：卡片加上醒目紅框與 `⚠️ 撞課` 標籤。
     * 點擊卡片提供 **`➡️ 切換至該群組`** 按鈕，直接切換 `activeGroupId` 並切回月曆視圖定位該月。
   * **空狀態**：本月無跨群組課程時顯示友善提示卡片。
3. **單一群組月曆整合 `myBusySlots` 跨群組阻擋提示**：
   * 在月曆格子／日期詳情抽屜中，若該 `(date, hour)` 存在於 `state.myBusySlots`：
     * 顯示醒目紅橘標示（例：`⛔ 他群有課：<群組名>`）。
     * **學生端**點擊該衝突時段欲開放，或**教練端**點擊該衝突空檔欲認領時，前端直接跳出下方阻擋提示 Modal，不送出寫入（同時後端亦維持硬性攔截作為雙重防線）。
4. **跨群組撞課阻擋提示 Modal（無強制預約按鈕）**：
   * 當前端攔截或後端回傳 `errorCode === 'CROSS_GROUP_CONFLICT'` 時開啟，依 `conflictTarget` 顯示對應標題：
     * `'self'` / `'trainer'`：`⛔ 您在同時段於其他群組已有排課`
     * `'student'`：`⛔ 該時段學生於其他群組已有排課`
   * 清楚列出所有衝突群組與時段（例：`12/05 19:00 — 📍 週五重訓群（🎓 學生）`），說明「系統已禁止跨群組撞課，請先調整原群組課程或改選其他時段」。
   * 底部僅提供 **`↩️ 關閉`** 與 **`🌐 查看我的總課表`** 快捷按鈕，**嚴禁提供「仍要預約」或任何強制覆寫按鈕**。

---

## 6. 全自動化測試演進

### 6.1 GAS 後端沙盒測試（`gas/Tests.js`）
在現有 24 項測試基礎上，新增以下自動化驗證（所有測試資料須於 `finally` 完整清理）：
1. **Test 25：跨群組個人總課表聚合與舊資料相容測試**：
   * 建立兩個測試群組 `G1`（user 為 `student`）與 `G2`（user 為 `trainer`）。
   * 在 `G1` 放入 1 筆 `student_ids` 為空的舊格式 `BOOKED` 課、1 筆明確帶 `student_ids` 的 `BOOKED` 課；在 `G2` 放入 1 筆該 user 為 `trainer` 的 `BOOKED` 課（刻意與 `G1` 某一堂同日同時段）。
   * 驗證 `apiGetPersonalSchedule` 正確回傳 3 筆、統計數 `asStudentCount === 2, asTrainerCount === 1, conflictCount === 1`，且撞課兩筆皆標記 `hasConflict: true`。
2. **Test 26：雙向跨群組撞課嚴格禁止測試（含防繞過與學生連帶檢查）**：
   * **教練自撞與防繞過**：教練在 `G2` 認領與 `G1` 同時段的空檔時，直接回傳 `errorCode: 'CROSS_GROUP_CONFLICT'`（`conflictTarget: 'trainer'`）且資料庫維持 `OPEN`；即使強制傳入 `forceConflict: true` 或透過改期企圖移至衝突時段，同樣被拒。
   * **學生開課防撞**：學生在 `G1` 已有 `BOOKED` 時段時，於 `G2` 呼叫 `apiSaveStudentMonthChanges` 欲開啟同時段 `OPEN` → 回傳 `CROSS_GROUP_CONFLICT`（`conflictTarget: 'self'`）且不寫入。
   * **雙群 OPEN 搶課連帶擋下**：學生在 `G1` 與 `G2` 同時開啟 `OPEN`（允許）→ `G1` 教練先認領成功轉為 `BOOKED` → `G2` 教練再認領同時段時，即使 `G2` 教練本人無課，仍因學生跨群撞課被擋下並回傳 `CROSS_GROUP_CONFLICT`（`conflictTarget: 'student'`）。
3. **Test 27：`myBusySlots` 快取防污染測試**：
   * 驗證 `apiGetMonthData` 回傳的 `myBusySlots` 包含他群課程，但 `CacheService` 內的 `cal_month_*` 共享快取字串中**絕不包含** `myBusySlots`。

### 6.2 Playwright 前端 UI 測試（`tests/e2e-ui.spec.js`）
在現有 10 項測試基礎上新增以下情境（共 13 項）：
1. **Case 11：「🌐 我的總課表」渲染、篩選與撞課標示**：
   * Mock `apiGetPersonalSchedule` 回傳跨 2 群組課程（含 1 組撞課），驗證切換至 `🌐 我的總課表` 分頁後正確顯示摘要統計、群組名、身分標籤與 `⚠️ 撞課` 標記，且點擊「⚠️ 僅看撞課」篩選器能正確過濾。
2. **Case 12：群組月曆顯示他群忙碌提醒（`myBusySlots`）**：
   * Mock `apiGetMonthData` 含 `myBusySlots`，驗證月曆／抽屜中該時段正確顯示他群有課提示。
3. **Case 13：預約撞課嚴格阻擋 Modal 驗證（含 `conflictTarget` 分流）**：
   * 模擬 `apiBookSlot` 回傳 `CROSS_GROUP_CONFLICT`（含 `conflictTarget: 'student'` 與 `'trainer'`），驗證前端跳出對應標題的阻擋提示 Modal 並列出衝突群組，且畫面中**不存在**任何強制預約／覆寫按鈕，點擊「↩️ 關閉」後不會再送出第二次預約請求。

---

## 7. 驗收標準與部署檢查清單

1. **靜態與安全檢查**：
   * `gas/` 全 8 支 `.js` 皆通過 `node --check`，UTF-8（無 BOM）＋ LF，無 `import`/`export`/`require`/`module.exports`，無硬編碼機密或真實 ID。
2. **本機測試通過**：
   * 執行 `npx playwright test` 全數通過（13 passed, 0 failed）。
3. **GAS 推送與部署**：
   * 執行 `clasp push`。
   * 必須使用固定部署 ID 原地更新（嚴禁直接 `clasp deploy`）：
     ```bash
     clasp deploy -i "AKfycbw4y5_ZUWTYtghyreFhTnZAhU5NJgBNxJ1LQSyksSI7Fnvm4ybRVe6wR3y-4ibe1XXN8w" -d "Task 07: cross-group personal schedule and strict bidirectional conflict blocking"
     ```
4. **上線後驗證**：
   * 測試群組執行 `/test` →「一鍵全測」，確認 27 項後端沙盒測試全數通過。
   * 實機於 LIFF 切換至 `🌐 我的總課表`，確認跨群組課程顯示正常，且學生開課與教練認領的跨群組撞課皆被嚴格阻擋、無多餘 LINE 訊息推送。