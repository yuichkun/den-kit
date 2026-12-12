# Changelog

Each release pull request adds a dated version section here (`## X.Y.Z — YYYY-MM-DD`);
[RELEASE.md](RELEASE.md#prepare-a-release) says where its entries come from.

## 0.3.0 — 2026-12-12

den-kit comes to Windows. There are ten new works to play, a Step Sequencer for building
beats, and four ways to connect an AI assistant. To try the sequencer, drop a drum sound
on the patch, connect a row to the new Sampler's **gate**, and press a few steps.

### Installing and updating

- **Windows x64** — Download `den-kit-0.3.0-win-x64.exe` from this release. The installer
  is **unsigned**, so Windows may warn about an unknown publisher. It installs for your
  account. Future updates download in the background and install when you quit or choose
  **Restart now** in Settings.
- **Mac** — Open the signed and notarized app's `arm64` disk image for Apple silicon or
  `x64` for Intel. Keep den-kit in Applications for automatic updates.
- **Before updating**, export a backup of your work from the Patch menu. When opening
  large works, den-kit reads up to 1,000 modules including those inside parts, 500 plugin
  elements and 2,000 files. It reports anything left out.
- **Windows project support** — The Project workspace is unavailable in this version.
  Saved code parts can display an existing build. When you export on Windows, the
  `.denkit` file keeps the source, but its playable web page omits the code parts.
  Use the Mac app to build them.

### New sounds and ways to play

- Drag the filter peak in **Contour**, tune the seven saws of **Septet**, sing over
  **Tonic** or tap **Shape Drums**. Try **Echo Line**, **Yield** and **Low Res** on an
  input, or let **Tide Bells**, **Rain Field** and **Exhale** play on their own.
  These replace Afterglow, Lullaby Box, Ember Fuzz, Nebula and Neon Sweep on the start
  screen. **Empty** connects both input channels straight to the output.
- Drop several audio files to make a Sampler for each. Samplers have separate left,
  right and mono outputs. A Sampler or a codebox using `audio()` plays up to about
  87 seconds per file, including in exported players.
- **Step Sequencer** plays sixteenth notes. Set the tempo and swing, change the number
  of rows and steps in the inspector, and edit the pattern as it plays.
- Sound starts with less delay. Loud patches reach the clipper directly. In **Settings**
  → **Sound**, you can change output clipping and automatic muting. Both start on and
  carry over to exported players. **Glide** smooths parameter jumps and **Voice In**
  can fade a retriggered note to avoid clicks.
- Press `Ctrl+.` on Windows or `⌘.` on Mac to stop all sound, even in Settings or on the
  start screen. Unplugging a MIDI controller releases its notes. A mono signal on the
  left input of Ping-Pong Delay now echoes on alternating sides.

### Working with AI

- In **Settings** → **AI connections**, choose your ChatGPT plan, an OpenAI API key,
  an Anthropic API key or a local Ollama model that supports tools. Each connection
  remembers its model settings. Fast mode costs more on supported OpenAI API models.
- Set up a connection again after updating. Conversations and model settings from
  the earlier Codex integration do not carry over. Check which connection is in use
  before sending a request. Switching providers can share earlier messages from the
  same work with the new provider.
- The assistant can edit synthesis modules, arrange built-in controls and check the
  sound and screen. **Some AI editing tools from 0.2.1 are unavailable in this release.**
  The assistant cannot write code parts or codeboxes, edit project files, run project
  commands or import files from URLs. You can still edit codeboxes by hand and add
  downloaded files as assets.

### Editing and saving

- Double-click empty patch space to add a block. Drag a cable from its input to move
  or unplug it. Hold Shift while drawing a box to add to a selection. Large patches
  respond faster, and turning a knob keeps nearby controls in place.
- Type values such as `10ms` or `50%` in the inspector. Grouping modules and moving
  controls onto the plugin keep existing connections and parameter values intact.
  Copy a Sampler to another work with its sound, or paste a part with its nested parts.
- Rotated faders follow their grooves. Copying plugin layers between works carries
  pictures, fonts and skins. Sketch notes can be edited and moved. Undo brings back
  erased marks, and leaving full screen returns to the view you were editing.
- Autosave keeps up with continuously moving controls. A damaged patch is refused
  on import without replacing the open work. Missing files are named, and My parts
  reports a successful save only after storage accepts it.

### Custom code and playable exports

- Codeboxes use [unworklet 0.6.0](https://github.com/yuichkun/unworklet/blob/main/CHANGELOG.md).
  Older code using `SAMPLES_PER_BLOCK` or passing a bare number or boolean where
  `instantiate` expects a node needs updating. Renaming a codebox port keeps its cables.
- Canvas code runs with tighter restrictions. Code that depends on browser storage,
  sockets, dynamic imports, `eval` or WebAssembly may need changes. Code parts cannot
  register service workers. Use npm registry packages for project dependencies.
- The exported player keeps its own files in `build/player/`, separate from the work's
  assets. It shows how to start audio and reports missing files. Serve the page over
  HTTPS or localhost. See [Playing a work outside den-kit](https://github.com/yuichkun/den-kit/blob/v0.3.0/docs/usage.md#playing-a-work-outside-den-kit)
  for hosting code parts on a second origin.

## 0.2.1 — 2026-11-12

- **Help** → **Licenses** shows den-kit's license and the licenses of the software it
  includes.
- Code in a codebox can no longer reach the network while the sound is built. Codeboxes
  that only make sound compile and play as before.
- den-kit runs on Electron 44.11.1. Its built-in Chromium and Node.js block the
  compromised eMudhra intermediate certificates, and it has the latest Chromium security
  fixes.

## 0.2.0 — 2026-11-11

A rebuilt den-kit with a new look. Works and My parts from 0.1 are not carried over, and
work files exported from 0.1 cannot be imported.

- den-kit opens in Tile Light. **Settings** → **Theme** offers Tile, Screen and Plate, each
  light or dark, and keeps the choice for the next start. Each work's plugin screen keeps
  its own look.
- Cables show what they carry: solid for audio, dashed for control, dotted for gate.
- The ready-made controls follow one set of rules. A knob takes 200 px of drag for its
  whole range wherever you grab it, the wheel and the arrow keys move a knob or a slider by
  1% of its range, Home and End go to the ends, and a double-click returns it to its
  default. A slider never jumps to the pointer. Every ready-made control works from the
  keyboard.
- A Sampler module plays an audio file from the work's assets, and a codebox reads assets
  with `import { audio, bytes } from '@den-kit/assets'`. A part saved to My parts carries
  its sounds.
- Each work has one AI conversation, which goes on after a restart. The AI splits a large
  request between sub-agents that work at once, and one ⌘Z takes back the whole request.
  It can read a pasted URL and import a file from a URL as an asset.
- A code part reaches nothing outside its work unless you allow it in **Network and
  devices for code parts** in the Project tab, which also allows the microphone, camera
  and MIDI for that work on this computer. A code part can import the work's assets and
  use the same behaviors as the ready-made controls.
- Each work has its own project disk. Commands in the project have no network; den-kit
  installs the packages in `package.json`.
- An exported work file also carries the work's playable build, a web page that plays the
  work without den-kit.
- Reopening den-kit opens the work as it was, with its project's installed packages.
- The asset panel credits den-kit's own showcase pictures as MIT OR Apache-2.0.

## 0.1.2 — 2026-10-17

- No changes to the app itself. This version comes from an updated release
  process that retries notarization when the connection to Apple drops.

## 0.1.1 — 2026-10-17

- The AI panel header shows "AI" once instead of twice.

## 0.1.0 — 2026-10-17

The first preview of the den-kit macOS app.

- Signed and notarized packages for Apple silicon and Intel Macs running macOS 13
  or later, published on GitHub Releases.
- In-app updates: den-kit downloads a new version in the background and installs
  it the next time you quit, or right away when you choose **Restart now** in
  Settings. Your work is saved first, and den-kit never restarts on its own.
- den-kit offers to move itself into the Applications folder, where updates can
  be installed.
- The interface is in English, including the menus and dialogs that macOS
  provides.
