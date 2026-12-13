// A work's host label and the reserved paths on its origin.
export const BOOT_PATH = '/boot.html';
export const BOOT_SCRIPT = '/boot.js';
export const WORKER_PATH = '/worker.js';
export const CLEAR_PATH = '/clear';

export function isWorkLabel(label: string): boolean {
  return /^[a-f0-9]{32}$/.test(label);
}
