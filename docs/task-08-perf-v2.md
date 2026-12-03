# Task 08：首屏載入效能優化、正確性防線與精簡版 `?perf=1` 埋點

## 1. 目標與執行原則
- **目標**：在不犧牲資料正確性、權限邊界與跨群撞課防線的前提下，消除單次請求重複讀表與多群組全表掃描、導入前端唯讀秒開（SWR 持久化），並建立精簡版 `?perf=1` 效能埋點以量化優化成果。
- **遵循 SOP**：嚴格依照 `GEMINI.md` 規範，先讀 `docs/ARCHITECTURE.md` 鎖定範圍，並以現行程式碼為唯一事實來源（忽略舊 `docs/task-*.md`）。

---

## 2. 不可違反的 4 條正確性防線（Invariants）
所有優化實作必須嚴格滿足以下約束，違者視同驗收失敗：

1. **前端持久化僅供「唯讀秒開」，絕不作為授權依據**
   - 僅在 `liff.init()` 完成並核對 `decodedIdToken.sub === cached.userId` 後，才允許渲染 `localStorage` 快取畫面並解除全螢幕 Loading。
   - **未完成即時同步前鎖定寫入**：顯示快取畫面期間，所有寫入互動（預約、取消、改期、批次異動、設定、成員管理）必須維持 disabled，頂部顯示輕量「同步中...」狀態列；待 `apiGetMonthData` 即時回傳成功後才解鎖。
   - **異常立即清空**：若即時 API 回傳 `pending`、`NEED_SELECT` 或驗證失敗，立即清除該群組本地快取並切換至降級／選擇畫面。
   - 快取物件必須帶 `schemaVersion` 與 `cachedAt`，超過 24 小時或版本不符直接作廢。

2. **Token 有效性：前端不自存，後端尊重 `exp`**
   - 前端**不可**將 `idToken` 存入 `localStorage` / `sessionStorage`，每次重開 LIFF 皆透過 `liff.getIDToken()` 取得最新票據。
   - 後端 `liff_tok_{sha256(idToken)}` 快取 TTL 必須受限於 LINE 驗票回應的 `exp`：
     - `ttl = Math.min(300, Math.max(0, exp - nowSec - 5))`（保留 5 秒緩衝）；若 `ttl <= 0` 則不寫入快取。

3. **後端排課與跨群撞課：讀走快取，寫必穿透**
   - `apiGetMonthData`（讀取）可使用 `cal_month_*` 與個人跨群忙碌快取。
   - 所有寫入型 API（`apiBookSlot`、`apiCancelOrRescheduleSlot`、`apiSaveStudentMonthChanges`、`apiImportScheduleText`、`apiUndoScheduleAction`）**嚴禁**依賴快取進行業務或撞課判斷，必須維持在 `LockService` 鎖定期間直接讀取最新試算表執行 `CROSS_GROUP_CONFLICT` 雙向撞課檢核。

4. **GAS 請求層級快取：嚴防熱實例跨請求汙染**
   - 任何掛在全域記憶體的 Request-scoped cache，必須在 `doPost` / `doGet` 入口**強制重置初始化**，並在 `finally` 區塊**強制清空**，杜絕熱實例（warm instance）跨請求洩漏他人資料。

---

## 3. 3 項核心效能優化規格

### 3.1 消除單次請求重複全表掃描 `Users`（4–5 次 → 0–1 次）
- **請求層級快取（`SheetRepo.js` / `Main.js`）**：建立請求生命週期內的記憶體快取（如 `resetRequestCache()` / `clearRequestCache()`），涵蓋單次請求內的 `Users` 查詢與群組解析結果，避免 `Main.js` 與 `CalendarApi.js` 重複掃表。
- **`getUser(groupId, userId)` 改走快取**：優先從既有的 `users_{groupId}`（TTL 300s）查找，不再直接 `Users.getDataRange().getValues()`。
- **`getUserActiveGroups(userId)` 補上快取**：新增 `ugrps_{userId}`（TTL 300s），於任何成員身分／狀態異動時（`invalidateUserCache`、靜默建檔、`registerGroup`、`batchUpdateGroupMembers`、群組重置）同步清除。

### 3.2 補齊多群組跨群忙碌快取與熱快取強化
- **跨群忙碌時段快取**：
  - 新增 `busy_{userId}_{yyyy-MM}`（TTL 300s），儲存該使用者於該月份跨群的 `BOOKED` 時段摘要。
  - 當 `apiGetMonthData` 命中 `cal_month_{groupId}_{yyyy-MM}` 時，直接讀取 `busy_{userId}_{yyyy-MM}` 組合 `myBusySlots`，達成熱快取命中時 **0 次 `Schedules` 試算表讀取**。
  - **失效策略**：任何會異動 `Schedules` 的寫入操作（預約、改期、取消、批次異動、匯入、復原、清空）呼叫 `invalidateMonthCache(groupId, monthStr)` 時，同步清除該群組所有 active 成員對應月份的 `busy_{uid}_{yyyy-MM}`（若改期跨月則清除新舊兩月）。
- **延長月快取與補齊週覆寫快取**：
  - `cal_month_{groupId}_{yyyy-MM}` TTL 由 `60s` 調整為 `300s`（因所有寫入點皆已具備主動失效機制）。
  - 新增 `WeeklyOverrides` 快取鍵（如 `wov_{groupId}`，TTL 300s），於 `saveStudentMonthChanges` / `invalidateConfigCache` / `invalidateGroupCache` 時失效。

### 3.3 前端 `localStorage` 持久化秒開（SWR）
- 儲存鍵名：`lazy_booking_cache_v1_{groupId}_{yyyy-MM}`（可搭配簡易 LRU 或上限 6 筆避免塞滿 `localStorage`）。
- 流程：
  1. `initApp()` 完成 `liff.init()` 並取得 `userId`（`getDecodedIDToken().sub`）與 `groupId` 後，立即檢查本地快取。
  2. 若命中且符合防線 1（未過期、`schemaVersion` 與 `userId` 相符），立刻以唯讀鎖定模式呼叫 `applyMonthData(cached.payload, { fromCache: true })` 關閉全螢幕 Loading，並於頂部顯示「同步中...」。
  3. 同步發起真實 `apiGetMonthData`；成功後覆寫 `localStorage`、更新畫面並解鎖所有操作按鈕；若發生權限降級或錯誤則依防線 1 清空快取並導向正確狀態。
- `index.html` 中外部 LIFF SDK 視相容性加上 `defer`（若 `app.js` 已在 `DOMContentLoaded` 執行則確保不影響初始化順序）。

---

## 4. 精簡版 `?perf=1` 效能埋點（前後端耗時 + 讀表次數）

### 4.1 開關與零干擾
- **前端**：僅當 URL 含 `?perf=1` 或 `localStorage['lazy_booking_perf'] === '1'` 時啟用；API 請求 body 附加 `perf: true`。
- **預設關閉時**：後端回應**不可**含 `_perf` 欄位，前端不渲染診斷 UI。

### 4.2 後端 `_perf` 結構（僅在 `perf: true` 時附加）
- `coldStart` (`boolean`)：以檔案全域旗標偵測是否為冷啟動。
- `serverTotalMs` (`number`)：從 `doPost` 進入到輸出 JSON 的總耗時。
- `authMs` (`number`)：驗票與權限解析耗時。
- `sheetReads` (`Array<{ sheet: string, rows: number, ms: number }>`)：在 `SheetRepo.js` 實際觸發試算表讀取時記錄，用來直接驗證熱快取是否達到 0 讀表。
- `cacheHits` (`object`)：記錄關鍵快取（如 `liff_tok`、`users`、`ugrps`、`cal_month`、`busy`、`wov`）為 `HIT` 或 `MISS`。

### 4.3 前端計時與手機端匯出 UI（僅 `?perf=1` 顯示）
- 記錄關鍵節點（ms）：`liffInitMs`、`cachePaintMs`（若有命中本地快取）、`apiClientMs`、`serverTotalMs`、`networkOverheadMs`（`apiClientMs - serverTotalMs`）、`totalInteractiveMs`（可操作總時間）。
- 右下角顯示輕量浮動按鈕（如 `⏱ 1.2s`），點擊展開面板顯示耗時摘要與讀表清單，提供**「複製 Markdown 報告」**按鈕（含 `textarea` fallback 以相容 LINE 內建瀏覽器）。
- **隱私邊界**：`_perf` 與報告嚴禁輸出任何 `userId`、`groupId`、`idToken`、姓名或備註文字，僅輸出毫秒數、工作表名稱、列數與 `HIT/MISS`。

---

## 5. 驗收標準與收尾
1. **GAS 單元測試（`gas/Tests.js`）**：
   - 驗證 `liff_tok_*` 快取 TTL 不超過 Token `exp` 剩餘時間。
   - 驗證 `Users` / `ugrps` / `busy` / `wov` 快取在對應寫入或成員異動後正確失效。
   - 驗證寫入 API 撞課檢核不依賴快取。
   - 驗證未帶 `perf` 不回 `_perf`；帶 `perf: true` 時回傳完整 `_perf` 且不含敏感個資，且熱快取二次查詢 `apiGetMonthData` 時 `sheetReads.length === 0`。
   - 既有測試全數通過。
2. **Playwright E2E 測試（`tests/e2e-ui.spec.js`）**：
   - 驗證有本地快取時先呈現唯讀畫面（寫入按鈕 disabled + 同步中提示），待 API 回傳後解鎖。
   - 驗證 API 回傳 `pending` 或 `userId` 不符時，本地快取被清空且不顯示舊資料。
   - 驗證預設網址無 `?perf=1` 浮動按鈕；帶 `?perf=1` 時可展開面板並產生 Markdown 報告。
   - 既有測試全數通過。
3. **同步架構地圖（SOP 強制收尾）**：
   - 更新 `docs/ARCHITECTURE.md` 的第 2 節（前端首屏載入流程）與第 5 節（新增 `ugrps_*`、`busy_*`、`wov_*`、`lazy_booking_cache_v1_*` 及 `cal_month_*` TTL 調整），保持總行數在 200 行以內。