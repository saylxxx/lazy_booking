# Task 05：權限能力分層（Capabilities）、測試替身修正與自動化測試規格

## 1. 任務目標與設計原則

為了讓系統日後能安全開放給其他一般學生與教練使用，同時保留開發者的除錯與單帳號測試便利性，本階段將「群組內業務角色（`Users.role`）」與「系統維運特權（`isAdmin`）」徹底解耦，並導入集中式能力旗標（`capabilities`）：

1. **零資料表遷移**：`Users` 工作表的 `role` 欄位維持純粹的二元業務角色（`student` 與 `trainer`），不新增第三種角色字串，確保既有 `getGroupStudent()` 邏輯穩定運作。
2. **集中式能力映射（Single Source of Truth）**：由後端 `resolveUserCapabilities()` 統一產出 8 個扁平開關，後端 API 強制攔截、前端介面依開關渲染。
3. **修復單人測試群組切換痛點**：在 `TEST_GROUP_ID` 切換為真實教練時，自動維護虛擬學生替身（`__TEST_DUMMY_STUDENT__`），徹底解決單人測試群組出現「尚未設定學生管理員」的問題。
4. **全自動化回歸驗證**：同步擴充 GAS 後端沙盒測試（17 項）與 Playwright 前端 UI 測試（6 項），確保權限隔離、快取防污染與測試替身皆可一鍵自動驗證。

---

## 2. 最高開發鐵律與安全邊界（承襲 `GEMINI.md`）

* **GAS 環境限制**：`gas/` 內所有 `.js` 共用全域命名空間，**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**；所有檔案須為 UTF-8 與 LF 換行。
* **零硬編碼機密**：`ADMIN_USER_IDS` 與 `TEST_GROUP_ID` 僅能存放於 GAS `PropertiesService`（Script Properties），**嚴禁寫死在任何程式碼、測試檔或文件中**。
* **嚴禁快取污染**：`currentUser.isAdmin` 與 `currentUser.capabilities` 屬於個人權限資訊，**嚴禁寫入群組共享月曆快取（`cal_month_*`）**，必須在快取命中或組裝完畢後動態附加。

---

## 3. 環境設定與 8 個能力開關定義

### 3.1 GAS `PropertiesService`（Script Properties）
* `ADMIN_USER_IDS`（**新增**）：開發者／系統管理員的 LINE `userId` 清單，支援以半形逗號 `,` 分隔多組 ID（例如 `Uxxxx1,Uxxxx2`，解析時須自動 `trim()` 並過濾空字串）。
* `TEST_GROUP_ID`（既有）：單人測試群組 ID。

### 3.2 `resolveUserCapabilities(role, isAdmin, isTestGroup)` 映射表
集中定義於 `gas/SheetRepo.js`，回傳以下 8 個布林值開關：

| 開關名稱 | 預設對應規則 | 涵蓋操作範圍 |
| :--- | :--- | :--- |
| `canManageSchedule` | `role === 'student'` | 開放／封鎖時段、調整週／日上限、文字匯入課表 |
| `canBookSlots` | `role === 'trainer'` | 認領空檔、取消或改期預約 |
| `canSetEmoji` | `role === 'trainer'` | 設定個人代表 Emoji（`apiSaveMyEmoji`） |
| `canExportSchedule` | `Boolean(role)`（有效成員皆為 `true`） | 按需呼叫 `apiGetExportText` 匯出純文字課表 |
| `canManageLedger` | `role === 'student'` | 私訊今日扣課、手動增減堂數、沖銷、課程項目設定 |
| `canPreviewTrainerView` | `Boolean(isAdmin)` | 月曆右上角「教練視角預覽」切換按鈕 |
| `canUseTestTools` | `Boolean(isAdmin && isTestGroup)` | `/test` 工具列、一鍵跑全測、角色切換與虛擬替身 |
| `canResetGroupData` | `Boolean(isAdmin)` | 執行 `cleanupGroupData` 等不可逆群組重置操作 |

---

## 4. 後端重構規格（`gas/` 模組異動明細）

### 4.1 `gas/SheetRepo.js`（系統管理員與能力映射層）
1. **新增 `getAdminUserIds()`**：讀取 `PropertiesService.getScriptProperties().getProperty('ADMIN_USER_IDS') || ''`，以逗號拆分為去空白後的非空字串陣列。
2. **新增 `isSystemAdmin(userId)`**：若 `userId` 非空且存在於 `getAdminUserIds()` 陣列中，回傳 `true`，否則回傳 `false`。
3. **新增 `resolveUserCapabilities(role, isAdmin, isTestGroup)`**：依第 3.2 節規則回傳 8 個布林開關物件。

### 4.2 `gas/CalendarApi.js`（能力注入與後端硬性攔截）
1. **`apiGetMonthData(payload)`**：
   * 在取得共享月曆資料（無論是否命中 `CacheService`）後，動態計算：
     ```javascript
     const isAdmin = isSystemAdmin(verifiedUserId);
     const capabilities = resolveUserCapabilities(user.role, isAdmin, isTestGroup(groupId));
     ```
   * 將 `isAdmin` 與 `capabilities` 附加至回傳物件的 `currentUser` 中（**不可存入共享月快取**）。
2. **API 層統一改用 `capabilities` 進行權限驗證**：
   * `apiSaveScheduleSettings`、`apiSaveStudentMonthChanges`、`apiImportScheduleText`：檢查 `capabilities.canManageSchedule`。
   * `apiBookSlot`、`apiCancelOrRescheduleSlot`：檢查 `capabilities.canBookSlots`（若為 Admin 處於預覽模式或原有代操作機制，依現行商業邏輯相容處理，但一般非 Admin 不可越權）。
   * `apiSaveMyEmoji`：檢查 `capabilities.canSetEmoji`。
   * `apiGetExportText`：檢查 `capabilities.canExportSchedule`。

### 4.3 `gas/LineHandler.js`（雙重安全鎖與虛擬學生替身）
1. **私訊帳務與重置保護**：
   * 扣課、手動調堂、沖銷與課程設定操作前，驗證 `capabilities.canManageLedger`。
   * 涉及 `cleanupGroupData` 的重置指令或 Postback，強制驗證 `capabilities.canResetGroupData`。
2. **`/test` 工具列升級為雙重安全鎖**：
   * 觸發 `/test` 文字指令與 `test_run_all`、`test_switch_role` Postback 前，必須呼叫 `resolveUserCapabilities(user.role, isSystemAdmin(userId), isTestGroup(groupId))`，嚴格檢查 **`capabilities.canUseTestTools === true`**；不符者一律靜默忽略。
3. **單人測試群組虛擬學生替身（修復「尚未設定學生管理員」）**：
   * 僅在 `capabilities.canUseTestTools === true` 時生效：
   * **切換為真實教練（`role=trainer`）**：
     1. 將操作者在 `Users` 表的 `role` 更新為 `'trainer'`。
     2. 檢查該測試群組是否已有其他 `status !== 'left'` 且 `role === 'student'` 的成員；若無，自動在 `Users` 表寫入或啟用一列虛擬替身：`{ groupId, userId: '__TEST_DUMMY_STUDENT__', displayName: '測試學生替身', role: 'student', status: 'active' }`。
     3. 立即呼叫 `invalidateUserCache`、`invalidateGroupCache` 與當月／下月 `invalidateMonthCache`，再回覆更新後的 `buildTestToolbarCard`。
   * **還原為學生管理員（`role=student`）**：
     1. **嚴禁被「尚未設定學生管理員」檢查擋下**（確保隨時可無條件還原）。
     2. 將該測試群組中 `userId === '__TEST_DUMMY_STUDENT__'` 的列刪除或標記 `status = 'left'`。
     3. 將操作者的 `role` 改回 `'student'`，並清除上述所有相關快取後回覆更新後的工具卡。

---

## 5. 前端權限去角色化規格（`web/app.js`）

1. **全面改讀 `currentUser.capabilities`**：
   * 保留向後相容防呆（若舊快取或 Mock 未提供 `capabilities`，可 fallback 至安全預設值），但所有 UI 顯示判斷一律以 `capabilities` 為主：
     * 右上角「教練視角預覽」切換按鈕：僅當 `capabilities.canPreviewTrainerView === true` 時渲染（**一般非 Admin 學生登入時隱藏**）。
     * 排課管理入口（開放時段、規則設定、匯入課表）：依 `capabilities.canManageSchedule` 控制。
     * 預約認領與 Emoji 設定：依 `capabilities.canBookSlots`、`capabilities.canSetEmoji` 控制。
     * 文字匯出分頁／按鈕：依 `capabilities.canExportSchedule` 控制。

---

## 6. 自動化測試擴充規格（後端 17 項 + 前端 6 項）

### 6.1 後端沙盒測試（`gas/Tests.js` 新增 Test 16～17，共 17 項）
全程維持於獨立沙盒環境執行，並在 `finally` 自動清空測試資料：
* **Test 16（能力映射、權限攔截與快取隔離測試）**：
  * 驗證 `resolveUserCapabilities` 對「一般學生」、「一般教練」、「Admin 學生（測試群組）」、「Admin 學生（正式群組）」四種組合回傳的 8 個開關完全正確。
  * 驗證同一群組連續由 Admin 與一般學生呼叫 `apiGetMonthData`（命中共享快取）時，Admin 取得 `canPreviewTrainerView: true`，一般學生取得 `canPreviewTrainerView: false`（確認快取零污染）。
* **Test 17（測試群組虛擬替身與雙鎖防呆測試）**：
  * 驗證單人測試群組切換為 `trainer` 時，系統自動建立 `__TEST_DUMMY_STUDENT__`，使 `getGroupStudent()` 不再報錯；切換回 `student` 時自動清除該虛擬替身且不殘留。
  * 驗證非 Admin 使用者在測試群組、或 Admin 在非測試群組，其 `canUseTestTools` 皆為 `false`。

### 6.2 前端 Playwright UI 測試（`tests/e2e-ui.spec.js` 新增 Case 5～6，共 6 項）
更新既有 Case 1～4 的 Mock 資料補上 `capabilities` 欄位，並新增以下 2 個測試案例：
* **Case 5（一般非 Admin 學生介面純淨度測試）**：
  * Mock `currentUser` 為 `role: 'student', isAdmin: false`，`capabilities.canManageSchedule: true, canPreviewTrainerView: false`。
  * 斷言畫面可正常看到排課管理功能，但右上角「教練視角預覽」按鈕的 DOM 數量嚴格為 `0`（或隱藏不可見）。
* **Case 6（Admin 學生視角預覽按鈕顯示測試）**：
  * Mock `currentUser` 為 `role: 'student', isAdmin: true`，`capabilities.canManageSchedule: true, canPreviewTrainerView: true`。
  * 斷言右上角「教練視角預覽」按鈕正常顯示且可點擊切換預覽狀態。

---

## 7. 執行與驗收標準（給 AI Agent 的施工檢查表）

1. **程式碼實作**：
   * 依第 4 節更新 `gas/SheetRepo.js`、`gas/CalendarApi.js`、`gas/LineHandler.js` 與 `gas/Tests.js`（確保無 `import` / `export` 語法，無硬編碼機密）。
   * 依第 5 節更新 `web/app.js` 改讀 `currentUser.capabilities`。
   * 依第 6.2 節更新 `tests/e2e-ui.spec.js`（共 6 項 UI 測試）。
2. **本機靜態與 UI 自動化測試**：
   * 執行 `node --check` 確認所有 `.js` 語法正確。
   * 執行 `npm run test:ui`，確認 **6 passed**（Case 1～6 全綠）。
3. **GAS 部署與環境設定（`clasp` v3 語法）**：
   * 切換至 `gas/` 執行：
     ```powershell
     clasp push
     clasp redeploy "<DEPLOYMENT_ID>" -d "feat: add capability-based permissions, admin separation, and solo test dummy student"
     ```
   * 於 GAS 編輯器「專案設定 → 指令碼屬性」新增 `ADMIN_USER_IDS`（填入你的 LINE `userId`）。
4. **雲端與單帳號實機驗收**：
   * 在單人測試群組輸入 `/test` → 點擊「一鍵跑後端全測」，確認回傳 **17/17 PASSED**。
   * 點擊「切換為真實教練（自動清快取）」，確認不再出現「尚未設定學生管理員」，點開 LIFF 確認為純淨教練介面，再點擊「還原為學生管理員」確認虛擬替身自動清除。