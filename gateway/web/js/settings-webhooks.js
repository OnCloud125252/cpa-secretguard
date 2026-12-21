import { badge, element, replaceContent } from './dom.js';
import { formatNumber } from './format.js';
import { t } from './locale.js';
import { EMPTY_WEBHOOK, maskedUrl, WEBHOOK_EVENTS, WEBHOOK_FORMATS } from './settings-model.js';
import { itemRow } from './settings-rules.js';

// The Webhooks card of the Settings tab: one row per webhook, with its URL,
// its format, the events that it gets, and a test that sends a message with
// the values in the form, before they are saved.

let webhookCount = 0;

// createWebhookSection returns the card body. context has client and
// onChange(structural, input).
export function createWebhookSection(values, { client, onChange }) {
  const editors = new Map();
  const list = element('div', { class: 'item-list' });
  const empty = element(
    'p',
    { class: 'item-list__empty' },
    t(
      'No webhooks. Add one to get a message when the plugin blocks every request, sends a secret unchanged, or stops.',
      '沒有 Webhook。新增一個，就能在外掛阻擋所有請求、未經取代送出機密或停止時收到訊息。',
      '没有 Webhook。新增一个，就能在插件阻止所有请求、未经替换送出机密或停止时收到讯息。',
    ),
  );
  const addButton = element(
    'button',
    {
      class: 'button button--small',
      type: 'button',
      onclick: () => {
        const editor = add({ ...EMPTY_WEBHOOK }, { open: true });
        onChange(true);
        editor.focus();
      },
    },
    t('Add webhook', '新增 Webhook', '新增 Webhook'),
  );

  const syncEmpty = () => {
    empty.hidden = list.children.length > 0;
  };

  function remove(editor) {
    const next = editor.element.nextElementSibling ?? editor.element.previousElementSibling;
    editor.element.remove();
    editors.delete(editor.element);
    syncEmpty();
    onChange(true);
    (next?.querySelector('.item__toggle') ?? addButton).focus();
  }

  function add(webhook, { open = false } = {}) {
    const editor = createWebhookEditor(webhook, { client, onChange, open, onRemove: () => remove(editor) });
    editors.set(editor.element, editor);
    list.append(editor.element);
    syncEmpty();
    return editor;
  }

  for (const webhook of values) add(webhook);
  syncEmpty();

  const inOrder = () => [...list.children].map((node) => editors.get(node));

  return {
    element: element(
      'div',
      { class: 'card__body stack' },
      element(
        'p',
        { class: 'section-intro' },
        t(
          'The plugin sends a message to each webhook when its state changes, such as when it starts to block every request and when it protects requests again. ',
          '外掛狀態改變時，會傳送訊息到每個 Webhook，例如開始阻擋所有請求時，以及恢復保護請求時。',
          '插件状态改变时，会传送讯息到每个 Webhook，例如开始阻止所有请求时，以及恢复保护请求时。',
        ),
        t(
          'Events that come in numbers, such as blocked requests, go out once a minute in one message. A message holds rule IDs, placeholders, and counts, never a whole secret. Only a webhook with Send masked values gets the first and last characters of a value.',
          '大量發生的事件（例如請求遭阻擋）每分鐘合併成一則訊息送出。訊息只包含規則 ID、佔位符和計數，絕不包含完整的機密。只有開啟「傳送遮罩後的值」的 Webhook，才會收到值的頭尾字元。',
          '大量发生的事件（例如请求遭阻止）每分钟合并成一则讯息送出。讯息只包含规则 ID、占位符和计数，绝不包含完整的机密。只有开启「传送遮罩后的值」的 Webhook，才会收到值的头尾字元。',
        ),
      ),
      element(
        'section',
        { class: 'rule-group', 'aria-label': t('Webhooks', 'Webhook', 'Webhook') },
        element(
          'div',
          { class: 'rule-group__header' },
          element(
            'span',
            { class: 'rule-group__hint' },
            t('A failed message is tried again 3 times. It never holds up a request.', '傳送失敗的訊息會重試 3 次。它絕不會延誤請求。', '传送失败的讯息会重试 3 次。它绝不会延误请求。'),
          ),
          addButton,
        ),
        list,
        empty,
      ),
    ),
    read: () => inOrder().map((editor) => editor.read()),
    webhooks: inOrder,
  };
}

function createWebhookEditor(webhook, { client, onChange, open, onRemove }) {
  webhookCount += 1;
  const prefix = `webhook-${webhookCount}`;
  let format = webhook.format;
  const events = new Set(webhook.events);
  let testSequence = 0;

  const url = element('input', {
    class: 'input mono',
    id: `${prefix}-url`,
    value: webhook.url,
    inputmode: 'url',
    placeholder: 'https://discord.com/api/webhooks/…',
    spellcheck: 'false',
    autocomplete: 'off',
    // Password managers offer to fill these fields. They hold no sign-in.
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'aria-describedby': `${prefix}-url-help`,
  });

  const formatButtons = WEBHOOK_FORMATS.map((option) =>
    element(
      'button',
      {
        class: 'segmented__button',
        type: 'button',
        'data-format': option.value,
        'aria-pressed': String(option.value === format),
        onclick: () => {
          if (format === option.value) return;
          format = option.value;
          syncFormat();
          forgetTest();
          onChange(false, formatGroup);
        },
      },
      option.label,
    ),
  );
  const formatGroup = element(
    'div',
    { class: 'segmented webhook-editor__format', id: `${prefix}-format`, tabindex: '-1', role: 'group', 'aria-labelledby': `${prefix}-format-label` },
    formatButtons,
  );
  const formatHelp = element('p', { class: 'field__help' });

  const eventSwitches = WEBHOOK_EVENTS.map((event) => {
    const control = element(
      'button',
      {
        class: 'switch picker__switch',
        type: 'button',
        role: 'switch',
        'data-event': event.name,
        'aria-checked': String(events.has(event.name)),
        onclick: () => {
          if (events.has(event.name)) events.delete(event.name);
          else events.add(event.name);
          control.setAttribute('aria-checked', String(events.has(event.name)));
          renderSummary();
          onChange(false, eventList);
        },
      },
      element('span', { class: 'switch__track', 'aria-hidden': 'true' }, element('span', { class: 'switch__thumb' })),
      element(
        'span',
        { class: 'picker__text' },
        element('span', { class: 'webhook-editor__event' }, event.label),
        element('code', { class: 'picker__description' }, event.name),
        element('span', { class: 'webhook-editor__event-help' }, event.help),
      ),
    );
    return element('li', null, control);
  });
  const eventList = element('ul', { class: 'picker__list webhook-editor__events', id: `${prefix}-events`, tabindex: '-1', 'aria-labelledby': `${prefix}-events-label` }, eventSwitches);

  let showMaskedValues = webhook.show_masked_values === true;
  const maskSwitch = element(
    'button',
    {
      class: 'switch switch--setting',
      type: 'button',
      role: 'switch',
      id: `${prefix}-show_masked_values`,
      'aria-checked': String(showMaskedValues),
      'aria-describedby': `${prefix}-show_masked_values-help`,
      onclick: () => {
        showMaskedValues = !showMaskedValues;
        maskSwitch.setAttribute('aria-checked', String(showMaskedValues));
        renderSummary();
        onChange(false, maskSwitch);
      },
    },
    element('span', { class: 'switch__track', 'aria-hidden': 'true' }, element('span', { class: 'switch__thumb' })),
    element('span', { class: 'switch__label' }, t('Send masked values', '傳送遮罩後的值', '传送遮罩后的值')),
  );

  const testState = element('p', { class: 'webhook-editor__test-state', role: 'status' });
  const testButton = element('button', { class: 'button button--small', type: 'button', onclick: sendTest }, t('Send a test message', '傳送測試訊息', '传送测试讯息'));

  // forgetTest drops the result of a test, and of a test that still runs,
  // when the URL or the format changes: the result is about the old values.
  function forgetTest() {
    testSequence += 1;
    testButton.disabled = false;
    replaceContent(testState);
  }

  async function sendTest() {
    const sequence = ++testSequence;
    testButton.disabled = true;
    replaceContent(testState, t('Sending…', '正在傳送…', '正在传送…'));
    try {
      const answer = await client.testWebhook({ url: url.value.trim(), format });
      if (sequence !== testSequence) return;
      if (answer.ok) {
        replaceContent(
          testState,
          badge('success', t('Sent', '已傳送', '已传送')),
          t(' The webhook took the message. Check that it shows in the channel.', ' Webhook 已接受訊息。請確認訊息出現在頻道中。', ' Webhook 已接受讯息。请确认讯息出现在频道中。'),
        );
      } else if (answer.errors?.length) {
        replaceContent(testState, badge('error', t('Not sent', '未傳送', '未传送')), ' ', answer.errors.map((error) => error.message).join(' '));
      } else {
        replaceContent(testState, badge('error', t('Failed', '失敗', '失败')), ` ${answer.error}`);
      }
    } catch (error) {
      if (sequence === testSequence) replaceContent(testState, badge('error', t('Failed', '失敗', '失败')), ` ${error.message}`);
    } finally {
      if (sequence === testSequence) testButton.disabled = false;
    }
  }

  const summaryName = element('code', { class: 'item__name' });
  const summaryFormat = element('span');
  const summaryEvents = element('span', { class: 'item__meta' });
  const summaryMasks = element('span');

  function renderSummary() {
    const text = url.value.trim();
    summaryName.textContent = text ? maskedUrl(text) : t('New webhook', '新 Webhook', '新 Webhook');
    replaceContent(summaryFormat, badge('', WEBHOOK_FORMATS.find((option) => option.value === format)?.label ?? format));
    const picked = formatNumber(events.size);
    const total = formatNumber(WEBHOOK_EVENTS.length);
    summaryEvents.textContent =
      events.size === WEBHOOK_EVENTS.length ? t('All events', '所有事件', '所有事件') : t(`${picked} of ${total} events`, `${picked} / ${total} 個事件`, `${picked} / ${total} 个事件`);
    replaceContent(summaryMasks, showMaskedValues ? badge('warning', t('Masked values', '遮罩後的值', '遮罩后的值')) : null);
  }

  const formatHelpText = {
    json: t(
      'A JSON object with type, severity, time, title, text, and details, for your own tools.',
      '含有 type、severity、time、title、text 和 details 的 JSON 物件，供你自己的工具使用。',
      '含有 type、severity、time、title、text 和 details 的 JSON 物件，供你自己的工具使用。',
    ),
    discord: t(
      'A Discord message with an embed. Make the webhook in the settings of a channel, under Integrations.',
      '含有嵌入內容的 Discord 訊息。請在頻道設定的「整合」中建立 Webhook。',
      '含有嵌入内容的 Discord 讯息。请在频道设置的「整合」中建立 Webhook。',
    ),
    slack: t('A Slack message with blocks. Use an incoming webhook of a Slack app.', '含有 blocks 的 Slack 訊息。請使用 Slack 應用程式的傳入 Webhook。', '含有 blocks 的 Slack 讯息。请使用 Slack 应用程式的传入 Webhook。'),
  };

  function syncFormat() {
    for (const button of formatButtons) button.setAttribute('aria-pressed', String(button.dataset.format === format));
    formatHelp.textContent = formatHelpText[format] ?? '';
    renderSummary();
  }

  const body = element(
    'div',
    { class: 'webhook-editor' },
    element(
      'div',
      { class: 'field' },
      element('label', { class: 'field__label', for: `${prefix}-url` }, 'URL'),
      url,
      element(
        'p',
        { class: 'field__help', id: `${prefix}-url-help` },
        t(
          'The URL holds the token of the webhook: anyone with it can post to the channel. The status page shows only its host.',
          'URL 包含 Webhook 的權杖：任何人只要有它，就能在頻道中發文。狀態頁面只顯示它的主機。',
          'URL 包含 Webhook 的权杖：任何人只要有它，就能在频道中发文。状态页面只显示它的主机。',
        ),
      ),
    ),
    element('div', { class: 'field' }, element('span', { class: 'field__label', id: `${prefix}-format-label` }, t('Format', '格式', '格式')), formatGroup, formatHelp),
    element('div', { class: 'field' }, element('span', { class: 'field__label', id: `${prefix}-events-label` }, t('Events', '事件', '事件')), eventList),
    element(
      'div',
      { class: 'field' },
      maskSwitch,
      element(
        'p',
        { class: 'field__help', id: `${prefix}-show_masked_values-help` },
        t(
          'Adds the first and last characters of each value to Secrets sent unchanged and Values not replaced, as Recent secrets shows them: at most 4 at each end, and at most a quarter of the value. ',
          '在「機密未經取代送出」和「未取代的值」中，加上每個值的頭尾字元，就像「最近的機密」顯示的那樣。每一端最多 4 個字元，總共最多是值的四分之一。',
          '在「机密未经替换送出」和「未替换的值」中，加上每个值的头尾字元，就像「最近的机密」显示的那样。每一端最多 4 个字元，总共最多是值的四分之一。',
        ),
        t(
          'The service of the webhook keeps each message, so turn this on only for a channel that only you can read.',
          'Webhook 的服務會保留每則訊息，所以只在只有你能讀的頻道開啟這個設定。',
          'Webhook 的服务会保留每则讯息，所以只在只有你能读的频道开启这个设置。',
        ),
      ),
    ),
    element('div', { class: 'webhook-editor__test' }, testButton, testState),
  );

  const { row } = itemRow({ summary: [summaryName, summaryFormat, summaryMasks, summaryEvents], body, open, onRemove });
  url.addEventListener('input', () => {
    renderSummary();
    forgetTest();
  });
  syncFormat();

  return {
    element: row,
    read: () => ({ url: url.value, format, events: WEBHOOK_EVENTS.map((event) => event.name).filter((name) => events.has(name)), show_masked_values: showMaskedValues }),
    // field returns the node that shows the errors of a field.
    field: (name) => ({ url, format: formatGroup, events: eventList, show_masked_values: maskSwitch })[name],
    focus: () => url.focus(),
  };
}
