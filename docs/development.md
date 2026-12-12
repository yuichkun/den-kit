# Development

## Run from source

Use **Node.js 24.11 or a later 24 release**, the [Vite+](https://viteplus.dev/guide/)
command `vp`, and a **BrowserPod API key** for
the required workspace. Dependencies are installed from npm; you do not need a
separate checkout or build of den. Use `vp` instead of npm, pnpm, yarn and npx in this
repository: `vp install`, `vp run <script>`, `vp exec <tool>`. CI installs with `npm ci`
only to get `vp` itself.

```sh
git clone https://github.com/yuichkun/den-kit.git
cd den-kit
vp install --frozen-lockfile
```

For source development, create a key in the
[BrowserPod console](https://console.browserpod.io/) and put it in `.env`:

```dotenv
BROWSERPOD_API_KEY=your_browserpod_key
```

Check the environment and start the editor:

```sh
vp run doctor
vp run dev
```

Open [http://127.0.0.1:5180/](http://127.0.0.1:5180/).
[Using den-kit](usage.md) covers the supported browser and the basic workflow.

The development host keeps works in the browser's storage, and starts the project tools,
which use BrowserPod, when configured. For manual patch editing without project tools, run
`BROWSERPOD_API_KEY= vp run dev` in a fresh browser profile.

Development settings in a local `.env` file:

| Variable          | Purpose                                                 |
| ----------------- | ------------------------------------------------------- |
| `KIT_PORT`        | Editor port; defaults to `5180`.                        |
| `KIT_BRIDGE_PORT` | Local local bridge port; defaults to `5181`.            |
| `KIT_HOST_AUDIO`  | A module whose audio the sound runs inside (see below). |

`KIT_HOST_AUDIO` names a module whose default export is a `HostAudio`
(`src/host/index.ts`): the development host then runs den-kit's sound inside that
module's audio, as a host such as a DAW does. The module runs before the page's load
event. The development server bundles it once, with what it imports; restart
`vp run dev` after you change it.

### Project workspace

Code parts and the Project workspace use
[BrowserPod](https://browserpod.io/), which runs a Linux environment in the
browser. Source development uses the key configured above.

The Project tab shows startup progress and provides a terminal, source editor,
and checks. First startup includes package installation and requires network
access.

Code parts load from each work's own address on the local bridge's port
(`http://<work id>.localhost:5181`), and show only while the project runs; the
header of `dev/sandbox.ts` says why.

Keep `.env` and credentials out of version control. The development server
passes the BrowserPod key to the local page; a regular `vp run build` excludes
it from the web renderer.

## AI configuration

The development host reads `KIT_AI_ROUTE` and `KIT_AI_API_KEY` when it starts.
Set the route to `openai` or `anthropic` for an API key, or `ollama` for a model
served at `127.0.0.1:11434`. Only the host reads the key. Settings shows the selected
route's models. Desktop connection management, including browser sign-in, belongs to the
app. The development host keeps conversations, model choices and its logs under
`~/.den-kit/development/`, outside the files served by Vite.

## Build the macOS app

On macOS, install dependencies and set `BROWSERPOD_API_KEY` in `.env` or the
build environment, then run:

```sh
vp run desktop:package
```

The bundle is written to `release/mac-arm64/den-kit.app` on Apple silicon or
`release/mac/den-kit.app` on Intel Macs. The bundle includes the renderer and runs
without a development server.

`vp run desktop:run` opens it with your own den-kit data, in
`~/Library/Application Support/den-kit/`, and waits until you quit the app. It opens
the bundle that is already built, so it can open an old one after you change code;
`vp run desktop:try` builds the bundle first and then opens it. To try a
build as a fresh installation instead, give the app a data folder and a free port of
its own, as `vp run desktop:check` does:

```sh
KIT_DESKTOP_USER_DATA="$(mktemp -d)" KIT_DESKTOP_CHECK_PORT=5299 release/mac-arm64/den-kit.app/Contents/MacOS/den-kit
```

The app then keeps everything in that folder, and neither offers to move itself into
Applications nor looks for updates. AI agents try the app only this way: they never
open, change or delete a person's own den-kit data, and never replace an installed
den-kit.

The build bundles the BrowserPod key, and it can be extracted from the app. Builders
must supply a key they are authorized to distribute.

The local packaging command creates an **unsigned, unnotarized** app for your
Mac's architecture. The packaging scripts build macOS apps only. Signed releases follow
[RELEASE.md](../RELEASE.md).
`vp run desktop:icons` renders the app icon from the logo again.

### Reset the app's data

To start your own den-kit over, quit it and run `vp run desktop:clean`.
This permanently deletes `~/Library/Application Support/den-kit/`, including
the autosaved work, imported assets, project
disks and installed dependencies, settings, and caches. Export any work you want
to keep first. The command refuses to delete data while den-kit is running.
Use `vp run desktop:clean --dry-run` to print the target without deleting it.
The app bundle, exported files, and repository `.env` are preserved.

## Storybook

[Storybook](https://storybook.js.org/docs) shows the plugin's ready-made controls
(`src/screen/widgets`) on their own, in each skin and each base theme, and tries
den-kit's control behaviors on them. It also shows the main parts of den-kit's own
screens (`src/editor`) in each of den-kit's themes:

```sh
vp run storybook
```

Open [http://localhost:6006/](http://localhost:6006/) and pick the base theme (Theme)
or den-kit's theme (den-kit theme) in the toolbar. Storybook's own test runner (**Run
tests** in the sidebar, and the agent tools' `test run`) tries the stories in graphite
and Tile Light. `vp run test:stories` runs every story in Chromium, a control's once in
each base theme and those of den-kit's screens once in each of den-kit's themes: its
`play` function and an accessibility check, which fails the test on any problem it
finds. `vp run storybook:build` builds a static Storybook
into `dist/storybook/`, with the `preview-stats.json` that Chromatic reads to find the
stories a change affects.

[Chromatic](https://www.chromatic.com/docs/)
([.github/workflows/chromatic.yml](../.github/workflows/chromatic.yml)) takes a snapshot
of each control's story in each base theme and of each story of den-kit's screens in
each of den-kit's themes, and compares it with the last accepted one. It tests `main`
after every merge, taking new snapshots only of the stories that depend on changed files
(TurboSnap), accepts what changed as `main`'s new baselines, and comments on the merged
pull request when snapshots changed. It tests a pull request only while the pull
request has the `chromatic` label: every push then takes all the snapshots again, and
the UI Tests check stays pending until the changes are accepted in Chromatic. Without
the label, the workflow passes the UI Tests check without taking snapshots. The
workflow needs the `CHROMATIC_PROJECT_TOKEN` secret.

A control's stories are in `<control>.stories.ts` beside it. A part of den-kit's screens
has its stories in `<Component>.stories.ts` beside it, tagged `editor`, and
[story-frame.ts](../src/editor/story-frame.ts) gives them a work that makes no sound. A
story file imports what it shows (the control's class, the component) with a plain
`import`, not `import type`: Storybook finds the stories of a changed file through the
imports of story files.

Storybook's tools for AI agents run from the command line. Its help writes
`npx storybook`; use `vp exec storybook`:

```sh
vp exec storybook skills stories
vp exec storybook tools --help
```

`stories preview` and `review create` need a running Storybook; the other tools run
without one. `review create` gathers the stories a change affects on a review page
of the running Storybook. While Storybook runs, it also serves the story tools as an
MCP server at `http://localhost:6006/mcp`.

## Checks and tests

```sh
vp check
vp run typecheck
vp run build
vp exec playwright install chromium
vp run test
vp run test:stories
```

`vp check` checks formatting and lint; `vp check --fix` fixes what it can.
`vp run typecheck` checks types with vue-tsc, and `vp run build` runs it first.
`vp run build` also builds the player, the page of a playable build, into
`dist/player/`: exported work files carry it, also from `vp run dev`, and the
integration and e2e tests need the build.
Run suites separately with `vp run test:unit`, `vp run test:integration`, and
`vp run test:e2e`. Unit tests (`test/unit`, a folder per module) cover a module's own
logic, integration tests run modules together in Node (compiling blocks, the local bridge,
the pod, the desktop app's server), and e2e tests drive the editor in Chromium. Run one
file with `vp test run <file>`, or `node --test <file>` for an e2e file. `vp run test:stories` runs the stories
([Storybook](#storybook)). `vp run test:desktop` checks the works' sandbox in Electron
(what a code part can reach, its frame, WebRTC, DNS prefetching and devices); CI
runs it on macOS. Browser tests need Chromium; `CHROMIUM_PATH` can select an
existing installation. Automated regression tests use a local pod substitute. Pod tests execute local commands
and may download npm dependencies.

After building the macOS bundle, `vp run desktop:check` verifies it with an
isolated profile. Its optional `--real` project checks use BrowserPod resources.

### Record a desktop AI timing comparison

Use the Node version in `.node-version` and the normal desktop build configuration, including the operator's BrowserPod setting. On each timing branch, run `vp install --frozen-lockfile` and `vp run desktop:timing`. The command rebuilds the desktop app, launches it from staging with a dedicated local profile and prints the recording folder. On macOS it is `~/Library/Application Support/den-kit-timing/logs/ai-timing/`. Each launch creates a separate branch-labelled JSONL file. Its header identifies the source base and checkout commit. Quit the app before switching branches. The default local port is 5299. An explicit `KIT_DESKTOP_USER_DATA` changes the profile and recording folder together.

Start the video before submitting. In a fresh work and conversation, select Patch or Plugin, type `create a delay plugin` and press Enter. Use the same starter, connection, model and settings in both builds. Time zero is submission. Mark when you first see progress, text, a new node or control and completion. Record Patch and Plugin separately. Keep the first run identifiable.

Each row has a local request number and milliseconds from submission. `submit.at` is UTC for aligning the recording. `host.received` and `runtime.first` bracket the wait for the first event (which may be bookkeeping). Tool calls and results share a call number. `runtime.afterTool` measures the time from the latest result in that agent's lane to its next tool call, answer event or completion. A retry is recorded separately. The file contains no prompts, replies, tool arguments, project contents or credentials. Share only the timing JSONL if sharing a log.

The summary separates the first visible request row, first meaningful progress, first answer text or edit label, first new node/control in the current view, total time, tool calls and failures, reported runtime retries and time per tool. `toolOccupiedMs` counts overlapping tool intervals once. `outsideToolsMs` includes preparation, transport, runtime and provider waits. Validation and compilation run inside edits. `totalMs` ends when the controller completes the request. `completionFrameMs` marks the first observed frame showing its final status and can be slightly later. A frame marker is an on-screen DOM element at a browser paint opportunity. The video shows when its pixels actually became visible. An unobserved milestone is null. A request interrupted by quitting can have only partial rows.

For a matched run, open Settings in each build. Select the same connection, an explicit model offered in both lists and the same explicit Reasoning effort (for example Medium). Choose Standard wherever Speed is shown. Save and start a fresh conversation. Compare `modelKey` and `effort` on the first `model.send` in both files. The key is a fingerprint of the model ID requested by the client. Default values or different keys leave the comparison uncontrolled.

A finished plugin design inspection records its duration as `plugin.check` during a normal look or `finish.check` during completion. These times are already included in tool time. The result of the enclosing tool shows whether the call succeeded. A view of the patch alone does not inspect the plugin design.

Schema 5 records model timings per request and round, including tool outcomes. Read the source timestamp `ms` relative to submission. Native trace batches can append rows after the summary. Let the turn finish and quit normally.

| Event                    | Milestone                                                                                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model.send`             | Start of the transport attempt. A retry gets a new round.                                                                                                                                                                                        |
| `model.firstResponse`    | First observable provider response. On HTTP, both hosts record response headers. On the native WebSocket path, the first identifiable output item is an upper bound for the first server frame. The `boundary` field records which was observed. |
| `model.firstStreamEvent` | First parsed provider event in the desktop runtime, or first event delivered to the native consumer (which can include connection metadata).                                                                                                     |
| `model.firstOutput`      | First streamed output item observed by the runtime. Reasoning or a tool instruction can precede visible text.                                                                                                                                    |
| `model.toolReady`        | A complete function-call instruction, including its arguments, is available to the runtime. Each instruction has its own ordinal. Only the timing and tool category are saved.                                                                   |

Match `model.toolReady` with `model.toolOutcome` by request, round and instruction. The outcome distinguishes invalid arguments, a host refusal, an editor refusal and a successful editor call. Editor success includes reads. Use `edit.applied` for an actual change. Interrupted streams or ambiguous call IDs may leave an instruction without a result.

For a `host_rejected` edit, `refusal.index` identifies the first failed operation (one-based) and `refusal.count` gives the batch size. `refusal.rule` identifies the operation, field and check. For example, `addElement.element.extra_field` with `extraField` set to `style` means a decoration included a style property. Unrecognized field names become `other`. Values and raw error messages stay out of the log. The summary counts observed host refusals in `hostRejected` separately from editor `toolFailures`.

For each `kit_apply_ops` call that reaches the editor, `tool.call.opCount` gives the number of operations before controls and other shorthands expand. Match `tool.result` by `request` and `call`. A failed edit records `refusal.stage`, `refusal.count` and the first available error `code`. During expansion or trial application, `refusal.index` (one-based) and `refusal.op` identify the original operation when known. Whole-batch failures such as compilation or a conflict have no operation index. Unknown names and codes are recorded as `other`. The log excludes error messages, hints, argument values and call IDs.

The first `frame.node` and `frame.control` measure newly created items in view, including items revealed by switching between Patch and Plugin. They approximate when the browser can show the item. Use the video to confirm the first visible frame.

Use `model.firstOutput.ms - model.send.ms` for a common output milestone across transports. Compare `model.toolReady` with the corresponding later `tool.call` and `tool.result` to locate time consumed by the editor. A text-only round has no tool instruction. Failed or interrupted requests can have partial timings. Video and the existing frame markers still measure what appeared on screen.
