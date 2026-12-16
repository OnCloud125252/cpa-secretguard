// The zoom of the trend charts, in Unix seconds, without DOM code so it can be
// tested in Node. A zoom is { min, max } inside the full time range of the
// charts, or null for the full range.

// MIN_ZOOM_SECONDS is the shortest time a zoom shows: 10 points of a minute.
export const MIN_ZOOM_SECONDS = 10 * 60;
// FINE_ZOOM_SECONDS: a zoom this short or shorter shows one point per minute,
// also in the 24-hour and 48-hour ranges, which have a point per 5 and per 10
// minutes.
export const FINE_ZOOM_SECONDS = 6 * 3600;

// fitZoom keeps a zoom inside full = [start, end]. It returns null when the
// zoom covers the full range, so the charts follow new data again.
export function fitZoom(zoom, full) {
  if (!zoom) return null;
  const [start, end] = full;
  const fullWidth = end - start;
  const width = Math.max(Math.min(MIN_ZOOM_SECONDS, fullWidth), zoom.max - zoom.min);
  if (width >= fullWidth) return null;
  const min = Math.min(Math.max(zoom.min, start), end - width);
  return { min, max: min + width };
}

// zoomAround scales the shown time by factor around anchor, so the time under
// the pointer stays under it. A factor below 1 zooms in.
export function zoomAround(zoom, full, anchor, factor) {
  const [start, end] = zoom ? [zoom.min, zoom.max] : full;
  const at = Math.min(Math.max(anchor, start), end);
  const min = at - (at - start) * factor;
  return fitZoom({ min, max: min + (end - start) * factor }, full);
}

// panZoom moves a zoom by seconds, and stops at the ends of the full range.
export function panZoom(zoom, full, seconds) {
  if (!zoom) return null;
  return fitZoom({ min: zoom.min + seconds, max: zoom.max + seconds }, full);
}

// zoomStep returns the seconds per point: rangeStep, or one minute for a
// short zoom.
export function zoomStep(zoom, rangeStep) {
  return zoom && zoom.max - zoom.min <= FINE_ZOOM_SECONDS ? 60 : rangeStep;
}

// wheelFactor turns a wheel event into a zoom factor. Pinch on a trackpad
// sends small steps, a mouse wheel large ones, so each step is capped.
export function wheelFactor(deltaY, deltaMode) {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(Math.max(-50, Math.min(50, pixels)) * 0.01);
}
