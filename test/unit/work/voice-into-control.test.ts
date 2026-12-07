// A control has one value for every voice. A per-voice signal into a control that the
// sound reads is reported as an error, so the work is not compiled and nothing throws
// while it is generated; a control that nothing reads may still follow one.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { History, commit } from '../../../src/work/history.ts';
import type { Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { validate } from '../../../src/work/validate.ts';

/** The bass starter with a control `w1` fed from the filter envelope, which is per voice. */
function fed(type: string, drives: boolean): PatchDocument {
  const history = new History();
  let doc = starter('bass', catalog);
  const step = (intents: Intent[]) => {
    const r = commit(history, doc, intents, catalog);
    if (!r.ok) throw r.error;
    doc = r.doc;
  };
  step([{ op: 'addNode', node: { id: 'w1', type, panel: { x: 10, y: 10, w: 80, h: 80 } } }]);
  const [input] = catalog.inputs(doc.nodes.w1!);
  const [output] = catalog.outputs(doc.nodes.w1!);
  if (drives)
    step([
      {
        op: 'connect',
        from: { node: 'w1', port: output!.id },
        to: { node: 'aenv1', port: 'decay' },
      },
    ]);
  step([
    {
      op: 'connect',
      from: { node: 'fenv1', port: 'level' },
      to: { node: 'w1', port: input!.id },
      id: 'fromVoice',
    },
  ]);
  return doc;
}
const errors = (doc: PatchDocument) =>
  validate(doc, catalog).issues.filter(i => i.severity === 'error');

describe('a per-voice signal into a control', () => {
  for (const type of ['ui.knob', 'ui.slider', 'ui.toggle', 'ui.button', 'ui.xy'])
    it(`${type}: an error when the sound reads the control, and nothing throws`, () => {
      const doc = fed(type, true);
      expect(errors(doc)).toMatchObject([
        { code: 'voice-to-global', node: 'w1', edge: 'fromVoice' },
      ]);
      expect(errors(doc)[0]!.message).toMatch(
        /is global; per-voice signals must pass through Voice Mix first\.$/,
      );
      expect(generate(doc, catalog).hash).toBe('');

      const unread = fed(type, false);
      expect(errors(unread)).toEqual([]);
      expect(generate(unread, catalog).hash).not.toBe('');
    });
});
