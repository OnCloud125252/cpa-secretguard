import { activeLocale, t } from './locale.js';

const numberFormat = new Intl.NumberFormat(activeLocale);
const compactFormat = new Intl.NumberFormat(activeLocale, { notation: 'compact', maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat(activeLocale, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});

export function formatNumber(value) {
  return numberFormat.format(value ?? 0);
}

export function formatCompact(value) {
  return compactFormat.format(value);
}

export function formatPercent(part, whole) {
  if (!whole) return '0%';
  const percent = (part / whole) * 100;
  return `${percent > 0 && percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

export function formatBytes(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes ?? 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return t(`${days} d ${hours} h`, `${days} 天 ${hours} 小時`, `${days} 天 ${hours} 小时`);
  if (hours > 0) return t(`${hours} h ${minutes} min`, `${hours} 小時 ${minutes} 分鐘`, `${hours} 小时 ${minutes} 分钟`);
  if (minutes > 0) return t(`${minutes} min`, `${minutes} 分鐘`, `${minutes} 分钟`);
  return t(`${seconds} s`, `${seconds} 秒`, `${seconds} 秒`);
}

export function formatTime(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '-' : timeFormat.format(date);
}

// formatAgo names a recent time by how long ago it was, measured against
// nowIso, the clock of the plugin, so a wrong clock in the browser does not
// matter. A time 24 hours ago or more gets its date.
export function formatAgo(iso, nowIso) {
  const milliseconds = elapsed(iso, nowIso);
  if (Number.isNaN(milliseconds)) return '-';
  const minutes = Math.floor(Math.max(0, milliseconds) / 60000);
  if (minutes < 1) return t('just now', '剛剛', '刚刚');
  if (minutes < 60) return t(`${minutes} min ago`, `${minutes} 分鐘前`, `${minutes} 分钟前`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t(`${hours} h ago`, `${hours} 小時前`, `${hours} 小时前`);
  return formatTime(iso);
}

const windowStartFormat = new Intl.DateTimeFormat(activeLocale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const windowEndFormat = new Intl.DateTimeFormat(activeLocale, { hour: 'numeric', minute: '2-digit' });

// formatWindow names a pinned chart time: one minute by its start, a longer
// time by its start and end. The end shows its day when the day changes.
export function formatWindow({ from, to }) {
  const start = windowStartFormat.format(new Date(from * 1000));
  if (to - from <= 60) return start;
  const end = new Date(to * 1000);
  const sameDay = new Date(from * 1000).toDateString() === new Date((to - 1) * 1000).toDateString();
  return `${start}–${(sameDay ? windowEndFormat : windowStartFormat).format(end)}`;
}

export function elapsed(fromIso, toIso) {
  return new Date(toIso).getTime() - new Date(fromIso).getTime();
}
