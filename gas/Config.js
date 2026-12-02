/** @OnlyCurrentDoc */
/**
 * 健身房課堂與排課管理 LINE Bot (Task 06：群組登記與真實名稱、多對多 RBAC、LIFF 成員管理與備份納管)
 */

const SHEETS = {
  GROUPS: 'Groups',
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
// 1. 初始化試算表（僅於首次安裝或遷移時執行，自動補齊缺失工作表與欄位，不覆蓋既有資料）
// ==========================================
function initSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const schemas = {
    [SHEETS.GROUPS]: ['group_id', 'group_name', 'status', 'owner_user_id', 'created_at', 'updated_at'],
    [SHEETS.USERS]: ['group_id', 'user_id', 'display_name', 'role', 'status', 'updated_at', 'avatar_emoji', 'is_group_admin'],
    [SHEETS.COURSES]: ['group_id', 'course_name', 'is_pool', 'low_threshold', 'is_active'],
    [SHEETS.LEDGER]: ['tx_id', 'timestamp', 'group_id', 'user_id', 'operator_name', 'tx_type', 'course_name', 'delta', 'note', 'ref_tx_id', 'schedule_id', 'webhook_event_id'],
    [SHEETS.LOGS]: ['timestamp', 'group_id', 'event_type', 'error_message', 'raw_payload'],
    [SHEETS.SCHED_CONFIG]: ['group_id', 'start_hour', 'end_hour', 'default_weekly_max', 'daily_max', 'fixed_blocks_json'],
    [SHEETS.WEEKLY_RULES]: ['group_id', 'week_start', 'max_sessions'],
    [SHEETS.SCHEDULES]: ['schedule_id', 'group_id', 'date', 'hour', 'status', 'trainer_id', 'trainer_name', 'course_name', 'updated_at', 'deducted_tx_id', 'student_ids']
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
