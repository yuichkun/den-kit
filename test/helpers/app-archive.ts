// The app archive of a desktop package, for tests that read files back out of it.
import { createPackage } from '@electron/asar';
import { finished } from 'node:stream/promises';

/** Packs `source` as `archive`. createPackage resolves while its stream may still be writing the last file. */
export async function packApp(source: string, archive: string) {
  await finished(await createPackage(source, archive));
}
