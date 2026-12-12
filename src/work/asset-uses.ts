// Where a work uses an asset: its look, the screen's elements and the controls' styles, nodes'
// settings, what codeboxes read, and the faces of the parts in use. What is inside a part nothing
// uses any more (there until its transaction ends) does not count.
import { assetReads } from './codebox-assets.ts';
import { faceAssetUses } from './face.ts';
import { usedParts } from './parts.ts';
import type { PatchDocument } from './schema.ts';
import { assetUses, isAssetPath } from './ui.ts';

/** Where the work uses each asset, leaving out the face of part `skip`. */
export function workAssetUses(doc: PatchDocument, skip?: string): Map<string, string[]> {
  const used = usedParts(doc);
  const nodes = Object.values(doc.nodes).filter(n => n.inside === undefined || used.has(n.inside));
  const uses = assetUses(
    doc.ui,
    nodes.map(n => [n.id, n.style]),
  );
  const add = (path: string, where: string) => {
    const list = uses.get(path);
    if (list) list.push(where);
    else uses.set(path, [where]);
  };
  for (const def of Object.values(doc.parts))
    if (def.id !== skip && used.has(def.id) && def.face)
      for (const path of faceAssetUses(def.face).keys()) add(path, `${def.name}'s face`);
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node.config))
      if (isAssetPath(value)) add(value, `${node.id}'s ${key}`);
    if (node.code) for (const path of assetReads(node.code)) add(path, `${node.id}'s code`);
  }
  for (const [path, list] of uses) uses.set(path, [...new Set(list)]);
  return uses;
}

export function usesOfAsset(doc: PatchDocument, path: string, skip?: string): string[] {
  return workAssetUses(doc, skip).get(path) ?? [];
}
