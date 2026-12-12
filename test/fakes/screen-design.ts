// A local instrument screen. The model fixture responds to the editor's actual
// layout diagnostics, and loads the photo from the bundled instrument library.
import type { JsonObject } from '@earendil-works/pi-ai';
const knob = (node: string, port: string, label: string, x: number) => ({
  op: 'addControl',
  for: { node, port },
  label,
  panel: { x, y: 110, w: 96, h: 110 },
});
const caption = (
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  textStyle: JsonObject,
) => ({
  op: 'addElement',
  element: { kind: 'text', text, rect: { x, y, w, h }, textStyle },
});
export const nightScreen: JsonObject[] = [
  { op: 'setPanelSize', width: 640, height: 300 },
  {
    op: 'setLook',
    look: {
      tokens: {
        bg: '#0b1020',
        fg: '#e6f1ff',
        accent: '#3ad1ff',
        muted: '#8aa0c0',
        font: 'orbitron',
        labelFont: 'orbitron',
        valueFont: 'orbitron',
      },
      background: [
        {
          kind: 'radial',
          x: 0.5,
          y: 0.2,
          stops: [
            { color: '#1b2a55', at: 0 },
            { color: '#0b1020', at: 1 },
          ],
        },
      ],
      skins: { knob: { name: 'ring', params: { thickness: 5 } } },
    },
  },
  caption('NIGHT BASS', 24, 18, 592, 48, {
    size: 34,
    weight: 700,
    color: 'fg',
    align: 'left',
    spacing: 0.2,
  }),
  caption('a bass for driving at night', 26, 66, 400, 20, {
    size: 12,
    color: '#1c2640',
    align: 'left',
  }),
  knob('cut1', 'hz', 'Cutoff', 24),
  knob('filter1', 'resonance', 'Resonance', 70),
  knob('aenv1', 'release', 'Release', 248),
];
export function correctLayout(report: string) {
  const ops: JsonObject[] = [];
  if (report.includes('overlap'))
    ops.push({ op: 'setRect', id: 'knob2', rect: { x: 136, y: 110, w: 96, h: 110 } });
  if (/text2 .*hard to read/.test(report))
    ops.push({
      op: 'updateElement',
      id: 'text2',
      set: { textStyle: { size: 12, color: 'muted', align: 'left' } },
    });
  return ops;
}
export const photoScreen: JsonObject[] = [
  { op: 'setPanelSize', width: 1200, height: 1200 },
  {
    op: 'setLook',
    look: { background: [{ kind: 'image', asset: 'assets/den-kit/wood.jpg', fit: 'cover' }] },
  },
  caption('WOOD', 40, 40, 300, 60, { size: 40, color: '#ffffff' }),
];
