# Development

## Run from source

Use **Node.js 24.11 or a later 24 release** and the [Vite+](https://viteplus.dev/guide/)
command `vp`. The dependencies include den from npm, so there is no separate checkout
or build of den. Use `vp install`, `vp run <script>` and `vp exec <tool>` instead of
npm, pnpm, yarn and npx in this repository. CI uses `npm ci` only to get `vp` itself.

```sh
git clone https://github.com/yuichkun/den-kit.git
cd den-kit
vp install --frozen-lockfile
```

Check the environment and start the editor.

```sh
vp run doctor
vp run dev
```

Open [http://127.0.0.1:5180/](http://127.0.0.1:5180/).
[Using den-kit](usage.md) covers the supported browser and the basic workflow.

The development host saves works in this browser profile. To edit patches without
code tools, run `KIT_POD_OFF=1 vp run dev` and open it in a fresh browser profile.

The version at the bottom of the Settings sidebar identifies the Git commit used for the build.
Refresh the development page after switching branches. Rebuild a desktop app to pick up
a different commit. The hash identifies HEAD and does not include uncommitted edits.

Development settings in a local `.env` file:

| Variable          | Purpose                                                 |
| ----------------- | ------------------------------------------------------- |
| `KIT_PORT`        | Editor port (default `5180`).                           |
| `KIT_BRIDGE_PORT` | Local bridge port (default `5181`).                     |
| `KIT_HOST_AUDIO`  | A module whose audio the sound runs inside (see below). |

`KIT_HOST_AUDIO` names a module whose default export is a `HostAudio`
(`src/host/index.ts`): the development host then runs den-kit's sound inside that
module's audio, as a host such as a DAW does. The module runs before the page's load
event. The development server bundles it once, with what it imports; restart
`vp run dev` after you change it.

### Code workspace

Code parts and the **Code** tab use
[BrowserPod](https://browserpod.io/), which runs a Linux environment in the
browser. Each work uses a separate project disk. The page downloads BrowserPod's runtime
on first use. Project commands run offline, and den-kit opens registry access for package
installation.

The **Code** tab shows startup progress and provides a terminal, source editor
and checks. First startup includes package installation and requires internet access.

The development server serves the editor on 127.0.0.1 and the fixed
[work origin files](architecture.md#code-in-a-work) on `*.localhost`.

### Browser build

Run `vp run web:build` to build the browser editor and player into `dist-web/`.
Serve the files with [`answerPage`](../web/answer.ts). It gives the page the values you pass it,
such as the work origins and the account service, and sends the isolation and worker policies.
The browser build uses IndexedDB, requests persistent storage and has no AI connection.
Run `vp run web:dist` to include the work origin files and Fetch handlers in the
[web ZIP](../RELEASE.md#what-the-release-workflow-does). Serve the work files on the work
origins you pass to `answerPage`. For local previews, use `vp run dev`.

### Check sign-in locally

With the account development service running on `http://localhost:5173`, run
`vp run web:build`, `vp run desktop:build`, then `node --test test/accounts.test.ts`.
The check uses the local test account, Chromium, Electron and a fresh profile, and sends
feedback to the service from the browser build and from the app.
The app needs a working OS keychain.

For a manual check, run `vp preview --mode web` with `KIT_ACCOUNT_ORIGIN=http://localhost:5173`
and open its port on `http://localhost`: the service's cookie reaches only pages on its own site.
`vp run dev` passes the same variable to its page, which is on `127.0.0.1`. The desktop app uses
the service in `KIT_ACCOUNT_API` and the web origin of share links in `KIT_WEB_ORIGIN`, set when
it is built or launched; without both it offers no account.

### Check usage data and crash reports locally

den-kit asks what it may send only when it is told who receives the data: `KIT_DATA_RECEIVER`
(the name the question shows), `KIT_DATA_CONTACT` (an email address for questions about the
data) and `KIT_DATA_POLICY` (the https address of the privacy policy). Usage data goes to the
account service, so the question offers it only where there is one. `KIT_CRASH_REPORTS` (a
Sentry DSN) with `KIT_CRASH_ENVIRONMENT` (the name Sentry shows for where the reports come from,
such as `development`) adds crash reports. `vp run dev` and `vp preview --mode web` read the
five variables at startup, and the desktop app reads them when it is built or launched. The web
server gives its page the same values through `answerPage`.
[usage-data.md](usage-data.md) lists what is sent.

With the account development service running on `http://localhost:5173`, run
`vp run web:build`, `vp run desktop:build`, then `node --test test/usage-data.test.ts`. The
check answers the question in the browser editor and in the app, follows what the service
takes and deletes, and turns crash reports off while a second window of the browser editor is
open.

## AI configuration

AI is optional. The development host reads `KIT_AI_ROUTE` and `KIT_AI_API_KEY` at startup.
Set the route to `openai` or `anthropic` for an API key, or `ollama` for a model
served at `127.0.0.1:11434`. Only the host reads the key. Settings shows the selected
route's models. Desktop connection management, including browser sign-in, belongs to the
app. The development host keeps conversations, model choices and its logs under
`~/.den-kit/development/`, outside the files served by Vite. Changing the development
connection starts a new conversation.

Run `vp run doctor --deep` to test the selected development connection. This sends a
real request and can use paid tokens. The check uses a temporary conversation to test
tool calls, delegation, a follow-up and, on models that accept them, images.
The ordinary checks run without an AI account.

## Build the desktop app

Install dependencies on the target OS and run the packaging command.

```sh
vp run desktop:package
```

The bundle is written to `release/mac-arm64/den-kit.app` on Apple silicon or
`release/mac/den-kit.app` on Intel Macs. The Windows x64 test app is written to `release/win-unpacked/den-kit.exe`.
The packaged app includes the renderer and runs without Node.js or a development server.

`vp run desktop:run` opens the local package and waits until you quit. Windows test installers
use `%APPDATA%\den-kit-test`. The Mac app uses the [desktop profile](usage.md#the-desktop-app). It opens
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

The local packaging command creates a test app. On Windows, `vp run desktop:dist` builds
a per-user NSIS test installer with its own install identity, data folder and loopback feed, which
never updates by itself. Desktop releases follow [RELEASE.md](../RELEASE.md).
`vp run desktop:icons` renders the app icon from the logo again.

### Reset the app's data

To start your own den-kit over, quit it and run `vp run desktop:clean`.
This permanently deletes the [desktop profile](usage.md#the-desktop-app), including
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

In CI, nine runners split the e2e files by estimated duration. Each runs one file at a
time. The estimates in `scripts/e2e-shard.ts` only affect the order and grouping. All
`test/e2e/*.test.ts` files run, including new ones. To reproduce one shard after building,
run `node scripts/e2e-shard.ts 1/9` with its shard number. Integration tests run separately
from the source checks, unit tests and stories. The required `verify` check waits for
all of these jobs.

Run suites separately with `vp run test:unit`, `vp run test:integration`, and
`vp run test:e2e`. Unit tests (`test/unit`, a folder per module) cover a module's own
logic, integration tests run modules together in Node (compiling blocks, the local bridge,
the pod, the desktop app's server), and e2e tests drive the editor in Chromium. Run one
file with `vp test run <file>`, or `node --test <file>` for an e2e file. `vp run test:stories` runs the stories
([Storybook](#storybook)). After `vp run desktop:build`, `vp run test:desktop` tests
how AI inspects the screen in a minimized window (leave ports 11434 and 5297 free), the works' sandbox
(what a code part can reach, its frame, WebRTC, DNS prefetching and devices, and who
gets a video of the window), and crash reports (what reaches Sentry with the person's yes, and
that nothing does without it); CI runs it on macOS. Browser tests need Chromium; `CHROMIUM_PATH` can select an
existing installation. On Linux, browser fixtures that require sandboxing prefer the
installed Google Chrome when no browser path is configured. This lets the sandbox start
on Ubuntu runners where Playwright’s downloaded headless shell cannot start it.
The browser regression suite uses a local pod substitute. Pod tests execute local commands
and may download npm dependencies.

The tests record the sound, and check the Rec menu and the files a recording is written as.
Tests simulate video capture and encoding failures. The Chromium used for tests may lack
an H.264 or AAC encoder, so the tests do not check playback of real video. After a change to
`src/editor/record`, record **Window** and **UI** by hand in Chrome and in the desktop app,
and play the files.

After packaging the desktop app, `vp run desktop:check` verifies it with an
isolated profile. CI uses `--check-pod` on macOS and Windows to start BrowserPod,
install dependencies, publish a Vite build and run commands in the packaged app.
The check reopens the app and switches works to verify persistence, isolation and undo.
It also opens work files through the system. On macOS, which can hand them to any den-kit
that runs, it does so only while no other den-kit is open.
Use `--real` for a longer exercise including live edits. These checks require access to BrowserPod
and the npm registry.
Run `vp run desktop:check --real --delay`
separately to have a scripted local model build a delay and an interactive Three.js
screen. This uses the app's code tools and needs port 11434 free on loopback.
