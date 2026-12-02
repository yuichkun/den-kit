// The app's settings (the AI model, reasoning effort and speed), kept in the app's data
// folder. bridge/codex/settings.ts checks them.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { validatedSettings } from '../bridge/codex/settings.ts';
import type { DesktopSettings } from './page/api.ts';

export const DEFAULT_SETTINGS: DesktopSettings = { model: '', effort: '', speed: '' };
export function readSettings(directory: string): DesktopSettings {
  try {
    return validatedSettings(JSON.parse(readFileSync(join(directory, 'settings.json'), 'utf8')));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
export function writeSettings(directory: string, settings: DesktopSettings) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'settings.json');
  writeFileSync(`${file}.tmp`, JSON.stringify(validatedSettings(settings), null, 2), {
    mode: 0o600,
  });
  renameSync(`${file}.tmp`, file);
}
