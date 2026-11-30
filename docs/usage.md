# Using den-kit

den-kit runs as the macOS app or in a current version of Chrome. The Plugin view is an
instrument's interface inside den-kit.

Click the start overlay to enable audio and MIDI.

**Settings** → **Theme** changes how den-kit looks. Each work's plugin screen keeps its own
look.

## The macOS app

Use **Settings** (`⌘,`) in the app to sign in to ChatGPT and choose a model and
reasoning effort. ChatGPT sign-in is required for AI requests, which use the signed-in
account's ChatGPT plan. BrowserPod is required and configured by the build: app users do
not enter a separate key.

The desktop app's interface is in English, and it bundles only English localizations, so menus and dialogs provided by macOS and Chromium
also appear in English.

Installed from a release, den-kit downloads new versions in the background and installs
them the next time you quit, or when you choose **Restart now** in Settings. Your work is
saved first. The app never restarts on its own and does not offer **Restart now** during
an AI request. Updates install only when den-kit is in the Applications folder; anywhere
else, the app offers to move itself there.

**Help** → **Licenses** shows den-kit's license and the licenses of the software it
includes.

## Help improve den-kit

On its first launch, the macOS app from a release asks what den-kit may send to Escentier,
with a box for each kind of data and none of them checked: den-kit sends only what you choose.
**Settings** changes your answers at any time. A build from source asks nothing and sends
nothing.

**Usage data** is a record of each thing in the table below, made only while you allow usage
data: what happened before that is never recorded. A record says what happened, when (UTC),
how long it took when it takes time, and the values the table lists. A value is a number,
true or false, or one word from a list in den-kit's own code, so a record has no place for
anything you typed or named. Records go out with:

- a random ID for this install, made when you allow usage data;
- a random ID for each launch (allowing usage data again starts a new one), and each record's
  number within it;
- a random ID for the work a record happened in. den-kit keeps it beside its own records, not
  in the work or its file, so it says nothing about a work you share;
- den-kit's version, the OS and the CPU type.

| Record                          | When                                                                                                                                                            | Values                                                                                                                                                                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.start`                     | Recording begins: den-kit opens, or you allow usage data                                                                                                        | `first`: den-kit opened without a saved work (the very first launch); `open_ms`: how long den-kit had been open                                                                                                                                                                        |
| `app.stop`                      | den-kit closes                                                                                                                                                  | `open_ms`: how long den-kit was open                                                                                                                                                                                                                                                   |
| `app.active`                    | The end of each minute in which you clicked, pressed a key or played a note, sound came out, or a code part moved a value                                       | `front_ms`: how long den-kit's window was in front; `inputs`: clicks and key presses, never which; `notes`: notes played; `sound_ms`: how long sound came out; `part_moves`: values code parts moved by themselves                                                                     |
| `usage.dropped`                 | Recording begins after records were deleted unsent because too many waited                                                                                      | `records`: how many                                                                                                                                                                                                                                                                    |
| `view.show`                     | Recording begins, and the view on screen changes                                                                                                                | `view`: patch, plugin, code or project; `edit`: the Plugin view is in Edit mode; `full`: the plugin fills the screen                                                                                                                                                                   |
| `start.show`                    | The start screen shows                                                                                                                                          | `first`: by itself, on the very first launch                                                                                                                                                                                                                                           |
| `work.start`                    | You start a work in place of the open one                                                                                                                       | `how`: prompt, example, sound, part, empty or import; `example` and `look`: which showcase work, and whose look it wears; `sound`: which starter sound                                                                                                                                 |
| `edit`                          | A change to the work: one for each of your changes that undo takes back in one step (a drag is one, with how long it took), and one for each change of the AI's | `by`: person or ai; how many operations of each kind: `add_node`, `remove_node`, `add_edge`, `remove_edge`, `set_value`, `set_config`, `set_field`, `set_doc`, `set_size`, `add_element`, `remove_element`, `set_element`, `set_ui`, `add_part`, `remove_part`, `set_part`, `set_file` |
| `module.add`, `module.remove`   | A change adds or removes a module                                                                                                                               | `module`: its type in den-kit's catalog, or other                                                                                                                                                                                                                                      |
| `element.add`, `element.remove` | A change adds something to the plugin screen or removes it                                                                                                      | `kind`: text, shape, image, svg, led, canvas or code                                                                                                                                                                                                                                   |
| `value.set`                     | A change sets an input's value or a module's setting                                                                                                            | `what`: value or setting; `module`: the module's type; `input`: the input's or setting's name in den-kit's catalog, left out for the inputs of a part or a codebox, which you name                                                                                                     |
| `asset.add`                     | A change adds a file to the work                                                                                                                                | `kind`: image, font, audio, video or other; `bytes`: its size                                                                                                                                                                                                                          |
| `undo`, `redo`                  | You undo or redo a step                                                                                                                                         | `by`: whose change it was (person, ai, part or other); `start`: it was the start of a work                                                                                                                                                                                             |
| `sound.compile`                 | den-kit compiles the work's sound, with how long it took                                                                                                        | `status`: ok, error, timeout, superseded, crashed or disposed; `modules`: how many modules the work has; `bytes`: the size of the compiled sound                                                                                                                                       |
| `audio.state`                   | Recording begins, and audio starts, stops or fails                                                                                                              | `state`: off, starting, running, suspended or error                                                                                                                                                                                                                                    |
| `midi.state`                    | den-kit asks for MIDI, the number of connected MIDI inputs changes, and recording begins after either                                                           | `state`: on, denied or unsupported; `inputs`: how many MIDI inputs are connected                                                                                                                                                                                                       |
| `ai.state`                      | Recording begins, and the AI's state changes                                                                                                                    | `state`: off, starting, ok, login or error                                                                                                                                                                                                                                             |
| `ai.request`                    | A request to the AI, with how long it took                                                                                                                      | `status`: applied, reply, stopped or failed, or unavailable for a request that could not be sent; `via`: typed or voice; `attached`: how many things were attached; `sketch`: a sketch went with it; `agents`: how many sub-agents worked on it; `tools`: how many tool calls it made  |
| `ai.add`                        | You add to a request while it runs                                                                                                                              | `via`, `attached` and `sketch`, as for a request                                                                                                                                                                                                                                       |
| `ai.tool`                       | A tool call of the AI's, with how long it took                                                                                                                  | `tool`: den-kit's name for the tool, or other; `ok`: it succeeded; `sub`: a sub-agent made it                                                                                                                                                                                          |
| `workspace.state`               | Recording begins, and the workspace that runs a work's code parts changes state                                                                                 | `state`: off, unavailable, booting, syncing, installing, starting, ready or failed                                                                                                                                                                                                     |
| `work.export`                   | You export a work, with how long it took                                                                                                                        | `ok`: it worked; `bytes`: the size of the work file; `modules`: how many modules the work has; `playable`: the file holds a playable build                                                                                                                                             |
| `work.import`                   | You import a work file, with how long it took                                                                                                                   | `ok`: den-kit took it; `bytes`: the size of the file; `modules`: how many modules the work has; `repairs`: how many things den-kit repaired while reading it                                                                                                                           |
| `settings.change`               | You choose a theme, or save the AI's model and effort                                                                                                           | `item`: theme or ai; `theme`: the theme you chose                                                                                                                                                                                                                                      |

A record that is part of another says which: the records of what a change added, removed
and set are part of its `edit`, a tool call is part of its `ai.request`, and a change of the
AI's is part of the tool call that made it.

Usage data never includes your works, code, sounds, images, AI conversations, the names or
places of files, or sign-in details. Records wait in the app's data folder, at most 20,000 of
them (past that, the oldest are deleted), and go to Escentier together: about a minute after
they are made and when den-kit closes, or later when they could not be sent. Turning usage
data off deletes the records that wait, lets go of the install's ID, and asks Escentier's
receiver to delete what was sent with it; allowing usage data again makes a new ID. Settings
shows the ID, and the email address to write to with the ID to see or delete the usage data
sent with it.

## Basic workflow

1. Choose an example on the start screen, or open a new work.
2. In **Patch**, add modules from the palette or press `Tab` to search. Drag an
   output to an input to connect them. Turn unconnected input knobs to change
   the sound without recompiling.
3. Play with the on-screen keyboard, a MIDI controller, or the labeled computer
   keys. `Z` and `X` change octaves; `⌘.` stops all notes.
4. Switch to **Plugin**, enter Edit mode, and arrange controls and decorations.
   Use “→ Plugin” in the patch inspector to expose an input as a control.
5. Type an AI request such as “add reverb” or “make a bass with a
   neon interface.” Selection attachments and sketches provide context.

Every natural-language request goes through the LLM. You can keep playing and editing
while AI works. `Esc` stops a request; applied changes remain available to undo. One AI
request, including the work of any sub-agents it starts, normally forms one undo step;
manual edits during that request keep their own undo steps. Each work has one
conversation: when you open the work again, the next request goes on from it. Loading a
starter over the work starts a new conversation.

## Common shortcuts

These shortcuts apply outside text inputs. The table uses macOS key names.

| Shortcut                          | Action                                        |
| --------------------------------- | --------------------------------------------- |
| `Enter` / `⌘K`                    | Focus the AI input.                           |
| `⌥⌘E`                             | Switch between Patch and Plugin.              |
| `⌘E`                              | Switch the Plugin view between Play and Edit. |
| `⇧⌘F`                             | Toggle the full-screen Plugin view.           |
| `⌘Z` / `⇧⌘Z` or `⌘Y`              | Undo / redo.                                  |
| `⌥⌘N`                             | Open the start screen for a new work.         |
| `⌥⌘K` in Plugin Edit mode         | Look the plugin over (✓ Check).               |
| `⌘A`                              | Select all.                                   |
| Arrow keys / `Shift` + arrow keys | Move the selection / use larger steps.        |
| `⌘C` / `⌘V` / `⌘D`                | Copy / paste / duplicate.                     |
| `Delete`                          | Delete the selection.                         |
| `⌘G` / `⇧⌘G` in Patch             | Create / unpack a part.                       |
| `⇧Space` in Plugin Edit mode      | Add a control, decoration, or code part.      |
| `P` in Patch or Plugin            | Sketch over the view for an AI request.       |
| `⌘J`                              | Show or hide the AI panel.                    |

## Sounds from files

Add an audio file as an asset, then add a **Sampler** module and choose the file under
**Files** in the inspector. The Sampler plays the file each time its gate opens (in a
voice, on each note), or loops it while the gate is open. Choosing another file does not
recompile. A codebox reads assets with `import { audio, bytes } from '@den-kit/assets'`,
naming each file by its path written out, such as `audio('assets/kick.wav')`.

## Saving and backups

Works and assets autosave locally. Use the **Patch** menu to export a work file
(`.denkit`) or import one. A work file carries the work and the contents of its
files, so it opens on another computer; use it for backups. It also carries the
work's playable build when den-kit can make one. A file may hold at most 100 MB
(a text file 1 MB), and a work at most 2,000 files and 500 MB together.

The macOS app stores its data in
`~/Library/Application Support/den-kit/`. Its local server uses port `5247`;
if another process occupies that port, close it before opening den-kit.

## Playing a work outside den-kit

A work file is a ZIP archive. Its `build/` folder is the playable build: a web page that
plays the work without den-kit, with its plugin screen, sound and assets. Put the folder on
a static web server and open its `index.html`. Click the page to start the sound, then play
with the computer keys, a MIDI controller or the controls. Moving a control changes only
that page, never the work.

Code parts run from another origin than the page, so that a part cannot reach the page.
Serve `build/parts/` from a second origin, such as another host name or port, and add its
address to the page's address: `index.html?parts=https://parts.example.com/`. den-kit builds
the code parts when it exports the work; when the project tools cannot run, or the project
changes while den-kit builds them, the work file has no code parts and den-kit says so.

## Custom code parts

A code part is part of the plugin screen written in code, in the web project that the
Project workspace keeps for each work. The [code-part guide](../pod-template/AGENTS.md)
and the [API definitions](../pod-template/src/kit/index.ts) describe how to write one.

A code part runs in a frame at the work's own address. It reaches nothing else unless
you allow it: a work lists the addresses its code parts need, each with a reason (the
AI can add to the list), and **Network and devices for code parts** in the Project tab
allows them, and the microphone, camera and MIDI, for that work on this computer. What
you allow is not saved in the work, so a work you receive asks again. A code part makes
no sound until you click it. While the project tools are not running, the macOS app shows
code parts as den-kit last built them, when the work was exported or imported, if their
files have not changed since.

## Known limitations

- BrowserPod needs recent WebAssembly features.
- A work opens in one den-kit window at a time. Each work has its own project
  disk, and a window's project tools are for the work they started with: to use
  them with another work, reopen den-kit with that work open.
- The project tools reach the internet only while den-kit installs the packages
  in `package.json`; commands in the project have no network. While den-kit
  installs, everything running in the project stops, and the code parts' preview
  comes back after.
- A code part loads scripts only from its work's own address, but what it fetches
  from an address you allowed it can still run as WebAssembly or in a worker of its
  own.
- Canvas drawing code runs in a Worker with APIs such as `fetch` disabled, but
  dynamic `import()` still loads code from the network: in the macOS app only
  from BrowserPod's hosts and the addresses allowed for the work, in a browser
  from anywhere.
- The Sampler and a codebox's `audio()` use the first 65,536 samples of a file (about
  1.4 seconds), and the Sampler plays them in mono. `bytes()` reads the first 64 KB.
- Works do not export as DAW plugins.
