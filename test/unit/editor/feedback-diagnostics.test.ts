// What goes with a feedback about den-kit, the device and den-kit's own state: only what is
// known, in the words the form shows.
import { expect, it } from 'vite-plus/test';
import { diagnosticsOf, type DiagnosticsFacts } from '../../../src/editor/feedback-diagnostics.ts';

const facts: DiagnosticsFacts = {
  build: { version: '1.2.3', commit: '0123456789abcdef0123456789abcdef01234567' },
  about: { host: 'desktop', device: { os: 'mac', os_version: '15.2', arch: 'arm64' } },
  page: { language: 'ja-JP', cores: 10, window: [1440, 900] },
  sound: { state: 'running', rate: 48000, latency: 0.0213, midiInputs: 1, stopped: false },
  ai: { kind: 'account', model: 'studio-1', state: 'ok' },
  state: {
    view: 'sound',
    compile: 'error',
    compileError: 'x'.repeat(400),
    issues: Array.from({ length: 12 }, (_, n) => `Issue ${n}`),
    codeTools: 'ready',
  },
};

it('says the version, the device, the sound, the AI and the state of the open work', () => {
  expect(diagnosticsOf(facts)).toEqual({
    den_kit: { version: '1.2.3', commit: '01234567', host: 'desktop' },
    device: {
      os: 'mac',
      os_version: '15.2',
      arch: 'arm64',
      cores: 10,
      lang: 'ja-JP',
      window: [1440, 900],
    },
    sound: { state: 'running', rate: 48000, latency_ms: 21, midi_inputs: 1 },
    ai: { kind: 'account', model: 'studio-1', state: 'ok' },
    state: {
      view: 'sound',
      compile: 'error',
      compile_error: 'x'.repeat(300) + '…',
      issues: Array.from({ length: 10 }, (_, n) => `Issue ${n}`),
      code_tools: 'ready',
    },
  });
});

it('leaves out what is not known, and the AI where there is none', () => {
  expect(
    diagnosticsOf({
      build: undefined,
      about: undefined,
      page: { language: 'en-US', cores: undefined, window: [800, 600] },
      sound: {
        state: 'suspended',
        rate: undefined,
        latency: undefined,
        midiInputs: 0,
        stopped: true,
      },
      ai: null,
      state: {
        view: 'ui',
        compile: 'ok',
        compileError: undefined,
        issues: [],
        codeTools: undefined,
      },
    }),
  ).toEqual({
    den_kit: {},
    device: { lang: 'en-US', window: [800, 600] },
    sound: { state: 'stopped', midi_inputs: 0 },
    state: { view: 'ui', compile: 'ok' },
  });
});

it('fits the most the service takes, whatever den-kit has to say', () => {
  const bytes = new TextEncoder().encode(JSON.stringify(diagnosticsOf(facts))).byteLength;
  expect(bytes).toBeLessThan(64 * 1024);
});
