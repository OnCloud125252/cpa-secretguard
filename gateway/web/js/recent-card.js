import { alert, badge, breakablePath, cardHeader, createPinSlot, element, replaceContent } from './dom.js';
import { formatAgo, formatNumber, formatTime, formatWindow } from './format.js';
import { t } from './locale.js';
import { droppedText, exposure, filterItems, maskedValue, missReason, pinnedBeforeList, sameWindow, searchQuery, seenIn, shortId, STATES, stateOf, suggestedRule, withState } from './recent-model.js';
import { withTooltip } from './tooltip.js';

const COLUMNS = 6;

function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

function countText(count, exposed, notReplaced) {
  const parts = [t(plural(count, 'value', 'values'), `${formatNumber(count)} 個值`, `${formatNumber(count)} 个值`)];
  if (exposed > 0) parts.push(t(`${formatNumber(exposed)} sent unchanged`, `${formatNumber(exposed)} 個原樣送出`, `${formatNumber(exposed)} 个原样送出`));
  if (notReplaced > 0) parts.push(t(`${formatNumber(notReplaced)} not replaced`, `${formatNumber(notReplaced)} 個未取代`, `${formatNumber(notReplaced)} 个未替换`));
  return parts.join(t(', ', '，', '，'));
}

// idText names a value without a placeholder as the webhooks name it.
function idText(item) {
  return `ID ${shortId(item)}`;
}

function idTitle() {
  return t(
    'The ID names this value in webhook messages. Search it to find this row.',
    '此 ID 在 Webhook 訊息中代表這個值。搜尋它就能找到這一列。',
    '此 ID 在 Webhook 讯息中代表这个值。搜寻它就能找到这一列。',
  );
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
  const cardElement = element('section', { class: 'card', id: 'recent-secrets', tabindex: '-1' }, cardHeader(t('Recent secrets', '最近的機密', '最近的机密'), aside), intro, body);

  const searchInput = element('input', {
    class: 'input',
    type: 'search',
    placeholder: t('Find a placeholder, an ID, or a rule', '尋找佔位符、ID 或規則', '寻找占位符、ID 或规则'),
    'aria-label': t('Find a placeholder, an ID, or a rule', '尋找佔位符、ID 或規則', '寻找占位符、ID 或规则'),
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
  const stateFilter = element('div', { class: 'segmented recent__states', role: 'group', 'aria-label': t('Show rows by state', '依狀態顯示列', '依状态显示列') }, stateButtons);
  const pinSlot = createPinSlot(formatWindow, onClearPin);
  const forgetAllButton = element('button', { class: 'button button--small button--ghost button--danger', type: 'button', onclick: () => forget({ all: true }) }, t('Forget all', '全部清除', '全部清除'));
  const hideButton = element('button', { class: 'button button--small', type: 'button', onclick: hide }, t('Hide', '隱藏', '隐藏'));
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
            element('th', { scope: 'col' }, t('Secret', '機密', '机密')),
            element('th', { scope: 'col' }, t('State', '狀態', '状态')),
            element('th', { scope: 'col', class: 'column--placeholder' }, t('Placeholder', '佔位符', '占位符')),
            element('th', { scope: 'col' }, t('Rule', '規則', '规则')),
            element('th', { scope: 'col', class: 'column--seen' }, t('Last seen', '最後出現', '最后出现')),
            element('th', { scope: 'col' }, element('span', { class: 'visually-hidden' }, t('Actions', '動作', '动作'))),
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
      t('The plugin keeps no list of secrets. Turn on ', '外掛未保留機密清單。開啟 ', '插件未保留机密清单。开启 '),
      element('code', null, 'show_recent_secrets'),
      t(' to see which secrets it replaced, and which went to the model API unchanged. ', '，即可查看它取代了哪些機密，以及哪些原樣送到模型 API。', '，即可查看它替换了哪些机密，以及哪些原样送到模型 API。'),
      element('button', { class: 'link-button', type: 'button', onclick: onOpenSettings }, t('Open the settings', '開啟設定', '开启设置')),
    ),
  );
  const hiddenView = element(
    'div',
    { class: 'card__body recent__hidden' },
    element('p', { class: 'recent__text' }, t('The values are hidden. Show them only where nobody else can see your screen.', '這些值已隱藏。請只在沒有其他人能看到螢幕時顯示。', '这些值已隐藏。请只在没有其他人能看到荧幕时显示。')),
    element('button', { class: 'button', type: 'button', onclick: reveal }, t('Show the list', '顯示清單', '显示清单')),
  );
  replaceContent(
    intro,
    t(
      'The secrets that the plugin replaced since the list started, and the values that its watch rules found but no rule replaced, with only the first and last characters of each. ',
      '清單開始後外掛取代的機密，以及監看規則找到但沒有規則取代的值。每個值只顯示前後幾個字元。',
      '清单开始后插件替换的机密，以及监看规则找到但没有规则替换的值。每个值只显示前后几个字元。',
    ),
    t('Each client key gets its own placeholders, so one value can have more than one row. ', '每個用戶端金鑰有自己的佔位符，因此同一個值可能有多列。', '每个用户端密钥有自己的占位符，因此同一个值可能有多列。'),
    t('The list is in the memory of the plugin only, and starts empty after each restart.', '清單只存在外掛的記憶體中，每次重新啟動後都會清空。', '清单只存在插件的内存中，每次重新启动后都会清空。'),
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
      aside.textContent = t('Off', '已關閉', '已关闭');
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
    replaceContent(notice, error ? element('div', { class: 'card__body card__body--notice' }, alert('warning', t('The list cannot be loaded', '無法載入清單', '无法加载清单'), error)) : null);
    if (!list) {
      toolbarText.textContent = '';
      forgetAllButton.disabled = true;
      setEmpty(error ? t('The list is not loaded.', '清單尚未載入。', '清单尚未加载。') : t('Loading…', '載入中…', '加载中…'));
      return;
    }
    const items = list.items ?? [];
    if (!sameWindow(listWindow, pinned)) {
      // The marks of the pinned time come with the next answer.
      toolbarText.textContent = '';
      setEmpty(t('Loading…', '載入中…', '加载中…'));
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
    toolbarText.textContent =
      (query || pinned || state !== 'all') && items.length > 0
        ? t(`${formatNumber(visible.length)} of ${formatNumber(items.length)} shown`, `顯示 ${formatNumber(visible.length)} / ${formatNumber(items.length)} 列`, `显示 ${formatNumber(visible.length)} / ${formatNumber(items.length)} 列`)
        : '';
    forgetAllButton.disabled = items.length === 0;
    if (items.length === 0) {
      setEmpty(
        list.since
          ? t(`No secret since the list started, at ${formatTime(list.since)}.`, `清單自 ${formatTime(list.since)} 開始以來沒有機密。`, `清单自 ${formatTime(list.since)} 开始以来没有机密。`)
          : t('No secret yet.', '目前還沒有機密。', '目前还没有机密。'),
      );
      return;
    }
    if (pinnedBeforeList(pinned, sinceSeconds)) {
      toolbarText.textContent = '';
      setEmpty(
        t(
          `The list started at ${formatTime(list.since)}, after this time, so it has no data for it. The Rules table below shows the rules of this time.`,
          `清單在此時間之後的 ${formatTime(list.since)} 才開始，因此沒有此時間的資料。下方的「規則」表格會顯示此時間的規則。`,
          `清单在此时间之后的 ${formatTime(list.since)} 才开始，因此没有此时间的数据。下方的「规则」表格会显示此时间的规则。`,
        ),
      );
      return;
    }
    // A range that starts before the list shows the part that the list has.
    if (pinned && pinned.from < sinceSeconds) {
      toolbarText.textContent = t(
        `${toolbarText.textContent}. The list has only the part after ${formatTime(list.since)}.`,
        `${toolbarText.textContent}。清單只有 ${formatTime(list.since)} 之後的部分。`,
        `${toolbarText.textContent}。清单只有 ${formatTime(list.since)} 之后的部分。`,
      );
    }
    if (visible.length === 0 && state !== 'all' && !query && !pinned) {
      const label = STATES.find((option) => option.key === state).label;
      setEmpty(t(`No row is ${label.toLowerCase()}.`, `沒有「${label}」的列。`, `没有「${label}」的列。`));
      return;
    }
    if (visible.length === 0 && pinned && !query) {
      setEmpty(t(`No request held a secret of the list at ${formatWindow(pinned)}.`, `${formatWindow(pinned)} 沒有請求包含清單中的機密。`, `${formatWindow(pinned)} 没有请求包含清单中的机密。`));
      return;
    }
    if (visible.length === 0) {
      setEmpty(
        query?.kind === 'placeholder'
          ? t(
              'No secret in the list has this placeholder. The list starts empty after each restart, and drops the rows seen least recently when it is full.',
              '清單中沒有機密使用此佔位符。清單在每次重新啟動後會清空，滿了會移除最久未出現的列。',
              '清单中没有机密使用此占位符。清单在每次重新启动后会清空，满了会移除最久未出现的列。',
            )
          : t('No secret in the list has a rule with this ID.', '清單中沒有機密來自此 ID 的規則。', '清单中没有机密来自此 ID 的规则。'),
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
        return link(t('Turn on rule', '開啟規則', '开启规则'), t('Opens the Settings tab with this rule turned on, to save.', '開啟「設定」分頁並開啟此規則，待你儲存。', '开启「设置」标签页并开启此规则，待你保存。'), () =>
          onTurnOnRule(item.rule),
        );
      case 'too_short':
        return link(t('Open the settings', '開啟設定', '开启设置'), t('Change min_length on the Settings tab.', '在「設定」分頁變更 min_length。', '在「设置」标签页变更 min_length。'), onOpenSettings);
      default: {
        const rule = suggestedRule(item);
        if (!rule) return null;
        return link(
          t('Add a rule', '新增規則', '新增规则'),
          t(
            `Opens the Settings tab with an extra replace rule for the values after ${item.context}, to check and save.`,
            `開啟「設定」分頁並加入額外的取代規則，用來取代 ${item.context} 之後的值，待你檢查並儲存。`,
            `开启「设置」标签页并加入额外的替换规则，用来替换 ${item.context} 之后的值，待你检查并保存。`,
          ),
          () => onAddRule(rule),
        );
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
            t(plural(item.length, 'character', 'characters'), `${formatNumber(item.length)} 個字元`, `${formatNumber(item.length)} 个字元`),
            item.context ? [t(', after ', '，位於 ', '，位于 '), element('code', { class: 'recent__context' }, item.context), t('', ' 之後', ' 之后')] : null,
          ),
          // On narrow screens the Placeholder column is hidden, and the
          // placeholder, or the ID of a value without one, shows here.
          element('code', { class: 'recent__placeholder-inline' }, item.placeholder || idText(item)),
        ),
      ),
      element('td', null, stateCell(item)),
      element(
        'td',
        { class: 'column--placeholder' },
        item.placeholder
          ? element('code', null, item.placeholder)
          : element(
              'div',
              { class: 'recent__no-placeholder' },
              element(
                'span',
                { class: 'recent__none', title: t('No placeholder: the value went to the model API as it is.', '沒有佔位符：此值已原樣送到模型 API。', '没有占位符：此值已原样送到模型 API。') },
                t('None', '無', '无'),
              ),
              element('code', { class: 'recent__id', title: idTitle() }, idText(item)),
            ),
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
                  title: t(
                    'For a value that is not a secret. Opens the Settings tab with this rule turned off, to save.',
                    '用於不是機密的值。開啟「設定」分頁並關閉此規則，待你儲存。',
                    '用于不是机密的值。开启「设置」标签页并关闭此规则，待你保存。',
                  ),
                  onclick: () => onTurnOffRule(item.rule),
                },
                t('Turn off rule', '關閉規則', '关闭规则'),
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
          element(
            'span',
            {
              title: t(
                `Last seen ${formatTime(item.last_seen)}. First seen ${formatTime(item.first_seen)}.`,
                `最後出現：${formatTime(item.last_seen)}。首次出現：${formatTime(item.first_seen)}。`,
                `最后出现：${formatTime(item.last_seen)}。首次出现：${formatTime(item.first_seen)}。`,
              ),
            },
            seen,
          ),
          element('span', { class: 'recent__length' }, t(`in ${plural(item.requests, 'request', 'requests')}`, `出現在 ${formatNumber(item.requests)} 個請求`, `出现在 ${formatNumber(item.requests)} 个请求`)),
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
                  title: t(
                    'Hide this value, and skip it from now on until the list is turned off or CLIProxyAPI restarts.',
                    '隱藏此值，並在清單關閉或 CLIProxyAPI 重新啟動前略過它。',
                    '隐藏此值，并在清单关闭或 CLIProxyAPI 重新启动前略过它。',
                  ),
                  onclick: () => dismiss(item.id),
                },
                t('Not a secret', '不是機密', '不是机密'),
              )
            : element(
                'button',
                {
                  class: 'button button--ghost button--small',
                  type: 'button',
                  'aria-label': t(`Forget ${item.placeholder}`, `清除 ${item.placeholder}`, `清除 ${item.placeholder}`),
                  onclick: () => forget({ id: item.id }),
                },
                t('Forget', '清除', '清除'),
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
      element('button', { class: 'recent__why', type: 'button' }, badge('warning', t('Not replaced', '未取代', '未替换')), element('span', { class: 'recent__why-mark recent__why-mark--warning', 'aria-hidden': 'true' }, '?')),
      () => missDetails(item),
    );
  }
  if (!item.exposed) return badge('success', t('Replaced', '已取代', '已替换'));
  const explained = exposure(item);
  const trigger = withTooltip(
    element('button', { class: 'recent__why', type: 'button' }, badge('error', t('Sent unchanged', '原樣送出', '原样送出')), element('span', { class: 'recent__why-mark', 'aria-hidden': 'true' }, '?')),
    () => exposureDetails(item, explained),
  );
  return trigger;
}

function exposureDetails(item, explained) {
  return [
    element('p', { class: 'tooltip__title' }, t('Why the model API got this secret', '模型 API 為何收到此機密', '模型 API 为何收到此机密')),
    element(
      'dl',
      { class: 'tooltip__rows' },
      element('dt', null, t('Where', '位置', '位置')),
      element(
        'dd',
        null,
        explained.fields.length
          ? explained.fields.map((field, index) => [
              index ? t(', ', '、', '、') : '',
              field.label,
              t(' (', '（', '（'),
              field.names.map((name, nameIndex) => [nameIndex ? t(', ', '、', '、') : '', element('code', null, name)]),
              t(')', '）', '）'),
            ])
          : t('A signed field', '簽章欄位', '签章字段'),
        t(', which the client sent back as history.', '，由用戶端當成歷程送回。', '，由用户端当成历程送回。'),
      ),
      element('dt', null, t('Why unchanged', '為何未變更', '为何未变更')),
      element(
        'dd',
        null,
        explained.fields.length
          ? explained.fields.map((field) => field.why).join(t(' ', '', ''))
          : t('The provider checks this field, so the plugin cannot change it.', '供應商會檢查此欄位，因此外掛無法變更它。', '供应商会检查此字段，因此插件无法变更它。'),
      ),
      element('dt', null, t('How it got there', '如何送出', '如何送出')),
      element(
        'dd',
        null,
        t(
          'The model saw the whole value in an earlier turn, before the plugin replaced it: before the plugin was installed, while it was not loaded, or while no rule matched the value.',
          '模型在先前的對話中看過完整的值，當時外掛還沒取代它。可能是外掛尚未安裝、尚未載入，或沒有規則符合此值。',
          '模型在先前的对话中看过完整的值，当时插件还没替换它。可能是插件尚未安装、尚未加载，或没有规则符合此值。',
        ),
      ),
      element('dt', null, t('First sent', '首次送出', '首次送出')),
      element('dd', null, formatTime(item.exposed_at)),
    ),
    element(
      'p',
      { class: 'tooltip__action' },
      t(
        'Rotate this secret. Then start a new session, so the client stops sending the old text, and forget this row.',
        '請輪替此機密。接著開始新工作階段，讓用戶端不再送出舊文字，再清除這一列。',
        '请轮替此机密。接着开始新工作阶段，让用户端不再送出旧文字，再清除这一列。',
      ),
    ),
  ];
}

function missDetails(item) {
  const reason = missReason(item);
  return [
    element('p', { class: 'tooltip__title' }, t('This value went to the model API as it is', '此值已原樣送到模型 API', '此值已原样送到模型 API')),
    element(
      'dl',
      { class: 'tooltip__rows' },
      element('dt', null, t('Why listed', '列出原因', '列出原因')),
      element('dd', null, reason.why),
      item.context ? [element('dt', null, t('Key name', '鍵名', '键名')), element('dd', null, element('code', null, item.context))] : null,
      element('dt', null, t('Why not replaced', '未取代原因', '未替换原因')),
      element(
        'dd',
        null,
        t(
          'No secret rule that is on replaces it. A watch value is only listed, so a wrong match does not change the prompt.',
          '沒有已開啟的機密規則會取代它。監看到的值只會列出，因此誤判不會變更提示。',
          '没有已开启的机密规则会替换它。监看到的值只会列出，因此误判不会变更提示。',
        ),
      ),
    ),
    element(
      'p',
      { class: 'tooltip__action tooltip__action--warning' },
      t(`If it is a secret, rotate it. ${reason.fix} If it is not, mark it as not a secret.`, `若它是機密，請輪替它。${reason.fix}若不是，請標示為不是機密。`, `若它是机密，请轮替它。${reason.fix}若不是，请标示为不是机密。`),
    ),
  ];
}

function emptyRow(text) {
  return element('tr', null, element('td', { class: 'table__empty recent__empty', colspan: COLUMNS }, text));
}
