// Where a popup list (the patch's search, the plugin's add list) goes inside the area it
// opens over: it starts at the point asked for, moves left to stay inside, opens upward when
// there is more room above, and grows no taller or wider than the room it has, so every row
// it shows is in the area and can scroll into sight. The popup's own CSS keeps its size and
// caps it with the room it is given: `min(<size>, var(--room-width, <size>))`, and the same
// with `--room-height`.

/** Room kept between a popup and the edges of its area, in px. */
export const POPUP_MARGIN = 8;

export interface PopupPlace {
  left: number;
  /** Set when the popup hangs down from the point. */
  top?: number;
  /** Set when the popup stands up from the point, measured from the area's bottom edge. */
  bottom?: number;
  /** The width and height the popup has room for. */
  roomWidth: number;
  roomHeight: number;
}

/**
 * `at` is the popup's top left corner as asked, in the area's coordinates; `area` is the
 * area's size and `size` the popup's own size before it is fitted.
 */
export function fitPopup(
  at: { x: number; y: number },
  area: { width: number; height: number },
  size: { width: number; height: number },
): PopupPlace {
  const m = POPUP_MARGIN;
  const roomWidth = Math.max(0, area.width - 2 * m);
  const width = Math.min(size.width, roomWidth);
  const left = Math.max(m, Math.min(at.x, area.width - m - width));
  const y = Math.max(m, Math.min(at.y, area.height - m));
  const below = area.height - m - y,
    above = y - m;
  if (size.height <= below || below >= above) return { left, top: y, roomWidth, roomHeight: below };
  return { left, bottom: area.height - y, roomWidth, roomHeight: above };
}

/** `fitPopup` for a popup placed absolutely in its offset parent, as inline style; measure it before it is fitted. */
export function fitPopupStyle(
  el: HTMLElement,
  at: { x: number; y: number },
): Record<string, string> {
  const area = el.offsetParent as HTMLElement | null;
  if (!area) return {};
  const p = fitPopup(
    at,
    { width: area.clientWidth, height: area.clientHeight },
    { width: el.offsetWidth, height: el.offsetHeight },
  );
  return {
    left: `${p.left}px`,
    top: p.top === undefined ? 'auto' : `${p.top}px`,
    bottom: p.bottom === undefined ? 'auto' : `${p.bottom}px`,
    '--room-width': `${p.roomWidth}px`,
    '--room-height': `${p.roomHeight}px`,
  };
}

/** Scrolls a popup's list just enough to show `row`, without scrolling anything around the popup. */
export function keepInSight(row: Element | null | undefined) {
  const list = row?.parentElement;
  if (!row || !list) return;
  const r = row.getBoundingClientRect(),
    l = list.getBoundingClientRect();
  if (r.top < l.top) list.scrollTop -= l.top - r.top;
  else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom;
}
