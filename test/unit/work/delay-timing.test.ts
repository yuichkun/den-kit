import { describe, expect, it } from 'vite-plus/test';
import { SOUND_RATE } from '../../../src/sound/assets.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { validate } from '../../../src/work/validate.ts';

const timing = (doc: PatchDocument) =>
  validate(doc, catalog).issues.filter(issue => issue.code === 'delay-timing');
const edit = (doc: PatchDocument, ...ops: Intent[]) => applyIntents(doc, ops, catalog).doc;
const rhythmic = () => starter('rhythmic', catalog);

describe('when the delay passes both channels through dry', () => {
  it('checks either tap in beats against the buffer and keeps the requested rhythm', () => {
    const atLimit = edit(
      rhythmic(),
      { op: 'setValue', node: 'delay1', port: 'beatsLeft', value: 4 },
      { op: 'setValue', node: 'delay1', port: 'timeRightSeconds', value: 0 },
    );
    expect(timing(atLimit)).toEqual([]);
    const slow = edit(atLimit, { op: 'setValue', node: 'delay1', port: 'bpm', value: 119 });
    expect(timing(slow)).toMatchObject([
      {
        severity: 'warning',
        node: 'delay1',
        port: 'beatsLeft',
        message: expect.stringMatching(/both channels.*2 s.*beatsLeft.*maxDelaySeconds/),
      },
    ]);
    const sound = generate(slow, catalog);
    expect(sound.source).toBeTruthy();
    expect(sound.values).toMatchObject({ delay1_bpm: 119, delay1_beatsLeft: 4 });
    expect(
      timing(edit(slow, { op: 'setConfig', node: 'delay1', key: 'maxDelaySeconds', value: 3 })),
    ).toEqual([]);
    expect(
      timing(
        edit(
          rhythmic(),
          { op: 'setValue', node: 'delay1', port: 'bpm', value: 80 },
          { op: 'setValue', node: 'delay1', port: 'beatsRight', value: 3 },
        ),
      ),
    ).toMatchObject([{ port: 'beatsRight' }]);
  });

  it.each([
    ['den.delayFx', 'timeLeftSeconds', 2],
    ['den.delayFx', 'timeRightSeconds', 2],
    ['den.pingPongDelay', 'timeSeconds', 2],
    ['den.flanger', 'delaySeconds', 0.01],
  ] as const)(
    'checks %s %s from one sample through capacity, inclusive',
    (type, port, capacity) => {
      const at = (seconds: number) =>
        timing(
          edit(emptyDocument('t', 't'), {
            op: 'addNode',
            node: {
              id: 'fx',
              type,
              config: { maxDelaySeconds: capacity },
              values: { [port]: seconds },
            },
          }),
        );
      expect(at(0)).toMatchObject([{ port, message: expect.stringContaining('one sample') }]);
      expect(at(0.99 / SOUND_RATE)).toHaveLength(1);
      expect(at(1 / SOUND_RATE)).toEqual([]);
      expect(at(capacity)).toEqual([]);
      expect(at(capacity * 1.1)).toMatchObject([{ port }]);
    },
  );

  it('uses the current control setting and never guesses a modulated time from an idle knob', () => {
    const wired = edit(
      rhythmic(),
      { op: 'setValue', node: 'delay1', port: 'beatsLeft', value: 8 },
      {
        op: 'addNode',
        node: { id: 'beats', type: 'ui.knob', config: { max: 16 }, values: { value: 2 } },
      },
      {
        op: 'connect',
        from: { node: 'beats', port: 'out' },
        to: { node: 'delay1', port: 'beatsLeft' },
      },
    );
    expect(timing(wired)).toEqual([]);
    expect(
      timing(edit(wired, { op: 'setValue', node: 'beats', port: 'value', value: 5 })),
    ).toMatchObject([{ port: 'beatsLeft' }]);
    const signal = edit(
      rhythmic(),
      { op: 'setValue', node: 'delay1', port: 'beatsLeft', value: 8 },
      {
        op: 'connect',
        from: { node: 'in1', port: 'left' },
        to: { node: 'delay1', port: 'beatsLeft' },
      },
    );
    expect(timing(signal)).toEqual([]);
    expect(
      timing(edit(signal, { op: 'setValue', node: 'delay1', port: 'beatsRight', value: 6 })),
    ).toMatchObject([{ port: 'beatsRight' }]);
  });

  it('points to a delay inside the part whose own beat setting is too long', () => {
    const doc = edit(
      rhythmic(),
      { op: 'makePart', ids: ['delay1'], name: 'Echo' },
      { op: 'addParam', node: 'delay1', part: 'echo', port: 'beatsLeft' },
      { op: 'setValue', node: 'echo1', port: 'beatsLeft', value: 6 },
    );
    expect(timing(doc)).toMatchObject([
      { node: 'echo1', path: ['echo1', 'delay1'], port: 'beatsLeft' },
    ]);
  });
});
