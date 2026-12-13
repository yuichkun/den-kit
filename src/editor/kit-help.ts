// Listening and patching tips for the Sound inspector.
import type { ModuleHelp } from './module-help.ts';

const dialSettings = {
  scale: 'Use log for frequency so low notes have more room on the dial.',
  unit: 'Choose how to display the number, for example as a time or a percentage.',
  initial: 'Double-click the control to return to this value. Leave it empty to return to min.',
};

export const kitHelp: Record<string, ModuleHelp> = {
  'kit.value': {
    summary: 'Set one number that several inputs can share.',
    tip: 'Connect the output to two oscillators to tune them together. Drag the number or double-click it to type.',
    inputs: { value: 'A cable here takes over from the number you set.' },
    settings: {
      ...dialSettings,
      integer: 'Round to whole numbers, even when a cable supplies the value.',
      initial:
        'Double-click the knob to return to this value. The default is zero within the chosen limits.',
    },
  },
  'kit.add': {
    summary: 'Add two signals or shift a signal by a fixed amount.',
    tip: 'Send a MIDI note number to a and set b to 12. Connect the sum to Note → Hz to play an octave higher.',
  },
  'kit.mul': {
    summary: 'Use one signal to scale another.',
    tip: 'Connect an oscillator to a and the level from an ADSR to b. Each note takes the shape of the envelope.',
    inputs: { b: 'A multiplier of one leaves a unchanged. A negative value flips its polarity.' },
  },
  'kit.gain': {
    summary: 'Turn a sound up or down.',
    tip: 'Put Gain before Out to adjust the whole mix. Put it before Drive to change how much the sound distorts.',
    inputs: { gain: 'One keeps the level unchanged. Half cuts the level by about 6 dB.' },
  },
  'kit.mix': {
    summary: 'Combine several sounds with a separate level for each.',
    tip: 'Start with one channel, then bring the others up slowly. Watch the combined level with a Meter.',
    settings: { channels: 'Each channel adds a sound input and its matching level control.' },
  },
  'kit.scale': {
    summary: 'Change the depth of a modulation and shift its center.',
    tip: 'For an LFO that swings from −1 to 1, set both scale and offset to 0.5 to sweep from 0 to 1.',
    inputs: {
      scale: 'Sets the size of the swing. A negative value reverses its direction.',
      offset: 'Adds a fixed amount after scaling.',
    },
  },
  'kit.map': {
    summary: 'Convert one range of values to another.',
    tip: 'Swap the output limits to reverse a control. Add Clamp after this module if the signal can go beyond the input range.',
    inputs: {
      inMin: 'The input value that gives you outMin.',
      inMax: 'The input value that gives you outMax.',
      outMin: 'Where the output starts as the input moves from inMin to inMax.',
      outMax: 'Where the output ends.',
    },
  },
  'kit.clamp': {
    summary: 'Hold a signal at the nearest limit whenever it goes too far.',
    tip: 'Use it to keep a pitch sweep in bounds. On audio, tight limits flatten the peaks and add distortion.',
    inputs: { min: 'The lowest value to let through.', max: 'The highest value to let through.' },
  },
  'kit.crossfade': {
    summary: 'Fade between two sounds with one control.',
    tip: 'Send the original sound to a and the effect output to b for a dry/wet control.',
    inputs: { mix: 'Turn down for more of a or up for more of b.' },
  },
  'kit.pan': {
    summary: 'Place a mono sound between the left and right speakers.',
    tip: 'Connect both outputs to Out and send a slow LFO to pan to move the sound across the stereo field.',
    inputs: { pan: 'Negative moves left, positive moves right, and zero centers the sound.' },
  },
  'kit.tanh': {
    summary: 'Round off loud peaks and add harmonics.',
    tip: 'Try a sine wave and raise drive. Use Gain afterward to compare the tone at a similar volume.',
    inputs: { drive: 'Pushes the signal harder into the curve for a rougher tone.' },
  },
  'kit.compare': {
    summary: 'Open a gate while a is greater than b.',
    tip: 'Send an LFO to a and the gate output to a Sampler. Raise b to catch just the tops of the waves.',
    inputs: { a: 'The signal to watch.', b: 'The threshold the signal must cross.' },
  },
  'kit.mtof': {
    summary: 'Turn a MIDI note number into a frequency for an oscillator.',
    tip: 'Use Int to step through notes or Float to slide between them. Note 69 gives you A at 440 Hz.',
    inputs: { note: 'Each step of one moves the pitch by one semitone.' },
  },
  'kit.pitchMod': {
    summary: 'Bend a pitch up or down by a musical interval.',
    tip: 'For vibrato, put this between Voice In and an oscillator. Send an LFO through Scale / Offset to keep the bend small.',
    inputs: {
      hz: 'The starting pitch, such as the Hz output of Voice In.',
      semitones: 'The size of the bend. A negative amount bends down.',
    },
  },
  'kit.cutoffMod': {
    summary: 'Sweep a filter cutoff around a starting frequency.',
    tip: 'Send an ADSR level to octaves and the output to a Lowpass cutoff. A short decay gives each note a bright attack.',
    inputs: {
      hz: 'The cutoff when the modulation is at zero.',
      octaves: 'Each octave up doubles the cutoff frequency. Each octave down halves it.',
    },
  },
  'kit.tremolo': {
    summary: 'Make a sound pulse by varying its volume.',
    tip: 'Connect an LFO and adjust its rate to set the speed of the pulse.',
    inputs: {
      lfo: 'The wave that shapes each pulse. Its low points make the sound quieter.',
      depth: 'How far the volume dips on each pulse.',
    },
  },
  'kit.history': {
    summary: 'Delay a signal by one sample to create a feedback loop.',
    tip: 'Route the output of Add through History and Gain back to one of the inputs. Start with gain near zero.',
  },
  'kit.voiceIn': {
    summary: 'Turn each played note into pitch, timing and velocity signals.',
    tip: 'Connect Hz to an oscillator and gate to an ADSR. Use velocity to make harder key presses sound louder.',
    settings: {
      mode: 'Choose mono for one note at a time or poly for chords.',
      capacity: 'How many voices can sound together in poly mode before a new note takes one over.',
      heldCapacity: 'How many held keys to remember, including notes that have lost their voice.',
      fade: 'Briefly fades between notes that share a voice to soften clicks.',
      legato:
        'In mono mode, play overlapping notes to change pitch without restarting the envelope.',
    },
  },
  'kit.voiceMix': {
    summary: 'Join the sounds of individual notes into one mix.',
    tip: 'Place a reverb after Voice Mix to let all the notes ring out in the same space.',
    inputs: {
      in: 'The sound of each voice after you shape its volume.',
      done: 'Connect the done output of the volume envelope so the voice lasts through its release.',
    },
  },
  'kit.audioIn': {
    summary: 'Bring stereo audio into the patch for processing.',
    tip: 'Choose a source under Input and connect both channels to Out. Insert an effect to hear what it changes.',
  },
  'kit.out': {
    summary: 'Send the finished sound to the speakers.',
    tip: 'For mono, connect just L to hear the same sound on both sides. For stereo, connect both L and R.',
  },
  'kit.codebox': {
    summary: 'Write your own sound processor and connect it like any other module.',
    tip: 'Try the starter filter on a saw wave. Choose Edit code, change the smoothing factor from 0.1 to 0.5 and press Apply to hear a brighter tone.',
  },
  'kit.comment': {
    summary: 'Leave a note on the patch.',
    tip: 'Double-click to edit the text. Click elsewhere to save it.',
  },
  'kit.part': {
    summary: 'Reuse a group of modules with separate settings for each use.',
    tip: 'Choose Hear alone to check this part in isolation. Choose Hear everything to listen to it in the mix.',
  },
  'kit.partIn': {
    summary: 'Bring a signal from the surrounding patch into this part.',
    tip: 'Give the input a label that tells you what to connect when you use the part.',
    settings: { type: 'Choose signal for audio or numbers and gate for on/off events.' },
  },
  'kit.partOut': {
    summary: 'Send a signal from inside this part to the surrounding patch.',
    tip: 'For stereo, use two outputs and label them Left and Right.',
    settings: { type: 'Choose signal for audio or numbers and gate for on/off events.' },
  },
  'kit.splay': {
    summary: 'Spread a stack of copies across the stereo field.',
    tip: 'Connect a thick cable from a stack of slightly detuned oscillators. Send both outputs to Out to hear the spread.',
    inputs: { width: 'Turn down to bring the copies toward the center or up to move them apart.' },
  },
  'kit.copy': {
    summary: 'Give each copy in a stack its own position and random number.',
    tip: 'Inside a stacked part, send position through Scale / Offset to Pitch Mod for a different detune on each copy.',
    settings: { seed: 'Choose another seed to get a different set of random values.' },
  },
  'kit.stepSequencer': {
    summary: 'Loop a pattern of sixteenth notes with one gate per row.',
    tip: 'Connect row A to a Sampler gate. Turn on steps 1, 5, 9 and 13 for a hit on each beat of a four-beat loop.',
    inputs: {
      bpm: 'The tempo of the loop. Four steps make one beat.',
      swing: 'Delays every second step. Try 0.33 for a triplet feel.',
      run: 'Turn off to stop and return to the first step.',
      reset: 'Holds the pattern at the start until you release it.',
    },
    settings: {
      rows: 'Use a separate row for each sound you want to trigger.',
      steps: 'Sets the loop length for all rows.',
    },
  },
  'ui.knob': {
    summary: 'Set a value with a rotary control.',
    tip: 'Connect the output to a filter cutoff. Try 100 to 8000 Hz on a log scale for an even sweep across octaves.',
    settings: dialSettings,
  },
  'ui.slider': {
    summary: 'Set a value with a sliding control.',
    tip: 'Connect the output to Gain to use the slider as a volume fader.',
    settings: dialSettings,
  },
  'ui.toggle': {
    summary: 'Switch a gate on or off and keep it there.',
    tip: 'Connect it to run on a Step Sequencer to start and stop a pattern.',
  },
  'ui.button': {
    summary: 'Keep a gate open while you hold the button.',
    tip: 'Connect it to the gate of a Sampler to play a sound on each press.',
  },
  'ui.xy': {
    summary: 'Move two controls together with one gesture.',
    tip: 'Try X for filter cutoff and Y for resonance. Use Map Range to match each axis to its destination.',
    inputs: { x: 'The horizontal position.', y: 'The vertical position.' },
  },
  'ui.scope': {
    summary: 'See the waveform of a signal as it plays.',
    tip: 'Connect one Scope before Soft Clip and another after it to see how the peaks change.',
    inputs: { in: 'To see all the notes together, take the signal after Voice Mix.' },
  },
  'ui.meter': {
    summary: 'Watch the level of a signal as it plays.',
    tip: 'Connect a Meter to the same output that feeds Out. Watch the level as you add sounds to the mix.',
    inputs: { in: 'For stereo, use a separate meter for each channel.' },
  },
};
