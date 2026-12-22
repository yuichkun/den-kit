// Notes from MIDI keyboards, for den-kit's editor and a work's player alike. Every
// input is heard; each press is tagged with the input it came from, so an input that
// goes away (unplugged, out of battery, Bluetooth lost) lets go of the notes it held,
// and only those. All Notes Off (CC 123) lets go of every held note and leaves the
// release; All Sound Off (CC 120) stops everything, as ⌘. does. Other messages,
// the sustain pedal (CC 64) included, are not read.

/** What MIDI plays. `source` names the input a note came from. */
export interface MidiTarget {
  noteOn(note: number, velocity: number, source: string): void;
  noteOff(note: number, source: string): void;
  /** The input went away: every note it holds ends. */
  release(source: string): void;
  allNotesOff(): void;
  allSoundOff(): void;
  /** How many inputs are heard, told at the start and whenever inputs come or go. */
  inputs?(count: number): void;
}

/** The source a note from this input carries. */
export const midiSource = (input: { id: string }) => `midi:${input.id}`;

/** Listen to every input of `access`, now and as inputs come and go. Returns a function that stops listening. */
export function listenToMidi(access: MIDIAccess, target: MidiTarget): () => void {
  const heard = new Map<string, MIDIInput>();
  const read = (source: string, data: Uint8Array | null) => {
    const [status = 0, a = 0, b = 0] = data ?? [];
    const type = status & 0xf0;
    if (type === 0x90 && b > 0) target.noteOn(a, b, source);
    else if (type === 0x80 || type === 0x90) target.noteOff(a, source);
    else if (type === 0xb0 && a === 123) target.allNotesOff();
    else if (type === 0xb0 && a === 120) target.allSoundOff();
  };
  const sync = () => {
    const present = new Set<string>();
    for (const input of access.inputs.values()) {
      if (input.state === 'disconnected') continue;
      const source = midiSource(input);
      present.add(source);
      heard.set(source, input);
      input.onmidimessage = m => read(source, m.data);
    }
    for (const [source, input] of heard)
      if (!present.has(source)) {
        input.onmidimessage = null;
        heard.delete(source);
        target.release(source);
      }
    target.inputs?.(present.size);
  };
  sync();
  access.onstatechange = sync;
  return () => {
    access.onstatechange = null;
    for (const input of heard.values()) input.onmidimessage = null;
    heard.clear();
  };
}
