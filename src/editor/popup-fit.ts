// Where a popup list (the patch's search, the plugin's add list) goes inside the area it
// opens over: it starts at the point asked for, moves left to stay inside, opens upward when
// there is more room above, and grows no taller or wider than the room it has, so every row
// it shows is in the area and can scroll into sight. One opened at no point of its own (Tab on
// the patch) also moves up, as far as the area's top, to keep its height. The popup's own CSS
// keeps its size and caps it with the room it is given: `min(<size>, var(--room-width, <size>))`,
// and the same with `--room-height`.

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
 * area's size and `size` the popup's own size before it is fitted. With `rise`, `at` is not a
 * point the popup was opened at, and the popup moves up from it when that keeps more of its height.
 */
export function fitPopup(
  at: { x: number; y: number },
  area: { width: number; height: number },
  size: { width: number; height: number },
  rise = false,
): PopupPlace {
  const m = POPUP_MARGIN;
  const roomWidth = Math.max(0, area.width - 2 * m);
  const width = Math.min(size.width, roomWidth);
  const left = Math.max(m, Math.min(at.x, area.width - m - width));
  const top = rise ? Math.min(at.y, area.height - m - size.height) : at.y;
  const y = Math.max(m, Math.min(top, area.height - m));
  const below = area.height - m - y,
    above = y - m;
  if (size.height <= below || below >= above) return { left, top: y, roomWidth, roomHeight: below };
  return { left, bottom: area.height - y, roomWidth, roomHeight: above };
}

/** `fitPopup` for a popup placed absolutely in its offset parent, as inline style; measure it before it is fitted. */
export function fitPopupStyle(
  el: HTMLElement,
  at: { x: number; y: number },
  rise = false,
): Record<string, string> {
  const area = el.offsetParent as HTMLElement | null;
  if (!area) return {};
  const p = fitPopup(
    at,
    { width: area.clientWidth, height: area.clientHeight },
    { width: el.offsetWidth, height: el.offsetHeight },
    rise,
  );
  return {
    left: `${p.left}px`,
    top: p.top === undefined ? 'auto' : `${p.top}px`,
    bottom: p.bottom === undefined ? 'auto' : `${p.bottom}px`,
    '--room-width': `${p.roomWidth}px`,
    '--room-height': `${p.roomHeight}px`,
  };
}
