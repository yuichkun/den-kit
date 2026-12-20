// Notes from MIDI keyboards, without a browser: every input plays, tagged with the
// input it came from; an input that goes away lets go of only its own notes; the number
// of inputs heard is told as they come and go; All Notes Off and All Sound Off are read
// and nothing else, the sustain pedal included; and the sound lets go of a source's
// presses and of no one else's.
import { describe, expect, it } from 'vite-plus/test';
import { AudioEngine } from '../../../src/sound/audio-engine.ts';
import { listenToMidi, type MidiTarget } from '../../../src/sound/midi-input.ts';

function fakeAccess() {
  const inputs = new Map<string, any>();
  const access: any = { inputs, outputs: new Map(), onstatechange: null };
  const plug = (id: string) => {
    const input = { id, type: 'input', state: 'connected', onmidimessage: null as any };
    inputs.set(id, input);
    access.onstatechange?.({ port: input });
    return input;
  };
  const send = (id: string, bytes: number[]) =>
    inputs.get(id)?.onmidimessage?.({ data: new Uint8Array(bytes) });
  return { access: access as MIDIAccess, inputs, plug, send };
}
function recorder() {
  const calls: unknown[][] = [];
  const target: MidiTarget = {
    noteOn: (...a) => calls.push(['on', ...a]),
    noteOff: (...a) => calls.push(['off', ...a]),
    release: (...a) => calls.push(['release', ...a]),
    allNotesOff: () => calls.push(['allNotesOff']),
    allSoundOff: () => calls.push(['allSoundOff']),
  };
  return { calls, target };
}

describe('MIDI input', () => {
  it('reads notes on any channel, All Notes Off and All Sound Off, and nothing else', () => {
    const midi = fakeAccess();
    midi.plug('kb');
    const { calls, target } = recorder();
    listenToMidi(midi.access, target);
    midi.send('kb', [0x93, 60, 90]);
    midi.send('kb', [0x93, 60, 0]);
    midi.send('kb', [0x80, 62, 64]);
    midi.send('kb', [0xb0, 64, 127]); // sustain pedal
    midi.send('kb', [0xb0, 1, 50]); // mod wheel
    midi.send('kb', [0xe0, 0, 64]); // pitch bend
    midi.send('kb', [0xb2, 123, 0]);
    midi.send('kb', [0xb0, 120, 0]);
    expect(calls).toEqual([
      ['on', 60, 90, 'midi:kb'],
      ['off', 60, 'midi:kb'],
      ['off', 62, 'midi:kb'],
      ['allNotesOff'],
      ['allSoundOff'],
    ]);
  });

  it('says how many inputs are heard, at the start and whenever inputs come or go', () => {
    const midi = fakeAccess();
    const one = midi.plug('one');
    const counts: number[] = [];
    listenToMidi(midi.access, { ...recorder().target, inputs: count => counts.push(count) });
    midi.plug('two');
    midi.inputs.delete('one');
    one.state = 'disconnected';
    midi.access.onstatechange?.({ port: one } as never);
    expect(counts).toEqual([1, 2, 1]);
  });

  it('an input that goes away is released; one plugged in later plays; stopping hears nothing more', () => {
    const midi = fakeAccess();
    const one = midi.plug('one');
    midi.plug('two');
    const { calls, target } = recorder();
    const stop = listenToMidi(midi.access, target);
    // Removed from the inputs, as Chrome does.
    midi.inputs.delete('one');
    one.state = 'disconnected';
    midi.access.onstatechange?.({ port: one } as never);
    expect(calls).toEqual([['release', 'midi:one']]);
    expect(one.onmidimessage).toBe(null);
    // Left in the inputs, marked disconnected.
    const two = midi.inputs.get('two');
    two.state = 'disconnected';
    midi.access.onstatechange?.({ port: two } as never);
    expect(calls.at(-1)).toEqual(['release', 'midi:two']);
    // A state change for an input still there releases nothing.
    midi.plug('three');
    midi.access.onstatechange?.({ port: midi.inputs.get('three') } as never);
    midi.send('three', [0x90, 48, 100]);
    expect(calls.slice(2)).toEqual([['on', 48, 100, 'midi:three']]);
    stop();
    midi.send('three', [0x90, 50, 100]);
    expect(calls).toHaveLength(3);
    expect(midi.access.onstatechange).toBe(null);
  });
});

describe('held notes by source', () => {
  it('a source lets go of its own presses only, and its note-off never ends a press from elsewhere', () => {
    const engine = new AudioEngine();
    engine.noteOn(60, 100, 'midi:a');
    engine.noteOn(60, 100); // the on-screen keyboard
    engine.noteOn(64, 100, 'midi:a');
    engine.noteOn(64, 100, 'midi:a');
    engine.noteOn(67, 100, 'midi:b');
    engine.noteOff(67, 'midi:a');
    expect(engine.heldNotes.sort()).toEqual([60, 64, 67]);
    engine.releaseSource('midi:a');
    expect(engine.heldNotes.sort()).toEqual([60, 67]);
    engine.noteOff(60);
    engine.noteOff(67, 'midi:b');
    expect(engine.heldNotes).toEqual([]);
  });

  it("the keys' note-off never ends a MIDI press, and every note can still be let go of at once", () => {
    const engine = new AudioEngine();
    engine.noteOn(60, 100, 'midi:a');
    engine.noteOn(60, 100); // the computer keys, pressed after
    engine.noteOff(60);
    engine.noteOff(60);
    expect(engine.heldNotes).toEqual([60]);
    engine.noteOn(62, 100);
    engine.noteOn(64, 100, 'midi:b');
    engine.allNotesOff();
    expect(engine.heldNotes).toEqual([]);
  });
});
