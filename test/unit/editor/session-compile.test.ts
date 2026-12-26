// A compile belongs to the work that asked for it, including when the same patch opens again.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { playableSnapshot } from '../../../src/editor/playable.ts';
import type { WorkerLike } from '../../../src/sound/compile/compile-client.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

function setup() {
  const replies: Array<() => void> = [];
  const session = new KitSession({
    storage: null,
    createWorker: () => {
      const worker: WorkerLike = {
        postMessage({ id, hash }) {
          const result = { hash, wasm: new ArrayBuffer(12) } as Artifact;
          replies.push(() => worker.onmessage?.({ data: { id, result } }));
        },
        terminate() {},
        onmessage: null,
        onerror: null,
      };
      return worker as unknown as Worker;
    },
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  session.loadStarter('bass');
  return { session, replies };
}

describe('the state of the compile', () => {
  it('a compile that finishes when the work has nothing to compile leaves the state alone', async () => {
    const { session, replies } = setup();
    const first = session.compileNow();
    expect(session.compile.value).toEqual({ is: 'compiling' });
    session.replace(emptyDocument('Empty'), 'New patch');
    await session.compileNow();
    expect(session.compile.value).toEqual({ is: 'empty' });
    replies[0]!();
    await first;
    expect(session.compile.value).toEqual({ is: 'empty' });
  });

  it('ignores a resolved compile after undo returns to the same work and hash', async () => {
    const { session, replies } = setup();
    const first = session.compileNow();
    replies[0]!();
    session.loadStarter('pad');
    session.undo();
    expect(await first).toBeNull();
    expect(session.compile.value).toEqual({ is: 'waiting' });
    expect(session.wasmBytes.value).toBe(0);
    expect(session.compiler.cached(session.generated.value.hash)).toBeUndefined();
  });

  it('does not report a disposed compile as an error in an identical new patch', async () => {
    const { session, replies } = setup();
    const first = session.compileNow();
    session.loadStarter('bass');
    const next = session.compileNow();
    replies[0]!();
    expect(await first).toBeNull();
    expect(session.compile.value).toEqual({ is: 'compiling' });
    replies[1]!();
    await next;
    expect(session.compile.value).toEqual({ is: 'ok' });
  });

  it('keeps the exact compiled sound through a knob edit and an undo back to the work', async () => {
    const { session, replies } = setup();
    const first = session.compileNow();
    replies[0]!();
    const sound = await first;
    const snapshot = playableSnapshot(session);
    const generated = session.generated.value;
    const edit = session.commit([{ op: 'setValue', node: 'cut1', port: 'hz', value: 444 }]);
    expect(edit.ok).toBe(true);
    expect(session.doc.value).not.toBe(snapshot.doc);
    expect(session.generated.value.hash).toBe(generated.hash);
    expect(await session.compileApart(snapshot, generated)).toBe(sound);

    session.loadStarter('pad');
    session.undo();
    expect(session.doc.value.id).toBe(snapshot.doc.id);
    expect(await session.compileApart(snapshot, generated)).toBe(sound);
    expect(session.compiler.cached(generated.hash)).toBeUndefined();
    expect(replies).toHaveLength(1);
  });

  it('recompiles a snapshot when its playable program differs from the live sound', async () => {
    const { session, replies } = setup();
    const first = session.compileNow();
    replies[0]!();
    const sound = await first;
    const snapshot = playableSnapshot(session);
    const generated = { ...session.generated.value, hash: 'different' };
    const apart = session.compileApart(snapshot, generated);
    replies[1]!();
    const result = await apart;
    expect(result).not.toBe(sound);
    expect(session.compiler.cached(generated.hash)).toBe(result);
  });

  it('keeps a playable build with its own snapshot across work changes', async () => {
    const { session, replies } = setup();
    const snapshot = playableSnapshot(session);
    const generated = session.generated.value;
    const apart = session.compileApart(snapshot, generated);
    session.loadStarter('bass');
    replies[0]!();
    expect((await apart).hash).toBe(generated.hash);
    expect(session.compiler.cached(generated.hash)).toBeUndefined();

    const current = session.compileNow();
    replies[1]!();
    const live = await current;
    // The old build can also reach compilation after the switch while reading sound files.
    const late = session.compileApart(snapshot, generated);
    replies[2]!();
    expect(await late).not.toBe(live);
    expect(await session.compileApart(playableSnapshot(session), session.generated.value)).toBe(
      live,
    );
  });
});
