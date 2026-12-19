import { createTrends } from './charts.js';
import { alert, badge, breakablePath, card, cardHeader, element, replaceContent, rows } from './dom.js';
import { elapsed, formatBytes, formatDuration, formatNumber, formatPercent, formatTime } from './format.js';
import { createRecentCard } from './recent-card.js';
import { createRulesCard } from './rules-card.js';
import { tooltipOpen } from './tooltip.js';

const BLOCK_CODES = [
  ['secretguard_malformed_json', 'bad JSON'],
  ['secretguard_body_too_large', 'too large'],
  ['secretguard_internal', 'internal error or broken settings'],
];

// createOverview returns the Overview tab. Every part is made once and updated
// in place, so a refresh keeps focus, scroll positions and chart state.
export function createOverview({ client, onOpenSettings, onToggleRule, onTurnOffRule, onTurnOnRule, onAddRule, onRangeChange }) {
  const alerts = element('div', { class: 'stack' });
  const notices = element('div', { class: 'stack' });
  const exposedAlert = createExposedAlert(() => recent.showExposed());
  alerts.append(notices, exposedAlert.element);
  const stats = createStats();
  // A click on a chart pins a time. The Rules and Recent secrets cards show
  // that time until it is cleared.
  let pinnedNow = null;
  const setPinned = (pinned) => {
    pinnedNow = pinned;
    trends.setPinned(pinned);
    rules.setPinned(pinned);
    recent.setPinned(pinned);
  };
  const clearPin = () => setPinned(null);
  // Escape clears a pinned time. It runs in the capture phase, before the
  // tooltip closes on the same key: an Escape that closes a tooltip, a
  // dialog, or the text of a search box does only that.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !pinnedNow || panel.hidden || tooltipOpen()) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, dialog')) return;
      clearPin();
    },
    true,
  );
  const trends = createTrends({ onPick: setPinned, onRangeChange });
  const requestsBody = element('div');
  const cacheBody = element('div');
  const pluginBody = element('div');
  const webhooksBody = element('div');
  const webhooksSection = detailSection('Webhooks', webhooksBody);
  const stops = createStopsCard();
  const rules = createRulesCard({ onToggle: onToggleRule, onOpenSettings, onClearPin: clearPin, onRangeChange });
  const recent = createRecentCard({ client, onOpenSettings, onTurnOffRule, onTurnOnRule, onAddRule, onClearPin: clearPin });
  const loading = element('p', { class: 'loading' }, 'Loading…');
  const content = element(
    'div',
    { class: 'stack' },
    element('div', null, element('h2', { class: 'section-caption' }, 'Since the plugin started'), stats.element),
    trends.element,
    recent.element,
    rules.element,
    // Facts to look up now and then, in one compact card.
    card(
      'Details',
      null,
      element('div', { class: 'card__body' }, trends.memoryElement),
      element(
        'div',
        { class: 'card__body details' },
        detailSection('Requests', requestsBody),
        detailSection('Scan cache', cacheBody),
        detailSection('Plugin', pluginBody),
        webhooksSection,
      ),
    ),
    stops.element,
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
    replaceContent(cacheBody, cacheContent(status));
    replaceContent(pluginBody, pluginRows(status));
    const webhooks = status.webhooks ?? [];
    webhooksSection.hidden = webhooks.length === 0;
    replaceContent(webhooksBody, webhooks.length ? webhookRows(webhooks) : null);
    stops.update(status, shutdownTimeout);
    rules.update(status);
    recent.update(status);
  }

  return {
    element: panel,
    update,
    // historySeconds is the minute history that the cards show now.
    historySeconds: () => Math.max(trends.rangeSeconds(), rules.rangeSeconds()),
    setTheme: () => trends.setTheme(),
    setRulesDraft: (draft) => rules.setDraft(draft),
  };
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
          ? 'A signed field, such as thinking text, held it. Rotate it, start a new session, then forget it in the list.'
          : 'Signed fields, such as thinking text, held them. Rotate them, start a new session, then forget them in the list.';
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
      const exposed = counters.requests_exposed ?? 0;
      unchanged.value.textContent = formatNumber(exposed);
      unchanged.container.classList.toggle('stat--warning', exposed > 0);
      unchanged.container.title = 'Requests in which a signed field, such as thinking text, held a secret. Signed fields go to the model API unchanged, because the provider checks their signature.';
      // The alert above the cards tells what to do. The hint only says what
      // the count is, or where to see which secrets they were.
      let hint = 'no request had a secret in a signed field';
      if (exposed > 0) {
        hint = status.recent_secrets?.enabled
          ? 'requests held a secret in a signed field'
          : 'requests held a secret in a signed field. Turn on the recent secrets list to see which.';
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
    blockedRow(counters.blocked ?? {}),
  ]);
}

// blockedRow shows the blocked requests in one row, with the codes that
// blocked any.
function blockedRow(blocked) {
  const counts = BLOCK_CODES.map(([code, label]) => ({ label, count: blocked[code] ?? 0 }));
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const parts = counts.filter((item) => item.count > 0).map((item) => `${formatNumber(item.count)} ${item.label}`);
  return {
    label: 'Blocked',
    value: parts.length > 1 ? `${formatNumber(total)} (${parts.join(', ')})` : parts[0] ?? '0',
    title: BLOCK_CODES.map(([code, label]) => `${label}: ${formatNumber(blocked[code] ?? 0)}`).join('\n'),
  };
}

function detailSection(title, body) {
  return element('section', { class: 'details__section' }, element('h3', { class: 'details__title' }, title), body);
}

// cacheContent describes the scan cache. The memory of the plugin is on the
// Trends chart, with its parts.
function cacheContent(status) {
  const cache = status.memory.cache;
  const lookups = cache.hits + cache.misses;
  return [
    rows([
      {
        label: 'Hit rate',
        value: formatPercent(cache.hits, lookups),
        title: `${formatNumber(cache.hits)} of ${formatNumber(lookups)} lookups. A hit skips the scan of a string value that the plugin saw before, such as history that the client sends again.`,
      },
      {
        label: 'Memory',
        value: `about ${formatBytes(cache.bytes)}`,
        title: `About 176 bytes per entry. When it is full: about ${formatBytes(cache.capacity * 176)}.`,
      },
    ]),
    meter('Entries', `${formatNumber(cache.entries)} of ${formatNumber(cache.capacity)}`, cache.entries / cache.capacity),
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

// pluginRows leaves out the version and the start time: the page header
// shows them.
function pluginRows(status) {
  const key = status.config.key;
  let keySource = '-';
  if (key?.source === 'own') keySource = 'Made by the plugin';
  else if (key?.source === 'file') keySource = 'From key_file';
  return rows([
    { label: 'Settings applied', value: formatTime(status.config.applied_at), title: 'The last time the plugin read its settings from CLIProxyAPI.' },
    { label: 'Placeholder key', value: keySource },
    { label: 'Key file', value: key?.path ? breakablePath(key.path) : '-', stacked: true },
  ]);
}

const FORMAT_NAMES = { json: 'JSON', discord: 'Discord', slack: 'Slack' };

// webhookRows shows each webhook by its host, with its deliveries, and the
// last error when no message went out after it.
function webhookRows(webhooks) {
  return rows(
    webhooks.flatMap((webhook) => {
      const counts = [`${formatNumber(webhook.sent)} sent`];
      if (webhook.failed) counts.push(`${formatNumber(webhook.failed)} failed`);
      if (webhook.dropped) counts.push(`${formatNumber(webhook.dropped)} dropped`);
      if (webhook.queued) counts.push(`${formatNumber(webhook.queued)} waiting`);
      const entries = [
        {
          label: element('code', null, webhook.url),
          value: counts.join(', '),
          title: `${FORMAT_NAMES[webhook.format] ?? webhook.format}, ${webhook.events.length ? webhook.events.join(', ') : 'all events'}. Dropped: messages that did not fit the queue of 100 while the webhook was slow or down.`,
        },
      ];
      const failing = webhook.last_error && (!webhook.last_sent_at || elapsed(webhook.last_sent_at, webhook.last_error_at) > 0);
      if (failing) {
        entries.push({
          label: ['Last error, ', formatTime(webhook.last_error_at)],
          value: element('span', { class: 'row__error' }, webhook.last_error),
          stacked: true,
        });
      }
      return entries;
    }),
  );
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
