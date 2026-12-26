// The LLM's workbench. Every kit_* tool call runs here, in the browser, against
// the live patch: an edit to the patch or the screen is tried on a copy first
// (validated and compiled), and only an edit that passes lands, at once, as one step
// of the request; a failing one never lands, and its problems go back to the model.
// Files the model writes and its commands' changes land as they are, assets once
// den-kit has checked them (src/workspace/pod-session.ts). Who may change what is
// checked again as anything lands (it can change while an edit compiles or a command
// runs), and what changes nothing does not count as landed. The controller
// (src/ai/llm.ts) makes the steps of one request one undo step.
import { assetsOf, type AssetMeta } from '../work/ui.ts';
import type { Catalog, NodeDef, PortDef } from '../work/catalog.ts';
import { currentAssets, generate, type Generated } from '../sound/codegen.ts';
import {
  ASSET_CHUNKS_IN_FLIGHT,
  MIN_ASSET_FRAMES,
  audioChunks,
  bytesPayload,
  decodeAudio,
  type Decoded,
} from '../sound/assets.ts';
import { TARGET_LABELS } from './seeing.ts';
import { describePatch } from './describe.ts';
import { formatIssue, type Issue } from '../work/issues.ts';
import { applyIntents, droppedCables, isStructural, OpError, type Intent } from '../work/ops.ts';
import { PHRASES, listenPhraseEvents, type Phrase } from '../sound/phrases.ts';
import type { PatchDocument, PortSpec } from '../work/schema.ts';
import { validate } from '../work/validate.ts';
import {
  EDITOR_TOOL_MS,
  KIT_TOOL_NAMES,
  APPLY_OPS,
  MUSIC_CONTROL_TARGET,
  MUSIC_CONTROL_WIRING,
  MUSIC_TEXT_STYLE,
  MUSIC_WIRING_GUIDE,
} from './llm-spec.ts';
import { latest, type Library } from '../work/library.ts';
import { placeNewNodes } from '../work/layout.ts';
import { pngDataUrl, type TestSignal } from '../sound/analysis.ts';
import type { RenderRequest } from '../sound/compile/protocol.ts';
import { compileInputs } from '../sound/compile/compile-client.ts';
import type { Rendered } from '../sound/compile/render-client.ts';
import {
  describeUiOp,
  expandOps,
  CSS_SHOWN,
  pluginPage,
  pluginSource,
  screenChanged,
  uiReference,
} from './plugin-tools.ts';
import { PICTURE_DOC, SHOWCASE_ASSETS } from '../screen/showcase/assets.ts';
import { checkPlugin, formatPluginIssue } from '../screen/checks.ts';
import type { LookResult } from '../screen/look.ts';

import type { ToolOutput } from '../host/ai.ts';
import type { PodAccess, ReadBack } from '../workspace/pod-session.ts';
import { isText, isTextPath, textFiles } from '../work/files.ts';
import { describeKey, fileOf, type ChangeKey } from '../work/changes.ts';
import { MAX_TEXT, fieldOf, joinLines, shown, within, type Line, type Mark } from './shown.ts';
import { oneLine, pageOf, type Lists, type Row } from './pages.ts';

export type { PodAccess };
import { projectPath } from '../workspace/pod-io.ts';

export type { ToolOutput };

// Parts are placed by definition. Comments are patch notes, outside the
// module list. Other hidden nodes are internal to stack expansion.
const editableBlock = (d: NodeDef) =>
  d.palette !== 'never' || d.kind === 'part' || d.kind === 'comment';
export function availableBlocks(catalog: Catalog) {
  return catalog.list().filter(d => d.kind !== 'comment' && editableBlock(d));
}

type CompileResult = { ok: true; ms: number } | { ok: false; message: string; issues: Issue[] };

export interface WorkspaceDeps {
  verifyEdits?: boolean;
  catalog: Catalog;
  /** Compile a generated program; resolves with problems instead of throwing. */
  compile(generated: Generated, doc: PatchDocument): Promise<CompileResult>;
  render(request: Omit<RenderRequest, 'id' | 'kind'>): Promise<Rendered>;
  /** The model accepts images (spectrograms). */
  images: boolean;
  /** The live patch as it is now. */
  read(): PatchDocument;
  /**
   * Put checked edits on the live patch as one step of this request. `seen` is when
   * this AI last read each part of the work: what someone else changed after it is
   * not overwritten, and the edit fails as a `conflict`, saying what changed and
   * (`reread`) how to read it again.
   */
  land(
    intents: Intent[],
    label: string,
    seen: (key: ChangeKey) => number,
    reread: (keys: ChangeKey[]) => string,
  ): { ok: true } | { ok: false; message: string; conflict?: true };
  /** Draw the plugin and look it over (and take a picture when `picture`). */
  look(doc: PatchDocument, picture: boolean): Promise<LookResult>;
  /** A picture asset, made small enough to send, with its main colours (null: no such picture, or it cannot be read). */
  viewPicture?(id: string): Promise<Picture | null>;
  /** What the person changed on the screen by hand (handEdits in plugin-tools.ts). */
  handEdits?(): string[];
  /** The person's saved parts (My parts), to list and place. */
  myParts?(): Library;
  /** The pod (absent in tests that do not need it: its tools then say there is none). */
  pod?: PodAccess;
  /** The contents of an asset of the work (absent in tests that do not need them: the sound's assets are silent when it listens). */
  readAsset?(asset: AssetMeta): Promise<Uint8Array | null>;
  /** Decode audio at a sample rate (absent: the page's decoder). */
  decodeAudio?(bytes: Uint8Array, sampleRate: number): Promise<Decoded | null>;
  /** Why an edit (the live patch → the patch with it) is outside what this agent may change now; null: it may. */
  scope?(before: PatchDocument, after: PatchDocument): string | null;
  /** Why this agent may not use the screen project now (another agent holds it, or it is not in its scope); null: it may. */
  project?(): string | null;
  /** kit_claim_scope: this agent says what it will change (src/ai/llm.ts checks it against the others'). */
  claim?(args: unknown): ToolOutput;
  /** The sub-agents still working, for the agent the person asked ("“Sound”"). */
  working?(): string[];
  /** A picture of what the person sees now: their view, or the one asked for; or why there is none. */
  seen?(view?: 'plugin' | 'patch' | 'window'): Promise<SeenResult>;
  /** A file from a public URL, kept as an asset would be but not yet in the work (absent: den-kit cannot fetch here). */
  importFile?(url: string, name?: string): Promise<{ asset: AssetMeta; url: string }>;
  /** The draft of the feedback the person can send to the people who make den-kit (absent: den-kit takes none here). */
  feedback?: { read(): string; write(text: string): void } | null;
}
export interface SeenResult {
  /** What the person is looking at, in words. */
  text: string;
  /** The view they look at now. */
  looking: 'plugin' | 'patch' | 'other';
  picture?: {
    data: Uint8Array;
    mime: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
    source: 'tab' | 'shell';
  };
  /** Why there is no picture. */
  reason?: string;
}
export interface Picture {
  png: Uint8Array;
  width: number;
  height: number;
  palette: Array<{ color: string; share: number }>;
}

const clip = (s: string, n = MAX_TEXT) =>
  s.length > n ? `${s.slice(0, n - 30)}\n… (cut, ${s.length} chars)` : s;
/** Bytes as a data: URL. */
export const dataUrl = (bytes: Uint8Array, mime: string) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
};
/** How much of a codebox's code kit_get_patch shows (all of it with "node"). */
const CODE_SHOWN = 4000;
/**
 * What a module's entry in kit_get_patch shows of it: all but its cables and its place and look on the
 * plugin. Its line in the listing (not `whole`) leaves out its place in the patch too, and code cut off.
 */
const moduleShown =
  (id: string, whole: boolean, codeCut = false) =>
  (key: ChangeKey) => {
    if (!within(key, `node:${id}`)) return false;
    const field = fieldOf(key);
    return (
      !/^(in|out):/.test(field) &&
      field !== 'panel' &&
      field !== 'style' &&
      (whole || (field !== 'pos' && !(codeCut && field === 'code')))
    );
  };
const issueKey = (i: Issue) => `${i.code}|${i.node ?? ''}|${i.port ?? ''}|${i.edge ?? ''}`;
/** A warning differs by what it says too (a codebox reading another missing path). */
const warningKey = (i: Issue) => `${issueKey(i)}|${i.message}`;
/** Every tool, for an answer to a name den-kit does not know. */
const TOOLS = [...KIT_TOOL_NAMES].join(', ');
/** Kept of a command's output for the model (the end, where errors are). */
const MAX_COMMAND_TEXT = 12000;
const clipEnd = (s: string, n = MAX_COMMAND_TEXT) =>
  s.length > n ? `[… ${s.length - n} characters cut]\n${s.slice(-n)}` : s;

export class LlmWorkspace {
  summary: string | null = null;
  /** How many steps landed on the live patch. */
  landed = 0;
  /** Short human-readable steps for the request's line in the history. */
  readonly steps: string[] = [];
  /** The plugin changed since its last design check. Seeing the patch is a separate operation. */
  private unseen = false;
  private finishCheck?: Promise<ToolOutput>;
  private lastCompile?: Promise<CompileResult | null>;
  /** The last playable sound edit that the lead still needs to hear. */
  private unheard?: number;
  get needsListen() {
    return this.unheard !== undefined;
  }

  /** This request changed the plugin screen. */
  screenTouched = false;
  /** This request changed the screen project (den-kit commits it in the pod's git at the end). */
  projectTouched = false;
  /** Edits refused because they were outside this agent's scope. */
  refused = 0;
  private remindedToLook = false;
  private readonly deps: WorkspaceDeps;
  private readonly lead?: LlmWorkspace;

  /** What each read of the work showed this AI in this request (kit_get_patch, kit_get_plugin; newest last): the revision, and the parts it showed whole. All are kept: an older read still counts for what no later one showed. kit_look shows a picture and checks, not the work's data. */
  private readonly reads: Array<{ revision: number; covers(key: ChangeKey): boolean }> = [];
  /** The entries of each list of kit_get_patch, and of kit_get_plugin's groups and assets, its pages have shown at one revision of the work: a list shown through, on one page or over several, counts as read whole. */
  private readonly listsShown = new Map<string, { revision: number; entries: Set<number> }>();
  /** The revision its request started at: what changed before it counts as read, as the request is about the work as it was then. */
  private readonly started: number;
  /** The revision at which this AI last read each project text file as the work has it, or saw that the work has no such file (kit_read_file): that file counts as read then. */
  private readonly filesSeen = new Map<string, number>();
  /** The lines of each project file shown so far (kit_read_file, in parts), while the file stays as it was then. */
  private readonly fileLines = new Map<string, { text: string; shown: Set<number> }>();

  constructor(deps: WorkspaceDeps, lead?: LlmWorkspace) {
    this.lead = lead;
    this.deps = deps;
    this.started = deps.read().revision;
  }

  /** kit_feedback_draft: the draft as it is, or a new one in its place. Sending stays with the person. */
  private feedbackDraft(text: unknown): ToolOutput {
    const draft = this.deps.feedback;
    if (!draft)
      return { success: false, text: 'den-kit has no feedback form here, so there is no draft.' };
    if (text === undefined) {
      this.steps.push('read the feedback draft');
      const now = draft.read();
      return { success: true, text: now ? `The draft:\n${now}` : 'The draft is empty.' };
    }
    if (typeof text !== 'string' || !text.trim())
      return { success: false, text: '"text" is the whole draft, in plain text.' };
    this.steps.push(draft.read() ? 'rewrote the feedback draft' : 'wrote the feedback draft');
    draft.write(text);
    return {
      success: true,
      text: 'The draft is in the feedback form, which is open. The person reads it there, chooses what to attach and sends it.',
    };
  }

  async call(tool: string, args: unknown, expiresAt = Infinity): Promise<ToolOutput> {
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const deadline = this.deps.verifyEdits ? performance.now() + EDITOR_TOOL_MS : Infinity;
    try {
      switch (tool) {
        case 'kit_get_patch':
          return typeof a.node === 'string' && a.node
            ? this.getModule(a.node)
            : this.getPatch(typeof a.from === 'number' ? a.from : undefined);
        case 'kit_list_blocks':
          return this.listBlocks(typeof a.category === 'string' ? a.category : undefined);
        case 'kit_describe_block':
          return this.describeBlock(String(a.type ?? ''));
        case 'kit_apply_ops':
          return await this.applyOps(a.ops, expiresAt);
        case 'kit_write_codebox':
          return await this.writeCodebox(a, expiresAt);
        case 'kit_listen':
          return await this.listen(
            deadline,
            typeof a.phrase === 'string' ? a.phrase : undefined,
            typeof a.seconds === 'number' ? a.seconds : undefined,
          );
        case 'kit_get_plugin': {
          const doc = this.deps.read();
          const text = (key: string) =>
            typeof a[key] === 'string' && a[key] ? (a[key] as string) : undefined;
          // One canvas, one decoration or the look alone: shown whole, sources not cut.
          const one = pluginSource(doc, this.deps.catalog, {
            canvas: text('canvas'),
            element: text('element'),
            look: a.look === true,
          });
          if (one) {
            const { full, marks } = joinLines(one);
            // Never cut: the work limits each of these sources, and it could not be read whole anywhere else.
            return { success: true, text: this.read(doc, full, marks, Infinity) };
          }
          // The listing, a page of it when it is long: a page counts as read what it shows.
          const listed = pluginPage(doc, this.deps.catalog, {
            project: !!this.deps.pod && !this.deps.pod.unavailable(),
            problems: checkPlugin(doc, this.deps.catalog).map(formatPluginIssue),
            handEdits: this.deps.handEdits?.(),
            parts: this.deps.pod?.parts(),
            from: typeof a.from === 'number' ? a.from : undefined,
          });
          this.reads.push({ revision: doc.revision, covers: listed.covers });
          const first = typeof a.from !== 'number';
          for (const [name, covers] of Object.entries(listed.whole))
            if (this.listShown(`plugin ${name}`, doc.revision, listed.lists[name]!, first))
              this.reads.push({ revision: doc.revision, covers });
          return { success: true, text: listed.text };
        }
        case 'kit_look':
          return a.as === 'seen'
            ? await this.lookSeen(
                deadline,
                a.view === 'plugin' || a.view === 'patch' || a.view === 'window'
                  ? a.view
                  : undefined,
              )
            : await this.look(deadline);
        case 'kit_ui_reference':
          return {
            success: true,
            text: uiReference(
              typeof a.topic === 'string' ? a.topic : undefined,
              typeof a.control === 'string' ? a.control : undefined,
              this.deps.catalog,
              !!this.deps.pod && !this.deps.pod.unavailable(),
            ),
          };
        case 'kit_view_picture':
          return await this.viewPicture(String(a.id ?? ''));
        case 'kit_import_asset':
          return await this.importAsset(a);
        case 'kit_bash':
          return await this.bash(
            typeof a.command === 'string' ? a.command : '',
            typeof a.timeout_s === 'number' ? a.timeout_s : undefined,
          );
        case 'kit_read_file':
          return await this.readFile(
            a.path,
            typeof a.from_line === 'number' ? a.from_line : undefined,
            typeof a.to_line === 'number' ? a.to_line : undefined,
          );
        case 'kit_write_file':
          return await this.writeFile(a.path, a.content);
        case 'kit_feedback_draft':
          return this.feedbackDraft(a.text);
        case 'kit_claim_scope':
          return this.deps.claim
            ? this.deps.claim(args)
            : { success: false, text: 'Scopes are not checked here: edit as usual.' };
        case 'kit_finish': {
          const working = this.deps.working?.() ?? [];
          if (working.length)
            return {
              success: false,
              text: `Sub-agents are still working (${working.join(', ')}). Wait for them, check their work, then finish.`,
            };
          if (this.needsListen) {
            const checks = this.unseen ? 'kit_look and kit_listen together' : 'kit_listen';
            return {
              success: false,
              text: `The sound changed. Call ${checks} on the live patch, check the results and fix any problems before kit_finish. If a check is unavailable, stop retrying and reply directly about the missing check without calling kit_finish again.`,
            };
          }
          if (this.unseen && this.deps.verifyEdits && !this.lead) {
            // Finish can inspect the design locally, even when the model only viewed the patch.
            this.finishCheck ??= this.look(deadline, true)
              .catch(() => ({
                success: false,
                text: 'The plugin inspection failed. Try kit_look with {}. If it is unavailable, explain the missing check directly without repeating kit_finish.',
              }))
              .finally(() => {
                this.finishCheck = undefined;
              });
            const checked = await this.finishCheck;
            if (!checked.success) return checked;
            if (this.unseen || this.needsListen || this.deps.working?.().length)
              return {
                success: false,
                text: 'Work is still changing. Wait and check the latest edits before finishing.',
              };
          } else if (this.unseen && !this.remindedToLook) {
            this.remindedToLook = true;
            return {
              success: false,
              text: 'You changed the plugin screen but have not looked at it since. Call kit_look (it checks overlaps, text that does not fit, contrast and more), fix what it finds, then call kit_finish again.',
            };
          }
          this.summary = String(a.summary ?? '').slice(0, 400) || null;
          return {
            success: true,
            text: 'OK. Your edits are already on the live patch; the user can undo the whole request in one step.',
          };
        }
        default:
          return { success: false, text: `Unknown tool "${tool}". Available: ${TOOLS}.` };
      }
    } catch (error) {
      return {
        success: false,
        text: `Tool failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  // ---- reading -----------------------------------------------------------------
  /**
   * A module as kit_get_patch shows it. Its line in the listing cuts its code to CODE_SHOWN characters and leaves out
   * its type's title (the instructions' list of modules gives each type's) and its place in the patch, so that more
   * modules fit in one answer; alone ("node"), it is `whole`.
   */
  private moduleEntry(n: PatchDocument['nodes'][string], whole: boolean) {
    const def = this.deps.catalog.find(n.type);
    const config = Object.fromEntries(
      Object.entries(this.deps.catalog.config(n)).filter(
        ([k, v]) => def?.config.find(c => c.id === k)?.default !== v,
      ),
    );
    return {
      id: n.id,
      type: n.type,
      title: whole ? def?.title : undefined,
      label: n.label,
      inside: n.inside,
      part: n.part,
      count: n.count,
      spread: n.spread,
      stepped: n.stepped,
      binding: n.binding,
      xyBindings: n.xyBindings,
      patchOnly: n.patchOnly,
      pos: whole && !n.binding && !n.xyBindings ? n.pos : undefined,
      config: Object.keys(config).length ? config : undefined,
      values: Object.keys(n.values).length ? n.values : undefined,
      ports: n.ports,
      code: n.code ? (whole ? n.code : clip(n.code, CODE_SHOWN)) : undefined,
      text: n.text,
    };
  }

  /**
   * kit_get_patch with "node": one module whole (its code not cut, its place) with its cables, and one part's
   * definition; both when a part has the id of a module (a part named after a module it holds).
   */
  private getModule(id: string): ToolOutput {
    const doc = this.deps.read();
    const n = doc.nodes[id];
    const part = doc.parts[id];
    if (!n && !part) {
      // Told that there is none, the AI has read that much of it.
      this.reads.push({
        revision: doc.revision,
        covers: key => within(key, `node:${id}`) || within(key, `part:${id}`),
      });
      return {
        success: false,
        text: `No module or part "${id}". Modules: ${Object.keys(doc.nodes).join(', ') || 'none'}.`,
      };
    }
    const lines: Line[] = [];
    if (n) {
      const edges = Object.values(doc.edges).filter(e => e.from.node === id || e.to.node === id);
      const cables = edges.map(e => `${e.from.node}.${e.from.port} -> ${e.to.node}.${e.to.port}`);
      lines.push({
        text: `Module ${id}:\n${JSON.stringify(this.moduleEntry(n, true), null, 1)}\nIts cables: ${cables.join(', ') || 'none'}.`,
        // Its cables too: each of them, and every input and output of it, connected or not.
        covers: key =>
          moduleShown(id, true)(key) ||
          key.startsWith(`node:${id}/in:`) ||
          key.startsWith(`node:${id}/out:`) ||
          edges.some(e => key === `edge:${e.id}`),
      });
    }
    if (part)
      lines.push({
        text: `Part ${id}:\n${JSON.stringify(part, null, 1)}`,
        covers: key => within(key, `part:${id}`),
      });
    const { full, marks } = joinLines(lines);
    // Never cut: the work limits what a module and a part hold, and one cut here could not be read whole anywhere.
    return { success: true, text: this.read(doc, full, marks, Infinity) };
  }

  /**
   * kit_get_patch's listing: a readable summary, then every part, cable, problem and module, one per line, each
   * with what of the work it shows whole; and for each list, what it shows once all its entries were shown (that
   * what it does not list is not there). The short lists come first, so a patch too long for one answer leaves out
   * modules, which "node" reads one by one, rather than cables.
   */
  private patchListing(doc: PatchDocument) {
    const { catalog } = this.deps;
    const list = (title: string, name: string, items: Row[]): Row[] =>
      items.length
        ? [
            { text: `${title} (${items.length}):` },
            ...items.map(item => ({ ...item, text: ` ${item.text}`, list: name })),
          ]
        : [{ text: `${title}: none.` }];
    // Each part's definition (its inputs, outputs, parameters with their ranges, face): only the summary says it otherwise.
    const parts = Object.values(doc.parts).map((p): Row => {
      const { id, name, doc: about, from, inputs, outputs, params, face, ...rest } = p;
      return {
        text: oneLine({ id, name, doc: about, from, inputs, outputs, params, face, ...rest }),
        covers: key => within(key, `part:${id}`),
      };
    });
    const cables = Object.values(doc.edges).map((e): Row => ({
      text: `${e.from.node}.${e.from.port} -> ${e.to.node}.${e.to.port}`,
      covers: key => key === `edge:${e.id}`,
    }));
    const problems = validate(doc, catalog)
      .issues.filter(i => i.severity !== 'info')
      .map((i): Row => ({ text: formatIssue(i) }));
    const nodes = Object.values(doc.nodes).map((n): Row => ({
      text: oneLine(this.moduleEntry(n, false)),
      covers: moduleShown(n.id, false, (n.code?.length ?? 0) > CODE_SHOWN),
    }));
    const lists = [
      ...(parts.length ? list('Parts', 'parts', parts) : []),
      ...list('Cables', 'cables', cables),
      ...list('Problems', 'problems', problems),
      ...list('Modules', 'nodes', nodes),
    ];
    const onPlugin = Object.values(doc.nodes).filter(
      n => n.panel && catalog.find(n.type)?.kind === 'widget',
    ).length;
    const screen = `The plugin screen (${doc.panel.width}×${doc.panel.height}): ${onPlugin} control${onPlugin === 1 ? '' : 's'} and ${Object.keys(doc.ui.elements).length} decoration${Object.keys(doc.ui.elements).length === 1 ? '' : 's'} — kit_get_plugin shows it.`;
    // The summary gives up its room first, down to its first lines (the counts and the load): the lists hold what the work
    // has, and what only the summary says is worked out from it (which modules run per voice, which controls are on the plugin).
    const summary = (maxChars: number) =>
      describePatch(doc, catalog, { maxChars, includeIssues: false });
    const room = MAX_TEXT - lists.reduce((n, r) => n + r.text.length + 1, 0) - screen.length - 2;
    const whole = summary(6000);
    const head =
      whole.length <= room
        ? whole
        : room >= 1000
          ? summary(room)
          : whole.split('\n').slice(0, 2).join('\n');
    const rows: Row[] = [
      {
        text: `${head}\n${screen}\n`,
        covers: key => key === 'doc/name' || key === 'doc/size',
      },
      ...lists,
    ];
    const paging: Lists = {
      lists: {
        parts: { noun: 'part definitions', title: 'Parts (continued):' },
        cables: { noun: 'cables', title: 'Cables (continued):' },
        problems: { noun: 'problems', title: 'Problems (continued):' },
        nodes: { noun: 'modules', title: 'Modules (continued):' },
      },
      continued: `Patch ${JSON.stringify(doc.name)}, continued`,
      call: n => `kit_get_patch {"from": ${n}}`,
    };
    const absent = (kind: string, there: Record<string, unknown>) => (key: ChangeKey) =>
      key.startsWith(`${kind}:`) && !there[key.slice(kind.length + 1).split('/')[0]!];
    const shownWhole: Record<string, (key: ChangeKey) => boolean> = {
      parts: absent('part', doc.parts),
      // Every cable, so also what each input and output is connected to, and that it is not.
      cables: key => key.startsWith('edge:') || /^node:[^/]+\/(in|out):/.test(key),
      nodes: absent('node', doc.nodes),
    };
    return {
      rows,
      paging,
      shownWhole,
      entries: parts.length + cables.length + problems.length + nodes.length,
    };
  }

  /** The patch (patchListing); a patch too long for one answer goes on in pages (`from`), and a page counts as read what it shows. */
  private getPatch(from: number | undefined): ToolOutput {
    const doc = this.deps.read();
    const { rows, paging, shownWhole, entries } = this.patchListing(doc);
    const listed = pageOf(rows, from, paging);
    if (listed === null)
      return {
        success: false,
        text: `There is no entry ${from}: the patch lists ${entries} (parts, cables, problems, then modules). kit_get_patch without "from" starts at the first.`,
      };
    this.reads.push({ revision: doc.revision, covers: listed.covers });
    for (const [name, covers] of Object.entries(shownWhole)) {
      if (this.listShown(name, doc.revision, listed.lists[name]!, from === undefined))
        this.reads.push({ revision: doc.revision, covers });
    }
    return { success: true, text: listed.text };
  }

  /** Notes the entries of a list a page shows, and says whether every entry of it was shown at this revision, on one page or over several. */
  private listShown(
    name: string,
    revision: number,
    page: { total: number; shown: number[] },
    first: boolean,
  ): boolean {
    let seen = this.listsShown.get(name);
    if (seen?.revision !== revision)
      this.listsShown.set(name, (seen = { revision, entries: new Set() }));
    for (const i of page.shown) seen.entries.add(i);
    // A list with no entries is shown by the first page, which has every list's title.
    return page.total ? seen.entries.size === page.total : first;
  }

  /** A read of the work (kit_get_patch, kit_get_plugin): the text the model gets, and what it shows whole counts as read at `doc`'s revision. */
  private read(doc: PatchDocument, full: string, marks: Mark[], limit = MAX_TEXT): string {
    const s = shown(full, marks, limit);
    this.reads.push({ revision: doc.revision, covers: s.covers });
    return s.text;
  }

  private listBlocks(category?: string): ToolOutput {
    const available = availableBlocks(this.deps.catalog);
    const list = available.filter(d => !category || d.category === category);
    if (!list.length)
      return {
        success: false,
        text: `No module types in category "${category}". Categories: ${[...new Set(available.map(d => d.category))].join(', ')}.`,
      };
    const mine = Object.values(this.deps.myParts?.().parts ?? {});
    const shelf =
      !category && mine.length
        ? `\n\nMy parts (the person's saved parts; place one with {"op":"placeMyPart","id":"<id>"}; it comes in with one use, and its definition is then a part of this patch):\n${mine
            .map(p => {
              const v = latest(p),
                def = v.bundle.part;
              const ports = (list: Array<{ id: string; label?: string }>) =>
                list.map(q => q.label ?? q.id).join(', ') || 'none';
              return `${p.id} — ${p.name} (v${v.version})${p.doc ? `: ${p.doc.replace(/[.。]$/, '')}` : ''}. Inputs: ${ports(def.inputs)}. Parameters: ${ports(def.params)}. Outputs: ${ports(def.outputs)}.`;
            })
            .join('\n')}`
        : '';
    return {
      success: true,
      text:
        list.map(d => `${d.type} — ${d.title} (${d.category}): ${d.summary}`).join('\n') + shelf,
    };
  }

  private describeBlock(type: string): ToolOutput {
    const { catalog } = this.deps;
    const def = catalog.find(type);
    if (!def || !editableBlock(def)) {
      const near = availableBlocks(catalog)
        .filter(
          d =>
            d.type.includes(type.replace(/^\w+\./, '')) ||
            d.title.toLowerCase().includes(type.toLowerCase()),
        )
        .map(d => d.type)
        .slice(0, 8);
      return {
        success: false,
        text: `Unknown module type "${type}".${near.length ? ` Did you mean: ${near.join(', ')}?` : ' Use kit_list_blocks.'}`,
      };
    }
    const probe = { id: 'probe', type, pos: { x: 0, y: 0 }, config: {}, values: {} };
    const grid = catalog.grid(probe),
      steps = new Set(grid.flat());
    const input = (p: PortDef) => ({
      id: p.id,
      signal: p.type,
      unit: p.unit,
      min: p.min,
      max: p.max,
      default: p.default,
      roles: p.roles,
      unconnected:
        p.role === 'audio'
          ? 'silent (audio input)'
          : p.binding
            ? `follows the note ${p.binding}`
            : p.fallback
              ? `uses ${p.fallback}`
              : p.constant
                ? 'fixed at its default'
                : 'knob',
      doc: p.doc,
    });
    const text = JSON.stringify(
      {
        type: def.type,
        title: def.title,
        category: def.category,
        summary: def.summary,
        doc: def.doc,
        runs:
          def.scope === 'global'
            ? 'once (not per voice)'
            : 'per voice inside Voice In … Voice Mix, otherwise once',
        inputs: catalog
          .inputs(probe)
          .filter(p => !p.hidden && !steps.has(p.id))
          .map(input),
        steps: grid.length
          ? `gate inputs ${grid[0]![0]} … ${grid.at(-1)!.at(-1)}, one per step of each row (off by default): set them with setValue`
          : undefined,
        outputs: catalog.outputs(probe).map(p => ({ id: p.id, signal: p.type })),
        config: def.config.map(c => ({
          id: c.id,
          kind: c.kind,
          accepts: c.accepts,
          options: c.options,
          default: c.default,
          min: c.min,
          max: c.max,
          doc: c.doc,
        })),
      },
      null,
      1,
    );
    return { success: true, text };
  }

  // ---- editing ---------------------------------------------------------------------
  private async applyOps(ops: unknown, expiresAt: number): Promise<ToolOutput> {
    if (!Array.isArray(ops) || !ops.length)
      return { success: false, text: 'ops must be a non-empty array of edit objects.' };
    const { catalog } = this.deps;
    const before = this.deps.read();
    const refuse = (error: OpError, at: number) => {
      let hint = error.hint;
      if (this.deps.verifyEdits) {
        const op = ops[at]?.op;
        if (error.code === 'singleton')
          hint = 'Use kit_get_patch and reuse the existing module by its ID.';
        if (error.code === 'unknown-edge') hint = MUSIC_WIRING_GUIDE;
        if (error.code === 'input-taken')
          hint =
            op === 'addControl'
              ? MUSIC_CONTROL_WIRING
              : `If a control already drives this input, reuse it. ${MUSIC_WIRING_GUIDE}`;
        if (error.code === 'bad-control' && op === 'addControl') hint = MUSIC_CONTROL_TARGET;
        if (error.code === 'bad-style' && (op === 'addElement' || op === 'updateElement'))
          hint = MUSIC_TEXT_STYLE;
      }
      return {
        success: false,
        text: `Edit #${at + 1} (${JSON.stringify(ops[at]).slice(0, 200)}) was rejected: ${error.message}${hint ? ` ${hint}` : ''}\nNothing was applied; fix it and send the whole list again.`,
      };
    };
    let expanded, trial;
    try {
      // Check only what the model asked for. Public operations can expand to
      // private editor intents, e.g. placeMyPart becomes importPart.
      for (const [index, op] of ops.entries()) {
        if (!APPLY_OPS.includes(op?.op))
          throw new OpError(
            `Unknown op "${op?.op}".`,
            index,
            'bad-intent',
            `Valid ops: ${APPLY_OPS.join(', ')}.`,
          );
        if (op.op === 'addNode') {
          const def = catalog.find(op.node?.type);
          if (def && !editableBlock(def))
            throw new OpError(
              `${def.type} is an internal module.`,
              index,
              'unknown-type',
              'Use kit_list_blocks for available types.',
            );
        }
      }
      expanded = expandOps(before, catalog, ops, { myParts: this.deps.myParts?.() });
      trial = applyIntents(before, expanded.intents, catalog);
    } catch (error) {
      if (error instanceof OpError)
        return refuse(
          error,
          expanded ? (expanded.origin[error.index] ?? error.index) : error.index,
        );
      throw error;
    }
    // New modules, decorations, groups and parts get their ids now, so the edit lands on the live patch exactly as tried here.
    const madeBy = (i: number) => trial.created.filter((_, j) => trial.createdBy[j] === i);
    const intents = expanded.intents.map((o, i): Intent => {
      const id = madeBy(i)[0];
      if (!id) return o;
      if (o.op === 'addNode') return { ...o, node: { ...o.node, id } };
      if (o.op === 'addElement') return { ...o, element: { ...o.element, id } };
      if (o.op === 'group') return { ...o, id };
      if (o.op === 'makePart') return { ...o, node: id, id: o.id ?? trial.doc.nodes[id]?.part };
      if (o.op === 'importPart') return { ...o, node: id };
      return o;
    });
    // A control's suggested position may refer to a module still waiting for placement.
    const moved = new Set(intents.flatMap(o => (o.op === 'move' ? [o.node] : [])));
    const toPlace = intents.flatMap((o, i) => {
      if (o.op !== 'addNode' || moved.has(o.node.id!)) return [];
      return !o.node.pos || ops[expanded.origin[i]!]?.op === 'addControl' ? [o.node.id!] : [];
    });
    const moves = toPlace.length ? placeNewNodes(trial.doc, catalog, toPlace) : [];
    const doc = moves.length ? applyIntents(trial.doc, moves, catalog).doc : trial.doc;
    const what = describeOps(intents, trial.created);
    const notes = expanded.notes.length ? ` ${expanded.notes.join(' ')}` : '';
    return this.landChecked(
      before,
      doc,
      [...intents, ...moves],
      what,
      `${ops.length} edit${ops.length === 1 ? '' : 's'}${trial.created.length ? ` (new ids: ${trial.created.join(', ')})` : ''}${notes}`,
      this.deps.verifyEdits &&
        trial.ops.some(
          op =>
            isStructural(op) ||
            op.op === 'setValue' ||
            (op.op === 'setField' && op.field === 'spread'),
        ),
      expiresAt,
    );
  }

  /** A file from a public URL into the work's assets, as one edit of this request. */
  private async importAsset(a: Record<string, unknown>): Promise<ToolOutput> {
    const url = String(a.url ?? '');
    const notImported = (text: string): ToolOutput => {
      this.steps.push(`could not import ${url.length > 80 ? `${url.slice(0, 79)}…` : url}`);
      return { success: false, text };
    };
    if (!this.deps.importFile)
      return notImported(
        'den-kit cannot fetch files here. Ask the person to add the file (drop it on the plugin).',
      );
    let got;
    try {
      got = await this.deps.importFile(url, typeof a.name === 'string' ? a.name : undefined);
    } catch (error) {
      return notImported(`Not imported: ${error instanceof Error ? error.message : String(error)}`);
    }
    const text = (key: string) => (typeof a[key] === 'string' && a[key] ? { [key]: a[key] } : {});
    const asset: AssetMeta = {
      ...got.asset,
      source: { url: got.url, ...text('title'), ...text('author'), ...text('license') },
    };
    const before = this.deps.read();
    const intents: Intent[] = [{ op: 'addAsset', asset }];
    let trial;
    try {
      trial = applyIntents(before, intents, this.deps.catalog);
    } catch (error) {
      if (error instanceof OpError) return notImported(`Not imported: ${error.message}`);
      throw error;
    }
    return this.landChecked(
      before,
      trial.doc,
      intents,
      `imported ${asset.id}`,
      `${asset.id} (${asset.mime}, ${asset.bytes} bytes)`,
    );
  }

  private async writeCodebox(a: Record<string, unknown>, expiresAt: number): Promise<ToolOutput> {
    const node = String(a.node ?? '');
    const before = this.deps.read();
    const target = before.nodes[node];
    if (!target)
      return {
        success: false,
        text: `No module "${node}". Add one first: kit_apply_ops [{"op":"addNode","node":{"id":"${node || 'box1'}","type":"kit.codebox"}}].`,
      };
    if (target.type !== 'kit.codebox')
      return { success: false, text: `"${node}" is a ${target.type}, not a codebox.` };
    if (typeof a.code !== 'string') return { success: false, text: 'code must be a string.' };
    if (!Array.isArray(a.inputs)) return { success: false, text: 'inputs must be an array.' };
    if (!Array.isArray(a.outputs)) return { success: false, text: 'outputs must be an array.' };
    const ports = (list: Record<string, unknown>[]): PortSpec[] =>
      list.map(p => ({ id: String(p?.id), type: p?.type === 'gate' ? 'gate' : 'signal' }));
    /** `was` on a port renames it: old id → new id. */
    const renamed = (list: Record<string, unknown>[]) =>
      Object.fromEntries(
        list
          .filter(p => typeof p?.was === 'string' && p.was !== p.id)
          .map(p => [p.was as string, String(p.id)]),
      );
    const intents: Intent[] = [
      {
        op: 'setCode',
        node,
        code: a.code,
        ports: { inputs: ports(a.inputs), outputs: ports(a.outputs) },
        renames: { inputs: renamed(a.inputs), outputs: renamed(a.outputs) },
      },
    ];
    let trial;
    try {
      trial = applyIntents(before, intents, this.deps.catalog);
    } catch (error) {
      if (error instanceof OpError)
        return {
          success: false,
          text: `Rejected: ${error.message}${error.hint ? ` ${error.hint}` : ''}`,
        };
      throw error;
    }
    const out = await this.landChecked(
      before,
      trial.doc,
      intents,
      `wrote codebox ${node}`,
      'the code',
      this.deps.verifyEdits,
      expiresAt,
    );
    // A port that is gone takes its cables with it: say which, so a silent patch has a reason.
    const dropped = droppedCables(before, trial.doc, node);
    if (!out.success || !dropped.length) return out;
    const cables = dropped.map(e => `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}`);
    return {
      ...out,
      text: `${out.text} Disconnected (their ${node} port is gone): ${cables.join(', ')}. To keep a port's cables, value and control when renaming it, give it was: its old id.`,
    };
  }

  /**
   * Check `doc` (the live patch with the edit tried on it): no new validation
   * errors, and it compiles. Then land the edit and say the warnings it adds; otherwise
   * report and land nothing.
   */
  private async landChecked(
    before: PatchDocument,
    doc: PatchDocument,
    intents: Intent[],
    step: string,
    what: string,
    checkSound = false,
    expiresAt = Infinity,
  ): Promise<ToolOutput> {
    const { catalog } = this.deps;
    const reject = (problem: string): ToolOutput => {
      this.steps.push(`${step} — not applied`);
      return {
        success: false,
        text: `${problem}\nNothing was applied (the live patch is unchanged). Fix it and send the whole edit again.`,
      };
    };
    // A later read cannot authorize an edit that is already waiting.
    const reads = this.reads.length;
    const expired = 'The editor ran out of time to check this edit.';
    const held = this.deps.scope?.(before, doc);
    if (held) {
      this.refused++;
      return reject(held);
    }
    const was = validate(before, catalog).issues,
      found = validate(doc, catalog).issues;
    const existing = new Set(was.filter(i => i.severity === 'error').map(issueKey));
    const problems = found.filter(i => i.severity === 'error' && !existing.has(issueKey(i)));
    const warned = new Set(was.map(warningKey));
    const warnings = found.filter(i => i.severity === 'warning' && !warned.has(warningKey(i)));
    if (problems.length)
      return reject(`It would not validate:\n${problems.slice(0, 12).map(formatIssue).join('\n')}`);
    const generated = generate(doc, catalog);
    const previous = generate(before, catalog);
    let report: string;
    if (!generated.source) {
      const blocking = generated.issues.filter(i => i.severity === 'error');
      const before_ = new Set(previous.issues.filter(i => i.severity === 'error').map(issueKey));
      const fresh = blocking.filter(i => !before_.has(issueKey(i)));
      if (fresh.length)
        return reject(`It would not compile:\n${fresh.map(formatIssue).join('\n')}`);
      report = blocking.length
        ? `The patch still has problems from before:\n${blocking.slice(0, 6).map(formatIssue).join('\n')}`
        : 'Nothing reaches Out yet, so it is silent.';
    } else if (generated.hash && generated.hash === previous.hash) {
      // Turning a knob changes the sound without recompiling the audio program.
      checkSound =
        checkSound &&
        Object.keys(generated.values).some(key => generated.values[key] !== previous.values[key]);
      report = checkSound ? 'Updated the sound without recompiling.' : 'The sound is unchanged.';
    } else {
      // Each agent has one compiler. It keeps only the newest waiting program,
      // so submit one check at a time. A failed check does not cancel the others.
      const check = async () => (Date.now() < expiresAt ? this.deps.compile(generated, doc) : null);
      this.lastCompile = this.lastCompile ? this.lastCompile.then(check, check) : check();
      const compiled = await this.lastCompile;
      if (!compiled) return reject(expired);
      if (!compiled.ok)
        return reject(
          `It would not compile: ${compiled.message}\n${compiled.issues.slice(0, 12).map(formatIssue).join('\n')}`,
        );
      report = `Compiled OK in ${(compiled.ms / 1000).toFixed(1)} s.`;
    }
    // The work, and who holds what, may have changed while it compiled: checked again on the work as it is now.
    const live = this.deps.read();
    const now = live === before ? doc : appliedTo(live, intents, catalog);
    const heldNow = now ? this.deps.scope?.(live, now) : null;
    if (heldNow) {
      this.refused++;
      return reject(heldNow);
    }
    if (Date.now() >= expiresAt) return reject(expired);
    const landed = this.deps.land(intents, step, key => this.readAt(key, reads), this.reread);
    if (!landed.ok) {
      this.steps.push(`${step} — not applied`);
      return {
        success: false,
        text: landed.conflict
          ? `Not applied: ${landed.message}`
          : `Not applied: ${landed.message} Call kit_get_patch to see the patch as it is now, then try again.`,
      };
    }
    const revision = this.deps.read().revision;
    if (revision === live.revision) {
      this.steps.push(`${step} — no change, not applied`);
      return { success: true, text: 'Nothing changed: the work already is like that.' };
    }
    this.landed++;
    if (screenChanged(before, doc, catalog)) this.screenEdited();
    if (checkSound) {
      // Section edits belong to the same instrument. The lead checks the combined sound.
      const lead = this.lead ?? this;
      lead.unheard = generated.source ? revision : undefined;
      lead.summary = null;
      if (!this.lead && this.needsListen)
        report += this.unseen
          ? ' Check with kit_look and kit_listen together before kit_finish.'
          : ' Check with kit_listen before kit_finish.';
    }
    this.steps.push(generated.source ? `${step} ✓` : step);
    const warn = warnings.length
      ? `\nWarnings it adds:\n${warnings.slice(0, 12).map(formatIssue).join('\n')}`
      : '';
    return { success: true, text: `Applied ${what}; it is live now. ${report}${warn}` };
  }

  // ---- looking ---------------------------------------------------------------------------
  private screenEdited() {
    this.unseen = true;
    this.screenTouched = true;
    if (this.deps.verifyEdits) {
      const lead = this.lead ?? this;
      lead.unseen = true;
      lead.summary = null;
    }
  }

  private async viewPicture(id: string): Promise<ToolOutput> {
    const doc = this.deps.read();
    const asset = assetsOf(doc.files)[id] ?? SHOWCASE_ASSETS[id];
    if (!asset || !asset.mime.startsWith('image/')) {
      const pictures = Object.values(assetsOf(doc.files))
        .filter(a => a.mime.startsWith('image/'))
        .map(a => a.id);
      return {
        success: false,
        text: `No picture "${id}". ${pictures.length ? `Pictures in this patch: ${pictures.join(', ')}.` : 'This patch has no pictures.'} Bundled ones: kit_ui_reference "pictures".`,
      };
    }
    const seen = (await this.deps.viewPicture?.(id)) ?? null;
    if (!seen)
      return { success: false, text: `The picture "${id}" could not be read in this browser.` };
    this.steps.push(`looked at the picture ${id}`);
    const palette = seen.palette.map(p => `${p.color} (${Math.round(p.share * 100)}%)`).join(', ');
    const where = PICTURE_DOC[id]
      ? ` ${PICTURE_DOC[id]}`
      : asset.source?.title
        ? ` (${asset.source.title})`
        : '';
    return {
      success: true,
      text: `Picture ${id}${where}: ${asset.width ?? seen.width}×${asset.height ?? seen.height}. Main colours: ${palette}.${this.deps.images ? ' The picture is attached.' : ''}`,
      imageDataUrl: this.deps.images ? pngDataUrl(seen.png) : undefined,
    };
  }

  private async look(deadline: number, finishing = false): Promise<ToolOutput> {
    const doc = this.deps.read();
    const picture = !finishing && this.deps.images;
    const seen = await this.deps.look(doc, picture);
    if (performance.now() >= deadline)
      return { success: false, text: 'The plugin check timed out.' };
    if (this.deps.verifyEdits && this.deps.read() !== doc)
      return {
        success: false,
        text: 'The patch changed during the check. Call kit_look on the latest design.',
      };
    const errors = seen.issues.filter(i => i.severity === 'error').length;
    this.steps.push(
      `looked at the screen (${seen.issues.length ? `${seen.issues.length} to fix` : 'fine'})`,
    );
    const head = `Looked at the plugin (${doc.panel.width}×${doc.panel.height}).${picture && seen.png ? ' The picture is attached.' : ''}`;
    const body = seen.issues.length
      ? `${seen.issues.length} thing${seen.issues.length === 1 ? '' : 's'} to fix${errors ? ` (${errors} serious)` : ''}:\n${seen.issues.map(i => `- ${formatPluginIssue(i)}`).join('\n')}`
      : 'The checks found nothing to fix (overlaps, edges, text that does not fit, contrast, labels, wiring, pictures, canvases).';
    if (finishing && seen.issues.length)
      return {
        success: false,
        text: `${body}\nReview the design with kit_look using {} before kit_finish. Fix issues caused by your edit and preserve intentional or unrelated work.`,
      };
    this.unseen = false;
    return {
      success: true,
      text: `${head}\n${body}`,
      imageDataUrl: picture && seen.png ? pngDataUrl(seen.png) : undefined,
    };
  }

  /** What the person sees, as they see it (with screen sharing), or the nearest thing den-kit can give. */
  private async lookSeen(
    deadline: number,
    view?: 'plugin' | 'patch' | 'window',
  ): Promise<ToolOutput> {
    const seen = await this.deps.seen?.(view);
    if (!seen) return this.look(deadline);
    if (seen.picture) {
      const p = seen.picture;
      const target = view ?? seen.looking;
      const label = target === 'patch' || target === 'plugin' ? TARGET_LABELS[target] : 'window';
      this.steps.push(`looked at what you see (${label})`);
      const from = p.source === 'shell' ? "den-kit's window" : 'their shared tab';
      return {
        success: true,
        text: `What the person sees now (${view ?? seen.looking}, ${p.width}×${p.height}, from ${from}). ${seen.text}${this.deps.images ? ' The picture is attached.' : ' Your model does not take pictures, so there is none.'}`,
        imageDataUrl: this.deps.images ? dataUrl(p.data, p.mime) : undefined,
      };
    }
    const why = seen.reason ?? 'The person has not shared their screen with you.';
    if ((view ?? seen.looking) === 'plugin') {
      const design = await this.look(deadline);
      return {
        ...design,
        text: `${why} ${seen.text}\nInstead, the plugin re-drawn at its design size (not their screen):\n${design.text}`,
      };
    }
    this.steps.push('could not see the screen');
    return {
      success: true,
      text: `${why} ${seen.text} There is no picture of ${view === 'window' ? 'the window' : 'the patch'}: read the patch with kit_get_patch.`,
    };
  }

  // ---- the pod: the screen project ---------------------------------------------------------
  /** The pod, or why the tools cannot use it. */
  private async pod(write = true): Promise<PodAccess | ToolOutput> {
    const held = write ? this.deps.project?.() : null;
    if (held) return { success: false, text: held };
    const pod = this.deps.pod;
    const instead =
      "Until then, build the screen from den-kit's controls, decorations and canvases.";
    if (!pod)
      return {
        success: false,
        text: `This den-kit has no pod, so the screen project cannot be used. ${instead}`,
      };
    const off = pod.unavailable();
    if (off)
      return {
        success: false,
        text: `The pod is not available: ${off.reason}${off.fix ? ` (Tell the person: ${off.fix})` : ''} ${instead}`,
      };
    try {
      await pod.ensure();
    } catch (error) {
      const status = pod.status();
      return {
        success: false,
        text: `The pod did not start: ${error instanceof Error ? error.message : String(error)} (state: ${status.state}; ${status.message}). If the project itself is broken (package.json, vite.config.ts), fix it and try again; otherwise ${instead.toLowerCase()}`,
      };
    }
    return pod;
  }

  /** Read the project back and keep what changed in the work (one step of this request): what reading back did, and a line for the model. */
  private async keepProject(pod: PodAccess, what: string): Promise<ReadBack & { line: string }> {
    let moved = false;
    const back = await pod.keepChanges(intents => {
      // Who holds the screen project may have changed while the command ran.
      const held = this.deps.project?.();
      if (held) return { ok: false, message: held };
      const revision = this.deps.read().revision;
      const landed = this.deps.land(intents, what, key => this.readAt(key), this.reread);
      moved = landed.ok && this.deps.read().revision !== revision;
      return landed;
    });
    const { changes, skipped, refused } = back;
    const paths = Object.keys(changes).sort();
    const lines: string[] = [];
    if (paths.length) {
      const list = paths.map(p => `${p} (${changes[p]})`);
      if (refused)
        lines.push(
          `The project changed (${list.slice(0, 10).join(', ')}) but could not be kept in the work: ${refused} The project has the work's version of them again. Reading a text file with kit_read_file counts as reading that file of the work; an asset counts as read once kit_get_plugin lists it.`,
        );
      else if (moved) {
        this.landed++;
        // A code part can change through dependencies or assets too. The lead
        // checks the combined screen even if a sub-agent edited only files.
        this.screenEdited();
        this.projectTouched = true;
        this.steps.push(
          `kept ${paths.length === 1 ? paths[0] : `${paths.length} files`} in the work ✓`,
        );
        lines.push(
          `Kept in the work: ${list.slice(0, 30).join(', ')}${list.length > 30 ? `, and ${list.length - 30} more` : ''}.`,
        );
      }
    }
    if (skipped.length) lines.push(`Not kept: ${skipped.slice(0, 10).join('; ')}.`);
    return { ...back, line: lines.join('\n') };
  }

  /** When this AI last read the part of the work a key names: a project text file when kit_read_file last showed it, the rest, assets too, when a read of the work last showed it whole; else at its request's start. */
  private readAt(key: ChangeKey, count = this.reads.length): number {
    if (this.isTextFile(key)) return this.filesSeen.get(fileOf(key)!) ?? this.started;
    for (let i = count - 1; i >= 0; i--)
      if (this.reads[i]!.covers(key)) return this.reads[i]!.revision;
    return this.started;
  }

  private isTextFile(key: ChangeKey): boolean {
    const file = fileOf(key);
    if (file === null) return false;
    // What the work holds there decides (an asset may have a text file's name); a file it does not hold is a text
    // file when its name is a text file's, as reading the project back makes it.
    const now = this.deps.read().files[file];
    return now ? isText(now) : isTextPath(file);
  }

  /** What the first page of kit_get_patch's listing shows of the patch as it is now: the modules and parts it has room for, and the lists it shows whole. */
  private firstPage() {
    const doc = this.deps.read();
    const { rows, paging } = this.patchListing(doc);
    const lists = pageOf(rows, undefined, paging)!.lists;
    const whole = (name: string) => lists[name]!.shown.length === lists[name]!.total;
    const ids = (name: string, all: Record<string, unknown>) => {
      const keys = Object.keys(all);
      return new Set(lists[name]!.shown.map(i => keys[i]!));
    };
    return {
      modules: ids('nodes', doc.nodes),
      parts: ids('parts', doc.parts),
      whole: { parts: whole('parts'), cables: whole('cables'), nodes: whole('nodes') },
    };
  }

  /**
   * The tool that shows the part of the work a key names, and how: a source too long for the listing, a module's
   * place in the patch, and what the listing's first page (`first`) has no room for are read alone.
   */
  private toolFor(key: ChangeKey, first: () => ReturnType<LlmWorkspace['firstPage']>): string {
    if (this.isTextFile(key)) return 'kit_read_file';
    const doc = this.deps.read();
    const head = key.split('/')[0]!;
    const field = fieldOf(key);
    // A decoration or a control's place and look: read alone, which always shows it whole.
    if (head.startsWith('element:')) {
      const id = head.slice('element:'.length);
      return doc.ui.elements[id] ? `kit_get_plugin {"element":"${id}"}` : 'kit_get_plugin';
    }
    if (head.startsWith('node:') && ['panel', 'style'].includes(field))
      return `kit_get_plugin {"element":"${head.slice('node:'.length)}"}`;
    if (key === 'ui/look' && (doc.ui.look.css ?? '').length > CSS_SHOWN)
      return 'kit_get_plugin {"look":true}';
    if (key.startsWith('file:') || key.startsWith('ui/') || key === 'doc/theme')
      return 'kit_get_plugin';
    const alone = (id: string) => `kit_get_patch {"node":"${id}"}`;
    if (head.startsWith('node:')) {
      const id = head.slice('node:'.length);
      if (field === 'pos' || (field === 'code' && (doc.nodes[id]?.code?.length ?? 0) > CODE_SHOWN))
        return alone(id);
      if (/^(in|out):/.test(field)) return first().whole.cables ? 'kit_get_patch' : alone(id);
      // A module that is gone is read from the list of modules shown whole, or by asking for it alone.
      return (doc.nodes[id] ? first().modules.has(id) : first().whole.nodes)
        ? 'kit_get_patch'
        : alone(id);
    }
    if (head.startsWith('part:')) {
      const id = head.slice('part:'.length);
      return (doc.parts[id] ? first().parts.has(id) : first().whole.parts)
        ? 'kit_get_patch'
        : alone(id);
    }
    if (head.startsWith('edge:')) {
      // A cable the first page has no room for shows with the module it leaves; one that is gone, once every page of cables is read.
      const edge = doc.edges[head.slice('edge:'.length)];
      return first().whole.cables || !edge ? 'kit_get_patch' : alone(edge.from.node);
    }
    return 'kit_get_patch';
  }

  /** How to read again what changed after this AI last read it, tool by tool. */
  private readonly reread = (keys: ChangeKey[]): string => {
    let page: ReturnType<LlmWorkspace['firstPage']> | undefined;
    const first = () => (page ??= this.firstPage());
    const by = new Map<string, string[]>();
    for (const key of keys) {
      const tool = this.toolFor(key, first);
      by.set(tool, [...(by.get(tool) ?? []), describeKey(key)]);
    }
    const tools = [...by].map(([tool, what]) => `${tool} (${what.join(', ')})`);
    return `Read ${keys.length === 1 ? 'it' : 'them'} again with ${tools.join(' and ')}, then decide what to do.`;
  };

  /** What the code parts on the plugin say now (errors first), after giving them a moment to reload. */
  private async partNews(pod: PodAccess, waitMs: number): Promise<string> {
    const shown = Object.values(this.deps.read().ui.elements).filter(e => e.kind === 'code');
    if (!shown.length) return '';
    if (waitMs) await new Promise(r => setTimeout(r, waitMs));
    const reports = pod.parts();
    const lines = shown.map(el => {
      const r = reports[el.id];
      if (!r) return `${el.id} (part "${el.kind === 'code' ? el.part : ''}"): not loaded yet`;
      const logs = r.logs.filter(l => /^(error|warn)/.test(l)).slice(-3);
      return `${el.id} (part "${r.part}"): ${r.state}${r.error ? ` — ${r.error}` : ''}${logs.length && !r.error ? ` · ${logs.join(' · ')}` : ''}`;
    });
    return `Code parts on the plugin: ${lines.join('; ')}.`;
  }

  private async bash(command: string, timeoutS?: number): Promise<ToolOutput> {
    if (!command.trim())
      return { success: false, text: "Give a command (bash, run in the screen project's folder)." };
    const pod = await this.pod();
    if (!('bash' in pod)) return pod;
    const seconds = Math.min(600, Math.max(1, timeoutS ?? 120));
    const r = await pod.bash(command, seconds * 1000);
    this.steps.push(
      `ran \`${command.length > 48 ? `${command.slice(0, 47)}…` : command}\`${r.exitCode === 0 ? '' : ` (exit ${r.exitCode ?? 'none'})`}`,
    );
    const kept = await this.keepProject(pod, `ran ${command.slice(0, 40)}`);
    const news = await this.partNews(pod, kept.line.startsWith('Kept') ? 1500 : 0);
    const status = r.timedOut
      ? `stopped after ${seconds} s (give timeout_s for longer commands, up to 600)`
      : r.exitCode === null
        ? 'ended without an exit status'
        : `exit ${r.exitCode}`;
    const project = pod.status();
    return {
      // It ran either way (its status says how); it fails when the work refused what it changed.
      success: !kept.refused,
      text: [
        `$ ${command}`,
        clipEnd(r.output) || '(no output)',
        `[${status} · ${(r.ms / 1000).toFixed(1)} s]`,
        kept.line,
        news,
        project.state === 'ready' ? '' : `Code tools: ${project.state} — ${project.message}`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  private async readFile(path: unknown, from?: number, to?: number): Promise<ToolOutput> {
    const pod = await this.pod(false);
    if (!('bash' in pod)) return pod;
    const p = projectPath(path, pod.projectDir());
    if (!p.ok) return { success: false, text: p.message };
    const text = await pod.readFile(p.path);
    if (text === null) {
      // That the work has no such file is what there is to read (the person may have deleted it).
      const live = this.deps.read();
      if (!(p.path in live.files)) this.filesSeen.set(p.path, live.revision);
      return {
        success: false,
        text: `There is no file ${p.path} in the project. (kit_bash "git ls-files" lists them.)`,
      };
    }
    const lines = text.split('\n');
    const a = Math.max(1, Math.floor(from ?? 1)),
      b = Math.min(lines.length, Math.floor(to ?? lines.length));
    const shown = lines.slice(a - 1, b).join('\n');
    const cut = shown.length > MAX_FILE_SHOWN;
    // The last line shown whole.
    const last = cut ? a + shown.slice(0, MAX_FILE_SHOWN).split('\n').length - 2 : b;
    // The file counts as read once every line of it, as the work has it, was shown whole.
    const live = this.deps.read();
    if (textFiles(live.files)[p.path] === text) {
      let seen = this.fileLines.get(p.path);
      if (seen?.text !== text) this.fileLines.set(p.path, (seen = { text, shown: new Set() }));
      for (let line = a; line <= last; line++) seen.shown.add(line);
      if (seen.shown.size >= lines.length) this.filesSeen.set(p.path, live.revision);
    }
    const head = `${p.path} (${lines.length} lines${a > 1 || b < lines.length ? `; lines ${a}–${b}` : ''})`;
    if (cut) {
      // A line longer than the limit by itself is never shown whole.
      const how =
        lines[last]!.length > MAX_FILE_SHOWN
          ? `line ${last + 1} alone is longer than ${MAX_FILE_SHOWN} characters, so only its start can be shown and this file cannot count as read; read the lines after it with from_line`
          : 'read it in parts with from_line and to_line';
      return {
        success: true,
        text: `${head}, too long to show at once: ${how}.\n${shown.slice(0, MAX_FILE_SHOWN)}`,
      };
    }
    return { success: true, text: `${head}:\n${shown}` };
  }

  private async writeFile(path: unknown, content: unknown): Promise<ToolOutput> {
    const pod = await this.pod();
    if (!('bash' in pod)) return pod;
    const p = projectPath(path, pod.projectDir());
    if (!p.ok) return { success: false, text: p.message };
    if (typeof content !== 'string')
      return { success: false, text: 'content is the whole text of the file.' };
    if (p.path === 'src/kit/controls.ts')
      return {
        success: false,
        text: "src/kit/controls.ts is made by den-kit from the patch (the controls and their ranges); change the patch's controls instead.",
      };
    await pod.writeFile(p.path, content);
    const kept = await this.keepProject(pod, `wrote ${p.path}`);
    const news = await this.partNews(pod, p.path.startsWith('src/') ? 1500 : 0);
    // It fails when the work refused the file or left it out; one the work already has as written is fine.
    const done =
      p.path in kept.changes ? !kept.refused : !kept.skipped.some(s => s.startsWith(`${p.path} (`));
    return {
      success: done,
      text: [
        `Wrote ${p.path} (${content.split('\n').length} lines).`,
        kept.line,
        news,
        'Check it with kit_bash "npm run check" (TypeScript) and "npm run lint"; see it with kit_look.',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  // ---- listening ---------------------------------------------------------------------
  /** The audio the sound's samplers and codeboxes read, by path, decoded at the listening rate (null: its contents are not here, or it is not audio). */
  private async soundAudio(
    doc: PatchDocument,
    generated: Generated,
  ): Promise<Map<string, Decoded | null>> {
    const files = assetsOf(doc.files);
    const decode = this.deps.decodeAudio ?? decodeAudio;
    const audio = new Map<string, Decoded | null>();
    for (const { slot, path } of currentAssets(doc, this.deps.catalog, generated)) {
      if (!path || slot.kind === 'bytes' || audio.has(path)) continue;
      const asset = files[path];
      const bytes = asset && this.deps.readAsset ? await this.deps.readAsset(asset) : null;
      audio.set(path, bytes ? await decode(bytes, LISTEN_RATE) : null);
    }
    return audio;
  }
  /**
   * What loads the sound's assets as it starts, as the editor's sound gets them: a sound in chunks, its two channels
   * chunk for chunk with each pair in one quantum (their first chunks start the sound together), as many to a quantum
   * as the editor has on their way at once; and the assets that cannot be loaded.
   */
  private async assetMessages(
    doc: PatchDocument,
    generated: Generated,
    audio: Map<string, Decoded | null>,
  ): Promise<{ messages: RenderRequest['messages']; missing: string[] }> {
    const files = assetsOf(doc.files);
    const messages: RenderRequest['messages'] = [];
    const missing = new Set<string>();
    const sounds: Array<
      Array<{ event: string; path: string; chunks: ReturnType<typeof audioChunks> }>
    > = [];
    for (const { slot, path } of currentAssets(doc, this.deps.catalog, generated)) {
      if (!path) continue;
      if (slot.kind === 'bytes') {
        const asset = files[path];
        const bytes = asset && this.deps.readAsset ? await this.deps.readAsset(asset) : null;
        if (!bytes) missing.add(path);
        else messages.push({ name: slot.event, atQuantum: 0, payload: bytesPayload(bytes) });
        continue;
      }
      const decoded = audio.get(path) ?? null;
      if (!decoded) {
        missing.add(path);
        continue;
      }
      const stream = {
        event: slot.event,
        path,
        chunks: audioChunks(decoded, slot.kind, slot.capacity ?? MIN_ASSET_FRAMES),
      };
      // A right channel goes with the left one just before it, of the same sound.
      const last = sounds.at(-1);
      if (slot.kind === 'right' && last?.length === 1 && last[0]!.path === path) last.push(stream);
      else sounds.push([stream]);
    }
    let quantum = 0,
      inQuantum = 0;
    for (let k = 0; sounds.some(sound => sound.some(s => k < s.chunks.length)); k++)
      for (const sound of sounds) {
        const now = sound.filter(s => k < s.chunks.length);
        if (!now.length) continue;
        if (inQuantum + now.length > ASSET_CHUNKS_IN_FLIGHT) {
          quantum++;
          inQuantum = 0;
        }
        inQuantum += now.length;
        for (const s of now)
          messages.push({ name: s.event, atQuantum: quantum, payload: s.chunks[k]! });
      }
    return { messages, missing: [...missing] };
  }
  private async listen(deadline: number, phrase?: string, seconds?: number): Promise<ToolOutput> {
    const { catalog } = this.deps;
    const doc = this.deps.read();
    const unheard = this.unheard;
    const first = generate(doc, catalog);
    if (!first.source)
      return {
        success: false,
        text: 'There is nothing to play: the patch does not compile or nothing reaches Out. Fix that first (kit_get_patch shows the problems).',
      };
    // Each slot holds as much of its sound as the editor's sound would: how much is known once the sound is decoded.
    const audio = await this.soundAudio(doc, first);
    const generated = generate(doc, catalog, {
      assetFrames: (_, path) => audio.get(path)?.length,
    });
    const effect = generated.audioIn;
    let request: Omit<RenderRequest, 'id' | 'kind' | 'messages'>;
    const base = {
      source: generated.source,
      ...compileInputs(doc, generated),
      params: { ...generated.values },
      image: this.deps.images,
    };
    if (effect) {
      const input: TestSignal = phrase === 'drums' || phrase === 'noise' ? phrase : 'chords';
      request = {
        ...base,
        seconds: Math.min(8, seconds ?? 4),
        events: [],
        notes: { onSamples: [], offSamples: [] },
        input,
      };
    } else {
      const chosen: Phrase =
        phrase === 'chord' || phrase === 'chords'
          ? PHRASES.pad
          : phrase === 'hits' || phrase === 'drums'
            ? PHRASES.percussion
            : phrase === 'bass'
              ? PHRASES.bass
              : generated.voices &&
                  doc.nodes[
                    Object.keys(doc.nodes).find(id => doc.nodes[id]!.type === 'kit.voiceIn') ?? ''
                  ]?.config.mode === 'poly'
                ? PHRASES.pad
                : PHRASES.bass;
      const length = (chosen.quanta * 128) / 48000 + 1;
      const s = Math.min(8, seconds ?? length);
      const events = listenPhraseEvents(chosen, s);
      request = {
        ...base,
        seconds: s,
        events,
        notes: {
          onSamples: events
            .filter(e => (e.payload as { type: string }).type === 'noteOn')
            .map(e => e.atSample),
          offSamples: events
            .filter(e => (e.payload as { type: string }).type === 'noteOff')
            .map(e => e.atSample),
        },
      };
    }
    const assets = await this.assetMessages(doc, generated, audio);
    const rendered = await this.deps.render({ ...request, messages: assets.messages });
    if (performance.now() >= deadline)
      return { success: false, text: 'The sound check timed out.' };
    // Manual edits can change the sound without advancing the AI's pending revision.
    if (unheard !== undefined && this.unheard === unheard) {
      const live = this.deps.read();
      if (live !== doc && !sameSound(doc, live, first, catalog))
        return {
          success: false,
          text: 'The sound changed during playback. Listen to the latest patch with kit_listen.',
        };
    }
    if (this.unheard === unheard) this.unheard = undefined;
    this.steps.push(
      `listened (${rendered.report.silent ? 'silent' : `${rendered.report.peakDb} dB peak`})`,
    );
    const { summary, ...metrics } = rendered.report;
    const missing = assets.missing.length
      ? `\nNot loaded (their contents are not here, or they are not audio), so silent: ${assets.missing.join(', ')}.`
      : '';
    return {
      success: true,
      text: `${summary}${missing}\n${JSON.stringify(metrics)}`,
      imageDataUrl: rendered.png ? pngDataUrl(rendered.png) : undefined,
    };
  }
}

function sameSound(doc: PatchDocument, live: PatchDocument, original: Generated, catalog: Catalog) {
  // The generator includes the title in a comment in the hashed source.
  const latest = generate({ ...live, name: doc.name }, catalog);
  if (latest.hash !== original.hash) return false;
  if (Object.keys(original.values).some(key => original.values[key] !== latest.values[key]))
    return false;
  const slots = currentAssets(live, catalog, latest);
  return currentAssets(doc, catalog, original).every(
    ({ path }, i) => slots[i]?.path === path && live.files[path] === doc.files[path],
  );
}

/** The listening render's sample rate (src/sound/compile/compiler.worker.ts). */
const LISTEN_RATE = 48000;
/** The most of a project file one kit_read_file shows. */
const MAX_FILE_SHOWN = 60000;

/** `doc` with the intents applied; null when they no longer apply (landing them then says why). */
function appliedTo(doc: PatchDocument, intents: Intent[], catalog: Catalog): PatchDocument | null {
  try {
    return applyIntents(doc, intents, catalog).doc;
  } catch (error) {
    if (error instanceof OpError) return null;
    throw error;
  }
}

/** "+ LFO, cable lfo2 → cut1.octaves, filter1.resonance = 2" */
export function describeOps(ops: Intent[], created: string[]): string {
  let k = 0;
  const parts = ops.slice(0, 6).map(o => {
    switch (o.op) {
      case 'addNode':
        return `+ ${o.node.id ?? created[k++] ?? o.node.type}`;
      case 'removeNode':
        return `− ${o.id}`;
      case 'connect':
        return `${o.from.node} → ${o.to.node}.${o.to.port}`;
      case 'disconnect':
      case 'disconnectInput':
        return 'unplug';
      case 'setValue':
        return `${o.node}.${o.port} = ${typeof o.value === 'number' ? +o.value.toFixed(3) : o.value}`;
      case 'setConfig':
        return `${o.node} ${o.key} = ${o.value ?? 'unset'}`;
      case 'setCode':
        return `code ${o.node}`;
      case 'makePart':
        return `part ${o.name ?? o.id ?? ''}`.trim();
      case 'unpackPart':
        return `unpack ${o.node}`;
      case 'detachPart':
        return `own copy of ${o.node}`;
      case 'addParam':
        return `◆ ${o.node}.${o.port}`;
      case 'removeParam':
        return `− ◆ ${o.id}`;
      case 'updatePart':
        return `part ${o.name ?? o.part}`;
      case 'importPart':
        return `+ ${(o.bundle as { part?: { name?: string } })?.part?.name ?? 'part'}${o.from ? ' from My parts' : ''}`;
      case 'replacePart':
        return `update ${o.part}`;
      case 'setCount':
        return `${o.node} ×${o.count}`;
      case 'setGlide':
        return `${o.node}.${o.port} glide ${o.glide ? 'on' : 'off'}`;
      case 'setSpread':
        return `${o.node}.${o.port} ${o.spread ? `spread ${o.spread.kind}` : 'same in every copy'}`;
      default:
        return describeUiOp(o) ?? o.op;
    }
  });
  return parts.join(', ') + (ops.length > 6 ? ` … (+${ops.length - 6})` : '');
}
