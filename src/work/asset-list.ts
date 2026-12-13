// Stored and bundled assets plus text data kept inline in the project.
// Keep the work's insertion order here, including text files added between pictures and sounds.
import { assetText, typeOfPath, type WorkFile } from './files.ts';
import { assetsOf, isAssetPath, type AssetMeta } from './ui.ts';

export function assetType(path: string): 'audio' | 'image' | 'font' | 'other' {
  const { as } = typeOfPath(path);
  return as === 'audio' || as === 'image' || as === 'font' ? as : 'other';
}

export function listAssets(files: Readonly<Record<string, WorkFile>>): AssetMeta[] {
  const stored = assetsOf(files);
  const list: AssetMeta[] = [];
  for (const path of Object.keys(files)) {
    if (!isAssetPath(path)) continue;
    const text = assetText(files, path);
    list.push(
      text === null
        ? stored[path]!
        : {
            id: path,
            name: path.split('/').at(-1)!,
            mime: typeOfPath(path).type,
            bytes: new TextEncoder().encode(text).byteLength,
          },
    );
  }
  return list;
}
