// A window holds the shared autosave until it closes, and its work's project
// disk until it opens another work or closes. Both locks span the origin.
import { watch } from 'vue';
import type { Host } from '../host/index.ts';
import type { KitSession } from './session.ts';

/** The runtime's conversation ID for each work. Only the runtime keeps the conversation. */
export const CONVERSATION_KEY = 'den-kit:conversation:';

/** Return a release function, or null when another window has the lock. */
export function claimLock(name: string): Promise<(() => void) | null> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks?.request) return Promise.resolve(() => {});
  return new Promise(resolve => {
    void locks
      .request(name, { ifAvailable: true }, lock => {
        if (!lock) {
          resolve(null);
          return null;
        }
        return new Promise<void>(release => resolve(release));
      })
      .catch(() => resolve(() => {}));
  });
}

export class WorkLock {
  private held: { id: string; release: () => void } | null = null;
  private claims = new Map<string, Promise<boolean>>();
  /** The work last claimed: a lock that comes after another work was claimed is let go at once. */
  private wanted: string | null = null;

  /** Hold the lock of a work (letting go of the one held before); false when another window holds it. */
  claim(id: string): Promise<boolean> {
    this.wanted = id;
    if (this.held?.id === id) return Promise.resolve(true);
    let claim = this.claims.get(id);
    if (!claim) {
      claim = this.request(id).finally(() => this.claims.delete(id));
      this.claims.set(id, claim);
    }
    return claim;
  }

  /** An editor that could not open must also let go of a lock granted later. */
  release() {
    this.wanted = null;
    this.held?.release();
    this.held = null;
  }

  private async request(id: string): Promise<boolean> {
    const release = await claimLock(`den-kit:work:${id}`);
    if (this.wanted !== id) {
      release?.();
      return true;
    }
    if (!release) return false;
    this.held?.release();
    this.held = { id, release };
    return true;
  }
}

// Collect only at startup, while the editor holds the autosave. Even switching
// away and undoing would put a new work in history, so abandon that snapshot.
export async function pruneWorkState(
  host: Host,
  session: Pick<KitSession, 'loadEpoch' | 'doc' | 'feature'>,
  saved: string | null,
) {
  const locks = globalThis.navigator?.locks;
  const safe = (id: string) => /^[A-Za-z0-9_-]{1,80}$/.test(id);
  if (!saved || !safe(saved) || !locks?.request) return;
  const epoch = session.loadEpoch.value;
  const current = () => session.loadEpoch.value === epoch && session.doc.value.id === saved;
  const idle = async (id: string, remove: () => Promise<void>) => {
    // The host may keep records on a case-insensitive file system.
    if (!safe(id) || id.toLowerCase() === saved.toLowerCase() || !current()) return;
    try {
      await locks.request('den-kit:work:' + id, { ifAvailable: true }, async work => {
        if (!work || !current()) return;
        await locks.request('den-kit:browserpod:' + id, { ifAvailable: true }, async disk => {
          if (disk && current()) await remove();
        });
      });
    } catch {
      // A busy disk or an interrupted operation can be retried at a later start.
    }
  };

  const tools = session.feature('codeTools');
  const factory = tools.is === 'available' ? tools.workspace : null;
  const prefixes = ['den-kit:allowed:', 'den-kit:built-parts:'];
  const pending = new Set(factory?.staleDisks?.() ?? []);
  for (const prefix of prefixes)
    for (const key of await host.storage.keys(prefix)) pending.add(key.slice(prefix.length));
  for (const id of pending) {
    if (!current()) return;
    await idle(id, async () => {
      await factory?.removeDisk?.(id);
      if (!current()) return;
      await Promise.all(prefixes.map(prefix => host.storage.remove(prefix + id)));
      pending.delete(id);
    });
  }

  const withAI = session.feature('ai');
  if (withAI.is !== 'available' || !current()) return;
  const { ai } = withAI;
  const keys = await host.storage.keys(CONVERSATION_KEY);
  if (!keys.some(key => key !== CONVERSATION_KEY + saved)) return;
  if (ai.state.value.connection === 'connecting')
    await new Promise<void>(resolve => {
      watch(
        () => ai.state.value.connection,
        () => resolve(),
        { once: true },
      );
    });
  if (!current() || ai.state.value.connection !== 'online') return;

  // Read every link before forgetting anything. A thread shared by two works
  // or one we cannot read does not have an unambiguous owner.
  const threads = new Map<string, string>();
  const owners = new Map<string, number>();
  for (const key of keys) {
    const thread = await host.storage.read(key);
    if (!thread) return;
    threads.set(key, thread);
    owners.set(thread, (owners.get(thread) ?? 0) + 1);
  }
  for (const [key, thread] of threads) {
    if (!current()) return;
    const id = key.slice(CONVERSATION_KEY.length);
    // A disk that was busy during the sweep also keeps its conversation.
    if (pending.has(id) || owners.get(thread) !== 1) continue;
    await idle(id, async () => {
      if ((await host.storage.read(key)) !== thread || !current()) return;
      await ai.llmForget(thread);
      if ((await host.storage.read(key)) === thread && current()) await host.storage.remove(key);
    });
  }
}
