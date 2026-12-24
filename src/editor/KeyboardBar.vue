<script setup lang="ts">
// The keyboard along the bottom of the screen: click it, use the computer keys
// printed on it (A W S E D F T G Y H U J K, Z/X shift the octave), or play a MIDI
// keyboard (connected automatically). ⌘. stops everything. Folded to a rail, only
// the keys to click are gone: the computer keys and MIDI go on playing.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { COMPUTER_KEYS_START, computerKeys, type ComputerKeys } from '../screen/computer-keys.ts';
import { useKeys, useSession } from './context.ts';

const session = useSession();
const keyName = useKeys();
/** The keys are shown; else the bar is folded to a rail. */
const open = defineModel<boolean>('open', { default: true });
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
  <div class="keyboard-bar" data-testid="keyboard">
    <div class="tool">
      <button
        class="icon-button"
        :aria-label="open ? 'Hide keyboard' : 'Show keyboard'"
        :data-testid="open ? 'keyboard-close' : 'keyboard-open'"
        aria-describedby="keyboard-tip"
        @click="open = !open"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path v-if="open" d="m4 7 6 6 6-6" />
          <template v-else>
            <path d="M2 4h16v12H2zM7.3 11v5m5.4-5v5" />
            <path d="M7.3 4v7m5.4-7v7" stroke-width="3.5" stroke-linecap="butt" />
          </template>
        </svg>
      </button>
      <span id="keyboard-tip" role="tooltip"
        >{{ open ? 'Hide keyboard' : 'Keyboard' }} ({{ keyName('mod+shift+K') }})</span
      >
    </div>
    <dk-keyboard
      v-show="open"
      :start="String(Math.max(0, Math.min(pc - 12, 127 - octaves * 12)))"
      :octaves="String(octaves)"
      :pc="String(pc)"
      :held="session.heldNotes.value.join(',')"
      class="keys"
      :title="`Play with the keys shown (A–K); Z / X change the octave; ${keyName('mod+.')} stops all sound`"
      @note="onNote"
    />
  </div>
</template>

<style scoped>
.keyboard-bar {
  display: flex;
  align-items: end;
}
/* As wide and high as the left rail, so that folding leaves the button where it is. */
.tool {
  position: relative;
  padding: 3px;
}
.tool [role='tooltip'] {
  top: 3px;
  left: calc(100% + 4px);
}
/* The work's keyboard control, in the theme's key colors. */
.keys {
  flex: 1;
  height: 64px;
  margin: 6px 12px 8px 0;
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
