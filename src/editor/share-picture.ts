// The picture for a shared link comes from the playable work's plugin screen.
import { pluginPicture } from '../screen/look.ts';
import type { PatchDocument } from '../work/schema.ts';
import type { KitSession } from './session.ts';

export async function sharePicture(
  session: KitSession,
  doc: PatchDocument,
  hasParts: boolean,
  signal?: AbortSignal,
) {
  // A build without its code parts must not show the last successful build's parts.
  const parts = hasParts ? session.codeParts : null;
  await parts?.beforeLook(doc, signal);
  signal?.throwIfAborted();
  return pluginPicture(
    doc,
    session.catalog,
    {
      generated: session.generated.value,
      assetUrls: session.assetUrls.value,
      // Do not grant the picture's frames access to the maker's devices.
      pod: parts ? { ...parts.source, devices: undefined } : null,
    },
    { width: 1200, height: 630 },
    signal,
  );
}
