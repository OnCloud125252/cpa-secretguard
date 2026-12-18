import { historyFor, rebucket } from './buckets.js';
import { createPinSlot, element } from './dom.js';
import { formatBytes, formatCompact, formatNumber, formatWindow } from './format.js';
import { fitZoom, panZoom, wheelFactor, zoomAround, zoomStep } from './zoom.js';

// Trend charts on uPlot. The page does not load the uPlot stylesheet: app.css
// styles every part of the charts.

const { uPlot } = globalThis;

const RANGES = [
  { key: '1h', label: '1 h', description: 'the last hour', seconds: 3600, step: 60 },
  { key: '6h', label: '6 h', description: 'the last 6 hours', seconds: 6 * 3600, step: 60 },
  { key: '24h', label: '24 h', description: 'the last 24 hours', seconds: 24 * 3600, step: 300 },
  { key: '48h', label: '48 h', description: 'the last 48 hours', seconds: 48 * 3600, step: 600 },
  // Above 48 hours, the hour history.
  { key: '7d', label: '7 d', description: 'the last 7 days', seconds: 7 * 86400, step: 3600 },
  { key: '30d', label: '30 d', description: 'the last 30 days', seconds: 30 * 86400, step: 3 * 3600 },
];
const CHART_HEIGHT = 200;

// stepName names the seconds per point, as "minute", "10 minutes" or "3 hours".
function stepName(seconds) {
  if (seconds === 60) return 'minute';
  if (seconds === 3600) return 'hour';
  return seconds % 3600 === 0 ? `${seconds / 3600} hours` : `${seconds / 60} minutes`;
}
// The strips under the requests plot, from the top down: the minutes in which
// a secret went to the model API unchanged, and the minutes with blocked
// requests. A count of 1 on the request scale would hide at the bottom of the
// plot, so these requests show on strips of their own.
const REQUEST_STRIPS = ['exposed', 'blocked'];
const STRIP_SPACE = 12;
const STRIP_HEIGHT = 8;
// The opacity of a bucket with one request, when the busiest has many.
const STRIP_LIGHTEST = 0.35;
const MIB = 1024 * 1024;
// A press and release this many pixels apart or more is a drag, not a click.
const DRAG_DISTANCE = 5;

// zoomKeyHeld tells that a person holds Ctrl or ⌘. A trackpad pinch sets
// ctrlKey on its wheel events without a key press, so this tells the two
// apart.
let zoomKeyHeld = false;
const trackZoomKey = (event) => {
  zoomKeyHeld = event.ctrlKey || event.metaKey;
};
// The tests load this module in Node, which has no window.
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', trackZoomKey);
  window.addEventListener('keyup', trackZoomKey);
  window.addEventListener('blur', () => {
    zoomKeyHeld = false;
  });
}

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const pointFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function chartColors() {
  const styles = getComputedStyle(document.documentElement);
  const read = (name) => styles.getPropertyValue(name).trim();
  return {
    text: read('--text-tertiary'),
    grid: read('--border'),
    card: read('--bg-card'),
    font: read('--font'),
    scanned: read('--chart-scanned'),
    secrets: read('--chart-secrets'),
    blocked: read('--chart-blocked'),
    exposed: read('--chart-exposed'),
    memory: read('--chart-memory'),
    cache: read('--chart-cache'),
    free: read('--chart-free'),
    runtime: read('--chart-runtime'),
    total: read('--chart-total'),
    limit: read('--chart-limit'),
    stopClean: read('--chart-stop-clean'),
    stopUnclean: read('--chart-stop-unclean'),
    pinned: read('--primary'),
  };
}

// The areas of the memory chart, from the bottom up, and their swatches.
function withAreaColors(colors) {
  return {
    ...colors,
    // A hue per part, so stacked parts stay apart. The total line is in the
    // text color, so it does not merge with the requests part below it.
    memoryData: withAlpha(colors.limit, 0.7),
    memoryCache: withAlpha(colors.cache, 0.8),
    memoryRequests: withAlpha(colors.memory, 0.85),
    memoryFree: withAlpha(colors.free, 0.75),
    memoryRuntime: withAlpha(colors.runtime, 0.75),
  };
}

function withAlpha(hex, alpha) {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? [...value].map((digit) => digit + digit).join('') : value;
  const number = Number.parseInt(full, 16);
  return `rgba(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255}, ${alpha})`;
}

function verticalGradient(color, topAlpha) {
  return (plot) => {
    const { top, height } = plot.bbox;
    const gradient = plot.ctx.createLinearGradient(0, top, 0, top + height);
    gradient.addColorStop(0, withAlpha(color, topAlpha));
    gradient.addColorStop(1, withAlpha(color, 0));
    return gradient;
  };
}

function timeAxisValues(_plot, splits) {
  return splits.map((seconds) => {
    const date = new Date(seconds * 1000);
    return date.getHours() === 0 && date.getMinutes() === 0 ? dayFormat.format(date) : clockFormat.format(date);
  });
}

// The y axis is as wide as its longest label, so short labels leave no gutter.
function fitAxisToLabels(plot, values, axisIndex, cycle) {
  const axis = plot.axes[axisIndex];
  if (cycle > 1) return axis._size;
  const longest = (values ?? []).reduce((result, value) => (String(value).length > result.length ? String(value) : result), '');
  plot.ctx.font = axis.font[0];
  return Math.ceil(axis.gap + 6 + plot.ctx.measureText(longest).width / devicePixelRatio);
}

function baseOptions(colors, width) {
  const axis = {
    stroke: colors.text,
    font: `12px ${colors.font}`,
    grid: { stroke: colors.grid, width: 1 },
    ticks: { show: false },
    border: { show: false },
    gap: 8,
  };
  return {
    width,
    height: CHART_HEIGHT,
    // null on the right: uPlot makes room for half of the last time label.
    padding: [12, null, 0, 0],
    legend: { show: false },
    cursor: {
      y: false,
      // A drag selects a time range. A drag shorter than dist is a click.
      drag: { x: true, y: false, setScale: false, dist: DRAG_DISTANCE },
      // A double click resets the zoom of the page, not uPlot's own scale.
      bind: { dblclick: () => null },
      // Both charts show the same minute.
      sync: { key: 'secretguard-trends' },
      points: { size: 8, width: 2, fill: colors.card },
    },
    select: { show: true },
    axis,
  };
}

class TrendChart {
  constructor({ legend, build, describe, onPick, onSelect, onZoom, onPan, onResetZoom, height = CHART_HEIGHT, drawExtra = null, prepare = null }) {
    this.height = height;
    this.drawExtra = drawExtra;
    // prepare turns the data into the data of the plot for the shown items.
    this.prepare = prepare;
    // shown holds the keys of the legend items on the plot, or null for all.
    this.shown = null;
    this.legendItems = legend.map((item) => {
      const value = element('span', { class: 'trend__value' }, '-');
      const key = item.key ?? item.color;
      const button = element(
        'button',
        {
          class: 'trend__toggle',
          type: 'button',
          'aria-pressed': 'true',
          title: [item.title, 'Click to show only this. ⌘ or Ctrl + click to add or remove it.'].filter(Boolean).join('\n\n'),
          onclick: (event) => this.toggleItem(key, event.metaKey || event.ctrlKey),
        },
        element('span', { class: `trend__swatch trend__swatch--${item.swatch}`, 'data-series': item.color }),
        element('span', { class: 'trend__label' }, item.label),
        value,
      );
      return { ...item, key, value, button };
    });
    this.time = element('span', { class: 'trend__time' });
    this.heading = element('h3', { class: 'trend__title' });
    this.plotHost = element('div', { class: 'trend__plot', role: 'img' });
    this.stopsCount = element('span', { class: 'trend__value' });
    this.stopsKey = element(
      'li',
      {
        class: 'trend__item trend__stops',
        hidden: true,
        title:
          'A solid line is a shutdown. A dashed line is an end without a shutdown, such as a kill: the plugin stopped after that time. The shaded time had no run of the plugin. Point at a line for its details.',
      },
      element('span', { class: 'trend__swatch trend__swatch--stop', 'data-series': 'stopClean' }),
      element('span', { class: 'trend__label' }, 'Plugin stops'),
      this.stopsCount,
    );
    // marks holds the plugin stops and the time without a run, from setMarks.
    this.marks = { stops: [], stopped: [] };
    this.element = element(
      'div',
      { class: 'trend' },
      element(
        'div',
        { class: 'trend__header' },
        element('div', { class: 'trend__title-row' }, this.heading, this.time),
        element(
          'ul',
          { class: 'trend__legend' },
          this.legendItems.map((item) => element('li', { class: 'trend__item' }, item.button)),
          this.stopsKey,
        ),
      ),
      this.plotHost,
    );
    this.build = build;
    this.describe = describe;
    this.onPick = onPick;
    this.onSelect = onSelect;
    this.onZoom = onZoom;
    this.onPan = onPan;
    this.onResetZoom = onResetZoom;
    this.zoomed = false;
    this.pinned = null;
    this.colors = null;
    this.plot = null;
    this.data = null;
    this.xRange = null;
  }

  setTitle(title) {
    this.heading.textContent = title;
  }

  // isShown tells whether a legend item is on the plot.
  isShown(key) {
    return !this.shown || this.shown.has(key);
  }

  // toggleItem shows only one item, or back all when it is the only one. With
  // add, it adds the item to the shown items or removes it. Showing no item
  // or every item shows all.
  toggleItem(key, add) {
    const keys = this.legendItems.map((item) => item.key);
    let next;
    if (add) {
      next = new Set(this.shown ?? keys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
    } else {
      next = this.shown?.size === 1 && this.shown.has(key) ? null : new Set([key]);
    }
    if (next && (next.size === 0 || next.size === keys.length)) next = null;
    this.shown = next;
    for (const item of this.legendItems) item.button.setAttribute('aria-pressed', String(this.isShown(item.key)));
    // The series and their colors are fixed when the plot is made.
    if (this.baseColors) this.create(this.baseColors);
  }

  // The colors come from CSS, so a theme change makes a new plot.
  create(baseColors) {
    this.baseColors = baseColors;
    const colors = withAreaColors(baseColors);
    this.plot?.destroy();
    for (const swatch of this.element.querySelectorAll('.trend__swatch')) {
      swatch.style.setProperty('--swatch', colors[swatch.dataset.series]);
    }
    this.colors = colors;
    const options = this.build(colors, Math.max(240, this.plotHost.clientWidth), (key) => this.isShown(key));
    options.height = this.height;
    options.hooks = {
      setLegend: [(plot) => this.showLegend(plot.cursor.idx)],
      draw: [
        (plot) => {
          this.drawExtra?.(plot, this);
          this.drawMarks(plot);
          this.drawPinned(plot);
        },
      ],
      setSelect: [(plot) => this.selectRange(plot)],
    };
    this.plot = new uPlot(options, this.data ?? [[]], this.plotHost);
    let pressedAt = null;
    this.plot.over.addEventListener('mousedown', (event) => {
      pressedAt = event.clientX;
    });
    this.plot.over.addEventListener('click', (event) => {
      // The click that ends a drag is not a click on one point.
      const moved = pressedAt !== null && Math.abs(event.clientX - pressedAt) >= DRAG_DISTANCE;
      pressedAt = null;
      if (moved) return;
      const index = this.plot.cursor.idx;
      const time = this.data?.[0]?.[index];
      if (Number.isInteger(index) && time !== undefined) this.onPick(time);
    });
    this.plot.over.addEventListener('dblclick', () => this.onResetZoom());
    this.listenForZoom(this.plot.over);
    if (this.data) this.setData(this.data, this.xRange, this.extra);
  }

  // timeAt returns the time under a point of the window, on the time axis.
  timeAt(clientX) {
    const box = this.plot.over.getBoundingClientRect();
    return this.plot.posToVal(Math.min(Math.max(clientX - box.left, 0), box.width), 'x');
  }

  secondsPerPixel() {
    const { min, max } = this.plot.scales.x;
    return (max - min) / Math.max(1, this.plot.over.clientWidth);
  }

  // listenForZoom zooms on a pinch, or on Ctrl or ⌘ and the scroll wheel, and
  // moves a zoom on a sideways swipe or Shift and the wheel. A plain vertical
  // scroll keeps scrolling the page.
  listenForZoom(target) {
    target.addEventListener(
      'wheel',
      (event) => {
        // A trackpad pinch comes as a wheel event with ctrlKey, but without a
        // key press. With the key held, the wheel zooms the other way: a
        // scroll up zooms out.
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          const direction = zoomKeyHeld ? -1 : 1;
          this.onZoom(this.timeAt(event.clientX), wheelFactor(direction * event.deltaY, event.deltaMode));
          return;
        }
        const sideways = event.shiftKey ? event.deltaY || event.deltaX : Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : 0;
        if (!this.zoomed || sideways === 0) return;
        event.preventDefault();
        this.onPan(sideways * this.secondsPerPixel());
      },
      { passive: false },
    );
    // Safari sends a pinch on a trackpad as gesture events.
    let gestureScale = 1;
    target.addEventListener('gesturestart', (event) => {
      event.preventDefault();
      gestureScale = 1;
    });
    target.addEventListener('gesturechange', (event) => {
      event.preventDefault();
      this.onZoom(this.timeAt(event.clientX), gestureScale / event.scale);
      gestureScale = event.scale;
    });
    // A pinch with 2 fingers on a touch screen. CSS lets one finger scroll the
    // page.
    const touches = new Map();
    let lastDistance = 0;
    const spread = () => {
      const [first, second] = [...touches.values()];
      return { distance: Math.abs(first.x - second.x), center: (first.x + second.x) / 2 };
    };
    target.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      touches.set(event.pointerId, { x: event.clientX });
      if (touches.size === 2) lastDistance = spread().distance;
    });
    target.addEventListener('pointermove', (event) => {
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, { x: event.clientX });
      if (touches.size !== 2) return;
      const { distance, center } = spread();
      if (lastDistance > 0 && distance > 0) this.onZoom(this.timeAt(center), lastDistance / distance);
      lastDistance = distance;
    });
    const release = (event) => {
      touches.delete(event.pointerId);
      lastDistance = 0;
    };
    target.addEventListener('pointerup', release);
    target.addEventListener('pointercancel', release);
  }

  // selectRange turns a drag into a pinned range: the buckets from the first
  // point to the last point inside the drag. uPlot's own selection box is
  // only shown while the drag lasts: drawPinned marks the range.
  selectRange(plot) {
    const { left, width } = plot.select;
    if (width < 1) return;
    plot.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
    const times = this.data?.[0] ?? [];
    if (times.length === 0) return;
    const first = plot.posToIdx(left);
    const last = plot.posToIdx(left + width);
    if (first === null || last === null || first < 0 || last < 0) return;
    this.onSelect(times[Math.min(first, last)], times[Math.max(first, last)]);
  }

  setPinned(pinned) {
    this.pinned = pinned;
    this.plot?.redraw(false);
  }

  // drawPinned shades the pinned buckets. Each point stands in the middle of
  // its bucket, so the band reaches half a bucket past the first and the last
  // point. One bucket also gets a line on its point, ends of a range get a
  // line each.
  drawPinned(plot) {
    if (!this.pinned) return;
    const { from, to, step } = this.pinned;
    const lastPoint = to - step;
    const { min, max } = plot.scales.x;
    if (lastPoint < min || from > max) return;
    const { top, height, left, width } = plot.bbox;
    const half = Math.max(devicePixelRatio, (plot.valToPos(from + step, 'x', true) - plot.valToPos(from, 'x', true)) / 2);
    const start = Math.max(left, plot.valToPos(from, 'x', true) - half);
    const end = Math.min(left + width, plot.valToPos(lastPoint, 'x', true) + half);
    const line = Math.max(1, Math.round(1.5 * devicePixelRatio));
    const context = plot.ctx;
    context.save();
    context.fillStyle = withAlpha(this.colors.pinned, 0.14);
    context.fillRect(start, top, end - start, height);
    context.fillStyle = this.colors.pinned;
    const edges = lastPoint === from ? [plot.valToPos(from, 'x', true)] : [start + line / 2, end - line / 2];
    for (const x of edges) context.fillRect(Math.round(x - line / 2), top, line, height);
    context.restore();
  }

  // setMarks sets the plugin stops, each { time, clean, cut, cutWithSecrets }
  // with time in Unix seconds, and the [from, to) seconds without a run. Call
  // it before setData.
  setMarks(marks) {
    this.marks = marks;
    this.stopsKey.hidden = marks.stops.length === 0;
    this.stopsCount.textContent = formatNumber(marks.stops.length);
  }

  // drawMarks shades the time without a run, and draws a line at each stop:
  // solid for a shutdown, dashed for an end without one, which happened some
  // time after the line.
  drawMarks(plot) {
    const { top, height, left, width } = plot.bbox;
    const ratio = devicePixelRatio;
    const context = plot.ctx;
    context.save();
    context.beginPath();
    context.rect(left, top, width, height);
    context.clip();
    for (const [from, to] of this.marks.stopped) {
      const start = Math.max(left, plot.valToPos(from, 'x', true));
      const end = Math.min(left + width, plot.valToPos(to, 'x', true));
      if (end <= start) continue;
      context.fillStyle = withAlpha(this.colors.limit, 0.12);
      context.fillRect(start, top, end - start, height);
      const label = 'Not running';
      context.font = `${11 * ratio}px ${this.colors.font}`;
      context.textAlign = 'center';
      context.textBaseline = 'top';
      if (context.measureText(label).width + 12 * ratio <= end - start) {
        context.fillStyle = this.colors.text;
        context.fillText(label, (start + end) / 2, top + 4 * ratio);
      }
    }
    const line = Math.max(1, Math.round(1.5 * ratio));
    for (const stop of this.marks.stops) {
      const x = Math.round(plot.valToPos(stop.time, 'x', true));
      if (x < left || x > left + width) continue;
      const color = stop.clean ? this.colors.stopClean : this.colors.stopUnclean;
      context.strokeStyle = color;
      context.lineWidth = line;
      context.setLineDash(stop.clean ? [] : [4 * ratio, 3 * ratio]);
      context.beginPath();
      context.moveTo(x, top);
      context.lineTo(x, top + height);
      context.stroke();
      // A small flag at the top, so a stop shows on a busy chart.
      context.setLineDash([]);
      context.fillStyle = color;
      context.beginPath();
      context.moveTo(x - 5 * ratio, top);
      context.lineTo(x + 5 * ratio, top);
      context.lineTo(x, top + 6 * ratio);
      context.closePath();
      context.fill();
    }
    context.restore();
  }

  // markAt describes the stops and the time without a run in the bucket of
  // time, for the chart header.
  markAt(time) {
    const times = this.data?.[0] ?? [];
    const step = times.length > 1 ? times[1] - times[0] : 60;
    const stops = this.marks.stops.filter((stop) => stop.time >= time && stop.time < time + step);
    if (stops.length > 0) return stops.map(describeStop).join(' · ');
    if (this.marks.stopped.some(([from, to]) => from <= time && to >= time + step)) return 'Plugin not running';
    return '';
  }

  // extra holds columns that only the legend shows, by name. xRange is the
  // time that the chart shows: the full range, or the zoom.
  setData(data, xRange, extra = {}, zoomed = false) {
    this.zoomed = zoomed;
    this.data = data;
    this.xRange = xRange;
    this.extra = extra;
    const stops = this.marks.stops.length;
    const stopsText = stops === 0 ? '' : ` ${formatNumber(stops)} plugin ${stops === 1 ? 'stop' : 'stops'}: ${this.marks.stops.map(describeStop).join('; ')}.`;
    this.plotHost.setAttribute('aria-label', this.describe(data, extra) + stopsText);
    this.plotHost.classList.toggle('trend__plot--zoomed', zoomed);
    if (!this.plot) return;
    // The y range follows the shown data, so it is computed again. The x
    // range is set right after, so a zoom stays.
    this.plot.setData(this.prepare ? this.prepare(data, extra, (key) => this.isShown(key)) : data, true);
    this.plot.setScale('x', { min: xRange[0], max: xRange[1] });
    this.showLegend(this.plot.cursor.idx);
  }

  resize() {
    const width = this.plotHost.clientWidth;
    if (this.plot && width > 0 && width !== this.plot.width) this.plot.setSize({ width, height: this.height });
  }

  showLegend(cursorIndex) {
    const points = this.data?.[0]?.length ?? 0;
    // After a range change the cursor can point past the new data.
    const hovering = Number.isInteger(cursorIndex) && cursorIndex >= 0 && cursorIndex < points;
    // Without the pointer, the legend shows the last point on screen.
    let last = points - 1;
    while (this.zoomed && last > 0 && this.data[0][last] > this.xRange[1]) last -= 1;
    const index = hovering ? cursorIndex : last;
    if (index < 0) {
      for (const item of this.legendItems) item.value.textContent = '-';
      this.time.textContent = '';
      return;
    }
    for (const item of this.legendItems) {
      const column = item.extra ? this.extra[item.extra] : this.data[item.column];
      item.value.textContent = item.format(column?.[index] ?? null);
    }
    const time = pointFormat.format(new Date(this.data[0][index] * 1000));
    let label = `Latest: ${time}`;
    if (hovering) label = [time, this.markAt(this.data[0][index])].filter(Boolean).join(' · ');
    else if (this.zoomed) label = `Zoomed, last point: ${time}`;
    this.time.textContent = label;
  }
}

// describeStop names a stop with its time and the requests it cut.
function describeStop(stop) {
  const when = pointFormat.format(new Date(stop.time * 1000));
  const kind = stop.clean ? `Plugin shut down at ${when}` : `Plugin ended without shutdown after ${when}`;
  const cut = `${formatNumber(stop.cut)} ${stop.cut === 1 ? 'request' : 'requests'} cut`;
  const secrets = stop.cutWithSecrets > 0 ? ` (${formatNumber(stop.cutWithSecrets)} with secrets)` : '';
  return `${kind}, ${cut}${secrets}`;
}

function peak(times, values) {
  let index = -1;
  values.forEach((value, position) => {
    if (value !== null && (index < 0 || value > values[index])) index = position;
  });
  return index < 0 ? null : { value: values[index], time: pointFormat.format(new Date(times[index] * 1000)) };
}

function sum(values) {
  return values.reduce((total, value) => total + (value ?? 0), 0);
}

// drawRequestStrips fills each strip under the plot for each bucket with such
// requests. The more requests in a bucket, the darker it is, next to the
// busiest bucket of that strip. Neighbor buckets touch, so a session that
// sends the secret again and again shows as one stretch of time.
function drawRequestStrips(plot, chart) {
  const times = chart.data?.[0] ?? [];
  const step = times.length > 1 ? times[1] - times[0] : 60;
  const { left, width, top, height } = plot.bbox;
  const ratio = devicePixelRatio;
  const barHeight = Math.round(STRIP_HEIGHT * ratio);
  const context = plot.ctx;
  context.save();
  REQUEST_STRIPS.forEach((key, row) => {
    if (!chart.isShown(key)) return;
    const counts = chart.extra?.[key] ?? [];
    const color = chart.colors[key];
    const y = top + height + Math.round((row * STRIP_SPACE + (STRIP_SPACE - STRIP_HEIGHT) / 2) * ratio);
    context.fillStyle = withAlpha(color, 0.12);
    context.fillRect(left, y, width, barHeight);
    const busiest = counts.reduce((result, value) => Math.max(result, value ?? 0), 0);
    times.forEach((time, index) => {
      const count = counts[index] ?? 0;
      if (count <= 0) return;
      const from = Math.max(left, Math.floor(plot.valToPos(time - step / 2, 'x', true)));
      const to = Math.min(left + width, Math.ceil(plot.valToPos(time + step / 2, 'x', true)));
      if (to <= from) return;
      context.fillStyle = withAlpha(color, STRIP_LIGHTEST + (1 - STRIP_LIGHTEST) * (count / busiest));
      context.fillRect(from, y, Math.max(ratio, to - from), barHeight);
    });
  });
  context.restore();
}

function createRequestsChart(trends) {
  const count = (value) => (value === null || value === undefined ? '-' : formatNumber(value));
  return new TrendChart({
    onPick: trends.pick,
    onSelect: trends.select,
    onZoom: trends.zoom,
    onPan: trends.pan,
    onResetZoom: trends.resetZoom,
    // Taller by the strips, so its plot area is as tall as the memory chart's.
    height: CHART_HEIGHT + STRIP_SPACE * REQUEST_STRIPS.length,
    drawExtra: drawRequestStrips,
    legend: [
      { label: 'Scanned', color: 'scanned', swatch: 'line', column: 1, format: count },
      { label: 'With secrets', color: 'secrets', swatch: 'line', column: 2, format: count },
      {
        label: 'Sent unchanged',
        color: 'exposed',
        swatch: 'strip',
        extra: 'exposed',
        format: count,
        title: 'Requests in which a signed field, such as thinking text, held a secret. The plugin cannot change signed fields, so the secret went to the model API. A darker mark on the strip means more of these requests.',
      },
      {
        label: 'Blocked',
        color: 'blocked',
        swatch: 'strip',
        extra: 'blocked',
        format: count,
        title: 'Requests that the plugin stopped and did not send: bad JSON, a body that is too large, broken settings, or an internal error. A darker mark on the strip means more of these requests.',
      },
    ],
    describe([times, scanned, withSecrets], { exposed = [], blocked = [] } = {}) {
      if (!times.length) return 'Requests chart: no data yet.';
      const highest = peak(times, scanned);
      return `Requests ${trends.rangeDescription()}: ${formatNumber(sum(scanned))} scanned, ${formatNumber(sum(withSecrets))} with secrets, ${formatNumber(sum(exposed))} sent a secret unchanged, ${formatNumber(sum(blocked))} blocked. Most scanned: ${formatNumber(highest.value)} at ${highest.time}.`;
    },
    build(colors, width, isShown) {
      const options = baseOptions(colors, width);
      return {
        ...options,
        scales: {
          x: { time: true },
          // uPlot leaves hidden series out of max, so the scale fits the
          // shown ones.
          y: { range: (_plot, _min, max) => [0, Math.max(4, (max ?? 0) * 1.1)] },
        },
        axes: [
          // Space for the strips, right under the plot. drawRequestStrips draws them.
          { scale: 'x', side: 2, size: STRIP_SPACE * REQUEST_STRIPS.length, gap: 0, values: (_plot, splits) => splits.map(() => ''), grid: { show: false }, ticks: { show: false }, border: { show: false } },
          // Axes after the first default to the y scale: name each scale.
          { ...options.axis, scale: 'x', side: 2, size: 28, space: 72, values: timeAxisValues },
          { ...options.axis, scale: 'y', side: 3, size: fitAxisToLabels, values: (_plot, splits) => splits.map((value) => formatCompact(value)) },
        ],
        series: [
          {},
          { show: isShown('scanned'), stroke: colors.scanned, width: 1.5, fill: verticalGradient(colors.scanned, 0.22), points: { show: false } },
          { show: isShown('secrets'), stroke: colors.secrets, width: 1.5, fill: verticalGradient(colors.secrets, 0.18), points: { show: false } },
        ],
      };
    },
  });
}

// The parts of the memory chart, from the bottom up: the steady parts first,
// so the part that changes with the requests sits on top of them.
const MEMORY_PARTS = [
  {
    key: 'data',
    label: 'Plugin data',
    color: 'memoryData',
    title: 'The compiled rules, the list of recent secrets and other data of the plugin. The plugin measures it when it applies its settings.',
  },
  {
    key: 'cache',
    label: 'Scan cache',
    color: 'memoryCache',
    title: 'The scan cache, about 176 bytes per entry. Set its size with scan_cache_entries.',
  },
  {
    key: 'requests',
    label: 'Requests',
    color: 'memoryRequests',
    title: 'Work on requests: request bodies and their copies during a scan, until the garbage collector frees them, and the secrets of open requests. A scan holds about 3 copies of the body.',
  },
  {
    key: 'free',
    label: 'Free heap',
    color: 'memoryFree',
    title: 'Heap that the Go runtime keeps for the next requests. It gives it back to the system after some minutes, or at once after a large request.',
  },
  {
    key: 'runtime',
    label: 'Runtime',
    color: 'memoryRuntime',
    title: 'Goroutine stacks, and the data of the garbage collector and the Go runtime.',
  },
];
const MEMORY_TOTAL_SERIES = MEMORY_PARTS.length;

// When a few peaks are this many times higher than the typical memory, the
// chart cuts them, so the parts of the typical memory stay readable.
const PEAK_FACTOR = 3;
// The typical memory: this share of the points is at or below it.
const TYPICAL_SHARE = 0.95;
// Room above the typical memory when the peaks are cut.
const CUT_HEADROOM = 1.4;
// The chart cuts peaks only with this many points on screen.
const CUT_MIN_POINTS = 20;

// memoryScaleTop returns the top of the memory scale for the totals on
// screen, and whether it cuts peaks. The scale follows the totals, not the
// limit, and shows the limit only when the totals come near it.
export function memoryScaleTop(totals, limit) {
  const values = totals.filter((value) => value !== null && value !== undefined);
  const highest = values.reduce((result, value) => Math.max(result, value), 0);
  if (values.length >= CUT_MIN_POINTS) {
    const sorted = [...values].sort((left, right) => left - right);
    const typical = sorted[Math.floor(TYPICAL_SHARE * (sorted.length - 1))];
    if (typical > 0 && highest > typical * PEAK_FACTOR) {
      const top = typical * CUT_HEADROOM;
      return { top: Math.max(16, top), cut: true };
    }
  }
  const top = highest * 1.2 >= limit * 0.8 ? Math.max(highest, limit) * 1.08 : highest * 1.2;
  return { top: Math.max(16, top), cut: false };
}

// visibleTotals returns the totals inside the time on screen, also in a zoom.
// It takes the time from the chart: uPlot ranges y before it sets the x scale.
function visibleTotals(plot, xRange) {
  const [min, max] = xRange ?? [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
  const times = plot.data[0] ?? [];
  return (plot.data[MEMORY_TOTAL_SERIES] ?? []).filter((_value, index) => times[index] >= min && times[index] <= max);
}

// drawCutPeaks marks each peak above the scale with ▲ and its total. One
// label per run of points above the scale, at its highest point, and none
// where it would cover the label before it.
function drawCutPeaks(plot, chart) {
  const scaleTop = plot.scales.y.max;
  // The plot's own data: the top of the shown parts.
  const times = plot.data[0] ?? [];
  const totals = plot.data[MEMORY_TOTAL_SERIES] ?? [];
  const { min, max } = plot.scales.x;
  const peaks = [];
  let run = null;
  totals.forEach((value, index) => {
    const above = value !== null && value > scaleTop && times[index] >= min && times[index] <= max;
    if (above && (run === null || value > totals[run])) run = index;
    if (!above && run !== null) {
      peaks.push(run);
      run = null;
    }
  });
  if (run !== null) peaks.push(run);
  if (peaks.length === 0) return;
  const ratio = devicePixelRatio;
  const { top, left, width } = plot.bbox;
  const context = plot.ctx;
  context.save();
  context.font = `${11 * ratio}px ${chart.colors.font}`;
  // uPlot leaves the alignment of its last axis label on the context.
  context.textAlign = 'left';
  context.textBaseline = 'top';
  let lastEnd = -Infinity;
  for (const index of peaks) {
    const text = `▲ ${formatBytes(totals[index] * MIB)}`;
    const textWidth = context.measureText(text).width;
    const center = plot.valToPos(times[index], 'x', true);
    const start = Math.min(Math.max(left, center - textWidth / 2), left + width - textWidth);
    if (start < lastEnd + 6 * ratio) continue;
    lastEnd = start + textWidth;
    context.fillStyle = withAlpha(chart.colors.card, 0.85);
    context.fillRect(start - 3 * ratio, top + 1 * ratio, textWidth + 6 * ratio, 14 * ratio);
    context.fillStyle = chart.colors.total;
    context.fillText(text, start, top + 2 * ratio);
  }
  context.restore();
}

function drawMemoryExtras(plot, chart) {
  drawLimitLabel(plot, chart);
  drawCutPeaks(plot, chart);
}

// drawLimitLabel names the limit line at its right end, when the line is on
// the chart.
function drawLimitLabel(plot, chart) {
  const limit = chart.data?.[MEMORY_TOTAL_SERIES + 1]?.[0];
  if (!limit || limit > plot.scales.y.max) return;
  const ratio = devicePixelRatio;
  const { left, width } = plot.bbox;
  const y = plot.valToPos(limit, 'y', true);
  const context = plot.ctx;
  context.save();
  context.font = `${11 * ratio}px ${chart.colors.font}`;
  context.textAlign = 'right';
  context.textBaseline = 'bottom';
  const text = `Limit ${formatBytes(limit * MIB)}`;
  const x = left + width - 4 * ratio;
  // A band in the card color, so the label stays readable over the areas.
  const textWidth = context.measureText(text).width;
  context.fillStyle = withAlpha(chart.colors.card, 0.85);
  context.fillRect(x - textWidth - 3 * ratio, y - 15 * ratio, textWidth + 6 * ratio, 13 * ratio);
  context.fillStyle = chart.colors.text;
  context.fillText(text, x, y - 3 * ratio);
  context.restore();
}

function createMemoryChart(trends) {
  const mib = (value) => (value === null ? '-' : formatBytes(value * MIB));
  const chart = new TrendChart({
    onPick: trends.pick,
    onSelect: trends.select,
    onZoom: trends.zoom,
    onPan: trends.pan,
    onResetZoom: trends.resetZoom,
    drawExtra: drawMemoryExtras,
    // The plot stacks the shown parts only, so a part that is shown alone
    // starts at 0. A hidden part adds nothing, and its band has no height.
    // With the total alone, the top line is the total, with no areas.
    prepare(data, extra, isShown) {
      const times = data[0];
      if (!MEMORY_PARTS.some((part) => isShown(part.color))) {
        const none = times.map(() => null);
        return [times, ...MEMORY_PARTS.slice(0, -1).map(() => none), extra.total, data[MEMORY_TOTAL_SERIES + 1]];
      }
      // A time without a run stays null, so the areas break there.
      let running = times.map((_time, index) => (extra.total?.[index] === null ? null : 0));
      const sums = MEMORY_PARTS.map((part) => {
        if (isShown(part.color)) running = running.map((value, index) => (value === null ? null : value + (extra[part.key]?.[index] ?? 0)));
        return running;
      });
      return [times, ...sums, data[MEMORY_TOTAL_SERIES + 1]];
    },
    legend: [
      {
        label: 'Total',
        color: 'total',
        swatch: 'line',
        extra: 'total',
        format: mib,
        title: 'The memory that the Go memory limit counts. The dashed line is memory_limit_mib, and shows when the total comes near it. Above the limit, the plugin collects garbage more often. When a few peaks are much higher than the rest, the chart cuts them at the top and marks each with ▲ and its total.',
      },
      ...MEMORY_PARTS.map((part) => ({ label: part.label, color: part.color, swatch: 'area', extra: part.key, format: mib, title: part.title })),
    ],
    describe(data, extra) {
      const times = data[0];
      if (!times.length) return 'Memory chart: no data yet.';
      const totals = data[MEMORY_TOTAL_SERIES];
      const highest = peak(times, totals);
      const index = totals.indexOf(highest.value);
      const parts = MEMORY_PARTS.map((part) => `${part.label.toLowerCase()} ${mib(extra[part.key][index])}`).join(', ');
      return `Go memory ${trends.rangeDescription()}: highest ${mib(highest.value)} at ${highest.time} (${parts}), memory limit ${mib(data[MEMORY_TOTAL_SERIES + 1][0])}.`;
    },
    build(colors, width, isShown) {
      const options = baseOptions(colors, width);
      // Only the total has a hover point: the areas are its parts.
      const totalShown = isShown('total');
      options.cursor.points.size = (_plot, seriesIndex) => (seriesIndex === MEMORY_TOTAL_SERIES && totalShown ? 8 : 0);
      options.cursor.points.width = (_plot, seriesIndex) => (seriesIndex === MEMORY_TOTAL_SERIES && totalShown ? 2 : 0);
      const edge = { width: 0, points: { show: false } };
      return {
        ...options,
        scales: {
          x: { time: true },
          // See memoryScaleTop. uPlot clips the areas at the top of the plot.
          y: {
            range: (plot) => [0, memoryScaleTop(visibleTotals(plot, chart.xRange), plot.data[MEMORY_TOTAL_SERIES + 1]?.[0] ?? 0).top],
          },
        },
        axes: [
          { ...options.axis, size: 28, space: 72, values: timeAxisValues },
          { ...options.axis, size: fitAxisToLabels, values: (_plot, splits) => splits.map((value) => `${formatCompact(value)} MiB`) },
        ],
        // Each series is the sum of the parts up to it, and the last sum is the
        // total. The first part fills down to 0, each band fills between two
        // sums.
        series: [
          {},
          // A thin line in the card color between two parts.
          ...MEMORY_PARTS.slice(0, -1).map((part, index) => ({ ...edge, stroke: colors.card, width: 1.5, fill: index === 0 ? colors[part.color] : undefined })),
          // The top of the stack stays a series, so the band under it keeps
          // its fill. Without the total, its line is not drawn.
          { stroke: totalShown ? colors.total : 'transparent', width: totalShown ? 1.5 : 0, points: { show: false } },
          { stroke: colors.limit, width: 1, dash: [4, 4], points: { show: false } },
        ],
        bands: MEMORY_PARTS.slice(1).map((part, index) => ({ series: [index + 2, index + 1], fill: colors[part.color] })),
      };
    },
  });
  return chart;
}

// createTrends returns the Trends card with the requests chart, and the
// memory chart for the Details card. Both live across refreshes: update()
// gives the plots new data, so they do not flicker. A click on a chart pins
// its bucket, and a drag pins a range of buckets: onPick gets { from, to,
// step } in Unix seconds, to not included, and the other cards show that time
// only. Both charts share the time range and the pinned time.
export function createTrends({ onPick, onRangeChange }) {
  let range = RANGES[1];
  let status = null;
  let created = false;
  let pinned = null;
  let zoom = null;
  // full is the time of the whole range, step the seconds per point now.
  let full = null;
  let step = range.step;
  // finest is the interval of the history that the range uses.
  let finest = 60;
  let frame = 0;
  // A pinch sends many events per frame: draw once per frame.
  const redraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      update(status);
    });
  };
  const setZoom = (next) => {
    zoom = next;
    redraw();
  };
  const trends = {
    // rangeDescription names the shown time, as "in the last hour" or
    // "from 2:07 PM to 2:25 PM".
    rangeDescription: () => (zoom ? `from ${formatWindow({ from: zoom.min, to: zoom.max }).replace('–', ' to ')}` : `in ${range.description}`),
    pick: (time) => onPick(pinned?.from === time && pinned.to === time + step ? null : { from: time, to: time + step, step }),
    select: (first, last) => onPick({ from: first, to: last + step, step }),
    zoom: (anchor, factor) => full && setZoom(zoomAround(zoom, full, anchor, factor, finest)),
    pan: (seconds) => full && setZoom(panZoom(zoom, full, seconds, finest)),
    resetZoom: () => zoom && setZoom(null),
  };
  const requests = createRequestsChart(trends);
  const memory = createMemoryChart(trends);
  const charts = [requests, memory];
  const empty = element('p', { class: 'trend-empty' }, 'The charts start after the first full minute of the plugin. The 7 d and 30 d ranges start after the first full hour.');

  const rangeButtons = RANGES.map((option) =>
    element(
      'button',
      {
        class: 'segmented__button',
        type: 'button',
        'aria-pressed': String(option === range),
        onclick: () => {
          range = option;
          zoom = null;
          rangeButtons.forEach((button, index) => {
            button.setAttribute('aria-pressed', String(RANGES[index] === option));
          });
          update(status);
          // The status holds only the history of the range it was asked for.
          onRangeChange();
        },
      },
      option.label,
    ),
  );

  const pinSlot = createPinSlot(formatWindow, () => onPick(null));
  const pinText = element('span', { class: 'trends__pin-text' });
  const pinArea = element('div', { class: 'trends__pin' }, pinSlot.element, pinText);
  const resetZoomButton = element('button', { class: 'button button--small', type: 'button', hidden: true, onclick: () => trends.resetZoom() }, 'Reset zoom');
  const cardElement = element(
    'section',
    { class: 'card' },
    element(
      'header',
      { class: 'card__header' },
      element('h2', { class: 'card__title' }, 'Trends'),
      pinArea,
      resetZoomButton,
      element('div', { class: 'segmented', role: 'group', 'aria-label': 'Time range' }, rangeButtons),
    ),
    element('div', { class: 'card__body trends' }, empty, requests.element),
  );
  const memoryElement = element('div', { class: 'details__chart' }, memory.element);

  function update(nextStatus) {
    status = nextStatus;
    const history = historyFor(status, range.seconds);
    const hasData = Boolean(history?.requests_scanned?.length);
    empty.hidden = hasData;
    for (const chart of charts) chart.element.hidden = !hasData;
    if (!hasData) return;
    const nowSeconds = Math.floor(new Date(status.now).getTime() / 1000);
    // The history can start before this run, with the trends of earlier runs.
    const firstSeconds = history.start;
    // The zoom stays on the same time while new data comes in. It ends when
    // that time leaves the range.
    finest = history.interval_seconds;
    const lastInterval = Math.floor(nowSeconds / finest) * finest - finest;
    full = [Math.max(nowSeconds - range.seconds, firstSeconds), Math.max(lastInterval, firstSeconds + finest)];
    zoom = fitZoom(zoom, full, finest);
    step = Math.max(finest, zoomStep(zoom, range.step, finest));
    const columns = rebucket(history, range.seconds, step, nowSeconds);
    const lastTime = columns.time[columns.time.length - 1] ?? nowSeconds;
    full[1] = lastTime;
    zoom = fitZoom(zoom, full, finest);
    const xRange = zoom ? [zoom.min, zoom.max] : full;
    resetZoomButton.hidden = !zoom;
    renderPin();
    const bucket = stepName(step);
    const limitMiB = status.memory.memory_limit_bytes / MIB;
    requests.setTitle(`Requests per ${bucket}`);
    // The memory chart is in another card: its title names the time range.
    memory.setTitle(`Go memory ${trends.rangeDescription()}, highest per ${bucket}`);
    const marks = {
      stopped: columns.stopped,
      stops: (status.stops?.items ?? [])
        .map((item) => ({
          time: new Date(item.stopped_at).getTime() / 1000,
          clean: item.clean,
          cut: item.requests_cut,
          cutWithSecrets: item.requests_cut_with_secrets,
        }))
        .filter((stop) => stop.time >= full[0] && stop.time < lastTime + step),
    };
    for (const chart of charts) chart.setMarks(marks);
    requests.setData(
      [columns.time, columns.requests_scanned, columns.requests_with_secrets],
      xRange,
      { exposed: columns.requests_exposed, blocked: columns.requests_blocked },
      Boolean(zoom),
    );
    const toMiB = (values) => values.map((value) => (value === null ? null : value / MIB));
    const parts = Object.fromEntries(MEMORY_PARTS.map((part) => [part.key, toMiB(columns[`memory_${part.key}_bytes`])]));
    const sums = [];
    // A time without a run stays null, so the areas break there.
    let running = columns.memory_bytes_max.map((value) => (value === null ? null : 0));
    for (const part of MEMORY_PARTS) {
      running = running.map((value, index) => (value === null ? null : value + parts[part.key][index]));
      sums.push(running);
    }
    memory.setData([columns.time, ...sums, columns.time.map(() => limitMiB)], xRange, { ...parts, total: sums[sums.length - 1] }, Boolean(zoom));
  }

  function renderPin() {
    pinSlot.set(pinned);
    let hint = 'Click or drag to pin a time. Pinch or Ctrl + scroll to zoom.';
    if (pinned) hint = 'The rules and recent secrets below show this time only. Esc clears it.';
    else if (zoom) hint = 'Swipe or Shift + scroll to move. Double-click to reset.';
    pinText.textContent = hint;
  }
  renderPin();

  function createPlots() {
    const colors = chartColors();
    for (const chart of charts) chart.create(colors);
  }

  // The plots are made when the card first has a width: a hidden tab has none.
  const observer = new ResizeObserver(() => {
    if (cardElement.clientWidth === 0) return;
    if (!created) {
      created = true;
      createPlots();
      return;
    }
    for (const chart of charts) chart.resize();
  });
  observer.observe(cardElement);
  observer.observe(memoryElement);

  return {
    element: cardElement,
    memoryElement,
    update,
    // rangeSeconds is the history that the charts need.
    rangeSeconds: () => range.seconds,
    setTheme() {
      if (created) createPlots();
    },
    setPinned(next) {
      pinned = next;
      renderPin();
      for (const chart of charts) chart.setPinned(next);
    },
  };
}
