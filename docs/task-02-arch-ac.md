# Task 02：混合架構重構規格（方案 A：1 對 1 私訊分流 ＋ 方案 C：GitHub Pages 與 LIFF）

## 1. 任務目標與架構演進

### 1.1 解決的現存痛點
1. **消除群組洗版（方案 A）**：將所有個人操作（查詢餘額、今日扣課、手動調整、個人設定、歷史紀錄）收斂至與 LINE 官方帳號的 **1 對 1 私訊（`source.type === 'user'`）**；群組內僅保留極簡入口卡片與必要通知。
2. **根治身分錯亂與加速載入（方案 C）**：將月曆前端從 GAS `HtmlService` 抽離至 **GitHub Pages（`web/`）** 並整合 **LINE LIFF v2**。透過 `liff.getIDToken()` 取得真實 LINE 身分並於後端向 LINE OAuth2 API 驗證，取代原本依賴 URL 參數與 `localStorage` 簽章的機制，徹底解決分享連結導致教練／學員視角錯亂與冷啟動慢的問題。

### 1.2 最高開發鐵律（承襲 `GEMINI.md`）
* **GAS 環境限制**：`gas/` 內所有 `.js` 共用全域命名空間，**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**；所有檔案須為 UTF-8 與 LF 換行。
* **零硬編碼機密**：`web/` 將託管於公開的 GitHub Pages，**嚴禁在任何 `.js`、`.html` 或 `.md` 寫死** Channel Access Token、Channel Secret、Spreadsheet ID 或真實 LINE ID。
* **資料表零遷移成本**：維持現有 Google Sheets 工作表與欄位結構，不強制要求手動修改試算表標題列。

---

## 2. 環境設定與外部參數清冊

### 2.1 GAS `PropertiesService`（Script Properties）
後端透過 `PropertiesService.getScriptProperties()` 讀取以下設定（部署前需於 GAS 專案設定中補齊）：
* `LINE_CHANNEL_ACCESS_TOKEN`（既有）：LINE Messaging API 存取權杖。
* `LINE_LOGIN_CHANNEL_ID`（**新增**）：用於後端驗證 LIFF `idToken` 的 LINE Login Channel ID（純數字字串）。
* `LIFF_ID`（**新增**）：LINE Developers 建立的 LIFF ID（格式：`200xxxxxxx-xxxxxxxx`）。
* `BOT_BASIC_ID`（**新增**）：官方帳號 Basic ID（格式：`@xxxxxxx`，含 `@` 符號），用於產生群組一鍵跳轉 1 對 1 私訊的連結。

### 2.2 前端公開設定（`web/config.js`）
僅存放可公開之識別碼（嚴禁放入任何 Secret 或 Token）：
```javascript
window.APP_CONFIG = {
  LIFF_ID: "YOUR_LIFF_ID",
  GAS_API_URL: "[https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec](https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec)"
};
```

---

## 3. 後端重構規格（`gas/` 模組異動明細）

### 3.1 `gas/SheetRepo.js`（設定讀取、LIFF 驗票與多群組解析）
1. **新增設定讀取函式**：
   * `getLineLoginChannelId()`：讀取 `LINE_LOGIN_CHANNEL_ID`，若未設定則拋出明確錯誤。
   * `getLiffId()`：讀取 `LIFF_ID`。
   * `getBotBasicId()`：讀取 `BOT_BASIC_ID`。
2. **新增 `verifyLiffIdToken(idToken)`**：
   * 先以 `Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken)` 計算雜湊並轉為 Hex 字串，查詢 `CacheService.getScriptCache().get('liff_tok_' + hash)`。
   * 若命中快取，直接回傳快取內的 `{ userId, name, picture }`（省去重複對外 HTTP 請求）。
   * 若未命中，呼叫 `UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'post', payload: { id_token: idToken, client_id: getLineLoginChannelId() }, muteHttpExceptions: true })`。
   * 驗證 HTTP Status 為 `200` 且回傳物件含有效 `sub`（即 `userId`）；將 `{ userId: data.sub, name: data.name || '', picture: data.picture || '' }` 寫入快取（TTL 設為 `300` 秒）並回傳。
   * 若驗證失敗（過期或偽造），拋出錯誤訊息 `'AUTH_INVALID_TOKEN'`。
3. **新增使用者所屬群組解析函式**：
   * `getUserActiveGroups(userId)`：批次讀取 `Users` 工作表（`getValues()`），篩選出該 `userId` 且未標記離開（`status !== 'left'`）的所有列，回傳 `[{ groupId, groupName, role, emoji, displayName }, ...]`（`groupName` 若表中無欄位可預設顯示 `'訓練群組 (' + groupId.slice(-4) + ')'` 或讀取快取名稱）。
   * `setUserPreferredGroup(userId, groupId)`：將使用者目前選定的 `groupId` 存入 `CacheService.getScriptCache().put('active_grp_' + userId, groupId, 21600)`（6 小時）。
   * `resolveActiveGroupForUser(userId, requestedGroupId)`：
     * 取得 `groups = getUserActiveGroups(userId)`。
     * 若 `groups.length === 0`，回傳 `{ status: 'NO_GROUP' }`。
     * 若 `requestedGroupId` 存在且在 `groups` 清單內，呼叫 `setUserPreferredGroup(userId, requestedGroupId)` 並回傳 `{ status: 'OK', groupId: requestedGroupId, groups }`。
     * 若 `groups.length === 1`，自動回傳 `{ status: 'OK', groupId: groups[0].groupId, groups }`（單群組零摩擦自動綁定）。
     * 若 `groups.length > 1`，檢查快取 `active_grp_{userId}`；若快取有效且在清單內則回傳該 `groupId`，否則回傳 `{ status: 'NEED_SELECT', groups }`。

### 3.2 `gas/Main.js`（Web 入口、CORS 支援與身分驗證升級）
1. **升級 `resolveVerifiedUserId(payload)`**：
   * 優先檢查 `payload.idToken`：若有提供，呼叫 `verifyLiffIdToken(payload.idToken)` 並回傳 `verified.userId`。
   * 過渡相容：若無 `idToken` 但有舊版 `userId` 與 `sig`，保留原 `signDeviceCredential` 驗章邏輯；兩者皆無或驗證失敗則回傳 `null`（若為 `AUTH_INVALID_TOKEN` 則回傳 `{ ok: false, errorCode: 'AUTH_INVALID_TOKEN', message: '登入已過期，請重新驗證' }`）。
2. **確保 `doPost(e)` 與 `handleCalendarApiPost(payload)` 支援跨網域簡易請求（無 CORS Preflight）**：
   * 前端 GitHub Pages 將以 `Content-Type: text/plain;charset=utf-8` 傳送 JSON 字串，避免瀏覽器發送 GAS 不支援的 `OPTIONS` 預檢請求。
   * `doPost(e)` 透過 `JSON.parse(e.postData.contents)` 解析請求本體；若含 `action` 欄位（非 LINE Webhook 的 `events` 陣列），導向 `handleCalendarApiPost(payload)` 並以 `ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON)` 回傳。
3. **精簡 `doGet(e)`**：
   * 不再渲染舊版 `Calendar.html`；改為回傳簡潔 HTML 導引頁，顯示「請透過 LINE 開啟新版月曆」並提供跳轉至 `https://liff.line.me/{LIFF_ID}` 的按鈕連結。

### 3.3 `gas/LineHandler.js`（群組與 1 對 1 私訊雙軌分流）
1. **群組對話分流（`source.type === 'group' || source.type === 'room'`）**：
   * 任何群組事件進來時，先執行 `ensureUserRegistered(groupId, userId)` 確保成員資料與群組關聯已寫入 `Users` 表。
   * **文字訊息**：僅在收到明確喚起關鍵字（`管理`、`選單`、`課表`、`預約`、`扣課`、`設定`）時，回覆單一張 **`buildGroupPortalCard(groupId)`**（不再於群組展開複雜操作面板）。
   * **群組內 Postback 點擊**：若使用者點擊舊版群組卡片按鈕，回覆簡短文字引導其點擊「私訊小幫手」進行個人操作，避免群組洗版。
2. **1 對 1 私訊分流（`source.type === 'user'`）**：
   * **Postback 連點防呆鎖**：在 `handlePostback` 開頭，以 `userId` 與 `postback.data` 計算短雜湊，使用 `CacheService` 檢查 `pb_lock_{userId}_{hash}`（TTL `3` 秒）；若存在則直接 `return` 忽略重複點擊。
   * **群組切換動作**：若 `postback.data` 為 `action=switch_group&groupId=...`，呼叫 `setUserPreferredGroup(userId, targetGroupId)` 並直接回覆該群組的 `buildHubCard(targetGroupId, userId)`。
   * **自動解析群組並執行個人業務**：
     * 呼叫 `res = resolveActiveGroupForUser(userId)`。
     * 若 `res.status === 'NO_GROUP'`：回覆文字與引導說明（「尚未偵測到您的訓練群組，請先將本機器人加入群組並在群組中發送任一訊息完成綁定。」）。
     * 若 `res.status === 'NEED_SELECT'`：回覆 **`buildGroupSelectorCard(res.groups)`** 讓使用者選擇要操作的群組。
     * 若 `res.status === 'OK'`：以 `groupId = res.groupId` 完整執行原有的個人操作邏輯（喚起主選單 `HubCard`、今日扣課選擇器、查詢課程餘額、手動增減堂數、個人設定、歷史紀錄）。

### 3.4 `gas/CalendarApi.js`（後端權限與群組解析整合）
1. **統一解析 `groupId`**：
   * 各 API（`apiGetMonthData`、`apiSaveMyEmoji`、`apiSaveStudentMonthChanges`、`apiSaveScheduleSettings`、`apiBookSlot`、`apiCancelOrRescheduleSlot`、`apiUndoScheduleAction`、`apiImportScheduleText`）在取得 `verifiedUserId` 後，呼叫 `resolveActiveGroupForUser(verifiedUserId, payload.groupId)`。
   * 若回傳 `NEED_SELECT`，直接回傳 `{ ok: true, needSelectGroup: true, groups: res.groups }` 供前端顯示群組選擇器；若回傳 `NO_GROUP`，回傳 `{ ok: false, errorCode: 'NO_GROUP', message: '請先在 LINE 群組中啟用機器人' }`。
2. **後端嚴格角色權限驗證**：
   * 依 `(groupId, verifiedUserId)` 從 `Users` 表讀取該使用者的真實 `role`（`'trainer'` 或 `'student'`）。
   * 涉及全體課表設定（`apiSaveScheduleSettings`）、文字匯入（`apiImportScheduleText`）或代其他學員異動時，後端強制檢查 `role === 'trainer'`，非教練一律拒絕執行。

### 3.5 `gas/FlexCards.js`（新增群組入口卡與群組選擇器）
1. **新增 `buildGroupPortalCard(groupId)`**：
   * 群組專用極簡 Bubble 卡片，標題為「課程排程與堂數小幫手」，內含兩個主按鈕：
     * 按鈕 1（Primary URI）：`開啟排課月曆` → `https://liff.line.me/${getLiffId()}?groupId=${encodeURIComponent(groupId)}`
     * 按鈕 2（Secondary URI）：`私訊操作（扣課／查詢／設定）` → `https://line.me/R/oaMessage/${encodeURIComponent(getBotBasicId())}/?${encodeURIComponent('選單')}`
2. **新增 `buildGroupSelectorCard(groups)`**：
   * 當使用者同時在多個群組時，於 1 對 1 私訊顯示各群組按鈕（Postback：`action=switch_group&groupId=${g.groupId}`）。
3. **更新既有月曆連結**：
   * 將 `buildHubCard` 與 `buildDirectCalendarLinkCard` 內的月曆連結全面改為 `https://liff.line.me/${getLiffId()}?groupId=${encodeURIComponent(groupId)}`。
   * 檢查所有 Flex `text` 屬性，確保絕不為空字串 `""`（若可能為空則補上 `"-"` 或預設文字）。

### 3.6 `gas/Tests.js`（擴充自動化測試）
保留原有 8 項測試並新增以下 2 項測試（共 10 項）：
* **Test 9（多群組解析與綁定測試）**：驗證 `resolveActiveGroupForUser` 在 0 群組（`NO_GROUP`）、1 群組（自動綁定）、多群組（`NEED_SELECT` 與快取切換）下的回傳行為。
* **Test 10（群組與私訊路由分流測試）**：驗證群組收到「管理」時僅回傳入口卡片，以及 `doGet` 不再依賴舊版模板變數。

---

## 4. 前端靜態化重構規格（`web/` GitHub Pages + LIFF）

在專案根目錄建立 `web/` 資料夾，將原本 `gas/Calendar.html` 的功能完整遷移並重構為純靜態前端（**嚴禁保留 `<?!= ... ?>` 等 GAS 伺服端語法**）：

### 4.1 檔案結構
* `web/index.html`：頁面骨架，引入 LINE LIFF SDK v2（`https://static.line-scdn.net/liff/edge/2/sdk.js`）、`config.js`、`style.css` 與 `app.js`。
* `web/config.js`：公開組態設定檔（`LIFF_ID`、`GAS_API_URL`）。
* `web/style.css`：抽離所有 CSS 樣式，支援手機安全區域（`padding-bottom: env(safe-area-inset-bottom)`）、全畫面 Loading 遮罩與按鈕 `disabled` 狀態樣式。
* `web/app.js`：前端核心狀態機與 API 封裝。

### 4.2 `web/app.js` 核心實作規則
1. **LIFF 初始化與生命週期**：
   * 啟動時顯示 Loading 遮罩，執行 `await liff.init({ liffId: window.APP_CONFIG.LIFF_ID })`。
   * 若 `!liff.isLoggedIn()`，呼叫 `liff.login({ redirectUri: window.location.href })` 並中止後續渲染。
   * 取得 `idToken = liff.getIDToken()`；若 `idToken` 為空，強制觸發 `liff.login()` 重新登入。
   * 解析 `groupId` 優先順序：`URLSearchParams.get('groupId')` → `liff.getContext()?.groupId` → `localStorage.getItem('lazy_booking_last_group')`（有取得即寫回 `localStorage` 記憶）。
2. **統一 API 呼叫層 `callGasApi(action, payload = {})`**：
   * 使用 `fetch(window.APP_CONFIG.GAS_API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, idToken, groupId: state.groupId, ...payload }) })`。
   * 若後端回傳 `errorCode === 'AUTH_INVALID_TOKEN'`，自動呼叫 `liff.login()` 重新取得有效 Token。
   * 若後端回傳 `needSelectGroup === true`，彈出群組選擇 Modal 讓使用者點選群組後重新呼叫 `apiGetMonthData`。
3. **角色視角與安全控制**：
   * 完全依後端 `apiGetMonthData` 回傳的 `currentUser.role` 決定介面權限。
   * 僅當 `currentUser.role === 'trainer'` 時，才渲染右上角「教練視角／學員視角」切換按鈕與教練管理功能；一般學員前端不顯示任何教練操作入口。
4. **防連點與操作回饋**：
   * 所有非同步操作（預約、取消、儲存變更、儲存 Emoji、匯入課表）在送出請求前立即鎖定觸發按鈕（`btn.disabled = true`）並顯示處理中狀態，於 `finally` 區塊恢復按鈕狀態。

---

## 5. 執行與驗收標準（給 AI Agent 的施工檢查表）

1. **程式碼實作**：
   * 依第 3 節更新 `gas/` 模組（`SheetRepo.js`、`Main.js`、`LineHandler.js`、`CalendarApi.js`、`FlexCards.js`、`Tests.js`）。
   * 依第 4 節建立 `web/` 四個靜態檔案（`index.html`、`config.js`、`style.css`、`app.js`），完整保留原有月曆所有業務功能（預約、改期、取消、復原 Undo、Emoji 設定、教練排課設定、課表純文字匯出／匯入）。
2. **靜態安全掃描**：
   * 確認 `gas/` 內無 `import` / `export` 語法，且全專案無硬編碼機密或真實 LINE ID。
3. **部署與雲端測試**：
   * 切換至 `gas/` 執行 `clasp push` 並使用固定部署 ID 原地更新：
     ```powershell
     clasp deploy -i "<DEPLOYMENT_ID>" -d "feat: implement hybrid architecture (1-on-1 chat + GitHub Pages LIFF)"
     ```
   * 於 GAS 編輯器執行 `runSelfTests()`，確認 **10 項測試全數通過**。
4. **GitHub Pages 與 LIFF 串接驗收**：
   * 在 LINE Developers Console 建立 LIFF App（Size: `Full`），將 `Endpoint URL` 設為 GitHub Pages 網址，並將取得的 `LIFF_ID` 填入 `web/config.js` 與 GAS Script Properties。
   * 在測試群組輸入「管理」確認僅跳出精簡入口卡片；分別測試「開啟排課月曆（LIFF）」與「私訊操作（1 對 1 扣課／查詢／設定）」皆正常運作。