# Task 04：三層自動化測試與單帳號一鍵驗收架構規格

## 1. 任務目標與設計原則

在 Task 01～03 完成模組化、混合架構（1 對 1 私訊 + LIFF）與效能優化後，本階段目標是建立**「單帳號、一鍵觸發、零人為手誤」**的三層自動化測試架構，讓開發者在正式交付給教練使用前，能於 1 分鐘內完成前後端全情境驗證：

1. **第 1 層：後端沙盒 E2E 測試（`gas/Tests.js`）**：在獨立虛擬群組 `__E2E_SANDBOX__` 模擬「1 學生＋2 教練」，自動驗證權限攔截、雙教練搶課衝突、局部寫入與快取失效，並於 `finally` 自動清空測試資料。
2. **第 2 層：前端 Playwright UI 測試（`tests/e2e-ui.spec.js`）**：以無頭瀏覽器載入 `web/index.html` 並攔截網路請求，驗證教練介面隱藏、樂觀更新、單格回滾防洗版與延遲匯出。
3. **第 3 層：測試群組專屬 `/test` 工具列（`gas/`）**：僅在 GAS 指令碼屬性設定的 `TEST_GROUP_ID` 群組生效，提供 LINE 內一鍵跑後端全測、一鍵切換真實教練／還原學生（並自動清除快取），徹底取代手動修改試算表。

---

## 2. 最高開發鐵律與安全邊界（承襲 `GEMINI.md`）

* **GAS 環境限制**：`gas/` 內所有 `.js` 共用全域命名空間，**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**；檔案須為 UTF-8 與 LF 換行。
* **角色權限邊界**：維持 **`student`（學生）為排課管理員、`trainer`（教練）為認領預約方**。
* **零硬編碼機密與正式群組防呆**：
  * `TEST_GROUP_ID` 僅能存放於 GAS `PropertiesService`（Script Properties），**嚴禁寫死在任何程式碼或文件中**。
  * 任何 `/test` 指令與測試用 Postback，在後端必須嚴格比對 `groupId === getTestGroupId()`（且 `getTestGroupId()` 不為空字串），非測試群組一律靜默忽略。
* **版控乾淨**：同步於 `.gitignore` 排除 Playwright 測試產物（`test-results/`、`playwright-report/`）。

---

## 3. 第 1 層：後端沙盒 E2E 測試規格（`gas/Tests.js`）

### 3.1 結構化回傳格式
修改 `runSelfTests()`，使其除了輸出 `Logger.log` 之外，也回傳結構化摘要物件，供第 3 層 LINE `/test` 工具列直接印出報告：
```javascript
{
  ok: true,          // 是否全數通過
  passed: 15,        // 通過項數
  failed: 0,         // 失敗項數
  total: 15,         // 總項數
  summaryText: "..." // 適合 LINE 文字回覆的精簡報告（含失敗項目名稱與原因）
}
```

### 3.2 擴充多角色沙盒測試（新增 Test 13～15，共 15 項）
在獨立虛擬群組 `__E2E_SANDBOX__` 中建立 3 個虛擬帳號：`__SIM_STUDENT__`（`role: 'student'`）、`__SIM_T1__`（`role: 'trainer'`）、`__SIM_T2__`（`role: 'trainer'`），全程包覆於 `try ... finally { cleanupGroupData('__E2E_SANDBOX__'); }` 確保零資料殘留：

* **Test 13（嚴格角色權限邊界攔截）**：
  * 驗證 `__SIM_T1__`（教練）呼叫 `apiSaveScheduleSettings`、`apiImportScheduleText`、`apiSaveStudentMonthChanges` 時，後端皆回傳 `{ ok: false }` 拒絕執行，且試算表設定不被修改。
* **Test 14（雙教練搶課衝突與防重複列）**：
  * `__SIM_STUDENT__` 開放 1 個空檔後，`__SIM_T1__` 認領成功；緊接著 `__SIM_T2__` 認領同一時段，斷言後端必須回傳 `{ ok: false, errorCode: 'SLOT_CONFLICT' }`，且 `Schedules` 工作表中該時段僅有 1 列（無重複列），認領人維持 `__SIM_T1__`。
* **Test 15（週／日上限攔截與完整快取連動）**：
  * `__SIM_STUDENT__` 設定週上限為 1 堂並開放同週 2 個時段；`__SIM_T1__` 認領第 1 堂成功後，嘗試認領第 2 堂應被週上限攔截。
  * 驗證認領成功、改期、取消、以及呼叫 `markScheduleDeducted` 後，目標月份快取皆正確失效且下次查詢回傳最新狀態。

---

## 4. 第 2 層：前端 Playwright UI 自動化測試規格

### 4.1 專案測試環境建置
1. 在專案根目錄建立 `package.json`（僅包含開發測試依賴 `@playwright/test`，不影響 `gas/` 與 `web/` 部署）：
   * 新增 script：`"test:ui": "playwright test"`。
2. 建立 `playwright.config.js`：
   * 設定 `testDir: './tests'`。
   * 設定 `webServer` 自動啟動輕量靜態伺服器託管 `web/`（例如使用 Node 內建簡易 HTTP server 或 `npx serve web -l 4173`，無須手動開伺服器）。
3. 更新 `.gitignore`，補上 `test-results/` 與 `playwright-report/`。

### 4.2 測試案例規格（`tests/e2e-ui.spec.js`）
透過 `page.addInitScript` 注入 Mock `window.liff`（模擬已登入並回傳假 `idToken` 與 `groupId`），並透過 `page.route` 攔截 `GAS_API_URL` 的 POST 請求，驗證以下 4 項核心 UI 行為：

1. **Case 1：真實教練視角隱藏管理介面**
   * Mock `apiGetMonthData` 回傳 `currentUser.role = 'trainer'`。
   * 斷言右上角「教練視角預覽」切換按鈕、開放時段編輯、規則設定與課表文字匯入按鈕在畫面上皆不可見（DOM 數量為 `0` 或 `hidden`）。
2. **Case 2：樂觀更新速度與單格細粒度鎖定**
   * Mock `apiBookSlot` 刻意延遲 `1200ms` 後回傳 `{ ok: true, updatedSlots: [...] }`。
   * 點擊空檔認領後，斷言 **200ms 內**該時段立即切換為已預約狀態並掛上 `.is-syncing` 類別，且畫面上**沒有**全螢幕阻塞 Loading 遮罩，其他日期仍可正常點擊。
3. **Case 3：併發連點之單格快照回滾（防洗版）**
   * 連續點擊時段 A 與時段 B：Mock 設定時段 A 延遲 `800ms` 後回傳 `{ ok: false, errorCode: 'SLOT_CONFLICT', message: '此時段剛剛已被預約' }`；時段 B 延遲 `300ms` 後回傳 `{ ok: true, updatedSlots: [...] }`。
   * 斷言最終畫面僅將時段 A 還原為原本狀態並顯示錯誤 Toast，**時段 B 仍完整保留已預約成功狀態**（不被 A 的回滾洗掉）。
4. **Case 4：延遲載入課表文字匯出（Lazy Export）**
   * 頁面初始載入完成後，斷言網路請求紀錄中**未曾呼叫** `apiGetExportText`。
   * 點擊「匯出課表文字」分頁／按鈕後，斷言成功發送 `apiGetExportText` 請求並將回傳的純文字顯示於文字框中。

---

## 5. 第 3 層：測試群組專屬 `/test` 工具列規格（`gas/`）

### 5.1 `gas/SheetRepo.js`
* 新增 `getTestGroupId()`：讀取 `PropertiesService.getScriptProperties().getProperty('TEST_GROUP_ID') || ''`。
* 新增 `isTestGroup(groupId)`：回傳 `Boolean(groupId && getTestGroupId() && groupId === getTestGroupId())`。

### 5.2 `gas/FlexCards.js`
* 新增 `buildTestToolbarCard(groupId, currentRole)`：
  * 僅供測試群組使用的工具列 Bubble 卡片，顯示目前你的角色（`目前身分：學生管理員` 或 `目前身分：真實教練`），內含 4 顆按鈕：
    1. **一鍵跑後端全測（15 項）**：Postback `action=test_run_all`
    2. **切換為真實教練（自動清快取）**：Postback `action=test_switch_role&role=trainer`
    3. **還原為學生管理員（自動清快取）**：Postback `action=test_switch_role&role=student`
    4. **開啟排課月曆（LIFF）**：URI `https://liff.line.me/${getLiffId()}?groupId=${encodeURIComponent(groupId)}`
  * 確保所有 Flex `text` 欄位皆不為空字串 `""`。

### 5.3 `gas/LineHandler.js`
* **文字指令 `/test`**：
  * 僅在 `source.type === 'group'` 且 `isTestGroup(groupId)` 為 `true` 時觸發；讀取當前使用者的 `role` 並回覆 `buildTestToolbarCard(groupId, user.role)`。
  * 非測試群組收到 `/test` 時完全忽略（不回覆任何訊息）。
* **測試 Postback 處理**：
  * 在群組與私訊的 `handlePostback` 中，若 `action` 為 `test_run_all` 或 `test_switch_role`：
    * 先強制檢查 `isTestGroup(groupId)`，不符者直接 `return`。
    * **`test_run_all`**：執行 `const report = runSelfTests();`，以純文字回覆 `report.summaryText`（若字數過長則截斷至 4500 字內）。
    * **`test_switch_role`**：更新 `Users` 表中 `(groupId, userId)` 的 `role` 為指定值（`'trainer'` 或 `'student'`），並**立即呼叫 `invalidateUserCache(groupId, userId)`、`invalidateGroupCache(groupId)` 與當月／下月 `invalidateMonthCache`**，最後回覆更新後的 `buildTestToolbarCard(groupId, targetRole)`，方便一鍵點開 LIFF 實測。

---

## 6. 執行與驗收標準（給 AI Agent 的施工檢查表）

1. **程式碼實作**：
   * 依第 3 節更新 `gas/Tests.js`（新增 Test 13～15 並讓 `runSelfTests()` 回傳結構化摘要）。
   * 依第 4 節建立 `package.json`、`playwright.config.js`、`tests/e2e-ui.spec.js` 並更新 `.gitignore`。
   * 依第 5 節更新 `gas/SheetRepo.js`、`gas/FlexCards.js`、`gas/LineHandler.js`。
2. **本機前端 UI 測試驗收**：
   * 執行 `npm install` 與 `npx playwright install chromium`（若尚未安裝瀏覽器）。
   * 執行 `npm run test:ui`，確認 4 項 Playwright UI 測試全數通過。
3. **GAS 部署與環境設定（`clasp` v3 語法）**：
   * 切換至 `gas/` 執行：
     ```powershell
     clasp push
     clasp redeploy "<DEPLOYMENT_ID>" -d "test: add 3-tier automated testing and /test toolbar"
     ```
   * 於 GAS 編輯器「專案設定 → 指令碼屬性」新增 `TEST_GROUP_ID`（填入單人測試群組 ID）。
4. **LINE 單帳號 1 分鐘總驗收**：
   * 在單人測試群組輸入 `/test` → 點「一鍵跑後端全測」確認回傳 **15/15 PASSED**。
   * 點「切換為真實教練」→ 開啟 LIFF 確認管理按鈕消失且可正常認領／取消 → 回到測試群組點「還原為學生管理員」。
   * 在正式群組輸入 `/test`，確認機器人完全無反應（防呆鎖生效）。