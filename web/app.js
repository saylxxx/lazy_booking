const LAST_GROUP_STORAGE_KEY = 'lazy_booking_last_group';

const state = {
  idToken: '',
  groupId: '',
  groups: [],
  userId: '',
  displayName: '',
  currentMonthStr: '',
  currentTab: '',
  monthData: null,
  pendingChanges: {},
  pendingWeeklyOverrides: {},
  draftDailyMax: 2,
  activeModalDate: '',
  rescheduleFrom: null,
  exportMode: 'withOpen',
  inFlight: false,
  lastUndoId: '',
  undoTimer: null,
  previewAsTrainer: false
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

function genReqId() {
  return 'REQ_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}

function getCurrentUser() {
  if (!state.monthData) return null;
  return state.monthData.currentUser || state.monthData.user || null;
}

function isStudentView() {
  const u = getCurrentUser();
  return !!(u && u.role === 'student' && !state.previewAsTrainer);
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
async function callGasApi(action, payload = {}, isWrite = false) {
  const apiUrl = (window.APP_CONFIG && window.APP_CONFIG.GAS_API_URL) || '';
  if (!apiUrl || apiUrl.includes('YOUR_DEPLOYMENT_ID')) {
    throw new Error('尚未設定有效的 GAS_API_URL，請確認 web/config.js 設定。');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const reqId = isWrite ? genReqId() : '';

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action,
        idToken: state.idToken,
        groupId: state.groupId,
        reqId,
        ...payload
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`伺服器回應異常 (HTTP ${res.status})`);
    }
    const json = await res.json();

    if (json.errorCode === 'AUTH_INVALID_TOKEN') {
      if (window.liff && typeof window.liff.login === 'function') {
        window.liff.login({ redirectUri: window.location.href });
      }
      throw new Error('AUTH_REDIRECT');
    }

    if (json.needSelectGroup === true) {
      state.groups = json.groups || [];
      openGroupSelectModal(state.groups, true);
      return { needSelectGroup: true, groups: state.groups };
    }

    if (!json.ok) {
      const err = new Error(json.message || json.error || '後端處理失敗');
      err.errorCode = json.errorCode || '';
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
    await window.liff.init({ liffId: cfg.LIFF_ID });

    if (!window.liff.isLoggedIn()) {
      window.liff.login({ redirectUri: window.location.href });
      return;
    }

    const idToken = window.liff.getIDToken();
    if (!idToken) {
      window.liff.login({ redirectUri: window.location.href });
      return;
    }
    state.idToken = idToken;

    const resolvedGroupId = resolveInitialGroupId();
    if (resolvedGroupId) {
      state.groupId = resolvedGroupId;
      try {
        localStorage.setItem(LAST_GROUP_STORAGE_KEY, resolvedGroupId);
      } catch (e) {}
    }

    await loadMonth('', true);
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showFatalError('LIFF 初始化失敗', (err && err.message) ? err.message : String(err));
  }
}

window.addEventListener('DOMContentLoaded', initApp);

// ==========================================
// 資料載入與多群組選擇
// ==========================================
async function loadMonth(monthStr, autoJump) {
  const prevBtn = document.getElementById('btnPrevMonth');
  const nextBtn = document.getElementById('btnNextMonth');
  if (prevBtn) prevBtn.disabled = true;
  if (nextBtn) nextBtn.disabled = true;

  showLoading(true, '⏳ 載入排課月曆中...', '正在同步整月課表');
  state.pendingChanges = {};
  state.pendingWeeklyOverrides = {};
  state.rescheduleFrom = null;
  document.getElementById('rescheduleBanner').style.display = 'none';

  try {
    const data = await callGasApi('getMonthData', {
      displayName: state.displayName,
      monthStr: monthStr || '',
      autoJump: autoJump === true
    }, false);

    if (!data || data.needSelectGroup) {
      showLoading(false);
      return;
    }

    if (!data.hasStudent) {
      showFatalError('尚未設定學生管理員', '請先私訊小幫手，點擊「⚙️ 設定 → 重新認領身分 → 我是學生」完成綁定後再開啟月曆。');
      return;
    }

    applyMonthData(data, true);
    showLoading(false);
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (err && err.errorCode === 'NO_GROUP') {
      showFatalError('尚未綁定訓練群組', err.message || '請先在 LINE 群組中啟用機器人並發送任一訊息完成綁定。');
    } else if (err && err.message === 'TIMEOUT') {
      showFatalError('連線逾時', '網路較慢導致讀取逾時，請重新整理網頁再試一次。');
    } else {
      showFatalError('讀取課表失敗', (err && err.message) ? err.message : String(err));
    }
  } finally {
    if (prevBtn) prevBtn.disabled = false;
    if (nextBtn) nextBtn.disabled = false;
  }
}

function applyMonthData(data, initTabIfEmpty) {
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
  state.currentMonthStr = data.monthStr;
  state.draftDailyMax = data.config.dailyMax;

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
    container.innerHTML = `<div class="ov-empty">尚未偵測到訓練群組，請先在 LINE 群組中發送任一訊息。</div>`;
  } else {
    container.innerHTML = list.map(g => {
      const isCurrent = g.groupId === state.groupId;
      const roleText = g.role === 'student' ? '學生管理員' : '教練';
      return `
        <button class="group-option-btn ${isCurrent ? 'active-grp' : ''}" onclick="selectGroup('${escapeHtml(g.groupId)}', this)">
          <span>${escapeHtml(g.groupName || '訓練群組')}</span>
          <span class="group-role-tag">${roleText}${isCurrent ? ' ✓' : ''}</span>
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
    state.previewAsTrainer = false;
    state.currentTab = '';
    hideUndoBar();
    closeModalById('groupSelectModalBg');
    await loadMonth('', true);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
    state.inFlight = false;
  }
}

// ==========================================
// 視角切換與月曆操作
// ==========================================
function togglePreviewRole() {
  const u = getCurrentUser();
  if (!u || u.role !== 'student') return;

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
  document.getElementById('tabOverview').className = tab === 'overview' ? 'tab-btn active' : 'tab-btn';
  document.getElementById('tabCalendar').className = tab === 'calendar' ? 'tab-btn active' : 'tab-btn';
  document.getElementById('viewOverview').style.display = tab === 'overview' ? 'flex' : 'none';
  document.getElementById('viewCalendar').style.display = tab === 'calendar' ? 'block' : 'none';
  renderAll();
}

function shiftMonth(deltaMonths) {
  if (state.inFlight || !state.currentMonthStr) return;
  if (Object.keys(state.pendingChanges).length > 0 || Object.keys(state.pendingWeeklyOverrides).length > 0) {
    if (!confirm('本月有尚未儲存的修改，確定切換月份嗎？')) return;
  }
  hideUndoBar();
  const p = state.currentMonthStr.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1 + deltaMonths, 1, 12, 0, 0);
  const nextStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  loadMonth(nextStr, false);
}

function adjDailyMax(delta) {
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

  // 多群組切換按鈕
  const switchBtn = document.getElementById('btnSwitchGroup');
  if (switchBtn) {
    switchBtn.style.display = (state.groups && state.groups.length > 1) ? 'inline-block' : 'none';
  }

  // 僅當後端確認真實身分為學生管理員時，才顯示右上角視角切換與管理功能
  const realIsStudent = currentUser.role === 'student';
  const prevBtn = document.getElementById('btnRolePreview');
  if (realIsStudent) {
    prevBtn.style.display = 'inline-block';
    prevBtn.textContent = state.previewAsTrainer ? '🔄 回學生編輯' : '🔄 教練視角';
  } else {
    prevBtn.style.display = 'none';
    state.previewAsTrainer = false;
  }

  const isStudent = isStudentView();
  const badge = document.getElementById('roleBadge');
  const myTag = currentUser.avatarEmoji || currentUser.displayName;
  badge.textContent = isStudent ? `學生｜${myTag}` : (state.previewAsTrainer ? `教練預覽｜${myTag}` : `教練｜${myTag}`);
  badge.className = isStudent ? 'badge' : 'badge trainer';

  document.getElementById('studentControls').style.display = isStudent ? 'flex' : 'none';
  document.getElementById('studentBottomBar').style.display = isStudent ? 'flex' : 'none';
  document.getElementById('trainerControls').style.display = isStudent ? 'none' : 'flex';
  document.getElementById('dailyMaxVal').textContent = state.draftDailyMax;

  const mp = state.currentMonthStr.split('-');
  document.getElementById('monthLabel').textContent = `${mp[0]} 年 ${Number(mp[1])} 月`;

  renderOverviewList();
  renderMonthGrid();
  if (state.activeModalDate && document.getElementById('dayModalBg').style.display === 'flex') {
    renderDayModalContent(state.activeModalDate);
  }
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
    for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
      const st = getEffectiveSlot(dStr, h).status;
      if (st === 'OPEN') openCnt++;
      else if (st === 'BOOKED') bookedCnt++;
    }

    const totalActive = bookedCnt + openCnt;
    let cls = 'day-cell';
    if (dStr === todayStr) cls += ' today';
    if (bookedCnt > 0) cls += ' has-booked';
    else if (openCnt > 0) cls += ' has-open';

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
      if (s.status === 'BOOKED') {
        const isMine = s.trainerId === state.userId;
        const isReschedSrc = state.rescheduleFrom && state.rescheduleFrom.date === dStr && state.rescheduleFrom.hour === s.hour;
        const tag = escapeHtml(s.trainerTag || s.trainerName);
        html += `
          <div class="ov-slot booked ${isMine ? 'mine' : ''} ${isReschedSrc ? 'resched-src' : ''}" onclick="onOverviewSlotClick('${dStr}', ${s.hour})">
            <span>${padHour(s.hour)}｜${tag}${isReschedSrc ? '（改期原時段）' : ''}</span>
            <span style="font-size:11px;">${isMine ? '管理 ▸' : '已預約'}</span>
          </div>
        `;
      } else {
        const isSameDayAsResched = state.rescheduleFrom && state.rescheduleFrom.date === dStr;
        const effDayFull = isSameDayAsResched ? ((dBooked - 1) >= state.monthData.config.dailyMax) : (dBooked >= state.monthData.config.dailyMax);
        const isSameWeekAsResched = state.rescheduleFrom && (getSundayStr(state.rescheduleFrom.date) === weekStart);
        const effWeekFull = isSameWeekAsResched ? ((wBooked - 1) >= wMax) : (wBooked >= wMax);

        if (!isStudent && (effWeekFull || effDayFull)) {
          html += `
            <div class="ov-slot open-locked">
              <span>${padHour(s.hour)}｜已達${effWeekFull ? '週' : '日'}上限</span>
              <span style="font-size:11px;">鎖定</span>
            </div>
          `;
        } else {
          const actionText = isStudent ? '編輯 ▸' : (state.rescheduleFrom ? '點此改期 ▸' : '點一下認領 ▸');
          html += `
            <div class="ov-slot open" onclick="onOverviewSlotClick('${dStr}', ${s.hour}, this)">
              <span>${padHour(s.hour)}｜🟢 待認領</span>
              <span style="font-size:12px; font-weight:700;">${actionText}</span>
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
  let html = '';
  for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
    const s = getEffectiveSlot(dateStr, h);
    let cls = 'slot-btn';
    let label = `${padHour(h)}｜${isStudent ? '禁排' : '未開放'}`;

    if (s.status === 'BOOKED') {
      const isMine = s.trainerId === state.userId;
      cls += isMine ? ' booked mine' : ' booked';
      label = `${padHour(h)}｜${escapeHtml(s.trainerTag || s.trainerName)}`;
    } else if (s.status === 'OPEN') {
      if (!isStudent) {
        const isSameDayAsResched = state.rescheduleFrom && state.rescheduleFrom.date === dateStr;
        const effDayFull = isSameDayAsResched ? ((dBooked - 1) >= state.monthData.config.dailyMax) : (dBooked >= state.monthData.config.dailyMax);
        const isSameWeekAsResched = state.rescheduleFrom && (getSundayStr(state.rescheduleFrom.date) === weekStart);
        const effWeekFull = isSameWeekAsResched ? ((wBooked - 1) >= wMax) : (wBooked >= wMax);

        if (effWeekFull) {
          cls += ' open-locked';
          label = `${padHour(h)}｜達週上限`;
        } else if (effDayFull) {
          cls += ' open-locked';
          label = `${padHour(h)}｜達日上限`;
        } else {
          cls += state.rescheduleFrom ? ' open reschedule-target' : ' open';
          label = `${padHour(h)}｜${state.rescheduleFrom ? '點此改期' : '🟢 認領'}`;
        }
      } else {
        cls += ' open';
        label = `${padHour(h)}｜✅ 可排`;
      }
    }

    html += `<div class="${cls}" onclick="onModalSlotClick('${dateStr}', ${h}, this)">${label}</div>`;
  }
  listEl.innerHTML = html;
}

function adjSelectedWeekMax(delta) {
  if (!state.activeModalDate) return;
  const wk = getSundayStr(state.activeModalDate);
  const cur = getEffectiveWeeklyMax(wk);
  state.pendingWeeklyOverrides[wk] = Math.max(0, Math.min(21, cur + delta));
  renderDayModalContent(state.activeModalDate);
}

function onModalSlotClick(dateStr, hour, triggerEl) {
  if (isStudentView()) {
    const key = `${dateStr}_${hour}`;
    const baseSlot = state.monthData.slots[key] || { status: 'BLOCKED' };
    const cur = getEffectiveSlot(dateStr, hour).status;
    const next = (cur === 'OPEN') ? 'BLOCKED' : 'OPEN';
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
  if (state.inFlight) return;
  const s = getEffectiveSlot(dateStr, hour);
  const weekStart = getSundayStr(dateStr);
  const wMax = getEffectiveWeeklyMax(weekStart);
  const wBooked = getWeekBookedCount(weekStart);

  let dBooked = 0;
  for (let h = state.monthData.config.startHour; h <= state.monthData.config.endHour; h++) {
    if (getEffectiveSlot(dateStr, h).status === 'BOOKED') dBooked++;
  }

  if (s.status === 'OPEN') {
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

function openCoachManageModal(slot) {
  document.getElementById('cModalTitle').textContent = `已排時段：${slot.date.slice(5)} ${padHour(slot.hour)}`;
  const act = document.getElementById('cModalActions');
  act.innerHTML = `
    <button id="btnCoachResched" class="btn-warn" onclick="startRescheduleMode('${slot.date}', ${slot.hour})">🔄 改期（換到其他綠色空檔）</button>
    <button id="btnCoachCancel" class="btn-danger" onclick="execCancelOrReschedule('${slot.date}', ${slot.hour}, null, null, this)">❌ 取消此時段（釋出額度）</button>
    <button class="btn-cancel" onclick="closeModalById('coachModalBg')">關閉</button>
  `;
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
    const res = await callGasApi('getMonthData', {
      displayName: state.displayName,
      monthStr: state.currentMonthStr,
      autoJump: false
    }, false);
    if (res && !res.needSelectGroup) {
      applyMonthData(res, false);
    }
    showLoading(false);
    alert('ℹ️ 已自動重新同步最新課表狀態，請確認畫面結果。');
  } catch (e) {
    showLoading(false);
    alert(fallbackMsg || '網路連線不穩，請重新整理畫面確認。');
  }
}

// ==========================================
// 非同步寫入操作（皆含防連點鎖定與 finally 復原）
// ==========================================
async function execBook(dateStr, hour, triggerEl) {
  if (state.inFlight) return;
  state.inFlight = true;
  if (triggerEl) {
    triggerEl.disabled = true;
    triggerEl.style.pointerEvents = 'none';
    triggerEl.style.opacity = '0.55';
  }
  showLoading(true, '⏳ 正在鎖定時段...', '');
  try {
    const res = await callGasApi('bookSlot', {
      displayName: state.displayName,
      monthStr: state.currentMonthStr,
      dateStr,
      hour
    }, true);
    if (res && !res.needSelectGroup) {
      applyMonthData(res, false);
      if (res.undoId) showUndoBar(res.undoId, res.undoLabel);
    }
    showLoading(false);
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (err && err.message === 'TIMEOUT') {
      await handleTimeoutRecovery();
    } else {
      showLoading(false);
      alert((err && err.message) ? err.message : String(err));
      loadMonth(state.currentMonthStr, false);
    }
  } finally {
    if (triggerEl) {
      triggerEl.disabled = false;
      triggerEl.style.pointerEvents = '';
      triggerEl.style.opacity = '';
    }
    state.inFlight = false;
  }
}

async function execCancelOrReschedule(oldDate, oldHour, newDate, newHour, triggerBtn) {
  if (state.inFlight) return;
  state.inFlight = true;
  const isButton = triggerBtn && triggerBtn.tagName === 'BUTTON';
  const origText = isButton ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.style.pointerEvents = 'none';
    if (isButton) triggerBtn.textContent = '⏳ 處理中...';
    else triggerBtn.style.opacity = '0.55';
  }
  closeModalById('coachModalBg');
  showLoading(true, '⏳ 正在更新課表...', '');
  try {
    const res = await callGasApi('cancelOrReschedule', {
      displayName: state.displayName,
      monthStr: state.currentMonthStr,
      oldDate,
      oldHour,
      newDate,
      newHour
    }, true);
    state.rescheduleFrom = null;
    document.getElementById('rescheduleBanner').style.display = 'none';
    if (res && !res.needSelectGroup) {
      applyMonthData(res, false);
      if (res.undoId) showUndoBar(res.undoId, res.undoLabel);
    }
    showLoading(false);
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (err && err.message === 'TIMEOUT') {
      await handleTimeoutRecovery();
    } else {
      showLoading(false);
      alert((err && err.message) ? err.message : String(err));
      loadMonth(state.currentMonthStr, false);
    }
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.style.pointerEvents = '';
      if (isButton) triggerBtn.textContent = origText;
      else triggerBtn.style.opacity = '';
    }
    state.inFlight = false;
  }
}

async function execUndo() {
  if (state.inFlight || !state.lastUndoId) return;
  state.inFlight = true;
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
    const res = await callGasApi('undoScheduleAction', {
      undoId: targetUndo,
      monthStr: state.currentMonthStr
    }, true);
    if (res && !res.needSelectGroup) {
      applyMonthData(res, false);
      showLoading(false);
      alert(res.toastMessage || '↩️ 已復原操作');
    } else {
      showLoading(false);
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    alert('❌ ' + ((err && err.message) ? err.message : String(err)));
    loadMonth(state.currentMonthStr, false);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.inFlight = false;
  }
}

function openMyEmojiModal() {
  const u = getCurrentUser();
  document.getElementById('myEmojiInput').value = (u && u.avatarEmoji) ? u.avatarEmoji : '';
  document.getElementById('myEmojiModalBg').style.display = 'flex';
}

function pickPresetEmoji(em) {
  document.getElementById('myEmojiInput').value = em;
}

async function submitMyEmoji() {
  if (state.inFlight) return;
  state.inFlight = true;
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
    const res = await callGasApi('saveMyEmoji', {
      displayName: state.displayName,
      emoji: em,
      currentMonthStr: state.currentMonthStr
    }, true);
    if (res && !res.needSelectGroup) {
      applyMonthData(res, false);
      showLoading(false);
      const u = getCurrentUser();
      alert(`✅ 已設定你的代表符號為「${em || (u ? u.displayName : '')}」！`);
    } else {
      showLoading(false);
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    alert('❌ ' + ((err && err.message) ? err.message : String(err)));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.inFlight = false;
  }
}

async function saveStudentMonth(notifyGroup) {
  const u = getCurrentUser();
  if (!u || u.role !== 'student') return;
  if (state.inFlight) return;
  state.inFlight = true;
  const b1 = document.getElementById('btnSaveOnly');
  const b2 = document.getElementById('btnSaveNotify');
  const t1 = b1.textContent;
  const t2 = b2.textContent;
  b1.disabled = true;
  b2.disabled = true;
  if (notifyGroup) b2.textContent = '⏳ 儲存並通知中...';
  else b1.textContent = '⏳ 儲存中...';

  showLoading(true, notifyGroup ? '⏳ 儲存並發送通知...' : '⏳ 儲存設定中...', '');
  try {
    const res = await callGasApi('saveStudentMonthChanges', {
      monthStr: state.currentMonthStr,
      weeklyOverrides: state.pendingWeeklyOverrides,
      dailyMax: state.draftDailyMax,
      changes: Object.values(state.pendingChanges),
      notifyGroup
    }, true);
    if (res && !res.needSelectGroup) {
      state.pendingChanges = {};
      state.pendingWeeklyOverrides = {};
      applyMonthData(res, false);
      showLoading(false);
      if (res.undoId) showUndoBar(res.undoId, res.undoLabel);
      else if (notifyGroup) alert('✅ 已儲存整月設定並通知教練！');
    } else {
      showLoading(false);
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    if (err && err.message === 'TIMEOUT') {
      state.pendingChanges = {};
      state.pendingWeeklyOverrides = {};
      await handleTimeoutRecovery();
    } else {
      showLoading(false);
      alert((err && err.message) ? err.message : String(err));
    }
  } finally {
    b1.disabled = false;
    b2.disabled = false;
    b1.textContent = t1;
    b2.textContent = t2;
    state.inFlight = false;
  }
}

function openSettingsModal() {
  const u = getCurrentUser();
  if (!u || u.role !== 'student') return;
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
    tBox.innerHTML = tList.map(t => `
      <div class="row-input">
        <span>${escapeHtml(t.displayName)}</span>
        <input type="text" data-trainer-id="${escapeHtml(t.userId)}" value="${escapeHtml(t.avatarEmoji || '')}" placeholder="如 🧚‍♀️" maxlength="8" />
      </div>
    `).join('');
  }

  document.getElementById('settingsModalBg').style.display = 'flex';
}

async function submitSettings() {
  const u = getCurrentUser();
  if (!u || u.role !== 'student') return;
  if (state.inFlight) return;
  state.inFlight = true;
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
    const res = await callGasApi('saveScheduleSettings', {
      startHour: sH,
      endHour: eH,
      defaultWeeklyMax: wMax,
      dailyMax: dMax,
      trainerEmojis,
      currentMonthStr: state.currentMonthStr
    }, true);
    if (res && !res.needSelectGroup) {
      applyMonthData(res, false);
    }
    showLoading(false);
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    alert((err && err.message) ? err.message : String(err));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
    state.inFlight = false;
  }
}

function openExportModal() {
  switchExportMode(state.exportMode || 'withOpen');
  document.getElementById('exportModalBg').style.display = 'flex';
}

function switchExportMode(mode) {
  state.exportMode = mode;
  document.getElementById('expTabOpen').className = mode === 'withOpen' ? 'seg-btn active' : 'seg-btn';
  document.getElementById('expTabBooked').className = mode === 'bookedOnly' ? 'seg-btn active' : 'seg-btn';

  const hint = document.getElementById('exportHint');
  const ta = document.getElementById('exportTextarea');
  if (mode === 'withOpen') {
    hint.textContent = '包含尚未認領的「🟢」空檔，方便教練複製修改後貼回匯入：';
    ta.value = state.monthData.exportTextWithOpen || '';
  } else {
    hint.textContent = '隱藏所有未排課的「🟢」空檔，僅列出已排定課程（版面乾淨）：';
    ta.value = state.monthData.exportTextBookedOnly || '';
  }
}

async function copyExportText() {
  const ta = document.getElementById('exportTextarea');
  ta.select();
  ta.setSelectionRange(0, 99999);
  try {
    await navigator.clipboard.writeText(ta.value);
    alert('✅ 已複製課表文字！');
  } catch (e) {
    document.execCommand('copy');
    alert('✅ 已複製課表文字！');
  }
}

function openImportModal() {
  const u = getCurrentUser();
  if (!u || u.role !== 'student') return;
  document.getElementById('importTextarea').value = '';
  document.getElementById('importErrBox').style.display = 'none';
  document.getElementById('importWarnBox').style.display = 'none';
  document.getElementById('importOkBox').style.display = 'none';
  document.getElementById('importModalBg').style.display = 'flex';
}

async function runImportText(dryRun) {
  const u = getCurrentUser();
  if (!u || u.role !== 'student') return;
  if (state.inFlight) return;
  state.inFlight = true;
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
    const res = await callGasApi('importScheduleText', {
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
      applyMonthData(res.monthData, false);
      closeModalById('importModalBg');
      if (res.monthData.undoId) {
        showUndoBar(res.monthData.undoId, res.monthData.undoLabel);
      }
    }
  } catch (err) {
    if (err && err.message === 'AUTH_REDIRECT') return;
    showLoading(false);
    errBox.textContent = '❌ ' + ((err && err.message) ? err.message : String(err));
    errBox.style.display = 'block';
  } finally {
    bDry.disabled = false;
    bCommit.disabled = false;
    bDry.textContent = tDry;
    bCommit.textContent = tCommit;
    state.inFlight = false;
  }
}
