# Using den-kit

den-kit runs as a Windows or macOS app or in a current version of Chrome. In **Sound**,
connect modules to build a patch. In **UI**, design and play the instrument or effect.

Click the start overlay to enable audio and MIDI.

**Settings** → **Appearance** changes how den-kit looks. Each work's plugin screen keeps its own
look. In **Settings** → **Sound**, choose whether to clip output at ±0.98 and whether to mute
and reset a patch that produces runaway or invalid audio. Both start on. The choices apply
across works and are included in playable builds you export or share.

## What den-kit sends

The first time den-kit opens, it asks what it may send: usage data, crash reports, both or
neither. The question names who receives them. den-kit sends nothing before you answer and
nothing you did not turn on. Change your answer in **Settings** → **Data**. While you are
signed in, the answer belongs to your account: every device where you sign in follows it, and
says so when that turns sending on. Turning off usage data deletes the usage data already sent.
[What den-kit sends](usage-data.md) lists all of it.

## Sharing a work

In the app or the [browser editor](#the-browser-editor), choose **Patch → Share…**.
If asked, choose **Sign in with Google** and follow the steps in your browser.
Signing in alone keeps the work private. You can create, play, save and export works
and write code parts without signing in. The top of the Settings sidebar shows whether you are signed in;
choose it to see your email or sign out on this device. The app and each browser sign in separately.

Choose **Share** to publish a playable copy. Anyone with the link can play it in a
browser, and it can appear in search results. The copy includes the patch, codebox
code, plugin screen, assets and built code parts. The code parts' project files stay
on your device. The dialog shows the current step and the number of files uploaded.
Choose **Cancel** during preparation or upload to keep the current link as it is.
If an asset cannot be read or a code part cannot be built, sharing stops before
upload. Check the file or the **Code** tab, then try again.

- **Copy link** copies the address. **Open** lets you try it in your browser.
  Link previews use the work's name and a picture of its plugin screen. Code parts
  that the editor cannot display are missing from the picture.
- **Update share** replaces the version at the same address with your latest edits.
  Saving locally leaves the shared version alone.
- **Stop sharing** removes the shared copy and disables the link. Sharing again
  creates a new link.

Manage the link from the original work. Starting a new work or importing a file
replaces it, and an imported copy has its own identity. Stop sharing before replacing
the work if you want the link to expire.

## Sending feedback

In the app or the [browser editor](#the-browser-editor), choose the flag at the right end of the
toolbar to tell the people who make den-kit what went wrong or what you wish for. The form
opens beside your work, which stays in use, and keeps your text on this device until you
send it, also while the form is closed.

**Attach** lists everything that goes with your text. Take a check mark off to leave that
out:

- **Screenshot**, in the app: den-kit's window as it was when the form opened.
- Your work, with its sound, its plugin screen and its code. **Assets** says how many of its
  assets go with it, and opens the list to choose them one by one. Until you choose, the
  assets the work uses go, unless they hold more than 10 MB together. A work with code parts
  can read any asset, so all of them count as used. An asset without a check mark is not in
  the work that is sent.
- **AI chat**: the work's conversation with the AI, when it has one.
- The files you add with **+ File…**.

**Diagnostics included** shows what den-kit adds about itself, your device and the open
work. It goes with every feedback ([what it holds](usage-data.md#feedback)).

**Send** needs an account. Signed out, the form offers **Sign in with Google** in its place.
In a browser the sign-in leaves the page: your text is there when you come back, and the files
you added and the check marks you changed are not. A file or a work can hold up to 100 MB and
a feedback 300 MB.

You can also ask the AI to write the feedback. It puts a draft in the form, where you read
it, choose what goes with it and send it yourself.

## The desktop app

Open **Settings** (`Ctrl+,` on Windows or `⌘,` on Mac) to adjust AI, appearance, sound, data and updates;
the model name at the top of the AI panel also opens it.
At the bottom of the Settings sidebar, the version is followed by the first eight characters of the
build’s Git commit when available. Hover over the version to see the full commit hash.

In **Settings** → **AI**, connect a service under **Not connected**. A service you connect
becomes the one in use. **Connected** lists the services you connected and whether each is signed
in or has its key; choose another to use it. The one in use shows its model, thinking level and
speed. Choices apply as you make them, also while a request runs, from the next request on.
Each connection remembers its own model settings. Removing the connection in use
leaves requests paused until you choose another. If the conversation belongs to a
different or unknown connection, choose **Start new conversation** to send just your
request and current work context, **Share conversation** to include earlier messages
and tool results, or **Cancel** to send nothing.

The model determines which reasoning levels are available. For a ChatGPT plan,
search and Fast depend on the features the connected account reports. When the
service reports usage, Settings shows the busiest window and its reset time if known.
Choose **Manage usage** to see your account's usage page.
On supported OpenAI API models, choosing Fast uses a higher-priced processing tier.
[Fast mode pricing and availability](https://developers.openai.com/api/docs/guides/fast-mode).
Enter an API key in the separate app window. Choose **Remove** when you finish using
a connection. With a local model, start Ollama on this computer and install a model
that supports tools before opening Settings.

Ask AI to change the sound or design the plugin. It can write a Codebox, import
a public asset or build a Code Part using a package such as Three.js. Changes in one
request undo together. See [Custom code parts](#custom-code-parts) for project setup on both Windows and macOS.

The desktop app's interface is in English, and it bundles only English localizations, so Electron's menus and dialogs also appear in English.

On Windows x64, download the `win-x64.exe` installer from
[GitHub Releases](https://github.com/yuichkun/den-kit/releases) to install den-kit for your user account.
The installer is unsigned, so Windows may warn you about an unknown publisher.

Installed from a release, den-kit downloads new versions in the background and installs
them the next time you quit, or when you choose **Restart now** in Settings. Your work is
saved first. On macOS, updates install only when den-kit is in the Applications folder; anywhere
else, the app offers to move itself there.

**Help** → **Licenses** shows den-kit's license and the licenses of the software it
includes.

## The browser editor

Open [make.den-kit.app](https://make.den-kit.app) or the [local editor](development.md) in a
recent Chromium browser. Both can preview [code parts](#custom-code-parts).

**Open works from sources you trust.** In the browser, a code part can use WebRTC
to contact a site even if you have allowed no network connections for the work.
The desktop app restricts these connections.

Work is saved in this browser profile. Export a work from the Patch menu to move
it to another device.
To import a file from a URL, open **Assets** on the left, choose **From URL**, paste
the address and choose **Import URL**. The browser needs a public address and
permission from the source site to read the file. If the site does not allow this,
import a local copy.

## Basic workflow

1. Choose an example on the start screen, or open a new work.
2. In **Sound**, use **Zoom −** and **+** in the lower left to change the patch's scale.
   Add modules from the palette or press `Tab` to search. Drag an
   output to an input to connect them. Drag the end of a cable at an input to
   another input to move it, or onto the empty patch to unplug it. Turn unconnected input knobs to change
   the sound without recompiling. In the inspector, turn **Glide** off beside an input to make
   its value jump immediately. For a part parameter, set glide on the module inside the part.
   Turn **fade** off on **Voice In** to retrigger sounding voices immediately.
3. Play with the on-screen keyboard, a MIDI controller, or the labeled computer
   keys. `Z` and `X` change octaves. `⌘.` stops all sound even in Settings and on the
   start screen. A MIDI controller that goes
   away lets go of the notes it held. Its All Notes Off lets go of every held note, and
   its All Sound Off stops everything, as `⌘.` does.
4. In **Sound**, use **+** in the inspector’s **UI** column to publish an input.
   Adjust it on the module or in **UI**. The faders icon beside a name means that
   value is published. Click the icon in the inspector to unpublish it.
   **Hide control** keeps the parameter available to code and XY pads.
   To share one number across inputs, add a **Float** or **Int** from **Values**
   and connect its output to each input. Drag its number or double-click to type.
   **Toggle** latches, **Button** stays on while held. **Monitors** shows a signal
   as a waveform or level. Use **Add to UI** in the inspector for these controls.
   In **Inputs**, **×** disconnects a cable. When it also removes a dedicated
   control, the tooltip says so. **⌥-click** (Alt-click on Windows) keeps the control.
5. Switch to **UI** and choose **Edit** to arrange controls and decorations.
   Select a control to switch between a knob and slider or a switch and button.
   Select an XY pad to choose two published numbers for its axes.
   Copy a published control with its source to keep the copy linked to the copied
   source. Copy the control alone to make an independent control at its current
   value. An XY pad keeps its links when you copy both axis controls with it.
   The grey area is outside the interface. A checkerboard shows through
   transparent areas inside its outline. With nothing selected, choose **Solid**,
   **Gradient** or **Picture** under **Background**. Use **+** there to layer fills
   over the base colour.
   Hover over a colour to highlight the parts that use it, such as the knob cap or
   its pointer. Click to edit the actual colour. Canvas and code parts keep their own
   colours during the preview.
   Use **+** beside **Fill** to layer colours, gradients and pictures from Assets.
   **Effects** adds a glow, engraving or outline to text, or a shadow, glow or blur
   to a box. Label effects also apply to the value below the label. Use **×** to
   remove a fill or effect.

In **Sound**, select a module to see what it does in the inspector. Open **How it works**
for a patching tip or click a name marked **?** for help with that control.
**Connections** shows what feeds each input. Open **Module settings** to rename the
module or change its setup, and **Copies** to run several together.

In **Copies**, type the count or open the arrow beside it for presets. Choose
**No spread** beside a parameter to see the patterns. **Draw** lets you set
each copy by dragging across the bars. On a wired input the bars preview the
spread at the stored value. Click the CPU icon for the module and patch estimates.

Use the **Inspector** and **Assets** tabs on the left to switch between the selection
and the work's files. Clicking a module also switches **Assets** to the **Inspector**.
In **Sound** and **UI**, drag the panel's right edge to resize it.
Collapse it with the arrow and open either tab from its icon on the left. The editor
remembers the width and visibility. In a very narrow window the panel opens over the
canvas. In **Code**, **Assets** opens over the files and the terminal.

Fold the on-screen keyboard with the arrow at its left end, and open it again from the
icon left there. The computer keys and a MIDI controller go on playing while it is folded.
The editor remembers this too.

## Common shortcuts

These shortcuts apply outside text inputs. In either inspector, `Tab` and `Shift+Tab`
move between controls, and arrow keys stay with the focused control. The shortcuts below use
macOS key names. On Windows and Linux, press `Ctrl` for `⌘`, `Alt` for `⌥` and `Shift`
for `⇧`, as den-kit's screens show there. Full screen stays in Play. Leave full
screen with `Esc` or `⇧⌘F` before switching views with `⌥⌘E` or editing with `⌘E`.

| Shortcut                          | Action                                        |
| --------------------------------- | --------------------------------------------- |
| `⌥⌘E`                             | Switch between Sound and UI.                  |
| `⌘B` in Sound or UI               | Show or hide the inspector.                   |
| `⇧⌘K`                             | Show or hide the on-screen keyboard.          |
| `⌘E`                              | Switch the UI view between Play and Edit.     |
| `⇧⌘F`                             | Toggle the full-screen UI view.               |
| `⌘Z` / `⇧⌘Z` or `⌘Y`              | Undo / redo.                                  |
| `⌥⌘N`                             | Open the start screen for a new work.         |
| `⌥⌘K` in UI Edit mode             | Check the UI (✓ Check).                       |
| `⌘A`                              | Select all.                                   |
| Arrow keys / `Shift` + arrow keys | Move the selection / use larger steps.        |
| `⌘C` / `⌘V` / `⌘D`                | Copy / paste / duplicate.                     |
| `Delete`                          | Delete the selection.                         |
| `⌘G` / `⇧⌘G` in Sound             | Create / unpack a part.                       |
| `⇧Space` in UI Edit mode          | Add a control, decoration, or code part.      |
| `P` in Sound or UI                | Sketch over the view for an AI request.       |
| `⌘Z` / `⇧⌘Z` while sketching      | Undo / redo changes to the sketch (`⌘Y` too). |

To edit a **Comment** on the patch, double-click it or select it and press `Enter`.
Click elsewhere or press `⌘Enter` to save, or press `Esc` to cancel. One undo restores
the previous text.

When a thick cable feeds another stacked module or Splay's **In**, select both ends
to make a part. If you select just one end, den-kit names the two modules and keeps
the patch as it is so the copies stay separate.

With the sticky note or text tool, click an unsent note or text to edit it, or drag it to move it.
`Enter` saves the words and `Esc` cancels a correction. While sketching, `⌘Z` takes back the
last change to the sketch, `Esc` puts the pen down, and the keys that edit the patch or the
plugin do nothing.

## Assets

To try sounds before placing them, drop several files on **Assets** or choose **Add files…**.
Search by name or filter by file type. The waveform behind each sound shows its shape,
scaled to its loudest peak. Click the play button beside a sound to listen
and click again to stop. Starting another preview stops the first. Previews follow the
output volume and mute. Closing Assets or pressing `⌘.` stops the preview.

- Click a file for its details. Expand **Source and licence** to edit its credits.
  Use `⌘`-click to select several or `Shift`-click for a range.
  Drag sounds onto an empty spot in **Sound** to place one Sampler per sound, or drag one
  sound onto a Sampler to change just its file. `⌘Z` undoes the placement and keeps the files.
- Drag a picture into **UI** in Edit mode to place it. In the picture's details,
  **Add to UI** places it in the centre and **Background** fills the panel.
- Hover over a row or focus it with `Tab` to remove a file with **×**. For a selection,
  check the files listed under **Remove…** before confirming. Hidden files and files
  with known uses stay in the work. Check paths in your own code before renaming or
  removing a file. A name built by code can be missed.
- **Copy path** gives the path within the work, such as `assets/kick.wav`. A code part
  can request `await kit.assets.list({ type: 'audio' })` and subscribe with
  `kit.assets.onChange(refresh)`. Read a file with `await kit.asset(path)`.
  See the [kit guide](../pod-template/AGENTS.md) for details. If `'assets' in kit`
  is false in an older work, merge `src/kit/index.ts` and `src/kit/runtime.ts` from
  a fresh code part project in **Code**. Keep any changes of your own.

## Sounds from files

Drop audio files (WAV, MP3, OGG, FLAC or M4A) on the patch: each becomes an asset of the
work and a **Sampler** module that plays it, named after the file, where you dropped it.
`⌘Z` takes back the whole drop. A Sampler from the palette plays the asset you choose
under **Files** in the inspector. The Sampler plays the file each time its gate opens (in a
voice, on each note), or loops it while the gate is open. When the gate closes, the
sound fades out over **Release (ms)**. New Samplers start at 5 ms. A Sampler saved
without this setting stops immediately (0 ms). Voice Mix waits for the fade when
the Sampler's gate closes with the note, including through another module. If you connect
**done** on Voice Mix, that signal decides when the voice ends.
A file that arrives while the gate is open plays from its start.
**L** and **R** carry the file's two channels, and **Mono** their mean. A Sampler holds as
much of a file as the file has: choosing another file recompiles only when it is longer
than what the Sampler holds now (at least about 1.4 seconds). A codebox reads assets with
`import { audio, bytes } from '@den-kit/assets'`,
naming each file by its path written out, such as `audio('assets/kick.wav')`.

Copying a Sampler to another work carries its sound with it. If a different file has the
same name, den-kit gives the pasted file a new name. If the sound is missing, the
Sampler pastes with its file setting empty. Choose another sound under **Files**.

Drop an AIFF or another unsupported sound file into **UI** in Edit mode or on Assets to keep
it in the work. A warning explains which formats a Sampler can play. Dropping the same
file on the patch shows a warning and leaves the file out of the work.

## Beats

Add a **Step Sequencer** module and press its steps: each row is one sound, and each step
is a sixteenth note. Connect a row's output to the **gate** of a Sampler, and the Sampler
plays its file on every step that is on. **Bpm** sets the tempo, **Swing** starts every
second step late, and **Run** stops the loop and takes it back to the first step. The
inspector sets how many rows and steps the module has. Pressing a step does not recompile.

## Saving and backups

den-kit keeps one work locally and autosaves it with its assets. On first launch, saving
starts when you choose a work or dismiss the start screen. Starting another work or
importing a work file replaces the current work. Export it first to keep it. Use the
**Patch** menu to export a work file (`.denkit`) or import one. You can also double-click a
work file in Finder or Explorer: the desktop app imports it, and asks first when that
replaces your work. A work file carries the work and the contents of its files, so it
opens on another computer; use it for backups. It also carries the work's playable build
when den-kit can make one. A file may hold at most 100 MB (a text file 1 MB), and a work
at most 2,000 files and 500 MB together.

If den-kit cannot open the autosave, choose **Download autosave copy** on the start
screen. You can also choose a date under **Patch → Export autosave copy**. Downloading
leaves the current patch alone. If den-kit cannot keep a copy locally, it leaves the
original untouched and turns off autosave. Use **Patch → Export** to keep new work.

Export your current work before importing a copy.
The copy carries the original patch and available files, without a playable build. It may
need the version of den-kit that saved it. If the record is too damaged to identify a
patch, you can save the original text for manual recovery.

The editor shows the import step and the file count while it saves the contents. New,
Import and Share are unavailable during the import. If reading or saving the files times out,
your current work stays open and you can try the import again. If you undo or redo a work
replacement during the import, den-kit keeps the work you switched to.

If the patch structure is missing or damaged, den-kit refuses the import and keeps your
current work. If only a module or cable is damaged, den-kit opens the work and reports the repair.
A work holds up to 1,000 modules, including those inside parts. Edits that exceed the limit
are refused as a whole. When opening a work, den-kit reads the first 1,000 module entries
in file order and reports how many it left out.

If den-kit's storage has lost the contents of some of a work's files, den-kit names
them when it opens the work. Those files do not show or play, and an exported work
file leaves them out and says which; the rest of the work exports as usual.

The desktop app stores its data in `%APPDATA%\den-kit` on Windows and
`~/Library/Application Support/den-kit/` on macOS. Its local server uses port `5247`;
if another process occupies that port, close it before opening den-kit.

## Playing a work outside den-kit

A work file is a ZIP archive. Its `build/` folder is the playable build: a web page that
plays the work without den-kit, with its plugin screen, sound and assets. Put the folder on
a static web server that uses https, or one on your own computer opened from localhost, and
open its `index.html`: browsers play the page's sound only there, and not when `index.html`
is opened as a file. Click the page to start the sound, then play
with the computer keys, a MIDI controller or the controls. Moving a control changes only
that page, never the work. The page's own files are in `build/player/`, apart from the
work's assets in `build/assets/`, so no file of a work takes the place of one of the page's.

Code parts run from another origin than the page, so that a part cannot reach the page.
Serve `build/parts/` from a second origin, such as another host name or port, and add its
address to the page's address: `index.html?parts=https://parts.example.com/`. den-kit builds
the code parts when you export or share. If the code tools cannot run or the project
changes during the build, the exported file leaves out the built code parts and
den-kit tells you. [Sharing](#sharing-a-work) stops instead.

## Recording a work

**Rec** in the toolbar records the work as you play it. Choose what to record, press
**Start**, play, and press the red button that shows the time to stop. den-kit then saves
the file under the work's name; the desktop app asks where.

- **Audio** records the sound alone as a WAV file (48 kHz, 32-bit float): the samples den-kit
  sends to the speakers, unchanged.
- **Window** records a video of den-kit's whole window with the sound.
- **UI** records a video of the plugin screen alone with the sound. It goes on while you look
  at Sound or Code, and the UI stays in Play until you stop.

A video is an MP4 file (H.264 and AAC, 30 frames a second, at most 1920 × 1200) and carries a
small den-kit mark in a corner unless you clear **den-kit mark** before you start. While you
choose, a frame on the screen shows what the video will hold. A video holds it at up to twice
the size it has on the screen: for a large, sharp video of the UI, give the plugin screen room
before you start. In a browser, the browser first asks to share the tab: choose this tab,
because den-kit records only its own screen.

## Custom code parts

A code part draws part of the plugin screen. Open **Code** to edit its source files
and run commands in the work's web project. The [code-part guide](../pod-template/AGENTS.md)
and the [API definitions](../pod-template/src/kit/index.ts) describe how to write one.

Copy a code part and paste it in another work, or save its face to **My parts**
and place it there. My parts exports include the code. If a different part has the
same name, the incoming part gets a new name. One Undo removes the whole edit.

den-kit follows literal relative imports under `src/`, local `@import` and `url()`
paths in stylesheets, package imports with a version in `package.json`, and
literal `kit.asset('assets/…')` paths. Check paths built at run time yourself.
If a required file is missing or a dependency conflicts, fix it in **Code** and
copy or save again. Only place code you trust. It can use
the network and devices you already allowed for the receiving work.

Code tools run in BrowserPod without an account or key. On first use, den-kit
downloads the runtime and installs the project's packages.

Each work displays its code parts from its own address. A service worker reads the
preview and its assets from your device. Closing the work clears that address's
temporary storage. The saved work stays in den-kit.

Open **Code** → **Network and devices for code parts** to see blocked connections
and allow the addresses, microphone, camera or MIDI access the work needs.
These choices stay on this computer. New works, starters and imports begin
with fresh permissions. Undo returns to the previous work and its permissions.
Click a code part to let it play sound.

Saving a source file or keeping a terminal edit rebuilds the preview. If you change
`package.json`, den-kit installs the dependencies once the work accepts the edit.
If installation fails, correct the file or use Undo to restore the last working version.
While the code tools are stopped, the editor can display the last successful build.

## Known limitations

- BrowserPod needs recent WebAssembly features.
- Only one window or tab can use the same autosave at a time. To switch tabs,
  close the first one and reload the other.
- In a browser, a change made just before the page closes or reloads can be lost when the
  work's text files hold tens of megabytes: the browser does not always finish so large a
  save as the page goes away.
- Each work has its own project disk. Starting a new work can take time while
  den-kit installs its packages. You can keep editing the patch during setup.
- The code tools reach the internet only while den-kit installs the packages
  in `package.json`; commands in the project have no network. While den-kit
  installs, everything running in the project stops, and the code parts' preview
  comes back after.
- A code part loads scripts only from its work's own address, but what it fetches
  from an address you allowed it can still run as WebAssembly or in a worker of its
  own.
- While a code part has keyboard focus, its code can trigger den-kit shortcuts
  such as Undo. Click outside the part to return the keyboard to den-kit.
- In a playable build, canvas drawing code can load code from the network with
  dynamic `import()` unless the server sends the canvas worker's script with its
  policy (`src/screen/canvas-policy.ts`).
- MIDI plays notes only: the sustain pedal, other controllers and pitch bend do nothing.
- The Sampler and a codebox's `audio()` use the first 4,194,304 samples of a file (about
  87 seconds). `bytes()` reads the first 64 KB.
- An added file's name keeps only ASCII letters, digits, spaces and `_ . @ + -`, and its
  extension: `キック.wav`, named only in Japanese, becomes `file.wav`.
- Works do not export as DAW plugins.
- A recording holds den-kit's own sound and screen: no microphone, no other app, and not the
  sound a code part plays on its own. It stops at 10 minutes.
- A video needs the computer's own H.264 and AAC encoders
  ([troubleshooting](troubleshooting.md#a-video-cannot-be-recorded)). Audio records everywhere.
