# lazy_booking 架構地圖

> 現行程式碼結構、介面、資料模型與權限總覽（僅記介面、資料流與鍵名，不記實作細節與變更日誌）。

## 1. 檔案職責總覽

### 後端 `gas/`（GAS 全域命名空間）
| 檔案 | 核心職責 |
|---|---|
| `appsscript.json` | GAS 執行環境設定（V8、`Asia/Taipei`、`api.line.me` 白名單、匿名 WebApp）。 |
| `Config.js` | 工作表常數 `SHEETS`、預設課程 `DEFAULT_COURSES`、`initSheets()` 表頭初始化。 |
| `Main.js` | `doGet`（LIFF 導引頁）、`doPost`（Calendar API / LINE Webhook 分流）、API 路由、ID Token／舊簽章驗身與寫入冪等防重。 |
| `LineHandler.js` | LINE 群組與 1 對 1 Webhook 路由、群組登記／靜默報到、扣課／沖銷與測試群 `/test` 工具列。 |
| `CalendarApi.js` | 月曆查詢、預約／改期／取消、學生批次異動、排課設定、教練符號、課表匯出／預檢匯入、復原、成員管理與跨群個人總課表／雙向撞課檢核。 |
| `FlexCards.js` | LINE Flex Message 單卡與 Carousel 建構器（入口、登記、群組選擇、1 對 1 主面板、排課輪播、扣課／堂數／明細卡片）。 |
| `SheetRepo.js` | Google Sheets 讀寫、Schedules 局部寫入引擎、跨群排課／撞課查詢、LINE API 呼叫、權限能力矩陣、`CacheService` 管理與日期工具。 |
| `Tests.js` | 內建沙盒自測腳本（`runSelfTests`），零 LINE 推播並於結束後自動清場。 |
| `Backup.js` | `runWeeklyBackup()` 定期匯出全試算表 CSV/JSON 打包 ZIP 並經 `MailApp` 寄送。 |

### 前端 `web/`（GitHub Pages 靜態 LIFF 單頁）
| 檔案 | 核心職責 |
|---|---|
| `index.html` | LIFF 頁面骨架（Topbar、排課清單／月曆視圖／我的總課表三頁籤、pending 降級畫面、各操作 Modal 與 Toast）。 |
| `config.js` | 執行期組態 `window.APP_CONFIG`（`LIFF_ID`、`GAS_API_URL`）。 |
| `app.js` | LIFF v2 驗證初始化、`callGasApi` 統一通訊層、前端月快取（SWR）與下月預載、單格樂觀更新／回滾、RBAC UI 與跨群總課表／撞課阻擋。 |
| `style.css` | RWD 行動版面、月曆格／清單／Modal／同步列與撞課提示樣式。 |

### 指令碼屬性（`PropertiesService.getScriptProperties()`）
- `LINE_CHANNEL_ACCESS_TOKEN`、`LINE_LOGIN_CHANNEL_ID`、`LIFF_ID`、`BOT_BASIC_ID`、`ADMIN_USER_IDS`、`TEST_GROUP_ID`、`DEVICE_SIGN_SECRET`、`BACKUP_EMAIL`。

---

## 2. 前端首屏載入流程

1. **資源載入**：`index.html` 依序載入 `style.css`、同步外部 `liff/edge/2/sdk.js`、`config.js`、頁尾 `app.js`。
2. **LIFF 初始化與驗身**：`DOMContentLoaded` → `initApp()` 顯示全螢幕 Loading → `await liff.init({ liffId })` → 未登入或無 ID Token 時導向 `liff.login()` → 取得 `idToken` 存入 `state.idToken`。
3. **群組 ID 解析**：`resolveInitialGroupId()` 依序取 URL `?groupId=` → `liff.getContext().groupId` → `localStorage['lazy_booking_last_group']`。
4. **首次 API 請求**：`loadMonth('', true)` 透過 `callGasApi('apiGetMonthData', { monthStr: '', autoJump: true })` 以 `POST text/plain` 呼叫 `GAS_API_URL`（20s 逾時）。
5. **後端驗證與組裝**：`handleCalendarApiPost()` 驗證 `idToken` → 若帶入已登記 `groupId` 且非 active 則靜默建檔為 `pending` → 解析使用者作用中群組（多群未定回 `NEED_SELECT`）→ `apiGetMonthData()` 處理教練跳月、讀／建 `cal_month_*` 快取並動態附加 `myBusySlots`。
6. **畫面渲染與背景作業**：`applyMonthData()` 依身分選初始頁籤（`pending` 降級頁／學生 `calendar`／教練 `overview`）→ `renderAll()` 繪製並關閉 Loading → 寫入 `state.monthCache` → 延遲 `1800ms` 預載下月（`scheduleNextMonthPrefetch`）；若帶 `?openTab=members` 且具管理權則自動開啟成員管理 Modal。

---

## 3. API Action 清單

- **HTTP 入口**：`GET`（`doGet`）回傳 LIFF 導引頁；`POST`（`doPost`）依 body 含 `action`/`apiAction` 分流至 Calendar API，含 `events[]` 分流至 LINE Webhook。
- **共通驗證**：所有 Calendar API 皆為 `POST`（`text/plain` JSON），支援短名與 `api*` 別名，須帶有效 `idToken`（或舊版 `groupId+userId+sig`）；寫入型帶 `reqId` 享 300s 冪等快取。

| Action（別名） | 類型 | 核心參數 | 權限要求 | 對應函式 |
|---|---|---|---|---|
| `getMonthData` (`apiGetMonthData`) | 讀取 | `groupId?`, `monthStr?`, `autoJump?`, `includeExportText?` | 群組 active 成員（`pending` 僅回權限與設定） | `apiGetMonthData` |
| `getPersonalSchedule` (`apiGetPersonalSchedule`) | 讀取 | `yearMonth` / `monthStr?` | 已驗證使用者（支援 `NEED_SELECT` 直呼） | `apiGetPersonalSchedule` |
| `getExportText` (`apiGetExportText`) | 讀取 | `groupId?`, `yearMonth` / `monthStr?` | `canExportSchedule` | `apiGetExportText` |
| `saveStudentMonthChanges` (`apiSaveStudentMonthChanges`) | 寫入 | `monthStr`, `weeklyOverrides`, `dailyMax`, `changes[]`, `notifyGroup` | `canManageSchedule` | `apiSaveStudentMonthChanges` |
| `saveScheduleSettings` (`apiSaveScheduleSettings`) | 寫入 | `startHour`, `endHour`, `defaultWeeklyMax`, `dailyMax`, `trainerEmojis`, `currentMonthStr` | `canManageSchedule` | `apiSaveScheduleSettings` |
| `saveMyEmoji` (`apiSaveMyEmoji`) | 寫入 | `emoji`, `currentMonthStr` | `canSetEmoji` | `apiSaveMyEmoji` |
| `bookSlot` (`apiBookSlot`) | 寫入 | `monthStr`, `dateStr`, `hour` | `canBookSlots` 或 `canPreviewTrainerView` | `apiBookSlot` |
| `cancelOrReschedule` (`apiCancelOrRescheduleSlot`) | 寫入 | `monthStr`, `oldDate`, `oldHour`, `newDate?`, `newHour?` | 原預約教練或 `canManageSchedule` | `apiCancelOrRescheduleSlot` |
| `importScheduleText` (`apiImportScheduleText`) | 寫入 | `monthStr`, `rawText`, `dryRun` | `canManageSchedule` | `apiImportScheduleText` |
| `undoScheduleAction` (`apiUndoScheduleAction`) | 寫入 | `undoId`, `monthStr` | 原操作者或 `canManageSchedule` | `apiUndoScheduleAction` |
| `getGroupMembers` (`apiGetGroupMembers`) | 讀取 | `groupId?` | `canManageMembers` | `apiGetGroupMembers` |
| `batchUpdateGroupMembers` (`apiBatchUpdateGroupMembers`) | 寫入 | `updates[{userId, role, isGroupAdmin}]` | `canManageMembers` | `apiBatchUpdateGroupMembers` |
| `syncGroupName` (`apiSyncGroupName`) | 寫入 | `groupId?` | `canSyncGroupInfo` | `apiSyncGroupName` |

---

## 4. Google Sheets Schema

| 工作表 (`SHEETS.*`) | 關鍵欄位（依欄序） | 用途說明 |
|---|---|---|
| `Groups` | `group_id`, `group_name`, `status`, `owner_user_id`, `created_at`, `updated_at` | 群組登記主檔與真實群名 |
| `Users` | `group_id`, `user_id`, `display_name`, `role`, `status`, `updated_at`, `avatar_emoji`, `is_group_admin` | 群組成員身分（`pending`/`student`/`trainer`、`active`/`left`）與群管旗標 |
| `Courses` | `group_id`, `course_name`, `is_pool`, `low_threshold`, `is_active` | 專項課程與通用堂數池設定 |
| `Ledger` | `tx_id`, `timestamp`, `group_id`, `user_id`, `operator_name`, `tx_type`, `course_name`, `delta`, `note`, `ref_tx_id`, `schedule_id`, `webhook_event_id` | 堂數流水帳（購課、扣課、代扣轉帳、調整、沖銷） |
| `ErrorLogs` | `timestamp`, `group_id`, `event_type`, `error_message`, `raw_payload` | 系統例外與 LINE API 錯誤紀錄 |
| `ScheduleConfig` | `group_id`, `start_hour`, `end_hour`, `default_weekly_max`, `daily_max`, `fixed_blocks_json` | 群組營業時段與預設週／日堂數上限 |
| `WeeklyOverrides` | `group_id`, `week_start`, `max_sessions` | 特定週次（週日起算）堂數上限覆寫 |
| `Schedules` | `schedule_id`, `group_id`, `date`, `hour`, `status`, `trainer_id`, `trainer_name`, `course_name`, `updated_at`, `deducted_tx_id`, `student_ids` | 排課時段（`OPEN`/`BOOKED`/`BLOCKED`/`DAY_NOTE`、`hour=-1` 表日備註）與關聯學生 |

---

## 5. 快取與鎖定機制

### 後端 `CacheService.getScriptCache()`
| Key 命名規則 | TTL | 失效時機 / 備註 |
|---|---|---|
| `cal_month_{groupId}_{yyyy-MM}` | `60s` | `invalidateMonthCache()`（排課異動、扣課／沖銷、設定、符號、成員更新、清空）；限 <98KB，僅存群組共享資料 |
| `liff_tok_{sha256(idToken)}` | `300s` | 自然過期；快取 LINE ID Token 驗證結果 |
| `req_{reqId}` | `300s` | 自然過期；寫入型 API 冪等回應快取（<90KB） |
| `evt_{webhookEventId}` | `300s` | 自然過期；LINE Webhook 事件去重 |
| `undo_{undoId}` | `600s` | 執行復原後 `remove` 或過期；單次操作復原快照 |
| `users_{groupId}` | `300s` | `invalidateUserCache()` / `invalidateGroupCache()`（`user_{gid}_{uid}` 僅作清除相容，`getUser` 未讀快取） |
| `cfg_{groupId}` / `courses_{groupId}` | `300s` | `invalidateConfigCache()` / `invalidateGroupCache()` |
| `grp_rec_{groupId}` / `grp_name_{groupId}` | `3600s` / `21600s` | `invalidateGroupRecordCache()` / `invalidateGroupCache()`；群名查無時負快取 `600s` |
| `active_grp_{userId}` | `21600s` | 切換或指定群組覆寫、`clearUserPreferredGroup()` |
| `pb_lock_{userId}_{hash16}` | `3s` | 自然過期；1 對 1 Postback 防連點 |
| `add_course_{groupId}_{userId}` | `300s` | 送出專項名稱或取消時 `remove` |
| `cal_sess_{uuid}` / `test_run_all_lock_{groupId}` | `21600s` / `60s` | 舊版月曆連結備援 / `/test` 全測防重（結束 `finally` 移除） |

- **前端快取**：`state.monthCache[yyyy-MM]`（記憶體 SWR，寫入後依 `affectedMonths` 或全清失效）、`localStorage['lazy_booking_last_group']`。

### `LockService.getScriptLock()` 使用位置
- **`tryLock(15000)`**：`Main.js` `doPost()`（Webhook 事件迴圈）、`Backup.js` `runWeeklyBackup()`。
- **`tryLock(10000)`**：`CalendarApi.js`（`apiUndoScheduleAction`、`apiSaveMyEmoji`、`apiSaveStudentMonthChanges`、`apiSaveScheduleSettings`、`apiBookSlot`、`apiCancelOrRescheduleSlot`、`apiImportScheduleText`）；`SheetRepo.js`（`registerGroup`、`syncGroupName`、`isGroupRegistered` 懶遷移、`batchUpdateGroupMembers`）。

---

## 6. 身分與群組 RBAC 規則

- **群組登記與靜默入列**：群組須於 `Groups` 登記（`register_group` 或舊群 `isGroupRegistered` 懶遷移），首位登記者為 `is_group_admin = true`（初始 `role = pending`）；其他成員經進群、發言、報到或帶 `groupId` 開 LIFF 靜默入列為 `pending`。
- **能力分層（`resolveUserCapabilities(role, isGroupAdmin, isSystemAdmin, isTestGroup)`）**：
  - `role === 'student'`：`canManageSchedule`、`canManageLedger`、`canExportSchedule`。
  - `role === 'trainer'`：`canBookSlots`、`canSetEmoji`、`canExportSchedule`。
  - `role === 'pending'`：無排課／帳務權限（前端進降級畫面，後端不回傳敏感課表與備註）。
  - `isGroupAdmin === true`：`canManageMembers`、`canSyncGroupInfo`；群組至少須保留 1 位群管（`LAST_ADMIN_REQUIRED`）。
  - `isSystemAdmin`（`ADMIN_USER_IDS`）：跨群具 `canManageMembers`、`canSyncGroupInfo`、`canPreviewTrainerView`、`canResetGroupData`；於 `TEST_GROUP_ID` 另開 `canUseTestTools`（`/test` 工具列）。
- **多群組與雙向撞課**：群組解析依序為「請求 `groupId` → 唯一群組 → `active_grp_{userId}` → `NEED_SELECT`」；開課、預約、改期、匯入皆強制檢核跨群組 `BOOKED` 衝突（`CROSS_GROUP_CONFLICT`，禁止繞過）。
