// Listening and patching advice for the den modules in the Sound inspector.
import type { ModuleHelp } from './module-help.ts';

const envelope = {
  gate: 'Open the gate to start the attack. Close it to start the release.',
  retrigger: 'Send a pulse to restart the attack while a note is held.',
  attack: 'Lengthen the rise to soften the start of each note.',
  decay: 'Set how long it takes to fall from the peak to the sustain level.',
  sustain: 'Set the level that remains while you hold the note.',
  release: 'Set how long the level takes to fade to silence after you let go.',
};
const seed = 'Choose a different seed for a different repeatable sequence.';
const initial = 'Set the value you get after a reset, before the first trigger.';
const maximumDelay = 'Allow enough time for the longest echo you want to hear.';
const stereoPhase = 'Offset the right channel’s sweep to make the stereo image wider.';

export const denHelp: Record<string, ModuleHelp> = {
  'den.oscillator': {
    summary: 'Makes a pure sine tone or a bright, buzzy saw wave.',
    tip: 'Connect the Hz output of Voice In to frequency to play notes. Try a saw through Lowpass for a softer tone.',
    inputs: {
      frequency: 'Double the frequency to raise the pitch an octave.',
      reset: 'Start the wave again from the beginning of its cycle.',
    },
    settings: { waveform: 'Choose sine for a smooth tone or saw for a richer sound.' },
  },
  'den.virtualAnalogSource': {
    summary: 'Makes a hollow pulse wave or a softer triangle tone.',
    tip: 'Choose pulse and vary duty while holding a note. Send a slow LFO through Scale / Offset to keep the tone moving.',
    inputs: {
      frequencyHz: 'Turn up the frequency to raise the pitch.',
      duty: 'Move away from the middle to narrow the pulse. Triangle ignores this setting.',
    },
    settings: {
      waveform: 'Choose pulse for variable width or triangle for a gentler tone.',
      phaseCycles: 'Choose where the wave starts each time it resets.',
    },
  },
  'den.seededNoise': {
    summary: 'Generates a steady hiss for percussion, breath or wind sounds.',
    tip: 'For a snare sound, send Noise through Multiply / VCA and use a short ADSR envelope to control its volume.',
    inputs: { reset: 'Restart the same noise pattern.' },
    settings: { seed },
  },
  'den.samplePlayer': {
    summary: 'Plays an audio file once or loops it while you hold a note.',
    tip: 'Choose a sound and connect a Step Sequencer row to gate to play a drum pattern.',
    inputs: {
      gate: 'Open the gate to play. Closing it starts the release fade.',
      trigger: 'Send a pulse to restart the sound while the gate is open.',
      rate: 'Double the speed to play an octave higher. Use a negative rate for reverse playback.',
    },
    settings: {
      sound: 'Choose an audio file from Assets.',
      loop: 'Repeat the sound while the gate stays open.',
      releaseMs: 'Lengthen the fade when the gate closes to soften abrupt endings.',
    },
  },
  'den.frequencyModulation': {
    summary: 'Uses one sine wave to change the pitch of another for bright or metallic tones.',
    tip: 'Set the modulator to twice the carrier frequency and slowly raise deviation. For a bell sound, detune the modulator slightly.',
    inputs: {
      carrierHz: 'Set the pitch of the plain tone.',
      modulatorHz: 'Change the spacing of the extra tones that appear as you raise deviation.',
      deviationHz: 'Move away from zero to deepen the modulation and bring out more overtones.',
      feedbackHz: 'Feed the carrier back into its own pitch for a rougher sound.',
    },
  },
  'den.envelope': {
    summary: 'Shapes how a note rises, settles and fades when you let go.',
    tip: 'Send level to input b of Multiply / VCA to shape the volume. Connect done to Voice Mix to free the voice after release.',
    inputs: envelope,
  },
  'den.curvedAdsr': {
    summary: 'Bends the rise and fall of an envelope while keeping each stage the same length.',
    tip: 'For a plucked sound, try a fast attack, low sustain and positive decay bend. The level falls quickly at first, then eases down.',
    inputs: {
      ...envelope,
      attackBend: 'Turn up for a quick initial rise, down for a gradual swell.',
      decayBend: 'Turn up to drop quickly from the peak, down to linger near it.',
      releaseBend: 'Turn up to fade quickly at first, down to keep more level until the end.',
    },
  },
  'den.lfo': {
    summary: 'Moves a parameter smoothly up and down in a repeating sine wave.',
    tip: 'For vibrato, send the LFO through Scale / Offset into the semitones input of Pitch Mod. Start with a small scale.',
    inputs: {
      rate: 'Turn up for faster movement.',
      reset: 'Restart the motion so each note can begin at the same point.',
      resetPhase: 'Choose the point in the cycle to return to on reset.',
    },
  },
  'den.musicalLfo': {
    summary: 'Repeats a motion at a speed you choose or in time with a beat.',
    tip: 'For a rhythmic pulse, choose tempo mode and a square wave. Set the rate to your song’s tempo.',
    inputs: {
      rate: 'Set the speed in free mode or the song tempo in tempo mode.',
      phaseOffset: 'Shift the wave to move its peaks earlier or later in the beat.',
      hold: 'Pause the cycle and resume from the same point.',
      seek: 'Send a pulse to jump to the chosen position.',
      position: 'Choose where in the cycle to jump on the next seek.',
    },
    settings: {
      mode: 'Choose free for independent motion or tempo to count cycles in beats.',
      waveform:
        'Try sine or triangle for smooth changes, saw for ramps or square for abrupt switches.',
      beatsPerCycle: 'In tempo mode, choose more beats for a slower cycle.',
    },
  },
  'den.sampleAndHold': {
    summary: 'Captures a value from a moving signal and holds it steady.',
    tip: 'Sample Noise with a trigger pulse from Voice In. Each note captures a random value.',
    inputs: {
      input: 'Connect the signal you want to sample.',
      trigger:
        'Send a short pulse to capture one value. A held gate tracks the input until it closes.',
    },
    settings: { initial },
  },
  'den.randomModulator': {
    summary: 'Picks a new random value with each trigger pulse.',
    tip: 'Trigger Random from Voice In. Send the output to the octaves input of Cutoff Mod for a different tone on each note.',
    inputs: {
      correlation: 'Turn up to keep each value closer to the last one.',
      trigger: 'Use a pulse for one change. A held gate keeps generating values.',
    },
    settings: { initial, seed },
  },
  'den.pitchGlide': {
    summary: 'Slides from one note to the next.',
    tip: 'Put Glide between the note output of Voice In and Note → Hz. Try overlapping notes in mono legato mode.',
    inputs: {
      target: 'Send the note number you want to reach.',
      seconds: 'Lengthen the slide between notes.',
      snap: 'Jump straight to the target while this gate is open.',
    },
  },
  'den.filter': {
    summary:
      'Lower the cutoff to soften bright sounds. Raise the resonance to bring out frequencies near the cutoff.',
    tip: 'For a bright attack that quickly darkens, send a short envelope to the octaves input of Cutoff Mod. Connect its output to cutoff.',
    inputs: {
      cutoff: 'Raise the cutoff to let more high frequencies through.',
      resonance: 'Turn up for a more pronounced peak as you sweep the cutoff.',
    },
  },
  'den.stateVariableFilter': {
    summary: 'Filters one sound several ways at once, with a separate output for each.',
    tip: 'Try LP for a darker sound, HP to thin out the bass or BP for a narrow band. Sweep the cutoff to hear the difference.',
    inputs: {
      cutoffHz: 'Move the filter up or down the frequency spectrum.',
      q: 'Turn up for a sharper peak or a narrower band.',
    },
  },
  'den.characterFilter': {
    summary: 'Softens high frequencies and adds grit as you turn up drive.',
    tip: 'Try a saw wave with a little resonance. Sweep the filter slowly while increasing drive.',
    inputs: {
      poleHz: 'Raise the tuning of the filter stages to brighten the sound.',
      resonance: 'Emphasize the tone near the filter’s edge.',
      drive: 'Push the signal harder into the filter to add saturation.',
    },
  },
  'den.biquadEq': {
    summary: 'Boosts or cuts a band of frequencies, the bass or the treble.',
    tip: 'To find a ringing tone, try a narrow boost in peaking mode and sweep the frequency. Cut the band once you find it.',
    inputs: {
      cutoffHz: 'Move the center of the peak or the edge of the shelf.',
      q: 'Raise Q to narrow the band in peaking mode. Shelves ignore Q.',
      gainDb: 'Turn above zero to boost the selected frequencies or below zero to cut them.',
    },
    settings: {
      mode: 'Choose peaking for one band or a shelf for everything above or below its edge.',
    },
  },
  'den.drive': {
    summary: 'Adds anything from gentle distortion to a hard buzz.',
    tip: 'Raise gain until the sound breaks up, then lower mix to bring back some of the original attack.',
    inputs: {
      gain: 'Push the input harder into the distortion curve.',
      mix: 'Blend the original sound with the distorted sound.',
    },
    settings: {
      curve: 'Try soft for rounded peaks, hard for sharper edges or fold for a more metallic tone.',
      quality: 'Try adaa to reduce harsh digital overtones at high gain.',
      dcBlockHz: 'Use a low setting to remove the offset that the asymmetric curve can add.',
    },
  },
  'den.dynamics': {
    summary:
      'Compress, expand, gate or duck a stereo signal. Use the sidechain to let another sound control its level.',
    tip: 'Choose duck and send bass to the main input and kick to SC L. Adjust release so the bass returns in time with the beat.',
    inputs: {
      sidechainLeft: 'Connect a sound here to control the level of the main signal.',
      sidechainRight:
        'Connect the right side of a stereo control signal. Leave it empty for a mono sidechain.',
      thresholdDb: 'Choose the level where the effect starts to act.',
      ratio: 'Turn up for stronger compression or expansion. Gate and duck ignore ratio.',
      kneeDb:
        'Raise the knee for a gentler transition around the threshold in compressor or expander mode.',
      rangeDb: 'Limit how far the volume can drop.',
      detectorAttack:
        'Set how quickly the detector notices a rise in level. Longer times smooth over short peaks.',
      detectorRelease: 'Set how quickly the detector follows a falling level.',
      attack:
        'Set how fast the volume responds to a rising level. A slower compressor attack lets the first hit through.',
      release: 'Set how quickly the volume responds when the detected level falls.',
    },
    settings: {
      mode: 'Choose peak to follow sharp hits or rms to follow average power.',
      operation: 'Compress or duck above the threshold. Expand or gate below it.',
    },
  },
  'den.delayFx': {
    summary: 'Creates stereo echoes or a chorus effect by varying a short delay.',
    tip: 'For chorus, turn sync off and set short delays. Add a little depth and raise the rate until you hear a gentle wobble.',
    inputs: {
      timeLeftSeconds: 'Set the left echo time when sync is off.',
      timeRightSeconds: 'Set a different time on the right to spread the echoes when sync is off.',
      sync: 'Turn on to time the echoes in beats at the chosen tempo.',
      bpm: 'Set the tempo for both channels when sync is on.',
      beatsLeft: 'Set the left echo spacing in beats when sync is on.',
      beatsRight: 'Set the right echo spacing in beats when sync is on.',
      feedback: 'Raise feedback for more repeats.',
      cutoffHz: 'Lower this in lowpass mode to darken each successive repeat.',
      rateHz: 'Set how fast the delay time moves.',
      depthSeconds: 'Increase the movement for a stronger pitch wobble.',
      mix: 'Blend the original sound with the echoes.',
    },
    settings: {
      maxDelaySeconds: maximumDelay,
      stereoPhaseCycles: stereoPhase,
      tone: 'Choose lowpass for darker repeats or flat to keep their brightness.',
    },
  },
  'den.pingPongDelay': {
    summary: 'Bounces echoes between left and right.',
    tip: 'Connect a mono sound to L only, then connect both outputs. Raise feedback to hear the repeats alternate sides.',
    inputs: {
      right: 'Leave this empty for a mono sound to start on the left.',
      timeSeconds: 'Set the gap between echoes.',
      feedback:
        'Move away from zero for more repeats. Negative feedback flips the polarity on each pass.',
      mix: 'Blend the original sound with the bouncing echoes.',
    },
    settings: { maxDelaySeconds: maximumDelay },
  },
  'den.algorithmicReverb': {
    summary: 'Places a sound in a stereo space with a tail that fades away.',
    tip: 'For a spacious sound that leaves room for the next note, try a large room with a short decay.',
    inputs: { mix: 'Turn up to hear more room and less of the direct sound.' },
    settings: {
      roomScale: 'Increase the spacing between reflections for a larger room.',
      decaySeconds: 'Set how long the reverb lingers.',
      dampingHz: 'Lower this to soften the high frequencies in the tail.',
    },
  },
  'den.phaser': {
    summary: 'Blends a sound with a phase-shifted copy for a hollow tone.',
    tip: 'For a slow sweep, connect an LFO through Cutoff Mod to the frequency input. Keep mix near the middle to hear the dips clearly.',
    inputs: {
      frequencyHz: 'Move the dips up or down in pitch.',
      feedback: 'Move away from zero to emphasize the sweep.',
      mix: 'Blend the original and phase-shifted signals.',
    },
    settings: { stages: 'Choose more stages to add more dips across the spectrum.' },
  },
  'den.flanger': {
    summary: 'Mixes a sound with a moving, very short echo for a sweeping jet sound.',
    tip: 'Try a slow rate on a sustained chord. Increase feedback a little at a time to bring out the sweep.',
    inputs: {
      delaySeconds:
        'Set the basic delay time. Shorter delays spread the dips farther apart in pitch.',
      depthSeconds: 'Turn up to sweep over a wider range.',
      rateHz: 'Set how quickly the sweep repeats.',
      feedback: 'Feed more of the delayed sound back in for a stronger metallic tone.',
      mix: 'Keep both the original and delayed sounds audible to hear the sweep.',
    },
    settings: {
      maxDelaySeconds: 'Leave room for the delay to move as you increase depth.',
      stereoPhaseCycles: stereoPhase,
    },
  },
};
