const { test, expect } = require('@playwright/test');

const MOCK_API_URL = 'http://127.0.0.1:4173/__mock_gas_api__';
const MOCK_GROUP_ID = 'MOCK_GROUP_E2E';
const MOCK_GROUP_NAME = '週二拳擊重訓訓練群組';
const MOCK_GROUP_ID_2 = 'MOCK_GROUP_E2E_B';
const MOCK_GROUP_NAME_2 = '週末核心伸展與放鬆進階班';

function buildCapabilities(role, isGroupAdmin = false, isAdmin = false, isTestGroup = false) {
  return {
    canManageSchedule: role === 'student',
    canBookSlots: role === 'trainer',
    canSetEmoji: role === 'trainer',
    canExportSchedule: role === 'student' || role === 'trainer',
    canManageLedger: role === 'student',
    canManageMembers: Boolean(isGroupAdmin || isAdmin),
    canSyncGroupInfo: Boolean(isGroupAdmin || isAdmin),
    canPreviewTrainerView: Boolean(isAdmin),
    canUseTestTools: Boolean(isAdmin && isTestGroup),
    canResetGroupData: Boolean(isAdmin)
  };
}

const MOCK_TRAINER = {
  userId: 'U_MOCK_TRAINER_1',
  displayName: '測試教練A',
  role: 'trainer',
  avatarEmoji: '🧚‍♀️',
  isAdmin: false,
  isGroupAdmin: false,
  capabilities: buildCapabilities('trainer', false, false, false)
};

const MOCK_REGULAR_STUDENT = {
  userId: 'U_MOCK_STU_REGULAR',
  displayName: '一般學生',
  role: 'student',
  avatarEmoji: '',
  isAdmin: false,
  isGroupAdmin: false,
  capabilities: buildCapabilities('student', false, false, false)
};

const MOCK_ADMIN_STUDENT = {
  userId: 'U_MOCK_STU_ADMIN',
  displayName: '管理員學生',
  role: 'student',
  avatarEmoji: '',
  isAdmin: true,
  isGroupAdmin: true,
  capabilities: buildCapabilities('student', true, true, false)
};

const MOCK_PENDING_MEMBER = {
  userId: 'U_MOCK_PENDING_1',
  displayName: '新加入學員',
  role: 'pending',
  avatarEmoji: '',
  isAdmin: false,
  isGroupAdmin: false,
  capabilities: buildCapabilities('pending', false, false, false)
};

const MOCK_PENDING_GROUP_ADMIN = {
  userId: 'U_MOCK_FOUNDER_1',
  displayName: '創群管理員',
  role: 'pending',
  avatarEmoji: '',
  isAdmin: false,
  isGroupAdmin: true,
  capabilities: buildCapabilities('pending', true, false, false)
};

function buildMonthDates(year, month) {
  const lastDay = new Date(year, month, 0).getDate();
  const list = [];
  for (let d = 1; d <= lastDay; d++) {
    list.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return list;
}

function createBaseMonthData(overrides = {}) {
  const monthStr = overrides.monthStr || '2026-12';
  const [y, m] = monthStr.split('-').map(Number);
  const currentUser = overrides.currentUser || MOCK_TRAINER;
  const groupName = overrides.groupName || MOCK_GROUP_NAME;
  const groups = overrides.groups || [
    {
      groupId: MOCK_GROUP_ID,
      groupName: groupName,
      role: currentUser.role,
      isGroupAdmin: Boolean(currentUser.isGroupAdmin),
      emoji: currentUser.avatarEmoji || '',
      displayName: currentUser.displayName
    }
  ];
  return {
    ok: true,
    activeGroupId: overrides.activeGroupId || MOCK_GROUP_ID,
    groupName: groupName,
    groups: groups,
    currentUser: currentUser,
    user: Object.assign({}, currentUser),
    hasStudent: overrides.hasStudent !== undefined ? overrides.hasStudent : true,
    trainers: overrides.trainers || [MOCK_TRAINER],
    config: {
      startHour: 9,
      endHour: 22,
      defaultWeeklyMax: 5,
      dailyMax: 2
    },
    monthStr: monthStr,
    monthDates: buildMonthDates(y, m),
    weeklyLimits: {},
    slots: overrides.slots !== undefined ? overrides.slots : {
      '2026-12-10_10': {
        scheduleId: 'SC_MOCK_A',
        date: '2026-12-10',
        hour: 10,
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: ''
      },
      '2026-12-11_14': {
        scheduleId: 'SC_MOCK_B',
        date: '2026-12-11',
        hour: 14,
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: ''
      }
    },
    dayNotes: {}
  };
}

async function setupMockLiffAndConfig(page) {
  await page.route('https://static.line-scdn.net/**', route => {
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: '/* mocked LIFF SDK */'
    });
  });

  await page.route('**/config.js', route => {
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: `window.APP_CONFIG = { LIFF_ID: "MOCK_LIFF_ID_E2E", GAS_API_URL: "${MOCK_API_URL}" };`
    });
  });

  await page.addInitScript(groupId => {
    window.liff = {
      init: async () => {},
      isLoggedIn: () => true,
      getIDToken: () => 'MOCK_ID_TOKEN_E2E',
      getContext: () => ({ groupId: groupId }),
      login: () => {}
    };
  }, MOCK_GROUP_ID);
}

function wrapApiSuccess(data) {
  return {
    ok: true,
    activeGroupId: (data && data.activeGroupId) || MOCK_GROUP_ID,
    groups: data && data.groups ? data.groups : [],
    data: data
  };
}

test.describe('lazy_booking 前端 UI 自動化測試（Playwright）', () => {
  test('Case 1：真實教練視角隱藏所有學生管理介面', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_TRAINER });
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#roleBadge')).toContainText('教練｜🧚‍♀️');

    // 右上角視角預覽按鈕、成員按鈕、學生控制列、底部儲存列、設定與匯入按鈕皆不可見
    await expect(page.locator('#btnRolePreview')).toBeHidden();
    await expect(page.locator('#btnMembers')).toBeHidden();
    await expect(page.locator('#studentControls')).toBeHidden();
    await expect(page.locator('#studentBottomBar')).toBeHidden();
    await expect(page.locator('button[onclick="openSettingsModal()"]')).toBeHidden();
    await expect(page.locator('button[onclick="openImportModal()"]')).toBeHidden();

    // 教練控制列應顯示
    await expect(page.locator('#trainerControls')).toBeVisible();

    // 切到月曆視圖點擊日期抽屜，週上限調整框也應隱藏
    await page.click('#tabCalendar');
    await page.locator('.day-cell.has-open').first().click();
    await expect(page.locator('#dayModalBg')).toBeVisible();
    await expect(page.locator('#weekRuleBox')).toBeHidden();
  });

  test('Case 2：樂觀更新於 200ms 內切換狀態、掛載 .is-syncing 且不阻塞其他操作', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_TRAINER });
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      if (req.action === 'apiBookSlot' || req.action === 'bookSlot') {
        await new Promise(resolve => setTimeout(resolve, 1200));
        const updatedSlot = {
          scheduleId: 'SC_MOCK_A',
          date: req.dateStr,
          hour: req.hour,
          status: 'BOOKED',
          trainerId: MOCK_TRAINER.userId,
          trainerName: MOCK_TRAINER.displayName,
          trainerTag: MOCK_TRAINER.avatarEmoji,
          deductedTxId: ''
        };
        monthData.slots[`${req.dateStr}_${req.hour}`] = updatedSlot;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            updatedSlots: [updatedSlot],
            affectedMonths: ['2026-12'],
            undoToken: 'UNDO_E2E_CASE2',
            undoId: 'UNDO_E2E_CASE2',
            undoLabel: '已認領 12/10 10:00',
            serverTimestamp: Date.now()
          }))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    const slotA = page.locator('[data-slot-key="2026-12-10_10"]');
    const slotB = page.locator('[data-slot-key="2026-12-11_14"]');
    await expect(slotA).toHaveClass(/open/);

    const startedAt = Date.now();
    await slotA.click();

    // 200ms 內完成樂觀更新且套用單格 .is-syncing
    await expect(slotA).toHaveClass(/booked/);
    await expect(slotA).toHaveClass(/is-syncing/);
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeLessThan(200);

    // 不可出現全螢幕阻塞 Loading 遮罩，頂部極簡同步列顯示
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#syncStatusBar')).toBeVisible();

    // 其他日期時段不受鎖定，且可正常切換分頁操作其他日期
    await expect(slotB).not.toHaveClass(/is-syncing/);
    await page.click('#tabCalendar');
    await expect(page.locator('#viewCalendar')).toBeVisible();
    await page.locator('.day-cell').nth(15).click();
    await expect(page.locator('#dayModalBg')).toBeVisible();
    await page.click('#dayModalBg .btn-primary');
    await page.click('#tabOverview');

    // 等待背景 1200ms 請求完成後，移除 .is-syncing 並保持已預約狀態
    await expect(slotA).not.toHaveClass(/is-syncing/, { timeout: 4000 });
    await expect(slotA).toHaveClass(/booked/);
    await expect(page.locator('#syncStatusBar')).toBeHidden();
    await expect(page.locator('#undoBanner')).toBeVisible();
  });

  test('Case 3：併發連點 A 失敗（SLOT_CONFLICT）僅回滾 A，B 維持預約成功（防洗版）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const serverSlots = {
      '2026-12-10_10': {
        scheduleId: 'SC_MOCK_A',
        date: '2026-12-10',
        hour: 10,
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: ''
      },
      '2026-12-11_14': {
        scheduleId: 'SC_MOCK_B',
        date: '2026-12-11',
        hour: 14,
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: ''
      }
    };

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        const snapshot = createBaseMonthData({
          currentUser: MOCK_TRAINER,
          slots: JSON.parse(JSON.stringify(serverSlots))
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(snapshot))
        });
        return;
      }

      if (req.action === 'apiBookSlot' || req.action === 'bookSlot') {
        if (req.dateStr === '2026-12-10' && req.hour === 10) {
          await new Promise(resolve => setTimeout(resolve, 800));
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              ok: false,
              errorCode: 'SLOT_CONFLICT',
              message: '此時段剛剛已被預約',
              error: '此時段剛剛已被預約'
            })
          });
          return;
        }
        if (req.dateStr === '2026-12-11' && req.hour === 14) {
          await new Promise(resolve => setTimeout(resolve, 300));
          const updatedB = {
            scheduleId: 'SC_MOCK_B',
            date: '2026-12-11',
            hour: 14,
            status: 'BOOKED',
            trainerId: MOCK_TRAINER.userId,
            trainerName: MOCK_TRAINER.displayName,
            trainerTag: MOCK_TRAINER.avatarEmoji,
            deductedTxId: ''
          };
          serverSlots['2026-12-11_14'] = updatedB;
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(wrapApiSuccess({
              ok: true,
              updatedSlots: [updatedB],
              affectedMonths: ['2026-12'],
              undoToken: 'UNDO_E2E_CASE3_B',
              undoId: 'UNDO_E2E_CASE3_B',
              undoLabel: '已認領 12/11 14:00',
              serverTimestamp: Date.now()
            }))
          });
          return;
        }
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    const slotA = page.locator('[data-slot-key="2026-12-10_10"]');
    const slotB = page.locator('[data-slot-key="2026-12-11_14"]');

    await slotA.click();
    await slotB.click();

    await expect(slotA).toHaveClass(/booked/);
    await expect(slotB).toHaveClass(/booked/);

    await expect(slotB).not.toHaveClass(/is-syncing/, { timeout: 2500 });
    await expect(slotB).toHaveClass(/booked/);

    await expect(slotA).toHaveClass(/open/, { timeout: 3500 });
    await expect(slotA).not.toHaveClass(/booked/);
    await expect(page.locator('#toastEl')).toHaveClass(/show/);
    await expect(page.locator('#toastEl')).toContainText('此時段剛剛已被預約');

    await page.waitForTimeout(400);
    await expect(slotB).toHaveClass(/booked/);
    await expect(slotB).toHaveClass(/mine/);
  });

  test('Case 4：延遲載入課表文字匯出（Lazy Export）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const calledActions = [];
    const monthData = createBaseMonthData({ currentUser: MOCK_TRAINER });
    const mockExportWithOpen = '🗓️ 12月訓練行事曆（2026-12｜含待認領空檔）\n📅 12/10（四）\n  • 10:00 🟢';
    const mockExportBookedOnly = '🗓️ 12月訓練行事曆（2026-12｜僅已排定課程）\n（本月尚無已排定課程）';

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      calledActions.push(req.action);

      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }

      if (req.action === 'apiGetExportText' || req.action === 'getExportText') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            monthStr: '2026-12',
            exportText: mockExportWithOpen,
            exportTextWithOpen: mockExportWithOpen,
            exportTextBookedOnly: mockExportBookedOnly
          }))
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#viewOverview')).toBeVisible();

    expect(calledActions).toContain('apiGetMonthData');
    expect(calledActions).not.toContain('apiGetExportText');
    expect(calledActions).not.toContain('getExportText');

    await page.locator('#trainerControls button[onclick="openExportModal()"]').click();
    await expect(page.locator('#exportModalBg')).toBeVisible();
    await expect(page.locator('#exportTextarea')).toHaveValue(mockExportWithOpen);
    await expect(page.locator('#btnCopyExport')).toBeEnabled();
    expect(calledActions).toContain('apiGetExportText');

    await page.click('#expTabBooked');
    await expect(page.locator('#exportTextarea')).toHaveValue(mockExportBookedOnly);
  });

  test('Case 5：一般非 Admin 學生介面純淨度（顯示排課管理但隱藏教練視角預覽按鈕）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_REGULAR_STUDENT });
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#roleBadge')).toContainText('學生｜一般學生');

    await expect(page.locator('#studentControls')).toBeVisible();
    await expect(page.locator('#studentBottomBar')).toBeVisible();
    await expect(page.locator('#studentControls button[onclick="openSettingsModal()"]')).toBeVisible();
    await expect(page.locator('#studentControls button[onclick="openImportModal()"]')).toBeVisible();
    await expect(page.locator('#studentControls button[onclick="openExportModal()"]')).toBeVisible();

    await expect(page.locator('#btnRolePreview')).toBeHidden();
    await expect(page.locator('#btnMembers')).toBeHidden();
  });

  test('Case 6：Admin 學生顯示「教練視角預覽」按鈕且可正常點擊切換預覽狀態', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_ADMIN_STUDENT });
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#roleBadge')).toContainText('學生｜管理員學生');
    await expect(page.locator('#roleBadge')).toContainText('👑');

    const previewBtn = page.locator('#btnRolePreview');
    await expect(previewBtn).toBeVisible();
    await expect(previewBtn).toContainText('教練視角');
    await expect(page.locator('#btnMembers')).toBeVisible();
    await expect(page.locator('#studentControls')).toBeVisible();

    await previewBtn.click();
    await expect(page.locator('#roleBadge')).toContainText('教練預覽｜管理員學生');
    await expect(previewBtn).toContainText('回學生編輯');
    await expect(page.locator('#studentControls')).toBeHidden();
    await expect(page.locator('#trainerControls')).toBeVisible();

    await previewBtn.click();
    await expect(page.locator('#roleBadge')).toContainText('學生｜管理員學生');
    await expect(previewBtn).toContainText('教練視角');
    await expect(page.locator('#studentControls')).toBeVisible();
  });

  test('Case 7：群組真實名稱與多群組選擇器完整顯示（無截斷或 hash 尾碼）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const multiGroups = [
      {
        groupId: MOCK_GROUP_ID,
        groupName: MOCK_GROUP_NAME,
        role: 'student',
        isGroupAdmin: true,
        emoji: '',
        displayName: MOCK_ADMIN_STUDENT.displayName
      },
      {
        groupId: MOCK_GROUP_ID_2,
        groupName: MOCK_GROUP_NAME_2,
        role: 'trainer',
        isGroupAdmin: false,
        emoji: '🐯',
        displayName: MOCK_ADMIN_STUDENT.displayName
      }
    ];
    const monthData = createBaseMonthData({
      currentUser: MOCK_ADMIN_STUDENT,
      groupName: MOCK_GROUP_NAME,
      groups: multiGroups
    });

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 頂部副標完整顯示真實群組名稱，不可出現末 4 碼雜湊格式
    await expect(page.locator('#groupNameSubtitle')).toBeVisible();
    await expect(page.locator('#groupNameSubtitle')).toContainText(MOCK_GROUP_NAME);
    await expect(page.locator('#groupNameSubtitle')).not.toContainText('訓練群組 (');

    // 點擊多群組切換按鈕，確認卡片清單完整顯示所有群組真實名稱與身分標籤
    await expect(page.locator('#btnSwitchGroup')).toBeVisible();
    await page.click('#btnSwitchGroup');
    await expect(page.locator('#groupSelectModalBg')).toBeVisible();
    await expect(page.locator('#groupSelectList')).toContainText(MOCK_GROUP_NAME);
    await expect(page.locator('#groupSelectList')).toContainText('🎓 學生・👑 群管');
    await expect(page.locator('#groupSelectList')).toContainText(MOCK_GROUP_NAME_2);
    await expect(page.locator('#groupSelectList')).toContainText('🏋️ 教練');
  });

  test('Case 8：pending 一般成員專屬降級畫面（隱藏月曆、排課與成員管理按鈕）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({
      currentUser: MOCK_PENDING_MEMBER,
      groupName: MOCK_GROUP_NAME,
      slots: {},
      hasStudent: true
    });

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 顯示待指派降級狀態卡與真實群組名稱
    await expect(page.locator('#roleBadge')).toContainText('待指派｜新加入學員');
    await expect(page.locator('#pendingView')).toBeVisible();
    await expect(page.locator('#pendingMessage')).toContainText(MOCK_GROUP_NAME);
    await expect(page.locator('#pendingMessage')).toContainText('請等待群組管理員為您指派學生或教練身分');

    // 隱藏月曆、分頁、控制列與成員管理按鈕
    await expect(page.locator('#btnMembers')).toBeHidden();
    await expect(page.locator('#btnPendingManageMembers')).toBeHidden();
    await expect(page.locator('#topbarTabs')).toBeHidden();
    await expect(page.locator('#topbarMonthNav')).toBeHidden();
    await expect(page.locator('#viewCalendar')).toBeHidden();
    await expect(page.locator('#viewOverview')).toBeHidden();
    await expect(page.locator('#studentControls')).toBeHidden();
    await expect(page.locator('#trainerControls')).toBeHidden();
    await expect(page.locator('#studentBottomBar')).toBeHidden();
  });

  test('Case 9：剛登記群組的 pending + 群管於成員管理 Modal 批次指派身分與防連點鎖定', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    let founderPromoted = false;
    let capturedBatchReq = null;

    const initialMembers = [
      {
        userId: MOCK_PENDING_GROUP_ADMIN.userId,
        displayName: MOCK_PENDING_GROUP_ADMIN.displayName,
        role: 'pending',
        isGroupAdmin: true,
        avatarEmoji: '',
        status: 'active'
      },
      {
        userId: 'U_MOCK_NEW_COACH',
        displayName: '新教練小明',
        role: 'pending',
        isGroupAdmin: false,
        avatarEmoji: '',
        status: 'active'
      }
    ];

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        const curUser = founderPromoted
          ? {
            userId: MOCK_PENDING_GROUP_ADMIN.userId,
            displayName: MOCK_PENDING_GROUP_ADMIN.displayName,
            role: 'student',
            avatarEmoji: '',
            isAdmin: false,
            isGroupAdmin: true,
            capabilities: buildCapabilities('student', true, false, false)
          }
          : MOCK_PENDING_GROUP_ADMIN;
        const payload = createBaseMonthData({
          currentUser: curUser,
          groupName: MOCK_GROUP_NAME,
          hasStudent: founderPromoted,
          slots: founderPromoted ? undefined : {}
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(payload))
        });
        return;
      }

      if (req.action === 'apiGetGroupMembers' || req.action === 'getGroupMembers') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            groupId: MOCK_GROUP_ID,
            groupName: MOCK_GROUP_NAME,
            members: initialMembers
          }))
        });
        return;
      }

      if (req.action === 'apiBatchUpdateGroupMembers' || req.action === 'batchUpdateGroupMembers') {
        capturedBatchReq = req;
        await new Promise(resolve => setTimeout(resolve, 450));
        founderPromoted = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            updatedCount: (req.updates || []).length,
            groupId: MOCK_GROUP_ID,
            groupName: MOCK_GROUP_NAME,
            members: [
              { userId: MOCK_PENDING_GROUP_ADMIN.userId, displayName: MOCK_PENDING_GROUP_ADMIN.displayName, role: 'student', isGroupAdmin: true, avatarEmoji: '', status: 'active' },
              { userId: 'U_MOCK_NEW_COACH', displayName: '新教練小明', role: 'trainer', isGroupAdmin: true, avatarEmoji: '', status: 'active' }
            ]
          }))
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 創群管理員為 pending + isGroupAdmin，看到初始化引導與「立即設定成員身分」按鈕
    await expect(page.locator('#pendingView')).toBeVisible();
    await expect(page.locator('#btnMembers')).toBeVisible();
    await expect(page.locator('#btnPendingManageMembers')).toBeVisible();
    await expect(page.locator('#roleBadge')).toContainText('待指派｜創群管理員 👑');

    // 點擊開啟成員管理 Modal
    await page.click('#btnPendingManageMembers');
    await expect(page.locator('#membersModalBg')).toBeVisible();
    await expect(page.locator('#membersGroupName')).toHaveText(MOCK_GROUP_NAME);

    // 調整兩位成員角色與群管核取方塊
    await page.selectOption(`.member-role-select[data-user-id="${MOCK_PENDING_GROUP_ADMIN.userId}"]`, 'student');
    await page.selectOption('.member-role-select[data-user-id="U_MOCK_NEW_COACH"]', 'trainer');
    await page.check('.member-admin-checkbox[data-user-id="U_MOCK_NEW_COACH"]');

    // 點擊儲存變更 -> 按鈕立即鎖定防連點並顯示「⏳ 儲存中...」
    const saveBtn = page.locator('#btnSaveMembers');
    await saveBtn.click();
    await expect(saveBtn).toBeDisabled();
    await expect(saveBtn).toContainText('儲存中...');

    // 儲存完成後顯示 Toast 並自動刷新為學生排課介面
    await expect(page.locator('#membersModalBg')).toBeHidden({ timeout: 4000 });
    await expect(page.locator('#toastEl')).toContainText('已更新 2 位成員身分');
    await expect(page.locator('#pendingView')).toBeHidden();
    await expect(page.locator('#studentControls')).toBeVisible();
    await expect(page.locator('#roleBadge')).toContainText('學生｜創群管理員 👑');

    // 驗證送出 Payload 結構與唯一 reqId
    expect(capturedBatchReq).not.toBeNull();
    expect(capturedBatchReq.action).toBe('apiBatchUpdateGroupMembers');
    expect(typeof capturedBatchReq.reqId).toBe('string');
    expect(capturedBatchReq.reqId.length).toBeGreaterThan(5);
    expect(capturedBatchReq.updates).toEqual([
      { userId: MOCK_PENDING_GROUP_ADMIN.userId, role: 'student', isGroupAdmin: true },
      { userId: 'U_MOCK_NEW_COACH', role: 'trainer', isGroupAdmin: true }
    ]);
  });

  test('Case 10：非群管權限隔離（一般 student 與一般 trainer 皆不渲染「👥 成員」按鈕）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    let currentMockUser = MOCK_REGULAR_STUDENT;
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({ currentUser: currentMockUser })))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    // 1. 一般 student（canManageMembers: false）
    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#studentControls')).toBeVisible();
    await expect(page.locator('#btnMembers')).toBeHidden();

    // 2. 一般 trainer（canManageMembers: false）
    currentMockUser = MOCK_TRAINER;
    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#trainerControls')).toBeVisible();
    await expect(page.locator('#btnMembers')).toBeHidden();
  });

  test('Case 11：「🌐 我的總課表」渲染、摘要統計、篩選器與撞課標示', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_REGULAR_STUDENT });
    const mockPersonalPayload = {
      ok: true,
      yearMonth: '2026-12',
      groups: [
        { groupId: MOCK_GROUP_ID, groupName: MOCK_GROUP_NAME, role: 'student', isGroupAdmin: false },
        { groupId: MOCK_GROUP_ID_2, groupName: MOCK_GROUP_NAME_2, role: 'trainer', isGroupAdmin: false }
      ],
      items: [
        {
          scheduleId: 'SC_P1',
          groupId: MOCK_GROUP_ID,
          groupName: MOCK_GROUP_NAME,
          date: '2026-12-05',
          hour: 19,
          status: 'BOOKED',
          myRole: 'student',
          trainerId: 'U_COACH_A',
          trainerName: '重訓教練A',
          studentIds: [MOCK_REGULAR_STUDENT.userId],
          hasConflict: true
        },
        {
          scheduleId: 'SC_P2',
          groupId: MOCK_GROUP_ID_2,
          groupName: MOCK_GROUP_NAME_2,
          date: '2026-12-05',
          hour: 19,
          status: 'BOOKED',
          myRole: 'trainer',
          trainerId: MOCK_REGULAR_STUDENT.userId,
          trainerName: '一般學生',
          studentIds: ['U_OTHER_STU'],
          hasConflict: true
        },
        {
          scheduleId: 'SC_P3',
          groupId: MOCK_GROUP_ID,
          groupName: MOCK_GROUP_NAME,
          date: '2026-12-08',
          hour: 10,
          status: 'BOOKED',
          myRole: 'student',
          trainerId: 'U_COACH_A',
          trainerName: '重訓教練A',
          studentIds: [MOCK_REGULAR_STUDENT.userId],
          hasConflict: false
        }
      ],
      conflictSlots: ['2026-12-05_19'],
      summary: {
        totalBooked: 3,
        asStudentCount: 2,
        asTrainerCount: 1,
        conflictCount: 1
      }
    };

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      if (req.action === 'apiGetPersonalSchedule' || req.action === 'getPersonalSchedule') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(mockPersonalPayload))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 切換至「🌐 我的總課表」分頁
    await page.click('#tabPersonal');
    await expect(page.locator('#viewPersonal')).toBeVisible();
    await expect(page.locator('#studentControls')).toBeHidden();
    await expect(page.locator('#viewCalendar')).toBeHidden();

    // 驗證摘要統計徽章與卡片內容
    await expect(page.locator('#personalSummary')).toContainText('共 3 堂');
    await expect(page.locator('#personalSummary')).toContainText('🎓 學生 2');
    await expect(page.locator('#personalSummary')).toContainText('🏋️ 教練 1');
    await expect(page.locator('#personalSummary')).toContainText('⚠️ 撞課 1 處');
    await expect(page.locator('#personalList .personal-item')).toHaveCount(3);
    await expect(page.locator('#personalList')).toContainText(MOCK_GROUP_NAME);
    await expect(page.locator('#personalList')).toContainText(MOCK_GROUP_NAME_2);
    await expect(page.locator('#personalList .personal-item.has-conflict')).toHaveCount(2);

    // 點擊「⚠️ 僅看撞課」篩選器：只保留撞課的 2 張卡片
    await page.click('#filterConflict');
    await expect(page.locator('#personalList .personal-item')).toHaveCount(2);
    await expect(page.locator('#personalList .personal-item.has-conflict')).toHaveCount(2);

    // 點擊「🏋️ 僅教練」篩選器：只保留 1 張教練卡片
    await page.click('#filterTrainer');
    await expect(page.locator('#personalList .personal-item')).toHaveCount(1);
    await expect(page.locator('#personalList')).toContainText(MOCK_GROUP_NAME_2);
  });

  test('Case 12：群組月曆顯示他群忙碌提醒（myBusySlots）並事前阻擋', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_TRAINER });
    monthData.myBusySlots = {
      '2026-12-10_10': [
        {
          groupId: MOCK_GROUP_ID_2,
          groupName: MOCK_GROUP_NAME_2,
          myRole: 'student',
          trainerName: '外部教練'
        }
      ]
    };

    let bookCallCount = 0;
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      if (req.action === 'apiBookSlot' || req.action === 'bookSlot') {
        bookCallCount++;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 排課清單應標示他群有課
    const busySlot = page.locator('[data-slot-key="2026-12-10_10"]');
    await expect(busySlot).toHaveClass(/other-busy/);
    await expect(busySlot).toContainText(`⛔ 他群有課：${MOCK_GROUP_NAME_2}`);

    // 點擊該衝突時段：前端直接跳撞課阻擋 Modal，不送出 apiBookSlot
    await busySlot.click();
    await expect(page.locator('#conflictModalBg')).toBeVisible();
    await expect(page.locator('#conflictModalTitle')).toContainText('您在同時段於其他群組已有排課');
    await expect(page.locator('#conflictList')).toContainText(MOCK_GROUP_NAME_2);
    expect(bookCallCount).toBe(0);
    await page.click('#btnConflictClose');
    await expect(page.locator('#conflictModalBg')).toBeHidden();

    // 切到月曆視圖：該日期格子應標記 .has-other-busy，開啟抽屜亦顯示他群有課
    await page.click('#tabCalendar');
    await expect(page.locator('.day-cell.has-other-busy')).toHaveCount(1);
    await page.locator('.day-cell.has-other-busy').click();
    await expect(page.locator('#dayModalBg')).toBeVisible();
    await expect(page.locator('#daySlotList [data-slot-key="2026-12-10_10"]')).toContainText(`⛔ 他群有課：${MOCK_GROUP_NAME_2}`);
  });

  test('Case 13：預約撞課嚴格阻擋 Modal（依 conflictTarget 分流，嚴禁提供強制預約按鈕）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const monthData = createBaseMonthData({ currentUser: MOCK_TRAINER });
    let bookCalls = 0;

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(monthData))
        });
        return;
      }
      if (req.action === 'apiBookSlot' || req.action === 'bookSlot') {
        bookCalls++;
        if (req.dateStr === '2026-12-10' && req.hour === 10) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              ok: false,
              errorCode: 'CROSS_GROUP_CONFLICT',
              conflictTarget: 'student',
              message: '該時段學生於其他群組已有排課，無法預約',
              conflicts: [
                {
                  groupId: MOCK_GROUP_ID_2,
                  groupName: MOCK_GROUP_NAME_2,
                  myRole: 'student',
                  date: '2026-12-10',
                  hour: 10
                }
              ]
            })
          });
          return;
        }
        if (req.dateStr === '2026-12-11' && req.hour === 14) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              ok: false,
              errorCode: 'CROSS_GROUP_CONFLICT',
              conflictTarget: 'trainer',
              message: '您在同時段於其他群組已有排課，無法重複預約',
              conflicts: [
                {
                  groupId: MOCK_GROUP_ID_2,
                  groupName: MOCK_GROUP_NAME_2,
                  myRole: 'trainer',
                  date: '2026-12-11',
                  hour: 14
                }
              ]
            })
          });
          return;
        }
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 1. 學生端跨群組撞課（conflictTarget: 'student'）
    await page.locator('[data-slot-key="2026-12-10_10"]').click();
    await expect(page.locator('#conflictModalBg')).toBeVisible();
    await expect(page.locator('#conflictModalTitle')).toHaveText('⛔ 該時段學生於其他群組已有排課');
    await expect(page.locator('#conflictList')).toContainText(MOCK_GROUP_NAME_2);
    // 嚴禁任何強制預約或覆寫按鈕（Modal 僅有「查看我的總課表」與「關閉」兩顆按鈕）
    await expect(page.locator('#conflictModalBg button')).toHaveCount(2);
    await expect(page.locator('#conflictModalBg')).not.toContainText('仍要預約');
    await expect(page.locator('#conflictModalBg')).not.toContainText('強制');

    await page.click('#btnConflictClose');
    await expect(page.locator('#conflictModalBg')).toBeHidden();
    // 關閉後絕不再送出第二次預約請求，且原時段回滾維持 OPEN
    expect(bookCalls).toBe(1);
    await expect(page.locator('[data-slot-key="2026-12-10_10"]')).toHaveClass(/open/);

    // 2. 教練本人跨群組撞課（conflictTarget: 'trainer'）
    await page.locator('[data-slot-key="2026-12-11_14"]').click();
    await expect(page.locator('#conflictModalBg')).toBeVisible();
    await expect(page.locator('#conflictModalTitle')).toHaveText('⛔ 您在同時段於其他群組已有排課');
    await expect(page.locator('#conflictList')).toContainText(MOCK_GROUP_NAME_2);
    await page.click('#btnConflictClose');
    await expect(page.locator('#conflictModalBg')).toBeHidden();
    expect(bookCalls).toBe(2);
  });

  test('Case 14：localStorage 唯讀秒開先呈現快取並鎖定寫入，待即時同步回傳後解鎖（防線 1 & 2）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const cachedMonth = createBaseMonthData({
      currentUser: MOCK_ADMIN_STUDENT,
      monthStr: '2026-12'
    });
    const liveMonth = createBaseMonthData({
      currentUser: MOCK_ADMIN_STUDENT,
      monthStr: '2026-12',
      groupName: '即時同步後最新群名'
    });

    await page.addInitScript(({ groupId, userId, payload }) => {
      window.liff.getDecodedIDToken = () => ({ sub: userId });
      localStorage.setItem(`lazy_booking_cache_v1_${groupId}_2026-12`, JSON.stringify({
        schemaVersion: 1,
        cachedAt: Date.now(),
        userId: userId,
        groupId: groupId,
        monthStr: '2026-12',
        payload: payload
      }));
    }, { groupId: MOCK_GROUP_ID, userId: MOCK_ADMIN_STUDENT.userId, payload: cachedMonth });

    let releaseLiveApi = null;
    const liveGate = new Promise(resolve => { releaseLiveApi = resolve; });

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await liveGate;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(liveMonth))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');

    // 1. 本地快取命中後應立刻解除全螢幕 Loading，呈現唯讀畫面與頂部「同步最新課表中...」
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#syncStatusBar')).toBeVisible();
    await expect(page.locator('#syncStatusText')).toContainText('同步');
    await expect(page.locator('#groupNameSubtitle')).toContainText(MOCK_GROUP_NAME);

    // 2. 未完成即時同步前，所有寫入按鈕皆必須維持 disabled
    await expect(page.locator('#btnMembers')).toBeDisabled();
    await expect(page.locator('#btnSaveOnly')).toBeDisabled();
    await expect(page.locator('#btnSaveNotify')).toBeDisabled();
    await expect(page.locator('#studentControls button[onclick="openSettingsModal()"]')).toBeDisabled();
    await expect(page.locator('#studentControls button[onclick="openImportModal()"]')).toBeDisabled();
    await expect(page.locator('#studentControls .stepper button').first()).toBeDisabled();

    // 3. 防線 2：idToken 嚴禁寫入 localStorage / sessionStorage
    const leakedToken = await page.evaluate(() => {
      const ls = Object.values(localStorage).join(' ');
      const ss = Object.values(sessionStorage).join(' ');
      return ls.includes('MOCK_ID_TOKEN_E2E') || ss.includes('MOCK_ID_TOKEN_E2E');
    });
    expect(leakedToken).toBe(false);

    // 4. 放行即時 API 回傳後：解除鎖定、隱藏同步列、更新最新群名並寫回持久化快取
    releaseLiveApi();
    await expect(page.locator('#syncStatusBar')).toBeHidden({ timeout: 3000 });
    await expect(page.locator('#groupNameSubtitle')).toContainText('即時同步後最新群名');
    await expect(page.locator('#btnMembers')).toBeEnabled();
    await expect(page.locator('#btnSaveOnly')).toBeEnabled();
    await expect(page.locator('#btnSaveNotify')).toBeEnabled();
    await expect(page.locator('#studentControls button[onclick="openSettingsModal()"]')).toBeEnabled();

    const updatedCache = await page.evaluate(gid => {
      const raw = localStorage.getItem(`lazy_booking_cache_v1_${gid}_2026-12`);
      return raw ? JSON.parse(raw) : null;
    }, MOCK_GROUP_ID);
    expect(updatedCache).not.toBeNull();
    expect(updatedCache.schemaVersion).toBe(1);
    expect(updatedCache.userId).toBe(MOCK_ADMIN_STUDENT.userId);
    expect(updatedCache.payload.groupName).toBe('即時同步後最新群名');
  });

  test('Case 15：userId 不符或即時 API 降級為 pending 時，必須清空本地快取且不顯示舊資料（防線 1）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    // 15a. userId 不符：快取為他人資料，不可秒開且必須刪除該快取
    const otherUserCached = createBaseMonthData({
      currentUser: MOCK_ADMIN_STUDENT,
      monthStr: '2026-12'
    });
    await page.addInitScript(({ groupId, otherUid, currentUid, payload }) => {
      window.liff.getDecodedIDToken = () => ({ sub: currentUid });
      localStorage.setItem(`lazy_booking_cache_v1_${groupId}_2026-12`, JSON.stringify({
        schemaVersion: 1,
        cachedAt: Date.now(),
        userId: otherUid,
        groupId: groupId,
        monthStr: '2026-12',
        payload: payload
      }));
    }, {
      groupId: MOCK_GROUP_ID,
      otherUid: MOCK_ADMIN_STUDENT.userId,
      currentUid: MOCK_TRAINER.userId,
      payload: otherUserCached
    });

    let releaseMismatchApi = null;
    const mismatchGate = new Promise(resolve => { releaseMismatchApi = resolve; });

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await mismatchGate;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({ currentUser: MOCK_TRAINER })))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    // 在 API 未回傳前，因 userId 不符，Loading 必須保持顯示（不可呈現他人快取畫面），且不符快取已被移除
    await page.waitForTimeout(150);
    await expect(page.locator('#loading')).toBeVisible();
    const removedOtherCache = await page.evaluate(gid => localStorage.getItem(`lazy_booking_cache_v1_${gid}_2026-12`), MOCK_GROUP_ID);
    expect(removedOtherCache).toBeNull();

    releaseMismatchApi();
    await expect(page.locator('#loading')).toBeHidden({ timeout: 3000 });
    await expect(page.locator('#roleBadge')).toContainText('教練｜🧚‍♀️');

    // 15b. 即時 API 降級為 pending：先寫入同一 userId 的舊 student 快取，重載後 API 回傳 pending -> 清空本地快取並切換降級畫面
    const downgradedPendingUser = Object.assign({}, MOCK_PENDING_MEMBER, {
      userId: MOCK_REGULAR_STUDENT.userId,
      displayName: MOCK_REGULAR_STUDENT.displayName
    });
    const staleStudentData = createBaseMonthData({
      currentUser: MOCK_REGULAR_STUDENT,
      monthStr: '2026-12'
    });

    await page.unroute(MOCK_API_URL);
    await page.addInitScript(({ groupId, uid, payload }) => {
      window.liff.getDecodedIDToken = () => ({ sub: uid });
      localStorage.setItem(`lazy_booking_cache_v1_${groupId}_2026-12`, JSON.stringify({
        schemaVersion: 1,
        cachedAt: Date.now(),
        userId: uid,
        groupId: groupId,
        monthStr: '2026-12',
        payload: payload
      }));
    }, { groupId: MOCK_GROUP_ID, uid: MOCK_REGULAR_STUDENT.userId, payload: staleStudentData });

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await new Promise(resolve => setTimeout(resolve, 120));
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({
            currentUser: downgradedPendingUser,
            slots: {}
          })))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#pendingView')).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#viewCalendar')).toBeHidden();
    await expect(page.locator('#studentControls')).toBeHidden();
    await expect(page.locator('#syncStatusBar')).toBeHidden();

    const remainingCacheKeys = await page.evaluate(gid => {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(`lazy_booking_cache_v1_${gid}_`)) keys.push(k);
      }
      return keys;
    }, MOCK_GROUP_ID);
    expect(remainingCacheKeys).toEqual([]);
  });

  test('Case 16：預設不顯示 perf 診斷按鈕；帶 ?perf=1 可展開面板並產出不含個資的 Markdown 報告', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const capturedPayloads = [];
    const monthData = createBaseMonthData({ currentUser: MOCK_TRAINER });
    const mockServerPerf = {
      coldStart: false,
      serverTotalMs: 38,
      authMs: 9,
      sheetReads: [],
      cacheHits: {
        liff_tok: 'HIT',
        users: 'HIT',
        ugrps: 'HIT',
        cal_month: 'HIT',
        busy: 'HIT'
      }
    };

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      capturedPayloads.push(req);
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        const body = wrapApiSuccess(monthData);
        if (req.perf === true) {
          body._perf = mockServerPerf;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(body)
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    // 16a. 預設網址（無 ?perf=1）：不可送出 perf: true，且不可渲染 #perfFab
    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#perfFab')).toHaveCount(0);
    const firstReq = capturedPayloads.find(p => p.action === 'apiGetMonthData');
    expect(firstReq).toBeTruthy();
    expect(firstReq.perf).toBeUndefined();

    // 16b. 帶 ?perf=1：請求附加 perf: true，右下角顯示浮動按鈕，點擊展開面板並產出乾淨 Markdown 報告
    capturedPayloads.length = 0;
    await page.goto('/index.html?perf=1');
    await expect(page.locator('#loading')).toBeHidden();
    const perfReq = capturedPayloads.find(p => p.action === 'apiGetMonthData');
    expect(perfReq).toBeTruthy();
    expect(perfReq.perf).toBe(true);

    const fab = page.locator('#perfFab');
    await expect(fab).toBeVisible();
    await expect(fab).toContainText('⏱');

    await fab.click();
    await expect(page.locator('#perfModalBg')).toBeVisible();
    await expect(page.locator('#perfCacheChips')).toContainText('cal_month: HIT');
    await expect(page.locator('#perfCacheChips')).toContainText('busy: HIT');
    await expect(page.locator('#perfSheetReads')).toContainText('0 次試算表讀取');

    const mdReport = await page.locator('#perfReportTextarea').inputValue();
    expect(mdReport).toContain('### lazy_booking 效能診斷報告');
    expect(mdReport).toContain('serverTotalMs：38 ms');
    expect(mdReport).toContain('authMs：9 ms');
    expect(mdReport).toContain('cal_month: HIT');
    expect(mdReport).toContain('0 次試算表讀取');

    // 隱私邊界驗證：嚴禁包含 userId、groupId、groupName、idToken 或顯示名稱
    expect(mdReport).not.toContain(MOCK_GROUP_ID);
    expect(mdReport).not.toContain(MOCK_GROUP_NAME);
    expect(mdReport).not.toContain(MOCK_TRAINER.userId);
    expect(mdReport).not.toContain(MOCK_TRAINER.displayName);
    expect(mdReport).not.toContain('MOCK_ID_TOKEN_E2E');
  });

  test('Case 17：權限可見性 — 管理者可見「🧑‍🏫 臨時教練」入口與代排按鈕，一般學生／教練不可見', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    let activeMockUser = MOCK_ADMIN_STUDENT;
    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({ currentUser: activeMockUser })))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    // 1. 管理者進入：可見「🧑‍🏫 臨時教練」與已儲存 OPEN 時段的「👤 指派」
    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#btnTempCoaches')).toBeVisible();
    await page.click('#tabOverview');
    await expect(page.locator('.btn-slot-assign[data-assign-key="2026-12-10_10"]')).toBeVisible();

    // 2. 一般學生進入：隱藏「🧑‍🏫 臨時教練」與指派按鈕
    activeMockUser = MOCK_REGULAR_STUDENT;
    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#btnTempCoaches')).toBeHidden();
    await page.click('#tabOverview');
    await expect(page.locator('.btn-slot-assign')).toHaveCount(0);

    // 3. 一般教練進入：隱藏「🧑‍🏫 臨時教練」與指派按鈕
    activeMockUser = MOCK_TRAINER;
    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#btnTempCoaches')).toBeHidden();
    await expect(page.locator('.btn-slot-assign')).toHaveCount(0);
  });

  test('Case 18：管理者建立臨時教練 → 指派至學生已開放時段 → 月曆與匯出課表正確顯示', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const tempCoachId = 'TEMP_COACH_1733300000000_E2E1';
    const tempCoachesState = [];
    const trainersState = [Object.assign({}, MOCK_TRAINER, { isTemp: false })];
    const slotsState = {
      '2026-12-10_10': {
        scheduleId: 'SC_T18_A',
        date: '2026-12-10',
        hour: 10,
        status: 'OPEN',
        trainerId: '',
        trainerName: '',
        trainerTag: '',
        deductedTxId: ''
      }
    };

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        const data = createBaseMonthData({
          currentUser: MOCK_ADMIN_STUDENT,
          trainers: JSON.parse(JSON.stringify(trainersState)),
          slots: JSON.parse(JSON.stringify(slotsState))
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(data))
        });
        return;
      }
      if (req.action === 'apiGetTempCoaches' || req.action === 'getTempCoaches') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            groupId: MOCK_GROUP_ID,
            tempCoaches: JSON.parse(JSON.stringify(tempCoachesState)),
            realCoaches: [{ userId: MOCK_TRAINER.userId, displayName: MOCK_TRAINER.displayName, avatarEmoji: MOCK_TRAINER.avatarEmoji }]
          }))
        });
        return;
      }
      if (req.action === 'apiCreateTempCoach' || req.action === 'createTempCoach') {
        const newCoach = {
          userId: tempCoachId,
          displayName: req.displayName,
          emoji: req.emoji || '🦁',
          avatarEmoji: req.emoji || '🦁',
          role: 'trainer',
          isTemp: true,
          bookedCount: 0
        };
        tempCoachesState.push(newCoach);
        trainersState.push(newCoach);
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            coach: newCoach,
            trainers: JSON.parse(JSON.stringify(trainersState))
          }))
        });
        return;
      }
      if (req.action === 'apiAdminAssignSlot' || req.action === 'adminAssignSlot') {
        const picked = trainersState.find(t => t.userId === req.targetCoachId);
        const updated = {
          scheduleId: 'SC_T18_A',
          date: req.date || req.dateStr,
          hour: Number(req.hour),
          status: 'BOOKED',
          trainerId: picked.userId,
          trainerName: picked.displayName,
          trainerTag: picked.avatarEmoji || picked.displayName,
          deductedTxId: ''
        };
        slotsState[`${updated.date}_${updated.hour}`] = updated;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            updatedSlots: [updated],
            affectedMonths: ['2026-12'],
            serverTimestamp: Date.now()
          }))
        });
        return;
      }
      if (req.action === 'apiGetExportText' || req.action === 'getExportText') {
        const bookedText = '🗓️ 12月訓練行事曆（2026-12｜僅已排定課程）\n📅 12/10（四）\n  • 10:00 🦁';
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            monthStr: '2026-12',
            exportText: bookedText,
            exportTextWithOpen: bookedText,
            exportTextBookedOnly: bookedText
          }))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();

    // 1. 開啟臨時教練管理 Modal 並建立臨時教練
    await page.click('#btnTempCoaches');
    await expect(page.locator('#tempCoachModalBg')).toBeVisible();
    await page.fill('#tempCoachNameInput', '代班重訓阿強');
    await page.fill('#tempCoachEmojiInput', '🦁');
    await page.click('#btnCreateTempCoach');

    await expect(page.locator('#tempCoachList')).toContainText('🦁 代班重訓阿強');
    await page.click('#btnCloseTempCoachModal');
    await expect(page.locator('#tempCoachModalBg')).toBeHidden();

    // 2. 在月曆視圖開啟 12/10 抽屜：確認未儲存草稿不顯示指派按鈕，已儲存 OPEN 時段顯示指派按鈕
    await page.locator('.day-cell.has-open').first().click();
    await expect(page.locator('#dayModalBg')).toBeVisible();
    // 切換一個原本禁排的時段 11:00 為草稿 OPEN -> 不可出現指派按鈕
    await page.locator('#daySlotList [data-slot-key="2026-12-10_11"]').click();
    await expect(page.locator('#daySlotList .btn-slot-assign[data-assign-key="2026-12-10_11"]')).toHaveCount(0);
    // 已儲存的 10:00 OPEN 顯示指派按鈕
    await page.locator('#daySlotList .btn-slot-assign[data-assign-key="2026-12-10_10"]').click();

    // 3. 在指派 Modal 選擇臨時教練（含 [臨時] 標籤）並確認指派
    await expect(page.locator('#adminAssignModalBg')).toBeVisible();
    await expect(page.locator('#adminAssignCoachSelect')).toContainText('🦁 代班重訓阿強 [臨時]');
    await page.selectOption('#adminAssignCoachSelect', tempCoachId);
    await page.click('#btnConfirmAdminAssign');

    await expect(page.locator('#adminAssignModalBg')).toBeHidden();
    await expect(page.locator('#toastEl')).toContainText('已成功指派教練');

    // 4. 切至排課清單驗證月曆與清單正確顯示臨時教練，無 undefined
    await page.click('#tabOverview');
    const bookedSlot = page.locator('#viewOverview [data-slot-key="2026-12-10_10"]');
    await expect(bookedSlot).toHaveClass(/booked/);
    await expect(bookedSlot).toContainText('🦁');
    await expect(bookedSlot).toContainText('臨時');
    await expect(bookedSlot).not.toContainText('undefined');

    // 5. 開啟匯出課表驗證純文字輸出正確顯示臨時教練 Emoji
    await page.locator('#studentControls button[onclick="openExportModal()"]').click();
    await expect(page.locator('#exportModalBg')).toBeVisible();
    await expect(page.locator('#exportTextarea')).toHaveValue(/10:00 🦁/);
  });

  test('Case 19：管理者點擊已指派時段「取消指派」→ 退回未認領並可重新指派其他教練', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const tempCoach = {
      userId: 'TEMP_COACH_1733300000000_E2E2',
      displayName: '臨時教練B',
      avatarEmoji: '🦊',
      role: 'trainer',
      isTemp: true
    };
    const trainersState = [Object.assign({}, MOCK_TRAINER, { isTemp: false }), tempCoach];
    const slotsState = {
      '2026-12-10_10': {
        scheduleId: 'SC_T19_A',
        date: '2026-12-10',
        hour: 10,
        status: 'BOOKED',
        trainerId: tempCoach.userId,
        trainerName: tempCoach.displayName,
        trainerTag: tempCoach.avatarEmoji,
        deductedTxId: ''
      }
    };
    let unassignCalled = false;

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({
            currentUser: MOCK_ADMIN_STUDENT,
            trainers: trainersState,
            slots: JSON.parse(JSON.stringify(slotsState))
          })))
        });
        return;
      }
      if (req.action === 'apiAdminUnassignSlot' || req.action === 'adminUnassignSlot') {
        unassignCalled = true;
        const reopened = {
          scheduleId: 'SC_T19_A',
          date: '2026-12-10',
          hour: 10,
          status: 'OPEN',
          trainerId: '',
          trainerName: '',
          trainerTag: '',
          deductedTxId: ''
        };
        slotsState['2026-12-10_10'] = reopened;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            updatedSlots: [reopened],
            affectedMonths: ['2026-12'],
            serverTimestamp: Date.now()
          }))
        });
        return;
      }
      if (req.action === 'apiAdminAssignSlot' || req.action === 'adminAssignSlot') {
        const picked = trainersState.find(t => t.userId === req.targetCoachId);
        const reassigned = {
          scheduleId: 'SC_T19_A',
          date: '2026-12-10',
          hour: 10,
          status: 'BOOKED',
          trainerId: picked.userId,
          trainerName: picked.displayName,
          trainerTag: picked.avatarEmoji || picked.displayName,
          deductedTxId: ''
        };
        slotsState['2026-12-10_10'] = reassigned;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            updatedSlots: [reassigned],
            affectedMonths: ['2026-12'],
            serverTimestamp: Date.now()
          }))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    page.on('dialog', async dialog => {
      await dialog.accept();
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await page.click('#tabOverview');

    const slotEl = page.locator('#viewOverview [data-slot-key="2026-12-10_10"]');
    await expect(slotEl).toHaveClass(/booked/);
    await expect(slotEl).toContainText('🦊');

    // 點擊已指派時段 -> 開啟管理抽屜 -> 點擊取消指派（觸發 confirm 二次確認）
    await slotEl.click();
    await expect(page.locator('#coachModalBg')).toBeVisible();
    await page.click('#btnAdminUnassignSlot');

    await expect(page.locator('#coachModalBg')).toBeHidden();
    expect(unassignCalled).toBe(true);
    await expect(slotEl).toHaveClass(/open/);
    await expect(slotEl).toContainText('待認領');

    // 可立即重新指派真實教練
    await page.locator('.btn-slot-assign[data-assign-key="2026-12-10_10"]').click();
    await expect(page.locator('#adminAssignModalBg')).toBeVisible();
    await page.selectOption('#adminAssignCoachSelect', MOCK_TRAINER.userId);
    await page.click('#btnConfirmAdminAssign');

    await expect(page.locator('#adminAssignModalBg')).toBeHidden();
    await expect(slotEl).toHaveClass(/booked/);
    await expect(slotEl).toContainText('🧚‍♀️');
  });

  test('Case 20：管理者按月綁定臨時教練（帶入 monthStr、衝堂阻擋、保留虛擬教練與無殘留自動移除）', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const tempCoachBase = {
      userId: 'TEMP_COACH_1733300000000_E2E3',
      displayName: '待轉正阿強',
      emoji: '🦁',
      avatarEmoji: '🦁',
      role: 'trainer',
      isTemp: true
    };
    let decBound = false;
    let janBound = false;
    let decAttempt = 0;
    const getTempReqs = [];
    const bindReqs = [];

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        const reqYm = req.monthStr || '2026-12';
        const isJan = reqYm === '2027-01';
        const isBound = isJan ? janBound : decBound;
        const slotDate = isJan ? '2027-01-12' : '2026-12-10';
        const slot = isBound
          ? {
            scheduleId: isJan ? 'SC_T20_JAN' : 'SC_T20_DEC',
            date: slotDate,
            hour: 10,
            status: 'BOOKED',
            trainerId: MOCK_TRAINER.userId,
            trainerName: MOCK_TRAINER.displayName,
            trainerTag: MOCK_TRAINER.avatarEmoji,
            deductedTxId: ''
          }
          : {
            scheduleId: isJan ? 'SC_T20_JAN' : 'SC_T20_DEC',
            date: slotDate,
            hour: 10,
            status: 'BOOKED',
            trainerId: tempCoachBase.userId,
            trainerName: tempCoachBase.displayName,
            trainerTag: tempCoachBase.avatarEmoji,
            deductedTxId: ''
          };
        const trainers = janBound
          ? [Object.assign({}, MOCK_TRAINER, { isTemp: false })]
          : [Object.assign({}, MOCK_TRAINER, { isTemp: false }), tempCoachBase];

        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({
            currentUser: MOCK_ADMIN_STUDENT,
            monthStr: reqYm,
            trainers: trainers,
            slots: { [`${slotDate}_10`]: slot }
          })))
        });
        return;
      }
      if (req.action === 'apiGetTempCoaches' || req.action === 'getTempCoaches') {
        getTempReqs.push(req);
        const reqYm = req.monthStr || '2026-12';
        const decLeft = decBound ? 0 : 2;
        const janLeft = janBound ? 0 : 1;
        const totalLeft = decLeft + janLeft;
        const monthLeft = reqYm === '2027-01' ? janLeft : decLeft;
        const tempList = janBound
          ? []
          : [Object.assign({}, tempCoachBase, { bookedCount: totalLeft, monthBookedCount: monthLeft })];
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            groupId: MOCK_GROUP_ID,
            monthStr: reqYm,
            tempCoaches: tempList,
            realCoaches: [{ userId: MOCK_TRAINER.userId, displayName: MOCK_TRAINER.displayName, avatarEmoji: MOCK_TRAINER.avatarEmoji }]
          }))
        });
        return;
      }
      if (req.action === 'apiBindTempCoach' || req.action === 'bindTempCoach') {
        bindReqs.push(req);
        if (req.monthStr === '2026-12') {
          decAttempt++;
          if (decAttempt === 1) {
            await route.fulfill({
              status: 200,
              contentType: 'application/json; charset=utf-8',
              body: JSON.stringify({
                ok: false,
                errorCode: 'BIND_CONFLICT',
                conflictTarget: 'trainer',
                message: '目標教練在 2026-12 有 1 個今天或未來時段衝堂，已中斷轉移',
                conflicts: [
                  { groupId: MOCK_GROUP_ID_2, groupName: MOCK_GROUP_NAME_2, date: '2026-12-10', hour: 10, myRole: 'trainer' }
                ]
              })
            });
            return;
          }
          decBound = true;
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(wrapApiSuccess({
              ok: true,
              monthStr: '2026-12',
              transferredCount: 2,
              remainingCount: 1,
              deletedTempCoach: false,
              tempCoachId: tempCoachBase.userId,
              realCoachId: MOCK_TRAINER.userId,
              affectedMonths: ['2026-11', '2026-12', '2027-01'],
              trainers: [Object.assign({}, MOCK_TRAINER, { isTemp: false }), tempCoachBase]
            }))
          });
          return;
        }
        janBound = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            monthStr: '2027-01',
            transferredCount: 1,
            remainingCount: 0,
            deletedTempCoach: true,
            tempCoachId: tempCoachBase.userId,
            realCoachId: MOCK_TRAINER.userId,
            affectedMonths: ['2026-12', '2027-01', '2027-02'],
            trainers: [Object.assign({}, MOCK_TRAINER, { isTemp: false })]
          }))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    page.on('dialog', async dialog => {
      await dialog.accept();
    });

    await page.goto('/index.html');
    await expect(page.locator('#loading')).toBeHidden();
    await page.click('#tabOverview');
    await expect(page.locator('#viewOverview [data-slot-key="2026-12-10_10"]')).toContainText('🦁');

    // 1. 於 2026-12 開啟臨時教練管理：確認帶入 monthStr、顯示「目前轉移月份：2026-12」與「本月 2 堂（全期剩餘 3 堂）」
    await page.click('#btnTempCoaches');
    await expect(page.locator('#tempCoachModalBg')).toBeVisible();
    expect(getTempReqs[0].monthStr).toBe('2026-12');
    await expect(page.locator('#tempCoachMonthBanner')).toContainText('目前轉移月份：2026-12');
    await expect(page.locator('#tempCoachList')).toContainText('待轉正阿強');
    await expect(page.locator('#tempCoachList')).toContainText('本月 2 堂（全期剩餘 3 堂）');

    await page.click(`.btn-temp-bind[data-bind-id="${tempCoachBase.userId}"]`);
    await expect(page.locator('#tempCoachBindBox')).toBeVisible();
    await page.selectOption('#bindRealCoachSelect', MOCK_TRAINER.userId);

    // 2. 第一次嘗試（2026-12 衝堂）：帶入 monthStr='2026-12'，顯示衝堂時段，臨時教練仍在列表
    await page.click('#btnConfirmBindTempCoach');
    expect(bindReqs[0].monthStr).toBe('2026-12');
    await expect(page.locator('#bindConflictBox')).toBeVisible();
    await expect(page.locator('#bindConflictBox')).toContainText('12/10 10:00');
    await expect(page.locator('#bindConflictBox')).toContainText(MOCK_GROUP_NAME_2);
    await expect(page.locator('#tempCoachList')).toContainText('待轉正阿強');

    // 3. 第二次嘗試（2026-12 成功，deletedTempCoach=false）：保留臨時教練、更新為本月 0 堂（全期剩餘 1 堂）、顯示保留提示並刷新月曆
    await page.click('#btnConfirmBindTempCoach');
    expect(bindReqs[1].monthStr).toBe('2026-12');
    await expect(page.locator('#tempCoachBindBox')).toBeHidden();
    await expect(page.locator('#tempCoachList')).toContainText('待轉正阿強');
    await expect(page.locator('#tempCoachList')).toContainText('本月 0 堂（全期剩餘 1 堂）');
    await expect(page.locator('#toastEl')).toContainText('已轉移 2026-12 共 2 堂（尚有 1 堂在其他月份，保留臨時教練帳號）');

    await page.click('#btnCloseTempCoachModal');
    await expect(page.locator('#viewOverview [data-slot-key="2026-12-10_10"]')).toContainText('🧚‍♀️');
    await expect(page.locator('#viewOverview [data-slot-key="2026-12-10_10"]')).not.toContainText('臨時');

    // 4. 切換至 2027-01 再次綁定（deletedTempCoach=true）：帶入 monthStr='2027-01'，轉空後自列表移除並顯示自動移除提示
    await page.click('#btnNextMonth');
    await expect(page.locator('#monthLabel')).toContainText('2027 年 1 月');
    await expect(page.locator('#viewOverview [data-slot-key="2027-01-12_10"]')).toContainText('🦁');

    await page.click('#btnTempCoaches');
    await expect(page.locator('#tempCoachModalBg')).toBeVisible();
    expect(getTempReqs[getTempReqs.length - 1].monthStr).toBe('2027-01');
    await expect(page.locator('#tempCoachMonthBanner')).toContainText('目前轉移月份：2027-01');
    await expect(page.locator('#tempCoachList')).toContainText('本月 1 堂（全期剩餘 1 堂）');

    await page.click(`.btn-temp-bind[data-bind-id="${tempCoachBase.userId}"]`);
    await page.selectOption('#bindRealCoachSelect', MOCK_TRAINER.userId);
    await page.click('#btnConfirmBindTempCoach');

    expect(bindReqs[2].monthStr).toBe('2027-01');
    await expect(page.locator('#tempCoachBindBox')).toBeHidden();
    await expect(page.locator('#tempCoachList')).toContainText('目前尚未建立任何臨時教練');
    await expect(page.locator('#toastEl')).toContainText('已轉移 2027-01 共 1 堂，無剩餘課表已自動移除');

    await page.click('#btnCloseTempCoachModal');
    await expect(page.locator('#viewOverview [data-slot-key="2027-01-12_10"]')).toContainText('🧚‍♀️');
    await expect(page.locator('#viewOverview [data-slot-key="2027-01-12_10"]')).not.toContainText('臨時');
  });

  test('Case 21：?perf=1 後端自測權限隔離、7 批自動全跑、僅測最新批次與首屏統計零污染', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const MOCK_TEST_ADMIN = {
      userId: 'U_MOCK_TEST_SYSADMIN',
      displayName: '測試群系統管理員',
      role: 'student',
      avatarEmoji: '',
      isAdmin: true,
      isGroupAdmin: true,
      capabilities: buildCapabilities('student', true, true, true)
    };

    let activeUser = MOCK_TRAINER;
    const batchReqs = [];
    const bootPerf = {
      coldStart: false,
      serverTotalMs: 42,
      authMs: 8,
      sheetReads: [],
      cacheHits: { liff_tok: 'HIT', users: 'HIT', ugrps: 'HIT', cal_month: 'HIT', busy: 'HIT' }
    };

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        const body = wrapApiSuccess(createBaseMonthData({ currentUser: activeUser }));
        if (req.perf === true) body._perf = bootPerf;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(body)
        });
        return;
      }
      if (req.action === 'apiRunSelfTestsBatch' || req.action === 'runSelfTestsBatch') {
        batchReqs.push(req);
        const start = Number(req.start);
        const end = Number(req.end);
        const items = [];
        for (let id = start; id <= end; id++) {
          items.push({ id, name: `模擬測試題_${id}`, ok: true, error: '', durationMs: id * 10 });
        }
        // 刻意夾帶干擾 _perf，驗證前端 skipPerfTrack 不會污染首屏統計
        const body = wrapApiSuccess({
          ok: true,
          partial: false,
          stoppedBeforeId: null,
          preCleanupMs: 12,
          postCleanupMs: 18,
          passed: items.length,
          failed: 0,
          total: items.length,
          start,
          end,
          elapsedMs: 120,
          results: items
        });
        body._perf = { coldStart: true, serverTotalMs: 9999, authMs: 999, sheetReads: [{ sheet: 'Schedules', rows: 999, ms: 888 }], cacheHits: { cal_month: 'MISS' } };
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(body)
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    // 1. 非測試群組系統管理員（canUseTestTools: false）：開啟 ?perf=1 面板不可見後端自測區塊
    await page.goto('/index.html?perf=1');
    await expect(page.locator('#loading')).toBeHidden();
    await page.click('#perfFab');
    await expect(page.locator('#perfModalBg')).toBeVisible();
    await expect(page.locator('#perfSelfTestSection')).toBeHidden();

    // 2. 測試群組系統管理員（canUseTestTools: true）：可見後端自測區塊並可一鍵分批全跑
    activeUser = MOCK_TEST_ADMIN;
    await page.goto('/index.html?perf=1');
    await expect(page.locator('#loading')).toBeHidden();
    await page.click('#perfFab');
    await expect(page.locator('#perfSelfTestSection')).toBeVisible();

    await page.click('#btnRunAllSelfTests');
    await expect(page.locator('#perfSelfTestStatus')).toContainText('全部通過：37/37', { timeout: 5000 });

    // 驗證依序呼叫 7 批且都不帶 perf: true
    expect(batchReqs.map(r => [r.start, r.end])).toEqual([
      [1, 7],
      [8, 12],
      [13, 17],
      [18, 24],
      [25, 31],
      [32, 35],
      [36, 37]
    ]);
    batchReqs.forEach(r => expect(r.perf).toBeUndefined());

    // 驗證首屏效能統計完全不受自測污染，且報告含 preCleanupMs / postCleanupMs
    await expect(page.locator('#perfSheetReads')).toContainText('0 次試算表讀取');
    const mdReport = await page.locator('#perfReportTextarea').inputValue();
    expect(mdReport).toContain('serverTotalMs：42 ms');
    expect(mdReport).toContain('#### Backend Self-Tests');
    expect(mdReport).toContain('通過題數：37/37');
    expect(mdReport).toContain('preCleanupMs=12 ms, postCleanupMs=18 ms');
    expect(mdReport).toContain('最慢前 3 項：Test 37');
    expect(mdReport).not.toContain('9999');
    // 隱私邊界驗證
    expect(mdReport).not.toContain(MOCK_GROUP_ID);
    expect(mdReport).not.toContain(MOCK_GROUP_NAME);
    expect(mdReport).not.toContain(MOCK_TEST_ADMIN.userId);
    expect(mdReport).not.toContain(MOCK_TEST_ADMIN.displayName);
    expect(mdReport).not.toContain('MOCK_ID_TOKEN_E2E');

    // 3. 點擊「僅測最新批次 (32～37)」依序發送 Batch 6 與 Batch 7
    batchReqs.length = 0;
    await page.click('#btnRunLatestSelfTests');
    await expect(page.locator('#perfSelfTestStatus')).toContainText('全部通過：6/6', { timeout: 5000 });
    expect(batchReqs.map(r => [r.start, r.end])).toEqual([
      [32, 35],
      [36, 37]
    ]);
  });

  test('Case 22：?perf=1 分批自測異常策略 — partial 軟時限中止、單批錯誤繼續下一批；FORBIDDEN (authDebug) 與 TEST_BUSY 立即中斷', async ({ page }) => {
    await setupMockLiffAndConfig(page);

    const MOCK_TEST_ADMIN = {
      userId: 'U_MOCK_TEST_SYSADMIN_22',
      displayName: '測試管理員22',
      role: 'student',
      avatarEmoji: '',
      isAdmin: true,
      isGroupAdmin: true,
      capabilities: buildCapabilities('student', true, true, true)
    };

    let mode = 'partial_error';
    const calledBatches = [];

    await page.route(MOCK_API_URL, async route => {
      const req = JSON.parse(route.request().postData() || '{}');
      if (req.action === 'apiGetMonthData' || req.action === 'getMonthData') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess(createBaseMonthData({ currentUser: MOCK_TEST_ADMIN })))
        });
        return;
      }
      if (req.action === 'apiRunSelfTestsBatch' || req.action === 'runSelfTestsBatch') {
        calledBatches.push([req.start, req.end]);
        if (mode === 'busy') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              ok: false,
              errorCode: 'TEST_BUSY',
              message: '後端自測正在執行中，請稍候再試'
            })
          });
          return;
        }
        if (mode === 'forbidden') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              ok: false,
              errorCode: 'FORBIDDEN',
              message: '僅限系統管理員於測試群組執行後端自測',
              authDebug: {
                isSysAdmin: false,
                isTestGrp: true,
                hasActiveMember: true,
                role: 'student'
              }
            })
          });
          return;
        }
        // Scenario A: Batch 1 觸發 softTimeout partial 中止，Batch 2 HTTP 500 異常，Batch 5 含 1 題失敗，其餘通過
        if (req.start === 1) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(wrapApiSuccess({
              ok: false,
              partial: true,
              stoppedBeforeId: 4,
              preCleanupMs: 420,
              postCleanupMs: 380,
              passed: 3,
              failed: 0,
              total: 3,
              start: 1,
              end: 7,
              elapsedMs: 45120,
              results: [
                { id: 1, name: '開放時段', ok: true, error: '', durationMs: 12000 },
                { id: 2, name: '搶課防超賣', ok: true, error: '', durationMs: 15000 },
                { id: 3, name: '一鍵復原', ok: true, error: '', durationMs: 17000 }
              ]
            }))
          });
          return;
        }
        if (req.start === 8) {
          await route.fulfill({ status: 500, contentType: 'text/plain', body: 'Server Error' });
          return;
        }
        if (req.start === 25) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(wrapApiSuccess({
              ok: false,
              partial: false,
              stoppedBeforeId: null,
              preCleanupMs: 50,
              postCleanupMs: 60,
              passed: 1,
              failed: 1,
              total: 2,
              start: 25,
              end: 31,
              elapsedMs: 80,
              results: [
                { id: 25, name: '跨群測試', ok: true, error: '', durationMs: 30 },
                { id: 26, name: '撞課驗證', ok: false, error: '模擬斷言失敗', durationMs: 50 }
              ]
            }))
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(wrapApiSuccess({
            ok: true,
            partial: false,
            stoppedBeforeId: null,
            preCleanupMs: 15,
            postCleanupMs: 20,
            passed: 1,
            failed: 0,
            total: 1,
            start: req.start,
            end: req.end,
            elapsedMs: 40,
            results: [{ id: req.start, name: `批次起始_${req.start}`, ok: true, error: '', durationMs: 40 }]
          }))
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(wrapApiSuccess({ ok: true }))
      });
    });

    await page.goto('/index.html?perf=1');
    await expect(page.locator('#loading')).toBeHidden();
    await page.click('#perfFab');

    // Scenario A：Batch 1 partial 軟時限中止 + Batch 2 HTTP 500 -> 皆記錄並繼續跑完其餘批次
    await page.click('#btnRunAllSelfTests');
    await expect(page.locator('#perfSelfTestStatus')).toContainText('1 題失敗，2 批異常', { timeout: 5000 });
    expect(calledBatches).toEqual([[1, 7], [8, 12], [13, 17], [18, 24], [25, 31], [32, 35], [36, 37]]);
    const mdPartial = await page.locator('#perfReportTextarea').inputValue();
    expect(mdPartial).toContain('軟時限中止於 Test 4');
    expect(mdPartial).toContain('preCleanupMs=420 ms, postCleanupMs=380 ms');
    expect(mdPartial).toContain('已完成題目耗時：Test 1 (PASS, 12000 ms)、Test 2 (PASS, 15000 ms)、Test 3 (PASS, 17000 ms)');
    expect(mdPartial).toContain('ERROR');
    expect(mdPartial).toContain('Test 26 (撞課驗證): 模擬斷言失敗');

    // Scenario B：FORBIDDEN 回傳脫敏 authDebug -> 立即中斷並將 authDebug 寫入報告且不含個資
    mode = 'forbidden';
    calledBatches.length = 0;
    await page.click('#btnRunAllSelfTests');
    await expect(page.locator('#perfSelfTestStatus')).toContainText('已中斷：僅限系統管理員於測試群組執行後端自測', { timeout: 5000 });
    expect(calledBatches).toEqual([[1, 7]]);
    const mdForbidden = await page.locator('#perfReportTextarea').inputValue();
    expect(mdForbidden).toContain('[authDebug: isSysAdmin=false, isTestGrp=true, hasActiveMember=true, role=student]');
    expect(mdForbidden).not.toContain(MOCK_TEST_ADMIN.userId);
    expect(mdForbidden).not.toContain(MOCK_GROUP_ID);

    // Scenario C：Batch 1 回傳 TEST_BUSY -> 立即中斷不送後續批次
    mode = 'busy';
    calledBatches.length = 0;
    await page.click('#btnRunAllSelfTests');
    await expect(page.locator('#perfSelfTestStatus')).toContainText('已中斷：後端自測正在執行中', { timeout: 5000 });
    expect(calledBatches).toEqual([[1, 7]]);
    await expect(page.locator('#toastEl')).toContainText('後端自測正在執行中');
  });
});
