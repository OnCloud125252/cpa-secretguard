import { badge, element, replaceContent } from './dom.js';
import { formatNumber } from './format.js';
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
    'No webhooks. Add one to get a message when the plugin blocks every request, sends a secret unchanged, or stops.',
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
    'Add webhook',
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
        'The plugin sends a message to each webhook when its state changes, such as when it starts to block every request and when it protects requests again. ',
        'Events that come in numbers, such as blocked requests, go out once a minute in one message. A message holds rule IDs, placeholders, and counts, never a secret.',
      ),
      element(
        'section',
        { class: 'rule-group', 'aria-label': 'Webhooks' },
        element(
          'div',
          { class: 'rule-group__header' },
          element('span', { class: 'rule-group__hint' }, 'A failed message is tried again 3 times. It never holds up a request.'),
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

  const testState = element('p', { class: 'webhook-editor__test-state', role: 'status' });
  const testButton = element('button', { class: 'button button--small', type: 'button', onclick: sendTest }, 'Send a test message');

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
    replaceContent(testState, 'Sending…');
    try {
      const answer = await client.testWebhook({ url: url.value.trim(), format });
      if (sequence !== testSequence) return;
      if (answer.ok) {
        replaceContent(testState, badge('success', 'Sent'), ' The webhook took the message. Check that it shows in the channel.');
      } else if (answer.errors?.length) {
        replaceContent(testState, badge('error', 'Not sent'), ' ', answer.errors.map((error) => error.message).join(' '));
      } else {
        replaceContent(testState, badge('error', 'Failed'), ` ${answer.error}`);
      }
    } catch (error) {
      if (sequence === testSequence) replaceContent(testState, badge('error', 'Failed'), ` ${error.message}`);
    } finally {
      if (sequence === testSequence) testButton.disabled = false;
    }
  }

  const summaryName = element('code', { class: 'item__name' });
  const summaryFormat = element('span');
  const summaryEvents = element('span', { class: 'item__meta' });

  function renderSummary() {
    const text = url.value.trim();
    summaryName.textContent = text ? maskedUrl(text) : 'New webhook';
    replaceContent(summaryFormat, badge('', WEBHOOK_FORMATS.find((option) => option.value === format)?.label ?? format));
    summaryEvents.textContent = events.size === WEBHOOK_EVENTS.length ? 'All events' : `${formatNumber(events.size)} of ${formatNumber(WEBHOOK_EVENTS.length)} events`;
  }

  const formatHelpText = {
    json: 'A JSON object with type, severity, time, title, text, and details, for your own tools.',
    discord: 'A Discord message with an embed. Make the webhook in the settings of a channel, under Integrations.',
    slack: 'A Slack message with blocks. Use an incoming webhook of a Slack app.',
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
        'The URL holds the token of the webhook: anyone with it can post to the channel. The status page shows only its host.',
      ),
    ),
    element('div', { class: 'field' }, element('span', { class: 'field__label', id: `${prefix}-format-label` }, 'Format'), formatGroup, formatHelp),
    element('div', { class: 'field' }, element('span', { class: 'field__label', id: `${prefix}-events-label` }, 'Events'), eventList),
    element('div', { class: 'webhook-editor__test' }, testButton, testState),
  );

  const { row } = itemRow({ summary: [summaryName, summaryFormat, summaryEvents], body, open, onRemove });
  url.addEventListener('input', () => {
    renderSummary();
    forgetTest();
  });
  syncFormat();

  return {
    element: row,
    read: () => ({ url: url.value, format, events: WEBHOOK_EVENTS.map((event) => event.name).filter((name) => events.has(name)) }),
    // field returns the node that shows the errors of a field.
    field: (name) => ({ url, format: formatGroup, events: eventList })[name],
    focus: () => url.focus(),
  };
}
