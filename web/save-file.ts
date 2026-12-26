// The browser takes over the download and reports any failure itself.
import type { SaveResult } from '../src/host/index.ts';

export async function saveFile(name: string, file: Blob): Promise<SaveResult> {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return 'saved';
}
