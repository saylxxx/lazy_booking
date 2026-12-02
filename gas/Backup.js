/**
 * 每週定期將目前試算表所有工作表匯出為 CSV 與 JSON，打包成 ZIP 並透過 MailApp 寄送備份。
 * 全程僅讀取目前試算表與寄信，不要求雲端硬碟或信箱讀取權限。
 */
function runWeeklyBackup() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log('[Backup] 無法取得執行鎖，略過本次備份');
    return;
  }

  try {
    var props = PropertiesService.getScriptProperties();
    var backupEmail = (props.getProperty('BACKUP_EMAIL') || '').trim();
    if (!backupEmail) {
      throw new Error('尚未在指令碼屬性設定 BACKUP_EMAIL');
    }

    if (MailApp.getRemainingDailyQuota() < 1) {
      throw new Error('今日 MailApp 寄信額度已用盡，無法寄出備份');
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheets = ss.getSheets();
    var now = new Date();
    var tz = 'Asia/Taipei';
    var timestamp = Utilities.formatDate(now, tz, 'yyyy-MM-dd_HHmm');
    var exportedAt = Utilities.formatDate(now, tz, "yyyy-MM-dd'T'HH:mm:ssXXX");

    var blobs = [];
    var jsonSnapshot = {
      spreadsheetName: ss.getName(),
      exportedAt: exportedAt,
      timezone: tz,
      sheets: {}
    };
    var summaryLines = [];

    for (var i = 0; i < sheets.length; i++) {
      var sheet = sheets[i];
      var sheetName = sheet.getName();
      var lastRow = sheet.getLastRow();
      var lastCol = sheet.getLastColumn();
      var values = (lastRow > 0 && lastCol > 0)
        ? sheet.getRange(1, 1, lastRow, lastCol).getValues()
        : [];

      var normalizedRows = normalizeSheetValues_(values, tz);
      jsonSnapshot.sheets[sheetName] = normalizedRows;

      // 加入 UTF-8 BOM，避免直接用 Excel 開啟 CSV 時中文亂碼
      var csvContent = '\uFEFF' + rowsToCsv_(normalizedRows);
      var prefixNum = (i + 1 < 10 ? '0' : '') + (i + 1);
      var safeName = sanitizeBackupFileName_(sheetName);
      blobs.push(Utilities.newBlob(csvContent, 'text/csv', prefixNum + '_' + safeName + '.csv'));

      summaryLines.push('- ' + sheetName + '：' + normalizedRows.length + ' 列');
    }

    var jsonContent = JSON.stringify(jsonSnapshot, null, 2);
    blobs.push(Utilities.newBlob(jsonContent, 'application/json', 'backup_full.json'));

    var zipName = 'lazy_booking_backup_' + timestamp + '.zip';
    var zipBlob = Utilities.zip(blobs, zipName);

    var subject = '[lazy_booking 備份] ' + ss.getName() + ' (' + timestamp + ')';
    var body = [
      '這是 lazy_booking 每週自動產生的試算表備份檔。',
      '',
      '備份時間：' + exportedAt,
      '工作表數量：' + sheets.length,
      '各工作表筆數（含標題列）：',
      summaryLines.join('\n'),
      '',
      '還原方式：解壓縮後，於 Google 試算表點選「檔案 → 匯入 → 上傳對應 CSV → 取代目前的工作表」。'
    ].join('\n');

    MailApp.sendEmail({
      to: backupEmail,
      subject: subject,
      body: body,
      attachments: [zipBlob]
    });

    Logger.log('[Backup] ZIP 備份寄送成功：' + zipName + ' -> ' + backupEmail);
  } catch (err) {
    if (typeof logError === 'function') {
      logError('SYSTEM', 'runWeeklyBackup', err.toString(), (err && err.stack) ? String(err.stack) : '');
    }
    throw err;
  } finally {
    lock.releaseLock();
  }
}

/**
 * 將儲存格內的 Date 物件轉為固定時區字串，避免 CSV/JSON 出現不預期格式
 */
function normalizeSheetValues_(rows, tz) {
  var result = [];
  for (var r = 0; r < rows.length; r++) {
    var row = rows[r];
    var outRow = [];
    for (var c = 0; c < row.length; c++) {
      var val = row[c];
      if (val instanceof Date) {
        outRow.push(Utilities.formatDate(val, tz, 'yyyy-MM-dd HH:mm:ss'));
      } else if (val === null || val === undefined) {
        outRow.push('');
      } else {
        outRow.push(val);
      }
    }
    result.push(outRow);
  }
  return result;
}

/**
 * 將二維陣列轉為符合 RFC 4180 的 CSV 字串
 */
function rowsToCsv_(rows) {
  var lines = [];
  for (var r = 0; r < rows.length; r++) {
    var row = rows[r];
    var escaped = [];
    for (var c = 0; c < row.length; c++) {
      var cell = String(row[c]);
      if (cell.indexOf('"') !== -1 || cell.indexOf(',') !== -1 || cell.indexOf('\n') !== -1 || cell.indexOf('\r') !== -1) {
        cell = '"' + cell.replace(/"/g, '""') + '"';
      }
      escaped.push(cell);
    }
    lines.push(escaped.join(','));
  }
  return lines.join('\r\n');
}

/**
 * 清理檔名中的非法字元
 */
function sanitizeBackupFileName_(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').trim() || 'sheet';
}
