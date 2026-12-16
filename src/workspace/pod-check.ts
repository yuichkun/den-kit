// Code diagnostics use the current work and its installed tools.
import { framePolicy } from '../host/part-frame.ts';
import { ref } from 'vue';
import { statusMessage, type PodSession } from './pod-session.ts';
import type { PodRunResult } from '../host/workspace.ts';
import type { PatchDocument } from '../work/schema.ts';

type Preview = (
  files: Record<string, Uint8Array>,
  display: (origin: string) => Promise<void>,
) => Promise<void>;

export interface CheckStep {
  id: string;
  title: string;
  state: 'waiting' | 'running' | 'ok' | 'failed' | 'skipped';
  ms?: number;
  detail?: string;
}

const STEPS: Array<Pick<CheckStep, 'id' | 'title'>> = [
  { id: 'boot', title: 'Start the code tools' },
  { id: 'tools', title: 'Check bash, Git, Node and npm' },
  { id: 'check', title: 'TypeScript (npm run check)' },
  { id: 'lint', title: 'ESLint (npm run lint)' },
  { id: 'install', title: 'Install a temporary npm package' },
  { id: 'offline', title: 'No network outside installs (github.com cannot be reached)' },
  { id: 'build', title: 'Build the current project' },
  { id: 'git', title: 'Git status and log' },
  { id: 'part', title: 'Load a code part from a build' },
  { id: 'edit', title: 'Check that a code edit reaches the part' },
];

export class PodCheck {
  readonly steps = ref<CheckStep[]>(STEPS.map(s => ({ ...s, state: 'waiting' })));
  readonly running = ref(false);
  readonly at = ref<number | null>(null);
  readonly totalMs = ref(0);

  private sameWork = () => true;

  private set(id: string, patch: Partial<CheckStep>) {
    this.steps.value = this.steps.value.map(s => (s.id === id ? { ...s, ...patch } : s));
  }

  /** Run every step (a failed one does not stop the rest, unless the pod did not start). */
  async run(pod: PodSession, current: () => PatchDocument, preview: Preview): Promise<CheckStep[]> {
    if (this.running.value) return this.steps.value;
    const doc = current();
    this.sameWork = () => current().id === doc.id;
    this.running.value = true;
    this.steps.value = STEPS.map(s => ({ ...s, state: 'waiting' }));
    const started = performance.now();
    try {
      const booted = await this.step('boot', async () => {
        await pod.ensure();
        const t = pod.timings.value;
        const status = pod.status.value;
        if (status.is !== 'ready') throw new Error(`${status.is}: ${statusMessage(status)}`);
        return [
          t.bootMs !== undefined && `boot ${secs(t.bootMs)}`,
          t.syncMs !== undefined && `write ${secs(t.syncMs)}`,
          t.installMs !== undefined && `npm install ${secs(t.installMs)}`,
          t.builderMs !== undefined && `builder ${secs(t.builderMs)}`,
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
        'set -o pipefail; bash --version | head -1 && git --version && node --version && npm --version && uname -sm',
        r => r.output.split('\n').filter(Boolean).join(' · '),
      );
      await this.command(pod, 'check', 'npm run check', () => 'no errors');
      await this.command(pod, 'lint', 'npm run lint', () => 'no problems');
      await this.step('install', async () => {
        const result = await pod.installPackages('is-number@7.0.0', 'is-number');
        if (result.exitCode !== 0)
          throw new Error(`exit ${result.exitCode}: ${result.output.slice(-400)}`);
        return 'Installed is-number outside the project.';
      });
      // The network can refuse a request with an error or its own marked response.
      // An actual server returning 403 would still mean a request got through.
      await this.command(
        pod,
        'offline',
        [
          'fail=0',
          'if command -v curl >/dev/null; then',
          '  if headers=$(curl -sS -m 15 -o /dev/null -D - https://github.com) && ! { grep -iq "^HTTP/[^ ]* 403" <<<"$headers" && grep -iq "^x-den-kit-network: blocked" <<<"$headers"; }; then',
          "    echo 'curl reached github.com'; fail=1",
          "  else echo 'curl: no network'; fi",
          'fi',
          `if node -e "fetch('https://github.com',{signal:AbortSignal.timeout(15000)}).then(r=>process.exit(r.status===403 && r.headers.get('x-den-kit-network')==='blocked' ? 0 : 1),()=>process.exit(0))"; then echo 'node: no network'; else echo 'node reached github.com'; fail=1; fi`,
          'exit $fail',
        ].join('\n'),
        r =>
          r.output
            .split('\n')
            .filter(l => /no network/.test(l))
            .join(' · '),
      );
      const build = async (scratch?: { name: string; text: string }) => {
        const result = await pod.buildParts(doc, scratch);
        if (result === 'changed') throw new Error('Project files changed. Run diagnostics again.');
        if (!result || !Object.hasOwn(result, 'index.html'))
          throw new Error('The current project could not be built. Check its terminal output.');
        return result;
      };
      await this.step('build', async () => {
        const files = await build();
        return `Built ${Object.keys(files).length} files.`;
      });
      await this.command(pod, 'git', 'git status --short && git log -1 --oneline', r => {
        const lines = r.output.trimEnd().split('\n');
        const last = lines.pop();
        return `${lines.length} changed file(s) · last commit: ${last || '—'}`;
      });
      const name = `_den-kit-check-${crypto.randomUUID()}`;
      const show = async (word: string) => {
        const text = `import { part } from '../kit';\nexport default part({ mount(root) { root.textContent = '${word}'; console.log('den-kit check: ${word}'); } });\n`;
        const files = await build({ name, text });
        await preview(files, origin => displayPart(origin, name, word));
        return `The part displayed “${word}”.`;
      };
      if (await this.step('part', () => show('first')))
        await this.step('edit', () => show('second'));
      else this.set('edit', { state: 'skipped' });
    } finally {
      this.totalMs.value = Math.round(performance.now() - started);
      this.at.value = Date.now();
      this.running.value = false;
      this.sameWork = () => true;
    }
    return this.steps.value;
  }

  get ok(): boolean {
    return this.steps.value.every(s => s.state === 'ok');
  }

  private async step(id: string, work: () => Promise<string>): Promise<boolean> {
    if (!this.sameWork()) {
      this.set(id, { state: 'skipped', detail: 'Another work is open.' });
      return false;
    }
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

/** Wait for the same mount handshake as an ordinary part and the word from this exact build. */
async function displayPart(origin: string, name: string, word: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('csp', framePolicy(origin));
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText =
    'position:fixed;left:-4000px;top:0;width:200px;height:100px;visibility:hidden';
  const url = new URL(origin);
  url.searchParams.set('part', name);
  url.searchParams.set('el', 'check');
  url.searchParams.set('host', location.origin);
  const listening = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  await new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The part did not load within 60 s.')), 60_000);
    let shown = false;
    const listener = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.origin !== origin || e.data?.denkit !== 1) return;
      const m = e.data;
      if (m.type === 'hello') {
        shown = false;
        frame.contentWindow?.postMessage(
          {
            denkit: 1,
            type: 'init',
            size: { width: 200, height: 100 },
            mode: 'edit',
            props: {},
            look: {},
            ranges: {},
            values: {},
            norms: {},
          },
          origin,
        );
      } else if (m.type === 'log' && m.text === `den-kit check: ${word}`) shown = true;
      else if (m.type === 'ready' && shown) resolve();
      else if (m.type === 'error' || m.type === 'missing' || m.type === 'ready')
        reject(new Error(m.message ?? 'The part did not show the expected text.'));
    };
    window.addEventListener('message', listener, { signal: listening.signal });
    frame.src = url.href;
    document.body.append(frame);
  }).finally(() => {
    clearTimeout(timer);
    listening.abort();
    frame.remove();
  });
}
