// Where a popup list goes inside the area it opens over (src/editor/popup-fit.ts).
import { describe, expect, it } from 'vite-plus/test';
import { POPUP_MARGIN as M, fitPopup } from '../../../src/editor/popup-fit.ts';

const list = { width: 320, height: 420 };

describe('fitPopup', () => {
  it('stays where it was asked when it fits', () => {
    expect(fitPopup({ x: 100, y: 80 }, { width: 1000, height: 800 }, list)).toEqual({
      left: 100,
      top: 80,
      roomWidth: 1000 - 2 * M,
      roomHeight: 800 - 80 - M,
    });
  });
  it('moves left instead of running past the right edge', () => {
    expect(fitPopup({ x: 900, y: 80 }, { width: 1000, height: 800 }, list).left).toBe(
      1000 - M - 320,
    );
  });
  it('never starts left of the area, and is only as wide as the area', () => {
    const p = fitPopup({ x: -40, y: 80 }, { width: 300, height: 800 }, list);
    expect(p.left).toBe(M);
    expect(p.roomWidth).toBe(300 - 2 * M);
  });
  it('hangs down into the room below when that is the larger room', () => {
    const p = fitPopup({ x: 100, y: 80 }, { width: 1000, height: 300 }, list);
    expect(p).toMatchObject({ top: 80, roomHeight: 300 - 80 - M });
    expect(p.bottom).toBeUndefined();
  });
  it('stands up from the point when it does not fit below and there is more room above', () => {
    const p = fitPopup({ x: 100, y: 480 }, { width: 1000, height: 500 }, list);
    expect(p).toMatchObject({ bottom: 500 - 480, roomHeight: 480 - M });
    expect(p.top).toBeUndefined();
  });
  it('opened at no point of its own, moves up as far as it needs to keep its height, and no further', () => {
    const at = { x: 100, y: 80 };
    expect(fitPopup(at, { width: 1000, height: 800 }, list, true)).toMatchObject({ top: 80 });
    expect(fitPopup(at, { width: 1000, height: 500 }, list, true)).toMatchObject({
      top: 500 - M - 420,
      roomHeight: 420,
    });
    expect(fitPopup(at, { width: 1000, height: 300 }, list, true)).toMatchObject({
      top: M,
      roomHeight: 300 - 2 * M,
    });
  });
  it('keeps the point inside the area', () => {
    expect(fitPopup({ x: 100, y: 900 }, { width: 1000, height: 500 }, list)).toMatchObject({
      bottom: M,
      roomHeight: 500 - 2 * M,
    });
  });
});
