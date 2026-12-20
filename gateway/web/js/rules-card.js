import { historyFor } from './buckets.js';
import { badge, createPinSlot, element, replaceContent, setChildren } from './dom.js';
import { formatNumber, formatWindow } from './format.js';
import { t } from './locale.js';

const PREVIEW_COUNT = 12;
// The keys are ruleset values from the plugin. Other rulesets show their name.
const RULESET_LABELS = { extra: t('Extra rule', '額外規則', '额外规则'), removed: t('Removed', '已移除', '已移除') };
// The same order as the ranges of the Trends card.
const RANGES = [
  { key: '1h', label: t('1 h', '1 小時', '1 小时'), seconds: 3600, description: t('in the last hour', '最近 1 小時內', '最近 1 小时内') },
  { key: '6h', label: t('6 h', '6 小時', '6 小时'), seconds: 6 * 3600, description: t('in the last 6 hours', '最近 6 小時內', '最近 6 小时内') },
  { key: '24h', label: t('24 h', '24 小時', '24 小时'), seconds: 24 * 3600, description: t('in the last 24 hours', '最近 24 小時內', '最近 24 小时内') },
  { key: '48h', label: t('48 h', '48 小時', '48 小时'), seconds: 48 * 3600, description: t('in the last 48 hours', '最近 48 小時內', '最近 48 小时内') },
  { key: '7d', label: t('7 d', '7 天', '7 天'), seconds: 7 * 86400, description: t('in the last 7 days', '最近 7 天內', '最近 7 天内') },
  { key: '30d', label: t('30 d', '30 天', '30 天'), seconds: 30 * 86400, description: t('in the last 30 days', '最近 30 天內', '最近 30 天内') },
  { key: 'start', label: t('Since start', '自啟動起', '自启动起'), seconds: null, description: t('since the plugin started', '自外掛啟動以來', '自插件启动以来') },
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
    placeholder: t('Filter rule IDs', '篩選規則 ID', '筛选规则 ID'),
    'aria-label': t('Filter rule IDs', '篩選規則 ID', '筛选规则 ID'),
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
      element('h2', { class: 'card__title' }, t('Rules', '規則', '规则')),
      pinSlot.element,
      element('div', { class: 'segmented', role: 'group', 'aria-label': t('Time range of the rule counts', '規則計數的時間範圍', '规则计数的时间范围') }, rangeButtons),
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
            element('th', { scope: 'col' }, t('Rule', '規則', '规则')),
            element('th', { scope: 'col', class: 'column--source' }, t('Ruleset', '規則集', '规则集')),
            element('th', { scope: 'col' }, t('State', '狀態', '状态')),
            element('th', { scope: 'col', class: 'numeric' }, t('Secrets replaced', '已取代的機密', '已替换的机密')),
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
    return pinned ? t(`at ${formatWindow(pinned)}`, `於 ${formatWindow(pinned)}`, `于 ${formatWindow(pinned)}`) : range.description;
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
    aside.textContent = t(
      `${noun(totalHits, 'secret', 'secrets')} replaced by ${noun(rulesWithHits, 'rule', 'rules')} ${description()}`,
      `${description()}，${formatNumber(rulesWithHits)} 條規則取代了 ${formatNumber(totalHits)} 個機密`,
      `${description()}，${formatNumber(rulesWithHits)} 条规则替换了 ${formatNumber(totalHits)} 个机密`,
    );
    toggle.textContent = showAll ? t('Show the top rules', '只顯示前幾條規則', '只显示前几条规则') : t(`Show all ${formatNumber(all.length)} rules`, `顯示全部 ${formatNumber(all.length)} 條規則`, `显示全部 ${formatNumber(all.length)} 条规则`);
    toggle.setAttribute('aria-pressed', String(showAll));
    toggle.disabled = Boolean(filter.trim());

    const changed = all.filter((rule) => rule.changed).length;
    pending.hidden = changed === 0;
    replaceContent(
      pending,
      element(
        'p',
        { class: 'note' },
        t(`${formatNumber(changed)} ${changed === 1 ? 'rule change is' : 'rule changes are'} not saved. `, `${formatNumber(changed)} 項規則變更尚未儲存。`, `${formatNumber(changed)} 项规则变更尚未保存。`),
        element('button', { class: 'link-button', type: 'button', onclick: onOpenSettings }, t('Review and save on the Settings tab', '到「設定」分頁檢查並儲存', '到「设置」标签页检查并保存')),
      ),
    );

    const { shown, hidden } = visibleRows(all);
    if (shown.length === 0) {
      emptyCell.textContent = filter.trim()
        ? t('No rule ID matches the filter.', '沒有符合篩選條件的規則 ID。', '没有符合筛选条件的规则 ID。')
        : t(`No rule replaced a secret ${description()}.`, `${description()}，沒有規則取代任何機密。`, `${description()}，没有规则替换任何机密。`);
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
    footer.textContent = t(
      `${formatNumber(hidden)} more ${hidden === 1 ? 'rule' : 'rules'} replaced secrets. Use the filter, or show all rules.`,
      `另有 ${formatNumber(hidden)} 條規則取代了機密。請使用篩選，或顯示全部規則。`,
      `另有 ${formatNumber(hidden)} 条规则替换了机密。请使用筛选，或显示全部规则。`,
    );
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
  const removed = element('span', { class: 'rule-state__text' }, t('Removed', '已移除', '已移除'));
  const notSaved = badge('warning', t('Not saved', '未儲存', '未保存'));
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
      control.title = extra ? t('To stop an extra rule, remove it on the Settings tab.', '若要停用額外規則，請在「設定」分頁移除它。', '若要禁用额外规则，请在「设置」标签页移除它。') : '';
      switchLabel.textContent = rule.disabledNow ? t('Off', '關', '关') : t('On', '開', '开');
      notSaved.hidden = !rule.changed;
      bar.style.width = `${(rule.hits / mostHits) * 100}%`;
      count.textContent = formatNumber(rule.hits);
    },
  };
}
