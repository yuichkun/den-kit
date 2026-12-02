import { describe, expect, it } from 'vite-plus/test';
import { aiModels, checkedSettings, validatedSettings } from '../../../bridge/codex/settings.ts';
import type { Model } from '../../../bridge/codex/protocol.ts';

const model = (id: string, isDefault: boolean, efforts: string[], speeds: string[]): Model => ({
  id,
  model: id,
  displayName: id.toUpperCase(),
  description: '',
  hidden: false,
  isDefault,
  inputModalities: ['text'],
  defaultReasoningEffort: efforts[0]!,
  supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort, description: '' })),
  serviceTiers: speeds.map(id => ({ id, name: 'Fast', description: '2x speed, increased usage' })),
});
const models = [
  model('sol', true, ['low', 'medium', 'ultra'], ['priority']),
  model('luna', false, ['low'], []),
];

describe('AI settings', () => {
  it('rejects malformed values, and reads no speed as the standard speed', () => {
    const value = { model: 'gpt-6.1-sol', effort: 'high', speed: 'priority' };
    expect(validatedSettings(value)).toEqual(value);
    expect(() => validatedSettings({ ...value, effort: 'invented' })).toThrow();
    expect(() => validatedSettings({ ...value, model: '../../other' })).toThrow();
    expect(() => validatedSettings({ ...value, speed: '../../other' })).toThrow('speed');
    expect(() => validatedSettings({ ...value, speed: 2 })).toThrow('speed');
    expect(validatedSettings({ model: 'gpt-6-luna', effort: 'low' })).toEqual({
      model: 'gpt-6-luna',
      effort: 'low',
      speed: '',
    });
  });

  it("accepts only what the chosen model offers, the default model's when none is chosen", () => {
    expect(checkedSettings({ model: '', effort: 'medium', speed: 'priority' }, models)).toEqual({
      model: '',
      effort: 'medium',
      speed: 'priority',
    });
    expect(checkedSettings({ model: 'luna', effort: 'low', speed: '' }, models).model).toBe('luna');
    expect(() => checkedSettings({ model: 'other', effort: '', speed: '' }, models)).toThrow(
      'Select a model',
    );
    expect(() => checkedSettings({ model: 'luna', effort: 'medium', speed: '' }, models)).toThrow(
      'reasoning effort',
    );
    expect(() => checkedSettings({ model: 'luna', effort: '', speed: 'priority' }, models)).toThrow(
      'speed',
    );
  });

  it("offers Codex's models with their efforts and speeds, without ultra", () => {
    expect(aiModels(models)).toEqual([
      {
        id: 'sol',
        name: 'SOL',
        isDefault: true,
        efforts: ['low', 'medium'],
        speeds: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }],
      },
      { id: 'luna', name: 'LUNA', isDefault: false, efforts: ['low'], speeds: [] },
    ]);
  });
});
