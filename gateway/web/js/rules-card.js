import { historyFor } from './buckets.js';
import { badge, createPinSlot, element, replaceContent, setChildren } from './dom.js';
import { formatNumber, formatWindow } from './format.js';

const PREVIEW_COUNT = 12;
const RULESET_LABELS = { extra: 'Extra rule', removed: 'Removed' };
// The same order as the ranges of the Trends card.
const RANGES = [
  { key: '1h', label: '1 h', seconds: 3600, description: 'in the last hour' },
  { key: '6h', label: '6 h', seconds: 6 * 3600, description: 'in the last 6 hours' },
  { key: '24h', label: '24 h', seconds: 24 * 3600, description: 'in the last 24 hours' },
  { key: '48h', label: '48 h', seconds: 48 * 3600, description: 'in the last 48 hours' },
  { key: '7d', label: '7 d', seconds: 7 * 86400, description: 'in the last 7 days' },
  { key: '30d', label: '30 d', seconds: 30 * 86400, description: 'in the last 30 days' },
  { key: 'start', label: 'Since start', seconds: null, description: 'since the plugin started' },
];
const SINCE_START = RANGES[RANGES.length - 1];

// hitsInRange sums the history of each rule from rangeSeconds ago.
export function hitsInRange(history, nowSeconds, rangeSeconds) {
  return hitsBetween(history, nowSeconds - rangeSeconds, Infinity);
}

// hitsBetween sums the history of each rule for the intervals that start at
// from or later, and before to.
export function hitsBetween(history, from, to) {
  const hits = new Map();
  for (const [rule, minutes] of Object.entries(history?.rule_hits ?? {})) {
    let total = 0;
    for (const [offset, count] of minutes) {
      const start = history.start + offset * history.interval_seconds;
      if (start >= from && start < to) total += count;
    }
    if (total > 0) hits.set(rule, total);
  }
  return hits;
}

// createRulesCard returns the Rules card. The controls stay in place across
// refreshes, so typing and focus are not lost: only the rows change. A switch
// changes the draft on the Settings tab; nothing changes until it is saved.
// A time pinned on the charts replaces the range until it is cleared.
export function createRulesCard({ onToggle, onOpenSettings, onClearPin, onRangeChange }) {
  let status = null;
  let draft = null;
  let pinned = null;
  let filter = '';
  let showAll = false;
  let range = SINCE_START;
  // Rows live across refreshes, so a refresh keeps keyboard focus on a switch.
  const ruleRows = new Map();
  const emptyCell = element('td', { class: 'table__empty', colspan: 4 });
  const emptyRow = element('tr', null, emptyCell);

  const aside = element('span');
  const pinSlot = createPinSlot(formatWindow, onClearPin);
  pinSlot.element.classList.add('rules__pin');
  const body = element('tbody');
  const footer = element('div', { class: 'table__empty' });
  const pending = element('div', { class: 'card__body card__body--notice' });
  const filterInput = element('input', {
    class: 'input',
    type: 'search',
    placeholder: 'Filter rule IDs',
    'aria-label': 'Filter rule IDs',
    oninput: (event) => {
      filter = event.target.value;
      render();
    },
  });
  const toggle = element('button', {
    class: 'button button--small',
    type: 'button',
    onclick: () => {
      showAll = !showAll;
      render();
    },
  });
  const rangeButtons = RANGES.map((option) =>
    element(
      'button',
      {
        class: 'segmented__button',
        type: 'button',
        'aria-pressed': String(option === range),
        onclick: () => {
          range = option;
          if (pinned) onClearPin();
          render();
          // The status holds only the history of the range it was asked for.
          onRangeChange();
        },
      },
      option.label,
    ),
  );

  const cardElement = element(
    'section',
    { class: 'card' },
    element(
      'header',
      { class: 'card__header' },
      element('h2', { class: 'card__title' }, 'Rules'),
      pinSlot.element,
      element('div', { class: 'segmented', role: 'group', 'aria-label': 'Time range of the rule counts' }, rangeButtons),
    ),
    element('div', { class: 'toolbar' }, filterInput, element('span', { class: 'toolbar__text' }, aside), element('span', { class: 'toolbar__end' }, toggle)),
    pending,
    element(
      'div',
      { class: 'table-wrap' },
      element(
        'table',
        { class: 'table table--rules' },
        element(
          'thead',
          null,
          element(
            'tr',
            null,
            element('th', { scope: 'col' }, 'Rule'),
            element('th', { scope: 'col', class: 'column--source' }, 'Ruleset'),
            element('th', { scope: 'col' }, 'State'),
            element('th', { scope: 'col', class: 'numeric' }, 'Secrets replaced'),
          ),
        ),
        body,
      ),
    ),
    footer,
  );

  function rows() {
    const rules = status?.rules ?? [];
    let hits;
    const nowSeconds = Math.floor(new Date(status.now).getTime() / 1000);
    if (pinned) {
      // The minute history when it holds the pinned time, else the hours.
      hits = hitsBetween(historyFor(status, nowSeconds - pinned.from + 1), pinned.from, pinned.to);
    } else if (range.seconds === null) {
      hits = new Map(rules.map((rule) => [rule.id, rule.hits]));
    } else {
      hits = hitsInRange(historyFor(status, range.seconds), nowSeconds, range.seconds);
    }
    return rules.map((rule) => {
      const disabledNow = draft ? draft.has(rule.id) : rule.disabled;
      return { ...rule, hits: hits.get(rule.id) ?? 0, disabledNow, changed: disabledNow !== rule.disabled };
    });
  }

  function visibleRows(all) {
    const query = filter.trim().toLowerCase();
    const byHits = (left, right) => right.hits - left.hits || left.id.localeCompare(right.id);
    if (query) return { shown: all.filter((rule) => rule.id.toLowerCase().includes(query)).sort(byHits), hidden: 0 };
    if (showAll) return { shown: [...all].sort(byHits), hidden: 0 };
    // The preview: the rules with the most hits, then every rule that is off
    // or changed, so a rule that someone turned off is never out of sight.
    const top = all.filter((rule) => rule.hits > 0 && !rule.disabledNow && !rule.changed).sort(byHits);
    const marked = all.filter((rule) => rule.disabledNow || rule.changed).sort(byHits);
    return { shown: [...top.slice(0, PREVIEW_COUNT), ...marked], hidden: Math.max(0, top.length - PREVIEW_COUNT) };
  }

  function description() {
    return pinned ? `at ${formatWindow(pinned)}` : range.description;
  }

  function render() {
    rangeButtons.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(!pinned && RANGES[index] === range));
    });
    pinSlot.set(pinned);
    if (!status) return;
    const all = rows();
    const mostHits = Math.max(1, ...all.map((rule) => rule.hits));
    const totalHits = all.reduce((total, rule) => total + rule.hits, 0);
    const rulesWithHits = all.filter((rule) => rule.hits > 0).length;
    const noun = (count, one, many) => `${formatNumber(count)} ${count === 1 ? one : many}`;
    aside.textContent = `${noun(totalHits, 'secret', 'secrets')} replaced by ${noun(rulesWithHits, 'rule', 'rules')} ${description()}`;
    toggle.textContent = showAll ? 'Show the top rules' : `Show all ${formatNumber(all.length)} rules`;
    toggle.setAttribute('aria-pressed', String(showAll));
    toggle.disabled = Boolean(filter.trim());

    const changed = all.filter((rule) => rule.changed).length;
    pending.hidden = changed === 0;
    replaceContent(
      pending,
      element(
        'p',
        { class: 'note' },
        `${formatNumber(changed)} ${changed === 1 ? 'rule change is' : 'rule changes are'} not saved. `,
        element('button', { class: 'link-button', type: 'button', onclick: onOpenSettings }, 'Review and save on the Settings tab'),
      ),
    );

    const { shown, hidden } = visibleRows(all);
    if (shown.length === 0) {
      emptyCell.textContent = filter.trim() ? 'No rule ID matches the filter.' : `No rule replaced a secret ${description()}.`;
      setChildren(body, [emptyRow]);
    } else {
      setChildren(
        body,
        shown.map((rule) => {
          let row = ruleRows.get(rule.id);
          if (!row) {
            row = createRuleRow(onToggle);
            ruleRows.set(rule.id, row);
          }
          row.update(rule, mostHits);
          return row.element;
        }),
      );
    }
    footer.hidden = hidden === 0;
    footer.textContent = `${formatNumber(hidden)} more ${hidden === 1 ? 'rule' : 'rules'} replaced secrets. Use the filter, or show all rules.`;
  }

  return {
    element: cardElement,
    // rangeSeconds is the history that the counts need. Since start uses the
    // totals, without history.
    rangeSeconds: () => range.seconds ?? 0,
    update(nextStatus) {
      status = nextStatus;
      render();
    },
    // setPinned takes a pinned chart time, { from, to } in Unix seconds, or
    // null.
    setPinned(nextPinned) {
      pinned = nextPinned;
      render();
    },
    // setDraft takes the rule IDs that the unsaved settings turn off, or null
    // when the settings have no unsaved change.
    setDraft(nextDraft) {
      draft = nextDraft;
      render();
    },
  };
}

// ruleId is the ID of a rule in its ruleset: the key without the ruleset name,
// which the Ruleset column shows.
function ruleId(rule) {
  const prefix = `${rule.ruleset}/`;
  return rule.id.startsWith(prefix) ? rule.id.slice(prefix.length) : rule.id;
}

// createRuleRow returns the row of one rule. update() changes its text and
// state in place.
function createRuleRow(onToggle) {
  let current = null;
  const id = element('code');
  const ruleset = element('td', { class: 'column--source' });
  const switchLabel = element('span', { class: 'switch__label', 'aria-hidden': 'true' });
  // The switch has no state in its name: a screen reader reads aria-checked.
  const control = element(
    'button',
    { class: 'switch', type: 'button', role: 'switch', onclick: () => onToggle(current.id, !current.disabledNow) },
    element('span', { class: 'switch__track', 'aria-hidden': 'true' }, element('span', { class: 'switch__thumb' })),
    switchLabel,
  );
  const removed = element('span', { class: 'rule-state__text' }, 'Removed');
  const notSaved = badge('warning', 'Not saved');
  const bar = element('div', { class: 'hits__bar' });
  const count = element('span', { class: 'hits__count' });
  const row = element(
    'tr',
    null,
    element('td', null, id),
    ruleset,
    element('td', null, element('div', { class: 'rule-state' }, control, removed, notSaved)),
    element(
      'td',
      { class: 'numeric' },
      element('div', { class: 'hits' }, element('div', { class: 'hits__track', 'aria-hidden': 'true' }, bar), count),
    ),
  );

  return {
    element: row,
    update(rule, mostHits) {
      current = rule;
      const extra = rule.ruleset === 'extra';
      id.textContent = ruleId(rule);
      ruleset.textContent = RULESET_LABELS[rule.ruleset] ?? rule.ruleset;
      control.hidden = rule.ruleset === 'removed';
      removed.hidden = !control.hidden;
      control.setAttribute('aria-checked', String(!rule.disabledNow));
      control.setAttribute('aria-label', rule.id);
      control.disabled = extra;
      control.title = extra ? 'To stop an extra rule, remove it on the Settings tab.' : '';
      switchLabel.textContent = rule.disabledNow ? 'Off' : 'On';
      notSaved.hidden = !rule.changed;
      bar.style.width = `${(rule.hits / mostHits) * 100}%`;
      count.textContent = formatNumber(rule.hits);
    },
  };
}
