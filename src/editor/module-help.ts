// Short guidance for the person making sound. Names, port metadata and limits
// come from the catalog. A work can also supply its own part and codebox ports.
import type { ConfigDef, NodeDef, PortDef } from '../work/catalog.ts';
import { denHelp } from './den-help.ts';
import { kitHelp } from './kit-help.ts';
import { formatValue } from './grid-style.ts';

export interface ModuleHelp {
  summary: string;
  tip?: string;
  inputs?: Record<string, string>;
  settings?: Record<string, string>;
}

const guides = new Map(Object.entries({ ...denHelp, ...kitHelp }));

export function moduleHelp(def: NodeDef): ModuleHelp {
  return guides.get(def.type) ?? { summary: def.summary };
}

export function settingHelp(type: string, setting: ConfigDef) {
  const tips = guides.get(type)?.settings;
  if (tips && Object.hasOwn(tips, setting.id)) return tips[setting.id];
  if (setting.doc) return setting.doc;
  if (setting.id === 'min' || setting.id === 'max')
    return setting.id === 'min'
      ? 'Set the value at the start of the control’s travel.'
      : 'Set the value at the end of the control’s travel.';
  return undefined;
}

export function inputHelp(type: string, p: PortDef) {
  const tips = guides.get(type)?.inputs;
  if (tips && Object.hasOwn(tips, p.id)) return tips[p.id];
  if (p.doc) return p.doc;
  if (type === 'kit.mix' && /^level\d+$/.test(p.id))
    return 'Adjust the volume of this channel before mixing.';
  if (p.fallback) return 'Leave this input unconnected to use the signal from ' + p.fallback + '.';
  if (p.role === 'audio') return 'Connect the sound you want to process here.';
  if (p.type === 'gate') return 'Connect a gate to control when this input turns on and off.';
  if (p.id === 'value') return 'Drag the value to change it or double-click to type a number.';
  if (p.min !== undefined && p.max !== undefined && p.min > -1e6 && p.max < 1e6)
    return (
      'Set a value between ' +
      formatValue(p.min, p.unit) +
      ' and ' +
      formatValue(p.max, p.unit) +
      '.'
    );
  return 'Drag to adjust this value, double-click to type it or connect a signal to control it.';
}
