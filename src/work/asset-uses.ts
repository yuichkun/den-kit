// Where a work uses an asset: its look, the screen's elements and the controls' styles, nodes'
// settings, what codeboxes read, and the faces of the parts in use. What is inside a part nothing
// uses any more (there until its transaction ends) does not count.
import { cssFontFamilies } from './css.ts';
import { partNames } from './files.ts';
import { assetReads } from './codebox-assets.ts';
import { faceAssetUses } from './face.ts';
import { collectCode } from './part-code.ts';
import { usedParts } from './parts.ts';
import type { PatchDocument } from './schema.ts';
import {
  assetUses,
  isAssetPath,
  isFontAsset,
  assetFontFamilies,
  assetsOf,
  FONT_TOKENS,
  tokenVar,
} from './ui.ts';

/** Project code can construct paths at run time. Never infer that no references means safe to remove. */
export function mayReadAssetsInCode(doc: PatchDocument): boolean {
  return (
    partNames(doc.files).length > 0 ||
    Object.values(doc.ui.elements).some(el => el.kind === 'code') ||
    Object.values(doc.parts).some(part => part.face?.elements.some(el => el.kind === 'code'))
  );
}

/** Where the work uses each asset. A part update skips its own face and checks
 * other code parts before replacing any files. */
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
  if (doc.ui.look.css) {
    const families = cssFontFamilies(doc.ui.look.css, FONT_TOKENS.map(tokenVar));
    for (const asset of Object.values(assetsOf(doc.files))) {
      if (
        isFontAsset(asset) &&
        assetFontFamilies(asset.id).some(name => families.has(name.toLowerCase()))
      )
        add(asset.id, 'css');
    }
  }
  // A My parts update must not silently replace a file another code part can read.
  const layers = skip ? Object.values(doc.ui.elements) : undefined;
  for (const def of Object.values(doc.parts))
    if (def.id !== skip && used.has(def.id) && def.face) {
      layers?.push(...def.face.elements);
      for (const path of faceAssetUses(def.face).keys()) add(path, `${def.name}'s face`);
    }
  if (layers) {
    const { assets, dynamicAssets, problem } = collectCode(doc.files, layers);
    for (const path of dynamicAssets || problem ? Object.keys(assetsOf(doc.files)) : assets)
      add(path, 'a code part');
  }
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
