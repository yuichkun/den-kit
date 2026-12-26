<script setup lang="ts">
// What an effect patch hears while you try it: test material, or the audio
// input: the computer's (a guitar through an interface, a microphone), or the one
// a host that runs the audio passes in.
import type { TestSignal } from '../sound/audio-engine.ts';
import { useSession } from './context.ts';

const session = useSession();
/** A host that runs the audio passes the input in: den-kit opens no microphone or line of its own. */
const fromHost = session.feature('soundInHost').is === 'available';
const INPUTS: Array<[TestSignal, string]> = [
  ['guitar', 'Guitar riff'],
  ['chords', 'Chords'],
  ['drums', 'Drums'],
  ['noise', 'Noise'],
  ['input', fromHost ? 'Audio input' : 'Audio input (mic / line)'],
  ['off', 'Silence'],
];
</script>

<template>
  <select
    :value="session.input.value"
    data-testid="test-signal"
    title="What this effect hears while you try it"
    @change="session.setInput(($event.target as HTMLSelectElement).value as TestSignal)"
  >
    <option v-if="session.input.value === 'disconnected'" value="disconnected" disabled>
      Disconnected
    </option>
    <option v-for="[id, title] in INPUTS" :key="id" :value="id">{{ title }}</option>
  </select>
</template>
