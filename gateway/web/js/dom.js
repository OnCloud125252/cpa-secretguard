// Builds DOM nodes. Text always goes in as text nodes, never as HTML, so data
// from the server cannot add markup.

export function element(tag, properties, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(properties ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name === 'value') node.value = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...childNodes(children));
  return node;
}

export function replaceContent(node, ...children) {
  node.replaceChildren(...childNodes(children));
}

function childNodes(children) {
  return children
    .flat(Infinity)
    .filter((child) => child !== undefined && child !== null && child !== false)
    .map((child) => (child instanceof Node ? child : document.createTextNode(String(child))));
}

export function cardHeader(title, aside) {
  return element(
    'header',
    { class: 'card__header' },
    element('h2', { class: 'card__title' }, title),
    aside ? element('div', { class: 'card__aside' }, aside) : null,
  );
}

export function card(title, aside, ...body) {
  return element('section', { class: 'card' }, cardHeader(title, aside), ...body);
}

export function badge(kind, text) {
  return element('span', { class: `badge${kind ? ` badge--${kind}` : ''}` }, text);
}

export function alert(kind, title, text, action) {
  return element(
    'div',
    { class: `alert alert--${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    element(
      'div',
      null,
      element('p', { class: 'alert__title' }, title),
      text || action ? element('p', null, text ?? '', text && action ? ' ' : null, action) : null,
    ),
  );
}

export function rows(entries) {
  return element(
    'dl',
    { class: 'rows' },
    entries.map(({ label, value, title, stacked }) =>
      element(
        'div',
        { class: `row${stacked ? ' row--stacked' : ''}`, title },
        element('dt', { class: 'row__label' }, label),
        element('dd', { class: 'row__value' }, value),
      ),
    ),
  );
}

// A file path that may break after each slash, never inside a name.
export function breakablePath(path) {
  const parts = path.split('/');
  return element(
    'code',
    { class: 'path' },
    parts.flatMap((part, index) => (index < parts.length - 1 ? [`${part}/`, element('wbr')] : [part])),
  );
}

// createPinSlot returns a place for a chip that shows a pinned chart time,
// with a button that clears it. The chip changes only when the time changes,
// so a refresh keeps focus on its button.
export function createPinSlot(format, onClear) {
  const slot = element('span', { class: 'pin-slot' });
  let shown = null;
  return {
    element: slot,
    set(pinned) {
      if ((pinned?.from ?? null) === (shown?.from ?? null) && (pinned?.to ?? null) === (shown?.to ?? null)) return;
      shown = pinned;
      if (!pinned) {
        replaceContent(slot);
        return;
      }
      const label = format(pinned);
      const hadFocus = slot.contains(document.activeElement);
      const clear = element('button', { class: 'pin-chip__clear', type: 'button', 'aria-label': `Clear ${label}`, title: 'Show all again', onclick: onClear }, '×');
      replaceContent(slot, element('span', { class: 'pin-chip' }, element('span', { class: 'pin-chip__label' }, label), clear));
      if (hadFocus) clear.focus();
    },
  };
}
