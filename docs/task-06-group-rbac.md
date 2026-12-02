# Task 06：群組登記與真實名稱、多對多 RBAC、LIFF 成員管理與備份模組納管

## 1. 任務目標與設計原則

為解決多群組顯示雜湊尾碼、混合身分混亂、新成員無法報到與過度洗版等痛點，並替後續「多對多跨群組個人總課表（Task 07）」鋪好資料結構地基，本階段目標如下：

1. **群組實體化與真實名稱快取**：新增 `Groups` 工作表，透過 LINE Group Summary API 取得真實群組名稱並快取，徹底淘汰 `訓練群組 (末4碼)` 顯示。
2. **群組登記＋功能角色與管理權限分離**：
   * 群組須先由首位成員點擊「📝 登記此群組」啟用；第一位登記者自動成為 `is_group_admin = TRUE` 且 `role = 'pending'`（嚴謹模式，後續於 LIFF 自行指派自己與成員為學生或教練）。
   * 解除「每群限 1 位學生」舊限制，支援多對多（同群可有多位學生與多位教練），下架一般使用者的自助搶綁（`claim_role` / `reclaim_prompt`）。
3. **極致靜默、減少訊息打擾**：
   * `memberJoined` 改為靜默建檔為 `pending`，不再發送群組歡迎訊息。
   * 成員開啟帶 `groupId` 的 LIFF 時，驗證 `idToken` 後自動靜默建檔為 `pending`；群組「🙋 成員報到」對已建檔成員靜默忽略。
   * 成員身分管理全面做在 **LIFF 網頁**，批次編輯一次儲存，全程 **0 則 LINE 訊息推送**，前端鎖定按鈕防止連點。
4. **面板與介面依權限嚴格分流**：1 對 1 Hub 面板顯示真實群組名稱、目前身分與群管標記，並依 `capabilities` 隱藏無權限按鈕；多群組使用者底部固定提供 `🔀 切換群組`。
5. **多對多資料表預留**：`Schedules` 工作表尾端預留 `student_ids` 欄位（向下相容），供後續 Task 07 聚合個人跨群組總課表。
6. **備份模組納入版控與測試演進**：將 `gas/Backup.js` 正式納入 8 模組架構、修正 `logError` 呼叫簽章，並同步擴充 `gas/Tests.js` 與 Playwright `tests/e2e-ui.spec.js`。

---

## 2. 最高開發鐵律與檔案規範（承襲 `GEMINI.md`）

* **GAS 執行環境**：`gas/` 內所有 `.js` 共用全域命名空間，**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**；所有檔案必須為 **UTF-8（無 BOM）** 與 **LF** 換行。
* **零硬編碼機密**：`ADMIN_USER_IDS`、`TEST_GROUP_ID`、`BACKUP_EMAIL` 與所有 Token / ID 僅能由 `PropertiesService.getScriptProperties()` 讀取，嚴禁寫死在程式碼、測試檔或文件中。
* **批次讀寫與上鎖**：禁止在迴圈中逐列呼叫 `getRange().getValue()` / `setValue()`；所有寫入異動必須使用 `LockService.getScriptLock()`（`tryLock(10000)`）並於異動後清除對應快取。
* **嚴禁快取污染**：個人權限（`isAdmin`、`isGroupAdmin`、`capabilities`、`role`）嚴禁寫入群組共享快取（`cal_month_*`），必須在組裝回應時動態注入。
* **同步更新開發規範文件**：更新 `GEMINI.md` 與 `.github/copilot-instructions.md`，將 GAS 模組邊界由 7 模組更新為 **8 模組**（新增 `8. Backup.js：每週定期匯出全試算表 CSV/JSON 並以 MailApp 寄送 ZIP 備份`）。

---

## 3. 資料表 Schema 演進與無痛遷移（`gas/Config.js`）

### 3.1 `SHEETS` 常數新增
* 新增 `GROUPS: 'Groups'`。

### 3.2 工作表欄位定義（`initSheets()` 須自動補齊缺失欄位，不覆蓋既有資料）
1. **`Groups`（新增工作表）**：
   `['group_id', 'group_name', 'status', 'owner_user_id', 'created_at', 'updated_at']`
   * `status`：`active`（已登記）｜`archived`（停用）
2. **`Users`（尾端新增 1 欄）**：
   `['group_id', 'user_id', 'display_name', 'role', 'status', 'updated_at', 'avatar_emoji', 'is_group_admin']`
   * `role`：`pending`（待指派）｜`student`（學生）｜`trainer`（教練）
   * `is_group_admin`：`TRUE` / `FALSE`（布林值，既有舊列空值一律視為 `FALSE`）
3. **`Schedules`（尾端預留 1 欄）**：
   `['schedule_id', 'group_id', 'date', 'hour', 'status', 'trainer_id', 'trainer_name', 'course_name', 'updated_at', 'deducted_tx_id', 'student_ids']`
   * `student_ids`：逗號分隔的學生 `userId` 字串（本階段預設寫入 `''` 或操作學生 `userId`，保持與既有排課邏輯完全相容）。

### 3.3 既有群組向下相容規則
* 為了不讓已上線的既有群組（在 `Users` 表已有 `active` 成員但尚未寫入 `Groups` 表）突然失效：
  * 查詢群組登記狀態時，若 `Groups` 表查無該 `group_id`，但 `Users` 表已有該群組至少 1 名 `role === 'student'` 或 `role === 'trainer'` 的 `active` 成員，系統須自動將其**無縫補登（Lazy Migration）**進 `Groups` 表（`status = 'active'`，同步抓回 LINE 真實 `groupName`，並將首位 `student` 或 `ADMIN_USER_IDS` 設為 `owner_user_id` 與 `is_group_admin = TRUE`）。

---

## 4. 集中式權限能力分層演進（`gas/SheetRepo.js`）

更新 `resolveUserCapabilities(role, isGroupAdmin, isSystemAdmin, isTestGroup)`（若呼叫端只傳舊簽章 3 參數時須安全防呆），回傳以下 **10 個布林開關**：

| 開關名稱 | 判定規則 | 涵蓋操作範圍 |
| :--- | :--- | :--- |
| `canManageSchedule` | `role === 'student'` | 開放／封鎖時段、調整週／日上限、文字匯入課表 |
| `canBookSlots` | `role === 'trainer'` | 認領空檔、取消或改期預約 |
| `canSetEmoji` | `role === 'trainer'` | 設定個人代表 Emoji（`apiSaveMyEmoji`） |
| `canExportSchedule` | `role === 'student' \|\| role === 'trainer'` | 匯出純文字課表（`pending` 不可匯出） |
| `canManageLedger` | `role === 'student'` | 私訊今日扣課、手動增減堂數、沖銷、課程項目設定 |
| `canManageMembers` | `Boolean(isGroupAdmin \|\| isSystemAdmin)` | LIFF「👥 成員管理」檢視與批次指派角色／群管權限 |
| `canSyncGroupInfo` | `Boolean(isGroupAdmin \|\| isSystemAdmin)` | 觸發重新同步 LINE 群組真實名稱 |
| `canPreviewTrainerView` | `Boolean(isSystemAdmin)` | 月曆右上角「教練視角預覽」切換按鈕 |
| `canUseTestTools` | `Boolean(isSystemAdmin && isTestGroup)` | `/test` 工具列、一鍵跑全測、角色切換與虛擬替身 |
| `canResetGroupData` | `Boolean(isSystemAdmin)` | 執行 `cleanupGroupData` 等不可逆群組重置操作 |

---

## 5. 後端模組異動明細（`gas/`）

### 5.1 `gas/Backup.js`（納入版控與修正）
1. 將 `Backup.js` 正式納入 `gas/Backup.js`，轉為 **UTF-8（無 BOM）＋ LF 換行**。
2. 修正 `catch (err)` 內的錯誤紀錄呼叫，符合 `SheetRepo.js` 的 4 參數簽章：
   ```javascript
   if (typeof logError === 'function') {
     logError('SYSTEM', 'runWeeklyBackup', err.toString(), (err && err.stack) ? String(err.stack) : '');
   }
   ```
3. 確認 `runWeeklyBackup()` 僅使用 `SpreadsheetApp.getActiveSpreadsheet()`、`LockService`、`PropertiesService`、`Utilities` 與 `MailApp`，不引入 `DriveApp`。

### 5.2 `gas/SheetRepo.js`（群組表、真實名稱快取與成員管理）
1. **LINE Group Summary API 整合**：
   * 新增 `fetchLineGroupSummary(groupId)`：呼叫 `GET https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/summary`（Header 帶 `Bearer ${getLineToken()}`，`muteHttpExceptions: true`）。成功回傳 `{ groupId, groupName, pictureUrl }`；失敗回傳 `null`（不可拋錯中斷主流程）。
2. **群組 CRUD 與快取**：
   * 新增 `getGroupRecord(groupId)`：先查 `CacheService`（`grp_rec_<groupId>`，TTL 3600 秒），未命中則讀 `Groups` 表。
   * 新增 `getGroupDisplayName(groupId, forceRefresh)`：優先讀快取 `grp_name_<groupId>`（TTL 21600 秒）→ `Groups` 表 `group_name` → 若空白或 `forceRefresh === true` 則呼叫 `fetchLineGroupSummary(groupId)` 並回寫 `Groups` 表與快取；全數失敗才 fallback 為 `訓練群組 (${groupId.slice(-4)})`。
   * 新增 `registerGroup(groupId, ownerUserId)`：使用 `LockService.getScriptLock()`（`tryLock(10000)`）：
     * 若該群組已存在且 `status === 'active'`，回傳 `{ ok: false, alreadyRegistered: true, group }`。
     * 否則抓取 LINE 群組名稱與登記者名稱，寫入 `Groups` 表（`status = 'active'`、`owner_user_id = ownerUserId`），並將 `ownerUserId` 寫入 `Users` 表（`role = 'pending'`、`status = 'active'`、`is_group_admin = true`），清除群組與使用者快取，回傳 `{ ok: true, group }`。
   * 新增 `syncGroupName(groupId)`：強制呼叫 `fetchLineGroupSummary(groupId)`，更新 `Groups` 表 `group_name` 與 `updated_at`，清除 `grp_name_<groupId>` 與 `grp_rec_<groupId>` 快取。
   * 新增 `isGroupRegistered(groupId)`：檢查 `Groups` 表是否為 `active`（含第 3.3 節之既有群組自動補登機制）。
3. **使用者讀寫擴充（`is_group_admin` 與 `pending`）**：
   * 更新 `getUser(groupId, userId)`、`getActiveGroupUsers(groupId)`、`getUserActiveGroups(userId)`：
     * 讀取第 8 欄 `is_group_admin`（相容 `true` / `'TRUE'` / `'true'`），回傳物件新增 `isGroupAdmin: Boolean(...)`。
     * `getUserActiveGroups(userId)` 改為透過 `getGroupDisplayName(gid)` 填入真實 `groupName`，並回傳 `{ groupId, groupName, role, isGroupAdmin, emoji, displayName }`。
   * 更新 `upsertUser(groupId, userId, displayName, role, status, forceRole, isGroupAdmin)`：
     * 維持舊呼叫相容性：若未傳 `isGroupAdmin`（`undefined`），保留原列既有 `is_group_admin` 值（新列預設 `false`）。
   * 新增 `batchUpdateGroupMembers(groupId, updates)`：使用 `LockService` 一次讀取 `Users` 表並批次 `setValues()` 更新多筆成員的 `role`（僅允許 `pending` / `student` / `trainer`）與 `is_group_admin`（布林值），同步清除所有受影響成員快取與群組快取。
   * 新增 `hasActiveStudent(groupId)` 與保留 `getGroupStudents(groupId)`（回傳所有 `active` 且 `role === 'student'` 的陣列）；既有 `getGroupStudent(groupId)` 改為回傳 `getGroupStudents(groupId)[0] || null`，確保舊呼叫不壞掉。
4. **`Schedules` 欄位對齊**：
   * `normalizeScheduleRow` 與 `upsertScheduleRow` / `replaceMonthScheduleRows` 對齊 11 欄結構，讀取與保留第 11 欄 `student_ids`（預設 `''`）。

### 5.3 `gas/LineHandler.js`（群組登記、靜默入列、權限分流）
1. **群組事件 (`handleGroupEvent`)**：
   * `event.type === 'join'`：檢查 `isGroupRegistered(groupId)`，若未登記則回覆「未登記入口卡」（含 `📝 登記此群組` Postback 按鈕）；若已登記則回覆一般群組入口卡。
   * `event.type === 'memberJoined'`：**完全靜默處理**——批次呼叫 `upsertUser(groupId, m.userId, name, 'pending', 'active', false, false)`，**嚴禁發送任何群組回覆訊息**。
   * `event.type === 'memberLeft'`：維持靜默標記 `left`。
   * 一般群組發言（`ensureUserRegistered`）：
     * 僅當群組已登記時，才自動將發言的未建檔成員靜默寫入 `Users`（`role = 'pending'`、`is_group_admin = false`）。
     * 若群組尚未登記，僅在使用者輸入 `GROUP_TRIGGER_KEYWORDS` 時回覆「未登記入口卡」，其餘訊息全靜默。
2. **群組 Postback (`handleGroupPostback`)**：
   * `action === 'register_group'`：呼叫 `registerGroup(groupId, userId)`。
     * 成功時：回覆極簡確認卡片（顯示群組真實名稱、提示登記者已成為首位群組管理員，附「前往私訊 / 開啟 LIFF 指派成員身分」按鈕）。
     * 若已登記：靜默忽略或僅回覆單行提示，避免重複洗版。
   * `action === 'member_checkin'`（群組入口卡上的「🙋 成員報到」）：
     * 若該 `userId` 已在 `Users` 表且 `status === 'active'`：**直接靜默 return，不發任何訊息**。
     * 若尚未建檔或為 `left`：建檔為 `role = 'pending'`、`status = 'active'`，僅回覆精簡單行文字（例：`✅ 已完成報到（待群組管理員指派身分）`）。
3. **移除舊版自助搶綁**：
   * 移除 `handlePostback` 中的 `claim_role` 與 `reclaim_prompt` 處理分支（若收到舊卡片點擊，改回傳「⚠️ 身分已改由群組管理員於月曆『👥 成員』統一指派」）。
   * 保留 `TEST_GROUP_ID` 下 System Admin 專用的 `/test`（`test_switch_role`、`test_run_all`）不變。
4. **1 對 1 私訊 (`handlePrivateEvent` / `handlePrivatePostback` / `handlePrivateTextMessage`)**：
   * 所有 `sub_adjust`、`sub_settings`、`sub_status`、`today_deduct_menu`、`delta`、`void`、`history` 等動作均嚴格驗證對應 `capabilities`（特別是 `pending` 不可執行任何課表或帳務操作，僅允許切換群組或開啟 LIFF）。
   * 若使用者在目前群組為 `pending` 且非管理員：私訊發送任一文字或點擊面板時，顯示「待指派狀態卡」（顯示群組真實名稱，若有其他已啟用群組則附 `🔀 切換群組` 按鈕）。
   * 若使用者為 `pending` 但具備 `isGroupAdmin` 或 `isSystemAdmin`：顯示「群管初始化面板」，引導直接點擊開啟 LIFF「👥 成員管理」幫自己與成員分配角色。
   * 延續並強化 3 秒連點防呆鎖（`pb_lock_${userId}_${dataHash}`），命中時直接靜默 return。

### 5.4 `gas/FlexCards.js`（真實群組名稱、防截斷與依權限渲染）
1. **新增 `buildUnregisteredGroupCard(groupId)`**：
   * 顯示「尚未登記此群組」說明，主按鈕為 `📝 登記此群組`（Postback `action=register_group`）。
2. **更新 `buildGroupPortalCard(groupId)`**：
   * 顯示真實群組名稱（`getGroupDisplayName(groupId)`）。
   * 提供：`💬 私訊操作`（OA 連結）、`📅 開啟月曆`（LIFF 連結，帶 `?groupId=<groupId>`）、`🙋 成員報到`（Postback `action=member_checkin`，供 Bot 進群前已在群內的既有成員首次建檔用）。
3. **重寫 `buildGroupSelectorCard(groups)`（徹底防 20 字元截斷）**：
   * 不再把群組名稱塞進 button `label`。改用水平 Box 列：
     * 左側（`flex: 3`）：完整顯示群組真實名稱（`wrap: true`）＋次行小字顯示身分標籤（例如 `🎓 學生・👑 群管`、`🏋️ 教練`、`⏳ 待指派`）。
     * 右側（`flex: 1`）：精簡按鈕 `選擇`（Postback `action=switch_group&groupId=...`）。
4. **重寫 `buildHubCard(groupId, userId, status)`（依 `capabilities` 動態渲染）**：
   * **Header**：第一行顯示 `📍 ${groupName}`；第二行顯示 `身分：${roleLabel}`（若為群管加註 `・👑 群管`）。
   * **按鈕過濾**：
     * `pending` 且無 `canManageMembers`：不顯示任何排課/帳務按鈕，Body 顯示「已加入群組，請等待群組管理員為您指派學生或教練身分」。
     * `canManageLedger === true`（學生）：顯示 `今日下課扣課`（若有待扣課）、`📊 堂數`、`🔢 增減`。
     * `canExportSchedule === true`（學生或教練）：顯示 `📋 排課`、`📅 月曆`。
     * `canManageMembers === true`（群管／最高管理員）：顯示 `👥 成員管理`（URI 開啟 LIFF 並帶 `&openTab=members` 或直接開啟月曆）。
     * `⚙️ 設定`：僅對 `canManageLedger` 或 `canExportSchedule` 顯示，且 `buildSettingsSubPanel` 需依權限隱藏「切換角色／重設身分」舊按鈕。
     * 多群組切換：當 `getUserActiveGroups(userId).length > 1` 時，底部固定顯示 `🔀 切換群組` 按鈕（Postback `action=select_group_prompt`）。

### 5.5 `gas/CalendarApi.js` & `gas/Main.js`（LIFF 自動報到與成員管理 API）
1. **LIFF 進入自動靜默報到（消除新成員「尚未加入群組」問題）**：
   * 在 `Main.js` 的 `handleCalendarApiPost` 中，若 `payload.groupId` 有值、且 `isGroupRegistered(payload.groupId)` 為 `true`、但 `verifiedUserId` 尚未在該群組的 `Users` 表（或為 `left`）：
     * 自動靜默呼叫 `upsertUser(payload.groupId, verifiedUserId, resolvedDisplayName || fetchGroupMemberName(payload.groupId, verifiedUserId), 'pending', 'active', false, false)`，讓成員一開啟 LIFF 就完成入列，**不報 `NO_GROUP`、也不發任何 LINE 訊息**。
2. **`apiGetMonthData` 回傳欄位擴充**：
   * 回傳頂層加入 `groupName: getGroupDisplayName(groupId)`。
   * `currentUser` 動態附加（**不可寫入共享月曆快取**）：`role`、`isAdmin`、`isGroupAdmin`、`capabilities`、`displayName`。
   * `groups` 清單每筆物件均包含真實 `groupName`、`role`、`isGroupAdmin`。
   * 當 `currentUser.role === 'pending'` 時：仍回傳 `ok: true`、`groupName`、`currentUser`、`groups`（讓前端能正常渲染待指派畫面或開啟群管成員管理），但**不回傳敏感課表或帳務明細**（`slots: {}`、`dayNotes: {}`）。
3. **新增 3 支 LIFF 成員管理 API（註冊於 `Main.js` switch 路由，寫入型納入 `writeActions` 冪等鎖）**：
   * `apiGetGroupMembers` / `getGroupMembers`：
     * 權限檢查：須 `caps.canManageMembers === true`，否則回傳 `{ ok: false, errorCode: 'FORBIDDEN' }`。
     * 回傳 `{ ok: true, groupId, groupName, members: [{ userId, displayName, role, isGroupAdmin, avatarEmoji, status, updatedAt }] }`（僅列出 `status === 'active'`，排除虛擬測試替身 `__TEST_DUMMY_STUDENT__`）。
   * `apiBatchUpdateGroupMembers` / `batchUpdateGroupMembers`：
     * 權限檢查：須 `caps.canManageMembers === true`。
     * 參數：`updates: [{ userId, role, isGroupAdmin }]`。
     * **防呆保護**：禁止將群組內「最後一位 `isGroupAdmin`」移除（若更新後該群組將無任何 `isGroupAdmin`，回傳 `{ ok: false, errorCode: 'LAST_ADMIN_REQUIRED', message: '群組至少須保留一位群組管理員' }`）。
     * **純靜默寫入**：更新完 `Users` 表與清除快取後直接回傳最新 `members` 與 `currentUser` 狀態，**不發送任何 LINE Push/Reply 訊息**。
   * `apiSyncGroupName` / `syncGroupName`：
     * 權限檢查：須 `caps.canSyncGroupInfo === true`。
     * 呼叫 `syncGroupName(groupId)` 並回傳 `{ ok: true, groupName }`。

---

## 6. 前端 LIFF 異動明細（`web/`）

### 6.1 `web/index.html`、`web/style.css`、`web/app.js`
1. **頂部顯示真實群組名稱與身分**：
   * Topbar 標題下方或副標顯示目前 `groupName`（例：`📍 週二拳擊重訓群`），不再只顯示通用的「課程排課月曆」。
   * `roleBadge` 清楚標示角色與群管狀態（如 `🎓 學生`、`🏋️ 教練`、`⏳ 待指派`，若有 `isGroupAdmin` 加註 `👑`）。
   * 多群組切換 Modal（`openGroupSelectModal`）改為卡片清單：完整顯示 `groupName` 與該群組的身分標籤，點擊即切換。
2. **新增「👥 成員」管理按鈕與 Modal（僅 `capabilities.canManageMembers === true` 顯示）**：
   * Topbar 右側在 `canManageMembers === true` 時顯示 `👥 成員` 按鈕（若 URL 帶 `openTab=members` 則載入後自動開啟）。
   * Modal 內容：
     * 頂部顯示目前群組名稱＋`🔄 同步名稱` 按鈕（呼叫 `apiSyncGroupName`）。
     * 成員列表（每列一位成員）：顯示姓名／Emoji、角色下拉選單（`⏳ 待指派` / `🎓 學生` / `🏋️ 教練`）、`👑 群管` 核取方塊。
     * 底部固定「儲存變更」按鈕：僅收集有異動的列送出 `apiBatchUpdateGroupMembers`（帶唯一 `reqId`）。點擊後立即 `disabled` 並顯示 `儲存中...` 防止連點；完成後以頂部 Toast 顯示「✅ 已更新 N 位成員身分」，並自動刷新目前畫面權限。
3. **`pending` 身分專屬降級畫面**：
   * 當 `currentUser.role === 'pending'` 時，隱藏月曆與排課控制列，顯示清晰狀態卡片：
     * 一般待指派成員：「⏳ 您已成功加入『`<groupName>`』，請等待群組管理員為您指派學生或教練身分。」（多群組時附 `🔀 切換其他群組` 按鈕）。
     * 若同時為群組管理員（`canManageMembers === true`，即剛登記完群組的創群者）：額外顯示醒目按鈕 **`👥 立即設定成員身分`**，點擊直接開啟成員管理 Modal，讓創群者一步幫自己與成員分配角色。
4. **權限防呆檢查**：
   * 確認 `app.js` 所有前端權限判斷均改讀 `capabilities`（如 `canManageSchedule`、`canBookSlots`、`canManageMembers`），且無任何舊版角色寫死殘留。

---

## 7. 全自動化測試演進

### 7.1 GAS 後端沙盒測試（`gas/Tests.js`）
在現有 17 項測試基礎上，更新受影響測試並新增以下自動化驗證（所有測試資料須於 `finally` 完整清理，不得殘留）：
1. **群組登記流程測試**：未登記群組呼叫 `registerGroup` → 首次成功寫入 `Groups` 且登記者為 `isGroupAdmin=true, role='pending'`；重複登記被擋下回傳 `alreadyRegistered: true`。
2. **靜默入列測試**：驗證 `memberJoined` 建檔為 `pending` 且不產生回覆訊息；重複 `member_checkin` 回傳靜默結果。
3. **權限能力矩陣測試**：驗證 `pending`（一般）、`pending + isGroupAdmin`、`student`、`trainer`、`student + isGroupAdmin`、`System Admin` 共 6 種組合的 10 個 `capabilities` 開關完全正確。
4. **多學生共存測試**：同群組可同時指派 2 位 `student` 與 2 位 `trainer`，`getGroupStudents()` 回傳 2 位學生，不互相覆蓋。
5. **成員批次更新與最後群管保護測試**：
   * 非群管呼叫 `apiBatchUpdateGroupMembers` 回傳 `FORBIDDEN`。
   * 群管嘗試拔除群組內最後一位 `isGroupAdmin` 時回傳 `LAST_ADMIN_REQUIRED`。
   * 群管正常批次更新角色後，`Users` 表正確更新且快取失效。
6. **快取防污染測試**：確認 `cal_month_*` 共享快取中不含 `isGroupAdmin`、`isAdmin` 與 `capabilities`。
7. **`Backup.js` 單元測試**：驗證 `normalizeSheetValues_`、`rowsToCsv_`（含逗號/引號/換行 RFC 4180 跳脫）與 `sanitizeBackupFileName_` 行為正確，且不實際觸發 `MailApp.sendEmail`。

### 7.2 Playwright 前端 UI 測試（`tests/e2e-ui.spec.js`）
在現有 6 項測試基礎上更新 Mock Payload（補上 `groupName`、`isGroupAdmin`、10 個 `capabilities`）並新增以下情境：
1. **群組名稱與多群組選擇器顯示**：驗證 Topbar 與群組切換 Modal 正確顯示真實群組名稱與角色標籤，無截斷或 hash 尾碼。
2. **`pending` 成員降級畫面**：驗證一般 `pending` 成員只看到等待指派提示，看不到月曆、排課與成員管理按鈕。
3. **群管（含剛登記的 `pending + isGroupAdmin`）成員管理流程**：驗證點擊 `👥 成員` 開啟 Modal、修改成員角色與群管核取方塊、點擊「儲存變更」時按鈕鎖定防連點並正確送出 `apiBatchUpdateGroupMembers` Payload。
4. **非群管權限隔離**：驗證一般 `student` 與一般 `trainer`（`canManageMembers: false`）畫面完全不渲染 `👥 成員` 按鈕。

---

## 8. 驗收標準與部署檢查清單

1. **靜態與安全檢查**：
   * `gas/` 內無 `import`/`export`/`require`/`module.exports`，全部檔案為 UTF-8 無 BOM + LF 換行。
   * 全專案無硬編碼 Token、Secret、Spreadsheet ID 或真實 `userId` / `groupId`。
2. **本機測試通過**：
   * 執行 `npx playwright test` 全數通過（0 failed）。
3. **GAS 推送與部署**：
   * 執行 `clasp push`（確認 `gas/Backup.js` 已同步推上雲端）。
   * 必須使用固定部署 ID 原地更新（嚴禁直接 `clasp deploy`）：
     ```bash
     clasp deploy -i "AKfycbw4y5_ZUWTYtghyreFhTnZAhU5NJgBNxJ1LQSyksSI7Fnvm4ybRVe6wR3y-4ibe1XXN8w" -d "Task 06: group RBAC, real group names, LIFF member management, and Backup.js"
     ```
4. **上線後首次初始化與回歸驗證**：
   * 於 GAS 編輯器執行一次 `initSheets()` 補齊 `Groups` 工作表與 `Users` / `Schedules` 新欄位。
   * 於測試群組輸入 `/test` 執行「一鍵全測」，確認全數通過。
   * 實機驗證：新群組拉入 Bot → 點「登記此群組」→ 進入 LIFF 開啟「👥 成員」分配身分 → 確認 1 對 1 面板顯示真實群組名稱且無多餘洗版訊息。