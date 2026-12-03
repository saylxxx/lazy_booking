// ==========================================
// 9. Flex Message 安全文字處理、群組登記／入口與群組選擇器卡片
// ==========================================
function safeFlexText(value, fallback) {
  const s = String(value === undefined || value === null ? '' : value).trim();
  return s || (fallback || '-');
}

function formatRoleBadgeText(role, isGroupAdmin) {
  let label = '⏳ 待指派';
  if (role === 'student') label = '🎓 學生';
  else if (role === 'trainer') label = '🏋️ 教練';
  if (isGroupAdmin) label += '・👑 群管';
  return label;
}

function buildUnregisteredGroupCard(groupId) {
  const groupName = getGroupDisplayName(groupId, false);
  return {
    type: 'flex',
    altText: '尚未登記此群組',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E293B',
        paddingAll: '14px',
        contents: [
          { type: 'text', text: '📝 尚未登記此群組', weight: 'bold', color: '#FFFFFF', size: 'md' },
          { type: 'text', text: safeFlexText('📍 ' + groupName, '📍 訓練群組'), size: 'xs', color: '#CBD5E1', margin: 'xs', wrap: true }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: '本群組尚未啟用課程小幫手。請由首位成員點擊下方「📝 登記此群組」，登記者將自動成為群組管理員，並可於月曆「👥 成員」頁面統一指派學生與教練身分。',
            size: 'xs',
            color: '#475569',
            wrap: true
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0F766E',
            height: 'sm',
            action: {
              type: 'postback',
              label: '📝 登記此群組',
              data: 'action=register_group'
            }
          }
        ]
      }
    }
  };
}

function buildGroupRegisteredCard(groupId, groupName, ownerName) {
  const displayGroupName = safeFlexText(groupName || getGroupDisplayName(groupId, false), '訓練群組');
  const safeOwner = safeFlexText(ownerName, '您');
  const membersUrl = buildLiffCalendarUrl(groupId, 'members')
    || (getWebAppExecUrl() ? `${getWebAppExecUrl()}?groupId=${encodeURIComponent(groupId || '')}` : 'https://liff.line.me/');
  const oaUrl = buildOaMessageUrl('選單') || 'https://line.me/R/oaMessage/@line/?%E9%81%B8%E5%96%AE';

  return {
    type: 'flex',
    altText: `已完成群組登記：${displayGroupName}`,
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F766E',
        paddingAll: '14px',
        contents: [
          { type: 'text', text: '✅ 群組登記完成', weight: 'bold', color: '#FFFFFF', size: 'md' },
          { type: 'text', text: safeFlexText('📍 ' + displayGroupName, '📍 訓練群組'), size: 'xs', color: '#CCFBF1', margin: 'xs', wrap: true }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: `👑 ${safeOwner} 已成為首位群組管理員！請開啟 LIFF「👥 成員管理」幫自己與成員分配學生／教練身分。`,
            size: 'xs',
            color: '#334155',
            wrap: true
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0369A1',
            height: 'sm',
            action: {
              type: 'uri',
              label: '👥 開啟 LIFF 指派成員身分',
              uri: membersUrl
            }
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'uri',
              label: '💬 前往私訊操作',
              uri: oaUrl
            }
          }
        ]
      }
    }
  };
}

function buildGroupPortalCard(groupId) {
  const groupName = safeFlexText(getGroupDisplayName(groupId, false), '訓練群組');
  const liffUrl = buildLiffCalendarUrl(groupId)
    || (getWebAppExecUrl() ? `${getWebAppExecUrl()}?groupId=${encodeURIComponent(groupId || '')}` : 'https://liff.line.me/');
  const oaUrl = buildOaMessageUrl('選單') || 'https://line.me/R/oaMessage/@line/?%E9%81%B8%E5%96%AE';

  return {
    type: 'flex',
    altText: `課程排程與堂數小幫手｜${groupName}`,
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E293B',
        paddingAll: '14px',
        contents: [
          { type: 'text', text: safeFlexText('📍 ' + groupName, '📍 訓練群組'), weight: 'bold', color: '#FFFFFF', size: 'md', wrap: true },
          { type: 'text', text: '🏋️ 課程排程與堂數小幫手', size: 'xs', color: '#CBD5E1', margin: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: '請選擇下方功能（為避免群組洗版，扣課、查詢餘額與個人設定請使用一對一私訊；首次使用可先點「🙋 成員報到」建檔）：',
            size: 'xs',
            color: '#475569',
            wrap: true
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0369A1',
            height: 'sm',
            action: {
              type: 'uri',
              label: '📅 開啟月曆',
              uri: liffUrl
            }
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'uri',
              label: '💬 私訊操作',
              uri: oaUrl
            }
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'postback',
              label: '🙋 成員報到',
              data: 'action=member_checkin'
            }
          }
        ]
      }
    }
  };
}

function buildTestToolbarCard(groupId, currentRole, statusNote) {
  const roleLabel = currentRole === 'student' ? '目前身分：學生管理員' : (currentRole === 'trainer' ? '目前身分：真實教練' : '目前身分：待指派');
  const bodyText = statusNote || '可一鍵執行後端自動化沙盒測試，或快速切換帳號身分並自動清除快取。';
  const liffUrl = buildLiffCalendarUrl(groupId)
    || (getWebAppExecUrl() ? `${getWebAppExecUrl()}?groupId=${encodeURIComponent(groupId || '')}` : 'https://liff.line.me/');
  const perfLiffUrl = buildLiffCalendarUrl(groupId, '', { perf: '1' })
    || (getWebAppExecUrl()
      ? `${getWebAppExecUrl()}?${groupId ? `groupId=${encodeURIComponent(groupId)}&` : ''}perf=1`
      : 'https://liff.line.me/?perf=1');

  return {
    type: 'flex',
    altText: '測試群組專屬驗收工具列',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#312E81',
        paddingAll: '14px',
        contents: [
          { type: 'text', text: '🧪 開發測試工具列（僅測試群組生效）', weight: 'bold', color: '#FFFFFF', size: 'sm', wrap: true },
          { type: 'text', text: safeFlexText(roleLabel, '目前身分：未知'), size: 'xs', color: '#C7D2FE', margin: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '12px',
        contents: [
          {
            type: 'text',
            text: safeFlexText(bodyText, '測試工具列已就緒'),
            size: 'xs',
            color: '#475569',
            wrap: true
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0F766E',
            height: 'sm',
            action: {
              type: 'postback',
              label: '🚀 一鍵跑後端全測（31 項）',
              data: 'action=test_run_all'
            }
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'postback',
              label: '🔄 切換為真實教練（自動清快取）',
              data: 'action=test_switch_role&role=trainer'
            }
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'postback',
              label: '👑 還原為學生管理員（自動清快取）',
              data: 'action=test_switch_role&role=student'
            }
          },
          {
            type: 'button',
            style: 'primary',
            color: '#0369A1',
            height: 'sm',
            action: {
              type: 'uri',
              label: '📅 開啟排課月曆（LIFF）',
              uri: liffUrl
            }
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'uri',
              label: '⏱ 效能診斷 (?perf=1)',
              uri: perfLiffUrl
            }
          }
        ]
      }
    }
  };
}

function buildGroupSelectorCard(groups) {
  const list = Array.isArray(groups) ? groups.slice(0, 10) : [];
  const bodyContents = [];

  if (list.length === 0) {
    bodyContents.push({
      type: 'text',
      text: '目前沒有可用的訓練群組，請先在群組點擊「📝 登記此群組」或「🙋 成員報到」。',
      size: 'xs',
      color: '#64748B',
      wrap: true
    });
  } else {
    bodyContents.push({
      type: 'text',
      text: '偵測到您加入多個訓練群組，請選擇本次要操作的群組：',
      size: 'xs',
      color: '#475569',
      wrap: true
    });

    list.forEach(g => {
      const roleTag = formatRoleBadgeText(g.role, Boolean(g.isGroupAdmin));
      bodyContents.push({ type: 'separator', margin: 'md' });
      bodyContents.push({
        type: 'box',
        layout: 'horizontal',
        alignItems: 'center',
        spacing: 'sm',
        margin: 'md',
        contents: [
          {
            type: 'box',
            layout: 'vertical',
            flex: 3,
            spacing: 'xs',
            contents: [
              {
                type: 'text',
                text: safeFlexText(g.groupName, '訓練群組'),
                weight: 'bold',
                size: 'sm',
                color: '#0F172A',
                wrap: true
              },
              {
                type: 'text',
                text: safeFlexText(roleTag, '⏳ 待指派'),
                size: 'xs',
                color: '#64748B',
                wrap: true
              }
            ]
          },
          {
            type: 'button',
            style: 'primary',
            color: '#0F766E',
            height: 'sm',
            flex: 2,
            action: {
              type: 'postback',
              label: '➡️ 選擇',
              data: `action=switch_group&groupId=${encodeURIComponent(g.groupId)}`
            }
          }
        ]
      });
    });
  }

  return {
    type: 'flex',
    altText: '請選擇要操作的訓練群組',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E293B',
        paddingAll: '12px',
        contents: [
          { type: 'text', text: '🔀 選擇訓練群組', weight: 'bold', color: '#FFFFFF', size: 'md' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '12px',
        contents: bodyContents
      }
    }
  };
}

// ==========================================
// 多週橫向滑動輪播（Carousel）現況卡片
// ==========================================
function buildScheduleOverviewCarousel(groupId, userId) {
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  const limitStr = addDaysStr(todayStr, 45);

  const groupUsers = getActiveGroupUsers(groupId);
  const tagMap = {};
  groupUsers.forEach(u => {
    tagMap[u.userId] = u.avatarEmoji || u.displayName;
  });

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  const data = sheet ? sheet.getDataRange().getValues() : [];
  const byDate = {};

  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    const st = r[4];
    if (st !== 'OPEN' && st !== 'BOOKED') continue;
    const dStr = formatDateCell(r[2]);
    if (dStr < todayStr || dStr > limitStr) continue;

    if (!byDate[dStr]) byDate[dStr] = [];
    const tId = r[5] || '';
    const tTag = (tId && tagMap[tId]) ? tagMap[tId] : (r[6] || '');
    byDate[dStr].push({ hour: Number(r[3]), status: st, tag: tTag });
  }

  const activeDates = Object.keys(byDate).sort();
  const calUrl = buildLiffCalendarUrl(groupId);

  if (activeDates.length === 0) {
    return {
      type: 'flex',
      altText: '目前排課現況',
      contents: {
        type: 'bubble',
        body: {
          type: 'box',
          layout: 'vertical',
          spacing: 'sm',
          contents: [
            { type: 'text', text: '📋 目前排課現況', weight: 'bold', size: 'md' },
            { type: 'text', text: '近期尚無開放可排或已預約時段，請先進入「月曆」設定開放時段。', size: 'xs', color: '#64748B', wrap: true }
          ]
        },
        footer: {
          type: 'box',
          layout: 'horizontal',
          spacing: 'sm',
          contents: [
            calUrl
              ? { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', flex: 1, action: { type: 'uri', label: '📅 月曆', uri: calUrl } }
              : { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', flex: 1, action: { type: 'postback', label: '📅 月曆', data: 'action=open_calendar' } },
            { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '🏠 主選單', data: 'action=panel_hub' } }
          ]
        }
      }
    };
  }

  const weekGroups = [];
  let curGroup = null;
  activeDates.forEach(dStr => {
    const sun = getSundayStr(parseYmd(dStr));
    if (!curGroup || curGroup.weekStart !== sun) {
      curGroup = { weekStart: sun, dates: [] };
      weekGroups.push(curGroup);
    }
    curGroup.dates.push(dStr);
  });

  const bubbles = weekGroups.slice(0, 10).map(wg => {
    const weekEnd = addDaysStr(wg.weekStart, 6);
    const bodyItems = [];

    wg.dates.forEach((dStr, idx) => {
      if (idx > 0) bodyItems.push({ type: 'separator', margin: 'sm' });
      const items = byDate[dStr].sort((a, b) => a.hour - b.hour);
      const slotText = safeFlexText(
        items.map(it => it.status === 'BOOKED' ? `${padHour(it.hour)} ${safeFlexText(it.tag, '已排')}` : `${padHour(it.hour)} 🟢`).join('｜'),
        '-'
      );

      bodyItems.push({
        type: 'text',
        text: safeFlexText(formatShortDate(dStr), '-'),
        weight: 'bold',
        size: 'xs',
        color: '#0F172A',
        margin: idx === 0 ? 'none' : 'sm'
      });
      bodyItems.push({
        type: 'text',
        text: slotText,
        size: 'xs',
        color: items.some(x => x.status === 'OPEN') ? '#0F766E' : '#1E40AF',
        weight: 'bold',
        wrap: true
      });
    });

    const mStr = wg.dates[0].slice(0, 7);

    return {
      type: 'bubble',
      size: 'kilo',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0369A1',
        paddingAll: '10px',
        contents: [
          { type: 'text', text: safeFlexText(`📋 ${formatShortDate(wg.weekStart)}～${formatShortDate(weekEnd)}`, '📋 排課現況'), weight: 'bold', color: '#FFFFFF', size: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '10px',
        contents: bodyItems
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '8px',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'xs',
            contents: [
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '📤 含空檔', data: `action=export_week_text&month=${mStr}&open=1` } },
              { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '📤 僅已排', data: `action=export_week_text&month=${mStr}&open=0` } }
            ]
          },
          calUrl
            ? { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', action: { type: 'uri', label: '📅 開啟月曆', uri: calUrl } }
            : { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', action: { type: 'postback', label: '📅 開啟月曆', data: 'action=open_calendar' } }
        ]
      }
    };
  });

  if (bubbles.length === 1) {
    return { type: 'flex', altText: '目前排課現況', contents: bubbles[0] };
  }
  return {
    type: 'flex',
    altText: '目前排課現況（左右滑動查看各週）',
    contents: { type: 'carousel', contents: bubbles }
  };
}

function pushCompactTextToGroup(groupId, text) {
  pushMessages(groupId, [{ type: 'text', text: safeFlexText(text, '通知') }]);
}

// ==========================================
// 11. Flex Message 1 對 1 管理面板（依 capabilities 動態渲染）
// ==========================================
function getTodayPendingSchedules(groupId) {
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SCHEDULES);
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  const groupUsers = getActiveGroupUsers(groupId);
  const tagMap = {};
  groupUsers.forEach(u => { tagMap[u.userId] = u.avatarEmoji || u.displayName; });

  const list = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (r[1] !== groupId) continue;
    if (formatDateCell(r[2]) !== todayStr) continue;
    if (r[4] !== 'BOOKED') continue;
    if (r[9]) continue;
    const tId = r[5] || '';
    list.push({
      scheduleId: r[0],
      hour: Number(r[3]),
      trainerTag: (tId && tagMap[tId]) ? tagMap[tId] : (r[6] || '')
    });
  }
  return list.sort((a, b) => a.hour - b.hour);
}

function buildHubCard(groupId, userId, status) {
  const user = getUser(groupId, userId) || { role: 'pending', isGroupAdmin: false };
  const role = user.role || 'pending';
  const isGroupAdmin = Boolean(user.isGroupAdmin);
  const caps = resolveUserCapabilities(role, isGroupAdmin, isSystemAdmin(userId), isTestGroup(groupId));
  const groupName = safeFlexText(getGroupDisplayName(groupId, false), '訓練群組');
  const roleLabel = formatRoleBadgeText(role, isGroupAdmin);
  const userGroups = getUserActiveGroups(userId);
  const hasMultiGroups = userGroups.length > 1;

  const headerContents = [
    { type: 'text', text: safeFlexText('📍 ' + groupName, '📍 訓練群組'), weight: 'bold', color: '#FFFFFF', size: 'md', wrap: true },
    { type: 'text', text: safeFlexText('身分：' + roleLabel, '身分：待指派'), size: 'xs', color: '#CBD5E1', margin: 'xs', wrap: true }
  ];
  if (status && status.text) {
    headerContents.push({ type: 'text', text: safeFlexText(status.text, '-'), size: 'xs', color: '#FDE68A', wrap: true, margin: 'xs' });
  }

  const liffCalUrl = buildLiffCalendarUrl(groupId);
  const liffMembersUrl = buildLiffCalendarUrl(groupId, 'members') || liffCalUrl;
  const footerRows = [];
  let bodyBox = null;

  if (role === 'pending') {
    if (!caps.canManageMembers) {
      bodyBox = {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: `⏳ 您已加入「${groupName}」，請等待群組管理員為您指派學生或教練身分。`,
            size: 'xs',
            color: '#475569',
            wrap: true
          }
        ]
      };
      if (hasMultiGroups) {
        footerRows.push({
          type: 'button',
          style: 'secondary',
          height: 'sm',
          action: { type: 'postback', label: '🔀 切換群組', data: 'action=select_group_prompt' }
        });
      } else {
        footerRows.push({
          type: 'button',
          style: 'secondary',
          height: 'sm',
          action: { type: 'postback', label: '🔄 重新確認身分', data: 'action=panel_hub' }
        });
      }
    } else {
      bodyBox = {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: '👑 您是群組管理員，目前尚未指派個人功能角色。請點擊下方「👥 成員管理」為自己與成員分配學生或教練身分。',
            size: 'xs',
            color: '#334155',
            wrap: true
          }
        ]
      };
      footerRows.push(
        liffMembersUrl
          ? { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', action: { type: 'uri', label: '👥 成員管理', uri: liffMembersUrl } }
          : { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', action: { type: 'postback', label: '👥 成員管理', data: 'action=open_calendar&view=members' } }
      );
      if (hasMultiGroups) {
        footerRows.push({
          type: 'button',
          style: 'secondary',
          height: 'sm',
          action: { type: 'postback', label: '🔀 切換群組', data: 'action=select_group_prompt' }
        });
      }
    }
  } else {
    // 學生帳務功能：今日下課扣課、堂數、增減
    if (caps.canManageLedger) {
      const todayPending = getTodayPendingSchedules(groupId);
      todayPending.slice(0, 2).forEach(slot => {
        footerRows.push({
          type: 'button',
          style: 'primary',
          color: '#D97706',
          height: 'sm',
          action: {
            type: 'postback',
            label: `✅ 今日 ${padHour(slot.hour)} 下課扣課`,
            data: `action=today_deduct_menu&sched_id=${encodeURIComponent(slot.scheduleId)}`
          }
        });
      });

      footerRows.push({
        type: 'box',
        layout: 'horizontal',
        spacing: 'sm',
        contents: [
          { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '📊 堂數', data: 'action=sub_status' } },
          { type: 'button', style: 'primary', color: '#1E293B', height: 'sm', flex: 1, action: { type: 'postback', label: '🔢 增減', data: 'action=sub_adjust' } }
        ]
      });
    }

    // 排課與月曆（學生與教練皆可用）
    if (caps.canExportSchedule) {
      const calendarBtn = liffCalUrl
        ? { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', flex: 1, action: { type: 'uri', label: '📅 月曆', uri: liffCalUrl } }
        : { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', flex: 1, action: { type: 'postback', label: '📅 月曆', data: 'action=open_calendar&view=calendar' } };

      footerRows.push({
        type: 'box',
        layout: 'horizontal',
        spacing: 'sm',
        contents: [
          { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '📋 排課', data: 'action=sub_schedule_overview' } },
          calendarBtn
        ]
      });
    }

    // 群組管理員／系統管理員：成員管理入口
    if (caps.canManageMembers) {
      footerRows.push(
        liffMembersUrl
          ? { type: 'button', style: 'primary', color: '#4F46E5', height: 'sm', action: { type: 'uri', label: '👥 成員管理', uri: liffMembersUrl } }
          : { type: 'button', style: 'primary', color: '#4F46E5', height: 'sm', action: { type: 'postback', label: '👥 成員管理', data: 'action=open_calendar&view=members' } }
      );
    }

    // 設定按鈕（僅對學生或教練顯示）
    if (caps.canManageLedger || caps.canExportSchedule) {
      footerRows.push({
        type: 'button',
        style: 'secondary',
        height: 'sm',
        action: { type: 'postback', label: '⚙️ 設定', data: 'action=sub_settings' }
      });
    }

    // 多群組使用者底部固定顯示切換群組
    if (hasMultiGroups) {
      footerRows.push({
        type: 'button',
        style: 'secondary',
        height: 'sm',
        action: { type: 'postback', label: '🔀 切換群組', data: 'action=select_group_prompt' }
      });
    }
  }

  const bubble = {
    type: 'bubble',
    header: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#1E293B',
      paddingAll: '12px',
      contents: headerContents
    },
    footer: {
      type: 'box',
      layout: 'vertical',
      spacing: 'sm',
      paddingAll: '12px',
      contents: footerRows
    }
  };
  if (bodyBox) {
    bubble.body = bodyBox;
  }

  return {
    type: 'flex',
    altText: `課程管理面板｜${groupName}`,
    contents: bubble
  };
}

// 今日下課專項選擇扣課卡片（完整列出所有非通用池專項，綁定 schedule_id 防重複）
function buildTodayDeductPickerCard(groupId, scheduleId, caps) {
  const effectiveCaps = caps || { canManageLedger: true, canExportSchedule: true };
  const courses = getActiveCourses(groupId).filter(c => !c.isPool);
  const balances = getBalances(groupId);
  const poolCourse = getPoolCourseName(groupId);
  const poolBal = poolCourse ? (balances[poolCourse] || 0) : 0;

  const schedParam = scheduleId ? `&sched_id=${encodeURIComponent(scheduleId)}` : '';

  const courseRows = courses.map((c, idx) => {
    const bal = balances[c.courseName] || 0;
    const isLow = bal <= c.lowThreshold;
    return {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: idx === 0 ? 'none' : 'md',
      contents: [
        { type: 'text', text: safeFlexText(c.courseName, '課程'), size: 'md', weight: 'bold', color: '#1E293B', flex: 3 },
        { type: 'text', text: `剩 ${bal} 堂`, size: 'sm', weight: 'bold', align: 'end', color: isLow ? '#DC2626' : '#475569', flex: 2 },
        {
          type: 'button',
          style: 'primary',
          color: '#D97706',
          height: 'sm',
          flex: 4,
          action: {
            type: 'postback',
            label: `✅ ${safeFlexText(c.courseName, '課程')} -1`.slice(0, 20),
            data: `action=delta&course=${encodeURIComponent(c.courseName)}&val=-1${schedParam}`
          }
        }
      ]
    };
  });

  if (courseRows.length === 0) {
    courseRows.push({ type: 'text', text: '目前尚無可扣課專項', size: 'xs', color: '#64748B' });
  }

  if (poolCourse) {
    courseRows.push({ type: 'separator', margin: 'md' });
    courseRows.push({
      type: 'text',
      text: `💡 ${safeFlexText(poolCourse, '未分配')}通用池目前剩餘：${poolBal} 堂`,
      size: 'xs',
      color: '#64748B',
      margin: 'sm'
    });
  }

  return {
    type: 'flex',
    altText: '請選擇今日上課專項進行扣課',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#D97706',
        paddingAll: '12px',
        contents: [
          { type: 'text', text: '✅ 選擇今日上課專項', weight: 'bold', color: '#FFFFFF', size: 'md' },
          { type: 'text', text: '點選實際上課項目扣 1 堂（已自動綁定防重複）：', size: 'xs', color: '#FEF3C7', wrap: true, margin: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '12px',
        contents: courseRows
      },
      footer: buildSubPanelNav('adjust', effectiveCaps)
    }
  };
}

function buildDirectCalendarLinkCard(displayName, calUrl) {
  const safeName = safeFlexText(displayName, '您');
  const safeUrl = calUrl || 'https://liff.line.me/';
  return {
    type: 'flex',
    altText: `開啟 ${safeName} 的排課月曆`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '12px',
        contents: [
          { type: 'text', text: `📅 ${safeName} 的排課月曆`, weight: 'bold', size: 'sm', color: '#0F172A' },
          { type: 'text', text: '點擊下方按鈕透過 LINE LIFF 安全開啟新版月曆：', size: 'xs', color: '#64748B', wrap: true }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '10px',
        contents: [
          { type: 'button', style: 'primary', color: '#0369A1', height: 'sm', action: { type: 'uri', label: '📅 開啟排課月曆', uri: safeUrl } }
        ]
      }
    }
  };
}

function buildStatusSubPanel(groupId, status, caps) {
  const effectiveCaps = caps || { canManageLedger: true, canExportSchedule: true };
  const courses = getActiveCourses(groupId);
  const balances = getBalances(groupId);

  const headerContents = [
    { type: 'text', text: '📊 目前剩餘堂數', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];
  if (status && status.text) {
    headerContents.push({ type: 'text', text: safeFlexText(status.text, '-'), size: 'xs', color: '#CBD5E1', wrap: true, margin: 'xs' });
  }

  const rows = courses.map((c, idx) => {
    const bal = balances[c.courseName] || 0;
    const isLow = !c.isPool && bal <= c.lowThreshold;
    return {
      type: 'box',
      layout: 'horizontal',
      margin: idx === 0 ? 'none' : 'md',
      contents: [
        { type: 'text', text: safeFlexText(c.courseName, '課程'), size: 'md', weight: 'bold', color: '#1E293B', flex: 3 },
        { type: 'text', text: `${bal} 堂${isLow ? ' ⚠️' : ''}`, size: 'md', weight: 'bold', align: 'end', color: isLow ? '#DC2626' : '#0F172A', flex: 2 }
      ]
    };
  });

  if (rows.length === 0) {
    rows.push({ type: 'text', text: '目前尚無課程資料', size: 'xs', color: '#64748B' });
  }

  return {
    type: 'flex',
    altText: '目前剩餘堂數',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F766E',
        paddingAll: '12px',
        contents: headerContents
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '14px',
        contents: rows
      },
      footer: buildSubPanelNav('status', effectiveCaps)
    }
  };
}

function buildAdjustSubPanel(groupId, status, caps) {
  const effectiveCaps = caps || { canManageLedger: true, canExportSchedule: true };
  const courses = getActiveCourses(groupId);
  const balances = getBalances(groupId);

  const headerContents = [
    { type: 'text', text: '🔢 增減堂數', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];

  if (status && status.text) {
    const statusRow = {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: 'xs',
      contents: [
        { type: 'text', text: safeFlexText(status.text, '-'), size: 'xs', color: '#E2E8F0', wrap: true, flex: 4 }
      ]
    };

    const schedParam = status.scheduleId ? `&sched_id=${encodeURIComponent(status.scheduleId)}` : '';
    if (status.voidTxId) {
      statusRow.contents.push({ type: 'button', style: 'secondary', height: 'sm', flex: 3, action: { type: 'postback', label: '↩️ 撤銷', data: `action=void&tx_id=${status.voidTxId}` } });
    } else if (status.type === 'confirm_double') {
      statusRow.contents.push({ type: 'button', style: 'primary', color: '#D97706', height: 'sm', flex: 3, action: { type: 'postback', label: '✅ 再扣', data: `action=delta&course=${encodeURIComponent(status.course)}&val=-1&force=1${schedParam}` } });
    } else if (status.type === 'confirm_pool') {
      statusRow.contents.push({ type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 3, action: { type: 'postback', label: '🔄 代扣', data: `action=delta&course=${encodeURIComponent(status.course)}&val=-1&pool=1${schedParam}` } });
    }

    headerContents.push(statusRow);
  }

  const courseRows = courses.map((c, idx) => {
    const bal = balances[c.courseName] || 0;
    const isLow = !c.isPool && bal <= c.lowThreshold;

    return {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: 'sm',
      margin: idx === 0 ? 'none' : 'md',
      contents: [
        { type: 'text', text: safeFlexText(c.courseName, '課程'), size: 'md', weight: 'bold', color: '#1E293B', flex: 3 },
        { type: 'text', text: `${bal} 堂`, size: 'sm', weight: 'bold', align: 'end', color: isLow ? '#DC2626' : '#475569', flex: 2 },
        {
          type: 'box',
          layout: 'horizontal',
          spacing: 'xs',
          flex: 4,
          contents: [
            { type: 'button', style: 'primary', color: '#1E293B', height: 'sm', flex: 1, action: { type: 'postback', label: '➖', data: `action=delta&course=${encodeURIComponent(c.courseName)}&val=-1` } },
            { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '➕', data: `action=delta&course=${encodeURIComponent(c.courseName)}&val=1` } }
          ]
        }
      ]
    };
  });

  if (courseRows.length === 0) {
    courseRows.push({ type: 'text', text: '目前尚無課程資料', size: 'xs', color: '#64748B' });
  }

  return {
    type: 'flex',
    altText: '增減堂數',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E293B',
        paddingAll: '12px',
        contents: headerContents
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '12px',
        contents: courseRows
      },
      footer: buildSubPanelNav('adjust', effectiveCaps)
    }
  };
}

function buildSettingsSubPanel(status, caps) {
  const effectiveCaps = caps || { canManageLedger: false, canResetGroupData: false, canExportSchedule: false };
  const headerContents = [
    { type: 'text', text: '⚙️ 系統設定', weight: 'bold', color: '#FFFFFF', size: 'md' }
  ];

  if (status && status.text) {
    headerContents.push({
      type: 'text',
      text: safeFlexText(status.text, '-'),
      size: 'xs',
      color: '#FDE68A',
      wrap: true,
      margin: 'xs'
    });
    if (status.type === 'confirm_reset' && effectiveCaps.canResetGroupData) {
      headerContents.push({
        type: 'button',
        style: 'primary',
        color: '#DC2626',
        height: 'sm',
        margin: 'sm',
        action: { type: 'postback', label: '🗑️ 確定清空', data: 'action=reset_confirm' }
      });
    }
  }

  const bodyRows = [];
  if (effectiveCaps.canManageLedger) {
    bodyRows.push({
      type: 'box',
      layout: 'horizontal',
      spacing: 'sm',
      contents: [
        { type: 'button', style: 'primary', color: '#0F766E', height: 'sm', flex: 1, action: { type: 'postback', label: '➕ 新增專項', data: 'action=add_course_prompt' } },
        { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '📜 歷史', data: 'action=history' } }
      ]
    });
  }

  if (effectiveCaps.canResetGroupData) {
    bodyRows.push({
      type: 'button',
      style: 'primary',
      color: '#DC2626',
      height: 'sm',
      action: { type: 'postback', label: '⚠️ 一鍵清空', data: 'action=reset_ask' }
    });
  }

  bodyRows.push({
    type: 'box',
    layout: 'horizontal',
    spacing: 'sm',
    contents: [
      { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '🔀 切換群組', data: 'action=select_group_prompt' } },
      { type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '🏠 主選單', data: 'action=panel_hub' } }
    ]
  });

  return {
    type: 'flex',
    altText: '系統設定',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#334155',
        paddingAll: '12px',
        contents: headerContents
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: bodyRows
      },
      footer: buildSubPanelNav('settings', effectiveCaps)
    }
  };
}

function buildSubPanelNav(currentTab, caps) {
  const effectiveCaps = caps || { canManageLedger: false, canExportSchedule: false, canResetGroupData: false };
  const showLedger = Boolean(effectiveCaps.canManageLedger);
  const showSchedule = Boolean(effectiveCaps.canExportSchedule);
  const showSettings = Boolean(showLedger || showSchedule || effectiveCaps.canResetGroupData);
  const buttons = [];

  if (showLedger && currentTab !== 'status') {
    buttons.push({ type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '📊 堂數', data: 'action=sub_status' } });
  }
  if (showSchedule) {
    buttons.push({ type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '📋 排課', data: 'action=sub_schedule_overview' } });
  }
  if (showLedger && currentTab !== 'adjust') {
    buttons.push({ type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '🔢 增減', data: 'action=sub_adjust' } });
  }
  if (showSettings && currentTab !== 'settings') {
    buttons.push({ type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '⚙️ 設定', data: 'action=sub_settings' } });
  }
  if (buttons.length === 0 || (buttons.length < 2 && currentTab !== 'settings')) {
    buttons.push({ type: 'button', style: 'secondary', height: 'sm', flex: 1, action: { type: 'postback', label: '🏠 主選單', data: 'action=panel_hub' } });
  }

  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) {
    rows.push({
      type: 'box',
      layout: 'horizontal',
      spacing: 'xs',
      contents: buttons.slice(i, i + 2)
    });
  }

  return {
    type: 'box',
    layout: 'vertical',
    spacing: 'xs',
    paddingAll: '8px',
    contents: rows
  };
}

function buildHistoryCard(groupId, limit) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LEDGER);
  const data = sheet.getDataRange().getValues();
  const rows = [];

  for (let i = data.length - 1; i >= 1 && rows.length < limit; i--) {
    if (data[i][2] === groupId) rows.push(data[i]);
  }

  const lines = rows.length === 0
    ? [{ type: 'text', text: '目前尚無異動紀錄', size: 'xs', color: '#64748B' }]
    : rows.map(r => {
      const timeStr = Utilities.formatDate(new Date(r[1]), 'Asia/Taipei', 'MM/dd HH:mm');
      const sign = Number(r[7]) > 0 ? '+' : '';
      return {
        type: 'text',
        text: safeFlexText(`${timeStr}｜${safeFlexText(r[6], '課程')} ${sign}${r[7]}（${safeFlexText(r[4], '成員')}）`, '-'),
        size: 'xs',
        color: '#334155',
        wrap: true
      };
    });

  return {
    type: 'flex',
    altText: '最近異動明細',
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        contents: [
          { type: 'text', text: `🧾 最近 ${rows.length} 筆明細`, weight: 'bold', size: 'sm' },
          { type: 'separator', margin: 'xs' },
          ...lines
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: '↩️ 返回設定', data: 'action=sub_settings' } }]
      }
    }
  };
}
