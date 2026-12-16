import { createTrends } from './charts.js';
import { alert, badge, breakablePath, card, cardHeader, element, replaceContent, rows } from './dom.js';
import { elapsed, formatBytes, formatDuration, formatNumber, formatPercent, formatTime } from './format.js';
import { createRecentCard } from './recent-card.js';
import { createRulesCard } from './rules-card.js';

const BLOCK_CODES = [
  ['secretguard_malformed_json', 'Body is not valid JSON'],
  ['secretguard_body_too_large', 'Body is too large'],
  ['secretguard_internal', 'Internal error or broken settings'],
];

// createOverview returns the Overview tab. Every part is made once and updated
// in place, so a refresh keeps focus, scroll positions and chart state.
export function createOverview({ client, onOpenSettings, onToggleRule, onTurnOffRule }) {
  const alerts = element('div', { class: 'stack' });
  const notices = element('div', { class: 'stack' });
  const exposedAlert = createExposedAlert(() => recent.show());
  alerts.append(notices, exposedAlert.element);
  const stats = createStats();
  // A click on a chart pins a time. The Rules and Recent secrets cards show
  // that time until it is cleared.
  const setPinned = (pinned) => {
    trends.setPinned(pinned);
    rules.setPinned(pinned);
    recent.setPinned(pinned);
  };
  const clearPin = () => setPinned(null);
  const trends = createTrends({ onPick: setPinned });
  const requestsBody = element('div', { class: 'card__body' });
  const memoryBody = element('div', { class: 'card__body' });
  const pluginBody = element('div', { class: 'card__body' });
  const stops = createStopsCard();
  const rules = createRulesCard({ onToggle: onToggleRule, onOpenSettings, onClearPin: clearPin });
  const recent = createRecentCard({ client, onOpenSettings, onTurnOffRule, onClearPin: clearPin });
  const loading = element('p', { class: 'loading' }, 'Loading…');
  const content = element(
    'div',
    { class: 'stack' },
    element('div', null, element('h2', { class: 'section-caption' }, 'Since the plugin started'), stats.element),
    trends.element,
    element('div', { class: 'grid grid--three' }, card('Requests', null, requestsBody), card('Memory', null, memoryBody), card('Plugin', null, pluginBody)),
    recent.element,
    stops.element,
    rules.element,
  );
  content.hidden = true;
  const panel = element('section', { class: 'stack', id: 'panel-overview', role: 'tabpanel', 'aria-labelledby': 'tab-overview' }, alerts, loading, content);

  function update({ status, statusError, shutdownTimeout }) {
    loading.hidden = Boolean(status || statusError);
    const items = [];
    if (statusError) {
      items.push(status ? alert('warning', 'The status is not up to date', statusError) : alert('error', 'The status cannot be loaded', statusError));
    }
    if (status && !status.config.ok) {
      items.push(
        alert(
          'error',
          'The plugin blocks every request',
          status.config.error,
          element('button', { class: 'link-button', type: 'button', onclick: onOpenSettings }, 'Open the settings'),
        ),
      );
    }
    replaceContent(notices, items);
    notices.hidden = items.length === 0;
    // Made once and updated in place, so a refresh keeps focus on its button.
    exposedAlert.update(status?.recent_secrets?.exposed ?? 0);
    alerts.hidden = notices.hidden && exposedAlert.element.hidden;
    content.hidden = !status;
    if (!status) return;
    stats.update(status);
    trends.update(status);
    replaceContent(requestsBody, requestRows(status));
    replaceContent(memoryBody, memoryContent(status));
    replaceContent(pluginBody, pluginRows(status));
    stops.update(status, shutdownTimeout);
    rules.update(status);
    recent.update(status);
  }

  return { element: panel, update, setTheme: () => trends.setTheme(), setRulesDraft: (draft) => rules.setDraft(draft) };
}

function createExposedAlert(onShow) {
  const title = element('p', { class: 'alert__title' });
  const text = element('span');
  const container = element(
    'div',
    { class: 'alert alert--error', role: 'alert' },
    element('div', null, title, element('p', null, text, ' ', element('button', { class: 'link-button', type: 'button', onclick: onShow }, 'Show which'))),
  );
  container.hidden = true;
  let shownCount = 0;
  return {
    element: container,
    update(exposed) {
      container.hidden = exposed === 0;
      // The same text is not set again: a screen reader would read the alert
      // again at each refresh.
      if (exposed === shownCount) return;
      shownCount = exposed;
      title.textContent = `${formatNumber(exposed)} ${exposed === 1 ? 'secret' : 'secrets'} went to the model API unchanged`;
      text.textContent =
        exposed === 1
          ? 'A signed field, such as thinking text, held it. Rotate it, then forget it in the list.'
          : 'Signed fields, such as thinking text, held them. Rotate them, then forget them in the list.';
    },
  };
}

function createStats() {
  const make = (label) => {
    const value = element('div', { class: 'stat__value' });
    const hint = element('div', { class: 'stat__hint' });
    const container = element('div', { class: 'card stat' }, element('div', { class: 'stat__label' }, label), value, hint);
    return { container, value, hint };
  };
  const scanned = make('Requests scanned');
  const withSecrets = make('Requests with secrets');
  const replaced = make('Secrets replaced');
  const blocked = make('Requests blocked');
  const unchanged = make('Sent unchanged');
  const grid = element('div', { class: 'grid grid--stats' }, [scanned, withSecrets, replaced, blocked, unchanged].map((stat) => stat.container));

  return {
    element: grid,
    update(status) {
      const counters = status.counters;
      const blockedByCode = counters.blocked ?? {};
      const blockedTotal = Object.values(blockedByCode).reduce((total, count) => total + count, 0);
      const internal = blockedByCode.secretguard_internal ?? 0;
      scanned.value.textContent = formatNumber(counters.requests_scanned);
      scanned.hint.textContent = 'JSON requests that the plugin checked';
      withSecrets.value.textContent = formatNumber(counters.requests_with_secrets);
      withSecrets.hint.textContent = `${formatPercent(counters.requests_with_secrets, counters.requests_scanned)} of scanned requests`;
      replaced.value.textContent = formatNumber(counters.secrets_replaced);
      replaced.hint.textContent = 'each value counted once per request';
      blocked.value.textContent = formatNumber(blockedTotal);
      // Bad JSON and large bodies are client errors. Only the plugin's own
      // errors need attention here.
      blocked.container.classList.toggle('stat--error', internal > 0);
      if (internal > 0) blocked.hint.textContent = `${formatNumber(internal)} by broken settings or an internal error`;
      else if (blockedTotal > 0) blocked.hint.textContent = 'client errors: bad JSON or a large body';
      else blocked.hint.textContent = 'no request blocked';
      // Signed fields, such as thinking text, cannot change without breaking
      // their signature, so a secret in them goes upstream as it is.
      const exposures = counters.opaque_exposures ?? 0;
      unchanged.value.textContent = formatNumber(exposures);
      unchanged.container.classList.toggle('stat--warning', exposures > 0);
      unchanged.container.title = 'Signed fields, such as thinking text, go to the model API unchanged, because the provider checks their signature.';
      let hint = 'no secret was in a signed field';
      if (exposures > 0) {
        hint = status.recent_secrets?.enabled
          ? 'signed fields held a secret. Start a new session to remove it.'
          : 'signed fields held a secret. Turn on Show recent secrets in Settings to see which.';
      }
      unchanged.hint.textContent = hint;
    },
  };
}

function requestRows(status) {
  const { counters, memory } = status;
  return rows([
    { label: 'In flight now', value: `${formatNumber(memory.in_flight)} (${formatNumber(memory.in_flight_with_secrets)} with secrets)` },
    {
      label: 'Placeholders restored',
      value: formatNumber(counters.restored_response + counters.restored_stream),
      title: 'Placeholders that the model wrote and the plugin turned back into the real values for your client. A high number is normal.',
    },
    {
      label: 'Canceled',
      value: formatNumber(counters.canceled),
      title: 'The client disconnected, or CLIProxyAPI stopped the request. A few are normal.',
    },
    {
      label: 'Expired before completion',
      value: formatNumber(counters.expired),
      title: 'CLIProxyAPI sent no completion for these requests within the request time-to-live.',
    },
    ...BLOCK_CODES.map(([code, label]) => ({ label: `Blocked: ${label}`, value: formatNumber(counters.blocked?.[code]) })),
  ]);
}

function memoryContent(status) {
  const { memory } = status;
  const cache = memory.cache;
  const lookups = cache.hits + cache.misses;
  return [
    rows([{ label: 'Scan cache hit rate', value: formatPercent(cache.hits, lookups), title: `${formatNumber(cache.hits)} of ${formatNumber(lookups)} lookups` }]),
    meter('Go memory now', `${formatBytes(memory.memory_bytes)} of ${formatBytes(memory.memory_limit_bytes)}`, memory.memory_bytes / memory.memory_limit_bytes),
    meter('Scan cache', `${formatNumber(cache.entries)} of ${formatNumber(cache.capacity)}`, cache.entries / cache.capacity),
  ];
}

function meter(label, valueText, ratio) {
  const percent = Math.max(0, Math.min(1, ratio || 0)) * 100;
  const fill = element('div', { class: `meter__fill${percent >= 90 ? ' meter__fill--warning' : ''}` });
  // Set through CSSOM: the page's Content Security Policy blocks style attributes.
  fill.style.width = `${percent.toFixed(1)}%`;
  return element(
    'div',
    { class: 'meter' },
    element('div', { class: 'meter__labels' }, element('span', null, label), element('span', null, valueText)),
    element(
      'div',
      { class: 'meter__track', role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(percent) },
      fill,
    ),
  );
}

function pluginRows(status) {
  const key = status.config.key;
  let keySource = '-';
  if (key?.source === 'own') keySource = 'Made by the plugin';
  else if (key?.source === 'file') keySource = 'From key_file';
  return rows([
    { label: 'Version', value: status.version },
    { label: 'Started', value: formatTime(status.started_at) },
    { label: 'Settings applied', value: formatTime(status.config.applied_at), title: 'The last time the plugin read its settings from CLIProxyAPI.' },
    { label: 'Placeholder key', value: keySource },
    { label: 'Key file', value: key?.path ? breakablePath(key.path) : '-', stacked: true },
  ]);
}

function createStopsCard() {
  const aside = element('span');
  const body = element('tbody');
  const notices = element('div');
  const cardElement = element(
    'section',
    { class: 'card' },
    cardHeader('Plugin stops', aside),
    element(
      'p',
      { class: 'card__intro' },
      'A stop is a restart of CLIProxyAPI or an update of the plugin. A cut request ends with an error for the client, which can send it again. ',
      'No secret leaks: the plugin keeps secrets in memory only, and the new request gets the same placeholders.',
    ),
    notices,
    element(
      'div',
      { class: 'table-wrap' },
      element(
        'table',
        { class: 'table table--stops' },
        element(
          'thead',
          null,
          element(
            'tr',
            null,
            element('th', { scope: 'col' }, 'Stopped'),
            element('th', { scope: 'col', class: 'column--ran' }, 'Ran for'),
            element('th', { scope: 'col' }, 'How it ended'),
            element('th', { scope: 'col', class: 'numeric' }, 'Requests cut'),
            element('th', { scope: 'col', class: 'numeric column--secrets' }, 'With secrets'),
          ),
        ),
        body,
      ),
    ),
  );
  const shutdownNote = element(
    'div',
    { class: 'card__body' },
    element(
      'p',
      { class: 'note' },
      'CLIProxyAPI closes open requests at once when it stops, because ',
      element('code', null, 'server.shutdown-timeout'),
      ' is 0. Set it to a value such as 30 in config.yaml to let requests finish first.',
    ),
  );
  cardElement.append(shutdownNote);

  return {
    element: cardElement,
    update(status, shutdownTimeout) {
      const stops = status.stops ?? { items: [] };
      const items = stops.items ?? [];
      replaceContent(
        aside,
        shutdownTimeout === null || shutdownTimeout === undefined ? null : [element('code', null, 'server.shutdown-timeout'), `: ${shutdownTimeout} s`],
      );
      replaceContent(notices, stops.error ? element('div', { class: 'card__body' }, alert('warning', 'The stop history is not available', stops.error)) : null);
      replaceContent(
        body,
        items.length === 0
          ? element('tr', null, element('td', { class: 'table__empty', colspan: 5 }, 'The plugin has not stopped since this version was installed.'))
          : items.map(stopRow),
      );
      shutdownNote.hidden = !(shutdownTimeout === 0 && items.some((item) => item.requests_cut > 0));
    },
  };
}

function stopRow(item) {
  const kind = item.clean
    ? element('span', { title: 'CLIProxyAPI stopped the plugin. The counts include requests that it closed just before.' }, badge('success', 'Shut down'))
    : element(
        'span',
        { title: 'CLIProxyAPI ended without stopping the plugin, for example after a kill or a crash. The counts come from the last checkpoint, at most 10 seconds earlier.' },
        badge('warning', 'Ended without shutdown'),
      );
  const stopped = item.clean ? formatTime(item.stopped_at) : `After ${formatTime(item.stopped_at)}`;
  return element(
    'tr',
    null,
    element('td', null, stopped),
    element('td', { class: 'column--ran' }, formatDuration(elapsed(item.started_at, item.stopped_at))),
    element('td', null, kind),
    element('td', { class: 'numeric' }, formatNumber(item.requests_cut)),
    element('td', { class: 'numeric column--secrets' }, formatNumber(item.requests_cut_with_secrets)),
  );
}
