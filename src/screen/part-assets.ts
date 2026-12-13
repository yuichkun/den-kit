// Only info crosses the frame boundary. Keep the contents key and resolved URL
// here so replacing a file with one of the same size also invalidates its URL.
import { computed } from 'vue';
import { assetType, listAssets } from '../work/asset-list.ts';
import { assetText, type WorkFile } from '../work/files.ts';
import { assetSource } from '../work/ui.ts';

export interface PartAsset {
  source: string;
  url: string | undefined;
  info: {
    path: string;
    name: string;
    type: ReturnType<typeof assetType>;
    mime: string;
    bytes: number;
    available: boolean;
  };
  duration?: () => Promise<number | null>;
}

export function partAssets(
  files: () => Readonly<Record<string, WorkFile>>,
  urls: () => Readonly<Record<string, string>>,
  soundDuration: (url: string) => Promise<number | null>,
) {
  const currentFiles = computed(files);
  return computed<ReadonlyMap<string, PartAsset>>(previous => {
    const entries = currentFiles.value;
    const resolved = urls();
    const next = new Map<string, PartAsset>();
    let changed = false;
    for (const asset of listAssets(entries)) {
      const { id: path, name, bytes, mime } = asset;
      const text = assetText(entries, path);
      const url = resolved[path];
      const source = text ?? assetSource(asset);
      const before = previous?.get(path);
      if (
        before &&
        before.source === source &&
        before.url === url &&
        before.info.bytes === bytes &&
        before.info.mime === mime
      ) {
        next.set(path, before);
        continue;
      }
      changed = true;
      const type = assetType(path);
      next.set(path, {
        source,
        url,
        info: { path, name, type, mime, bytes, available: text !== null || !!url },
        duration: type === 'audio' && url ? () => soundDuration(url) : undefined,
      });
    }
    return !changed && previous?.size === next.size ? previous : next;
  });
}
