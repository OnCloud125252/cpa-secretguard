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
// The strip under the requests plot that marks the minutes in which a secret
// went to the model API unchanged. A count of 1 on the request scale would
// hide at the bottom of the plot, so the strip shows these minutes on its own.
const STRIP_SPACE = 14;
const STRIP_HEIGHT = 8;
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
    exposed: read('--chart-exposed'),
    memory: read('--chart-memory'),
    cache: read('--chart-cache'),
    limit: read('--chart-limit'),
    pinned: read('--primary'),
  };
}

// The areas of the memory chart, from the bottom up, and their swatches.
function withAreaColors(colors) {
  return {
    ...colors,
    memoryData: withAlpha(colors.limit, 0.55),
    memoryCache: withAlpha(colors.cache, 0.6),
    memoryRequests: withAlpha(colors.memory, 0.7),
    memoryFree: withAlpha(colors.memory, 0.22),
    memoryRuntime: withAlpha(colors.limit, 0.22),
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
  constructor({ legend, build, describe, onPick, height = CHART_HEIGHT, drawExtra = null }) {
    this.height = height;
    this.drawExtra = drawExtra;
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
              { class: 'trend__item', title: item.title },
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
  create(baseColors) {
    const colors = withAreaColors(baseColors);
    this.plot?.destroy();
    for (const swatch of this.element.querySelectorAll('.trend__swatch')) {
      swatch.style.setProperty('--swatch', colors[swatch.dataset.series]);
    }
    this.colors = colors;
    const options = this.build(colors, Math.max(240, this.plotHost.clientWidth));
    options.height = this.height;
    options.hooks = {
      setLegend: [(plot) => this.showLegend(plot.cursor.idx)],
      draw: [
        (plot) => {
          this.drawExtra?.(plot, this);
          this.drawPinned(plot);
        },
      ],
    };
    this.plot = new uPlot(options, this.data ?? [[]], this.plotHost);
    this.plot.over.addEventListener('click', () => {
      const index = this.plot.cursor.idx;
      const time = this.data?.[0]?.[index];
      if (Number.isInteger(index) && time !== undefined) this.onPick(time);
    });
    if (this.data) this.setData(this.data, this.xRange, this.extra);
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

  // extra holds columns that only the legend shows, by name.
  setData(data, xRange, extra = {}) {
    this.data = data;
    this.xRange = xRange;
    this.extra = extra;
    this.plotHost.setAttribute('aria-label', this.describe(data, extra));
    if (!this.plot) return;
    this.plot.setData(data, false);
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
    const index = hovering ? cursorIndex : points - 1;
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

// drawExposedStrip fills the strip under the plot for each bucket with a
// secret sent unchanged. Neighbor buckets join into one bar, so a session that
// sends the secret again and again shows as one stretch of time.
function drawExposedStrip(plot, chart) {
  const exposed = chart.extra?.exposed ?? [];
  const times = chart.data?.[0] ?? [];
  const { left, width, top, height } = plot.bbox;
  const ratio = devicePixelRatio;
  const y = top + height + Math.round(((STRIP_SPACE - STRIP_HEIGHT) / 2) * ratio);
  const barHeight = Math.round(STRIP_HEIGHT * ratio);
  const context = plot.ctx;
  context.save();
  context.fillStyle = withAlpha(chart.colors.exposed, 0.12);
  context.fillRect(left, y, width, barHeight);
  context.fillStyle = chart.colors.exposed;
  const step = times.length > 1 ? times[1] - times[0] : 60;
  let start = null;
  const flush = (end) => {
    const from = Math.max(left, plot.valToPos(start - step / 2, 'x', true));
    const to = Math.min(left + width, plot.valToPos(end + step / 2, 'x', true));
    if (to > from) context.fillRect(from, y, Math.max(ratio, to - from), barHeight);
    start = null;
  };
  times.forEach((time, index) => {
    if ((exposed[index] ?? 0) > 0) {
      if (start === null) start = time;
      if (index === times.length - 1 || !((exposed[index + 1] ?? 0) > 0)) flush(time);
    }
  });
  context.restore();
}

function createRequestsChart(trends) {
  const count = (value) => formatNumber(value ?? 0);
  return new TrendChart({
    onPick: trends.pick,
    // Taller by the strip, so its plot area is as tall as the memory chart's.
    height: CHART_HEIGHT + STRIP_SPACE,
    drawExtra: drawExposedStrip,
    legend: [
      { label: 'Scanned', color: 'scanned', swatch: 'line', column: 1, format: count },
      { label: 'With secrets', color: 'secrets', swatch: 'line', column: 2, format: count },
      {
        label: 'Sent unchanged',
        color: 'exposed',
        swatch: 'strip',
        extra: 'exposed',
        format: count,
        title: 'Requests in which a signed field, such as thinking text, held a secret. The plugin cannot change signed fields, so the secret went to the model API.',
      },
      { label: 'Blocked', color: 'blocked', swatch: 'dot', column: 3, format: count },
    ],
    describe([times, scanned, withSecrets, blocked], { exposed = [] } = {}) {
      if (!times.length) return 'Requests chart: no data yet.';
      const highest = peak(times, scanned);
      return `Requests in ${trends.rangeDescription()}: ${formatNumber(sum(scanned))} scanned, ${formatNumber(sum(withSecrets))} with secrets, ${formatNumber(sum(exposed))} sent a secret unchanged, ${formatNumber(sum(blocked))} blocked. Most scanned: ${formatNumber(highest.value)} at ${highest.time}.`;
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
          // Space for the strip, right under the plot. drawExposedStrip draws it.
          { scale: 'x', side: 2, size: STRIP_SPACE, gap: 0, values: (_plot, splits) => splits.map(() => ''), grid: { show: false }, ticks: { show: false }, border: { show: false } },
          // Axes after the first default to the y scale: name each scale.
          { ...options.axis, scale: 'x', side: 2, size: 28, space: 72, values: timeAxisValues },
          { ...options.axis, scale: 'y', side: 3, size: fitAxisToLabels, values: (_plot, splits) => splits.map((value) => formatCompact(value)) },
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
  return new TrendChart({
    onPick: trends.pick,
    drawExtra: drawLimitLabel,
    legend: [
      {
        label: 'Total',
        color: 'memory',
        swatch: 'line',
        extra: 'total',
        format: mib,
        title: 'The memory that the Go memory limit counts. The dashed line is memory_limit_mib, and shows when the total comes near it. Above the limit, the plugin collects garbage more often.',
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
      return `Go memory in ${trends.rangeDescription()}: highest ${mib(highest.value)} at ${highest.time} (${parts}), memory limit ${mib(data[MEMORY_TOTAL_SERIES + 1][0])}.`;
    },
    build(colors, width) {
      const options = baseOptions(colors, width);
      // Only the total has a hover point: the areas are its parts.
      options.cursor.points.size = (_plot, seriesIndex) => (seriesIndex === MEMORY_TOTAL_SERIES ? 8 : 0);
      options.cursor.points.width = (_plot, seriesIndex) => (seriesIndex === MEMORY_TOTAL_SERIES ? 2 : 0);
      const edge = { width: 0, points: { show: false } };
      return {
        ...options,
        scales: {
          x: { time: true },
          // The scale follows the total, not the limit, so the parts stay
          // readable. The limit line shows when the total comes near it.
          y: {
            range: (plot) => {
              const totals = plot.data[MEMORY_TOTAL_SERIES] ?? [];
              const highest = totals.reduce((result, value) => Math.max(result, value ?? 0), 0);
              const limit = plot.data[MEMORY_TOTAL_SERIES + 1]?.[0] ?? 0;
              const top = highest * 1.2 >= limit * 0.8 ? Math.max(highest, limit) * 1.08 : highest * 1.2;
              return [0, Math.max(16, top)];
            },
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
          ...MEMORY_PARTS.slice(0, -1).map((part, index) => ({ ...edge, fill: index === 0 ? colors[part.color] : undefined })),
          { stroke: colors.memory, width: 1.5, points: { show: false } },
          { stroke: colors.limit, width: 1, dash: [4, 4], points: { show: false } },
        ],
        bands: MEMORY_PARTS.slice(1).map((part, index) => ({ series: [index + 2, index + 1], fill: colors[part.color] })),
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
    const dots = (values) => values.map((value) => (value > 0 ? value : null));
    requests.setData(
      [columns.time, columns.requests_scanned, columns.requests_with_secrets, dots(columns.requests_blocked)],
      xRange,
      { exposed: columns.requests_exposed },
    );
    const toMiB = (values) => values.map((value) => value / MIB);
    const parts = Object.fromEntries(MEMORY_PARTS.map((part) => [part.key, toMiB(columns[`memory_${part.key}_bytes`])]));
    const sums = [];
    let running = columns.time.map(() => 0);
    for (const part of MEMORY_PARTS) {
      running = running.map((value, index) => value + parts[part.key][index]);
      sums.push(running);
    }
    memory.setData([columns.time, ...sums, columns.time.map(() => limitMiB)], xRange, { ...parts, total: sums[sums.length - 1] });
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
