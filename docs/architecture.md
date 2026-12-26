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
| Workspace          | Where the work's files run as a web project, with packages, builds and commands.                                                                                                            |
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
drawing code gets only the frame its worker passes in (`src/screen/canvas.worker.ts`).
The desktop app (`desktop/`) and browser editor (`web/`) implement `host`. The desktop
app and local development editor use a local bridge (`bridge/`) for AI connections
and telemetry. The public browser build runs without the bridge. Its server passes it the work
origins, the account service, where share links and the link to the desktop app go, and who
receives the data den-kit may send through [`answerPage`](../web/answer.ts), and its
[account requests](../web/account.ts) use the account site's HttpOnly cookie. Both hosts restrict
account requests to [API paths](../account.ts), and both keep the person's answer about data and
send what it allows with the same code (`consent/`).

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
- The output plays at unity gain in every host. The listener's sound settings control the
  ±0.98 clipper and the mute for runaway audio. Both default to on. A playable build carries
  the choices made when building it. Sound a code part plays on its own bypasses this stage.
- den-kit records itself (`src/editor/record`). The sound is what the output plays, copied in
  the audio thread and kept as it is. A video is the host's video of den-kit's own page
  ([Interfaces](#interfaces), Page video), or of the plugin screen alone within it, encoded in
  the page with the browser's H.264 and AAC encoders into an MP4 file. The sound is a video's
  clock: each thirtieth of a second of sound gets the newest picture the page had shown when
  that sound was made.
- A host may run den-kit's sound inside its own audio, as a DAW does for a plugin
  ([Interfaces](#interfaces), Host audio). den-kit then starts its sound as it opens, an
  effect hears the host's audio, and its output goes to the host.

## The work

- The document holds the work's name, the patch (blocks, cables and codebox sources), the
  parts the patch uses, the parameters the patch exposes, and the plugin screen (its size, look, controls, decorations
  and where code parts sit).
- The work's files form one tree shaped as a web project: `package.json` and `src/` hold the
  code parts, and `assets/` holds the assets. The record keeps the contents of text files as they
  are and refers to other contents by a hash of the content. Contents never change; replacing
  a file points it at new content. Contents no record names leave the host's storage at a later
  start, and memory holds only those of the open work.
- `work` defines the versioned work file. It carries the record, the contents of its non-text
  files, and the playable build: the
  static files that play the work without the editor or a workspace. Those are `player`,
  the compiled audio processor (JavaScript and WebAssembly), the plugin screen and
  parameters (JSON), the built code parts and the assets. Serving a playable build needs a
  second origin for the code parts.
- `player` never changes a work's record. Values moved while playing are the player's own
  state.
- The editor [shares a playable build](../src/editor/shares.ts) through the host's account.
  It leaves out the player and adds a [picture of the plugin](../src/editor/share-picture.ts)
  for link previews. The host supplies the public link and opens it in the browser.
- The server for the browser editor and shared works reads the
  [web ZIP](../RELEASE.md#what-the-release-workflow-does). Its manifest lists the supported
  playable versions and each file's SHA-256. The server supplies the origins and file readers to
  [`answerShare`](../sandbox/share.ts). The link page embeds the release's player on one
  origin, and the player embeds the work's code parts on another. The sandbox sets the
  response policy on both and requires revalidation of the uploaded files. When the link page
  opens the player with `?played=` and an address on the player's origin, the player
  [posts there](../src/player/played.ts), with nothing in it, the first time its sound starts,
  so that the server can count plays.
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
- The plugin screen refers to assets by path. The [kit](../pod-template/src/kit/index.ts)
  gives code parts a live list under `assets/`, including text files. Each frame receives
  metadata changes. It requests contents by path as needed, as URLs on its own origin or
  bytes for a local Blob. A part can also import files at build time. den blocks take audio
  assets through asset parameters. A codebox reads them through the asset API: audio as
  channels of samples, anything else as bytes.
- Assets are loaded fully into memory, up to a size limit.

## Code in a work

- A codebox's source is in the document. `sound` compiles it with the patch into the audio
  processor that runs in the AudioWorklet. Its code runs while the sound is built, in a
  worker on den-kit's own origin that keeps only computing (`src/work/lockdown.ts`), so it
  reaches no storage. Every host serves that worker's script with the policy in
  `src/sound/compile/worker-policy.ts`, which lets the code load only den-kit's own scripts
  and make no other request, whatever it evaluates, and the worker runs no codebox's code
  without it.
- A code part's source is in the work's files. A persistent process in its pod calls Vite
  when the editor requests a build. The editor keeps the last successful build in storage
  so it can display it while the pod is stopped.
- Each work opens on a random origin, separate from the editor. The server calls
  [`answerWork`](../sandbox/work.ts) for the fixed boot files and the response that clears
  site data. The [boot frame](../sandbox/boot.ts) registers a [service worker](../sandbox/worker.ts)
  and connects it to the [editor](../sandbox/page.ts) through a message port. The worker
  requests built files and stored assets by path and sends the browser's CSP reports back
  over that channel. The editor clears the registration and storage on close and retries
  interrupted cleanup on startup.
- The worker [checks the network permissions against the origin label](../sandbox/part.ts)
  and sets the [response policy](../sandbox/policy.ts). Changing those permissions gives the
  work a fresh origin. Only the boot script can install the service worker. The editor
  limits frame navigation with its own CSP and the frame's `csp` attribute.
  The [desktop window](../desktop/window-rules.ts) also restricts navigation, devices,
  DNS prefetching and WebRTC. The browser editor cannot enforce the WebRTC restriction,
  which breaks [principle 2](principles.md#2-assume-the-worst-intent).
- The frame talks to `screen` through the kit. The screen sends the font files selected
  by the look through that connection so the part can draw and capture its text.
- A code part moves parameters through the kit: while editing, each move is an operation; in
  the player, a move changes only the player's own state. The
  [code-part guide](../pod-template/AGENTS.md) describes what the kit gives it.
- A canvas's drawing code is in the document. It runs in a worker on den-kit's own origin
  that keeps only computing and drawing (`src/work/lockdown.ts`), so it reaches no storage
  and has no way to send or receive. Every host that serves den-kit sends that worker's
  script with the policy in `src/screen/canvas-policy.ts`, which lets it load only its own
  scripts and the drawing code, and make no other request (where a playable build plays,
  see [usage.md](usage.md#known-limitations)). The code reads the parameters and the
  sound, and moves controls the way a hand would, each move an operation while editing.
- The look's CSS is in the document and applies in den-kit's own page, so its text never
  reaches the page: `src/work/css.ts` reads it as CSS and writes a rule that applies only
  inside the plugin screen and loads only the work's assets, and the plugin's window
  contains whatever that rule paints. Every den-kit page also loads pictures and fonts only
  from its own origin and from memory.
- A work can list the origins its code parts need, each with a reason, and the AI can add to
  the list. The person allows them for that work, and the host keeps that permission, never
  the work, so a work never arrives with network access already allowed.
  Outside den-kit, the host that plays the work decides whether to let them through. An
  allowed origin opens connections only: the frame loads scripts only from its own origin.

## AI

A host supplies either an AI interface or a short explanation and a link. The page reads
its connection state, model capabilities, settings and screen capture from that interface.
Each state carries the fields that apply to it. A single nullable member represents an
optional host feature, such as management of connections in Settings.

The desktop main process controls connections and the key window. The authenticated
editor bridge routes a turn and its tool results to the same editor connection.
A utility process runs the adapter in `bridge/pi/`. Each conversation has its own
private SQLite database. The desktop host checks its connection and account before
sharing previous messages. The agent receives the tools declared by `toolsFor` in
`src/ai/llm-spec.ts`. Project commands and file access run only in the workspace of
the current work. The bridge keeps pending calls during a short disconnect and the
editor deduplicates them by request and call. Loading history opens the database
read-only.

- `ai` holds the request flow (sending, progress, stopping), the context sent with a request
  (the selection, sketches and sticky notes, what the person is looking at, pictures of a
  shared screen), the tools (reading the work, applying operations, listening, looking at
  the screen, handling assets, running workspace commands, drafting feedback), each
  sub-agent's scope and one conversation per work. A sub-agent states its scope through a tool before it edits, and
  the scopes of agents running at once do not overlap.
- The agent runtime holds model calls, retries, error handling, sub-agents and conversation
  state ([principle 5](principles.md#5-build-what-makes-music-not-chat-infrastructure)). It
  brings its own tools, such as searching the web and reading a page the person pastes, and
  den-kit does not build them. Bringing something from them into the work goes through asset
  import. Its tools that act on the person's computer or accounts, such as a shell, files or
  connected apps, stay off.

## Workspace

- `workspace` keeps a working copy of the work's files in a workspace, installs packages,
  builds code parts and runs commands for the person and the AI.
  What a command changes returns to the work as operations made by whoever ran it, in one
  step: text files, and assets once checked; other files stay in the workspace. The record
  stays in the work.
- A same-origin frame owns the current work's pod and persistent disk. Opening another work flushes the disk and replaces the frame.
  On a successful restore, the editor can clean up other works' unused disks, permissions,
  builds and conversations. Disk cleanup requires both locks and checks the recorded
  BrowserPod file or database names against the full work ID. Unknown formats stay on disk.
  The workspace reaches the network only while den-kit installs packages, with install
  scripts off and nothing else running, so code in a work never runs with network access.
- The host decides whether a workspace is available. Without one, the editor can
  display the last successful build of a work's code parts.

## Usage data and crash reports

den-kit sends usage data and crash reports, each only while the person allows it
([principle 1](principles.md#1-hold-no-secret-you-do-not-need)). [usage-data.md](usage-data.md)
lists everything that is sent and when.

- `editor` asks the question, shows the answer in Settings, and makes the usage records
  (`src/editor/usage/`). [catalog.ts](../src/editor/usage/catalog.ts) is the one list of the
  records and of what each may hold: a value is a flag, a number or a word from den-kit's own
  code, and a record with anything else is dropped, so no record carries text or a work's content.
- The host's Consent ([Interfaces](#interfaces)) keeps the answer, keeps the records until they
  are sent, and has what a device sent deleted when the answer turns to no. In the desktop app
  and the browser editor (`consent/`) the answer is the account's while the person is signed in
  and the device's own otherwise, and the records go to the host's account service with a
  random ID made only for them.
- Crash reports go to Sentry from each host's own code (`desktop/crash-reports.ts`,
  `web/crash-reports.ts`). [crash-report.ts](../consent/crash-report.ts) says what a report holds
  and what is taken out of it in both. A report names places in den-kit's built code: the builds
  mark the code that sends reports with debug IDs ([debug-ids.ts](../scripts/debug-ids.ts)), and
  a release gives Sentry the source maps that go with them
  ([source-maps.ts](../scripts/source-maps.ts)).
- A release of the app and a deployment of the browser editor say who receives the data
  ([settings.ts](../consent/settings.ts)). Without that den-kit asks nothing and sends nothing
  ([principle 7](principles.md#7-den-kit-does-not-know-where-it-is-deployed)).

## Feedback

A person sends feedback to the people who make den-kit from a form in `editor`
([usage.md](usage.md#sending-feedback)). [usage-data.md](usage-data.md#feedback) lists what
goes with it.

- [feedback.ts](../src/editor/feedback.ts) holds the draft, what goes with it and where the
  form is. The form and the AI's tool `kit_feedback_draft` read and write the same draft, and
  only the form sends it.
- [feedback-send.ts](../src/editor/feedback-send.ts) sends it through the host's Account:
  each file under an upload the service names, then the text and the diagnostics. The work
  goes as a work file ([The work](#the-work)) written without the assets the person left out.
- The picture of the window comes from the host's Page picture, and what the diagnostics say
  about the host and the device from its About ([Interfaces](#interfaces)). The form is
  offered wherever the host has an Account.

## Interfaces

| Interface      | What the host provides                                                                                                                                                                         | In the desktop app                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| AI             | Requests, model capabilities, settings and screen capture                                                                                                                                      | Host-managed connections and an isolated agent process                              |
| Account        | Sign-in, email, available features, authenticated requests, share links and sign-out, separate from AI                                                                                         | [Main process](../desktop/account.ts) with browser sign-in and OS-encrypted storage |
| Storage        | Work records, the person's saved parts, which conversation belongs to which work, and for each work what the person allowed and the code parts as last built                                   | The app's data folder                                                               |
| Workspace      | A pod that runs the work's files as a web project                                                                                                                                              | BrowserPod with a separate disk for each work.                                      |
| Sandbox        | An isolated origin for each work's code parts and a service worker that serves files from the editor. See [Code in a work](#code-in-a-work) for network and device limits.                     | Fixed files on the local server and [window rules](../desktop/window-rules.ts)      |
| Fetch          | Getting a file from a URL for asset import, from public addresses only and up to a size limit                                                                                                  | The main process                                                                    |
| Saving files   | Exports and recordings, with the outcome once the host finishes                                                                                                                                | A native dialog and a [write in the chosen folder](../desktop/download.ts)          |
| Opened files   | The work file the person opens with den-kit from their system, one at a time: its name, and its contents once, up to a size limit                                                              | The main process ([open-requests.ts](../desktop/open-requests.ts))                  |
| Screen capture | Pictures of den-kit as the person sees it                                                                                                                                                      | A capture of the app's own window                                                   |
| Page video     | A video of den-kit's own page and of nothing else, for a recording                                                                                                                             | The app's own window, without asking                                                |
| Page picture   | A picture of den-kit's own page as the person sees it, taken at once and without asking the person, for the feedback they send                                                                 | A capture of the app's own window                                                   |
| Host audio     | An AudioContext for den-kit's sound inside the host's own audio, the audio an effect processes, and a call from den-kit once it has started its sound, as in a DAW that den-kit is a plugin of | Not provided: den-kit plays through the computer's devices                          |
| Consent        | The person's answer about usage data and crash reports, who receives them, sending only what the answer allows, and having what was sent deleted when the answer turns to no                   | The app's data folder, and the main process for the requests and for Sentry         |
| Build          | The running version and, when available, its Git commit                                                                                                                                        | The version and commit recorded in the app package                                  |
| About          | The host's own name in a word and what it can tell about the device, for the diagnostics that go with feedback                                                                                 | `desktop`, with what the main process reads of the system                           |
| Lifecycle      | Updates that download in the background and install on quit, and saving before a restart                                                                                                       | electron-updater                                                                    |
| Keys           | The names of the keys on the person's keyboard, for the shortcuts den-kit shows ([keys.ts](../src/host/keys.ts))                                                                               | The names of the system the window runs on                                          |

Other hosts implement the same interfaces. The [README](../README.md) lists the
available desktop builds.

A host may lack AI, Account, Workspace, Sandbox, Fetch, Opened files, Screen capture, Page
video, Page picture, Host audio, Consent or Lifecycle, and may say why. One table ([availability.ts](../src/host/availability.ts))
decides what den-kit then offers and what it shows in place of the rest: each feature that
is not there everywhere names what it needs from the host, the browser or the person's
account, and den-kit's code asks the table instead of
looking at whether the host has a part.
