import { alert, badge, breakablePath, cardHeader, createPinSlot, element, replaceContent } from './dom.js';
import { formatAgo, formatNumber, formatTime, formatWindow } from './format.js';
import { droppedText, exposure, filterItems, maskedValue, missReason, pinnedBeforeList, sameWindow, searchQuery, seenIn, STATES, stateOf, suggestedRule, withState } from './recent-model.js';
import { withTooltip } from './tooltip.js';

const COLUMNS = 6;

function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

function countText(count, exposed, notReplaced) {
  const parts = [plural(count, 'value', 'values')];
  if (exposed > 0) parts.push(`${formatNumber(exposed)} sent unchanged`);
  if (notReplaced > 0) parts.push(`${formatNumber(notReplaced)} not replaced`);
  return parts.join(', ');
}

// createRecentCard returns the Recent secrets card. The page loads the list
// only after a person asks to see it, and drops it on Hide, so the parts of
// secrets are not on screen or in the tab by default.
export function createRecentCard({ client, onOpenSettings, onTurnOffRule, onTurnOnRule, onAddRule, onClearPin }) {
  let status = null;
  let state = 'all';
  let pinned = null;
  let list = null;
  // listWindow is the pinned time that the list was asked for, or null.
  let listWindow = null;
  // loadAgain asks for the list again when a pin changes during a load.
  let loadAgain = false;
  let shown = false;
  let loading = false;
  let error = '';
  let query = null;
  // renderedRows names the rows on screen. The rows change only when it
  // changes, so a refresh keeps keyboard focus on a row button.
  let renderedRows = '';

  const aside = element('span');
  const intro = element('p', { class: 'card__intro' });
  const body = element('div');
  const cardElement = element('section', { class: 'card', id: 'recent-secrets', tabindex: '-1' }, cardHeader('Recent secrets', aside), intro, body);

  const searchInput = element('input', {
    class: 'input',
    type: 'search',
    placeholder: 'Find a placeholder or a rule',
    'aria-label': 'Find a placeholder or a rule',
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: (event) => {
      query = searchQuery(event.target.value);
      renderTable();
    },
  });
  const toolbarText = element('span', { class: 'toolbar__text' });
  const stateButtons = STATES.map((option) =>
    element(
      'button',
      {
        class: 'segmented__button',
        type: 'button',
        'aria-pressed': String(option.key === state),
        onclick: () => {
          state = option.key;
          renderTable();
        },
      },
      option.label,
    ),
  );
  const stateFilter = element('div', { class: 'segmented recent__states', role: 'group', 'aria-label': 'Show rows by state' }, stateButtons);
  const pinSlot = createPinSlot(formatWindow, onClearPin);
  const forgetAllButton = element('button', { class: 'button button--small button--ghost button--danger', type: 'button', onclick: () => forget({ all: true }) }, 'Forget all');
  const hideButton = element('button', { class: 'button button--small', type: 'button', onclick: hide }, 'Hide');
  const tableBody = element('tbody');
  const notice = element('div');
  const droppedNote = element('p', { class: 'card__intro recent__dropped', hidden: true });
  const listView = element(
    'div',
    null,
    element('div', { class: 'toolbar' }, searchInput, stateFilter, pinSlot.element, toolbarText, element('span', { class: 'toolbar__end recent__actions' }, forgetAllButton, hideButton)),
    notice,
    droppedNote,
    element(
      'div',
      { class: 'table-wrap' },
      element(
        'table',
        { class: 'table table--recent' },
        element(
          'thead',
          null,
          element(
            'tr',
            null,
            element('th', { scope: 'col' }, 'Secret'),
            element('th', { scope: 'col' }, 'State'),
            element('th', { scope: 'col', class: 'column--placeholder' }, 'Placeholder'),
            element('th', { scope: 'col' }, 'Rule'),
            element('th', { scope: 'col', class: 'column--seen' }, 'Last seen'),
            element('th', { scope: 'col' }, element('span', { class: 'visually-hidden' }, 'Actions')),
          ),
        ),
        tableBody,
      ),
    ),
  );

  async function load() {
    if (loading) {
      loadAgain = true;
      return;
    }
    loading = true;
    const asked = pinned;
    try {
      const next = await client.recent(asked);
      // A Hide during the request wins: the answer is dropped.
      if (shown) {
        list = next;
        listWindow = asked;
      }
      error = '';
    } catch (failure) {
      error = failure.message;
    } finally {
      loading = false;
    }
    render();
    if (loadAgain || !sameWindow(listWindow, pinned)) {
      loadAgain = false;
      if (shown) load();
    }
  }

  // takeList shows a list that a change returned. It has no marks of a
  // pinned time, so a pin asks for the list again.
  function takeList(next) {
    if (!shown) return;
    list = next;
    listWindow = null;
    if (pinned) load();
  }

  async function forget(target) {
    try {
      takeList(await client.forgetRecent(target));
      error = '';
    } catch (failure) {
      error = failure.message;
    }
    render();
    // The button that had focus is gone with its row.
    if (shown && !cardElement.contains(document.activeElement)) searchInput.focus();
  }

  async function dismiss(id) {
    try {
      takeList(await client.dismissRecent(id));
      error = '';
    } catch (failure) {
      error = failure.message;
    }
    render();
    if (shown && !cardElement.contains(document.activeElement)) searchInput.focus();
  }

  async function reveal() {
    shown = true;
    render();
    await load();
  }

  function hide() {
    forgetList();
    render();
  }

  function forgetList() {
    renderedRows = '';
    shown = false;
    list = null;
    listWindow = null;
    query = null;
    searchInput.value = '';
  }

  const offView = element(
    'div',
    { class: 'card__body' },
    element(
      'p',
      { class: 'recent__text' },
      'The plugin keeps no list of secrets. Turn on ',
      element('code', null, 'show_recent_secrets'),
      ' to see which secrets it replaced, and which went to the model API unchanged. ',
      element('button', { class: 'link-button', type: 'button', onclick: onOpenSettings }, 'Open the settings'),
    ),
  );
  const hiddenView = element(
    'div',
    { class: 'card__body recent__hidden' },
    element('p', { class: 'recent__text' }, 'The values are hidden. Show them only where nobody else can see your screen.'),
    element('button', { class: 'button', type: 'button', onclick: reveal }, 'Show the list'),
  );
  replaceContent(
    intro,
    'The secrets that the plugin replaced since the list started, and the values that its watch rules found but no rule replaced, with only the first and last characters of each. ',
    'Each client key gets its own placeholders, so one value can have more than one row. ',
    'The list is in the memory of the plugin only, and starts empty after each restart.',
  );

  // setView changes the body only when the view changes, so a refresh keeps
  // focus and the text in the search box.
  function setView(view) {
    if (body.firstChild !== view) replaceContent(body, view);
  }

  function render() {
    const summary = status?.recent_secrets;
    if (!summary?.enabled) {
      forgetList();
      aside.textContent = 'Off';
      intro.hidden = true;
      setView(offView);
      return;
    }
    const counted = shown && list ? list.items : null;
    aside.textContent = counted
      ? countText(counted.length, withState(counted, 'exposed').length, withState(counted, 'not_replaced').length)
      : countText(summary.count, summary.exposed, summary.not_replaced ?? 0);
    intro.hidden = false;
    if (!shown) {
      setView(hiddenView);
      return;
    }
    setView(listView);
    renderTable();
  }

  function renderTable() {
    replaceContent(notice, error ? element('div', { class: 'card__body card__body--notice' }, alert('warning', 'The list cannot be loaded', error)) : null);
    if (!list) {
      toolbarText.textContent = '';
      forgetAllButton.disabled = true;
      setEmpty(error ? 'The list is not loaded.' : 'Loading…');
      return;
    }
    const items = list.items ?? [];
    if (!sameWindow(listWindow, pinned)) {
      // The marks of the pinned time come with the next answer.
      toolbarText.textContent = '';
      setEmpty('Loading…');
      return;
    }
    const visible = withState(filterItems(seenIn(items, pinned), query), state);
    const dropped = droppedText(list.dropped, list.limits);
    droppedNote.textContent = dropped;
    droppedNote.hidden = !dropped;
    const sinceSeconds = list.since ? Math.floor(new Date(list.since).getTime() / 1000) : 0;
    pinSlot.set(pinned);
    stateButtons.forEach((button, index) => {
      const option = STATES[index];
      button.setAttribute('aria-pressed', String(option.key === state));
      const count = withState(items, option.key).length;
      button.textContent = option.key === 'all' ? option.label : `${option.label} ${formatNumber(count)}`;
    });
    // The card header has the count. The toolbar tells what a search, a
    // state or a pinned time hides.
    toolbarText.textContent = (query || pinned || state !== 'all') && items.length > 0 ? `${formatNumber(visible.length)} of ${formatNumber(items.length)} shown` : '';
    forgetAllButton.disabled = items.length === 0;
    if (items.length === 0) {
      setEmpty(list.since ? `No secret since the list started, at ${formatTime(list.since)}.` : 'No secret yet.');
      return;
    }
    if (pinnedBeforeList(pinned, sinceSeconds)) {
      toolbarText.textContent = '';
      setEmpty(`The list started at ${formatTime(list.since)}, after this time, so it has no data for it. The Rules table below shows the rules of this time.`);
      return;
    }
    // A range that starts before the list shows the part that the list has.
    if (pinned && pinned.from < sinceSeconds) toolbarText.textContent = `${toolbarText.textContent}. The list has only the part after ${formatTime(list.since)}.`;
    if (visible.length === 0 && state !== 'all' && !query && !pinned) {
      setEmpty(`No row is ${STATES.find((option) => option.key === state).label.toLowerCase()}.`);
      return;
    }
    if (visible.length === 0 && pinned && !query) {
      setEmpty(`No request held a secret of the list at ${formatWindow(pinned)}.`);
      return;
    }
    if (visible.length === 0) {
      setEmpty(
        query?.kind === 'placeholder'
          ? 'No secret in the list has this placeholder. The list starts empty after each restart, and drops the rows seen least recently when it is full.'
          : 'No secret in the list has a rule with this ID.',
      );
      return;
    }
    setRows(visible);
  }

  function setRows(visible) {
    const turnOff = new Set(visible.filter((item) => canTurnOff(item.rule)).map((item) => item.rule));
    // "2 min ago" changes with time, not only with the rows.
    const seen = visible.map((item) => formatAgo(item.last_seen, status.now));
    const key = JSON.stringify([visible, [...turnOff], seen]);
    if (key === renderedRows) return;
    renderedRows = key;
    replaceContent(tableBody, visible.map((item, index) => itemRow(item, turnOff.has(item.rule), seen[index])));
  }

  // ruleAction links a value that no rule replaced to the fix of its reason.
  function ruleAction(item) {
    if (stateOf(item) !== 'not_replaced') return null;
    const link = (label, title, onclick) => element('button', { class: 'link-button recent__link', type: 'button', title, onclick }, label);
    switch (item.not_replaced) {
      case 'rule_off':
        return link('Turn on rule', 'Opens the Settings tab with this rule turned on, to save.', () => onTurnOnRule(item.rule));
      case 'too_short':
        return link('Open the settings', 'Change min_length on the Settings tab.', onOpenSettings);
      default: {
        const rule = suggestedRule(item);
        if (!rule) return null;
        return link('Add a rule', `Opens the Settings tab with an extra replace rule for the values after ${item.context}, to check and save.`, () => onAddRule(rule));
      }
    }
  }

  function canTurnOff(id) {
    const rule = (status?.rules ?? []).find((candidate) => candidate.id === id);
    return Boolean(rule) && !rule.disabled && rule.ruleset !== 'extra' && rule.ruleset !== 'removed';
  }

  function setEmpty(text) {
    renderedRows = '';
    replaceContent(tableBody, emptyRow(text));
  }

  function itemRow(item, turnOff, seen) {
    const masked = maskedValue(item);
    return element(
      'tr',
      { class: item.exposed ? 'recent__row--exposed' : null },
      element(
        'td',
        null,
        element(
          'div',
          { class: 'recent__secret' },
          masked.shown ? element('code', { class: 'recent__value' }, masked.text) : element('span', { class: 'recent__hidden-value' }, masked.text),
          element(
            'span',
            { class: 'recent__length' },
            plural(item.length, 'character', 'characters'),
            item.context ? [', after ', element('code', { class: 'recent__context' }, item.context)] : null,
          ),
          // On narrow screens the Placeholder column is hidden, and the
          // placeholder shows here.
          item.placeholder ? element('code', { class: 'recent__placeholder-inline' }, item.placeholder) : null,
        ),
      ),
      element('td', null, stateCell(item)),
      element(
        'td',
        { class: 'column--placeholder' },
        item.placeholder ? element('code', null, item.placeholder) : element('span', { class: 'recent__none', title: 'No placeholder: the value went to the model API as it is.' }, 'None'),
      ),
      element(
        'td',
        null,
        element(
          'div',
          { class: 'recent__rule' },
          breakablePath(item.rule),
          ruleAction(item),
          turnOff && stateOf(item) !== 'not_replaced'
            ? element(
                'button',
                {
                  class: 'link-button recent__link',
                  type: 'button',
                  title: 'For a value that is not a secret. Opens the Settings tab with this rule turned off, to save.',
                  onclick: () => onTurnOffRule(item.rule),
                },
                'Turn off rule',
              )
            : null,
        ),
      ),
      element(
        'td',
        { class: 'column--seen' },
        element(
          'div',
          { class: 'recent__seen' },
          element('span', { title: `Last seen ${formatTime(item.last_seen)}. First seen ${formatTime(item.first_seen)}.` }, seen),
          element('span', { class: 'recent__length' }, `in ${plural(item.requests, 'request', 'requests')}`),
        ),
      ),
      element(
        'td',
        { class: 'recent__actions-cell' },
        stateOf(item) === 'not_replaced'
            ? element(
                'button',
                {
                  class: 'button button--ghost button--small',
                  type: 'button',
                  title: 'Hide this value, and skip it from now on until the list is turned off or CLIProxyAPI restarts.',
                  onclick: () => dismiss(item.id),
                },
                'Not a secret',
              )
            : element(
                'button',
                { class: 'button button--ghost button--small', type: 'button', 'aria-label': `Forget ${item.placeholder}`, onclick: () => forget({ id: item.id }) },
                'Forget',
              ),
      ),
    );
  }

  return {
    element: cardElement,
    update(nextStatus) {
      status = nextStatus;
      render();
      if (shown && status?.recent_secrets?.enabled) load();
    },
    // setPinned takes a pinned chart time, { from, to } in Unix seconds, or
    // null.
    setPinned(nextPinned) {
      pinned = nextPinned;
      if (!shown) return;
      if (list) renderTable();
      if (!sameWindow(listWindow, pinned)) load();
    },
    // showExposed moves to the card and shows only the secrets that went
    // upstream unchanged, for the alert about them. A search or a pinned time
    // could hide them, so both are cleared.
    async showExposed() {
      state = 'exposed';
      query = null;
      searchInput.value = '';
      if (pinned) onClearPin();
      cardElement.scrollIntoView({ block: 'start', behavior: 'smooth' });
      cardElement.focus({ preventScroll: true });
      if (shown) renderTable();
      else await reveal();
    },
  };
}

function stateCell(item) {
  if (stateOf(item) === 'not_replaced') {
    return withTooltip(
      element('button', { class: 'recent__why', type: 'button' }, badge('warning', 'Not replaced'), element('span', { class: 'recent__why-mark recent__why-mark--warning', 'aria-hidden': 'true' }, '?')),
      () => missDetails(item),
    );
  }
  if (!item.exposed) return badge('success', 'Replaced');
  const explained = exposure(item);
  const trigger = withTooltip(
    element('button', { class: 'recent__why', type: 'button' }, badge('error', 'Sent unchanged'), element('span', { class: 'recent__why-mark', 'aria-hidden': 'true' }, '?')),
    () => exposureDetails(item, explained),
  );
  return trigger;
}

function exposureDetails(item, explained) {
  return [
    element('p', { class: 'tooltip__title' }, 'Why the model API got this secret'),
    element(
      'dl',
      { class: 'tooltip__rows' },
      element('dt', null, 'Where'),
      element(
        'dd',
        null,
        explained.fields.length
          ? explained.fields.map((field, index) => [index ? ', ' : '', field.label, ' (', field.names.map((name, nameIndex) => [nameIndex ? ', ' : '', element('code', null, name)]), ')'])
          : 'A signed field',
        ', which the client sent back as history.',
      ),
      element('dt', null, 'Why unchanged'),
      element('dd', null, explained.fields.length ? explained.fields.map((field) => field.why).join(' ') : 'The provider checks this field, so the plugin cannot change it.'),
      element('dt', null, 'How it got there'),
      element(
        'dd',
        null,
        'The model saw the whole value in an earlier turn, before the plugin replaced it: before the plugin was installed, while it was not loaded, or while no rule matched the value.',
      ),
      element('dt', null, 'First sent'),
      element('dd', null, formatTime(item.exposed_at)),
    ),
    element('p', { class: 'tooltip__action' }, 'Rotate this secret. Then start a new session, so the client stops sending the old text, and forget this row.'),
  ];
}

function missDetails(item) {
  const reason = missReason(item);
  return [
    element('p', { class: 'tooltip__title' }, 'This value went to the model API as it is'),
    element(
      'dl',
      { class: 'tooltip__rows' },
      element('dt', null, 'Why listed'),
      element('dd', null, reason.why),
      item.context ? [element('dt', null, 'Key name'), element('dd', null, element('code', null, item.context))] : null,
      element('dt', null, 'Why not replaced'),
      element('dd', null, 'No secret rule that is on replaces it. A watch value is only listed, so a wrong match does not change the prompt.'),
    ),
    element('p', { class: 'tooltip__action tooltip__action--warning' }, `If it is a secret, rotate it. ${reason.fix} If it is not, mark it as not a secret.`),
  ];
}

function emptyRow(text) {
  return element('tr', null, element('td', { class: 'table__empty recent__empty', colspan: COLUMNS }, text));
}
