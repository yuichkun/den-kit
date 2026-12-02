// The AI settings a person chooses (the model, reasoning effort and speed), checked
// against what Codex offers. Shared by the hosts that run Codex on the person's
// computer: the desktop app keeps them in its data folder (desktop/settings.ts), and
// the development host keeps them until `vp run dev` stops.
import type { AIModel, AISettings, AISettingsInfo } from '../../src/host/ai.ts';
import type { CodexClient } from './client.ts';
import type { Model } from './protocol.ts';

/** Settings of the right shape; throws on anything else. */
export function validatedSettings(value: unknown): AISettings {
  if (!value || typeof value !== 'object') throw new Error('Invalid settings.');
  const s = value as Partial<AISettings>;
  if (typeof s.model !== 'string' || s.model.length > 120 || !/^[\w.:-]*$/.test(s.model))
    throw new Error('Invalid model.');
  if (
    typeof s.effort !== 'string' ||
    !['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(s.effort)
  )
    throw new Error('Invalid reasoning effort.');
  // No speed is the standard speed, so a file from a version without the setting keeps its model and effort.
  const speed = s.speed ?? '';
  if (typeof speed !== 'string' || speed.length > 120 || !/^[\w.:-]*$/.test(speed))
    throw new Error('Invalid speed.');
  return { model: s.model, effort: s.effort, speed };
}

/** Codex's models as Settings offers them, without "ultra" (it runs sub-agents by Codex's own rules, outside den-kit's limits). */
export function aiModels(models: Model[]): AIModel[] {
  return models.map(m => ({
    id: m.id,
    name: m.displayName,
    isDefault: m.isDefault,
    efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort).filter(e => e !== 'ultra'),
    speeds: m.serviceTiers.map(t => ({ id: t.id, name: t.name, description: t.description })),
  }));
}

/** Settings the chosen model (or the default one) accepts; throws a reason Settings explains otherwise. */
export function checkedSettings(value: unknown, models: Model[]): AISettings {
  const next = validatedSettings(value);
  const model = next.model
    ? models.find(m => m.id === next.model || m.model === next.model)
    : models.find(m => m.isDefault);
  if (next.model && !model) throw new Error('Select a model from the available list.');
  if (
    next.effort &&
    model &&
    !model.supportedReasoningEfforts.some(e => e.reasoningEffort === next.effort)
  )
    throw new Error('This model does not support that reasoning effort.');
  if (next.speed && model && !model.serviceTiers.some(t => t.id === next.speed))
    throw new Error('This model does not offer that speed.');
  return next;
}

/** What Settings shows about the settings: the chosen ones, Codex's models and whether they can change now. */
export function settingsInfo(codex: CodexClient): AISettingsInfo {
  return {
    settings: codex.settings,
    models: aiModels(codex.models),
    codex: codex.status,
    aiBusy: codex.busy,
  };
}
