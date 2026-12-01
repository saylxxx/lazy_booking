const { test, expect } = require('@playwright/test');

const MOCK_API_URL = 'http://127.0.0.1:4173/__mock_gas_api__';
const MOCK_GROUP_ID = 'MOCK_GROUP_E2E';

function buildCapabilities(role, isAdmin, isTestGroup = false) {
  return {
    canManageSchedule: role === 'student',
    canBookSlots: role === 'trainer',
    canSetEmoji: role === 'trainer',
    canExportSchedule: Boolean(role),
    canManageLedger: role === 'student',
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
  capabilities: buildCapabilities('trainer', false, false)
};

const MOCK_REGULAR_STUDENT = {
  userId: 'U_MOCK_STU_REGULAR',
  displayName: '一般學生',
  role: 'student',
  avatarEmoji: '',
  isAdmin: false,
  capabilities: buildCapabilities('student', false, false)
};

const MOCK_ADMIN_STUDENT = {
  userId: 'U_MOCK_STU_ADMIN',
  displayName: '管理員學生',
  role: 'student',
  avatarEmoji: '',
  isAdmin: true,
  capabilities: buildCapabilities('student', true, false)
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
  return {
    activeGroupId: MOCK_GROUP_ID,
    groups: [
      {
        groupId: MOCK_GROUP_ID,
        groupName: '測試訓練群組',
        role: currentUser.role,
        emoji: currentUser.avatarEmoji || '',
        displayName: currentUser.displayName
      }
    ],
    currentUser: currentUser,
    user: Object.assign({}, currentUser),
    hasStudent: true,
    trainers: [MOCK_TRAINER],
    config: {
      startHour: 9,
      endHour: 22,
      defaultWeeklyMax: 5,
      dailyMax: 2
    },
    monthStr: monthStr,
    monthDates: buildMonthDates(y, m),
    weeklyLimits: {},
    slots: overrides.slots || {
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
    activeGroupId: MOCK_GROUP_ID,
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

    // 右上角視角預覽按鈕、學生控制列、底部儲存列、設定與匯入按鈕皆不可見
    await expect(page.locator('#btnRolePreview')).toBeHidden();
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
          // 時段 A 延遲 800ms 後回傳 SLOT_CONFLICT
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
          // 時段 B 延遲 300ms 後成功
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

    // 連續快速點擊時段 A 與時段 B
    await slotA.click();
    await slotB.click();

    await expect(slotA).toHaveClass(/booked/);
    await expect(slotB).toHaveClass(/booked/);

    // B 先於 300ms 成功並解除 syncing
    await expect(slotB).not.toHaveClass(/is-syncing/, { timeout: 2500 });
    await expect(slotB).toHaveClass(/booked/);

    // A 於 800ms 收到 SLOT_CONFLICT 後：僅回滾 A 並顯示錯誤 Toast，B 必須保持已預約狀態
    await expect(slotA).toHaveClass(/open/, { timeout: 3500 });
    await expect(slotA).not.toHaveClass(/booked/);
    await expect(page.locator('#toastEl')).toHaveClass(/show/);
    await expect(page.locator('#toastEl')).toContainText('此時段剛剛已被預約');

    // 最終確認：即使背景靜默刷新結束後，B 仍維持已預約成功狀態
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

    // 初始載入完成後，絕不可呼叫 apiGetExportText
    expect(calledActions).toContain('apiGetMonthData');
    expect(calledActions).not.toContain('apiGetExportText');
    expect(calledActions).not.toContain('getExportText');

    // 點擊「匯出文字」按鈕後才即時觸發 apiGetExportText
    await page.locator('#trainerControls button[onclick="openExportModal()"]').click();
    await expect(page.locator('#exportModalBg')).toBeVisible();
    await expect(page.locator('#exportTextarea')).toHaveValue(mockExportWithOpen);
    await expect(page.locator('#btnCopyExport')).toBeEnabled();
    expect(calledActions).toContain('apiGetExportText');

    // 切換「僅已排定課程」分頁能正確切換顯示文字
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

    // 一般學生應可看到排課管理功能
    await expect(page.locator('#studentControls')).toBeVisible();
    await expect(page.locator('#studentBottomBar')).toBeVisible();
    await expect(page.locator('#studentControls button[onclick="openSettingsModal()"]')).toBeVisible();
    await expect(page.locator('#studentControls button[onclick="openImportModal()"]')).toBeVisible();
    await expect(page.locator('#studentControls button[onclick="openExportModal()"]')).toBeVisible();

    // 一般非 Admin 學生嚴禁看到右上角「教練視角預覽」切換按鈕
    await expect(page.locator('#btnRolePreview')).toBeHidden();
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

    // Admin 學生應顯示右上角「教練視角預覽」按鈕
    const previewBtn = page.locator('#btnRolePreview');
    await expect(previewBtn).toBeVisible();
    await expect(previewBtn).toContainText('教練視角');
    await expect(page.locator('#studentControls')).toBeVisible();

    // 點擊切換至教練預覽模式
    await previewBtn.click();
    await expect(page.locator('#roleBadge')).toContainText('教練預覽｜管理員學生');
    await expect(previewBtn).toContainText('回學生編輯');
    await expect(page.locator('#studentControls')).toBeHidden();
    await expect(page.locator('#trainerControls')).toBeVisible();

    // 再次點擊切回學生編輯模式
    await previewBtn.click();
    await expect(page.locator('#roleBadge')).toContainText('學生｜管理員學生');
    await expect(previewBtn).toContainText('教練視角');
    await expect(page.locator('#studentControls')).toBeVisible();
  });
});
