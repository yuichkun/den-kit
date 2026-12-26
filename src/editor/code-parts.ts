// The host serves the last successful build on this work’s origin. Builds and permissions are stored by work ID.
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { framePolicy } from '../host/part-frame.ts';
import type { Allowed, Device, Host, Sandbox } from '../host/index.ts';
import type { CodePartSource } from '../screen/code-frames.ts';
import { partAssets } from '../screen/part-assets.ts';
import { soundDuration } from '../sound/duration.ts';
import { statusMessage, type PodSession } from '../workspace/pod-session.ts';
import { assetText, isContent, typeOfPath, type WorkFile } from '../work/files.ts';
import { canonicalJson, hashString } from '../work/hash.ts';
import type { PatchDocument } from '../work/schema.ts';
import { isAssetPath, networkOrigin } from '../work/ui.ts';
import type { KitSession } from './session.ts';

const KEY = 'den-kit:allowed:';
const BUILT_KEY = 'den-kit:built-parts:';
export const DEVICES: readonly Device[] = ['microphone', 'camera', 'midi'];
const NONE: Allowed = { origins: [], devices: [] };

function parse(text: string | null): Allowed {
  try {
    const v = JSON.parse(text ?? '') as Partial<Allowed>;
    return {
      origins: (Array.isArray(v.origins) ? v.origins : [])
        .map(o => networkOrigin(String(o)))
        .filter((o): o is string => !!o),
      devices: (Array.isArray(v.devices) ? v.devices : []).filter((d): d is Device =>
        DEVICES.includes(d as Device),
      ),
    };
  } catch {
    return NONE;
  }
}

/** The work's files the sandbox serves by path (stored contents). */
function served(files: Record<string, WorkFile>) {
  const out: Record<string, { hash: string; type: string }> = {};
  for (const [path, f] of Object.entries(files))
    if (isAssetPath(path) && isContent(f) && f.hash) out[path] = { hash: f.hash, type: f.type };
  return out;
}

/** The code parts as last built: what they were built from, and their files as stored contents. */
interface Built {
  /** Null for an imported build whose sources have not been verified locally. */
  from: string | null;
  files: Record<string, { hash: string; type: string }>;
}
const WEB_TYPES: Record<string, string> = {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  wasm: 'application/wasm',
  map: 'application/json',
};
const builtType = (path: string) =>
  WEB_TYPES[path.split('.').at(-1)!.toLowerCase()] ?? typeOfPath(path).type;

function parseBuilt(text: string | null): Built | null {
  try {
    const v = JSON.parse(text ?? '') as Partial<Built>;
    if (v.from !== null && typeof v.from !== 'string') return null;
    if (!v.files || typeof v.files !== 'object') return null;
    const files: Built['files'] = {};
    for (const [path, f] of Object.entries(v.files))
      if (typeof f?.hash === 'string' && typeof f.type === 'string')
        files[path] = { hash: f.hash, type: f.type };
    return { from: v.from, files };
  } catch {
    return null;
  }
}

export class CodeParts {
  /** What the person allowed for the open work's code parts. */
  readonly allowed = shallowRef<Allowed>(NONE);
  /** What the open work's code parts tried to reach and were refused (newest last). */
  readonly refused = shallowRef<Array<{ blocked: string; directive: string }>>([]);
  /** The open work's code parts as last built, or null. */
  readonly built = shallowRef<Built | null>(null);
  /** Where the frames come from (provided to the screen). */
  readonly source: CodePartSource;
  private readonly session: KitSession;
  private readonly pod: PodSession;
  private readonly host: Host;
  /** Where the built code parts are served from, apart from den-kit; null where the host has no such place. */
  private readonly sandbox: Sandbox | null;
  /** A new published build or permissions change requires fresh frames. */
  private readonly switches = ref(0);
  /** Bumped when the build is read or kept, so an older read does not land over a newer build. */
  private builtVersion = 0;
  private writes = Promise.resolve();
  private restoring = Promise.resolve();
  private readonly fingerprint = computed(() => this.builtFrom());
  private readonly building = ref(false);
  private readonly publishing = ref(false);

  constructor(session: KitSession, pod: PodSession, host: Host) {
    this.session = session;
    this.pod = pod;
    this.host = host;
    const live = session.feature('codeParts');
    this.sandbox = live.is === 'available' ? live.sandbox : null;
    const sandbox = this.sandbox;
    const work = () => session.doc.value.id;
    const fromBuild = computed(
      () => !!sandbox && !!Object.keys(this.built.value?.files ?? {}).length,
    );
    // A source-only edit can produce identical build files. Match the host's
    // published settings, including the work, instead of the JS object's identity.
    const publication = computed(() => {
      const id = work();
      const { origins, devices } = this.allowed.value;
      const frame = { origins, devices, build: this.built.value?.files ?? {} };
      const settings = { ...frame, files: served(session.doc.value.files) };
      return {
        id,
        settings,
        key: JSON.stringify([id, settings]),
        frame: JSON.stringify([id, frame]),
      };
    });
    // Keep the frame alive for file changes within the same work. A build,
    // origin or permission change always retires it before the next publication.
    const published = shallowRef<typeof publication.value | null>(null);
    this.source = {
      framePolicy,
      get available() {
        return !!sandbox && (pod.available || fromBuild.value);
      },
      baseUrl: computed(() => {
        return sandbox && fromBuild.value && published.value?.frame === publication.value.frame
          ? `${sandbox.origin(work())}/`
          : null;
      }),
      // Without a pod, what to set up first; with one, why its parts still do not run here.
      status: computed(() => ({
        unavailable: pod.status.value.is === 'unavailable',
        message:
          live.is === 'unavailable' && pod.available
            ? live.says.reason
            : statusMessage(pod.status.value),
      })),
      reloads: computed(() => this.switches.value),
      devices: computed(() => this.allowed.value.devices),
      ensure: () => pod.ensure(),
      report: (element, patch) => pod.report(element, patch),
      loadingAssets: session.loadingAssets,
      assets: partAssets(
        () => session.doc.value.files,
        () => session.assetUrls.value,
        url => soundDuration(url, session.assets),
      ),
      fileUrl: path => {
        // Until publication succeeds, serve the new bytes directly.
        if (!fromBuild.value || !isAssetPath(path) || this.publishing.value) return null;
        if (published.value?.key !== publication.value.key) return null;
        const file = session.doc.value.files[path];
        return sandbox && isContent(file) && file.hash ? sandbox.fileUrl(work(), path) : null;
      },
      fileText: path => assetText(session.doc.value.files, path),
    };
    watch(
      () => session.doc.value.id,
      id => {
        this.allowed.value = NONE;
        this.refused.value = [];
        this.built.value = null;
        const allowed = host.storage.read(`${KEY}${id}`).then(
          text => {
            if (work() === id) this.allowed.value = parse(text);
          },
          () => undefined,
        );
        const version = ++this.builtVersion;
        const built = host.storage.read(`${BUILT_KEY}${id}`).then(
          text => {
            if (work() === id && version === this.builtVersion) this.built.value = parseBuilt(text);
          },
          () => undefined,
        );
        this.restoring = Promise.all([allowed, built]).then(() => undefined);
      },
      // Import calls keep() in the same turn as the work change. Start the
      // storage read first so it cannot supersede the incoming playable build.
      { immediate: true, flush: 'sync' },
    );
    let revision = 0;
    watch(
      () => [pod.status.value.is, work(), this.fingerprint.value, pod.pendingChanges] as const,
      async ([state, id, from, pending]) => {
        const current = ++revision;
        this.building.value = !!sandbox && state === 'ready' && this.built.value?.from !== from;
        // A command can finish without changing the work. Resume the saved build after read-back.
        if (!this.building.value || pending) return;
        const doc = session.doc.value;
        try {
          const files = await pod.buildParts(doc);
          if (
            files &&
            files !== 'changed' &&
            current === revision &&
            id === work() &&
            this.fingerprint.value === from
          )
            await this.keep(files, from, id);
        } catch (error) {
          if (current === revision && id === work()) pod.note(String(error));
        } finally {
          if (current === revision) this.building.value = false;
        }
      },
      { immediate: true, flush: 'post' },
    );
    if (!sandbox) return;
    let open: string | null = null;
    let sent: typeof publication.value | null = null;
    watch(
      publication,
      request => {
        const { id, settings, key } = request;
        if (sent?.key === key) return;
        if (open && open !== id) sandbox.close(open);
        open = id;
        sent = request;
        if (published.value?.frame !== request.frame) published.value = null;
        this.publishing.value = true;
        sandbox.open(id, settings).then(
          () => {
            if (sent === request) {
              this.publishing.value = false;
              if (!published.value) this.switches.value++;
              published.value = request;
            }
          },
          error => {
            if (sent === request) {
              this.publishing.value = false;
              sent = null;
              published.value = null;
              pod.note(String(error));
            }
          },
        );
      },
      { immediate: true },
    );
    sandbox.onRefused(r => {
      if (r.work !== work()) return;
      this.refused.value = [
        ...this.refused.value,
        { blocked: r.blocked, directive: r.directive },
      ].slice(-20);
    });
  }

  /** Inspect the current build without starting idle code tools for a preview. */
  async beforeLook(doc: PatchDocument, signal?: AbortSignal): Promise<void> {
    if (!this.sandbox) return;
    const from = doc === this.session.doc.value ? this.fingerprint.value : this.builtFrom(doc);
    await Promise.all([this.restoring, this.writes]);
    // Wait for post-flush file sync and build requests. A newer request can
    // supersede a pending one, so follow the active build and publication.
    for (;;) {
      await nextTick();
      signal?.throwIfAborted();
      if (this.session.doc.value.id !== doc.id || this.fingerprint.value !== from)
        throw new Error('The work changed during the plugin check.');
      const starting = ['booting', 'syncing', 'installing', 'starting'].includes(
        this.pod.status.value.is,
      );
      if (!starting && !this.building.value && !this.publishing.value) break;
      await new Promise<void>(resolve => {
        const finish = () => {
          stop();
          signal?.removeEventListener('abort', finish);
          resolve();
        };
        const stop = watch(
          [this.session.doc, this.pod.status, this.building, this.publishing],
          finish,
        );
        signal?.addEventListener('abort', finish);
      });
    }
    if (['ready', 'failed'].includes(this.pod.status.value.is) && this.built.value?.from !== from)
      throw new Error(
        'The latest code parts are not available. Check the project build and try again.',
      );
    if (Object.keys(this.built.value?.files ?? {}).length && !this.source.baseUrl.value)
      throw new Error('The code parts could not be published. Check the project and try again.');
  }

  /** What the code parts of `doc` (the open work's) are built from: the files the workspace gets, and its stored contents. */
  builtFrom(doc: PatchDocument = this.session.doc.value): string {
    return hashString(
      canonicalJson({
        files: Object.fromEntries(this.pod.wanted(doc)),
        contents: served(doc.files),
      }),
    );
  }

  private async storeBuild(files: Record<string, Uint8Array>): Promise<Built['files']> {
    const stored: Built['files'] = {};
    for (const [path, bytes] of Object.entries(files))
      stored[path] = { hash: await this.session.assets.put(bytes), type: builtType(path) };
    return stored;
  }

  /** The diagnostics frame gets a separate origin with no permissions. Never publish a
   * diagnostic build as the work's last good build, even temporarily. */
  async previewCheck(
    files: Record<string, Uint8Array>,
    display: (origin: string) => Promise<void>,
  ) {
    const sandbox = this.sandbox;
    if (!sandbox) throw new Error('This host cannot display code parts.');
    const id = crypto.randomUUID();
    const build = await this.storeBuild(files);
    try {
      await sandbox.open(id, { build, files: {}, origins: [], devices: [] });
      await display(sandbox.origin(id));
    } finally {
      sandbox.close(id);
    }
  }

  /** Keep a local build with the fingerprint of its sources, or an imported preview with no fingerprint. */
  async keep(
    files: Record<string, Uint8Array>,
    from: string | null,
    id = this.session.doc.value.id,
  ): Promise<void> {
    const snapshot = from ?? this.builtFrom();
    const version = ++this.builtVersion;
    const save = async () => {
      const built: Built = { from, files: await this.storeBuild(files) };
      try {
        await this.host.storage.write(BUILT_KEY + id, JSON.stringify(built));
      } catch {
        if (this.session.doc.value.id === id)
          this.pod.note('The build is available in this window, but could not be saved.');
      }
      if (
        this.session.doc.value.id === id &&
        version === this.builtVersion &&
        this.builtFrom() === snapshot
      )
        this.built.value = built;
    };
    const write = this.writes.then(save);
    this.writes = write.catch(() => undefined);
    return write;
  }

  /** Allow or stop allowing an origin, or a device, for the open work. */
  set(change: { origin: string; on: boolean } | { device: Device; on: boolean }) {
    const now = this.allowed.value;
    const next: Allowed =
      'origin' in change
        ? {
            ...now,
            origins: change.on
              ? [...new Set([...now.origins, change.origin])]
              : now.origins.filter(o => o !== change.origin),
          }
        : {
            ...now,
            devices: change.on
              ? [...new Set([...now.devices, change.device])]
              : now.devices.filter(d => d !== change.device),
          };
    this.allowed.value = next;
    this.session.usage?.event('permission.set', {
      kind: 'origin' in change ? 'network' : change.device,
      on: change.on,
    });
    void this.host.storage
      .write(`${KEY}${this.session.doc.value.id}`, JSON.stringify(next))
      .catch(() => undefined);
  }
}
