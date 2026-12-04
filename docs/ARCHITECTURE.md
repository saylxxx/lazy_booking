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
| `CalendarApi.js` | 月曆查詢、預約／改期／取消、學生批次異動、排課設定、教練符號、課表匯出／預檢匯入、復原、成員管理、臨時教練代排／綁定轉移與跨群總課表／雙向撞課檢核。 |
| `FlexCards.js` | LINE Flex Message 單卡與 Carousel 建構器（入口、登記、群組選擇、1 對 1 主面板、排課輪播、扣課／堂數／明細卡片）。 |
| `SheetRepo.js` | Google Sheets 讀寫、Schedules 局部寫入引擎、跨群排課／撞課查詢、LINE API 呼叫、權限能力矩陣、`CacheService` 管理與日期工具。 |
| `Tests.js` | 內建沙盒自測（`runSelfTests` 支援 `{start, end}` 分批與獨立清場、`apiRunSelfTestsBatch`），零 LINE 推播並自動清場。 |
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

1. **資源載入**：`index.html` 載入 `style.css`，並以 `defer` 依序載入外部 `liff/edge/2/sdk.js`、`config.js`、`app.js`（不阻斷 HTML 解析）。
2. **LIFF 初始化與驗身**：`DOMContentLoaded` → `initApp()` 檢查 `?perf=1`／`localStorage['lazy_booking_perf']` → `await liff.init({ liffId })` → 未登入或無 ID Token 時導向 `liff.login()` → `idToken` 僅存記憶體，並透過 `getDecodedIDToken().sub` 取得 `decodedUserId`。
3. **群組 ID 與唯讀秒開（SWR）**：`resolveInitialGroupId()` 依序取 URL `?groupId=` → `liff.getContext().groupId` → `localStorage['lazy_booking_last_group']`。若命中 `lazy_booking_cache_v1_{groupId}_{yyyy-MM}` 且 `schemaVersion`、24h TTL、`decodedUserId === cached.userId` 皆相符，立刻以唯讀模式渲染（關閉 Loading、鎖定所有寫入按鈕、頂部顯示同步狀態列）。
4. **即時 API 請求**：透過 `callGasApi('apiGetMonthData', { monthStr: '', autoJump: true })` 以 `POST text/plain` 呼叫 `GAS_API_URL`（20s 逾時；`?perf=1` 時附加 `perf: true`）。
5. **後端驗證與組裝**：`doPost` 入口重置請求快取、`finally` 清空 → `handleCalendarApiPost()` 驗證 `idToken`（TTL 受 `exp` 限制）→ 靜默報到 → 依請求快取與 `ugrps_*`/`users_*`/`cal_month_*`/`busy_*`/`wov_*` 組裝回應（熱快取命中 0 讀表；僅 `perf: true` 回傳無個資 `_perf`）。
6. **解鎖與背景作業**：即時回傳成功後解鎖寫入按鈕、覆寫持久化快取並延遲 `1800ms` 預載下月；若回傳 `pending`、`NEED_SELECT`、驗證失敗或異常，立即清除該群組本地快取並切換降級／選擇畫面。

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
| `getTempCoaches` (`apiGetTempCoaches`) | 讀取 | `groupId?`, `monthStr?` | `canManageMembers` | `apiGetTempCoaches` |
| `createTempCoach` (`apiCreateTempCoach`) | 寫入 | `displayName`, `emoji?`, `currentMonthStr?` | `canManageMembers` | `apiCreateTempCoach` |
| `deleteTempCoach` (`apiDeleteTempCoach`) | 寫入 | `tempCoachId`, `currentMonthStr?` | `canManageMembers` | `apiDeleteTempCoach` |
| `adminAssignSlot` (`apiAdminAssignSlot`) | 寫入 | `date`/`dateStr`, `hour`, `targetCoachId`（空值轉取消） | `canManageMembers` | `apiAdminAssignSlot` |
| `adminUnassignSlot` (`apiAdminUnassignSlot`) | 寫入 | `date`/`dateStr`, `hour` | `canManageMembers` | `apiAdminUnassignSlot` |
| `bindTempCoach` (`apiBindTempCoach`) | 寫入 | `tempCoachId`, `realCoachId`, `monthStr?`（預設當月） | `canManageMembers` | `apiBindTempCoach` |
| `runSelfTestsBatch` (`apiRunSelfTestsBatch`) | 診斷 | `start?`, `end?`, `softTimeoutMs?`（預設 90s） | `canUseTestTools`（拒回脫敏 `authDebug`） | `apiRunSelfTestsBatch` |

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

### 後端 `CacheService.getScriptCache()` 與請求層級快取
| Key 命名規則 | TTL | 失效時機 / 備註 |
|---|---|---|
| `cal_month_{groupId}_{yyyy-MM}` | `300s` | `invalidateMonthCache()`（排課異動、扣課／沖銷、設定、符號、成員更新、清空）；限 <98KB，僅存群組共享資料 |
| `busy_{userId}_{yyyy-MM}` | `300s` | `invalidateMonthCache()` 同步清除全群 active 成員該月鍵、`invalidateUserBusyCache()`；僅供讀取，寫入撞課必穿透 |
| `ugrps_{userId}` | `300s` | `invalidateUserCache()`、`invalidateGroupCache()`、`syncGroupName()`、群組登記／重置；寫入撞課必穿透 |
| `wov_{groupId}` | `300s` | `upsertWeeklyMax()`、`batchUpsertWeeklyMax()`、`invalidateConfigCache()`、`invalidateGroupCache()`；寫入檢核必穿透 |
| `liff_tok_{sha256(idToken)}` | `≤300s` | `min(300, max(0, exp - now - 5))`，`≤0` 不寫入；快取 LINE ID Token 驗票結果 |
| `req_{reqId}` | `300s` | 自然過期；寫入型 API 冪等回應快取（<90KB，不含 `_perf`） |
| `evt_{webhookEventId}` | `300s` | 自然過期；LINE Webhook 事件去重 |
| `undo_{undoId}` | `600s` | 執行復原後 `remove` 或過期；單次操作復原快照 |
| `users_{groupId}` | `300s` | `invalidateUserCache()` / `invalidateGroupCache()`；`getUser()` 優先查找此快取 |
| `cfg_{groupId}` / `courses_{groupId}` | `300s` | `invalidateConfigCache()` / `invalidateGroupCache()` |
| `grp_rec_{groupId}` / `grp_name_{groupId}` | `3600s` / `21600s` | `invalidateGroupRecordCache()` / `invalidateGroupCache()`；群名查無時負快取 `600s` |
| `active_grp_{userId}` | `21600s` | 切換或指定群組覆寫、`clearUserPreferredGroup()` |
| `pb_lock_{userId}_{hash16}` | `3s` | 自然過期；1 對 1 Postback 防連點 |
| `add_course_{groupId}_{userId}` | `300s` | 送出專項名稱或取消時 `remove` |
| `cal_sess_{uuid}` / `self_tests_running_lock` | `21600s` / `150s` | 舊版月曆連結備援 / 後端自測互斥鎖（`/test` 與 `runSelfTestsBatch` 共用，結束 `finally` 移除） |

- **請求層級快取（`_REQ_CACHE`）**：於 `doGet`/`doPost`（及直呼 `handleCalendarApiPost`）入口 `resetRequestCache()`、`finally` 強制 `clearRequestCache()`，涵蓋單次請求內 `Users`、群組解析、群名、設定與週覆寫。
- **前端快取**：記憶體 `state.monthCache[yyyy-MM]`；`localStorage['lazy_booking_cache_v1_{groupId}_{yyyy-MM}']`（`schemaVersion: 1`、24h TTL、LRU 上限 6 筆、僅供唯讀秒開，不含 `idToken`）；`localStorage['lazy_booking_last_group']`；`localStorage['lazy_booking_perf']`。

### `LockService.getScriptLock()` 使用位置
- **`tryLock(15000)`**：`Main.js` `doPost()`（Webhook 事件迴圈）、`Backup.js` `runWeeklyBackup()`。
- **`tryLock(10000)`**：`CalendarApi.js`（`apiUndoScheduleAction`、`apiSaveMyEmoji`、`apiSaveStudentMonthChanges`、`apiSaveScheduleSettings`、`apiBookSlot`、`apiCancelOrRescheduleSlot`、`apiImportScheduleText`、`apiCreateTempCoach`、`apiDeleteTempCoach`、`apiAdminAssignSlot`、`apiAdminUnassignSlot`、`apiBindTempCoach`）；`SheetRepo.js`（`registerGroup`、`syncGroupName`、`isGroupRegistered` 懶遷移、`batchUpdateGroupMembers`）。

---

## 6. 身分與群組 RBAC 規則

- **群組登記與靜默入列**：群組須於 `Groups` 登記（`register_group` 或舊群 `isGroupRegistered` 懶遷移），首位登記者為 `is_group_admin = true`（初始 `role = pending`）；其他成員經進群、發言、報到或帶 `groupId` 開 LIFF 靜默入列為 `pending`。
- **能力分層（`resolveUserCapabilities(role, isGroupAdmin, isSystemAdmin, isTestGroup)`）**：
  - `role === 'student'`：`canManageSchedule`、`canManageLedger`、`canExportSchedule`。
  - `role === 'trainer'`：`canBookSlots`、`canSetEmoji`、`canExportSchedule`。
  - `role === 'pending'`：無排課／帳務權限（前端進降級畫面，後端不回傳敏感課表與備註）。
  - `isGroupAdmin === true`：`canManageMembers`、`canSyncGroupInfo`；群組至少須保留 1 位群管（`LAST_ADMIN_REQUIRED`）。
  - `isSystemAdmin`（`ADMIN_USER_IDS`）：跨群具 `canManageMembers`、`canSyncGroupInfo`、`canPreviewTrainerView`、`canResetGroupData`；於 `TEST_GROUP_ID` 另開 `canUseTestTools`（`/test` 工具列）。
- **多群組與雙向撞課**：群組解析依序為「請求 `groupId` → 唯一群組 → `active_grp_{userId}` → `NEED_SELECT`」；開課、預約、改期、匯入、代排皆強制檢核跨群組 `BOOKED` 衝突（`CROSS_GROUP_CONFLICT`，禁止繞過）。
- **臨時教練代表（`TEMP_COACH_*`）**：寫入 `Users`（`role='trainer'`、`is_group_admin=false`），排除於成員權限管理與懶遷移外；`pushMessages`／`replyMessages` fallback／`fetchGroupMemberName` 遇 `TEMP_COACH_*` 一律安全略過；`bindTempCoach` 以 `monthStr` 按月合併轉移（保留真實教練既有課表、穿透快取僅檢核該月今天及未來同群＋跨群衝堂），待全期無殘留課表（`remainingCount === 0`）才移除虛擬列。
