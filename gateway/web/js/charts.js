import { rebucket } from './buckets.js';
import { createPinSlot, element } from './dom.js';
import { formatBytes, formatCompact, formatNumber, formatWindow } from './format.js';

// Trend charts on uPlot. The page does not load the uPlot stylesheet: app.css
// styles every part of the charts.

const { uPlot } = globalThis;

const RANGES = [
  { key: '1h', label: '1 h', description: 'the last hour', seconds: 3600, step: 60 },
  { key: '6h', label: '6 h', description: 'the last 6 hours', seconds: 6 * 3600, step: 60 },
  { key: '24h', label: '24 h', description: 'the last 24 hours', seconds: 24 * 3600, step: 300 },
];
const CHART_HEIGHT = 200;
const MIB = 1024 * 1024;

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
    memory: read('--chart-memory'),
    limit: read('--chart-limit'),
    pinned: read('--primary'),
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
    padding: [12, 4, 0, 0],
    legend: { show: false },
    cursor: {
      y: false,
      drag: { x: false, y: false, setScale: false },
      // Both charts show the same minute.
      sync: { key: 'secretguard-trends' },
      points: { size: 8, width: 2, fill: colors.card },
    },
    select: { show: false },
    axis,
  };
}

class TrendChart {
  constructor({ legend, build, describe, onPick }) {
    this.legendItems = legend.map((item) => ({ ...item, value: element('span', { class: 'trend__value' }, '-') }));
    this.time = element('span', { class: 'trend__time' });
    this.heading = element('h3', { class: 'trend__title' });
    this.plotHost = element('div', { class: 'trend__plot', role: 'img' });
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
          this.legendItems.map((item) =>
            element(
              'li',
              { class: 'trend__item' },
              element('span', { class: `trend__swatch trend__swatch--${item.swatch}`, 'data-series': item.color }),
              element('span', { class: 'trend__label' }, item.label),
              item.value,
            ),
          ),
        ),
      ),
      this.plotHost,
    );
    this.build = build;
    this.describe = describe;
    this.onPick = onPick;
    this.pinned = null;
    this.colors = null;
    this.plot = null;
    this.data = null;
    this.xRange = null;
  }

  setTitle(title) {
    this.heading.textContent = title;
  }

  // The colors come from CSS, so a theme change makes a new plot.
  create(colors) {
    this.plot?.destroy();
    for (const swatch of this.element.querySelectorAll('.trend__swatch')) {
      swatch.style.setProperty('--swatch', colors[swatch.dataset.series]);
    }
    this.colors = colors;
    const options = this.build(colors, Math.max(240, this.plotHost.clientWidth));
    options.hooks = {
      setLegend: [(plot) => this.showLegend(plot.cursor.idx)],
      draw: [(plot) => this.drawPinned(plot)],
    };
    this.plot = new uPlot(options, this.data ?? [[]], this.plotHost);
    this.plot.over.addEventListener('click', () => {
      const index = this.plot.cursor.idx;
      const time = this.data?.[0]?.[index];
      if (Number.isInteger(index) && time !== undefined) this.onPick(time);
    });
    if (this.data) this.setData(this.data, this.xRange);
  }

  setPinned(pinned) {
    this.pinned = pinned;
    this.plot?.redraw(false);
  }

  // drawPinned marks the point of the pinned bucket with a line, in a band as
  // wide as one bucket, centered on the point that the person clicked.
  drawPinned(plot) {
    if (!this.pinned) return;
    const { min, max } = plot.scales.x;
    if (this.pinned.from < min || this.pinned.from > max) return;
    const { top, height, left, width } = plot.bbox;
    const center = plot.valToPos(this.pinned.from, 'x', true);
    const half = Math.max(devicePixelRatio, (plot.valToPos(this.pinned.to, 'x', true) - center) / 2);
    const start = Math.max(left, center - half);
    const end = Math.min(left + width, center + half);
    const line = Math.max(1, Math.round(1.5 * devicePixelRatio));
    const context = plot.ctx;
    context.save();
    context.fillStyle = withAlpha(this.colors.pinned, 0.14);
    context.fillRect(start, top, end - start, height);
    context.fillStyle = this.colors.pinned;
    context.fillRect(Math.round(center - line / 2), top, line, height);
    context.restore();
  }

  setData(data, xRange) {
    this.data = data;
    this.xRange = xRange;
    this.plotHost.setAttribute('aria-label', this.describe(data));
    if (!this.plot) return;
    this.plot.setData(data, false);
    this.plot.setScale('x', { min: xRange[0], max: xRange[1] });
    this.showLegend(this.plot.cursor.idx);
  }

  resize() {
    const width = this.plotHost.clientWidth;
    if (this.plot && width > 0 && width !== this.plot.width) this.plot.setSize({ width, height: CHART_HEIGHT });
  }

  showLegend(cursorIndex) {
    const points = this.data?.[0]?.length ?? 0;
    // After a range change the cursor can point past the new data.
    const hovering = Number.isInteger(cursorIndex) && cursorIndex >= 0 && cursorIndex < points;
    const index = hovering ? cursorIndex : points - 1;
    if (index < 0) {
      for (const item of this.legendItems) item.value.textContent = '-';
      this.time.textContent = '';
      return;
    }
    for (const item of this.legendItems) {
      item.value.textContent = item.format(this.data[item.column][index] ?? null);
    }
    const time = pointFormat.format(new Date(this.data[0][index] * 1000));
    this.time.textContent = hovering ? time : `Latest: ${time}`;
  }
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

function createRequestsChart(trends) {
  const count = (value) => formatNumber(value ?? 0);
  return new TrendChart({
    onPick: trends.pick,
    legend: [
      { label: 'Scanned', color: 'scanned', swatch: 'line', column: 1, format: count },
      { label: 'With secrets', color: 'secrets', swatch: 'line', column: 2, format: count },
      { label: 'Blocked', color: 'blocked', swatch: 'dot', column: 3, format: count },
    ],
    describe([times, scanned, withSecrets, blocked]) {
      if (!times.length) return 'Requests chart: no data yet.';
      const highest = peak(times, scanned);
      return `Requests in ${trends.rangeDescription()}: ${formatNumber(sum(scanned))} scanned, ${formatNumber(sum(withSecrets))} with secrets, ${formatNumber(sum(blocked))} blocked. Most scanned: ${formatNumber(highest.value)} at ${highest.time}.`;
    },
    build(colors, width) {
      const options = baseOptions(colors, width);
      return {
        ...options,
        scales: {
          x: { time: true },
          y: { range: (_plot, _min, max) => [0, Math.max(4, max * 1.1)] },
        },
        axes: [
          { ...options.axis, size: 28, space: 72, values: timeAxisValues },
          { ...options.axis, size: fitAxisToLabels, values: (_plot, splits) => splits.map((value) => formatCompact(value)) },
        ],
        series: [
          {},
          { stroke: colors.scanned, width: 1.5, fill: verticalGradient(colors.scanned, 0.22), points: { show: false } },
          { stroke: colors.secrets, width: 1.5, fill: verticalGradient(colors.secrets, 0.18), points: { show: false } },
          // Only dots, in a ring of the card color, so they stand out on the lines.
          { stroke: colors.blocked, width: 0, paths: () => null, points: { show: true, size: 8, width: 2, stroke: colors.card, fill: colors.blocked } },
        ],
      };
    },
  });
}

function createMemoryChart(trends) {
  const mib = (value) => (value === null ? '-' : formatBytes(value * MIB));
  return new TrendChart({
    onPick: trends.pick,
    legend: [
      { label: 'Go memory', color: 'memory', swatch: 'line', column: 1, format: mib },
      { label: 'Memory limit', color: 'limit', swatch: 'dash', column: 2, format: mib },
    ],
    describe([times, memory, limit]) {
      if (!times.length) return 'Memory chart: no data yet.';
      const highest = peak(times, memory);
      return `Go memory in ${trends.rangeDescription()}: highest ${mib(highest.value)} at ${highest.time}, memory limit ${mib(limit[0])}.`;
    },
    build(colors, width) {
      const options = baseOptions(colors, width);
      // The limit is a reference line: it has no hover point.
      options.cursor.points.size = (_plot, seriesIndex) => (seriesIndex === 2 ? 0 : 8);
      options.cursor.points.width = (_plot, seriesIndex) => (seriesIndex === 2 ? 0 : 2);
      return {
        ...options,
        scales: {
          x: { time: true },
          y: { range: (_plot, _min, max) => [0, Math.max(16, max * 1.08)] },
        },
        axes: [
          { ...options.axis, size: 28, space: 72, values: timeAxisValues },
          { ...options.axis, size: fitAxisToLabels, values: (_plot, splits) => splits.map((value) => `${formatCompact(value)} MiB`) },
        ],
        series: [
          {},
          { stroke: colors.memory, width: 1.5, fill: verticalGradient(colors.memory, 0.2), points: { show: false } },
          { stroke: colors.limit, width: 1, dash: [4, 4], points: { show: false } },
        ],
      };
    },
  });
}

// createTrends returns the Trends card. It lives across refreshes: update()
// gives the plots new data, so they do not flicker. A click on a chart pins
// its bucket: onPick gets { from, to } in Unix seconds, and the other cards
// show that bucket only.
export function createTrends({ onPick }) {
  let range = RANGES[1];
  let status = null;
  let created = false;
  let pinned = null;
  const trends = {
    rangeDescription: () => range.description,
    pick: (time) => onPick(pinned?.from === time ? null : { from: time, to: time + range.step }),
  };
  const requests = createRequestsChart(trends);
  const memory = createMemoryChart(trends);
  const charts = [requests, memory];
  const empty = element('p', { class: 'trend-empty' }, 'The charts start after the first full minute of the plugin.');

  const rangeButtons = RANGES.map((option) =>
    element(
      'button',
      {
        class: 'segmented__button',
        type: 'button',
        'aria-pressed': String(option === range),
        onclick: () => {
          range = option;
          rangeButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(RANGES[index] === option)));
          update(status);
        },
      },
      option.label,
    ),
  );

  const pinSlot = createPinSlot(formatWindow, () => onPick(null));
  const pinText = element('span', { class: 'trends__pin-text' });
  const pinArea = element('div', { class: 'trends__pin' }, pinSlot.element, pinText);
  const cardElement = element(
    'section',
    { class: 'card' },
    element(
      'header',
      { class: 'card__header' },
      element('h2', { class: 'card__title' }, 'Trends'),
      pinArea,
      element('div', { class: 'segmented', role: 'group', 'aria-label': 'Time range' }, rangeButtons),
    ),
    element('div', { class: 'card__body trends' }, empty, charts.map((chart) => chart.element)),
  );

  function update(nextStatus) {
    status = nextStatus;
    const history = status?.history;
    const hasData = Boolean(history?.requests_scanned?.length);
    empty.hidden = hasData;
    for (const chart of charts) chart.element.hidden = !hasData;
    if (!hasData) return;
    const nowSeconds = Math.floor(new Date(status.now).getTime() / 1000);
    const columns = rebucket(history, range.seconds, range.step, nowSeconds);
    const startedSeconds = Math.floor(new Date(status.started_at).getTime() / 1000);
    const lastTime = columns.time[columns.time.length - 1] ?? nowSeconds;
    const xRange = [Math.max(nowSeconds - range.seconds, startedSeconds), lastTime];
    const bucket = range.step === 60 ? 'minute' : `${range.step / 60} minutes`;
    const limitMiB = status.memory.memory_limit_bytes / MIB;
    requests.setTitle(`Requests per ${bucket}`);
    memory.setTitle(`Go memory, highest per ${bucket}`);
    requests.setData(
      [
        columns.time,
        columns.requests_scanned,
        columns.requests_with_secrets,
        columns.requests_blocked.map((value) => (value > 0 ? value : null)),
      ],
      xRange,
    );
    memory.setData([columns.time, columns.memory_bytes_max.map((value) => value / MIB), columns.time.map(() => limitMiB)], xRange);
  }

  function renderPin() {
    pinSlot.set(pinned);
    pinText.textContent = pinned ? 'The rules and recent secrets below show this time only.' : 'Click a chart to see the rules and recent secrets of that time.';
  }
  renderPin();

  function createPlots() {
    const colors = chartColors();
    for (const chart of charts) chart.create(colors);
  }

  // The plots are made when the card first has a width: a hidden tab has none.
  new ResizeObserver(() => {
    if (cardElement.clientWidth === 0) return;
    if (!created) {
      created = true;
      createPlots();
      return;
    }
    for (const chart of charts) chart.resize();
  }).observe(cardElement);

  return {
    element: cardElement,
    update,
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
