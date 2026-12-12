// Editor diagnostics name a check, never the error text, hint or work it referred to.
const stages = [
  'input',
  'expand',
  'apply',
  'scope',
  'validation',
  'generate',
  'compile',
  'scope-recheck',
  'conflict',
  'land',
  'exception',
] as const;
type Stage = (typeof stages)[number];
export type EditFailureObserver = (stage: Stage, code?: string, at?: number) => void;

const codes = new Set([
  'bad-asset',
  'bad-bind',
  'bad-color',
  'bad-config',
  'bad-control',
  'bad-element',
  'bad-fill',
  'bad-font',
  'bad-glide',
  'bad-id',
  'bad-intent',
  'bad-look',
  'bad-panel',
  'bad-part',
  'bad-ports',
  'bad-rect',
  'bad-skin',
  'bad-spread',
  'bad-style',
  'bad-value',
  'cross-part',
  'cycle',
  'dangling-edge',
  'duplicate-id',
  'duplicate-singleton',
  'input-taken',
  'internal',
  'missing-asset',
  'multiple-drivers',
  'no-output',
  'not-part',
  'not-spreadable',
  'not-stackable',
  'not-widget',
  'nothing-to-compile',
  'out-of-range',
  'singleton',
  'too-big',
  'too-large',
  'unknown-asset',
  'unknown-edge',
  'unknown-element',
  'unknown-id',
  'unknown-node',
  'unknown-part',
  'unknown-port',
  'unknown-type',
  'voice-to-global',
]);

export function editFailure(stage: unknown, code: unknown, at: unknown) {
  const step = stages.find(name => name === stage) ?? 'other';
  return {
    stage: step,
    code: typeof code === 'string' && codes.has(code) ? code : 'other',
    at:
      (step === 'expand' || step === 'apply') &&
      typeof at === 'number' &&
      Number.isSafeInteger(at) &&
      at >= 0
        ? at
        : undefined,
  };
}
