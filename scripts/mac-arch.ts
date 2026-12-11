// Inspect the architecture of packaged macOS apps.
import { openSync, readSync, closeSync } from 'node:fs';

export type MacArch = 'arm64' | 'x64';
export const MAC_ARCHES: MacArch[] = ['arm64', 'x64'];

/** Reads the Mach-O header without running the binary (an x64 binary cannot be executed everywhere). */
export function machoArch(file: string): MacArch | 'universal' | null {
  const header = Buffer.alloc(8);
  const fd = openSync(file, 'r');
  try {
    if (readSync(fd, header, 0, 8, 0) < 8) return null;
  } finally {
    closeSync(fd);
  }
  const magic = header.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) return 'universal';
  if (header.readUInt32LE(0) !== 0xfeedfacf) return null;
  const cpu = header.readUInt32LE(4);
  return cpu === 0x0100000c ? 'arm64' : cpu === 0x01000007 ? 'x64' : null;
}
