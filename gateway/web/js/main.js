import { createClient } from './api.js';
import { element, replaceContent } from './dom.js';
import { elapsed, formatDuration, formatTime } from './format.js';
import { createKeyStore } from './key.js';
import { createOverview } from './overview.js';
import { createSettings } from './settings.js';
import { startTheme } from './theme.js';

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

const statusBadge = element('span');
const meta = element('span', { class: 'header__meta' });
const header = element(
  'header',
  { class: 'header' },
  element('h1', { class: 'header__title' }, 'secretguard', statusBadge),
  meta,
  element(
    'div',
    { class: 'header__actions' },
    element('button', { class: 'button button--ghost button--small', type: 'button', onclick: refreshAll }, 'Refresh'),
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
        title: 'Forget the management key in this tab',
      },
      'Sign out',
    ),
  ),
);

function renderHeader() {
  const { status } = state;
  if (!status) {
    replaceContent(statusBadge, element('span', { class: 'badge' }, state.statusError ? 'Status unknown' : 'Loading'));
    meta.textContent = '';
    return;
  }
  replaceContent(
    statusBadge,
    status.config.ok
      ? element('span', { class: 'badge badge--success badge--dot' }, 'Protecting')
      : element('span', { class: 'badge badge--error badge--dot' }, 'Blocking all requests'),
  );
  meta.textContent = `v${status.version} · up ${formatDuration(elapsed(status.started_at, status.now))}`;
  meta.title = `Started ${formatTime(status.started_at)}`;
}

// Only a change of protection is announced, not every refresh.
const announcer = element('div', { class: 'visually-hidden', role: 'status' });

function announce() {
  const protecting = state.status ? state.status.config.ok : null;
  if (protecting === null || protecting === state.protecting) return;
  if (state.protecting !== null) {
    announcer.textContent = protecting ? 'The plugin protects requests again.' : 'The plugin now blocks every request.';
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
    name === 'overview' ? 'Overview' : 'Settings',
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
  startTheme(() => overview.setTheme());
  document.getElementById('app').append(
    header,
    element('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' }, tabButtons),
    overview.element,
    settings.element,
    announcer,
  );
  selectTab(state.tab);
  render();
  await Promise.all([refreshAll(), settings.load()]);
  window.setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, REFRESH_INTERVAL_MS);
  window.addEventListener('beforeunload', (event) => {
    if (settings.isDirty()) event.preventDefault();
  });
}

start();
