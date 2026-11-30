/** @OnlyCurrentDoc */
/**
 * 健身房課堂與排課管理 LINE Bot (Phase 3.3 完整版：效能提速・防洗版・今日下課選專項扣課・角色切換修復・一鍵復原・自動化測試)
 */

const SHEETS = {
  USERS: 'Users',
  COURSES: 'Courses',
  LEDGER: 'Ledger',
  LOGS: 'ErrorLogs',
  SCHED_CONFIG: 'ScheduleConfig',
  WEEKLY_RULES: 'WeeklyOverrides',
  SCHEDULES: 'Schedules'
};

const DEFAULT_COURSES = [
  { name: '重訓', isPool: false, lowThreshold: 3 },
  { name: '放鬆', isPool: false, lowThreshold: 3 },
  { name: '拳擊', isPool: false, lowThreshold: 3 },
  { name: '未分配', isPool: true, lowThreshold: 0 }
];

// ==========================================
// 1. 初始化試算表（僅於首次安裝或重置時執行，日常 API 不重複執行）
// ==========================================
function initSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const schemas = {
    [SHEETS.USERS]: ['group_id', 'user_id', 'display_name', 'role', 'status', 'updated_at', 'avatar_emoji'],
    [SHEETS.COURSES]: ['group_id', 'course_name', 'is_pool', 'low_threshold', 'is_active'],
    [SHEETS.LEDGER]: ['tx_id', 'timestamp', 'group_id', 'user_id', 'operator_name', 'tx_type', 'course_name', 'delta', 'note', 'ref_tx_id', 'schedule_id', 'webhook_event_id'],
    [SHEETS.LOGS]: ['timestamp', 'group_id', 'event_type', 'error_message', 'raw_payload'],
    [SHEETS.SCHED_CONFIG]: ['group_id', 'start_hour', 'end_hour', 'default_weekly_max', 'daily_max', 'fixed_blocks_json'],
    [SHEETS.WEEKLY_RULES]: ['group_id', 'week_start', 'max_sessions'],
    [SHEETS.SCHEDULES]: ['schedule_id', 'group_id', 'date', 'hour', 'status', 'trainer_id', 'trainer_name', 'course_name', 'updated_at', 'deducted_tx_id']
  };

  Object.keys(schemas).forEach(name => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(schemas[name]);
      sheet.getRange(1, 1, 1, schemas[name].length).setFontWeight('bold').setBackground('#f3f3f3');
      sheet.setFrozenRows(1);
    } else {
      const existingCols = sheet.getLastColumn();
      const targetCols = schemas[name].length;
      if (existingCols < targetCols) {
        const missing = schemas[name].slice(existingCols);
        sheet.getRange(1, existingCols + 1, 1, missing.length)
          .setValues([missing])
          .setFontWeight('bold')
          .setBackground('#f3f3f3');
      }
    }
  });

  ['工作表1', 'Sheet1'].forEach(defaultName => {
    const s = ss.getSheetByName(defaultName);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });
}
