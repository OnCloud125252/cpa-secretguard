import { createTrends } from './charts.js';
import { alert, badge, breakablePath, card, cardHeader, element, replaceContent, rows } from './dom.js';
import { elapsed, formatBytes, formatDuration, formatNumber, formatPercent, formatTime } from './format.js';
import { t } from './locale.js';
import { createRecentCard } from './recent-card.js';
import { createRulesCard } from './rules-card.js';
import { tooltipOpen } from './tooltip.js';

// The codes are the plugin's error codes, so they stay as they are.
const BLOCK_CODES = [
  ['secretguard_malformed_json', t('bad JSON', 'JSON 格式錯誤', 'JSON 格式错误')],
  ['secretguard_body_too_large', t('too large', '內容過大', '内容过大')],
  ['secretguard_internal', t('internal error or broken settings', '內部錯誤或設定損壞', '内部错误或设置损坏')],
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
  const webhooksSection = detailSection(t('Webhooks', 'Webhook', 'Webhook'), webhooksBody);
  const stops = createStopsCard();
  const rules = createRulesCard({ onToggle: onToggleRule, onOpenSettings, onClearPin: clearPin, onRangeChange });
  const recent = createRecentCard({ client, onOpenSettings, onTurnOffRule, onTurnOnRule, onAddRule, onClearPin: clearPin });
  const loading = element('p', { class: 'loading' }, t('Loading…', '載入中…', '加载中…'));
  const content = element(
    'div',
    { class: 'stack' },
    element('div', null, element('h2', { class: 'section-caption' }, t('Since the plugin started', '自外掛啟動以來', '自插件启动以来')), stats.element),
    trends.element,
    recent.element,
    rules.element,
    // Facts to look up now and then, in one compact card.
    card(
      t('Details', '詳細資訊', '详细信息'),
      null,
      element('div', { class: 'card__body' }, trends.memoryElement),
      element(
        'div',
        { class: 'card__body details' },
        detailSection(t('Requests', '請求', '请求'), requestsBody),
        detailSection(t('Scan cache', '掃描快取', '扫描缓存'), cacheBody),
        detailSection(t('Plugin', '外掛', '插件'), pluginBody),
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
    // statusError and config.error are raw diagnostics from the gateway and
    // the plugin, so they stay as they are.
    if (statusError) {
      items.push(
        status
          ? alert('warning', t('The status is not up to date', '狀態不是最新的', '状态不是最新的'), statusError)
          : alert('error', t('The status cannot be loaded', '無法載入狀態', '无法加载状态'), statusError),
      );
    }
    if (status && !status.config.ok) {
      items.push(
        alert(
          'error',
          t('The plugin blocks every request', '外掛正在封鎖所有請求', '插件正在封锁所有请求'),
          status.config.error,
          element('button', { class: 'link-button', type: 'button', onclick: onOpenSettings }, t('Open the settings', '開啟設定', '开启设置')),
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
    element('div', null, title, element('p', null, text, ' ', element('button', { class: 'link-button', type: 'button', onclick: onShow }, t('Show which', '查看是哪些', '查看是哪些')))),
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
      title.textContent = t(
        `${formatNumber(exposed)} ${exposed === 1 ? 'secret' : 'secrets'} went to the model API unchanged`,
        `${formatNumber(exposed)} 個機密已原樣送到模型 API`,
        `${formatNumber(exposed)} 个机密已原样送到模型 API`,
      );
      text.textContent = t(
        exposed === 1
          ? 'A signed field, such as thinking text, held it. Rotate it, start a new session, then forget it in the list.'
          : 'Signed fields, such as thinking text, held them. Rotate them, start a new session, then forget them in the list.',
        '它們位於簽章欄位中，例如思考文字。請輪替這些機密並開始新工作階段，再從清單中清除。',
        '它们位于签章字段中，例如思考文字。请轮替这些机密并开始新工作阶段，再从清单中清除。',
      );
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
  const scanned = make(t('Requests scanned', '已掃描請求', '已扫描请求'));
  const withSecrets = make(t('Requests with secrets', '含機密的請求', '含机密的请求'));
  const replaced = make(t('Secrets replaced', '已取代機密', '已替换机密'));
  const blocked = make(t('Requests blocked', '已封鎖請求', '已封锁请求'));
  const unchanged = make(t('Sent unchanged', '原樣送出', '原样送出'));
  const grid = element('div', { class: 'grid grid--stats' }, [scanned, withSecrets, replaced, blocked, unchanged].map((stat) => stat.container));

  return {
    element: grid,
    update(status) {
      const counters = status.counters;
      const blockedByCode = counters.blocked ?? {};
      const blockedTotal = Object.values(blockedByCode).reduce((total, count) => total + count, 0);
      const internal = blockedByCode.secretguard_internal ?? 0;
      scanned.value.textContent = formatNumber(counters.requests_scanned);
      scanned.hint.textContent = t('JSON requests that the plugin checked', '外掛檢查過的 JSON 請求', '插件检查过的 JSON 请求');
      withSecrets.value.textContent = formatNumber(counters.requests_with_secrets);
      const share = formatPercent(counters.requests_with_secrets, counters.requests_scanned);
      withSecrets.hint.textContent = t(`${share} of scanned requests`, `佔已掃描請求的 ${share}`, `占已扫描请求的 ${share}`);
      replaced.value.textContent = formatNumber(counters.secrets_replaced);
      replaced.hint.textContent = t('each value counted once per request', '每個值在每個請求中只計一次', '每个值在每个请求中只计一次');
      blocked.value.textContent = formatNumber(blockedTotal);
      // Bad JSON and large bodies are client errors. Only the plugin's own
      // errors need attention here.
      blocked.container.classList.toggle('stat--error', internal > 0);
      if (internal > 0) blocked.hint.textContent = t(`${formatNumber(internal)} by broken settings or an internal error`, `${formatNumber(internal)} 個因設定損壞或內部錯誤`, `${formatNumber(internal)} 个因设置损坏或内部错误`);
      else if (blockedTotal > 0) blocked.hint.textContent = t('client errors: bad JSON or a large body', '用戶端錯誤：JSON 格式錯誤或內容過大', '用户端错误：JSON 格式错误或内容过大');
      else blocked.hint.textContent = t('no request blocked', '沒有封鎖任何請求', '没有封锁任何请求');
      // Signed fields, such as thinking text, cannot change without breaking
      // their signature, so a secret in them goes upstream as it is.
      const exposed = counters.requests_exposed ?? 0;
      unchanged.value.textContent = formatNumber(exposed);
      unchanged.container.classList.toggle('stat--warning', exposed > 0);
      unchanged.container.title = t(
        'Requests in which a signed field, such as thinking text, held a secret. Signed fields go to the model API unchanged, because the provider checks their signature.',
        '簽章欄位（例如思考文字）含有機密的請求。供應商會檢查簽章，因此簽章欄位會原樣送到模型 API。',
        '签章字段（例如思考文字）含有机密的请求。供应商会检查签章，因此签章字段会原样送到模型 API。',
      );
      // The alert above the cards tells what to do. The hint only says what
      // the count is, or where to see which secrets they were.
      let hint = t('no request had a secret in a signed field', '沒有請求在簽章欄位中含有機密', '没有请求在签章字段中含有机密');
      if (exposed > 0) {
        hint = status.recent_secrets?.enabled
          ? t('requests held a secret in a signed field', '這些請求在簽章欄位中含有機密', '这些请求在签章字段中含有机密')
          : t(
              'requests held a secret in a signed field. Turn on the recent secrets list to see which.',
              '這些請求在簽章欄位中含有機密。開啟最近的機密清單，即可查看是哪些。',
              '这些请求在签章字段中含有机密。开启最近的机密清单，即可查看是哪些。',
            );
      }
      unchanged.hint.textContent = hint;
    },
  };
}

function requestRows(status) {
  const { counters, memory } = status;
  return rows([
    {
      label: t('In flight now', '目前處理中', '目前处理中'),
      value: t(
        `${formatNumber(memory.in_flight)} (${formatNumber(memory.in_flight_with_secrets)} with secrets)`,
        `${formatNumber(memory.in_flight)}（${formatNumber(memory.in_flight_with_secrets)} 個含機密）`,
        `${formatNumber(memory.in_flight)}（${formatNumber(memory.in_flight_with_secrets)} 个含机密）`,
      ),
    },
    {
      label: t('Placeholders restored', '已還原的佔位符', '已还原的占位符'),
      value: formatNumber(counters.restored_response + counters.restored_stream),
      title: t(
        'Placeholders that the model wrote and the plugin turned back into the real values for your client. A high number is normal.',
        '模型寫出的佔位符，由外掛還原為真實的值後交給用戶端。數字偏高是正常的。',
        '模型写出的占位符，由插件还原为真实的值后交给用户端。数字偏高是正常的。',
      ),
    },
    {
      label: t('Canceled', '已取消', '已取消'),
      value: formatNumber(counters.canceled),
      title: t('The client disconnected, or CLIProxyAPI stopped the request. A few are normal.', '用戶端中斷連線，或 CLIProxyAPI 停止了請求。少量是正常的。', '用户端中断连接，或 CLIProxyAPI 停止了请求。少量是正常的。'),
    },
    {
      label: t('Expired before completion', '完成前已過期', '完成前已过期'),
      value: formatNumber(counters.expired),
      title: t('CLIProxyAPI sent no completion for these requests within the request time-to-live.', 'CLIProxyAPI 未在請求存活時間內回報這些請求已完成。', 'CLIProxyAPI 未在请求存活时间内回报这些请求已完成。'),
    },
    blockedRow(counters.blocked ?? {}),
  ]);
}

// blockedRow shows the blocked requests in one row, with the codes that
// blocked any.
function blockedRow(blocked) {
  const counts = BLOCK_CODES.map(([code, label]) => ({ label, count: blocked[code] ?? 0 }));
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const parts = counts.filter((item) => item.count > 0).map((item) => t(`${formatNumber(item.count)} ${item.label}`, `${item.label} ${formatNumber(item.count)}`, `${item.label} ${formatNumber(item.count)}`));
  return {
    label: t('Blocked', '已封鎖', '已封锁'),
    value: parts.length > 1 ? t(`${formatNumber(total)} (${parts.join(', ')})`, `${formatNumber(total)}（${parts.join('、')}）`, `${formatNumber(total)}（${parts.join('、')}）`) : parts[0] ?? '0',
    title: BLOCK_CODES.map(([code, label]) => t(`${label}: ${formatNumber(blocked[code] ?? 0)}`, `${label}：${formatNumber(blocked[code] ?? 0)}`, `${label}：${formatNumber(blocked[code] ?? 0)}`)).join('\n'),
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
        label: t('Hit rate', '命中率', '命中率'),
        value: formatPercent(cache.hits, lookups),
        title: t(
          `${formatNumber(cache.hits)} of ${formatNumber(lookups)} lookups. A hit skips the scan of a string value that the plugin saw before, such as history that the client sends again.`,
          `${formatNumber(lookups)} 次查詢中命中 ${formatNumber(cache.hits)} 次。命中時會略過外掛看過的字串值，例如用戶端再次送出的歷程。`,
          `${formatNumber(lookups)} 次查询中命中 ${formatNumber(cache.hits)} 次。命中时会略过插件看过的字符串值，例如用户端再次送出的历程。`,
        ),
      },
      {
        label: t('Memory', '記憶體', '内存'),
        value: t(`about ${formatBytes(cache.bytes)}`, `約 ${formatBytes(cache.bytes)}`, `约 ${formatBytes(cache.bytes)}`),
        title: t(
          `About 176 bytes per entry. When it is full: about ${formatBytes(cache.capacity * 176)}.`,
          `每筆約 176 位元組。寫滿時約 ${formatBytes(cache.capacity * 176)}。`,
          `每笔约 176 字节。写满时约 ${formatBytes(cache.capacity * 176)}。`,
        ),
      },
    ]),
    meter(
      t('Entries', '項目', '项目'),
      t(`${formatNumber(cache.entries)} of ${formatNumber(cache.capacity)}`, `${formatNumber(cache.entries)} / ${formatNumber(cache.capacity)}`, `${formatNumber(cache.entries)} / ${formatNumber(cache.capacity)}`),
      cache.entries / cache.capacity,
    ),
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
  if (key?.source === 'own') keySource = t('Made by the plugin', '由外掛產生', '由插件产生');
  else if (key?.source === 'file') keySource = t('From key_file', '來自 key_file', '来自 key_file');
  return rows([
    {
      label: t('Settings applied', '設定套用時間', '设置套用时间'),
      value: formatTime(status.config.applied_at),
      title: t('The last time the plugin read its settings from CLIProxyAPI.', '外掛最後一次從 CLIProxyAPI 讀取設定的時間。', '插件最后一次从 CLIProxyAPI 读取设置的时间。'),
    },
    { label: t('Placeholder key', '佔位符金鑰', '占位符密钥'), value: keySource },
    { label: t('Key file', '金鑰檔案', '密钥文件'), value: key?.path ? breakablePath(key.path) : '-', stacked: true },
  ]);
}

const FORMAT_NAMES = { json: 'JSON', discord: 'Discord', slack: 'Slack' };

// webhookRows shows each webhook by its host, with its deliveries, and the
// last error when no message went out after it. The URL, the event names and
// the last error come from the plugin as they are.
function webhookRows(webhooks) {
  return rows(
    webhooks.flatMap((webhook) => {
      const counts = [t(`${formatNumber(webhook.sent)} sent`, `已送出 ${formatNumber(webhook.sent)}`, `已送出 ${formatNumber(webhook.sent)}`)];
      if (webhook.failed) counts.push(t(`${formatNumber(webhook.failed)} failed`, `失敗 ${formatNumber(webhook.failed)}`, `失败 ${formatNumber(webhook.failed)}`));
      if (webhook.dropped) counts.push(t(`${formatNumber(webhook.dropped)} dropped`, `已捨棄 ${formatNumber(webhook.dropped)}`, `已舍弃 ${formatNumber(webhook.dropped)}`));
      if (webhook.queued) counts.push(t(`${formatNumber(webhook.queued)} waiting`, `等待中 ${formatNumber(webhook.queued)}`, `等待中 ${formatNumber(webhook.queued)}`));
      const format = FORMAT_NAMES[webhook.format] ?? webhook.format;
      let events = webhook.events.length ? webhook.events.join(', ') : t('all events', '所有事件', '所有事件');
      if (webhook.show_masked_values) events += t(', with masked values', '，含遮罩後的值', '，含遮罩后的值');
      const entries = [
        {
          label: element('code', null, webhook.url),
          value: counts.join(t(', ', '，', '，')),
          title: t(
            `${format}, ${events}. Dropped: messages that did not fit the queue of 100 while the webhook was slow or down.`,
            `${format}，${events}。已捨棄：Webhook 緩慢或停止服務時，放不進 100 則佇列的訊息。`,
            `${format}，${events}。已舍弃：Webhook 缓慢或停止服务时，放不进 100 则伫列的讯息。`,
          ),
        },
      ];
      const failing = webhook.last_error && (!webhook.last_sent_at || elapsed(webhook.last_sent_at, webhook.last_error_at) > 0);
      if (failing) {
        entries.push({
          label: [t('Last error, ', '最後錯誤，', '最后错误，'), formatTime(webhook.last_error_at)],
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
    cardHeader(t('Plugin stops', '外掛停止紀錄', '插件停止纪录'), aside),
    element(
      'p',
      { class: 'card__intro' },
      t(
        'A stop is a restart of CLIProxyAPI or an update of the plugin. A cut request ends with an error for the client, which can send it again. ',
        '停止是指 CLIProxyAPI 重新啟動或外掛更新。被中斷的請求會以錯誤結束，用戶端可以重新傳送。',
        '停止是指 CLIProxyAPI 重新启动或插件更新。被中断的请求会以错误结束，用户端可以重新传送。',
      ),
      t(
        'No secret leaks: the plugin keeps secrets in memory only, and the new request gets the same placeholders.',
        '機密不會外洩：外掛只在記憶體中保留機密。新的請求會得到相同的佔位符。',
        '机密不会外泄：插件只在内存中保留机密。新的请求会得到相同的占位符。',
      ),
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
            element('th', { scope: 'col' }, t('Stopped', '停止時間', '停止时间')),
            element('th', { scope: 'col', class: 'column--ran' }, t('Ran for', '執行時間', '运行时间')),
            element('th', { scope: 'col' }, t('How it ended', '結束方式', '结束方式')),
            element('th', { scope: 'col', class: 'numeric' }, t('Requests cut', '中斷的請求', '中断的请求')),
            element('th', { scope: 'col', class: 'numeric column--secrets' }, t('With secrets', '含機密', '含机密')),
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
      t('CLIProxyAPI closes open requests at once when it stops, because ', 'CLIProxyAPI 停止時會立即關閉未完成的請求，因為 ', 'CLIProxyAPI 停止时会立即关闭未完成的请求，因为 '),
      element('code', null, 'server.shutdown-timeout'),
      t(' is 0. Set it to a value such as 30 in config.yaml to let requests finish first.', ' 為 0。請在 config.yaml 中將它設為 30 等值，讓請求先完成。', ' 为 0。请在 config.yaml 中将它设为 30 等值，让请求先完成。'),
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
        shutdownTimeout === null || shutdownTimeout === undefined
          ? null
          : [element('code', null, 'server.shutdown-timeout'), t(`: ${shutdownTimeout} s`, `：${shutdownTimeout} 秒`, `：${shutdownTimeout} 秒`)],
      );
      // stops.error is a raw diagnostic from the plugin, so it stays as it is.
      replaceContent(
        notices,
        stops.error ? element('div', { class: 'card__body' }, alert('warning', t('The stop history is not available', '無法取得停止紀錄', '无法取得停止纪录'), stops.error)) : null,
      );
      replaceContent(
        body,
        items.length === 0
          ? element('tr', null, element('td', { class: 'table__empty', colspan: 5 }, t('The plugin has not stopped since this version was installed.', '自安裝此版本以來，外掛尚未停止。', '自安装此版本以来，插件尚未停止。')))
          : items.map(stopRow),
      );
      shutdownNote.hidden = !(shutdownTimeout === 0 && items.some((item) => item.requests_cut > 0));
    },
  };
}

function stopRow(item) {
  const kind = item.clean
    ? element(
        'span',
        { title: t('CLIProxyAPI stopped the plugin. The counts include requests that it closed just before.', 'CLIProxyAPI 停止了外掛。計數包含它在停止前一刻關閉的請求。', 'CLIProxyAPI 停止了插件。计数包含它在停止前一刻关闭的请求。') },
        badge('success', t('Shut down', '已關閉', '已关闭')),
      )
    : element(
        'span',
        {
          title: t(
            'CLIProxyAPI ended without stopping the plugin, for example after a kill or a crash. The counts come from the last checkpoint, at most 10 seconds earlier.',
            'CLIProxyAPI 結束時未停止外掛，例如被強制終止或當機。計數來自最後一次檢查點，最多早 10 秒。',
            'CLIProxyAPI 结束时未停止插件，例如被强制终止或当机。计数来自最后一次检查点，最多早 10 秒。',
          ),
        },
        badge('warning', t('Ended without shutdown', '未正常關閉', '未正常关闭')),
      );
  const stopped = item.clean ? formatTime(item.stopped_at) : t(`After ${formatTime(item.stopped_at)}`, `${formatTime(item.stopped_at)} 之後`, `${formatTime(item.stopped_at)} 之后`);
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
