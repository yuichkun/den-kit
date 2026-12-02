import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { readSettings, validatedSettings, writeSettings } from '../../../desktop/settings.ts';

describe('desktop settings', () => {
  it('persists only the chosen settings and rejects malformed values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'den-kit-settings-'));
    try {
      const value = { model: 'gpt-6.1-sol', effort: 'high', speed: 'priority' };
      writeSettings(dir, value);
      expect(readSettings(dir)).toEqual(value);
      expect(Object.keys(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')))).toEqual([
        'model',
        'effort',
        'speed',
      ]);
      expect(() => validatedSettings({ ...value, effort: 'invented' })).toThrow();
      expect(() => validatedSettings({ ...value, model: '../../other' })).toThrow();
      expect(() => validatedSettings({ ...value, speed: '../../other' })).toThrow('speed');
      expect(() => validatedSettings({ ...value, speed: 2 })).toThrow('speed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads a file without a speed as the standard speed, keeping its model and effort', () => {
    const dir = mkdtempSync(join(tmpdir(), 'den-kit-settings-'));
    try {
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({ model: 'gpt-6-luna', effort: 'low' }),
      );
      expect(readSettings(dir)).toEqual({ model: 'gpt-6-luna', effort: 'low', speed: '' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
