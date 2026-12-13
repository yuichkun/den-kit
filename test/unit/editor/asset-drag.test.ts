import { afterEach, expect, it, vi } from 'vite-plus/test';
import { ref } from 'vue';
import type { KitSession } from '../../../src/editor/session.ts';
import {
  assetDragging,
  draggedPaths,
  endAssetDrag,
  hasAssetDrag,
  startAssetDrag,
  takeAssetDrop,
} from '../../../src/editor/asset-drag.ts';

const paths = ['assets/one.wav', 'assets/two.wav'];
const session = () =>
  ({
    doc: { value: { files: { [paths[0]!]: {}, [paths[1]!]: {}, 'src/parts/a.ts': {} } } },
    historyVersion: ref(1),
    toast: vi.fn(),
  }) as unknown as KitSession;

function transfer() {
  const data = new Map<string, string>();
  return {
    dataTransfer: {
      get types() {
        return [...data.keys()];
      },
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type),
    },
    preventDefault: vi.fn(),
  } as unknown as DragEvent;
}
afterEach(endAssetDrag);

it('accepts the ticket exactly once in the originating session without putting paths on the drag', () => {
  const origin = session();
  const event = transfer();
  startAssetDrag(event, origin, paths);
  expect(hasAssetDrag(event)).toBe(true);
  expect(draggedPaths(origin)).toEqual(paths);
  const dt = event.dataTransfer!;
  expect(dt.types).toHaveLength(1);
  expect(dt.getData(dt.types[0]!)).not.toContain('assets/');
  expect(takeAssetDrop(event, session())).toEqual([]);
  expect(takeAssetDrop(event, origin)).toEqual(paths);
  expect(assetDragging.value).toBe(false);
  expect(takeAssetDrop(event, origin)).toEqual([]);
});

it('rejects changed works, cancelled drags, old tickets, unknown paths and project files', () => {
  const origin = session();
  for (const path of ['assets/missing.wav', 'src/parts/a.ts']) {
    const event = transfer();
    startAssetDrag(event, origin, [path]);
    expect(hasAssetDrag(event)).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  }
  const first = transfer();
  startAssetDrag(first, origin, paths);
  endAssetDrag();
  expect(takeAssetDrop(first, origin)).toEqual([]);
  const second = transfer();
  startAssetDrag(second, origin, paths);
  expect(takeAssetDrop(first, origin)).toEqual([]);
  origin.historyVersion.value++;
  expect(assetDragging.value).toBe(false);
  expect(draggedPaths(origin)).toEqual([]);
  expect(takeAssetDrop(second, origin)).toEqual([]);
});
