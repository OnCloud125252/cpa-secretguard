import { alert, badge, cardHeader, createPinSlot, element, replaceContent } from './dom.js';
import { formatNumber, formatTime, formatWindow } from './format.js';
import { exposure, filterItems, maskedValue, pinnedTooOld, searchQuery, seenIn } from './recent-model.js';
import { withTooltip } from './tooltip.js';

const COLUMNS = 6;

function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

// idleText names how long the list keeps a secret, as "1 hour".
function idleText(seconds) {
  return seconds % 3600 === 0 ? plural(seconds / 3600, 'hour', 'hours') : plural(Math.round(seconds / 60), 'minute', 'minutes');
}

function countText(count, exposed) {
  const total = plural(count, 'secret', 'secrets');
  return exposed > 0 ? `${total}, ${formatNumber(exposed)} sent unchanged` : total;
}

// createRecentCard returns the Recent secrets card. The page loads the list
// only after a person asks to see it, and drops it on Hide, so the parts of
// secrets are not on screen or in the tab by default.
export function createRecentCard({ client, onOpenSettings, onTurnOffRule, onClearPin }) {
  let status = null;
  let pinned = null;
  let list = null;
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
  const pinSlot = createPinSlot(formatWindow, onClearPin);
  const forgetAllButton = element('button', { class: 'button button--small button--ghost button--danger', type: 'button', onclick: () => forget({ all: true }) }, 'Forget all');
  const hideButton = element('button', { class: 'button button--small', type: 'button', onclick: hide }, 'Hide');
  const tableBody = element('tbody');
  const notice = element('div');
  const listView = element(
    'div',
    null,
    element('div', { class: 'toolbar' }, searchInput, pinSlot.element, toolbarText, element('span', { class: 'toolbar__end recent__actions' }, forgetAllButton, hideButton)),
    notice,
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
            element('th', { scope: 'col', class: 'numeric column--requests' }, 'Requests'),
            element('th', { scope: 'col', class: 'column--seen' }, 'Last seen'),
          ),
        ),
        tableBody,
      ),
    ),
  );

  async function load() {
    if (loading) return;
    loading = true;
    try {
      const next = await client.recent();
      // A Hide during the request wins: the answer is dropped.
      if (shown) list = next;
      error = '';
    } catch (failure) {
      error = failure.message;
    } finally {
      loading = false;
    }
    render();
  }

  async function forget(target) {
    try {
      const next = await client.forgetRecent(target);
      if (shown) list = next;
      error = '';
    } catch (failure) {
      error = failure.message;
    }
    render();
    // The button that had focus is gone with its row.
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
    'The secrets that the plugin replaced in the last hour, with only the first and last characters of each. ',
    'Each client key gets its own placeholders, so one value can have more than one row. ',
    'The list is in the memory of the plugin only.',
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
    aside.textContent = countText(shown && list ? list.items.length : summary.count, shown && list ? list.items.filter((item) => item.exposed).length : summary.exposed);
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
    const visible = filterItems(seenIn(items, pinned), query);
    pinSlot.set(pinned);
    // The card header has the count. The toolbar tells what a search or a
    // pinned time hides.
    toolbarText.textContent = (query || pinned) && items.length > 0 ? `${formatNumber(visible.length)} of ${formatNumber(items.length)} shown` : '';
    forgetAllButton.disabled = items.length === 0;
    if (items.length === 0) {
      setEmpty('No secret in the last hour.');
      return;
    }
    const idleSeconds = list.idle_seconds ?? 3600;
    if (pinnedTooOld(pinned, Math.floor(new Date(status.now).getTime() / 1000), idleSeconds)) {
      setEmpty(`The list keeps only the last ${idleText(idleSeconds)}, so it has no data for this time. The Rules table below shows the rules of this time.`);
      return;
    }
    // A range that starts before the list keeps data shows the part it has.
    const partly = pinned && pinned.from < Math.floor(new Date(status.now).getTime() / 60000) * 60 - idleSeconds;
    if (partly) toolbarText.textContent = `${toolbarText.textContent}. The list has only the last ${idleText(idleSeconds)} of this time.`;
    if (visible.length === 0 && pinned && !query) {
      setEmpty(`No request held a secret of the list at ${formatWindow(pinned)}.`);
      return;
    }
    if (visible.length === 0) {
      const idle = idleText(idleSeconds);
      setEmpty(
        query?.kind === 'placeholder'
          ? `No secret in the list has this placeholder. The list keeps a secret for ${idle} after the last request that held it, and starts empty after each restart.`
          : 'No secret in the list has a rule with this ID.',
      );
      return;
    }
    setRows(visible);
  }

  function setRows(visible) {
    const turnOff = new Set(visible.filter((item) => canTurnOff(item.rule)).map((item) => item.rule));
    const key = JSON.stringify([visible, [...turnOff]]);
    if (key === renderedRows) return;
    renderedRows = key;
    replaceContent(tableBody, visible.map((item) => itemRow(item, turnOff.has(item.rule))));
  }

  function canTurnOff(id) {
    const rule = (status?.rules ?? []).find((candidate) => candidate.id === id);
    return Boolean(rule) && !rule.disabled && rule.source !== 'extra' && rule.source !== 'removed';
  }

  function setEmpty(text) {
    renderedRows = '';
    replaceContent(tableBody, emptyRow(text));
  }

  function itemRow(item, turnOff) {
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
          element('span', { class: 'recent__length' }, plural(item.length, 'character', 'characters')),
        ),
      ),
      element('td', null, stateCell(item)),
      element('td', { class: 'column--placeholder' }, element('code', null, item.placeholder)),
      element(
        'td',
        null,
        element(
          'div',
          { class: 'recent__rule' },
          element('code', null, item.rule),
          turnOff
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
      element('td', { class: 'numeric column--requests' }, formatNumber(item.requests)),
      element(
        'td',
        { class: 'column--seen' },
        element(
          'div',
          { class: 'recent__seen' },
          element('span', { title: `First seen ${formatTime(item.first_seen)}` }, formatTime(item.last_seen)),
          element(
            'button',
            { class: 'button button--ghost button--small', type: 'button', 'aria-label': `Forget ${item.placeholder}`, onclick: () => forget({ id: item.id }) },
            'Forget',
          ),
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
      if (shown && list) renderTable();
    },
    // show moves to the card and shows the list, for the alert about secrets
    // that went upstream unchanged.
    async show() {
      cardElement.scrollIntoView({ block: 'start', behavior: 'smooth' });
      cardElement.focus({ preventScroll: true });
      if (!shown) await reveal();
    },
  };
}

function stateCell(item) {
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

function emptyRow(text) {
  return element('tr', null, element('td', { class: 'table__empty recent__empty', colspan: COLUMNS }, text));
}
