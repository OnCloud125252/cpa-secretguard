import { element, replaceContent } from './dom.js';

// One tooltip for the whole page. It is fixed to the window, so a table that
// scrolls sideways does not clip it, and it is not part of a row, so a refresh
// that makes the row again does not close it under the pointer.

const TOOLTIP_ID = 'page-tooltip';
const GAP = 6;
const MARGIN = 8;

const contents = new WeakMap();
let bubble = null;
let current = null;

// withTooltip makes trigger show the nodes that content returns, on hover and
// on keyboard focus. The trigger must be focusable.
export function withTooltip(trigger, content) {
  contents.set(trigger, content);
  trigger.setAttribute('aria-describedby', TOOLTIP_ID);
  trigger.classList.add('tooltip-trigger');
  start();
  return trigger;
}

function start() {
  if (bubble) return;
  bubble = element('div', { class: 'tooltip', id: TOOLTIP_ID, role: 'tooltip' });
  bubble.hidden = true;
  document.body.append(bubble);
  document.addEventListener('pointerover', (event) => {
    const trigger = triggerOf(event.target);
    if (trigger) show(trigger);
  });
  document.addEventListener('pointerout', (event) => {
    // Moving onto the bubble keeps it open, so its text can be selected.
    if (current && !triggerOf(event.relatedTarget) && !bubble.contains(event.relatedTarget)) hide();
  });
  bubble.addEventListener('pointerleave', (event) => {
    if (!triggerOf(event.relatedTarget)) hide();
  });
  document.addEventListener('focusin', (event) => {
    const trigger = triggerOf(event.target);
    if (trigger) show(trigger);
    else hide();
  });
  document.addEventListener('focusout', (event) => {
    if (!triggerOf(event.relatedTarget)) hide();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && current) hide();
  });
  // The bubble is fixed to the window: after a scroll it would point at
  // nothing.
  window.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide);
}

// tooltipOpen tells whether a tooltip shows now, so that Escape closes only
// the tooltip and nothing else.
export function tooltipOpen() {
  return Boolean(bubble && !bubble.hidden);
}

function triggerOf(target) {
  let node = target instanceof Element ? target : null;
  while (node && !contents.has(node)) node = node.parentElement;
  return node;
}

function show(trigger) {
  if (current === trigger && !bubble.hidden) return;
  current = trigger;
  replaceContent(bubble, contents.get(trigger)());
  bubble.hidden = false;
  place(trigger);
}

function hide() {
  current = null;
  if (bubble) bubble.hidden = true;
}

// place puts the bubble below the trigger, or above it when there is no room
// below, and keeps it inside the window.
function place(trigger) {
  const anchor = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = bubble;
  const left = Math.min(Math.max(anchor.left, MARGIN), window.innerWidth - width - MARGIN);
  const below = anchor.bottom + GAP;
  const top = below + height > window.innerHeight - MARGIN ? Math.max(MARGIN, anchor.top - GAP - height) : below;
  // Set through CSSOM: the page's Content Security Policy blocks style attributes.
  bubble.style.left = `${Math.round(left)}px`;
  bubble.style.top = `${Math.round(top)}px`;
}
