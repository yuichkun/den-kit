# Architecture

den-kit is a web app in Vue and TypeScript that turns patches of den blocks into audio with
unworklet. It runs in a host, which provides what changes from one host to another. The
rules this structure follows are in [principles.md](principles.md).

## Terms

| Term               | Meaning                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work               | One instrument or effect: a patch that makes the sound and a plugin screen that plays it.                                                                                                   |
| Patch              | den blocks and den-kit's own nodes connected by cables.                                                                                                                                     |
| Parameter          | A value the patch exposes, with a name, a default and a current value, and for knobs and sliders a range and a unit. The sound plays with it, and controls and code parts read and move it. |
| Codebox            | A block of DSP written in code inside the patch.                                                                                                                                            |
| Plugin screen      | The screen that plays a work, drawn in the work's own look: its colors, fonts, shapes and pictures.                                                                                         |
| Ready-made control | A control den-kit provides: a knob, slider, button or switch, XY pad, keyboard, scope or meter.                                                                                             |
| Base theme         | One of the looks a work's plugin screen starts from (`src/work/themes.ts`); the work's own look overrides it.                                                                               |
| Skin               | One way a ready-made control can be drawn; each kind of control has several.                                                                                                                |
| Design system      | The look of den-kit's own screens ([design-system.md](design-system.md)), and the base themes a work's look starts from.                                                                    |
| Behaviors          | How a control responds to input and which values and events it sends, without any look.                                                                                                     |
| Code part          | Part of the plugin screen, or all of it, written as web code in the work's files.                                                                                                           |
| Kit                | The code in a work's project (`src/kit/`) that a code part imports to talk to den-kit.                                                                                                      |
| Workspace          | Where the work's files run as a web project, with packages, builds, a dev server and commands.                                                                                              |
| Operation          | One typed change to a work.                                                                                                                                                                 |
| Playable build     | Static files that play a work without the editor or a workspace.                                                                                                                            |
| Host               | The app or environment den-kit runs in.                                                                                                                                                     |
| Agent runtime      | The outside software that runs the AI's conversation, tool calls and sub-agents.                                                                                                            |

## Modules

An arrow means "imports".

```mermaid
flowchart TD
  editor["editor: editing entry, den-kit's own screens"]
  player["player: entry that plays a playable build"]
  ai["ai: requests, context, tools, scopes"]
  screen["screen: the plugin screen and its checks"]
  sound["sound: compiling and playing the patch"]
  workspace["workspace: runs the work's files as a web project"]
  behaviors["behaviors: how controls respond to input"]
  work["work: document, files, parameters, operations, history"]
  host["host: what a host provides"]
  desktop["desktop app"]
  dev["development host"]
  editor --> ai & screen & sound & workspace & work & host
  player --> screen & sound & work
  ai --> screen & sound & workspace & work & host
  screen --> behaviors & work
  sound --> work
  workspace --> work & host
  desktop -. implements .-> host
  dev -. implements .-> host
```

`editor` opens a work from the host's storage and starts `sound`, `screen` and `workspace`, and
`ai` when the host provides it. `player` opens a playable build and starts only
`sound` and `screen`. The entry gives `screen` the host's sandbox and the place code parts
come from, and `editor` saves the record to the host's storage after each change. `work`
imports no other module, and `screen` and `sound` do not import `editor`, so `player` runs
them outside den-kit. No module refers to the desktop app or any other host: they use `host`
([principle 4](principles.md#4-host-and-os-differences-sit-behind-interfaces)). Code in a
work imports none of these modules: a code part imports the kit, which includes `behaviors`,
and any npm package; a codebox uses the unworklet core API and the asset API; a canvas's
drawing code gets only the frame its worker passes in (`src/screen/canvas.worker.ts`). The desktop app (`desktop/`) and the development
host that `vp run dev` serves (`dev/`) implement `host`; both run the local AI bridge in
`bridge/`, which connects den-kit's tools to the agent runtime.

## How a change moves

```mermaid
flowchart LR
  person["A person, in editor or screen"] -- operations --> work
  agent["An AI agent, through the tools"] -- operations --> work
  part["A code part, through the kit"] -- value moves --> screen
  screen -- operations --> work
  workspace -- "changed files, as operations" --> work
  work -- "patch and parameter values" --> sound
  work -- "plugin screen and parameter values" --> screen
  work -- files --> workspace
  work -- record --> storage["host storage"]
```

Every arrow into `work` carries operations
([principle 3](principles.md#3-a-work-is-data-and-only-operations-change-it)). Each
operation records who made it (a person, an agent or a code part) and the state it replaces,
so undo restores that state and each sub-agent's operations are checked against its own
scope. A new parameter value reaches the running audio without recompiling. A change to the
patch is compiled, codebox code included, in a disposable worker, and the result replaces the
running audio with a short crossfade. The agent runtime runs in the host and reaches the work
only through den-kit's tools, which run in the page: each edit to the patch or the plugin
screen is tried on a copy of the work, checked and compiled, and lands only if it passes,
while files the AI writes or its commands change land as they are, assets once checked.
Undo goes back one step at a time, and a step can hold many operations;
`src/work/history.ts` says which.

`sound` and `screen` do not import each other, and the parameters are the only values they
share. The entry that starts them also connects two streams that do not go through the
work: notes from the on-screen keyboard to `sound`, and the level, waveform and spectrum of
the sound to `screen`.

## Sound

- `sound` describes, wires, compiles and plays the blocks of the den package and den-kit's own
  nodes. How each den block sounds is checked in den.
- All of the patch's DSP, codebox code included, runs as WebAssembly compiled with unworklet.
- Notes from MIDI and the computer keyboard, audio from input devices, and the audio output
  use the standard Web APIs. The host decides which devices den-kit may use, through the
  permissions it gives these APIs. An effect processes the audio input or a test signal that
  den-kit plays to try it; audio assets reach a patch through a Sampler or a codebox.
- The output passes a safety stage, a limiter, a clipper and a mute for broken audio, before
  it reaches the speakers. Sound a code part plays on its own does not pass it.

## The work

- The document holds the work's name, the patch (blocks, cables and codebox sources), the
  parameters the patch exposes, and the plugin screen (its size, look, controls, decorations
  and where code parts sit).
- The work's files form one tree shaped as a web project: `package.json` and `src/` hold the
  code parts, and `assets/` holds the assets. The record keeps the contents of text files as they
  are and refers to other contents by a hash of the content. Contents never change; replacing
  a file points it at new content.
- `work` defines the versioned work file. It carries the record, the contents of its non-text
  files, and the playable build: the
  static files that play the work without the editor or a workspace. Those are `player`,
  the compiled audio processor (JavaScript and WebAssembly), the plugin screen and
  parameters (JSON), the built code parts and the assets. Serving a playable build needs a
  second origin for the code parts.
- `player` never changes a work's record. Values moved while playing are the player's own
  state.
- Conversations and settings are not part of a work. The agent runtime keeps each
  conversation. The host's storage keeps which conversation belongs to which work and what the
  person allowed for each work, the host keeps its own settings, such as the AI model, and the
  editor keeps the person's view preferences, such as the theme, in the browser.

## Assets

- An asset can be any file: images, including HDR, 3D models, audio, video, fonts or data.
  den-kit reads only what its own features use: images, fonts and video on the plugin
  screen, and audio in `sound`. Code in a work reads anything else.
- People and the AI add assets, and each addition is an operation. den-kit checks a file's
  type and size before it becomes an asset, whether a person adds it, the host fetches it
  from a URL or a command in the workspace makes it. A command may also replace an asset's
  contents or remove it, but not change an asset the sound reads: the sound changes only on
  the patch. An asset records where it came from and its license.
- The plugin screen refers to assets by path. A code part gets their URLs from the kit,
  served from the code part's own origin so that ordinary loaders work, and can also import
  them when it is built. den blocks take audio assets through asset parameters. A codebox reads
  them through the asset API: audio as channels of samples, anything else as bytes.
- Assets are loaded fully into memory, up to a size limit.

## Code in a work

- A codebox's source is in the document. `sound` compiles it with the patch into the audio
  processor that runs in the AudioWorklet. Its code runs while the sound is built, in a
  worker on den-kit's own origin. Every host serves that worker's script with the policy in
  `src/sound/compile/worker-policy.ts`, which lets the code load only den-kit's own scripts
  and make no other request, whatever it evaluates, and the worker runs no codebox's code
  without it.
- A code part's source is in the work's files. The host's sandbox serves it in a frame from
  the work's own origin: while the person edits, it passes requests through to the
  workspace's dev server, and otherwise it serves the playable build. The frame has no host
  API, cannot navigate away, and has no network access except to the origins the person
  allowed for that work, and it talks to `screen` only through the kit. The sandbox sets these
  rules in its own responses, so nothing in the work's files, such as the dev server's
  settings, can change them.
- A code part moves parameters through the kit: while editing, each move is an operation; in
  the player, a move changes only the player's own state. The
  [code-part guide](../pod-template/AGENTS.md) describes what the kit gives it.
- A canvas's drawing code is in the document. It runs in a worker on den-kit's own origin
  without fetch, sockets or storage (what still gets through is in
  [usage.md](usage.md#known-limitations)), reads the parameters and the sound, and moves
  controls the way a hand would, each move an operation.
- A work can list the origins its code parts need, each with a reason, and the AI can add to
  the list. The person allows them for that work, and the host keeps that permission, never
  the work, so a work never arrives with network access already allowed.
  Outside den-kit, the host that plays the work decides whether to let them through. An
  allowed origin opens connections only: the frame loads scripts only from its own origin.

## AI

- `ai` holds the request flow (sending, progress, stopping), the context sent with a request
  (the selection, sketches and sticky notes, what the person is looking at, pictures of a
  shared screen), the tools (reading the work, applying operations, listening, looking at
  the screen, handling assets, running workspace commands), each sub-agent's scope and one
  conversation per work. A sub-agent states its scope through a tool before it edits, and
  the scopes of agents running at once do not overlap.
- The agent runtime holds model calls, retries, error handling, sub-agents and conversation
  state ([principle 5](principles.md#5-build-what-makes-music-not-chat-infrastructure)). It
  brings its own tools, such as searching the web and reading a page the person pastes, and
  den-kit does not build them. Bringing something from them into the work goes through asset
  import. Its tools that act on the person's computer or accounts, such as a shell, files or
  connected apps, stay off.
- The tools are defined once, and an adapter offers them to the agent runtime through MCP, so
  that the runtime's sub-agents get them too and each tool call says which agent made it.

## Workspace

- `workspace` keeps a working copy of the work's files in a workspace, installs packages,
  builds code parts, runs their dev server, and runs commands for the person and the AI.
  What a command changes returns to the work as operations made by whoever ran it, in one
  step: text files, and assets once checked; other files stay in the workspace. The record
  stays in the work.
- Each work has its own workspace, so no work reaches another's files or installed packages.
  The workspace reaches the network only while den-kit installs packages, with install
  scripts off and nothing else running, so code in a work never runs with network access.
- The host decides whether a workspace is available. Without one, everything except editing
  and building code parts still works, and code parts show from the playable build.

## Interfaces

| Interface      | What the host provides                                                                                                                                                                                                                                                                                                                                   | In the desktop app                                                                                                                                                                                                                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI             | The agent runtime's state, its ChatGPT sign-in, models, capabilities and usage, and the exchange of requests and tool calls                                                                                                                                                                                                                              | A local bridge (`bridge/`) to the bundled Codex app-server, which signs in with ChatGPT and keeps the tokens in the app's data folder, never in the page. den-kit's tools reach Codex as an MCP server in the main process                                                                                                                                                                  |
| Account        | The person's account, apart from AI sign-in: its sign-in state, what is available to the person, and signing in and out                                                                                                                                                                                                                                  | Not provided                                                                                                                                                                                                                                                                                                                                                                                |
| Storage        | Work records, the person's saved parts, which conversation belongs to which work, and for each work what the person allowed and the code parts as last built                                                                                                                                                                                             | The app's data folder                                                                                                                                                                                                                                                                                                                                                                       |
| Workspace      | A workspace, or none                                                                                                                                                                                                                                                                                                                                     | BrowserPod, with the key bundled in the app, which breaks [principle 1](principles.md#1-hold-no-secret-you-do-not-need)                                                                                                                                                                                                                                                                     |
| Sandbox        | An origin for each work, apart from den-kit's, that serves its code parts and the assets they read, keeps their frames from navigating away, and lets through only the origins and devices the person allowed, WebRTC and DNS prefetching included                                                                                                       | The app's local server under a host name for each work, and the window's settings for what response headers do not cover                                                                                                                                                                                                                                                                    |
| Fetch          | Getting a file from a URL for asset import, from public addresses only and up to a size limit                                                                                                                                                                                                                                                            | The main process                                                                                                                                                                                                                                                                                                                                                                            |
| Screen capture | Pictures of den-kit as the person sees it                                                                                                                                                                                                                                                                                                                | A capture of the app's own window                                                                                                                                                                                                                                                                                                                                                           |
| Analytics      | The kinds of data den-kit may send and where a person asks about their usage data; keeping the person's answers and a random ID for the install, also when the person makes an account; and keeping the usage records den-kit makes, sending them only while the person allows it, and having what was sent deleted when the person turns usage data off | The main process keeps the answers and the ID in the app's data folder, and the records that wait beside them in a file for each launch (`desktop/usage/`). It sends them in batches to the address a release is built with, tries again later when they do not arrive, and asks that address to forget the install when the person turns usage data off. A build from source sends nothing |
| Lifecycle      | Updates that download in the background and install on quit, and saving before a restart                                                                                                                                                                                                                                                                 | electron-updater                                                                                                                                                                                                                                                                                                                                                                            |

The desktop app in `desktop/` is the host this repository ships; the [README](../README.md)
says which systems it is released for. A host elsewhere, such as inside Suara Portal,
implements the same interfaces.
