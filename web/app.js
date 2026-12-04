const LAST_GROUP_STORAGE_KEY = 'lazy_booking_last_group';
const PERSISTENT_CACHE_PREFIX = 'lazy_booking_cache_v1_';
const PERSISTENT_CACHE_SCHEMA_VERSION = 1;
const PERSISTENT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PERSISTENT_CACHE_MAX_ENTRIES = 6;
const PERF_STORAGE_KEY = 'lazy_booking_perf';
const SELF_TEST_TIMEOUT_MS = 150000;
const SELF_TEST_BATCHES = [
  { id: 'batch_1', label: '核心排課、上限與匯入', start: 1, end: 7 },
  { id: 'batch_2', label: '帳務沖銷、多群與快取', start: 8, end: 12 },
  { id: 'batch_3', label: '角色沙盒與虛擬替身', start: 13, end: 17 },
  { id: 'batch_4', label: '群組登記、RBAC 與備份', start: 18, end: 24 },
  { id: 'batch_5', label: '跨群撞課與效能埋點', start: 25, end: 31 },
  { id: 'batch_6', label: '臨時教練與管理者代排', start: 32, end: 35 },
  { id: 'batch_7', label: '按月綁定轉移與 LINE 防呆', start: 36, end: 37 }
];

const state = {
  idToken: '',
  decodedUserId: '',
  groupId: '',
  groupName: '',
  groups: [],
  userId: '',
  displayName: '',
  currentMonthStr: '',
  currentTab: '',
  monthData: null,
  monthCache: {},
  isCacheReadOnly: false,
  syncingSlots: new Set(),
  activeWrites: 0,
  prefetchTimer: null,
  exportData: { withOpen: '', bookedOnly: '' },
  exportLoading: false,
  toastTimer: null,
  pendingChanges: {},
  pendingWeeklyOverrides: {},
  draftDailyMax: 2,
  activeModalDate: '',
  rescheduleFrom: null,
  exportMode: 'withOpen',
  inFlight: false,
  lastUndoId: '',
  undoTimer: null,
  previewAsTrainer: false,
  membersSnapshot: [],
  membersLoading: false,
  membersSaving: false,
  autoOpenedMembersTab: false,
  myBusySlots: {},
  personalData: null,
  personalMonthStr: '',
  personalFilter: 'all',
  personalLoading: false,
  tempCoaches: [],
  realCoaches: [],
  tempCoachesLoading: false,
  bindingTempCoachId: '',
  adminAssignTarget: null,
  perfEnabled: false,
  perf: {
    initStartMs: 0,
    liffInitMs: null,
    cachePaintMs: null,
    apiClientMs: null,
    serverTotalMs: null,
    networkOverheadMs: null,
    totalInteractiveMs: null,
    lastServerPerf: null,
    cacheHitOnBoot: false
  },
  selfTest: {
    running: false,
    mode: '',
    totalBatches: 0,
    completedBatches: 0,
    currentBatchLabel: '',
    startedAt: 0,
    totalElapsedMs: 0,
    abortedReason: '',
    batches: [],
    results: []
  }
};

function escapeHtml(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function padHour(h) {
  return (Number(h) < 10 ? '0' : '') + Number(h) + ':00';
}

function isTempCoachId(userId) {
  return typeof userId === 'string' && userId.trim().startsWith('TEMP_COACH_');
}

function isSavedOpenSlot(dateStr, hour) {
  if (!state.monthData || !state.monthData.slots) return false;
  const key = `${dateStr}_${hour}`;
  if (state.pendingChanges && state.pendingChanges[key]) return false;
  const base = state.monthData.slots[key];
  return Boolean(base && base.status === 'OPEN');
}

function isSavedBookedSlot(dateStr, hour) {
  if (!state.monthData || !state.monthData.slots) return false;
  const key = `${dateStr}_${hour}`;
  if (state.pendingChanges && state.pendingChanges[key]) return false;
  const base = state.monthData.slots[key];
  return Boolean(base && base.status === 'BOOKED');
}

function genReqId() {
  return 'REQ_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}

function getCurrentUser() {
  if (!state.monthData) return null;
  return state.monthData.currentUser || state.monthData.user || null;
}

function getUserCapabilities() {
  const u = getCurrentUser();
  if (!u) {
    return {
      canManageSchedule: false,
      canBookSlots: false,
      canSetEmoji: false,
      canExportSchedule: false,
      canManageLedger: false,
      canManageMembers: false,
      canSyncGroupInfo: false,
      canPreviewTrainerView: false,
      canUseTestTools: false,
      canResetGroupData: false
    };
  }
  if (u.capabilities && typeof u.capabilities === 'object') {
    return Object.assign({
      canManageSchedule: false,
      canBookSlots: false,
      canSetEmoji: false,
      canExportSchedule: false,
      canManageLedger: false,
      canManageMembers: false,
      canSyncGroupInfo: false,
      canPreviewTrainerView: false,
      canUseTestTools: false,
      canResetGroupData: false
    }, u.capabilities);
  }
  // 向後相容防呆：未提供 capabilities 時回退安全預設值（不預設賦予 Admin 特權）
  const role = u.role || '';
  const isAdmin = Boolean(u.isAdmin);
  const isGroupAdmin = Boolean(u.isGroupAdmin);
  return {
    canManageSchedule: role === 'student',
    canBookSlots: role === 'trainer',
    canSetEmoji: role === 'trainer',
    canExportSchedule: role === 'student' || role === 'trainer',
    canManageLedger: role === 'student',
    canManageMembers: Boolean(isGroupAdmin || isAdmin),
    canSyncGroupInfo: Boolean(isGroupAdmin || isAdmin),
    canPreviewTrainerView: isAdmin,
    canUseTestTools: false,
    canResetGroupData: isAdmin
  };
}

function isPendingView() {
  const u = getCurrentUser();
  if (!u) return false;
  const caps = getUserCapabilities();
  return !caps.canManageSchedule && !caps.canBookSlots;
}

function formatGroupRoleLabel(role, isGroupAdmin) {
  let label = '⏳ 待指派';
  if (role === 'student') label = '🎓 學生';
  else if (role === 'trainer') label = '🏋️ 教練';
  if (isGroupAdmin) label += '・👑 群管';
  return label;
}

function isStudentView() {
  const caps = getUserCapabilities();
  return Boolean(caps.canManageSchedule && !state.previewAsTrainer);
}

function renderCalendar() {
  renderAll();
}

function isPerfEnabled() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('perf') === '1') return true;
  } catch (e) {}
  try {
    if (localStorage.getItem(PERF_STORAGE_KEY) === '1') return true;
  } catch (e) {}
  return false;
}

function resolveDecodedUserId(idToken) {
  try {
    if (window.liff && typeof window.liff.getDecodedIDToken === 'function') {
      const decoded = window.liff.getDecodedIDToken();
      if (decoded && decoded.sub) {
        return String(decoded.sub).trim();
      }
    }
  } catch (e) {}

  try {
    if (typeof idToken === 'string') {
      const parts = idToken.split('.');
      if (parts.length === 3 && parts[1]) {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
        const payload = JSON.parse(atob(padded));
        if (payload && payload.sub) {
          return String(payload.sub).trim();
        }
      }
    }
  } catch (e) {}

  return '';
}

function getPersistentCacheKey(groupId, monthStr) {
  return `${PERSISTENT_CACHE_PREFIX}${groupId}_${monthStr}`;
}

function clearPersistentMonthCache(groupId, months) {
  try {
    if (groupId && Array.isArray(months) && months.length > 0) {
      months.forEach(m => {
        if (m) localStorage.removeItem(getPersistentCacheKey(groupId, String(m).slice(0, 7)));
      });
      return;
    }
    const prefix = groupId ? `${PERSISTENT_CACHE_PREFIX}${groupId}_` : PERSISTENT_CACHE_PREFIX;
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    toRemove.forEach(k => localStorage.removeItem(k));
  } catch (e) {}
}

function prunePersistentMonthCacheLru() {
  try {
    const entries = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(PERSISTENT_CACHE_PREFIX)) continue;
      let cachedAt = 0;
      try {
        const parsed = JSON.parse(localStorage.getItem(k) || 'null');
        cachedAt = parsed && typeof parsed.cachedAt === 'number' ? parsed.cachedAt : 0;
      } catch (e) {
        cachedAt = 0;
      }
      entries.push({ key: k, cachedAt: cachedAt });
    }
    if (entries.length <= PERSISTENT_CACHE_MAX_ENTRIES) return;
    entries.sort((a, b) => a.cachedAt - b.cachedAt);
    const excess = entries.length - PERSISTENT_CACHE_MAX_ENTRIES;
    for (let i = 0; i < excess; i++) {
      localStorage.removeItem(entries[i].key);
    }
  } catch (e) {}
}

function readPersistentMonthCache(groupId, decodedUserId, preferredMonthStr) {
  // 防線 1：未完成 decodedIdToken.sub 核對前絕不允許使用持久化快取
  if (!groupId || !decodedUserId) return null;
  try {
    const prefix = `${PERSISTENT_CACHE_PREFIX}${groupId}_`;
    const candidates = [];
    const prefKey = preferredMonthStr ? getPersistentCacheKey(groupId, preferredMonthStr) : '';

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(localStorage.getItem(k) || 'null');
      } catch (e) {
        localStorage.removeItem(k);
        continue;
      }

      const now = Date.now();
      const expired = !parsed ||
        parsed.schemaVersion !== PERSISTENT_CACHE_SCHEMA_VERSION ||
        typeof parsed.cachedAt !== 'number' ||
        (now - parsed.cachedAt) > PERSISTENT_CACHE_TTL_MS;

      if (expired) {
        localStorage.removeItem(k);
        continue;
      }

      if (!parsed.userId || String(parsed.userId).trim() !== decodedUserId) {
        localStorage.removeItem(k);
        continue;
      }

      const payload = parsed.payload;
      const curUser = payload && (payload.currentUser || payload.user);
      if (!payload || !curUser || (curUser.role !== 'student' && curUser.role !== 'trainer') || !payload.slots || !Array.isArray(payload.monthDates)) {
        localStorage.removeItem(k);
        continue;
      }

      candidates.push({ key: k, entry: parsed, isPreferred: k === prefKey });
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
      return (b.entry.cachedAt || 0) - (a.entry.cachedAt || 0);
    });
    return candidates[0].entry;
  } catch (e) {
    return null;
  }
}

function writePersistentMonthCache(groupId, data) {
  if (!groupId || !data || !data.monthStr) return;
  const curUser = data.currentUser || data.user;
  if (!curUser || !curUser.userId || (curUser.role !== 'student' && curUser.role !== 'trainer')) {
    clearPersistentMonthCache(groupId);
    return;
  }
  try {
    const sanitized = Object.assign({}, data);
    delete sanitized._perf;
    delete sanitized.idToken;
    const record = {
      schemaVersion: PERSISTENT_CACHE_SCHEMA_VERSION,
      cachedAt: Date.now(),
      userId: String(curUser.userId),
      groupId: String(groupId),
      monthStr: String(data.monthStr),
      payload: sanitized
    };
    localStorage.setItem(getPersistentCacheKey(groupId, data.monthStr), JSON.stringify(record));
    prunePersistentMonthCacheLru();
  } catch (e) {}
}

function hideScheduleWorkspaceForReset() {
  ['viewCalendar', 'viewOverview', 'viewPersonal', 'pendingView', 'studentControls', 'trainerControls', 'studentBottomBar', 'noStudentBanner', 'rescheduleBanner'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
}

function updateSyncBar() {
  const bar = document.getElementById('syncStatusBar');
  const txt = document.getElementById('syncStatusText');
  if (!bar) return;
  const visible = state.activeWrites > 0 || state.isCacheReadOnly;
  if (txt) {
    txt.textContent = state.isCacheReadOnly ? '同步最新課表中...' : '同步中...';
  }
  bar.style.display = visible ? 'flex' : 'none';
}

function applyReadOnlyLockState() {
  const locked = Boolean(state.isCacheReadOnly);
  const selectors = [
    '#btnMembers',
    '#btnTempCoaches',
    '#btnSaveOnly',
    '#btnSaveNotify',
    '#studentControls .stepper button',
    '#studentControls button[onclick="openImportModal()"]',
    '#studentControls button[onclick="openSettingsModal()"]',
    '#trainerControls button[onclick="openMyEmojiModal()"]',
    '#weekRuleBox .stepper button',
    '.btn-slot-assign'
  ];
  selectors.forEach(sel => {
    document.querySelectorAll(sel).forEach(el => {
      el.disabled = locked;
    });
  });
}

function formatPerfDuration(ms) {
  if (ms === null || ms === undefined || isNaN(Number(ms))) return '—';
  const n = Math.round(Number(ms));
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${n}ms`;
}

function sanitizePerfText(raw) {
  let out = String(raw === undefined || raw === null ? '' : raw);
  const secrets = [state.idToken, state.groupId, state.groupName, state.userId, state.displayName];
  secrets.forEach(sec => {
    if (sec && String(sec).trim().length >= 2) {
      out = out.split(String(sec)).join('[REDACTED]');
    }
  });
  return out;
}

function formatAuthDebugTag(authDebug) {
  if (!authDebug || typeof authDebug !== 'object') return '';
  const isSysAdmin = Boolean(authDebug.isSysAdmin);
  const isTestGrp = Boolean(authDebug.isTestGrp);
  const hasActiveMember = Boolean(authDebug.hasActiveMember);
  const role = sanitizePerfText(authDebug.role || 'none');
  return `[authDebug: isSysAdmin=${isSysAdmin}, isTestGrp=${isTestGrp}, hasActiveMember=${hasActiveMember}, role=${role}]`;
}

function buildPerfMarkdownReport() {
  const p = state.perf || {};
  const srv = p.lastServerPerf || null;
  const lines = [
    '### lazy_booking 效能診斷報告',
    `- 首屏模式：${p.cacheHitOnBoot ? 'LocalStorage 唯讀秒開 + 背景同步' : '即時載入'}`,
    `- 冷啟動 (coldStart)：${srv ? (srv.coldStart ? 'true' : 'false') : 'N/A'}`,
    `- liffInitMs：${p.liffInitMs !== null ? p.liffInitMs + ' ms' : 'N/A'}`,
    `- cachePaintMs：${p.cachePaintMs !== null ? p.cachePaintMs + ' ms' : 'N/A'}`,
    `- apiClientMs：${p.apiClientMs !== null ? p.apiClientMs + ' ms' : 'N/A'}`,
    `- serverTotalMs：${p.serverTotalMs !== null ? p.serverTotalMs + ' ms' : 'N/A'}`,
    `- authMs：${srv && srv.authMs !== undefined ? srv.authMs + ' ms' : 'N/A'}`,
    `- networkOverheadMs：${p.networkOverheadMs !== null ? p.networkOverheadMs + ' ms' : 'N/A'}`,
    `- totalInteractiveMs：${p.totalInteractiveMs !== null ? p.totalInteractiveMs + ' ms' : 'N/A'}`
  ];

  const cacheHits = (srv && srv.cacheHits && typeof srv.cacheHits === 'object') ? srv.cacheHits : {};
  const cacheKeys = Object.keys(cacheHits);
  lines.push('');
  lines.push('#### Cache Hits');
  if (cacheKeys.length === 0) {
    lines.push('- （無快取紀錄）');
  } else {
    cacheKeys.forEach(k => {
      lines.push(`- ${k}: ${cacheHits[k] === 'HIT' ? 'HIT' : 'MISS'}`);
    });
  }

  const sheetReads = (srv && Array.isArray(srv.sheetReads)) ? srv.sheetReads : [];
  lines.push('');
  lines.push(`#### Sheet Reads (${sheetReads.length})`);
  if (sheetReads.length === 0) {
    lines.push('- 0 次試算表讀取');
  } else {
    sheetReads.forEach(r => {
      lines.push(`- ${r.sheet}: ${r.rows} rows (${r.ms} ms)`);
    });
  }

  const st = state.selfTest;
  if (st && (st.batches.length > 0 || st.abortedReason)) {
    const allResults = Array.isArray(st.results) ? st.results : [];
    const passedCnt = allResults.filter(r => r.ok).length;
    const failedItems = allResults.filter(r => !r.ok);
    const errorBatches = (st.batches || []).filter(b => b.status === 'error' || b.status === 'partial');
    const modeLabel = st.mode === 'latest' ? '僅測最新批次 (32～37)' : '一鍵分批全跑 (1～37)';

    lines.push('');
    lines.push('#### Backend Self-Tests');
    lines.push(`- 模式：${modeLabel}`);
    lines.push(`- 狀態：${st.running ? '執行中' : (st.abortedReason ? '已中斷' : (failedItems.length === 0 && errorBatches.length === 0 ? 'ALL PASS' : '含失敗、軟時限中止或異常'))}`);
    lines.push(`- 通過題數：${passedCnt}/${allResults.length}（失敗題數：${failedItems.length}，異常／軟時限批次：${errorBatches.length}）`);
    if (st.totalElapsedMs > 0) {
      lines.push(`- 總耗時：${st.totalElapsedMs} ms`);
    }
    if (st.abortedReason) {
      const dbgSuffix = st.abortedAuthDebug ? ` ${formatAuthDebugTag(st.abortedAuthDebug)}` : '';
      lines.push(`- 中斷原因：${sanitizePerfText(st.abortedReason)}${dbgSuffix}`);
    }

    (st.batches || []).forEach((b, idx) => {
      const cleanupPart = (typeof b.preCleanupMs === 'number' || typeof b.postCleanupMs === 'number')
        ? `, preCleanupMs=${Number(b.preCleanupMs) || 0} ms, postCleanupMs=${Number(b.postCleanupMs) || 0} ms`
        : '';
      if (b.partial === true || b.status === 'partial') {
        const stopId = (b.stoppedBeforeId !== null && b.stoppedBeforeId !== undefined) ? `Test ${b.stoppedBeforeId}` : '未知題號';
        lines.push(`- Batch ${idx + 1} (Test ${b.start}～${b.end} ${b.label}): PARTIAL（軟時限中止於 ${stopId}｜已完成 ${b.passed}/${b.total}, ${b.elapsedMs} ms${cleanupPart}）`);
        if (Array.isArray(b.results) && b.results.length > 0) {
          const doneList = b.results
            .map(it => `Test ${it.id} (${it.ok ? 'PASS' : 'FAIL'}, ${Number(it.durationMs) || 0} ms)`)
            .join('、');
          lines.push(`  - 已完成題目耗時：${doneList}`);
        }
        return;
      }
      if (b.status === 'pass' || b.status === 'fail') {
        const prefix = b.status === 'pass' ? 'PASS' : 'FAIL';
        lines.push(`- Batch ${idx + 1} (Test ${b.start}～${b.end} ${b.label}): ${prefix} (${b.passed}/${b.total}, ${b.elapsedMs} ms${cleanupPart})`);
        return;
      }
      if (b.status === 'error') {
        const dbgSuffix = b.authDebug ? ` ${formatAuthDebugTag(b.authDebug)}` : '';
        lines.push(`- Batch ${idx + 1} (Test ${b.start}～${b.end} ${b.label}): ERROR (${sanitizePerfText(b.errorMessage || '請求失敗')})${dbgSuffix}`);
        return;
      }
      lines.push(`- Batch ${idx + 1} (Test ${b.start}～${b.end} ${b.label}): ${String(b.status || 'PENDING').toUpperCase()}`);
    });

    const slowestTop3 = allResults
      .slice()
      .sort((a, b) => (Number(b.durationMs) || 0) - (Number(a.durationMs) || 0))
      .slice(0, 3);
    if (slowestTop3.length > 0) {
      const slowStr = slowestTop3
        .map(it => `Test ${it.id} (${sanitizePerfText(it.name)}, ${Number(it.durationMs) || 0} ms)`)
        .join('、');
      lines.push(`- 最慢前 3 項：${slowStr}`);
    }

    if (failedItems.length > 0) {
      lines.push('- 失敗明細：');
      failedItems.forEach(it => {
        lines.push(`  - Test ${it.id} (${sanitizePerfText(it.name)}): ${sanitizePerfText(it.error || '失敗')}`);
      });
    }
  }

  return lines.join('\n');
}

function ensurePerfUiMounted() {
  if (!state.perfEnabled) return;
  if (!document.getElementById('perfFab')) {
    const fab = document.createElement('button');
    fab.id = 'perfFab';
    fab.type = 'button';
    fab.className = 'perf-fab';
    fab.textContent = '⏱ --';
    fab.addEventListener('click', openPerfModal);
    document.body.appendChild(fab);
  }
  if (!document.getElementById('perfModalBg')) {
    const modalBg = document.createElement('div');
    modalBg.id = 'perfModalBg';
    modalBg.className = 'modal-bg';
    modalBg.addEventListener('click', closeModals);
    modalBg.innerHTML = `
      <div class="modal" onclick="event.stopPropagation()">
        <h3>⏱️ 首屏效能診斷 (?perf=1)</h3>
        <div id="perfMetricsGrid" class="perf-metrics-grid"></div>
        <div class="perf-section-title">Cache 命中狀態</div>
        <div id="perfCacheChips" class="perf-chips"></div>
        <div class="perf-section-title">試算表讀取清單</div>
        <div id="perfSheetReads" class="perf-reads-list"></div>
        <div id="perfSelfTestSection" class="perf-selftest-section" style="display:none;">
          <div class="perf-section-title">🧪 後端自測（測試群組系統管理員限定）</div>
          <div class="perf-selftest-actions">
            <button id="btnRunAllSelfTests" class="btn-sm teal" type="button" onclick="runSelfTestsFromPerf('all')">🚀 一鍵分批全跑 (1～37)</button>
            <button id="btnRunLatestSelfTests" class="btn-sm accent" type="button" onclick="runSelfTestsFromPerf('latest')">⚡ 僅測最新批次 (32～37)</button>
          </div>
          <div id="perfSelfTestStatus" class="perf-selftest-status">尚未執行後端自測</div>
          <div id="perfSelfTestList" class="perf-selftest-list"></div>
        </div>
        <div class="perf-section-title">Markdown 報告（不含個資）</div>
        <textarea id="perfReportTextarea" class="perf-report-box" readonly></textarea>
        <div class="modal-actions modal-actions-top">
          <button id="btnCopyPerfReport" class="btn-primary" type="button" onclick="copyPerfReport()">📋 複製 Markdown 報告</button>
          <button class="btn-cancel" type="button" onclick="closeModalById('perfModalBg')">↩️ 關閉</button>
        </div>
      </div>
    `;
    document.body.appendChild(modalBg);
  }
}

function renderPerfSelfTestSection() {
  const sec = document.getElementById('perfSelfTestSection');
  if (!sec) return;
  const canUse = Boolean(getUserCapabilities().canUseTestTools);
  if (!canUse) {
    sec.style.display = 'none';
    return;
  }
  sec.style.display = 'block';

  const st = state.selfTest || {};
  const btnAll = document.getElementById('btnRunAllSelfTests');
  const btnLatest = document.getElementById('btnRunLatestSelfTests');
  const statusEl = document.getElementById('perfSelfTestStatus');
  const listEl = document.getElementById('perfSelfTestList');

  const disabled = Boolean(st.running || state.isCacheReadOnly);
  if (btnAll) btnAll.disabled = disabled;
  if (btnLatest) btnLatest.disabled = disabled;

  const allResults = Array.isArray(st.results) ? st.results : [];
  const passedCnt = allResults.filter(r => r.ok).length;
  const failedCnt = allResults.filter(r => !r.ok).length;
  const errorBatches = (st.batches || []).filter(b => b.status === 'error' || b.status === 'partial');

  if (statusEl) {
    if (st.running) {
      statusEl.className = 'perf-selftest-status running';
      statusEl.textContent = `⏳ 執行中：${st.currentBatchLabel || '準備中...'}（已完成 ${st.completedBatches}/${st.totalBatches} 批）`;
    } else if (st.abortedReason) {
      statusEl.className = 'perf-selftest-status error';
      const dbg = st.abortedAuthDebug ? ` ${formatAuthDebugTag(st.abortedAuthDebug)}` : '';
      statusEl.textContent = `⛔ 已中斷：${st.abortedReason}${dbg}`;
    } else if ((st.batches || []).length === 0) {
      statusEl.className = 'perf-selftest-status';
      statusEl.textContent = '點擊上方按鈕開始分批自測（不影響首屏效能數據）';
    } else if (failedCnt === 0 && errorBatches.length === 0) {
      statusEl.className = 'perf-selftest-status pass';
      statusEl.textContent = `✅ 全部通過：${passedCnt}/${allResults.length}（總耗時 ${formatPerfDuration(st.totalElapsedMs)}）`;
    } else {
      statusEl.className = 'perf-selftest-status error';
      statusEl.textContent = `❌ 完成：${passedCnt}/${allResults.length} 通過，${failedCnt} 題失敗，${errorBatches.length} 批異常（總耗時 ${formatPerfDuration(st.totalElapsedMs)}）`;
    }
  }

  if (listEl) {
    if (!st.batches || st.batches.length === 0) {
      listEl.innerHTML = '';
      return;
    }
    listEl.innerHTML = st.batches.map((b, idx) => {
      let badgeCls = 'pending';
      let badgeTxt = '等待中';
      if (b.status === 'running') { badgeCls = 'running'; badgeTxt = '執行中...'; }
      else if (b.status === 'pass') { badgeCls = 'pass'; badgeTxt = `✅ ${b.passed}/${b.total} (${formatPerfDuration(b.elapsedMs)})`; }
      else if (b.status === 'fail') { badgeCls = 'fail'; badgeTxt = `❌ ${b.passed}/${b.total} (${formatPerfDuration(b.elapsedMs)})`; }
      else if (b.status === 'partial') { badgeCls = 'warn'; badgeTxt = `⏱️ 中止於 Test ${b.stoppedBeforeId || '?'} (${b.passed}/${b.total})`; }
      else if (b.status === 'error') { badgeCls = 'fail'; badgeTxt = '❌ 批次異常'; }

      const partialNoticeHtml = b.status === 'partial'
        ? `<div class="perf-st-err">⏱️ 軟時限中止於 Test ${escapeHtml(String(b.stoppedBeforeId || '?'))}（preCleanup=${Number(b.preCleanupMs) || 0}ms, postCleanup=${Number(b.postCleanupMs) || 0}ms）</div>`
        : '';

      const dbgTag = b.authDebug ? ` ${formatAuthDebugTag(b.authDebug)}` : '';
      const itemsHtml = Array.isArray(b.results) && b.results.length > 0
        ? `<div class="perf-st-cases">${b.results.map(r => (
          `<div class="perf-st-case ${r.ok ? 'ok' : 'fail'}">
            <span>${r.ok ? '✅' : '❌'} Test ${Number(r.id)}：${escapeHtml(r.name)}</span>
            <span class="perf-st-ms">${Number(r.durationMs) || 0}ms</span>
          </div>${!r.ok && r.error ? `<div class="perf-st-err">${escapeHtml(r.error)}</div>` : ''}`
        )).join('')}</div>`
        : (b.status === 'error' && b.errorMessage
          ? `<div class="perf-st-err">${escapeHtml(b.errorMessage + dbgTag)}</div>`
          : '');

      return `
        <div class="perf-st-batch" data-batch-id="${escapeHtml(b.id)}">
          <div class="perf-st-batch-head">
            <span>Batch ${idx + 1}｜Test ${b.start}～${b.end}（${escapeHtml(b.label)}）</span>
            <span class="perf-st-badge ${badgeCls}">${escapeHtml(badgeTxt)}</span>
          </div>
          ${partialNoticeHtml}
          ${itemsHtml}
        </div>
      `;
    }).join('');
  }
}

async function runSelfTestsFromPerf(mode) {
  if (!getUserCapabilities().canUseTestTools || state.isCacheReadOnly) return;
  if (state.selfTest.running) return;

  const targetBatches = mode === 'latest'
    ? SELF_TEST_BATCHES.slice(-2)
    : SELF_TEST_BATCHES.slice();

  state.selfTest = {
    running: true,
    mode: mode === 'latest' ? 'latest' : 'all',
    totalBatches: targetBatches.length,
    completedBatches: 0,
    currentBatchLabel: '',
    startedAt: performance.now(),
    totalElapsedMs: 0,
    abortedReason: '',
    abortedAuthDebug: null,
    batches: targetBatches.map(b => ({
      id: b.id,
      label: b.label,
      start: b.start,
      end: b.end,
      status: 'pending',
      partial: false,
      stoppedBeforeId: null,
      preCleanupMs: null,
      postCleanupMs: null,
      authDebug: null,
      passed: 0,
      failed: 0,
      total: 0,
      elapsedMs: 0,
      errorMessage: '',
      results: []
    })),
    results: []
  };
  renderPerfModalContent();

  try {
    for (let i = 0; i < state.selfTest.batches.length; i++) {
      const b = state.selfTest.batches[i];
      b.status = 'running';
      state.selfTest.currentBatchLabel = `第 ${i + 1}/${state.selfTest.batches.length} 批（Test ${b.start}～${b.end}）`;
      renderPerfModalContent();

      try {
        const res = await callGasApi('apiRunSelfTestsBatch', {
          start: b.start,
          end: b.end
        }, false, {
          skipPerfTrack: true,
          timeoutMs: SELF_TEST_TIMEOUT_MS
        });

        if (!res || res.needSelectGroup) {
          b.status = 'error';
          b.errorMessage = '未取得測試結果';
          state.selfTest.completedBatches++;
          renderPerfModalContent();
          continue;
        }

        const items = Array.isArray(res.results) ? res.results : [];
        b.results = items;
        b.passed = Number(res.passed) || items.filter(x => x && x.ok).length;
        b.failed = Number(res.failed) || items.filter(x => x && !x.ok).length;
        b.total = Number(res.total) || items.length;
        b.elapsedMs = Number(res.elapsedMs) || 0;
        b.preCleanupMs = (res.preCleanupMs !== undefined && res.preCleanupMs !== null) ? Number(res.preCleanupMs) : null;
        b.postCleanupMs = (res.postCleanupMs !== undefined && res.postCleanupMs !== null) ? Number(res.postCleanupMs) : null;
        b.partial = Boolean(res.partial === true);
        b.stoppedBeforeId = (res.stoppedBeforeId !== undefined && res.stoppedBeforeId !== null) ? res.stoppedBeforeId : null;
        b.status = b.partial ? 'partial' : ((res.ok && b.failed === 0) ? 'pass' : 'fail');
        items.forEach(it => state.selfTest.results.push(it));
        state.selfTest.completedBatches++;
        renderPerfModalContent();
      } catch (err) {
        if (err && err.message === 'AUTH_REDIRECT') return;
        const code = (err && err.errorCode) ? err.errorCode : '';
        const msg = (err && err.message === 'TIMEOUT')
          ? '請求逾時（超過 150 秒）'
          : ((err && err.message) ? err.message : '網路或伺服器錯誤');

        b.status = 'error';
        b.errorMessage = msg;
        if (err && err.authDebug && typeof err.authDebug === 'object') {
          b.authDebug = err.authDebug;
        }

        if (code === 'FORBIDDEN' || code === 'TEST_BUSY') {
          state.selfTest.abortedReason = msg;
          state.selfTest.abortedAuthDebug = (err && err.authDebug) ? err.authDebug : null;
          showToast('❌ ' + msg, 'error', 4500);
          renderPerfModalContent();
          break;
        }

        // TIMEOUT 或網路錯誤：標記該批失敗並繼續跑下一批
        state.selfTest.completedBatches++;
        renderPerfModalContent();
      }
    }
  } finally {
    state.selfTest.running = false;
    state.selfTest.totalElapsedMs = Math.round(performance.now() - state.selfTest.startedAt);
    renderPerfModalContent();
  }
}

function updatePerfUi() {
  if (!state.perfEnabled) return;
  ensurePerfUiMounted();
  const fab = document.getElementById('perfFab');
  if (fab) {
    const labelMs = state.perf.totalInteractiveMs !== null
      ? state.perf.totalInteractiveMs
      : (state.perf.cachePaintMs !== null ? state.perf.cachePaintMs : state.perf.apiClientMs);
    fab.textContent = `⏱ ${formatPerfDuration(labelMs)}`;
  }
  const modalBg = document.getElementById('perfModalBg');
  if (modalBg && modalBg.style.display === 'flex') {
    renderPerfModalContent();
  }
}

function renderPerfModalContent() {
  const p = state.perf || {};
  const srv = p.lastServerPerf || null;
  const grid = document.getElementById('perfMetricsGrid');
  if (grid) {
    const cards = [
      { label: '可操作總時間', value: formatPerfDuration(p.totalInteractiveMs) },
      { label: '本地秒開', value: formatPerfDuration(p.cachePaintMs) },
      { label: 'LIFF Init', value: formatPerfDuration(p.liffInitMs) },
      { label: 'API 總耗時', value: formatPerfDuration(p.apiClientMs) },
      { label: '後端耗時', value: formatPerfDuration(p.serverTotalMs) },
      { label: '網路開銷', value: formatPerfDuration(p.networkOverheadMs) },
      { label: '後端驗身', value: formatPerfDuration(srv ? srv.authMs : null) },
      { label: '冷啟動', value: srv ? (srv.coldStart ? 'COLD' : 'WARM') : '—' }
    ];
    grid.innerHTML = cards.map(c => `
      <div class="perf-metric-card">
        <div class="perf-metric-label">${escapeHtml(c.label)}</div>
        <div class="perf-metric-value">${escapeHtml(c.value)}</div>
      </div>
    `).join('');
  }

  const chipsEl = document.getElementById('perfCacheChips');
  if (chipsEl) {
    const hits = (srv && srv.cacheHits && typeof srv.cacheHits === 'object') ? srv.cacheHits : {};
    const keys = Object.keys(hits);
    if (keys.length === 0) {
      chipsEl.innerHTML = `<span class="perf-chip miss">尚無紀錄</span>`;
    } else {
      chipsEl.innerHTML = keys.map(k => {
        const isHit = hits[k] === 'HIT';
        return `<span class="perf-chip ${isHit ? 'hit' : 'miss'}">${escapeHtml(k)}: ${isHit ? 'HIT' : 'MISS'}</span>`;
      }).join('');
    }
  }

  const readsEl = document.getElementById('perfSheetReads');
  if (readsEl) {
    const reads = (srv && Array.isArray(srv.sheetReads)) ? srv.sheetReads : [];
    if (reads.length === 0) {
      readsEl.textContent = '0 次試算表讀取 🎉';
    } else {
      readsEl.innerHTML = reads.map(r => (
        `<div>• ${escapeHtml(r.sheet)}: ${Number(r.rows) || 0} rows (${Number(r.ms) || 0}ms)</div>`
      )).join('');
    }
  }

  renderPerfSelfTestSection();

  const ta = document.getElementById('perfReportTextarea');
  if (ta) {
    ta.value = buildPerfMarkdownReport();
  }
}

function openPerfModal() {
  if (!state.perfEnabled) return;
  ensurePerfUiMounted();
  renderPerfModalContent();
  const modalBg = document.getElementById('perfModalBg');
  if (modalBg) modalBg.style.display = 'flex';
}

async function copyPerfReport() {
  const ta = document.getElementById('perfReportTextarea');
  const text = (ta && ta.value) ? ta.value : buildPerfMarkdownReport();
  if (ta) {
    ta.value = text;
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, 99999);
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('✅ 已複製效能 Markdown 報告！', 'success');
  } catch (e) {
    try { document.execCommand('copy'); } catch (err) {}
    showToast('✅ 已複製效能 Markdown 報告！', 'success');
  }
}

function showToast(message, type, durationMs) {
  const el = document.getElementById('toastEl');
  if (!el) return;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  el.textContent = message || '';
  el.className = 'toast show' + (type ? ' ' + type : '');
  state.toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, durationMs || 3500);
}

function getNextMonthStr(monthStr) {
  const p = String(monthStr || '').split('-').map(Number);
  if (p.length < 2 || !p[0] || !p[1]) return '';
  const d = new Date(p[0], p[1], 1, 12, 0, 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function invalidateFrontendMonthCache(months, clearAll) {
  if (clearAll) {
    state.monthCache = {};
    clearPersistentMonthCache(state.groupId);
    return;
  }
  if (Array.isArray(months) && months.length > 0) {
    months.forEach(m => {
      if (m) delete state.monthCache[String(m).slice(0, 7)];
    });
    clearPersistentMonthCache(state.groupId, months);
  } else if (state.currentMonthStr) {
    delete state.monthCache[state.currentMonthStr];
    clearPersistentMonthCache(state.groupId, [state.currentMonthStr]);
  }
}

function applyUpdatedSlots(updatedSlots, affectedMonths) {
  if (Array.isArray(updatedSlots) && state.monthData && state.monthData.slots) {
    updatedSlots.forEach(slot => {
      if (!slot || !slot.date) return;
      const key = `${slot.date}_${slot.hour}`;
      if (state.monthData.slots[key] || slot.date.slice(0, 7) === state.monthData.monthStr) {
        state.monthData.slots[key] = Object.assign({}, slot);
      }
    });
  }
  const toClear = new Set(Array.isArray(affectedMonths) ? affectedMonths : []);
  if (state.currentMonthStr) toClear.add(state.currentMonthStr);
  invalidateFrontendMonthCache(Array.from(toClear), false);
}

function rollbackSingleSlot(targetMonth, key, prevSlotSnapshot) {
  if (state.monthData && state.monthData.monthStr === targetMonth && state.monthData.slots) {
    if (prevSlotSnapshot) {
      state.monthData.slots[key] = Object.assign({}, prevSlotSnapshot);
    } else {
      delete state.monthData.slots[key];
    }
  }
  if (state.monthCache[targetMonth] && state.monthCache[targetMonth].slots) {
    if (prevSlotSnapshot) {
      state.monthCache[targetMonth].slots[key] = Object.assign({}, prevSlotSnapshot);
    } else {
      delete state.monthCache[targetMonth].slots[key];
    }
  }
}

function scheduleNextMonthPrefetch(currentMonthStr) {
  if (state.prefetchTimer) {
    clearTimeout(state.prefetchTimer);
    state.prefetchTimer = null;
  }
  if (isPendingView()) return;
  const nextYm = getNextMonthStr(currentMonthStr);
  if (!nextYm) return;
  const capturedGroupId = state.groupId;

  state.prefetchTimer = setTimeout(async () => {
    state.prefetchTimer = null;
    if (state.activeWrites !== 0 || state.inFlight) return;
    if (!capturedGroupId || state.groupId !== capturedGroupId) return;
    if (state.monthCache[nextYm]) return;

    try {
      const data = await callGasApi('apiGetMonthData', {
        displayName: state.displayName,
        monthStr: nextYm,
        autoJump: false
      }, false);
      if (data && !data.needSelectGroup && state.groupId === capturedGroupId && state.activeWrites === 0) {
        state.monthCache[nextYm] = data;
      }
    } catch (e) {
      // 靜默預載失敗不干擾使用者
    }
  }, 1800);
}

async function silentRefreshMonth(monthStr) {
  const targetMonth = monthStr || state.currentMonthStr;
  if (!targetMonth) return;
  const capturedGroupId = state.groupId;
  try {
    const fresh = await callGasApi('apiGetMonthData', {
      displayName: state.displayName,
      monthStr: targetMonth,
      autoJump: false
    }, false);
    if (!fresh || fresh.needSelectGroup || state.groupId !== capturedGroupId) return;

    // 若使用者仍停留在該月且尚有其他正在同步中的格，保留那些格的樂觀狀態不被覆蓋
    if (state.monthData && state.monthData.monthStr === targetMonth) {
      if (state.syncingSlots.size > 0 && state.monthData.slots) {
        state.syncingSlots.forEach(k => {
          if (state.monthData.slots[k]) {
            fresh.slots[k] = Object.assign({}, state.monthData.slots[k]);
          }
        });
      }
      if (state.syncingSlots.size === 0) {
        state.monthCache[targetMonth] = fresh;
      }
      const hasUnsavedStudentEdits = Object.keys(state.pendingChanges).length > 0 || Object.keys(state.pendingWeeklyOverrides).length > 0;
      if (!hasUnsavedStudentEdits) {
        applyMonthData(fresh, false);
      }
    } else {
      state.monthCache[targetMonth] = fresh;
    }
  } catch (e) {
    // 背景靜默校準失敗時不阻斷畫面
  }
}

function showLoading(show, title, sub, isError) {
  const el = document.getElementById('loading');
  const spinner = document.getElementById('loadingSpinner');
  if (title) document.getElementById('loadingTitle').textContent = title;
  if (sub !== undefined) document.getElementById('loadingSub').textContent = sub;
  if (spinner) spinner.style.display = isError ? 'none' : 'block';
  el.style.display = show ? 'flex' : 'none';
}

function showFatalError(title, detail) {
  showLoading(true, '❌ ' + title, detail, true);
}

function showUndoBar(undoId, labelText) {
  if (!undoId) return;
  state.lastUndoId = undoId;
  document.getElementById('undoText').textContent = '✅ ' + (labelText || '已完成操作');
  document.getElementById('undoBanner').style.display = 'flex';
  if (state.undoTimer) clearTimeout(state.undoTimer);
  state.undoTimer = setTimeout(() => {
    document.getElementById('undoBanner').style.display = 'none';
  }, 10000);
}

function hideUndoBar() {
  state.lastUndoId = '';
  if (state.undoTimer) clearTimeout(state.undoTimer);
  document.getElementById('undoBanner').style.display = 'none';
}

function closeModalById(id) {
  const el = document.getElementById(id);
  if (el) el.style.display = 'none';
}

function closeModals(e) {
  if (e.target.classList.contains('modal-bg')) {
    e.target.style.display = 'none';
  }
}

function closeGroupSelectBackdrop(e) {
  if (e.target.classList.contains('modal-bg') && state.monthData) {
    e.target.style.display = 'none';
  }
}

window.addEventListener('beforeunload', function (e) {
  if (Object.keys(state.pendingChanges).length > 0 || Object.keys(state.pendingWeeklyOverrides).length > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ==========================================
// 統一 API 呼叫層（text/plain POST，無 CORS Preflight）
// ==========================================
async function callGasApi(action, payload = {}, isWrite = false, apiOptions = {}) {
  const apiUrl = (window.APP_CONFIG && window.APP_CONFIG.GAS_API_URL) || '';
  if (!apiUrl || apiUrl.includes('YOUR_DEPLOYMENT_ID')) {
    throw new Error('尚未設定有效的 GAS_API_URL，請確認 web/config.js 設定。');
  }

  const controller = new AbortController();
  const timeoutMs = (apiOptions && typeof apiOptions.timeoutMs === 'number' && apiOptions.timeoutMs > 0)
    ? apiOptions.timeoutMs
    : 20000;
  const skipPerfTrack = Boolean(apiOptions && apiOptions.skipPerfTrack === true);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const reqId = isWrite ? genReqId() : '';
  const bodyObj = {
    action,
    idToken: state.idToken,
    groupId: state.groupId,
    reqId,
    ...payload
  };
  if (state.perfEnabled && !skipPerfTrack) {
    bodyObj.perf = true;
  }

  const t0 = performance.now();
  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(bodyObj),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`伺服器回應異常 (HTTP ${res.status})`);
    }
    const json = await res.json();
    const apiClientMs = Math.round(performance.now() - t0);

    if (state.perfEnabled && !skipPerfTrack) {
      const serverPerf = (json && json._perf && typeof json._perf === 'object') ? json._perf : null;
      if (apiOptions && apiOptions.trackBootPerf) {
        state.perf.apiClientMs = apiClientMs;
        if (serverPerf) {
          state.perf.serverTotalMs = Number(serverPerf.serverTotalMs);
          state.perf.networkOverheadMs = Math.max(0, apiClientMs - state.perf.serverTotalMs);
          state.perf.lastServerPerf = serverPerf;
        }
      } else if (serverPerf) {
        state.perf.lastServerPerf = serverPerf;
      }
      updatePerfUi();
    }

    if (json.errorCode === 'AUTH_INVALID_TOKEN') {
      clearPersistentMonthCache(state.groupId);
      state.isCacheReadOnly = false;
      state.monthData = null;
      updateSyncBar();
      hideScheduleWorkspaceForReset();
      if (window.liff && typeof window.liff.login === 'function') {
        window.liff.login({ redirectUri: window.location.href });
      }
      throw new Error('AUTH_REDIRECT');
    }

    if (json.needSelectGroup === true) {
      clearPersistentMonthCache(state.groupId);
      state.isCacheReadOnly = false;
      state.monthData = null;
      updateSyncBar();
      hideScheduleWorkspaceForReset();
      state.groups = json.groups || [];
      openGroupSelectModal(state.groups, true);
      return { needSelectGroup: true, groups: state.groups };
    }

    if (!json.ok) {
      const err = new Error(json.message || json.error || '後端處理失敗');
      err.errorCode = json.errorCode || '';
      if (json.conflictTarget) err.conflictTarget = json.conflictTarget;
      if (Array.isArray(json.conflicts)) err.conflicts = json.conflicts;
      if (json.authDebug && typeof json.authDebug === 'object') err.authDebug = json.authDebug;
      throw err;
    }

    if (json.activeGroupId) {
      state.groupId = json.activeGroupId;
      try {
        localStorage.setItem(LAST_GROUP_STORAGE_KEY, state.groupId);
      } catch (e) {}
    }
    if (Array.isArray(json.groups)) {
      state.groups = json.groups;
    }

    return json.data;
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new Error('TIMEOUT');
    }
    throw err;
  }
}

// ==========================================
// LIFF v2 初始化與群組解析生命週期
// ==========================================
function resolveInitialGroupId() {
  const urlParams = new URLSearchParams(window.location.search);
  const fromQuery = (urlParams.get('groupId') || '').trim();
  if (fromQuery) return fromQuery;

  try {
    const ctx = window.liff && typeof window.liff.getContext === 'function' ? window.liff.getContext() : null;
    if (ctx && ctx.groupId) return String(ctx.groupId).trim();
  } catch (e) {}

  try {
    const saved = localStorage.getItem(LAST_GROUP_STORAGE_KEY);
    if (saved) return saved.trim();
  } catch (e) {}

  return '';
}

async function initApp() {
  const bootStartMs = performance.now();
  state.perfEnabled = isPerfEnabled();
  state.perf.initStartMs = bootStartMs;
  if (state.perfEnabled) {
    ensurePerfUiMounted();
  }

  showLoading(true, '⏳ 正在驗證 LINE 身分...', '請稍候，正在啟動排課月曆');

  const cfg = window.APP_CONFIG || {};
  if (!cfg.LIFF_ID || cfg.LIFF_ID === 'YOUR_LIFF_ID') {
    showFatalError('尚未設定 LIFF_ID', '請於 web/config.js 填入有效的 LINE LIFF ID 與 GAS_API_URL。');
    return;
  }
  if (typeof window.liff === 'undefined') {
    showFatalError('無法載入 LINE LIFF SDK', '請確認網路連線正常，並透過 LINE 開啟此頁面。');
    return;
  }

  try {
    const tLiff0 = performance.now();
    await window.liff.init({ liffId: cfg.LIFF_ID });
    if (state.perfEnabled) {
      state.perf.liffInitMs = Math.round(performance.now() - tLiff0);
    }

    if (!window.liff.isLoggedIn()) {
      window.liff.login({ redirectUri: window.location.href });
      return;
    }

    // 防線 2：idToken 僅存記憶體，嚴禁寫入 localStorage / sessionStorage
    const idToken = window.liff.getIDToken();
    if (!idToken) {
      window.liff.login({ redirectUri: window.location.href });
      return;
    }
    state.idToken = idToken;
    state.decodedUserId = resolveDecodedUserId(idToken);

    const resolvedGroupId = resolveInitialGroupId();
    if (resolvedGroupId) {
      state.groupId = resolvedGroupId;
      try {
        localStorage.setItem(LAST_GROUP_STORAGE_KEY, resolvedGroupId);
      } catch (e) {}
    }

    // 防線 1：僅於 liff.init() 完成且 decodedIdToken.sub === cached.userId 時，才以唯讀模式秒開快取
    const cachedEntry = readPersistentMonthCache(state.groupId, state.decodedUserId, getTodayMonthStr());
    if (cachedEntry && cachedEntry.payload) {
      state.isCacheReadOnly = true;
      state.perf.cacheHitOnBoot = true;
      applyMonthData(cachedEntry.payload, true, { fromCache: true });
      showLoading(false);
      updateSyncBar();
      if (state.perfEnabled) {
        state.perf.cachePaintMs = Math.round(performance.now() - bootStartMs);
        updatePerfUi();
      }
      await loadMonth('', true, { backgroundSync: true, trackBootPerf: true, bootStartMs: bootStartMs });
    } else {
      await loadMonth('', true, { trackBootPerf: true, bootStartMs: bootStartMs });
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showFatalError('LIFF 初始化失敗', (err && err.message) ? err.message : String(err));
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}

// ==========================================
// 資料載入與多群組選擇
// ==========================================
async function loadMonth(monthStr, autoJump, options) {
  const opts = options || {};
  const skipCache = opts.skipCache === true;
  const backgroundSync = opts.backgroundSync === true;
  const trackBootPerf = opts.trackBootPerf === true;
  const prevBtn = document.getElementById('btnPrevMonth');
  const nextBtn = document.getElementById('btnNextMonth');

  state.pendingChanges = {};
  state.pendingWeeklyOverrides = {};
  state.rescheduleFrom = null;
  document.getElementById('rescheduleBanner').style.display = 'none';

  // Stale-While-Revalidate：若目標月份已有前端記憶體快取，瞬間渲染並於背景靜默確認更新
  if (monthStr && !autoJump && !skipCache && !backgroundSync && state.monthCache[monthStr]) {
    applyMonthData(state.monthCache[monthStr], false, { fromCache: false });
    showLoading(false);
    silentRefreshMonth(monthStr);
    scheduleNextMonthPrefetch(monthStr);
    return;
  }

  if (!backgroundSync) {
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    showLoading(true, '⏳ 載入排課月曆中...', '正在同步整月課表');
  }

  try {
    const data = await callGasApi('apiGetMonthData', {
      displayName: state.displayName,
      monthStr: monthStr || '',
      autoJump: autoJump === true
    }, false, { trackBootPerf: trackBootPerf });

    if (!data || data.needSelectGroup) {
      state.isCacheReadOnly = false;
      updateSyncBar();
      showLoading(false);
      return;
    }

    state.isCacheReadOnly = false;
    updateSyncBar();
    applyMonthData(data, true, { fromCache: false });

    const effectiveGroupId = data.activeGroupId || state.groupId;
    if (isPendingView()) {
      // 防線 1：即時回應降級為 pending 時，立即清空本地快取
      clearPersistentMonthCache(effectiveGroupId);
    } else if (data.monthStr) {
      state.monthCache[data.monthStr] = data;
      writePersistentMonthCache(effectiveGroupId, data);
    }

    showLoading(false);
    if (trackBootPerf && state.perfEnabled) {
      const startMs = opts.bootStartMs || state.perf.initStartMs || performance.now();
      state.perf.totalInteractiveMs = Math.round(performance.now() - startMs);
      updatePerfUi();
    }

    if (!isPendingView()) {
      scheduleNextMonthPrefetch(data.monthStr);
    }

    // 支援 URL 參數 openTab=members 自動開啟成員管理 Modal（僅具管理權限時生效）
    if (!state.autoOpenedMembersTab) {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('openTab') === 'members' && getUserCapabilities().canManageMembers) {
        state.autoOpenedMembersTab = true;
        openMembersModal();
      }
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (state.isCacheReadOnly || (err && err.errorCode === 'NO_GROUP')) {
      clearPersistentMonthCache(state.groupId);
      state.isCacheReadOnly = false;
      state.monthData = null;
      updateSyncBar();
      hideScheduleWorkspaceForReset();
    }
    if (err && err.errorCode === 'NO_GROUP') {
      showFatalError('尚未綁定訓練群組', err.message || '請先在 LINE 群組中啟用機器人並發送任一訊息完成綁定。');
    } else if (err && err.message === 'TIMEOUT') {
      showFatalError('連線逾時', '網路較慢導致讀取逾時，請重新整理網頁再試一次。');
    } else {
      showFatalError('讀取課表失敗', (err && err.message) ? err.message : String(err));
    }
  } finally {
    if (!backgroundSync) {
      if (prevBtn) prevBtn.disabled = false;
      if (nextBtn) nextBtn.disabled = false;
    }
  }
}

function applyMonthData(data, initTabIfEmpty, options) {
  const opts = options || {};
  state.isCacheReadOnly = opts.fromCache === true;
  state.monthData = data;
  const currentUser = getCurrentUser();
  if (currentUser) {
    state.userId = currentUser.userId;
    state.displayName = currentUser.displayName;
  }
  if (data.activeGroupId) {
    state.groupId = data.activeGroupId;
    try {
      localStorage.setItem(LAST_GROUP_STORAGE_KEY, state.groupId);
    } catch (e) {}
  }
  if (Array.isArray(data.groups)) {
    state.groups = data.groups;
  }
  const matchedGrp = (state.groups || []).find(g => g.groupId === state.groupId);
  state.groupName = data.groupName || (matchedGrp && matchedGrp.groupName) || state.groupName || '';
  state.myBusySlots = (data && data.myBusySlots && typeof data.myBusySlots === 'object') ? data.myBusySlots : {};
  state.currentMonthStr = data.monthStr || state.currentMonthStr;
  state.draftDailyMax = (data.config && data.config.dailyMax) ? data.config.dailyMax : 2;

  if (state.currentTab === 'personal') {
    renderAll();
    return;
  }

  if (isPendingView()) {
    renderAll();
    return;
  }

  if (initTabIfEmpty && !state.currentTab) {
    state.currentTab = isStudentView() ? 'calendar' : 'overview';
  }
  switchTab(state.currentTab || (isStudentView() ? 'calendar' : 'overview'));
}

function openGroupSelectModal(groupsList, mandatory) {
  const list = Array.isArray(groupsList) ? groupsList : state.groups;
  const container = document.getElementById('groupSelectList');
  const closeWrap = document.getElementById('groupSelectCloseWrap');

  if (!list || list.length === 0) {
    container.innerHTML = `<div class="ov-empty">尚未偵測到訓練群組，請先在 LINE 群組中完成登記或報到。</div>`;
  } else {
    container.innerHTML = list.map(g => {
      const isCurrent = g.groupId === state.groupId;
      const roleText = formatGroupRoleLabel(g.role, Boolean(g.isGroupAdmin));
      return `
        <button class="group-option-btn ${isCurrent ? 'active-grp' : ''}" onclick="selectGroup('${escapeHtml(g.groupId)}', this)">
          <div class="group-option-info">
            <span class="group-option-name">${escapeHtml(g.groupName || '訓練群組')}</span>
            <span class="group-option-meta">${escapeHtml(roleText)}</span>
          </div>
          <span class="group-role-tag">${isCurrent ? '目前群組 ✓' : '切換 ▸'}</span>
        </button>
      `;
    }).join('');
  }

  closeWrap.style.display = (!mandatory && state.monthData) ? 'flex' : 'none';
  document.getElementById('groupSelectModalBg').style.display = 'flex';
}

async function selectGroup(targetGroupId, triggerBtn) {
  if (state.inFlight || !targetGroupId) return;
  if (Object.keys(state.pendingChanges).length > 0 || Object.keys(state.pendingWeeklyOverrides).length > 0) {
    if (!confirm('目前有尚未儲存的修改，切換群組將放棄未存檔變更，確定嗎？')) return;
  }

  state.inFlight = true;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    state.groupId = targetGroupId;
    try {
      localStorage.setItem(LAST_GROUP_STORAGE_KEY, targetGroupId);
    } catch (e) {}
    if (state.prefetchTimer) {
      clearTimeout(state.prefetchTimer);
      state.prefetchTimer = null;
    }
    state.monthCache = {};
    state.syncingSlots.clear();
    state.previewAsTrainer = false;
    state.currentTab = '';
    hideUndoBar();
    closeModalById('groupSelectModalBg');
    await loadMonth('', true, { skipCache: true });
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
    state.inFlight = false;
  }
}

// ==========================================
// 視角切換與月曆操作
// ==========================================
function togglePreviewRole() {
  const caps = getUserCapabilities();
  if (!caps.canPreviewTrainerView || !caps.canManageSchedule) return;

  if (Object.keys(state.pendingChanges).length > 0 || Object.keys(state.pendingWeeklyOverrides).length > 0) {
    if (!confirm('目前有尚未儲存的時段修改，切換視角將放棄未存檔修改，確定嗎？')) return;
    state.pendingChanges = {};
    state.pendingWeeklyOverrides = {};
  }
  state.rescheduleFrom = null;
  document.getElementById('rescheduleBanner').style.display = 'none';
  state.previewAsTrainer = !state.previewAsTrainer;
  state.currentTab = state.previewAsTrainer ? 'overview' : 'calendar';
  switchTab(state.currentTab);
}

function switchTab(tab) {
  state.currentTab = tab;
  const tabOverview = document.getElementById('tabOverview');
  const tabCalendar = document.getElementById('tabCalendar');
  const tabPersonal = document.getElementById('tabPersonal');
  if (tabOverview) tabOverview.className = tab === 'overview' ? 'tab-btn active' : 'tab-btn';
  if (tabCalendar) tabCalendar.className = tab === 'calendar' ? 'tab-btn active' : 'tab-btn';
  if (tabPersonal) tabPersonal.className = tab === 'personal' ? 'tab-btn active' : 'tab-btn';

  document.getElementById('viewOverview').style.display = tab === 'overview' ? 'flex' : 'none';
  document.getElementById('viewCalendar').style.display = tab === 'calendar' ? 'block' : 'none';
  const viewPersonal = document.getElementById('viewPersonal');
  if (viewPersonal) viewPersonal.style.display = tab === 'personal' ? 'flex' : 'none';

  renderAll();
  if (tab === 'personal') {
    const targetMonth = state.currentMonthStr || getTodayMonthStr();
    if (!state.personalData || state.personalMonthStr !== targetMonth) {
      loadPersonalSchedule(targetMonth);
    }
  }
}

function getTodayMonthStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(deltaMonths) {
  if (state.inFlight) return;
  const baseMonth = state.currentMonthStr || getTodayMonthStr();
  if (state.currentTab !== 'personal' && (Object.keys(state.pendingChanges).length > 0 || Object.keys(state.pendingWeeklyOverrides).length > 0)) {
    if (!confirm('本月有尚未儲存的修改，確定切換月份嗎？')) return;
  }
  hideUndoBar();
  const p = baseMonth.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1 + deltaMonths, 1, 12, 0, 0);
  const nextStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  if (state.currentTab === 'personal') {
    state.currentMonthStr = nextStr;
    const mp = nextStr.split('-');
    document.getElementById('monthLabel').textContent = `${mp[0]} 年 ${Number(mp[1])} 月`;
    loadPersonalSchedule(nextStr);
    return;
  }
  loadMonth(nextStr, false);
}

function adjDailyMax(delta) {
  if (state.isCacheReadOnly) return;
  state.draftDailyMax = Math.max(1, Math.min(8, state.draftDailyMax + delta));
  document.getElementById('dailyMaxVal').textContent = state.draftDailyMax;
  renderAll();
}

function getSundayStr(dateStr) {
  const p = dateStr.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2], 12, 0, 0);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getEffectiveSlot(dateStr, hour) {
  const key = `${dateStr}_${hour}`;
  if (state.pendingChanges[key]) {
    return { date: dateStr, hour, status: state.pendingChanges[key].status };
  }
  return state.monthData.slots[key] || { date: dateStr, hour, status: 'BLOCKED' };
}

function getEffectiveWeeklyMax(weekStartStr) {
  if (state.pendingWeeklyOverrides[weekStartStr] !== undefined) {
    return state.pendingWeeklyOverrides[weekStartStr];
  }
  if (state.monthData.weeklyLimits[weekStartStr] !== undefined) {
    return state.monthData.weeklyLimits[weekStartStr];
  }
  return state.monthData.config.defaultWeeklyMax;
}

function getWeekBookedCount(weekStartStr) {
  const p = weekStartStr.split('-').map(Number);
  const base = new Date(p[0], p[1] - 1, p[2], 12, 0, 0);
  let count = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(base.getTime() + i * 86400000);
    const dStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
      if (getEffectiveSlot(dStr, h).status === 'BOOKED') count++;
    }
  }
  return count;
}

function renderAll() {
  if (!state.monthData) return;
  const currentUser = getCurrentUser();
  if (!currentUser) return;

  // 頂部顯示真實群組名稱副標
  const subEl = document.getElementById('groupNameSubtitle');
  if (subEl) {
    if (state.groupName) {
      subEl.textContent = `📍 ${state.groupName}`;
      subEl.style.display = 'block';
    } else {
      subEl.style.display = 'none';
    }
  }

  const caps = getUserCapabilities();

  // 依 capabilities 控制「👥 成員」與「🧑‍🏫 臨時教練」管理按鈕（僅 canManageMembers === true 顯示）
  const membersBtn = document.getElementById('btnMembers');
  if (membersBtn) {
    membersBtn.style.display = caps.canManageMembers ? 'inline-block' : 'none';
  }
  const tempCoachesBtn = document.getElementById('btnTempCoaches');
  if (tempCoachesBtn) {
    tempCoachesBtn.style.display = caps.canManageMembers ? 'inline-block' : 'none';
  }

  // 多群組切換按鈕
  const switchBtn = document.getElementById('btnSwitchGroup');
  if (switchBtn) {
    switchBtn.style.display = (state.groups && state.groups.length > 1) ? 'inline-block' : 'none';
  }

  // 依 capabilities 控制右上角「教練視角預覽」切換按鈕（一般非 Admin 學生隱藏）
  const prevBtn = document.getElementById('btnRolePreview');
  if (caps.canPreviewTrainerView && caps.canManageSchedule) {
    prevBtn.style.display = 'inline-block';
    prevBtn.textContent = state.previewAsTrainer ? '🔄 回學生編輯' : '🔄 教練視角';
  } else {
    prevBtn.style.display = 'none';
    state.previewAsTrainer = false;
  }

  const isPending = isPendingView();
  const isStudent = isStudentView();
  const badge = document.getElementById('roleBadge');
  const myTag = currentUser.avatarEmoji || currentUser.displayName;
  const adminCrown = currentUser.isGroupAdmin ? ' 👑' : '';

  if (isPending) {
    badge.textContent = `⏳ 待指派｜${myTag}${adminCrown}`;
    badge.className = 'badge pending';
  } else if (isStudent) {
    badge.textContent = `🎓 學生｜${myTag}${adminCrown}`;
    badge.className = 'badge';
  } else if (state.previewAsTrainer) {
    badge.textContent = `🔄 教練預覽｜${myTag}${adminCrown}`;
    badge.className = 'badge trainer';
  } else {
    badge.textContent = `🏋️ 教練｜${myTag}${adminCrown}`;
    badge.className = 'badge trainer';
  }

  const topbarTabs = document.getElementById('topbarTabs');
  const topbarMonthNav = document.getElementById('topbarMonthNav');
  const noStudentBanner = document.getElementById('noStudentBanner');
  const pendingView = document.getElementById('pendingView');
  const studentControlsEl = document.getElementById('studentControls');
  const studentBottomBarEl = document.getElementById('studentBottomBar');
  const trainerControlsEl = document.getElementById('trainerControls');
  const viewOverviewEl = document.getElementById('viewOverview');
  const viewCalendarEl = document.getElementById('viewCalendar');
  const viewPersonalEl = document.getElementById('viewPersonal');
  const tabOverviewBtn = document.getElementById('tabOverview');
  const tabCalendarBtn = document.getElementById('tabCalendar');
  const tabPersonalBtn = document.getElementById('tabPersonal');

  // 跨群組個人總課表分頁（🌐 我的總課表）：隱藏單群專屬控制列，保留頁籤與月份導覽
  if (state.currentTab === 'personal') {
    if (pendingView) pendingView.style.display = 'none';
    if (topbarTabs) topbarTabs.style.display = 'flex';
    if (topbarMonthNav) topbarMonthNav.style.display = 'flex';
    if (tabOverviewBtn) tabOverviewBtn.style.display = isPending ? 'none' : '';
    if (tabCalendarBtn) tabCalendarBtn.style.display = isPending ? 'none' : '';
    if (tabPersonalBtn) tabPersonalBtn.style.display = '';
    if (noStudentBanner) noStudentBanner.style.display = 'none';
    studentControlsEl.style.display = 'none';
    studentBottomBarEl.style.display = 'none';
    trainerControlsEl.style.display = 'none';
    viewOverviewEl.style.display = 'none';
    viewCalendarEl.style.display = 'none';
    document.getElementById('rescheduleBanner').style.display = 'none';
    if (viewPersonalEl) viewPersonalEl.style.display = 'flex';
    const mp = (state.currentMonthStr || getTodayMonthStr()).split('-');
    document.getElementById('monthLabel').textContent = `${mp[0]} 年 ${Number(mp[1])} 月`;
    renderPersonalSchedule();
    return;
  }

  if (tabOverviewBtn) tabOverviewBtn.style.display = '';
  if (tabCalendarBtn) tabCalendarBtn.style.display = '';
  if (tabPersonalBtn) tabPersonalBtn.style.display = '';
  if (viewPersonalEl) viewPersonalEl.style.display = 'none';

  // pending 身分專屬降級畫面：隱藏月曆與排課控制列
  if (isPending) {
    if (topbarTabs) topbarTabs.style.display = 'none';
    if (topbarMonthNav) topbarMonthNav.style.display = 'none';
    if (noStudentBanner) noStudentBanner.style.display = 'none';
    studentControlsEl.style.display = 'none';
    studentBottomBarEl.style.display = 'none';
    trainerControlsEl.style.display = 'none';
    viewOverviewEl.style.display = 'none';
    viewCalendarEl.style.display = 'none';
    document.getElementById('rescheduleBanner').style.display = 'none';

    if (pendingView) {
      pendingView.style.display = 'flex';
      const pendingTitle = document.getElementById('pendingTitle');
      const pendingMessage = document.getElementById('pendingMessage');
      const pendingAdminHint = document.getElementById('pendingAdminHint');
      const btnPendingManage = document.getElementById('btnPendingManageMembers');
      const btnPendingPersonal = document.getElementById('btnPendingPersonal');
      const btnPendingSwitch = document.getElementById('btnPendingSwitchGroup');

      if (pendingTitle) {
        pendingTitle.textContent = caps.canManageMembers ? '👑 群組管理員初始化' : '等待指派群組身分';
      }
      if (pendingMessage) {
        const displayGroup = state.groupName || '此訓練群組';
        pendingMessage.textContent = `⏳ 您已成功加入「${displayGroup}」，請等待群組管理員為您指派學生或教練身分。`;
      }
      if (pendingAdminHint) {
        pendingAdminHint.style.display = caps.canManageMembers ? 'block' : 'none';
      }
      if (btnPendingManage) {
        btnPendingManage.style.display = caps.canManageMembers ? 'block' : 'none';
      }
      const hasOtherActiveGroup = (state.groups || []).some(g => g.groupId !== state.groupId && g.role && g.role !== 'pending');
      if (btnPendingPersonal) {
        btnPendingPersonal.style.display = hasOtherActiveGroup ? 'block' : 'none';
      }
      if (btnPendingSwitch) {
        btnPendingSwitch.style.display = (state.groups && state.groups.length > 1) ? 'block' : 'none';
      }
    }
    return;
  }

  // 非 pending 身分：顯示完整月曆與對應控制列
  if (pendingView) pendingView.style.display = 'none';
  if (topbarTabs) topbarTabs.style.display = 'flex';
  if (topbarMonthNav) topbarMonthNav.style.display = 'flex';
  if (noStudentBanner) {
    noStudentBanner.style.display = (!state.monthData.hasStudent && !isStudent) ? 'block' : 'none';
  }
  viewOverviewEl.style.display = state.currentTab === 'overview' ? 'flex' : 'none';
  viewCalendarEl.style.display = state.currentTab === 'calendar' ? 'block' : 'none';

  studentControlsEl.style.display = isStudent ? 'flex' : 'none';
  studentBottomBarEl.style.display = isStudent ? 'flex' : 'none';
  trainerControlsEl.style.display = isStudent ? 'none' : 'flex';

  // 細粒度按鈕依 capabilities 控制顯示
  const myEmojiBtn = trainerControlsEl.querySelector('button[onclick="openMyEmojiModal()"]');
  if (myEmojiBtn) myEmojiBtn.style.display = caps.canSetEmoji ? 'inline-block' : 'none';

  document.querySelectorAll('button[onclick="openExportModal()"]').forEach(btn => {
    btn.style.display = caps.canExportSchedule ? 'inline-block' : 'none';
  });
  document.querySelectorAll('button[onclick="openImportModal()"], button[onclick="openSettingsModal()"]').forEach(btn => {
    btn.style.display = caps.canManageSchedule ? 'inline-block' : 'none';
  });

  document.getElementById('dailyMaxVal').textContent = state.draftDailyMax;

  const mp = state.currentMonthStr.split('-');
  document.getElementById('monthLabel').textContent = `${mp[0]} 年 ${Number(mp[1])} 月`;

  renderOverviewList();
  renderMonthGrid();
  if (state.activeModalDate && document.getElementById('dayModalBg').style.display === 'flex') {
    renderDayModalContent(state.activeModalDate);
  }
  applyReadOnlyLockState();
}

function renderMonthGrid() {
  const grid = document.getElementById('calGrid');
  const dates = state.monthData.monthDates;
  const firstP = dates[0].split('-').map(Number);
  const leadingPads = new Date(firstP[0], firstP[1] - 1, firstP[2], 12, 0, 0).getDay();

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  let html = '';
  for (let i = 0; i < leadingPads; i++) {
    html += `<div class="day-cell pad"></div>`;
  }

  dates.forEach(dStr => {
    let openCnt = 0;
    let bookedCnt = 0;
    let otherBusyCnt = 0;
    for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
      const st = getEffectiveSlot(dStr, h).status;
      if (st === 'OPEN') openCnt++;
      else if (st === 'BOOKED') bookedCnt++;
      if (state.myBusySlots && state.myBusySlots[`${dStr}_${h}`] && state.myBusySlots[`${dStr}_${h}`].length > 0) {
        otherBusyCnt++;
      }
    }

    const totalActive = bookedCnt + openCnt;
    let cls = 'day-cell';
    if (dStr === todayStr) cls += ' today';
    if (bookedCnt > 0) cls += ' has-booked';
    else if (openCnt > 0) cls += ' has-open';
    if (otherBusyCnt > 0) cls += ' has-other-busy';

    let badgeHtml = `<div class="day-badge off">—</div>`;
    if (bookedCnt > 0) {
      badgeHtml = `<div class="day-badge booked">${bookedCnt}/${totalActive}</div>`;
    } else if (openCnt > 0) {
      badgeHtml = `<div class="day-badge open">+${openCnt}</div>`;
    }

    html += `
      <div class="${cls}" onclick="openDayModal('${dStr}')">
        <div class="day-num">${Number(dStr.slice(8))}</div>
        ${badgeHtml}
      </div>
    `;
  });

  grid.innerHTML = html;
}

function renderOverviewList() {
  const wrap = document.getElementById('viewOverview');
  const dates = state.monthData.monthDates;
  const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
  const isStudent = isStudentView();
  const caps = getUserCapabilities();
  const canAdminAssign = Boolean(caps.canManageMembers);
  let html = '';
  let activeDaysCount = 0;

  dates.forEach(dStr => {
    const daySlots = [];
    let dBooked = 0;
    for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
      const s = getEffectiveSlot(dStr, h);
      if (s.status === 'BOOKED') dBooked++;
      if (s.status === 'OPEN' || s.status === 'BOOKED') {
        daySlots.push(s);
      }
    }

    if (daySlots.length === 0) return;
    activeDaysCount++;

    const p = dStr.split('-').map(Number);
    const dow = new Date(p[0], p[1] - 1, p[2], 12, 0, 0).getDay();
    const weekStart = getSundayStr(dStr);
    const wMax = getEffectiveWeeklyMax(weekStart);
    const wBooked = getWeekBookedCount(weekStart);

    html += `
      <div class="ov-card">
        <div class="ov-date">
          <span>📆 ${p[1]}/${p[2]}（${dayNames[dow]}）</span>
          <span style="font-size:11px; color:#64748B;">本週 ${wBooked}/${wMax} 堂</span>
        </div>
    `;

    daySlots.forEach(s => {
      const slotKey = `${dStr}_${s.hour}`;
      const isSyncing = state.syncingSlots.has(slotKey);
      const isReadOnly = state.isCacheReadOnly === true;
      const syncCls = isSyncing ? ' is-syncing' : '';
      const roCls = isReadOnly ? ' is-readonly' : '';
      const roAttr = isReadOnly ? ' aria-disabled="true"' : '';

      if (s.status === 'BOOKED') {
        const isMine = s.trainerId === state.userId;
        const canManageSlot = isMine || (canAdminAssign && isSavedBookedSlot(dStr, s.hour));
        const isReschedSrc = state.rescheduleFrom && state.rescheduleFrom.date === dStr && state.rescheduleFrom.hour === s.hour;
        const tag = escapeHtml(s.trainerTag || s.trainerName);
        const tempBadge = isTempCoachId(s.trainerId) ? ' <span class="temp-tag-badge">臨時</span>' : '';
        const rightText = isSyncing ? '同步中...' : (isReadOnly ? '同步中...' : (canManageSlot ? '管理 ▸' : '已預約'));
        html += `
          <div class="ov-slot booked ${isMine ? 'mine' : ''} ${isReschedSrc ? 'resched-src' : ''}${syncCls}${roCls}" data-slot-key="${slotKey}"${roAttr} ${(isSyncing || isReadOnly) ? '' : `onclick="onOverviewSlotClick('${dStr}', ${s.hour}, this)"`}>
            <span>${padHour(s.hour)}｜${tag}${tempBadge}${isReschedSrc ? '（改期原時段）' : ''}</span>
            <span style="font-size:11px;">${rightText}</span>
          </div>
        `;
      } else {
        const isSameDayAsResched = state.rescheduleFrom && state.rescheduleFrom.date === dStr;
        const effDayFull = isSameDayAsResched ? ((dBooked - 1) >= state.monthData.config.dailyMax) : (dBooked >= state.monthData.config.dailyMax);
        const isSameWeekAsResched = state.rescheduleFrom && (getSundayStr(state.rescheduleFrom.date) === weekStart);
        const effWeekFull = isSameWeekAsResched ? ((wBooked - 1) >= wMax) : (wBooked >= wMax);

        const busyEntries = (state.myBusySlots && state.myBusySlots[slotKey]) || [];
        const hasOtherBusy = busyEntries.length > 0;
        const busyGroupName = hasOtherBusy ? escapeHtml(busyEntries[0].groupName || '其他群組') : '';
        const showAssignBtn = canAdminAssign && !isSyncing && isSavedOpenSlot(dStr, s.hour);
        const assignBtnHtml = showAssignBtn
          ? `<button type="button" class="btn-slot-assign" data-assign-key="${slotKey}" ${isReadOnly ? 'disabled' : ''} onclick="event.stopPropagation(); openAdminAssignModal('${dStr}', ${s.hour})">👤 指派</button>`
          : '';

        if (!isStudent && !isSyncing && hasOtherBusy) {
          html += `
            <div class="ov-slot open other-busy${roCls}" data-slot-key="${slotKey}"${roAttr} ${isReadOnly ? '' : `onclick="onOverviewSlotClick('${dStr}', ${s.hour}, this)"`}>
              <span>${padHour(s.hour)}｜⛔ 他群有課：${busyGroupName}</span>
              <span class="ov-slot-right">${assignBtnHtml}<span style="font-size:11px; font-weight:700;">撞課阻擋</span></span>
            </div>
          `;
        } else if (!isStudent && !isSyncing && (effWeekFull || effDayFull)) {
          html += `
            <div class="ov-slot open-locked" data-slot-key="${slotKey}">
              <span>${padHour(s.hour)}｜已達${effWeekFull ? '週' : '日'}上限</span>
              <span style="font-size:11px;">鎖定</span>
            </div>
          `;
        } else {
          const actionText = isSyncing ? '同步中...' : (isReadOnly ? '同步中...' : (isStudent ? '編輯 ▸' : (state.rescheduleFrom ? '點此改期 ▸' : '點一下認領 ▸')));
          const busyHint = (isStudent && hasOtherBusy) ? ` <span class="busy-tag">（⛔ 他群：${busyGroupName}）</span>` : '';
          html += `
            <div class="ov-slot open${hasOtherBusy ? ' other-busy' : ''}${syncCls}${roCls}" data-slot-key="${slotKey}"${roAttr} ${(isSyncing || isReadOnly) ? '' : `onclick="onOverviewSlotClick('${dStr}', ${s.hour}, this)"`}>
              <span>${padHour(s.hour)}｜🟢 待認領${busyHint}</span>
              <span class="ov-slot-right">${assignBtnHtml}<span style="font-size:12px; font-weight:700;">${actionText}</span></span>
            </div>
          `;
        }
      }
    });

    html += `</div>`;
  });

  if (activeDaysCount === 0) {
    wrap.innerHTML = `<div class="ov-empty">本月目前尚無開放或已預約的時段。</div>`;
  } else {
    wrap.innerHTML = html;
  }
}

function onOverviewSlotClick(dateStr, hour, triggerEl) {
  if (state.isCacheReadOnly) return;
  const caps = getUserCapabilities();
  if (caps.canManageMembers && isSavedBookedSlot(dateStr, hour)) {
    const slot = state.monthData.slots[`${dateStr}_${hour}`];
    if (slot) {
      openCoachManageModal(slot);
      return;
    }
  }
  if (isStudentView()) {
    openDayModal(dateStr);
  } else {
    handleCoachSlotAction(dateStr, hour, triggerEl);
  }
}

function openDayModal(dateStr) {
  state.activeModalDate = dateStr;
  renderDayModalContent(dateStr);
  document.getElementById('dayModalBg').style.display = 'flex';
}

function renderDayModalContent(dateStr) {
  const p = dateStr.split('-').map(Number);
  const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
  const dow = new Date(p[0], p[1] - 1, p[2], 12, 0, 0).getDay();
  const isStudent = isStudentView();

  const weekStart = getSundayStr(dateStr);
  const wMax = getEffectiveWeeklyMax(weekStart);
  const wBooked = getWeekBookedCount(weekStart);

  let dBooked = 0;
  for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
    if (getEffectiveSlot(dateStr, h).status === 'BOOKED') dBooked++;
  }

  document.getElementById('dModalTitle').textContent = `📆 ${p[1]}/${p[2]}（${dayNames[dow]}）`;
  document.getElementById('dModalSub').textContent = isStudent
    ? `點擊切換「禁排 ⇄ ✅ 可排」（當日 ${dBooked}/${state.draftDailyMax} 堂、本週 ${wBooked}/${wMax} 堂）`
    : `當日 ${dBooked}/${state.monthData.config.dailyMax} 堂｜本週 ${wBooked}/${wMax} 堂`;

  const wBox = document.getElementById('weekRuleBox');
  if (isStudent) {
    wBox.style.display = 'flex';
    document.getElementById('selWeekMaxVal').textContent = wMax;
  } else {
    wBox.style.display = 'none';
  }

  const listEl = document.getElementById('daySlotList');
  const caps = getUserCapabilities();
  const canAdminAssign = Boolean(caps.canManageMembers);
  let html = '';
  for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
    const slotKey = `${dateStr}_${h}`;
    const isSyncing = state.syncingSlots.has(slotKey);
    const s = getEffectiveSlot(dateStr, h);
    const busyEntries = (state.myBusySlots && state.myBusySlots[slotKey]) || [];
    const hasOtherBusy = busyEntries.length > 0;
    const busyName = hasOtherBusy ? escapeHtml(busyEntries[0].groupName || '他群') : '';
    let cls = 'slot-btn';
    let label = `${padHour(h)}｜${isStudent ? '禁排' : '未開放'}`;

    if (s.status === 'BOOKED') {
      const isMine = s.trainerId === state.userId;
      cls += isMine ? ' booked mine' : ' booked';
      const tempSuffix = isTempCoachId(s.trainerId) ? ' [臨時]' : '';
      label = `${padHour(h)}｜${escapeHtml(s.trainerTag || s.trainerName)}${tempSuffix}`;
    } else if (hasOtherBusy && s.status !== 'OPEN') {
      cls += ' other-busy';
      label = `${padHour(h)}｜⛔ 他群有課：${busyName}`;
    } else if (s.status === 'OPEN') {
      if (!isStudent) {
        const isSameDayAsResched = state.rescheduleFrom && state.rescheduleFrom.date === dateStr;
        const effDayFull = isSameDayAsResched ? ((dBooked - 1) >= state.monthData.config.dailyMax) : (dBooked >= state.monthData.config.dailyMax);
        const isSameWeekAsResched = state.rescheduleFrom && (getSundayStr(state.rescheduleFrom.date) === weekStart);
        const effWeekFull = isSameWeekAsResched ? ((wBooked - 1) >= wMax) : (wBooked >= wMax);

        if (!isSyncing && hasOtherBusy) {
          cls += ' other-busy';
          label = `${padHour(h)}｜⛔ 他群有課：${busyName}`;
        } else if (!isSyncing && effWeekFull) {
          cls += ' open-locked';
          label = `${padHour(h)}｜達週上限`;
        } else if (!isSyncing && effDayFull) {
          cls += ' open-locked';
          label = `${padHour(h)}｜達日上限`;
        } else {
          cls += state.rescheduleFrom ? ' open reschedule-target' : ' open';
          label = `${padHour(h)}｜${state.rescheduleFrom ? '點此改期' : '🟢 認領'}`;
        }
      } else {
        cls += hasOtherBusy ? ' open other-busy' : ' open';
        label = hasOtherBusy ? `${padHour(h)}｜⛔ 他群：${busyName}` : `${padHour(h)}｜✅ 可排`;
      }
    }

    if (isSyncing) {
      cls += ' is-syncing';
      label = `${padHour(h)}｜⏳ 同步中`;
    } else if (state.isCacheReadOnly) {
      cls += ' is-readonly';
    }

    const disabledSlot = isSyncing || state.isCacheReadOnly;
    const roAttr = state.isCacheReadOnly ? ' aria-disabled="true"' : '';
    const slotBtnHtml = `<div class="${cls}" data-slot-key="${slotKey}"${roAttr} ${disabledSlot ? '' : `onclick="onModalSlotClick('${dateStr}', ${h}, this)"`}>${label}</div>`;
    if (canAdminAssign && !isSyncing && isSavedOpenSlot(dateStr, h)) {
      html += `
        <div class="slot-cell-wrap">
          ${slotBtnHtml}
          <button type="button" class="btn-slot-assign day-assign-btn" data-assign-key="${slotKey}" ${state.isCacheReadOnly ? 'disabled' : ''} onclick="event.stopPropagation(); openAdminAssignModal('${dateStr}', ${h})">👤 指派</button>
        </div>
      `;
    } else {
      html += slotBtnHtml;
    }
  }
  listEl.innerHTML = html;
  applyReadOnlyLockState();
}

function adjSelectedWeekMax(delta) {
  if (state.isCacheReadOnly) return;
  if (!state.activeModalDate) return;
  const wk = getSundayStr(state.activeModalDate);
  const cur = getEffectiveWeeklyMax(wk);
  state.pendingWeeklyOverrides[wk] = Math.max(0, Math.min(21, cur + delta));
  renderDayModalContent(state.activeModalDate);
}

function onModalSlotClick(dateStr, hour, triggerEl) {
  if (state.isCacheReadOnly) return;
  const caps = getUserCapabilities();
  if (isStudentView()) {
    const key = `${dateStr}_${hour}`;
    if (caps.canManageMembers && isSavedBookedSlot(dateStr, hour)) {
      const bookedSlot = state.monthData.slots[key];
      if (bookedSlot) {
        closeModalById('dayModalBg');
        openCoachManageModal(bookedSlot);
        return;
      }
    }
    const baseSlot = state.monthData.slots[key] || { status: 'BLOCKED' };
    const cur = getEffectiveSlot(dateStr, hour).status;
    const next = (cur === 'OPEN') ? 'BLOCKED' : 'OPEN';
    const busyEntries = (state.myBusySlots && state.myBusySlots[key]) || [];
    // 學生欲開放時段若他群已有 BOOKED 課程，前端直接跳撞課阻擋 Modal 不允許開放
    if (next === 'OPEN' && busyEntries.length > 0) {
      openConflictModal('self', busyEntries, dateStr, hour);
      return;
    }
    if (next === baseSlot.status) {
      delete state.pendingChanges[key];
    } else {
      state.pendingChanges[key] = { date: dateStr, hour, status: next };
    }
    renderAll();
    return;
  }

  handleCoachSlotAction(dateStr, hour, triggerEl);
}

function handleCoachSlotAction(dateStr, hour, triggerEl) {
  if (state.isCacheReadOnly || state.inFlight) return;
  const caps = getUserCapabilities();
  const s = getEffectiveSlot(dateStr, hour);
  if (s.status === 'BOOKED' && caps.canManageMembers && isSavedBookedSlot(dateStr, hour)) {
    closeModalById('dayModalBg');
    openCoachManageModal(state.monthData.slots[`${dateStr}_${hour}`] || s);
    return;
  }
  if (!caps.canBookSlots && !(caps.canPreviewTrainerView && state.previewAsTrainer)) return;
  const key = `${dateStr}_${hour}`;
  if (state.syncingSlots.has(key)) return;
  const weekStart = getSundayStr(dateStr);
  const wMax = getEffectiveWeeklyMax(weekStart);
  const wBooked = getWeekBookedCount(weekStart);

  let dBooked = 0;
  for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
    if (getEffectiveSlot(dateStr, h).status === 'BOOKED') dBooked++;
  }

  if (s.status === 'OPEN') {
    const busyEntries = (state.myBusySlots && state.myBusySlots[key]) || [];
    if (busyEntries.length > 0) {
      closeModalById('dayModalBg');
      openConflictModal('trainer', busyEntries, dateStr, hour);
      return;
    }
    if (state.rescheduleFrom) {
      const effWeek = (getSundayStr(state.rescheduleFrom.date) === weekStart) ? (wBooked - 1) : wBooked;
      const effDay = (state.rescheduleFrom.date === dateStr) ? (dBooked - 1) : dBooked;
      if (effWeek >= wMax || effDay >= state.monthData.config.dailyMax) {
        alert('目標時段已達單日或每週堂數上限。');
        return;
      }
      closeModalById('dayModalBg');
      execCancelOrReschedule(state.rescheduleFrom.date, state.rescheduleFrom.hour, dateStr, hour, triggerEl);
      return;
    }

    if (wBooked >= wMax) {
      alert(`該週已達上限（${wMax} 堂），無法再預約。`);
      return;
    }
    if (dBooked >= state.monthData.config.dailyMax) {
      alert(`當日已達單日上限（${state.monthData.config.dailyMax} 堂），請改選其他日期。`);
      return;
    }

    closeModalById('dayModalBg');
    execBook(dateStr, hour, triggerEl);
  } else if (s.status === 'BOOKED') {
    if (s.trainerId !== state.userId) {
      alert(`此時段已由「${s.trainerTag || s.trainerName}」預約。`);
      return;
    }
    closeModalById('dayModalBg');
    openCoachManageModal(s);
  }
}

function stageBlockBookedSlotAsStudent(dateStr, hour) {
  closeModalById('coachModalBg');
  const key = `${dateStr}_${hour}`;
  state.pendingChanges[key] = { date: dateStr, hour: Number(hour), status: 'BLOCKED' };
  renderAll();
  showToast('ℹ️ 已暫存為禁排（請按底部儲存生效）', 'info');
}

function openCoachManageModal(slot) {
  const caps = getUserCapabilities();
  const isMine = slot.trainerId === state.userId;
  const canCoachSelfManage = isMine && !isStudentView() && (caps.canBookSlots || (caps.canPreviewTrainerView && state.previewAsTrainer));
  const coachLabel = `${slot.trainerTag || slot.trainerName || '教練'}${isTempCoachId(slot.trainerId) ? ' [臨時]' : ''}`;
  document.getElementById('cModalTitle').textContent = `已排時段：${slot.date.slice(5)} ${padHour(slot.hour)}｜${coachLabel}`;
  const descEl = document.getElementById('cModalDesc');
  if (descEl) {
    descEl.textContent = caps.canManageMembers && !canCoachSelfManage
      ? '您可取消此時段的教練指派，退回「學生已開放、未認領」狀態：'
      : '您可以一鍵換到其他開放空檔，或取消釋出額度：';
  }
  const act = document.getElementById('cModalActions');
  const btns = [];
  if (canCoachSelfManage) {
    btns.push(`<button id="btnCoachResched" class="btn-warn" onclick="startRescheduleMode('${slot.date}', ${slot.hour})">🔄 改期（換到其他綠色空檔）</button>`);
  }
  if (caps.canManageMembers) {
    btns.push(`<button id="btnAdminUnassignSlot" class="btn-danger" onclick="confirmAdminUnassignSlot('${slot.date}', ${slot.hour})">❌ 取消指派（退回待認領）</button>`);
  } else if (canCoachSelfManage) {
    btns.push(`<button id="btnCoachCancel" class="btn-danger" onclick="execCancelOrReschedule('${slot.date}', ${slot.hour}, null, null, this)">❌ 取消此時段（釋出額度）</button>`);
  }
  if (isStudentView() && caps.canManageMembers) {
    btns.push(`<button class="btn-secondary" onclick="stageBlockBookedSlotAsStudent('${slot.date}', ${slot.hour})">⛔ 設回禁排（暫存草稿）</button>`);
  }
  btns.push(`<button class="btn-cancel" onclick="closeModalById('coachModalBg')">↩️ 關閉</button>`);
  act.innerHTML = btns.join('');
  document.getElementById('coachModalBg').style.display = 'flex';
}

function startRescheduleMode(dateStr, hour) {
  closeModalById('coachModalBg');
  state.rescheduleFrom = { date: dateStr, hour };
  document.getElementById('rescheduleText').textContent = `🔄 改期中（原 ${dateStr.slice(5)} ${padHour(hour)}）：請點選綠色空檔`;
  document.getElementById('rescheduleBanner').style.display = 'flex';
  renderAll();
}

function cancelRescheduleMode() {
  state.rescheduleFrom = null;
  document.getElementById('rescheduleBanner').style.display = 'none';
  renderAll();
}

async function handleTimeoutRecovery(fallbackMsg) {
  showLoading(true, '⏳ 網路較慢，正在確認同步結果...', '');
  try {
    invalidateFrontendMonthCache([state.currentMonthStr], false);
    const res = await callGasApi('apiGetMonthData', {
      displayName: state.displayName,
      monthStr: state.currentMonthStr,
      autoJump: false
    }, false);
    if (res && !res.needSelectGroup) {
      if (res.monthStr) state.monthCache[res.monthStr] = res;
      applyMonthData(res, false);
    }
    showLoading(false);
    showToast('ℹ️ 已自動重新同步最新課表狀態，請確認畫面結果。', 'info');
  } catch (e) {
    showLoading(false);
    showToast(fallbackMsg || '網路連線不穩，請重新整理畫面確認。', 'error');
  }
}

// ==========================================
// 樂觀更新與非同步寫入操作（單格層級快照回滾 ＋ 細粒度同步鎖定）
// ==========================================
async function execBook(dateStr, hour, triggerEl) {
  if (state.isCacheReadOnly || !state.monthData || !state.monthData.slots) return;
  const key = `${dateStr}_${hour}`;
  if (state.syncingSlots.has(key)) return;

  const targetMonth = state.currentMonthStr;
  // 僅針對該單一時段保存操作前快照，避免連點多格時互相覆蓋
  const prevSlotSnapshot = state.monthData.slots[key] ? Object.assign({}, state.monthData.slots[key]) : null;
  const currentUser = getCurrentUser();
  const myTag = (currentUser && (currentUser.avatarEmoji || currentUser.displayName)) || state.displayName;

  // 1. 立即更新記憶體狀態與畫面（無全螢幕 Loading 遮罩）
  state.monthData.slots[key] = Object.assign({}, prevSlotSnapshot || { date: dateStr, hour: Number(hour) }, {
    date: dateStr,
    hour: Number(hour),
    status: 'BOOKED',
    trainerId: state.userId,
    trainerName: state.displayName,
    trainerTag: myTag
  });
  state.syncingSlots.add(key);
  state.activeWrites++;
  updateSyncBar();
  renderCalendar();

  // 2. 背景非同步呼叫後端
  try {
    const res = await callGasApi('apiBookSlot', {
      displayName: state.displayName,
      monthStr: targetMonth,
      dateStr,
      hour
    }, true);

    if (res && !res.needSelectGroup) {
      applyUpdatedSlots(res.updatedSlots, res.affectedMonths || [dateStr.slice(0, 7)]);
      const undoTok = res.undoToken || res.undoId;
      if (undoTok) {
        showUndoBar(undoTok, res.undoLabel || `已認領 ${dateStr.slice(5)} ${padHour(hour)}`);
      }
      if (res.requireRefresh) {
        silentRefreshMonth(targetMonth);
      }
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    // 失敗或搶課衝突：僅回滾此單一時段，不影響其他已成功或同步中的時段
    rollbackSingleSlot(targetMonth, key, prevSlotSnapshot);
    invalidateFrontendMonthCache([targetMonth, dateStr.slice(0, 7)], false);
    if (err && err.errorCode === 'CROSS_GROUP_CONFLICT') {
      openConflictModal(err.conflictTarget || 'trainer', err.conflicts || [], dateStr, hour);
      return;
    }
    const errMsg = (err && err.errorCode === 'SLOT_CONFLICT')
      ? (err.message || '此時段剛剛已被預約，已為您更新最新課表')
      : (err && err.message === 'TIMEOUT')
        ? '網路連線逾時，已於背景重新同步最新課表'
        : ((err && err.message) ? err.message : '預約失敗，已還原此時段');
    showToast('❌ ' + errMsg, 'error', 4200);
    silentRefreshMonth(targetMonth);
  } finally {
    state.syncingSlots.delete(key);
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    renderCalendar();
  }
}

async function execCancelOrReschedule(oldDate, oldHour, newDate, newHour, triggerBtn) {
  if (state.isCacheReadOnly || !state.monthData || !state.monthData.slots) return;
  const oldKey = `${oldDate}_${oldHour}`;
  const newKey = newDate ? `${newDate}_${newHour}` : '';
  if (state.syncingSlots.has(oldKey) || (newKey && state.syncingSlots.has(newKey))) return;

  closeModalById('coachModalBg');
  state.rescheduleFrom = null;
  document.getElementById('rescheduleBanner').style.display = 'none';

  const targetMonth = state.currentMonthStr;
  // 單格層級快照（改期時保存舊格與新格兩份快照）
  const prevOldSlot = state.monthData.slots[oldKey] ? Object.assign({}, state.monthData.slots[oldKey]) : null;
  const prevNewSlot = (newKey && state.monthData.slots[newKey]) ? Object.assign({}, state.monthData.slots[newKey]) : null;
  const currentUser = getCurrentUser();
  const fallbackTag = (currentUser && (currentUser.avatarEmoji || currentUser.displayName)) || state.displayName;

  // 1. 立即更新記憶體狀態與畫面
  if (state.monthData.slots[oldKey]) {
    state.monthData.slots[oldKey] = Object.assign({}, prevOldSlot, {
      status: 'OPEN',
      trainerId: '',
      trainerName: '',
      trainerTag: ''
    });
  }
  if (newKey) {
    state.monthData.slots[newKey] = Object.assign({}, prevNewSlot || { date: newDate, hour: Number(newHour) }, {
      date: newDate,
      hour: Number(newHour),
      status: 'BOOKED',
      trainerId: (prevOldSlot && prevOldSlot.trainerId) || state.userId,
      trainerName: (prevOldSlot && prevOldSlot.trainerName) || state.displayName,
      trainerTag: (prevOldSlot && prevOldSlot.trainerTag) || fallbackTag
    });
  }

  state.syncingSlots.add(oldKey);
  if (newKey) state.syncingSlots.add(newKey);
  state.activeWrites++;
  updateSyncBar();
  renderCalendar();

  // 2. 背景非同步呼叫後端
  try {
    const res = await callGasApi('apiCancelOrRescheduleSlot', {
      displayName: state.displayName,
      monthStr: targetMonth,
      oldDate,
      oldHour,
      newDate,
      newHour
    }, true);

    if (res && !res.needSelectGroup) {
      const affected = res.affectedMonths || [oldDate.slice(0, 7), ...(newDate ? [newDate.slice(0, 7)] : [])];
      applyUpdatedSlots(res.updatedSlots, affected);
      const undoTok = res.undoToken || res.undoId;
      if (undoTok) {
        showUndoBar(undoTok, res.undoLabel || (newDate ? '已完成改期' : '已取消預約'));
      }
      const isCrossMonth = !!(newDate && oldDate.slice(0, 7) !== newDate.slice(0, 7));
      if (res.requireRefresh || isCrossMonth) {
        silentRefreshMonth(targetMonth);
      }
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    // 僅回滾本次受影響的單格快照
    rollbackSingleSlot(targetMonth, oldKey, prevOldSlot);
    if (newKey) rollbackSingleSlot(targetMonth, newKey, prevNewSlot);
    invalidateFrontendMonthCache([targetMonth, oldDate.slice(0, 7), ...(newDate ? [newDate.slice(0, 7)] : [])], false);
    if (err && err.errorCode === 'CROSS_GROUP_CONFLICT') {
      openConflictModal(err.conflictTarget || 'trainer', err.conflicts || [], newDate || oldDate, newDate ? newHour : oldHour);
      return;
    }
    const errMsg = (err && err.errorCode === 'SLOT_CONFLICT')
      ? (err.message || '時段狀態已變更，已為您更新最新課表')
      : (err && err.message === 'TIMEOUT')
        ? '網路連線逾時，已於背景重新同步最新課表'
        : ((err && err.message) ? err.message : '操作失敗，已還原狀態');
    showToast('❌ ' + errMsg, 'error', 4200);
    silentRefreshMonth(targetMonth);
  } finally {
    state.syncingSlots.delete(oldKey);
    if (newKey) state.syncingSlots.delete(newKey);
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    renderCalendar();
  }
}

async function execUndo() {
  if (state.isCacheReadOnly || state.inFlight || !state.lastUndoId) return;
  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  const btn = document.getElementById('btnUndo');
  const origText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 復原中...';
  }
  const targetUndo = state.lastUndoId;
  hideUndoBar();
  showLoading(true, '⏳ 正在復原剛才的操作...', '');
  try {
    const res = await callGasApi('apiUndoScheduleAction', {
      undoId: targetUndo,
      monthStr: state.currentMonthStr
    }, true);
    if (res && !res.needSelectGroup) {
      invalidateFrontendMonthCache(res.affectedMonths, !res.affectedMonths);
      if (res.slots) {
        applyMonthData(res, false);
        showLoading(false);
      } else {
        showLoading(false);
        await silentRefreshMonth(state.currentMonthStr);
      }
      showToast(res.toastMessage || '↩️ 已復原操作', 'success');
    } else {
      showLoading(false);
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
    invalidateFrontendMonthCache([state.currentMonthStr], false);
    silentRefreshMonth(state.currentMonthStr);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

function openMyEmojiModal() {
  if (state.isCacheReadOnly || !getUserCapabilities().canSetEmoji) return;
  const u = getCurrentUser();
  document.getElementById('myEmojiInput').value = (u && u.avatarEmoji) ? u.avatarEmoji : '';
  document.getElementById('myEmojiModalBg').style.display = 'flex';
}

function pickPresetEmoji(em) {
  document.getElementById('myEmojiInput').value = em;
}

async function submitMyEmoji() {
  if (!getUserCapabilities().canSetEmoji) return;
  if (state.inFlight) return;
  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  const btn = document.getElementById('btnSaveMyEmoji');
  const origText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 儲存中...';
  }
  const em = document.getElementById('myEmojiInput').value.trim();
  closeModalById('myEmojiModalBg');
  showLoading(true, '⏳ 正在儲存代表符號...', '');
  try {
    const res = await callGasApi('apiSaveMyEmoji', {
      displayName: state.displayName,
      emoji: em,
      currentMonthStr: state.currentMonthStr
    }, true);
    if (res && !res.needSelectGroup) {
      invalidateFrontendMonthCache(null, true);
      applyMonthData(res, false);
      showLoading(false);
      const u = getCurrentUser();
      showToast(`✅ 已設定你的代表符號為「${em || (u ? u.displayName : '')}」！`, 'success');
    } else {
      showLoading(false);
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

async function saveStudentMonth(notifyGroup) {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageSchedule) return;
  if (state.inFlight) return;
  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  const b1 = document.getElementById('btnSaveOnly');
  const b2 = document.getElementById('btnSaveNotify');
  const t1 = b1.textContent;
  const t2 = b2.textContent;
  b1.disabled = true;
  b2.disabled = true;
  if (notifyGroup) b2.textContent = '⏳ 儲存並通知中...';
  else b1.textContent = '⏳ 儲存中...';

  const dailyMaxChanged = !!(state.monthData && state.monthData.config && state.draftDailyMax !== state.monthData.config.dailyMax);
  showLoading(true, notifyGroup ? '⏳ 儲存並發送通知...' : '⏳ 儲存設定中...', '');
  try {
    const res = await callGasApi('apiSaveStudentMonthChanges', {
      monthStr: state.currentMonthStr,
      weeklyOverrides: state.pendingWeeklyOverrides,
      dailyMax: state.draftDailyMax,
      changes: Object.values(state.pendingChanges),
      notifyGroup
    }, true);
    if (res && !res.needSelectGroup) {
      state.pendingChanges = {};
      state.pendingWeeklyOverrides = {};
      invalidateFrontendMonthCache(res.affectedMonths, dailyMaxChanged || !res.affectedMonths);
      if (res.slots) {
        applyMonthData(res, false);
        showLoading(false);
      } else {
        showLoading(false);
        await silentRefreshMonth(state.currentMonthStr);
      }
      const undoTok = res.undoToken || res.undoId;
      if (undoTok) showUndoBar(undoTok, res.undoLabel);
      else if (notifyGroup) showToast('✅ 已儲存整月設定並通知教練！', 'success');
      else showToast('✅ 已儲存本月變更！', 'success');
    } else {
      showLoading(false);
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (err && err.errorCode === 'CROSS_GROUP_CONFLICT') {
      showLoading(false);
      openConflictModal(err.conflictTarget || 'self', err.conflicts || []);
      return;
    }
    if (err && err.message === 'TIMEOUT') {
      state.pendingChanges = {};
      state.pendingWeeklyOverrides = {};
      await handleTimeoutRecovery();
    } else {
      showLoading(false);
      showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
    }
  } finally {
    b1.disabled = false;
    b2.disabled = false;
    b1.textContent = t1;
    b2.textContent = t2;
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

function openSettingsModal() {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageSchedule) return;
  const cfg = state.monthData.config;
  const sSel = document.getElementById('selStartHour');
  const eSel = document.getElementById('selEndHour');
  const wSel = document.getElementById('selDefWeekly');
  const dSel = document.getElementById('selDefDaily');

  sSel.innerHTML = '';
  eSel.innerHTML = '';
  wSel.innerHTML = '';
  dSel.innerHTML = '';
  for (let h = 6; h <= 23; h++) {
    sSel.innerHTML += `<option value="${h}" ${h === cfg.startHour ? 'selected' : ''}>${padHour(h)}</option>`;
    eSel.innerHTML += `<option value="${h}" ${h === cfg.endHour ? 'selected' : ''}>${padHour(h)}</option>`;
  }
  for (let w = 0; w <= 14; w++) {
    wSel.innerHTML += `<option value="${w}" ${w === cfg.defaultWeeklyMax ? 'selected' : ''}>${w} 堂</option>`;
  }
  for (let d = 1; d <= 6; d++) {
    dSel.innerHTML += `<option value="${d}" ${d === cfg.dailyMax ? 'selected' : ''}>${d} 堂</option>`;
  }

  const tList = state.monthData.trainers || [];
  const tBox = document.getElementById('trainerEmojiList');
  if (tList.length === 0) {
    tBox.innerHTML = `<div style="font-size:12px; color:#64748B;">尚無教練建檔</div>`;
  } else {
    tBox.innerHTML = tList.map(t => {
      const tempBadge = (t.isTemp || isTempCoachId(t.userId)) ? ' <span class="temp-tag-badge">臨時</span>' : '';
      return `
      <div class="row-input">
        <span>${escapeHtml(t.displayName)}${tempBadge}</span>
        <input type="text" data-trainer-id="${escapeHtml(t.userId)}" value="${escapeHtml(t.avatarEmoji || '')}" placeholder="如 🧚‍♀️" maxlength="8" />
      </div>
    `;
    }).join('');
  }

  document.getElementById('settingsModalBg').style.display = 'flex';
}

async function submitSettings() {
  if (!getUserCapabilities().canManageSchedule) return;
  if (state.inFlight) return;
  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  const btn = document.getElementById('btnSubmitSettings');
  const origText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 套用中...';
  }

  const sH = Number(document.getElementById('selStartHour').value);
  const eH = Number(document.getElementById('selEndHour').value);
  const wMax = Number(document.getElementById('selDefWeekly').value);
  const dMax = Number(document.getElementById('selDefDaily').value);

  const trainerEmojis = {};
  document.querySelectorAll('#trainerEmojiList input[data-trainer-id]').forEach(inp => {
    trainerEmojis[inp.getAttribute('data-trainer-id')] = inp.value.trim();
  });

  closeModalById('settingsModalBg');
  showLoading(true, '⏳ 套用設定中...', '');
  try {
    const res = await callGasApi('apiSaveScheduleSettings', {
      startHour: sH,
      endHour: eH,
      defaultWeeklyMax: wMax,
      dailyMax: dMax,
      trainerEmojis,
      currentMonthStr: state.currentMonthStr
    }, true);
    if (res && !res.needSelectGroup) {
      invalidateFrontendMonthCache(null, true);
      applyMonthData(res, false);
      showToast('✅ 排課設定已更新！', 'success');
    }
    showLoading(false);
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

async function openExportModal() {
  if (!getUserCapabilities().canExportSchedule) return;
  const mode = state.exportMode || 'withOpen';
  const ta = document.getElementById('exportTextarea');
  const copyBtn = document.getElementById('btnCopyExport');

  state.exportLoading = true;
  state.exportData = { withOpen: '', bookedOnly: '' };
  switchExportMode(mode);
  if (ta) ta.value = '⏳ 正在產生最新課表文字...';
  if (copyBtn) copyBtn.disabled = true;
  document.getElementById('exportModalBg').style.display = 'flex';

  const requestedMonth = state.currentMonthStr;
  try {
    const res = await callGasApi('apiGetExportText', {
      yearMonth: requestedMonth,
      monthStr: requestedMonth
    }, false);
    if (!res || res.needSelectGroup) {
      state.exportLoading = false;
      return;
    }
    state.exportData.withOpen = res.exportTextWithOpen || res.exportText || '';
    state.exportData.bookedOnly = res.exportTextBookedOnly || res.exportText || '';
    state.exportLoading = false;
    if (copyBtn) copyBtn.disabled = false;
    switchExportMode(state.exportMode || 'withOpen');
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    state.exportLoading = false;
    if (ta) ta.value = '❌ 產生課表文字失敗：' + ((err && err.message) ? err.message : String(err));
    if (copyBtn) copyBtn.disabled = true;
  }
}

function switchExportMode(mode) {
  state.exportMode = mode;
  document.getElementById('expTabOpen').className = mode === 'withOpen' ? 'seg-btn active' : 'seg-btn';
  document.getElementById('expTabBooked').className = mode === 'bookedOnly' ? 'seg-btn active' : 'seg-btn';

  const hint = document.getElementById('exportHint');
  const ta = document.getElementById('exportTextarea');
  if (mode === 'withOpen') {
    hint.textContent = '包含尚未認領的「🟢」空檔，方便教練複製修改後貼回匯入：';
    if (!state.exportLoading) ta.value = state.exportData.withOpen || '';
  } else {
    hint.textContent = '隱藏所有未排課的「🟢」空檔，僅列出已排定課程（版面乾淨）：';
    if (!state.exportLoading) ta.value = state.exportData.bookedOnly || '';
  }
}

async function copyExportText() {
  if (state.exportLoading) return;
  const ta = document.getElementById('exportTextarea');
  ta.select();
  ta.setSelectionRange(0, 99999);
  try {
    await navigator.clipboard.writeText(ta.value);
    showToast('✅ 已複製課表文字！', 'success');
  } catch (e) {
    document.execCommand('copy');
    showToast('✅ 已複製課表文字！', 'success');
  }
}

function openImportModal() {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageSchedule) return;
  document.getElementById('importTextarea').value = '';
  document.getElementById('importErrBox').style.display = 'none';
  document.getElementById('importWarnBox').style.display = 'none';
  document.getElementById('importOkBox').style.display = 'none';
  document.getElementById('importModalBg').style.display = 'flex';
}

async function runImportText(dryRun) {
  if (!getUserCapabilities().canManageSchedule) return;
  if (state.inFlight) return;
  state.inFlight = true;
  if (!dryRun) {
    state.activeWrites++;
    updateSyncBar();
  }
  const bDry = document.getElementById('btnImportDryRun');
  const bCommit = document.getElementById('btnImportCommit');
  const tDry = bDry.textContent;
  const tCommit = bCommit.textContent;
  bDry.disabled = true;
  bCommit.disabled = true;
  if (dryRun) bDry.textContent = '⏳ 檢查中...';
  else bCommit.textContent = '⏳ 匯入中...';

  const rawText = document.getElementById('importTextarea').value;
  const errBox = document.getElementById('importErrBox');
  const warnBox = document.getElementById('importWarnBox');
  const okBox = document.getElementById('importOkBox');
  errBox.style.display = 'none';
  warnBox.style.display = 'none';
  okBox.style.display = 'none';

  showLoading(true, dryRun ? '⏳ 正在檢查衝突...' : '⏳ 正在匯入課表...', '');
  try {
    const res = await callGasApi('apiImportScheduleText', {
      monthStr: state.currentMonthStr,
      rawText,
      dryRun
    }, !dryRun);
    showLoading(false);

    if (!res || res.needSelectGroup) return;

    if (res.warnings && res.warnings.length > 0) {
      warnBox.innerHTML = `<strong>⚠️ 異動提醒（確認無誤可匯入）：</strong><br>` + res.warnings.map(w => `• ${escapeHtml(w)}`).join('<br>');
      warnBox.style.display = 'block';
    }

    if (!res.valid) {
      errBox.innerHTML = `<strong>❌ ${escapeHtml(res.summary)}：</strong><br>` + res.errors.map(e => `• ${escapeHtml(e)}`).join('<br>');
      errBox.style.display = 'block';
      return;
    }

    okBox.textContent = res.summary;
    okBox.style.display = 'block';

    if (!dryRun && res.monthData) {
      invalidateFrontendMonthCache(res.affectedMonths, !res.affectedMonths);
      applyMonthData(res.monthData, false);
      closeModalById('importModalBg');
      const undoTok = res.monthData.undoToken || res.monthData.undoId;
      if (undoTok) {
        showUndoBar(undoTok, res.monthData.undoLabel);
      } else {
        showToast('✅ 課表已成功匯入並同步更新！', 'success');
      }
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    if (err && err.errorCode === 'CROSS_GROUP_CONFLICT') {
      openConflictModal(err.conflictTarget || 'self', err.conflicts || []);
      return;
    }
    errBox.textContent = '❌ ' + ((err && err.message) ? err.message : String(err));
    errBox.style.display = 'block';
  } finally {
    bDry.disabled = false;
    bCommit.disabled = false;
    bDry.textContent = tDry;
    bCommit.textContent = tCommit;
    if (!dryRun) {
      state.activeWrites = Math.max(0, state.activeWrites - 1);
      updateSyncBar();
    }
    state.inFlight = false;
  }
}

// ==========================================
// 群組成員管理與群組名稱同步 Modal
// ==========================================
function renderMembersList(members) {
  const listEl = document.getElementById('membersList');
  if (!listEl) return;

  if (!Array.isArray(members) || members.length === 0) {
    listEl.innerHTML = `<div class="ov-empty">目前尚未偵測到其他成員，請成員在群組點「🙋 成員報到」或直接開啟月曆。</div>`;
    return;
  }

  listEl.innerHTML = members.map(m => {
    const isSelf = m.userId === state.userId;
    const emojiPart = m.avatarEmoji ? `${escapeHtml(m.avatarEmoji)} ` : '';
    const roleVal = m.role || 'pending';
    const isAdminChecked = m.isGroupAdmin ? 'checked' : '';
    return `
      <div class="member-row" data-user-id="${escapeHtml(m.userId)}">
        <div class="member-info">
          <div class="member-name">${emojiPart}${escapeHtml(m.displayName || '群組成員')}${isSelf ? ' <span class="member-self-tag">(我)</span>' : ''}</div>
        </div>
        <div class="member-controls">
          <select class="member-role-select" data-user-id="${escapeHtml(m.userId)}" aria-label="${escapeHtml(m.displayName || '成員')}角色">
            <option value="pending" ${roleVal === 'pending' ? 'selected' : ''}>⏳ 待指派</option>
            <option value="student" ${roleVal === 'student' ? 'selected' : ''}>🎓 學生</option>
            <option value="trainer" ${roleVal === 'trainer' ? 'selected' : ''}>🏋️ 教練</option>
          </select>
          <label class="member-admin-label">
            <input type="checkbox" class="member-admin-checkbox" data-user-id="${escapeHtml(m.userId)}" ${isAdminChecked} />
            👑 群管
          </label>
        </div>
      </div>
    `;
  }).join('');
}

async function openMembersModal() {
  if (state.isCacheReadOnly) return;
  const caps = getUserCapabilities();
  if (!caps.canManageMembers) return;

  const modalBg = document.getElementById('membersModalBg');
  const groupNameEl = document.getElementById('membersGroupName');
  const syncBtn = document.getElementById('btnSyncGroupName');
  const saveBtn = document.getElementById('btnSaveMembers');
  const listEl = document.getElementById('membersList');

  if (groupNameEl) groupNameEl.textContent = state.groupName || '訓練群組';
  if (syncBtn) syncBtn.style.display = caps.canSyncGroupInfo ? 'inline-block' : 'none';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '⏳ 載入中...';
  }
  if (listEl) listEl.innerHTML = `<div class="ov-empty">⏳ 正在載入成員清單...</div>`;
  if (modalBg) modalBg.style.display = 'flex';

  state.membersLoading = true;
  try {
    const res = await callGasApi('apiGetGroupMembers', {}, false);
    if (!res || res.needSelectGroup) {
      closeModalById('membersModalBg');
      return;
    }
    if (res.groupName) {
      state.groupName = res.groupName;
      if (groupNameEl) groupNameEl.textContent = res.groupName;
      const subEl = document.getElementById('groupNameSubtitle');
      if (subEl) {
        subEl.textContent = `📍 ${res.groupName}`;
        subEl.style.display = 'block';
      }
    }
    state.membersSnapshot = Array.isArray(res.members) ? res.members : [];
    renderMembersList(state.membersSnapshot);
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '✅ 儲存變更';
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (listEl) {
      listEl.innerHTML = `<div class="ov-empty">❌ 載入成員清單失敗：${escapeHtml((err && err.message) ? err.message : String(err))}</div>`;
    }
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '✅ 儲存變更';
    }
  } finally {
    state.membersLoading = false;
  }
}

async function syncGroupNameFromModal() {
  if (state.isCacheReadOnly || !getUserCapabilities().canSyncGroupInfo || state.inFlight) return;
  const syncBtn = document.getElementById('btnSyncGroupName');
  const origText = syncBtn ? syncBtn.textContent : '';
  state.inFlight = true;
  if (syncBtn) {
    syncBtn.disabled = true;
    syncBtn.textContent = '⏳ 同步中...';
  }
  try {
    const res = await callGasApi('apiSyncGroupName', {}, true);
    if (res && res.groupName) {
      state.groupName = res.groupName;
      if (state.monthData) state.monthData.groupName = res.groupName;
      if (Array.isArray(state.groups)) {
        state.groups.forEach(g => {
          if (g.groupId === state.groupId) g.groupName = res.groupName;
        });
      }
      const groupNameEl = document.getElementById('membersGroupName');
      if (groupNameEl) groupNameEl.textContent = res.groupName;
      const subEl = document.getElementById('groupNameSubtitle');
      if (subEl) {
        subEl.textContent = `📍 ${res.groupName}`;
        subEl.style.display = 'block';
      }
      showToast(`✅ 已同步群組名稱：${res.groupName}`, 'success');
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.textContent = origText;
    }
    state.inFlight = false;
  }
}

async function saveGroupMembers() {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers || state.membersLoading || state.membersSaving) return;

  const snapMap = {};
  (state.membersSnapshot || []).forEach(m => {
    snapMap[m.userId] = m;
  });

  const updates = [];
  document.querySelectorAll('#membersList .member-row[data-user-id]').forEach(row => {
    const uid = row.getAttribute('data-user-id');
    const roleSel = row.querySelector('.member-role-select');
    const adminCb = row.querySelector('.member-admin-checkbox');
    if (!uid || !roleSel || !adminCb) return;

    const newRole = roleSel.value;
    const newIsAdmin = Boolean(adminCb.checked);
    const orig = snapMap[uid];
    if (!orig || orig.role !== newRole || Boolean(orig.isGroupAdmin) !== newIsAdmin) {
      updates.push({
        userId: uid,
        role: newRole,
        isGroupAdmin: newIsAdmin
      });
    }
  });

  if (updates.length === 0) {
    showToast('ℹ️ 尚未修改任何成員身分', 'info');
    return;
  }

  const saveBtn = document.getElementById('btnSaveMembers');
  const origText = saveBtn ? saveBtn.textContent : '✅ 儲存變更';
  state.membersSaving = true;
  state.activeWrites++;
  updateSyncBar();
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '⏳ 儲存中...';
  }

  try {
    const res = await callGasApi('apiBatchUpdateGroupMembers', { updates }, true);
    if (!res || res.needSelectGroup) return;

    if (Array.isArray(res.members)) {
      state.membersSnapshot = res.members;
    }
    closeModalById('membersModalBg');
    showToast(`✅ 已更新 ${updates.length} 位成員身分`, 'success');

    invalidateFrontendMonthCache(null, true);
    state.currentTab = '';
    await loadMonth(state.currentMonthStr || '', false, { skipCache: true });
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4200);
  } finally {
    state.membersSaving = false;
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = origText;
    }
  }
}

// ==========================================
// Task 07：跨群組個人總課表（🌐 我的總課表）與撞課阻擋 Modal
// ==========================================
async function loadPersonalSchedule(monthStr) {
  const targetMonth = monthStr || state.currentMonthStr || getTodayMonthStr();
  const listEl = document.getElementById('personalList');
  const sumEl = document.getElementById('personalSummary');

  state.personalLoading = true;
  state.personalMonthStr = targetMonth;
  if (sumEl) {
    sumEl.innerHTML = `<span class="summary-pill">⏳ 載入 ${escapeHtml(targetMonth)} 跨群組總課表中...</span>`;
  }
  if (listEl) {
    listEl.innerHTML = `<div class="ov-empty">⏳ 正在彙整您跨群組的課程...</div>`;
  }

  try {
    const res = await callGasApi('apiGetPersonalSchedule', {
      yearMonth: targetMonth,
      monthStr: targetMonth
    }, false);
    if (!res) return;
    state.personalData = res;
    state.personalMonthStr = res.yearMonth || targetMonth;
    if (Array.isArray(res.groups) && res.groups.length > 0) {
      state.groups = res.groups;
    }
    state.personalLoading = false;
    renderPersonalSchedule();
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (sumEl) {
      sumEl.innerHTML = `<span class="summary-pill conflict">❌ 讀取失敗</span>`;
    }
    if (listEl) {
      listEl.innerHTML = `<div class="ov-empty">❌ 無法載入跨群組總課表：${escapeHtml((err && err.message) ? err.message : String(err))}</div>`;
    }
  } finally {
    state.personalLoading = false;
  }
}

function setPersonalFilter(filter) {
  state.personalFilter = filter || 'all';
  const map = {
    all: 'filterAll',
    student: 'filterStudent',
    trainer: 'filterTrainer',
    conflict: 'filterConflict'
  };
  Object.keys(map).forEach(k => {
    const el = document.getElementById(map[k]);
    if (el) el.className = (state.personalFilter === k) ? 'filter-chip active' : 'filter-chip';
  });
  renderPersonalSchedule();
}

function renderPersonalSchedule() {
  const sumEl = document.getElementById('personalSummary');
  const listEl = document.getElementById('personalList');
  if (!sumEl || !listEl) return;

  if (state.personalLoading) return;

  const data = state.personalData;
  if (!data) {
    sumEl.innerHTML = `<span class="summary-pill">🌐 本月尚無跨群組資料</span>`;
    listEl.innerHTML = `<div class="ov-empty">尚未載入本月個人總課表。</div>`;
    return;
  }

  const summary = data.summary || { totalBooked: 0, asStudentCount: 0, asTrainerCount: 0, conflictCount: 0 };
  let sumHtml = `
    <span class="summary-pill primary">共 ${summary.totalBooked || 0} 堂</span>
    <span class="summary-pill">🎓 學生 ${summary.asStudentCount || 0}</span>
    <span class="summary-pill">🏋️ 教練 ${summary.asTrainerCount || 0}</span>
  `;
  if ((summary.conflictCount || 0) > 0) {
    sumHtml += `<span class="summary-pill conflict">⚠️ 撞課 ${summary.conflictCount} 處</span>`;
  }
  sumEl.innerHTML = sumHtml;

  const allItems = Array.isArray(data.items) ? data.items : [];
  const filtered = allItems.filter(it => {
    if (state.personalFilter === 'student') return it.myRole === 'student';
    if (state.personalFilter === 'trainer') return it.myRole === 'trainer';
    if (state.personalFilter === 'conflict') return Boolean(it.hasConflict);
    return true;
  });

  if (filtered.length === 0) {
    const emptyMsg = state.personalFilter === 'conflict'
      ? '✅ 本月無任何跨群組撞課紀錄！'
      : '📭 本月目前沒有符合篩選條件的跨群組已排課程。';
    listEl.innerHTML = `<div class="ov-empty">${emptyMsg}</div>`;
    return;
  }

  const byDate = {};
  filtered.forEach(it => {
    if (!byDate[it.date]) byDate[it.date] = [];
    byDate[it.date].push(it);
  });

  const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
  const sortedDates = Object.keys(byDate).sort();

  listEl.innerHTML = sortedDates.map(dStr => {
    const p = dStr.split('-').map(Number);
    const dow = new Date(p[0], p[1] - 1, p[2], 12, 0, 0).getDay();
    const dayItemsHtml = byDate[dStr].map(it => {
      const roleCls = it.myRole === 'student' ? 'student' : 'trainer';
      const roleText = it.myRole === 'student' ? '🎓 學生' : '🏋️ 教練';
      const coachLine = it.trainerName ? `教練：${escapeHtml(it.trainerName)}` : '教練：已排定';
      const conflictTag = it.hasConflict ? `<span class="personal-conflict-tag">⚠️ 撞課</span>` : '';
      return `
        <div class="personal-item ${it.hasConflict ? 'has-conflict' : ''}" data-schedule-id="${escapeHtml(it.scheduleId || '')}" data-group-id="${escapeHtml(it.groupId || '')}">
          <div class="personal-item-head">
            <span class="personal-time">${padHour(it.hour)}</span>
            <span class="personal-group-name">📍 ${escapeHtml(it.groupName || '訓練群組')}</span>
            ${conflictTag}
          </div>
          <div class="personal-item-meta">
            <div>
              <span class="personal-role-tag ${roleCls}">${roleText}</span>
              <span style="margin-left:6px;">${coachLine}</span>
            </div>
            <button class="btn-jump-group" onclick="jumpToGroupMonth('${escapeHtml(it.groupId)}', '${escapeHtml(state.personalMonthStr || state.currentMonthStr)}')">➡️ 切換至該群組</button>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="personal-day-card">
        <div class="ov-date">
          <span>📆 ${p[1]}/${p[2]}（${dayNames[dow]}）</span>
          <span style="font-size:11px; color:#64748B;">${byDate[dStr].length} 堂</span>
        </div>
        ${dayItemsHtml}
      </div>
    `;
  }).join('');
}

async function jumpToGroupMonth(targetGroupId, targetMonthStr) {
  if (!targetGroupId || state.inFlight) return;
  state.inFlight = true;
  try {
    state.groupId = targetGroupId;
    try {
      localStorage.setItem(LAST_GROUP_STORAGE_KEY, targetGroupId);
    } catch (e) {}
    if (state.prefetchTimer) {
      clearTimeout(state.prefetchTimer);
      state.prefetchTimer = null;
    }
    state.monthCache = {};
    state.syncingSlots.clear();
    state.previewAsTrainer = false;
    state.currentTab = 'calendar';
    hideUndoBar();
    await loadMonth(targetMonthStr || state.currentMonthStr || '', false, { skipCache: true });
  } finally {
    state.inFlight = false;
  }
}

function openConflictModal(conflictTarget, conflicts, fallbackDate, fallbackHour, customTitle) {
  const titleEl = document.getElementById('conflictModalTitle');
  const listEl = document.getElementById('conflictList');
  const modalBg = document.getElementById('conflictModalBg');
  if (!modalBg || !titleEl || !listEl) return;

  if (customTitle) {
    titleEl.textContent = customTitle;
  } else if (conflictTarget === 'student') {
    titleEl.textContent = '⛔ 該時段學生於其他群組已有排課';
  } else {
    titleEl.textContent = '⛔ 您在同時段於其他群組已有排課';
  }

  const items = Array.isArray(conflicts) ? conflicts : [];
  if (items.length === 0) {
    const timeDesc = (fallbackDate && fallbackHour !== undefined && fallbackHour !== null)
      ? `${fallbackDate.slice(5).replace('-', '/')} ${padHour(fallbackHour)}`
      : '此時段';
    listEl.innerHTML = `<div class="conflict-item">${escapeHtml(timeDesc)} — 📍 其他群組已有排課</div>`;
  } else {
    listEl.innerHTML = items.map(c => {
      const dStr = c.date || fallbackDate || '';
      const hr = (c.hour !== undefined && c.hour !== null) ? c.hour : fallbackHour;
      const datePart = dStr ? dStr.slice(5).replace('-', '/') : '';
      const timePart = (hr !== undefined && hr !== null) ? padHour(hr) : '';
      const rolePart = c.myRole === 'trainer' ? '🏋️ 教練' : '🎓 學生';
      const gName = c.groupName || '其他群組';
      return `<div class="conflict-item">${escapeHtml(datePart)} ${escapeHtml(timePart)} — 📍 ${escapeHtml(gName)}（${rolePart}）</div>`;
    }).join('');
  }

  modalBg.style.display = 'flex';
}

function openPersonalFromConflictModal() {
  closeModalById('conflictModalBg');
  closeModalById('dayModalBg');
  closeModalById('importModalBg');
  closeModalById('adminAssignModalBg');
  switchTab('personal');
}

// ==========================================
// Task 09：臨時教練管理、管理者代排與帳號綁定轉移
// ==========================================
function syncMonthDataTrainers(trainers) {
  if (Array.isArray(trainers) && state.monthData) {
    state.monthData.trainers = trainers;
  }
}

function getActiveTempCoachMonthStr() {
  if (state.currentMonthStr && /^\d{4}-\d{2}$/.test(state.currentMonthStr)) {
    return state.currentMonthStr;
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function renderTempCoachList() {
  const listEl = document.getElementById('tempCoachList');
  if (!listEl) return;

  const list = Array.isArray(state.tempCoaches) ? state.tempCoaches : [];
  if (list.length === 0) {
    listEl.innerHTML = `<div class="ov-empty">目前尚未建立任何臨時教練。</div>`;
    return;
  }

  listEl.innerHTML = list.map(tc => {
    const emojiStr = tc.avatarEmoji || tc.emoji || '👤';
    const totalCount = Number(tc.bookedCount) || 0;
    const monthCount = (tc.monthBookedCount !== undefined && tc.monthBookedCount !== null)
      ? (Number(tc.monthBookedCount) || 0)
      : totalCount;
    return `
      <div class="temp-coach-row" data-temp-coach-id="${escapeHtml(tc.userId)}">
        <div class="temp-coach-info">
          <div class="temp-coach-name">${escapeHtml(emojiStr)} ${escapeHtml(tc.displayName || '臨時教練')}<span class="temp-tag-badge">臨時</span></div>
          <div class="temp-coach-meta">本月 ${monthCount} 堂（全期剩餘 ${totalCount} 堂）</div>
        </div>
        <div class="temp-coach-actions">
          <button type="button" class="btn-temp-bind" data-bind-id="${escapeHtml(tc.userId)}" onclick="openBindTempCoachPanel('${escapeHtml(tc.userId)}')">🔗 綁定真實教練</button>
          <button type="button" class="btn-temp-delete" data-delete-id="${escapeHtml(tc.userId)}" onclick="execDeleteTempCoach('${escapeHtml(tc.userId)}')">🗑️ 刪除</button>
        </div>
      </div>
    `;
  }).join('');
}

async function openTempCoachModal() {
  if (state.isCacheReadOnly) return;
  if (!getUserCapabilities().canManageMembers) return;

  const targetMonth = getActiveTempCoachMonthStr();
  const modalBg = document.getElementById('tempCoachModalBg');
  const monthBanner = document.getElementById('tempCoachMonthBanner');
  const listEl = document.getElementById('tempCoachList');
  const errBox = document.getElementById('tempCoachErrBox');
  const nameInp = document.getElementById('tempCoachNameInput');
  const emojiInp = document.getElementById('tempCoachEmojiInput');

  if (monthBanner) {
    monthBanner.textContent = `目前轉移月份：${targetMonth}`;
  }
  if (errBox) {
    errBox.textContent = '';
    errBox.style.display = 'none';
  }
  if (nameInp) nameInp.value = '';
  if (emojiInp) emojiInp.value = '';
  closeBindTempCoachPanel();

  if (listEl) listEl.innerHTML = `<div class="ov-empty">⏳ 正在載入臨時教練清單...</div>`;
  if (modalBg) modalBg.style.display = 'flex';

  await refreshTempCoachesData(targetMonth);
}

async function refreshTempCoachesData(monthStr) {
  const listEl = document.getElementById('tempCoachList');
  const targetMonth = monthStr || getActiveTempCoachMonthStr();
  state.tempCoachesLoading = true;
  try {
    const res = await callGasApi('apiGetTempCoaches', { monthStr: targetMonth }, false);
    if (!res || res.needSelectGroup) {
      closeModalById('tempCoachModalBg');
      return;
    }
    const monthBanner = document.getElementById('tempCoachMonthBanner');
    if (monthBanner) {
      monthBanner.textContent = `目前轉移月份：${res.monthStr || targetMonth}`;
    }
    state.tempCoaches = Array.isArray(res.tempCoaches) ? res.tempCoaches : [];
    state.realCoaches = Array.isArray(res.realCoaches) ? res.realCoaches : [];
    renderTempCoachList();
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (listEl) {
      listEl.innerHTML = `<div class="ov-empty">❌ 載入臨時教練清單失敗：${escapeHtml((err && err.message) ? err.message : String(err))}</div>`;
    }
  } finally {
    state.tempCoachesLoading = false;
  }
}

function pickTempCoachEmoji(em) {
  const inp = document.getElementById('tempCoachEmojiInput');
  if (inp) inp.value = em;
}

async function submitCreateTempCoach() {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers || state.inFlight) return;
  const nameInp = document.getElementById('tempCoachNameInput');
  const emojiInp = document.getElementById('tempCoachEmojiInput');
  const errBox = document.getElementById('tempCoachErrBox');
  const btn = document.getElementById('btnCreateTempCoach');

  const displayName = nameInp ? nameInp.value.trim() : '';
  const emoji = emojiInp ? emojiInp.value.trim() : '';

  if (errBox) {
    errBox.textContent = '';
    errBox.style.display = 'none';
  }

  if (!displayName) {
    if (errBox) {
      errBox.textContent = '❌ 請輸入臨時教練名稱';
      errBox.style.display = 'block';
    }
    return;
  }

  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  const origText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 建立中...';
  }

  try {
    const res = await callGasApi('apiCreateTempCoach', {
      displayName,
      emoji,
      currentMonthStr: state.currentMonthStr
    }, true);
    if (!res || res.needSelectGroup) return;

    invalidateFrontendMonthCache(null, true);
    if (Array.isArray(res.trainers)) {
      syncMonthDataTrainers(res.trainers);
    } else if (res.coach && state.monthData) {
      state.monthData.trainers = [...(state.monthData.trainers || []), res.coach];
    }
    if (res.coach) {
      state.tempCoaches = [...(state.tempCoaches || []), Object.assign({ bookedCount: 0, monthBookedCount: 0 }, res.coach)];
      renderTempCoachList();
    }
    if (nameInp) nameInp.value = '';
    if (emojiInp) emojiInp.value = '';
    showToast(`✅ 已建立臨時教練「${(res.coach && (res.coach.avatarEmoji || res.coach.emoji)) || ''} ${displayName}」`, 'success');
    await refreshTempCoachesData(getActiveTempCoachMonthStr());
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    const msg = (err && err.message) ? err.message : String(err);
    if (errBox) {
      errBox.textContent = '❌ ' + msg;
      errBox.style.display = 'block';
    }
    showToast('❌ ' + msg, 'error', 4200);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

async function execDeleteTempCoach(tempCoachId) {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers || state.inFlight || !tempCoachId) return;
  const target = (state.tempCoaches || []).find(tc => tc.userId === tempCoachId);
  const label = target ? `${target.avatarEmoji || target.emoji || ''} ${target.displayName}`.trim() : '此臨時教練';
  if (!confirm(`確定要刪除臨時教練「${label}」嗎？`)) return;

  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  try {
    const res = await callGasApi('apiDeleteTempCoach', {
      tempCoachId,
      currentMonthStr: state.currentMonthStr
    }, true);
    if (!res || res.needSelectGroup) return;

    invalidateFrontendMonthCache(null, true);
    if (Array.isArray(res.trainers)) {
      syncMonthDataTrainers(res.trainers);
    } else if (state.monthData && Array.isArray(state.monthData.trainers)) {
      state.monthData.trainers = state.monthData.trainers.filter(t => t.userId !== tempCoachId);
    }
    if (state.bindingTempCoachId === tempCoachId) {
      closeBindTempCoachPanel();
    }
    state.tempCoaches = (state.tempCoaches || []).filter(tc => tc.userId !== tempCoachId);
    renderTempCoachList();
    showToast(`✅ 已刪除臨時教練「${label}」`, 'success');
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4500);
  } finally {
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

function openBindTempCoachPanel(tempCoachId) {
  const target = (state.tempCoaches || []).find(tc => tc.userId === tempCoachId);
  if (!target) return;

  const targetMonth = getActiveTempCoachMonthStr();
  const totalCount = Number(target.bookedCount) || 0;
  const monthCount = (target.monthBookedCount !== undefined && target.monthBookedCount !== null)
    ? (Number(target.monthBookedCount) || 0)
    : totalCount;

  state.bindingTempCoachId = tempCoachId;
  const box = document.getElementById('tempCoachBindBox');
  const titleEl = document.getElementById('tempBindTitle');
  const descEl = document.getElementById('tempBindDesc');
  const sel = document.getElementById('bindRealCoachSelect');
  const conflictBox = document.getElementById('bindConflictBox');
  const confirmBtn = document.getElementById('btnConfirmBindTempCoach');

  if (titleEl) {
    titleEl.textContent = `🔗 綁定「${target.avatarEmoji || target.emoji || '👤'} ${target.displayName}」（${targetMonth} 本月 ${monthCount} 堂／全期剩餘 ${totalCount} 堂）`;
  }
  if (descEl) {
    descEl.innerHTML = `將合併轉移該臨時教練於 <strong>${escapeHtml(targetMonth)}</strong> 的課表至目標真實教練（保留真實教練原有排程，僅檢查今天及未來衝堂；若其他月份仍有課表將保留臨時教練帳號）。`;
  }
  if (conflictBox) {
    conflictBox.textContent = '';
    conflictBox.style.display = 'none';
  }

  const reals = Array.isArray(state.realCoaches) ? state.realCoaches : [];
  if (sel) {
    if (reals.length === 0) {
      sel.innerHTML = `<option value="">（尚無已登記的真實教練）</option>`;
      sel.disabled = true;
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      sel.disabled = false;
      sel.innerHTML = reals.map(rc => {
        const em = rc.avatarEmoji || rc.emoji || '';
        const text = em ? `${em} ${rc.displayName}` : rc.displayName;
        return `<option value="${escapeHtml(rc.userId)}">${escapeHtml(text)}</option>`;
      }).join('');
      if (confirmBtn) confirmBtn.disabled = false;
    }
  }
  if (box) box.style.display = 'block';
}

function closeBindTempCoachPanel() {
  state.bindingTempCoachId = '';
  const box = document.getElementById('tempCoachBindBox');
  const conflictBox = document.getElementById('bindConflictBox');
  if (box) box.style.display = 'none';
  if (conflictBox) {
    conflictBox.textContent = '';
    conflictBox.style.display = 'none';
  }
}

async function submitBindTempCoach() {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers || state.inFlight) return;
  const tempCoachId = state.bindingTempCoachId;
  const sel = document.getElementById('bindRealCoachSelect');
  const conflictBox = document.getElementById('bindConflictBox');
  const btn = document.getElementById('btnConfirmBindTempCoach');
  const realCoachId = sel ? sel.value : '';

  if (!tempCoachId || !realCoachId) {
    showToast('❌ 請選擇目標真實教練', 'error');
    return;
  }

  const targetMonth = getActiveTempCoachMonthStr();
  const tempObj = (state.tempCoaches || []).find(tc => tc.userId === tempCoachId);
  const realObj = (state.realCoaches || []).find(rc => rc.userId === realCoachId);
  const tempLabel = tempObj ? tempObj.displayName : '此臨時教練';
  const realLabel = realObj ? realObj.displayName : '目標真實教練';

  if (!confirm(`確定將「${tempLabel}」在 ${targetMonth} 的課表合併轉移給「${realLabel}」嗎？（保留真實教練原有課表；若其他月份無殘留課表則自動移除臨時教練）`)) {
    return;
  }

  if (conflictBox) {
    conflictBox.textContent = '';
    conflictBox.style.display = 'none';
  }

  state.inFlight = true;
  state.activeWrites++;
  updateSyncBar();
  const origText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 轉移中...';
  }

  try {
    const res = await callGasApi('apiBindTempCoach', {
      tempCoachId,
      realCoachId,
      monthStr: targetMonth,
      currentMonthStr: targetMonth
    }, true);
    if (!res || res.needSelectGroup) return;

    // 清除全群前端快取與個人總課表快取
    invalidateFrontendMonthCache(null, true);
    state.personalData = null;
    if (Array.isArray(res.trainers)) {
      syncMonthDataTrainers(res.trainers);
    }

    closeBindTempCoachPanel();

    const transferred = Number(res.transferredCount) || 0;
    const remaining = Number(res.remainingCount) || 0;
    const resolvedMonth = res.monthStr || targetMonth;

    if (res.deletedTempCoach === false) {
      state.tempCoaches = (state.tempCoaches || []).map(tc => {
        if (tc.userId !== tempCoachId) return tc;
        return Object.assign({}, tc, {
          monthBookedCount: 0,
          bookedCount: remaining
        });
      });
      renderTempCoachList();
      showToast(`✅ 已轉移 ${resolvedMonth} 共 ${transferred} 堂（尚有 ${remaining} 堂在其他月份，保留臨時教練帳號）`, 'success', 4800);
    } else {
      state.tempCoaches = (state.tempCoaches || []).filter(tc => tc.userId !== tempCoachId);
      renderTempCoachList();
      showToast(`✅ 已轉移 ${resolvedMonth} 共 ${transferred} 堂，無剩餘課表已自動移除`, 'success', 4500);
    }

    await loadMonth(state.currentMonthStr || resolvedMonth || '', false, { skipCache: true });
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    const msg = (err && err.message) ? err.message : String(err);
    if (conflictBox) {
      if (Array.isArray(err && err.conflicts) && err.conflicts.length > 0) {
        const itemsHtml = err.conflicts.map(c => {
          const dPart = c.date ? c.date.slice(5).replace('-', '/') : '';
          const tPart = (c.hour !== undefined && c.hour !== null) ? padHour(c.hour) : '';
          const gName = c.groupName || '其他群組';
          return `• ${escapeHtml(dPart)} ${escapeHtml(tPart)}（📍 ${escapeHtml(gName)}）`;
        }).join('<br>');
        conflictBox.innerHTML = `<strong>⛔ ${escapeHtml(msg)}：</strong><br>${itemsHtml}`;
      } else {
        conflictBox.textContent = '❌ ' + msg;
      }
      conflictBox.style.display = 'block';
    }
    showToast('❌ ' + msg, 'error', 4500);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    state.inFlight = false;
  }
}

function openAdminAssignModal(dateStr, hour) {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers) return;
  if (!isSavedOpenSlot(dateStr, hour)) {
    showToast('⚠️ 僅能針對學生已儲存的開放時段指派教練', 'error');
    return;
  }

  state.adminAssignTarget = { dateStr, hour: Number(hour) };
  const p = dateStr.split('-').map(Number);
  const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
  const dow = new Date(p[0], p[1] - 1, p[2], 12, 0, 0).getDay();

  const titleEl = document.getElementById('adminAssignTitle');
  const sel = document.getElementById('adminAssignCoachSelect');
  const emptyHint = document.getElementById('adminAssignEmptyHint');
  const confirmBtn = document.getElementById('btnConfirmAdminAssign');

  if (titleEl) {
    titleEl.textContent = `👤 指派教練｜${p[1]}/${p[2]}（${dayNames[dow]}）${padHour(hour)}`;
  }

  const trainers = (state.monthData && Array.isArray(state.monthData.trainers)) ? state.monthData.trainers : [];
  const sortedTrainers = trainers.slice().sort((a, b) => {
    const aTemp = (a.isTemp || isTempCoachId(a.userId)) ? 1 : 0;
    const bTemp = (b.isTemp || isTempCoachId(b.userId)) ? 1 : 0;
    if (aTemp !== bTemp) return aTemp - bTemp;
    return String(a.displayName || '').localeCompare(String(b.displayName || ''));
  });

  if (sel) {
    if (sortedTrainers.length === 0) {
      sel.innerHTML = `<option value="">（尚無可指派的教練）</option>`;
      sel.disabled = true;
      if (confirmBtn) confirmBtn.disabled = true;
      if (emptyHint) {
        emptyHint.textContent = 'ℹ️ 本群組尚未有教練，請先點擊下方按鈕新增臨時教練，或於「👥 成員」指派真實教練。';
        emptyHint.style.display = 'block';
      }
    } else {
      sel.disabled = false;
      sel.innerHTML = sortedTrainers.map(t => {
        const isTemp = Boolean(t.isTemp || isTempCoachId(t.userId));
        const em = t.avatarEmoji || t.emoji || '';
        const prefix = em ? `${em} ` : '';
        const suffix = isTemp ? ' [臨時]' : '';
        return `<option value="${escapeHtml(t.userId)}">${escapeHtml(prefix + (t.displayName || '教練') + suffix)}</option>`;
      }).join('');
      if (confirmBtn) confirmBtn.disabled = false;
      if (emptyHint) emptyHint.style.display = 'none';
    }
  }

  closeModalById('dayModalBg');
  const modalBg = document.getElementById('adminAssignModalBg');
  if (modalBg) modalBg.style.display = 'flex';
}

function openTempCoachFromAssignModal() {
  closeModalById('adminAssignModalBg');
  openTempCoachModal();
}

async function submitAdminAssignSlot() {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers || state.inFlight) return;
  const target = state.adminAssignTarget;
  const sel = document.getElementById('adminAssignCoachSelect');
  const btn = document.getElementById('btnConfirmAdminAssign');
  const targetCoachId = sel ? sel.value : '';

  if (!target || !targetCoachId) {
    showToast('❌ 請選擇要指派的教練', 'error');
    return;
  }

  const { dateStr, hour } = target;
  const key = `${dateStr}_${hour}`;
  state.inFlight = true;
  state.syncingSlots.add(key);
  state.activeWrites++;
  updateSyncBar();
  const origText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 指派中...';
  }

  try {
    const res = await callGasApi('apiAdminAssignSlot', {
      monthStr: state.currentMonthStr,
      date: dateStr,
      dateStr: dateStr,
      hour: hour,
      targetCoachId: targetCoachId
    }, true);

    if (res && !res.needSelectGroup) {
      applyUpdatedSlots(res.updatedSlots, res.affectedMonths || [dateStr.slice(0, 7)]);
      state.personalData = null;
      closeModalById('adminAssignModalBg');
      state.adminAssignTarget = null;
      renderCalendar();
      showToast('✅ 已成功指派教練！', 'success');
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (err && err.errorCode === 'CROSS_GROUP_CONFLICT') {
      closeModalById('adminAssignModalBg');
      const customTitle = err.conflictTarget === 'trainer'
        ? '⛔ 該教練在同時段於其他群組已有排課'
        : '⛔ 該時段學生於其他群組已有排課';
      openConflictModal(err.conflictTarget || 'trainer', err.conflicts || [], dateStr, hour, customTitle);
      return;
    }
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4500);
    if (err && err.errorCode === 'SLOT_CONFLICT') {
      closeModalById('adminAssignModalBg');
      silentRefreshMonth(state.currentMonthStr);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.syncingSlots.delete(key);
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    renderCalendar();
    state.inFlight = false;
  }
}

async function confirmAdminUnassignSlot(dateStr, hour) {
  if (state.isCacheReadOnly || !getUserCapabilities().canManageMembers || state.inFlight) return;
  if (!confirm('確定要取消此時段的教練指派，將時段退回「學生已開放、未認領」狀態嗎？')) {
    return;
  }

  const key = `${dateStr}_${hour}`;
  closeModalById('coachModalBg');
  state.inFlight = true;
  state.syncingSlots.add(key);
  state.activeWrites++;
  updateSyncBar();
  renderCalendar();

  try {
    const res = await callGasApi('apiAdminUnassignSlot', {
      monthStr: state.currentMonthStr,
      date: dateStr,
      dateStr: dateStr,
      hour: Number(hour)
    }, true);

    if (res && !res.needSelectGroup) {
      applyUpdatedSlots(res.updatedSlots, res.affectedMonths || [dateStr.slice(0, 7)]);
      state.personalData = null;
      showToast('✅ 已取消指派，時段已退回待認領狀態', 'success');
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showToast('❌ ' + ((err && err.message) ? err.message : String(err)), 'error', 4500);
    if (err && err.errorCode === 'SLOT_CONFLICT') {
      silentRefreshMonth(state.currentMonthStr);
    }
  } finally {
    state.syncingSlots.delete(key);
    state.activeWrites = Math.max(0, state.activeWrites - 1);
    updateSyncBar();
    renderCalendar();
    state.inFlight = false;
  }
}
