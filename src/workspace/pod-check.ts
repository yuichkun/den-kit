// Project diagnostics use the current work and its installed tools.
import { ref } from 'vue';
import type { PodSession } from './pod-session.ts';
import type { PodRunResult } from '../host/workspace.ts';

export const CHECK_PART = '_den-kit-check';
export const CHECK_FILE = `src/parts/${CHECK_PART}.ts`;

export interface CheckStep {
  id: string;
  title: string;
  state: 'waiting' | 'running' | 'ok' | 'failed' | 'skipped';
  ms?: number;
  detail?: string;
}

const STEPS: Array<Pick<CheckStep, 'id' | 'title'>> = [
  { id: 'boot', title: 'Start the project tools' },
  { id: 'tools', title: 'Check bash, Node and npm' },
  { id: 'check', title: 'TypeScript (npm run check)' },
  { id: 'lint', title: 'ESLint (npm run lint)' },
  { id: 'build', title: 'Build the current project' },
];

export class PodCheck {
  readonly steps = ref<CheckStep[]>(STEPS.map(s => ({ ...s, state: 'waiting' })));
  readonly running = ref(false);
  readonly at = ref<number | null>(null);
  readonly totalMs = ref(0);

  private set(id: string, patch: Partial<CheckStep>) {
    this.steps.value = this.steps.value.map(s => (s.id === id ? { ...s, ...patch } : s));
  }

  /** Run every step (a failed one does not stop the rest, unless the pod did not start). */
  async run(pod: PodSession, build: () => Promise<boolean>): Promise<CheckStep[]> {
    if (this.running.value) return this.steps.value;
    this.running.value = true;
    this.steps.value = STEPS.map(s => ({ ...s, state: 'waiting' }));
    const started = performance.now();
    try {
      const booted = await this.step('boot', async () => {
        await pod.ensure();
        const t = pod.timings.value;
        if (pod.state.value !== 'ready')
          throw new Error(`${pod.state.value}: ${pod.message.value}`);
        return [
          t.bootMs !== undefined && `boot ${secs(t.bootMs)}`,
          t.syncMs !== undefined && `write ${secs(t.syncMs)}`,
          t.installMs !== undefined && `npm install ${secs(t.installMs)}`,
        ]
          .filter(Boolean)
          .join(' · ');
      });
      if (!booted) {
        for (const s of this.steps.value)
          if (s.state === 'waiting') this.set(s.id, { state: 'skipped' });
        return this.steps.value;
      }
      await this.command(
        pod,
        'tools',
        'bash --version | head -1; node --version; npm --version',
        r => r.output.split('\n').filter(Boolean).join(' · '),
      );
      await this.command(pod, 'check', 'npm run check', () => 'no errors');
      await this.command(pod, 'lint', 'npm run lint', () => 'no problems');
      await this.step('build', async () => {
        if (!(await build()))
          throw new Error('The current project could not be built. Check its terminal output.');
        return 'Built the project files.';
      });
    } finally {
      this.totalMs.value = Math.round(performance.now() - started);
      this.at.value = Date.now();
      this.running.value = false;
    }
    return this.steps.value;
  }

  get ok(): boolean {
    return this.steps.value.every(s => s.state === 'ok');
  }

  private async step(id: string, work: () => Promise<string>): Promise<boolean> {
    this.set(id, { state: 'running' });
    const t0 = performance.now();
    try {
      const detail = await work();
      this.set(id, { state: 'ok', ms: Math.round(performance.now() - t0), detail });
      return true;
    } catch (error) {
      this.set(id, {
        state: 'failed',
        ms: Math.round(performance.now() - t0),
        detail: (error instanceof Error ? error.message : String(error)).slice(0, 600),
      });
      return false;
    }
  }
  private command(
    pod: PodSession,
    id: string,
    command: string,
    detail: (r: PodRunResult) => string,
  ) {
    return this.step(id, async () => {
      const r = await pod.bash(command, { who: 'den-kit', timeoutMs: 300_000 });
      if (r.exitCode !== 0)
        throw new Error(
          `${r.timedOut ? 'took too long' : `exit ${r.exitCode}`}: ${r.output.slice(-500)}`,
        );
      return detail(r);
    });
  }

  /** The results as text (for the log and for pasting into a report). */
  summary(kind: string | null): string {
    const lines = this.steps.value.map(
      s =>
        `${s.state === 'ok' ? '✓' : s.state === 'failed' ? '✗' : '·'} ${s.title}${s.ms !== undefined ? ` — ${secs(s.ms)}` : ''}${s.detail ? ` (${s.detail})` : ''}`,
    );
    return `den-kit pod check (${kind ?? 'no pod'}, ${new Date(this.at.value ?? Date.now()).toISOString()}, ${secs(this.totalMs.value)} in all)\n${lines.join('\n')}`;
  }
}

export const secs = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
