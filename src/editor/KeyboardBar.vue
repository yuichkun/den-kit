<script setup lang="ts">
// The bottom of the screen is just the keyboard: click it, use the computer
// keys printed on it (A W S E D F T G Y H U J K, Z/X shift the octave), or play a
// MIDI keyboard (connected automatically). ⌘. stops everything.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { COMPUTER_KEYS_START, computerKeys, type ComputerKeys } from '../screen/computer-keys.ts';
import { useKeys, useSession } from './context.ts';

const session = useSession();
const keyName = useKeys();
/** The note the A key plays. */
const pc = ref(COMPUTER_KEYS_START);
const octaves = 4;
let keys: ComputerKeys | null = null;
onMounted(() => {
  keys = computerKeys({
    octaveStart: pc.value,
    onNote: (note, velocity) => {
      if (!velocity) return session.noteOff(note);
      session.usage?.tally('notes_keys');
      session.noteOn(note, velocity);
    },
    onOctave: start => (pc.value = start),
    onStopAll: () => session.panic(),
  });
});
onBeforeUnmount(() => {
  keys?.stop();
});
function onNote(e: Event) {
  const d = (e as CustomEvent<{ note: number; on: boolean; velocity?: number }>).detail;
  if (d.on) {
    session.usage?.tally('notes_screen');
    session.noteOn(d.note, d.velocity ?? 100);
  } else session.noteOff(d.note);
}
</script>

<template>
  <div
    class="keyboard-bar"
    data-testid="keyboard"
    :title="`Play with the keys shown (A–K); Z / X change the octave; ${keyName('mod+.')} stops all sound`"
  >
    <dk-keyboard
      :start="String(Math.max(0, Math.min(pc - 12, 127 - octaves * 12)))"
      :octaves="String(octaves)"
      :pc="String(pc)"
      :held="session.heldNotes.value.join(',')"
      class="keys"
      @note="onNote"
    />
  </div>
</template>

<style scoped>
.keyboard-bar {
  padding: 6px 12px 8px;
}
/* The work's keyboard control, in the theme's key colors. */
.keys {
  display: block;
  height: 64px;
  --dk-key-white: var(--key-white);
  --dk-key-black: var(--key-black);
  --dk-key-line: var(--line-subtle);
  --dk-key-label: var(--key-label);
  --dk-key-down: var(--key-down);
  --dk-key-down-label: var(--key-down-label);
  --dk-key-down-black: var(--key-down-black);
  --dk-accent: var(--focus);
}
</style>
