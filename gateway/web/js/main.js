import { createClient, PLUGINS_PAGE_URL } from './api.js';
import { element, replaceContent } from './dom.js';
import { elapsed, formatDuration, formatTime } from './format.js';
import { createKeyStore } from './key.js';
import { createLanguagePicker } from './language-picker.js';
import { activeLocale, PRODUCT_NAME, t } from './locale.js';
import { createOverview } from './overview.js';
import { createSettings } from './settings.js';
import { startTheme } from './theme.js';
import { availableUpdate } from './update.js';

// CLIProxyAPI serves this page without authentication, so the page holds no
// data. It asks for the management key and reads everything through the
// authenticated management API.

const REFRESH_INTERVAL_MS = 5000;
// While a save waits for the plugin to apply it, the page asks more often.
const APPLY_POLL_INTERVAL_MS = 1000;
const TABS = ['overview', 'settings'];

const keys = createKeyStore();
const client = createClient(keys);

const state = {
  status: null,
  statusError: '',
  shutdownTimeout: null,
  tab: location.hash === '#settings' ? 'settings' : 'overview',
  protecting: null,
  // The version that the plugin store offers, or null.
  update: null,
};

const overview = createOverview({
  client,
  onOpenSettings: () => selectTab('settings', { focus: true }),
  onToggleRule: (id, disabled) => {
    if (!settings.setRuleDisabled(id, disabled)) selectTab('settings', { focus: true });
  },
  // From the list of recent secrets: the person checks and saves the change
  // on the Settings tab.
  onTurnOffRule: (id) => openRule(id, true),
  onRangeChange: () => refreshStatus(),
  onTurnOnRule: (id) => openRule(id, false),
  // A suggested extra rule for a value that no rule replaced. The person
  // checks it on the Settings tab, and it applies only after a save.
  onAddRule: (rule) => {
    selectTab('settings');
    if (!settings.addExtraRule(rule)) selectTab('settings', { focus: true });
  },
});
const settings = createSettings({
  client,
  onSaved: pollUntilApplied,
  onDraftChange: (draft) => overview.setRulesDraft(draft),
});

// openRule changes a rule in the draft and shows its switch on the Settings
// tab, where the person checks and saves the change.
function openRule(id, disabled) {
  settings.setRuleDisabled(id, disabled);
  selectTab('settings');
  if (!settings.revealRule(id)) selectTab('settings', { focus: true });
}

async function pollUntilApplied() {
  while (settings.isWaiting()) {
    await new Promise((resolve) => window.setTimeout(resolve, APPLY_POLL_INTERVAL_MS));
    await refreshStatus();
  }
}

// Header

const statusBadge = element('span', { class: 'header__status' });
const runtime = element('span');
const updateLink = element('a', {
  class: 'badge badge--accent badge--dot header__update',
  href: PLUGINS_PAGE_URL,
  // The page runs in an iframe of the management center: open the plugin
  // page in its window, not in the iframe.
  target: '_top',
  hidden: true,
});
const meta = element('div', { class: 'header__meta' }, runtime, updateLink);
const header = element(
  'header',
  { class: 'header' },
  element('h1', { class: 'header__title' }, PRODUCT_NAME, statusBadge),
  meta,
  element(
    'div',
    { class: 'header__actions' },
    createLanguagePicker(),
    element('button', { class: 'button button--ghost button--small', type: 'button', onclick: refreshAll }, t('Refresh', '重新整理', '刷新')),
    element(
      'button',
      {
        class: 'button button--ghost button--small',
        type: 'button',
        onclick: () => {
          keys.forget();
          // The reload asks before it drops unsaved settings.
          location.reload();
        },
        title: t('Forget the management key in this tab', '清除此分頁的管理金鑰', '清除此标签页中的管理密钥'),
      },
      t('Sign out', '登出', '退出登录'),
    ),
  ),
);

function renderHeader() {
  const { status } = state;
  if (!status) {
    replaceContent(statusBadge, element('span', { class: 'badge' }, state.statusError ? t('Status unknown', '狀態不明', '状态未知') : t('Loading', '載入中', '加载中')));
    runtime.textContent = '';
    updateLink.hidden = true;
    return;
  }
  replaceContent(
    statusBadge,
    status.config.ok
      ? element('span', { class: 'badge badge--success badge--dot' }, t('Protecting', '保護中', '保护中'))
      : element('span', { class: 'badge badge--error badge--dot' }, t('Blocking all requests', '正在阻擋所有請求', '正在阻止所有请求')),
  );
  const uptime = formatDuration(elapsed(status.started_at, status.now));
  const started = formatTime(status.started_at);
  runtime.textContent = `v${status.version} · ${t(`up ${uptime}`, `已執行 ${uptime}`, `已运行 ${uptime}`)}`;
  runtime.title = t(`Started ${started}`, `啟動於 ${started}`, `启动于 ${started}`);
  renderUpdate();
}

// renderUpdate hides the link again when the plugin runs the offered version,
// which happens after an update and a restart while the page stays open.
function renderUpdate() {
  const { status, update } = state;
  updateLink.hidden = !status || !update || update === status.version;
  if (updateLink.hidden) return;
  updateLink.textContent = t(`v${update} available`, `可更新至 v${update}`, `可更新至 v${update}`);
  updateLink.title = t(
    'Open the plugins page of the management center to update',
    '前往管理中心的外掛頁面更新',
    '前往管理中心的插件页面更新',
  );
}

// Only a change of protection is announced, not every refresh.
const announcer = element('div', { class: 'visually-hidden', role: 'status' });

function announce() {
  const protecting = state.status ? state.status.config.ok : null;
  if (protecting === null || protecting === state.protecting) return;
  if (state.protecting !== null) {
    announcer.textContent = protecting
      ? t('The plugin protects requests again.', '外掛已恢復保護請求。', '插件已恢复保护请求。')
      : t('The plugin now blocks every request.', '外掛目前會阻擋所有請求。', '插件目前会阻止所有请求。');
  }
  state.protecting = protecting;
}

// Tabs: arrow keys move between them, as in the WAI-ARIA tabs pattern.

const tabButtons = TABS.map((name) =>
  element(
    'button',
    {
      class: 'tab',
      type: 'button',
      role: 'tab',
      id: `tab-${name}`,
      'aria-controls': `panel-${name}`,
      onclick: () => selectTab(name),
      onkeydown: (event) => {
        const index = TABS.indexOf(name);
        const moves = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 };
        if (!(event.key in moves)) return;
        event.preventDefault();
        selectTab(TABS[(moves[event.key] + TABS.length) % TABS.length], { focus: true });
      },
    },
    name === 'overview' ? t('Overview', '總覽', '概览') : t('Settings', '設定', '设置'),
  ),
);

function selectTab(name, { focus = false } = {}) {
  state.tab = name;
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  tabButtons.forEach((button, index) => {
    const selected = TABS[index] === name;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  });
  overview.element.hidden = name !== 'overview';
  settings.element.hidden = name !== 'settings';
}

// Data

async function refreshStatus() {
  try {
    state.status = await client.status(overview.historySeconds());
    state.statusError = '';
  } catch (error) {
    state.statusError = error.message;
  }
  render();
}

// checkForUpdate asks the plugin store once, when the page opens. CLIProxyAPI
// caches the latest release, so the check does not wait for GitHub each time.
async function checkForUpdate() {
  try {
    state.update = availableUpdate(await client.pluginStore());
  } catch {
    // The store can be off or out of reach. The page works without the check.
    return;
  }
  renderUpdate();
}

async function refreshAll() {
  try {
    state.shutdownTimeout = await client.shutdownTimeout();
  } catch {
    state.shutdownTimeout = null;
  }
  await refreshStatus();
}

function render() {
  renderHeader();
  announce();
  overview.update(state);
  settings.updateStatus(state.status);
}

async function start() {
  document.documentElement.lang = activeLocale;
  startTheme(() => overview.setTheme());
  document.getElementById('app').append(
    header,
    element('div', { class: 'tabs', role: 'tablist', 'aria-label': t('Sections', '區段', '区域') }, tabButtons),
    overview.element,
    settings.element,
    announcer,
  );
  selectTab(state.tab);
  render();
  await Promise.all([refreshAll(), settings.load(), checkForUpdate()]);
  window.setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, REFRESH_INTERVAL_MS);
  window.addEventListener('beforeunload', (event) => {
    if (settings.isDirty()) event.preventDefault();
  });
}

start();
