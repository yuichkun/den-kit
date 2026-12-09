// Copy, paste and duplicate for the selection: the same in the patch and in the
// plugin view (a widget is a module there too; decorations are the plugin's
// own). Cables between copied modules come along, so do groups copied whole; a
// lamp or readout copied with the control it points at points at the copy; pasted
// things shift a little so they do not hide the originals, and in the patch further
// on while a pasted module would land on another (placement.ts).
import type { Intent } from '../work/ops.ts';
import { checkPlacement } from '../work/part-ops.ts';
import { nextNodeId, type PatchDocument, type PatchNode } from '../work/schema.ts';
import type { UiElement } from '../work/ui.ts';
import type { KitSession } from './session.ts';
import { clearOffset, PASTE_STEP } from './placement.ts';

interface Copied {
  nodes: PatchNode[];
  edges: PatchDocument['edges'][string][];
  elements: UiElement[];
  groups: string[][];
}
let copied: Copied | null = null;

export function copySelection(session: KitSession): boolean {
  const doc = session.doc.value,
    picked = new Set(session.selection.value);
  const ids = new Set([...picked].filter(id => doc.nodes[id]));
  const elements = [...picked].map(id => doc.ui.elements[id]).filter((e): e is UiElement => !!e);
  if (!ids.size && !elements.length) return false;
  copied = {
    nodes: [...ids].map(id => doc.nodes[id]!),
    edges: Object.values(doc.edges).filter(e => ids.has(e.from.node) && ids.has(e.to.node)),
    elements,
    groups: Object.values(doc.ui.groups).filter(m => m.every(id => picked.has(id))),
  };
  return true;
}

/**
 * Paste what was copied (into the part the patch view shows, or the main patch); the new things become the selection.
 * Modules that cannot go there stay behind and the rest is pasted: the toast says why. A module the patch has one of,
 * such as Out, stays behind without a word.
 */
export function paste(session: KitSession): boolean {
  if (!copied) return false;
  const doc = session.doc.value;
  const inside = session.scope.value;
  const { clipboard, left, why } = fitting(session, copied, inside);
  const rename = new Map<string, string>();
  const intents: Intent[] = [];
  const taken = new Set([
    ...Object.keys(doc.nodes),
    ...Object.keys(doc.ui.elements),
    ...Object.keys(doc.ui.groups),
  ]);
  const fresh = (old: string) => {
    const id = nextNodeId(doc, old.replace(/\d+$/, '') || 'node', taken);
    taken.add(id);
    rename.set(old, id);
    return id;
  };
  const nodes = clipboard.nodes.filter(n => !session.catalog.find(n.type)?.singleton);
  const shift = clearOffset(
    doc,
    inside,
    nodes.map(n => n.pos),
    PASTE_STEP,
    1,
  );
  for (const n of nodes) {
    const id = fresh(n.id);
    const { iface: _, ...rest } = n;
    intents.push({
      op: 'addNode',
      node: {
        ...rest,
        id,
        inside,
        pos: { x: n.pos.x + shift.x, y: n.pos.y + shift.y },
        panel: n.panel ? { ...n.panel, x: n.panel.x + 20, y: n.panel.y + 20 } : undefined,
      },
    });
  }
  for (const e of clipboard.edges)
    if (rename.has(e.from.node) && rename.has(e.to.node))
      intents.push({
        op: 'connect',
        from: { node: rename.get(e.from.node)!, port: e.from.port },
        to: { node: rename.get(e.to.node)!, port: e.to.port },
      });
  for (const el of clipboard.elements) {
    const id = fresh(el.id);
    const bound =
      'bind' in el && el.bind ? { bind: el.bind.replace(/^[^.@]+/, m => rename.get(m) ?? m) } : {};
    intents.push({
      op: 'addElement',
      element: {
        ...el,
        ...bound,
        id,
        rect: { ...el.rect, x: el.rect.x + 20, y: el.rect.y + 20 },
      } as never,
    });
  }
  for (const members of clipboard.groups) {
    const ids = members.map(m => rename.get(m)).filter((m): m is string => !!m);
    if (ids.length >= 2) intents.push({ op: 'group', ids });
  }
  if (!intents.length) {
    if (left) session.toast('info', `Nothing to paste here: ${why}.`);
    return false;
  }
  const r = session.commit(intents, { label: 'Paste' });
  if (!r.ok) {
    session.toast('warn', `${r.error.message}${r.error.hint ? ` ${r.error.hint}` : ''}`);
    return false;
  }
  session.select([...rename.values()]);
  if (left)
    session.toast(
      'info',
      `Pasted all but ${left === 1 ? 'one module' : `${left} modules`}: ${why}.`,
    );
  return true;
}

/** What was copied without the modules that cannot go into `inside`, how many those are and why they cannot. */
function fitting(session: KitSession, copied: Copied, inside: string | undefined) {
  const doc = session.doc.value;
  const why = new Set<string>();
  const nodes = copied.nodes.filter(n => {
    const def = session.catalog.find(n.type);
    if (def?.singleton) return true;
    try {
      checkPlacement(doc, session.catalog, n.type, inside, n.part);
      return true;
    } catch {
      why.add(
        def?.kind === 'partIn' || def?.kind === 'partOut'
          ? 'a part’s inputs and outputs work only inside a part'
          : def?.kind === 'widget'
            ? 'controls stay in the main patch'
            : n.part && doc.parts[n.part]
              ? `${doc.parts[n.part]!.name} cannot go inside itself`
              : 'the part it uses is no longer in this work',
      );
      return false;
    }
  });
  return {
    clipboard: { ...copied, nodes },
    left: copied.nodes.length - nodes.length,
    why: [...why].join('; '),
  };
}

export function duplicate(session: KitSession): boolean {
  return copySelection(session) && paste(session);
}

/** Keys that should not trigger editor shortcuts: typing in a field. */
export const typing = (e: KeyboardEvent) =>
  !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]');
