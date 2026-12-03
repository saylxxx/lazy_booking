# lazy_booking 專案常駐開發規範

## 1. 專案架構與目錄邊界
* **`gas/`**：Google Apps Script 後端程式碼（`clasp` 同步根目錄）。僅放 `.js`、`.html`、`appsscript.json` 與本機的 `.clasp.json`。
* **`web/`**：GitHub Pages 靜態前端與 LINE LIFF 頁面（純 HTML/CSS/Vanilla JS）。
* **`docs/`**：技術規格與開發任務文件（Markdown）。**嚴禁將 `.md` 文件放入 `gas/`**。

---

## 2. Google Apps Script (GAS) 執行環境鐵律
* **全域命名空間**：GAS 雲端環境將所有 `.js` 檔案視為同一個全域作用域。**嚴禁使用 `import`、`export`、`require()` 或 `module.exports`**。
* **檔案編碼與換行**：所有新建與修改的檔案必須使用 **UTF-8** 編碼與 **LF** 換行符號。
* **頂部宣告**：`gas/Config.js` 頂部必須保留 `/** @OnlyCurrentDoc */` 註解，避免要求過大的雲端硬碟權限。
* **8 模組職責邊界**（新增或修改函式必須歸位，不可隨意混寫）：
  1. `Config.js`：工作表名稱常數（`SHEETS`）、預設課程（`DEFAULT_COURSES`）、資料表初始化（`initSheets`）。
  2. `Main.js`：`doGet`、`doPost` Web 進入點、API 路由分發、身分與簽章驗證。
  3. `LineHandler.js`：LINE Webhook 事件路由、群組與 1 對 1 私訊分流、Postback 扣課與沖銷業務邏輯。
  4. `CalendarApi.js`：月曆資料查詢、預約/改期/取消、批次變更儲存、課表文字匯出與匯入、群組成員管理 API。
  5. `FlexCards.js`：所有 LINE Flex Message 卡片與輪播 JSON 建構器。
  6. `SheetRepo.js`：所有 `SpreadsheetApp` 讀寫操作、`CacheService` 管理、`UrlFetchApp` 呼叫 LINE API、日期與通用工具函式。
  7. `Tests.js`：自動化測試腳本（`runSelfTests`）。
  8. `Backup.js`：每週定期匯出全試算表 CSV/JSON 並以 `MailApp` 寄送 ZIP 備份。

---

## 3. Google Sheets 效能與併發安全規範
* **禁止迴圈讀寫儲存格**：讀取或寫入資料表時，一律使用 `getValues()` / `setValues()` 進行陣列批次操作；嚴禁在 `for` 或 `forEach` 迴圈內逐列呼叫 `getRange().getValue()` 或 `setValue()`。
* **異動操作必須上鎖**：凡涉及扣課、沖銷、新增/取消預約、群組登記與成員權限批次更新等寫入操作，必須使用 `LockService.getScriptLock()`（建議 `tryLock(10000)`）防止多人同時點擊造成資料覆寫或重複扣課。
* **快取失效一致性**：修改設定、使用者資料或群組狀態後，必須同步呼叫對應的 `invalidate*Cache()` 清除 `CacheService` 舊資料。

---

## 4. LINE Messaging API 與資安防雷（Public Repo 準備）
* **零硬編碼機密（Zero Hardcoded Secrets）**：因為前端將託管於公開的 GitHub Pages，**嚴禁在任何 `.js`、`.html` 或 `.md` 檔案中寫死** LINE Channel Access Token、Channel Secret、Spreadsheet ID、Script ID 或真實使用者的 `userId` / `groupId`。所有機密一律透過 `PropertiesService.getScriptProperties()` 讀取。
* **版控排除**：嚴禁將 `gas/.clasp.json` 加入 Git 追蹤。
* **Flex Message 限制**：Carousel 輪播最多 12 張 Bubble，單一 Text 元件不可為空字串 `""`，避免 LINE API 回傳 `400 Bad Request`。

---

## 5. AI 協作與部署防呆規則
* **禁止省略程式碼**：修改檔案時必須輸出完整可執行程式碼，**嚴禁使用 `// ...其餘保持不變` 或 `// TODO` 省略既有函式**。
* **固定部署 ID 原地更新**：執行 GAS 部署時，**必須使用 `-i` 指定現有正式部署 ID**，嚴禁直接執行無參數的 `clasp deploy`（否則會產生新網址導致 LINE Webhook 斷線）：
  ```bash
  clasp deploy -i "AKfycbw4y5_ZUWTYtghyreFhTnZAhU5NJgBNxJ1LQSyksSI7Fnvm4ybRVe6wR3y-4ibe1XXN8w" -d "<commit message>"
  ```

---

## 開發與文件演進 SOP
1. **事實來源優先序**：`現行程式碼` > `docs/ARCHITECTURE.md` > `docs/task-*.md`。
   - `docs/task-*.md` 僅為歷史需求紀錄，實作時一律以現行程式碼為準，勿依舊 task 推測現況。
2. **任務執行流程**：
   - **讀圖定位**：先讀 `docs/ARCHITECTURE.md` 鎖定影響範圍，再精準讀取相關程式碼，避免全專案盲掃。
   - **實作與驗證**：完成修改後，必須執行對應的 GAS 測試與 Playwright E2E 測試並確認全數通過。
   - **同步地圖（強制收尾）**：僅當本次改動涉及「新增/修改 API Action、試算表欄位、快取鍵、環境變數、或核心檔案職責」時，才同步更新 `docs/ARCHITECTURE.md`。
3. **地圖撰寫紀律**：
   - `docs/ARCHITECTURE.md` 嚴格保持精簡（200 行以內），只記介面、資料流與鍵名，不寫實作細節與變更日誌。
