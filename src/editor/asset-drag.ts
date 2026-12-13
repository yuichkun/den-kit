// Only a one-use ticket goes on the drag. Asset paths stay in the originating
// editor, and a work change (including Undo) invalidates the drag.
import { computed, shallowRef } from 'vue';
import { randomId } from '../work/schema.ts';
import { ASSETS } from '../work/files.ts';
import type { KitSession } from './session.ts';

const TYPE = 'application/x-den-kit-assets';
const active = shallowRef<{
  ticket: string;
  session: KitSession;
  version: number;
  paths: readonly string[];
} | null>(null);

export function startAssetDrag(e: DragEvent, session: KitSession, paths: readonly string[]) {
  endAssetDrag();
  const files = session.doc.value.files;
  if (
    !e.dataTransfer ||
    !paths.length ||
    paths.some(path => !path.startsWith(ASSETS) || !files[path])
  ) {
    e.preventDefault();
    return;
  }
  const ticket = randomId('drag');
  e.dataTransfer.setData(TYPE, ticket);
  e.dataTransfer.effectAllowed = 'copy';
  active.value = { ticket, session, version: session.historyVersion.value, paths: [...paths] };
}

export function endAssetDrag() {
  active.value = null;
}

export const hasAssetDrag = (e: DragEvent) => !!e.dataTransfer?.types.includes(TYPE);

const current = computed(() => {
  const drag = active.value;
  return drag && drag.session.historyVersion.value === drag.version ? drag : null;
});

export const assetDragging = computed(() => !!current.value);

/** Dragover can see the type but cannot read the ticket until drop. */
export function draggedPaths(session: KitSession): readonly string[] {
  return current.value?.session === session ? current.value.paths : [];
}

export function takeAssetDrop(e: DragEvent, session: KitSession): readonly string[] {
  e.preventDefault();
  const drag = current.value;
  if (!drag || drag.session !== session || drag.ticket !== e.dataTransfer?.getData(TYPE)) {
    session.toast('warn', 'Drag the files again from Assets in this work.');
    return [];
  }
  endAssetDrag();
  return drag.paths;
}
