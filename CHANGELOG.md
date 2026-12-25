# Changelog

Each release pull request adds a dated version section here (`## X.Y.Z — YYYY-MM-DD`);
[RELEASE.md](RELEASE.md#prepare-a-release) says where its entries come from.

## 0.13.1 — 2026-12-25

- Zoom in on some modules in **Sound**, go to **UI** or **Code** and come back: the patch is
  where you left it, at the same zoom. ([#354](https://github.com/yuichkun/den-kit/pull/354)) 🚀 by @yuichkun
- **Assets** has more room for the list of your files. The address field opens from
  **From URL**, and a file's credits from **Source and licence**. The search and the type
  filter appear once the work has files. ([#326](https://github.com/yuichkun/den-kit/pull/326)) 🚀 by @BINGE-japan
- A note played right after you stop the sound with `⌘.` (`Ctrl+.` on Windows) always sounds,
  in den-kit and in exported works. A work you exported or shared earlier behaves as before
  until you export or share it again. ([#361](https://github.com/yuichkun/den-kit/pull/361)) 🚀 by @yuichkun
- In the app, the feedback form opens without waiting a second or more while a work moves on
  the screen, and on a slow computer it no longer comes without its **Screenshot**. Pictures
  for the AI and link previews no longer wait that second either. ([#364](https://github.com/yuichkun/den-kit/pull/364)) 🚀 by @yuichkun
- **See everything that is sent**, in the question about data and in **Settings**, opens the
  list of the version you use. ([#365](https://github.com/yuichkun/den-kit/pull/365)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.13.1-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.13.1-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. The server now also passes that handler `share`, the origin that share links
  open, and `app`, the `https` page that **Get the app** opens. The handler throws when a
  value is left out: pass `null` for `work`, `account`, `app` or `data` to offer none. Use
  `den-kit-0.13.1-web.zip.sha256` to verify the download. ([#365](https://github.com/yuichkun/den-kit/pull/365)) 🚀 by @yuichkun

## 0.13.0 — 2026-12-24

Tell us what went wrong or what you wish for without leaving den-kit, and open a work with a
double-click in Finder. ([#351](https://github.com/yuichkun/den-kit/pull/351), [#349](https://github.com/yuichkun/den-kit/pull/349)) 🚀 by @yuichkun

### Feedback

- The flag at the right end of the toolbar opens a form beside your work, in the app and in a
  browser. Write what happened or what you wish for, and choose **Send**. Sending needs an
  account. ([#351](https://github.com/yuichkun/den-kit/pull/351)) 🚀 by @yuichkun
- The form lists what goes with your text: your work, its AI chat and, in the app, a picture
  of the window. Take a check mark off to leave that out. **Diagnostics included** shows what
  den-kit adds about itself, your device and the work. ([#351](https://github.com/yuichkun/den-kit/pull/351)) 🚀 by @yuichkun
- You can also ask the AI to write the feedback. It puts a draft in the form, and you read it
  and send it yourself. ([#351](https://github.com/yuichkun/den-kit/pull/351)) 🚀 by @yuichkun

### Work files

- On a Mac, double-click a `.denkit` file in Finder to open it in the desktop app, including
  files exported by earlier versions. den-kit asks first when it would replace your work. ([#349](https://github.com/yuichkun/den-kit/pull/349)) 🚀 by @yuichkun
- den-kit opens one file at a time. If you open another meanwhile, a notice names it and asks
  you to try again. ([#349](https://github.com/yuichkun/den-kit/pull/349)) 🚀 by @yuichkun
- Work files get den-kit's icon in Finder. After this update, Finder may keep showing a page
  with a question mark until it starts again, for example after you restart your Mac. A
  double-click opens the file either way. ([#349](https://github.com/yuichkun/den-kit/pull/349)) 🚀 by @yuichkun

### Panels and the keyboard

- Click a module in **Sound** while **Assets** is open, and its settings are there: the
  sidebar switches to the **Inspector**. Dragging a module or turning a knob on it leaves
  **Assets** open. ([#356](https://github.com/yuichkun/den-kit/pull/356)) 🚀 by @yuichkun
- The keyboard along the bottom folds away with the arrow at its left end or `⇧⌘K`
  (`Ctrl+Shift+K` on Windows), and opens again from the piano icon left there. The computer
  keys and a MIDI controller go on playing, and den-kit remembers how you left it. ([#357](https://github.com/yuichkun/den-kit/pull/357)) 🚀 by @yuichkun
- In a browser, the theme, the output settings and the panels stay as you left them. They used
  to go back to their defaults at the second restart. ([#357](https://github.com/yuichkun/den-kit/pull/357)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.13.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.13.0-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. Use `den-kit-0.13.0-web.zip.sha256` to verify the download.

## 0.12.0 — 2026-12-23

den-kit now shows what it is doing while you wait. When sharing, importing, recording or
another step stalls, it stops waiting and tells you how to try again. ([#342](https://github.com/yuichkun/den-kit/pull/342), [#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan

### Sharing

- **Share** shows the current step and how many files are uploaded. **Cancel** stops it
  during preparation or upload, and an existing link keeps its previous version. ([#342](https://github.com/yuichkun/den-kit/pull/342)) 🚀 by @BINGE-japan
- Sharing now stops before the upload when a file is missing or a code part cannot be built,
  and says what to fix. **Export** still saves a copy and lists what it left out. ([#342](https://github.com/yuichkun/den-kit/pull/342)) 🚀 by @BINGE-japan

### Sound

- **Zoom − / +** in the lower left of **Sound** changes the patch's scale. Hover over a button
  to see its keyboard shortcut. ([#340](https://github.com/yuichkun/den-kit/pull/340)) 🚀 by @BINGE-japan
- On a slow connection, the first sound no longer fails because the sound compiler takes
  longer than 20 seconds to download: den-kit waits up to two minutes for it. ([#332](https://github.com/yuichkun/den-kit/pull/332)) 🚀 by @BINGE-japan

### AI and code

- When a request can be read in more than one way, the AI may ask you about it before it
  changes your work. ([#346](https://github.com/yuichkun/den-kit/pull/346)) 🚀 by @yuichkun
- If AI stops responding, choose **Reconnect AI**. If earlier messages do not load, choose
  **Retry** in the AI panel. ([#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan
- If the code tools stall, **Retry code tools** starts them again and keeps your saved edits. ([#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan

### Importing, recording and updates

- **Import** shows its step and file count. If it times out, your current work stays open. ([#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan
- **Audio** can be recorded while den-kit checks whether this computer can record video, and
  when that check fails. If the picture stops during a recording, den-kit stops and tries to
  save what it captured. ([#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan
- If an update takes too long, **Settings** → **Updates** says so. It may still finish in
  the background. ([#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan
- In a browser, **Settings** shows den-kit's version. ([#331](https://github.com/yuichkun/den-kit/pull/331)) 🚀 by @BINGE-japan
- A shared or exported work names the files it could not load. ([#344](https://github.com/yuichkun/den-kit/pull/344)) 🚀 by @BINGE-japan

### Downloads

- **Windows x64** — The `den-kit-0.12.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.12.0-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. Use `den-kit-0.12.0-web.zip.sha256` to verify the download.

## 0.11.1 — 2026-12-21

A crash report also names the environment it comes from, such as `production` for the apps of
this release, so that reports from den-kit's test builds are never mistaken for yours.
[Everything a crash report holds](https://github.com/yuichkun/den-kit/blob/main/docs/usage-data.md#crash-reports)
is listed with the rest of what den-kit sends. ([#338](https://github.com/yuichkun/den-kit/pull/338)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.11.1-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.11.1-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. Beside the page, work and account origins, the server can pass that handler
  `data`: who receives the data, the email address for questions about it, the address of the
  privacy policy, and for crash reports the Sentry DSN with the name of the server's
  environment, `{ dsn, environment }`, or `null`. A DSN alone is refused. Without `data` the
  browser editor asks nothing and sends nothing. Usage data goes to the account service. Use
  `den-kit-0.11.1-web.zip.sha256` to verify the download. ([#338](https://github.com/yuichkun/den-kit/pull/338)) 🚀 by @yuichkun

## 0.11.0 — 2026-12-20

den-kit now asks once whether it may send **usage data** and **crash reports** to help improve
it. Both boxes start empty. It sends nothing before you answer, and nothing you did not turn on. ([#335](https://github.com/yuichkun/den-kit/pull/335)) 🚀 by @yuichkun

- The question names who receives the data, and links to their privacy policy and to
  [everything that is sent](https://github.com/yuichkun/den-kit/blob/main/docs/usage-data.md). ([#335](https://github.com/yuichkun/den-kit/pull/335)) 🚀 by @yuichkun
- **Settings** → **Data** shows your answer and changes it at any time. It also shows the ID
  your usage data carries, so that you can ask for a copy of your data. Turning off usage data
  deletes the usage data already sent. ([#335](https://github.com/yuichkun/den-kit/pull/335)) 🚀 by @yuichkun
- While you are signed in, the answer belongs to your account: every device where you sign in
  follows it, and says so when signing in turns sending on. ([#335](https://github.com/yuichkun/den-kit/pull/335)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.11.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.11.0-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. Beside the page, work and account origins, the server can pass that handler
  `data`: who receives the data, the email address for questions about it, the address of the
  privacy policy, and a Sentry DSN or `null`. Without `data` the browser editor asks nothing
  and sends nothing. Usage data goes to the account service. Use
  `den-kit-0.11.0-web.zip.sha256` to verify the download. ([#335](https://github.com/yuichkun/den-kit/pull/335)) 🚀 by @yuichkun

## 0.10.1 — 2026-12-20

- In **Sound**, Shift+1 right after adding a module brings that module into view too. ([#329](https://github.com/yuichkun/den-kit/pull/329)) 🚀 by @yuichkun
- While the code tools are preparing, the Code view no longer shows **Start code tools**,
  which did nothing then. It still shows the button before they start, and
  **Retry code tools** after a failure. ([#329](https://github.com/yuichkun/den-kit/pull/329)) 🚀 by @yuichkun
- In a browser, a change you make just as the page closes or reloads is kept in one more
  case: when it comes right after another save, while den-kit is clearing out what earlier
  pages left. ([#329](https://github.com/yuichkun/den-kit/pull/329)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.10.1-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.10.1-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. When a server opens the share player with `?played=` and an address on the
  player's own origin, the player posts there once, with nothing in it, the first time its
  sound starts, so that the server can count plays. Use `den-kit-0.10.1-web.zip.sha256` to
  verify the download. ([#333](https://github.com/yuichkun/den-kit/pull/333)) 🚀 by @yuichkun

## 0.10.0 — 2026-12-18

In a browser, a change you make just before the page reloads or closes is kept,
even while a large save before it is still being written. A change made then can
still be lost when the work's text files hold tens of megabytes (see
[Known limitations](https://github.com/yuichkun/den-kit/blob/main/docs/usage.md#known-limitations)). ([#325](https://github.com/yuichkun/den-kit/pull/325)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.10.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.10.0-web.zip` includes the browser editor, the
  handler that serves it (`server/page.js`), the share player and the files for serving
  code parts. The server now passes its page, work and account origins to that handler,
  which sends the editor's headers: the ZIP no longer includes `_headers`. Use
  `den-kit-0.10.0-web.zip.sha256` to verify the download. ([#327](https://github.com/yuichkun/den-kit/pull/327)) 🚀 by @yuichkun

## 0.9.0 — 2026-12-16

Record your work as you play it. Click **Rec** in the toolbar, choose what to
record, press **Start**, play, and press the red button that shows the time to
stop. den-kit saves the file under the work's name; the desktop app asks where. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun

- **Audio** records the sound alone as a WAV file. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun
- **Window** records a video of den-kit's whole window with the sound. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun
- **UI** records a video of the plugin screen alone with the sound. It goes on
  while you look at Sound or Code, and the UI stays in Play until you stop. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun
- What this computer cannot record is greyed out, with the reason under it. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun
- A recording holds den-kit's own sound and screen, and stops at 10 minutes. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun

### Videos

- A video is an MP4 file. While you choose, a frame on the screen shows what
  it will hold. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun
- A video carries a small den-kit mark in a corner. Clear **den-kit mark**
  before you start to leave it off. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun
- For a large, sharp video of the UI, give the plugin screen room before you
  start.
- In a browser, the browser first asks to share a tab: choose this tab. ([#321](https://github.com/yuichkun/den-kit/pull/321)) 🚀 by @yuichkun

### Toolbar

The toolbar no longer shows how long the last compile took, or "Nothing to
play". Errors are shown as before. ([#318](https://github.com/yuichkun/den-kit/pull/318)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.9.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.9.0-web.zip` includes the browser editor,
  share player and the files for serving code parts. Use `den-kit-0.9.0-web.zip.sha256`
  to verify the download.

## 0.8.0 — 2026-12-15

Settings is easier to find your way around. It has sections for **AI**,
**Appearance**, **Sound** and **Updates**, and shows the account you are
signed in with and the app version on the side. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun

- **AI** shows the connection in use first, with its model, **Thinking** and
  **Fast replies** inside it. A choice takes effect as soon as you make it;
  there is no Save button. You can change the model while the AI is working,
  and it applies from your next request. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun
- Other connected ways sit below it. Choose **Use** to switch to one.
  Ways you have not connected are listed under **Not connected**. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun
- The AI status in the editor names the model in use. Click it to open
  Settings. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun

### Models and web access

- Each connection's model list is fetched again when the app starts, so new
  models appear without reconnecting. GPT-6.3 Astra is available with a
  ChatGPT plan and an OpenAI API key, with **Fast replies** on an API key. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun
- Web search works with every OpenAI API model. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun
- With an Anthropic API key, the AI can read pages from URLs you paste into a
  request. ([#315](https://github.com/yuichkun/den-kit/pull/315)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.8.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.8.0-web.zip` includes the browser editor,
  share player and the files for serving code parts. Use `den-kit-0.8.0-web.zip.sha256`
  to verify the download.

## 0.7.0 — 2026-12-13

Adjust a value while you patch, then put it on your instrument's screen without
adding a module or cable. In **Sound**, click **+** in the inspector's **UI**
column. The module and its control in **UI** share one value. Click the faders
icon in the inspector to unpublish it. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun

- To feed the same number to several inputs, add a **Float** or **Int** from
  **Values** and connect it to each input. Drag the number or double-click to
  type. You can also play switches, buttons and XY pads directly in Sound. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun
- In **UI**, switch between a knob and a slider or between a switch and a
  button. Link an XY pad to two published parameters. You can hide their
  individual controls and still play them from the pad or from code. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun
- Duplicate a published control on its own to get an independent copy. Copy it
  with its source to keep the new pair linked. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun
- The Sound inspector puts the module description first. Open **How it works**
  for patching tips. In **Copies**, choose a count, preview a spread or draw
  the values for individual copies. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun

### MIDI keyboards and pads

After starting sound in the Mac or Windows app, you can play notes from a
MIDI keyboard or pad controller again. Code parts still need your permission
to use MIDI. ([#311](https://github.com/yuichkun/den-kit/pull/311)) 🚀 by @yuichkun

### Finding your way around

The editor tabs are **Sound**, **UI** and **Code**. Open **Code** for the files
and terminal formerly under **Project**. The read-only generated processor
viewer and its copy button are gone. **Patch** still opens the menu for
creating, importing, exporting and sharing works. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun

### File compatibility

This release opens v5 and v6 patches. Works with published input bindings,
linked XY pads, Sound-only controls or configured Float or Int modules save
as v6. Earlier versions of den-kit cannot open those files. If you need to
keep using an earlier version, export a backup before editing. Other patches
still save as v5. ([#308](https://github.com/yuichkun/den-kit/pull/308)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.7.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.7.0-web.zip` includes the browser editor,
  share player and the files for serving code parts. Use `den-kit-0.7.0-web.zip.sha256`
  to verify the download.

## 0.6.0 — 2026-12-13

Let anyone play your work in a browser. Choose **Patch → Share…** in the desktop
app or on [den-kit.app](https://den-kit.app) and sign in with Google if asked.
Your work stays private until you choose **Share**. The published copy can appear
in search results. ([#307](https://github.com/yuichkun/den-kit/pull/307), [#306](https://github.com/yuichkun/den-kit/pull/306)) 🚀 by @yuichkun

- Choose **Copy link** to share the address or **Open** to try it yourself.
  The dialog lists any missing assets or code parts. Your code parts' project
  files stay on your device. ([#307](https://github.com/yuichkun/den-kit/pull/307)) 🚀 by @yuichkun
- Saving locally leaves the shared copy alone. From the original work, choose
  **Update share** to put your edits at the same link. To disable the link,
  choose **Stop sharing** before replacing the work. ([#307](https://github.com/yuichkun/den-kit/pull/307)) 🚀 by @yuichkun
- **Settings → Account** shows your email and lets you sign out. You can create,
  play, save and export works and write code parts without signing in. AI
  connections are separate. ([#306](https://github.com/yuichkun/den-kit/pull/306)) 🚀 by @yuichkun

### Code parts in the browser

In a recent Chromium browser, the web editor displays saved code parts and
refreshes the preview when you edit them. Open **Project** →
**Network and devices for code parts** to see blocked connections and allow
individual sites.
Closing the work clears temporary preview data and keeps your saved work. ([#309](https://github.com/yuichkun/den-kit/pull/309)) 🚀 by @yuichkun

**Open works from sources you trust.** A code part in the browser can use WebRTC
even if you haven't allowed any connections. The desktop app restricts WebRTC.

### Downloads

- **Windows x64** — The `den-kit-0.6.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.6.0-web.zip` includes the browser editor,
  share player and the files for serving code parts. Use `den-kit-0.6.0-web.zip.sha256`
  to verify the download. ([#309](https://github.com/yuichkun/den-kit/pull/309)) 🚀 by @yuichkun

## 0.5.0 — 2026-12-13

Open **Assets** on the left and use **+** to add several sounds. You can listen
before placing anything on the patch. Each waveform scales to the sound's loudest
peak, so even quiet sounds are easy to recognise. ([#303](https://github.com/yuichkun/den-kit/pull/303)) 🚀 by @yuichkun

- Drag several sounds onto an empty spot in Patch to create one Sampler per sound.
  Drop one sound onto an existing Sampler to replace its file and keep its settings
  and cables. ([#303](https://github.com/yuichkun/den-kit/pull/303)) 🚀 by @yuichkun
- In a code part, use `await kit.assets.list({ type: 'audio' })` to list the work's
  sounds and `kit.assets.onChange(refresh)` to keep the list up to date, even on undo.
  See the [Assets guide](https://github.com/yuichkun/den-kit/blob/main/docs/usage.md#assets)
  if an older work doesn't have `kit.assets`. ([#303](https://github.com/yuichkun/den-kit/pull/303)) 🚀 by @yuichkun

### Downloads

- **Windows x64** — The `den-kit-0.5.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.
- **Web** — For web servers, `den-kit-0.5.0-web.zip` contains the browser editor,
  share player and sandbox. Use `den-kit-0.5.0-web.zip.sha256` to verify the download. ([#304](https://github.com/yuichkun/den-kit/pull/304)) 🚀 by @yuichkun

## 0.4.0 — 2026-12-13

Ask AI to build a stereo delay, then try “Keep the sound and give me an interactive
Three.js screen.” AI can write Code Parts again, and the **Project** workspace now
runs on Windows as well as Mac. You can undo a whole request in one step.

### Before you update

- **Export a backup with Patch → Export** if you use Design brief or Reference picture.
  Saving an older work in this version drops those settings. The pictures stay in
  Assets. You can still send pen sketches to AI, but **Lay under** is gone. ([#298](https://github.com/yuichkun/den-kit/pull/298)) 🚀 by @Sheena0417
- **Windows x64** — The `den-kit-0.4.0-win-x64.exe` installer is **unsigned**, so Windows
  may warn about an unknown publisher. **Mac** builds are signed and notarized.

### Working with AI and code

- ChatGPT, OpenAI API, Anthropic API and compatible Ollama models can edit project
  files, run commands, write Codeboxes, use My parts and import assets from public URLs. ([#294](https://github.com/yuichkun/den-kit/pull/294)) 🚀 by @yuichkun
- When you switch connections, choose whether to share earlier messages and tool
  results or start a new conversation. The start screen keeps your work and request
  while you wait for the first reply. Press `Esc` to cancel. Settings and the AI panel
  show ChatGPT plan usage when available. ([#294](https://github.com/yuichkun/den-kit/pull/294)) 🚀 by @yuichkun
- Project tools run in BrowserPod without an account or key. The first time you use
  them, den-kit downloads the runtime and packages. Each work has its own project
  files and permissions. You can switch works without restarting den-kit. ([#300](https://github.com/yuichkun/den-kit/pull/300)) 🚀 by @yuichkun
- Changing `package.json` installs dependencies and refreshes the preview. If installation
  fails, undo the edit to return to the working version. Long terminal logs leave room
  for your files. ([#301](https://github.com/yuichkun/den-kit/pull/301)) 🚀 by @yuichkun
- In **Plugin → Edit → Assets**, use **Import URL** to add a file yourself. If a site
  blocks the browser editor's download, import a local copy. ([#300](https://github.com/yuichkun/den-kit/pull/300)) 🚀 by @yuichkun

### Editing and saving

- Drag the inspector's right edge to resize it. Press `⌘B` on Mac or `Ctrl+B` on Windows
  to hide or show it. Patch and Plugin remember the same width and visibility. ([#298](https://github.com/yuichkun/den-kit/pull/298)) 🚀 by @Sheena0417
- In the Patch inspector, **+** adds a wired plugin control. **×** removes a dedicated
  control and its cable together. Option-click or Alt-click to keep the control.
  Shared and manually wired controls stay in place. ([#298](https://github.com/yuichkun/den-kit/pull/298)) 🚀 by @Sheena0417
- In Plugin Edit, a checkerboard shows transparency. Layer fills and effects, hover
  over a colour to see what uses it, and remove unused files from their thumbnails.
  Values inside knobs and sliders are easier to read. ([#298](https://github.com/yuichkun/den-kit/pull/298), [#292](https://github.com/yuichkun/den-kit/pull/292)) 🚀 by @Sheena0417 and @yuichkun
- Double-click a Comment to edit it on the patch. Click away to save or press `Esc`
  to cancel. ([#292](https://github.com/yuichkun/den-kit/pull/292)) 🚀 by @yuichkun
- If an autosave won't open, choose **Download autosave copy** on the start screen
  or **Patch → Export autosave copy**. A badly damaged record downloads as plain text.
  If den-kit cannot keep a backup, it turns off autosave to protect the original.
  Use **Patch → Export** to save new work. ([#292](https://github.com/yuichkun/den-kit/pull/292)) 🚀 by @yuichkun
- Settings shows the build's short Git commit beside the version. Hover for the full
  hash. The About panel also shows the short commit. ([#299](https://github.com/yuichkun/den-kit/pull/299)) 🚀 by @yuichkun

### Sound

- New Samplers fade out over 5 ms to soften clicks on key-up. Set **Release (ms)** to
  zero for an immediate stop. Older Samplers without this setting keep their immediate
  stop. A connected **done** signal on Voice Mix still decides when a voice ends. ([#293](https://github.com/yuichkun/den-kit/pull/293)) 🚀 by @yuichkun
- Delay / Chorus, Ping-Pong Delay and Flanger warn when a fixed time setting leaves
  only dry audio. Drive explains how to remove DC offset from its asymmetric curve. ([#293](https://github.com/yuichkun/den-kit/pull/293)) 🚀 by @yuichkun

## 0.3.0 — 2026-12-12

den-kit comes to Windows. There are ten new works to play, a Step Sequencer for building
beats, and four ways to connect an AI assistant. To try the sequencer, drop a drum sound
on the patch, connect a row to the new Sampler's **gate**, and press a few steps.

### Installing and updating

- **Windows x64** — Download `den-kit-0.3.0-win-x64.exe` from this release. The installer
  is **unsigned**, so Windows may warn about an unknown publisher. It installs for your
  account. Future updates download in the background and install when you quit or choose
  **Restart now** in Settings. ([#281](https://github.com/yuichkun/den-kit/pull/281), [#296](https://github.com/yuichkun/den-kit/pull/296)) 🚀 by @Sheena0417 and @yuichkun
- **Mac** — Open the signed and notarized app's `arm64` disk image for Apple silicon or
  `x64` for Intel. Keep den-kit in Applications for automatic updates.
- **Before updating**, export a backup of your work from the Patch menu. When opening
  large works, den-kit reads up to 1,000 modules including those inside parts, 500 plugin
  elements and 2,000 files. It reports anything left out. ([#275](https://github.com/yuichkun/den-kit/pull/275), [#278](https://github.com/yuichkun/den-kit/pull/278), [#273](https://github.com/yuichkun/den-kit/pull/273)) 🚀 by @Sheena0417
- **Windows project support** — The Project workspace is unavailable in this version.
  Saved code parts can display an existing build. When you export on Windows, the
  `.denkit` file keeps the source, but its playable web page omits the code parts.
  Use the Mac app to build them. ([#281](https://github.com/yuichkun/den-kit/pull/281)) 🚀 by @Sheena0417

### New sounds and ways to play

- Drag the filter peak in **Contour**, tune the seven saws of **Septet**, sing over
  **Tonic** or tap **Shape Drums**. Try **Echo Line**, **Yield** and **Low Res** on an
  input, or let **Tide Bells**, **Rain Field** and **Exhale** play on their own.
  These replace Afterglow, Lullaby Box, Ember Fuzz, Nebula and Neon Sweep on the start
  screen. **Empty** connects both input channels straight to the output. ([#49](https://github.com/yuichkun/den-kit/pull/49), [#56](https://github.com/yuichkun/den-kit/pull/56)) 🚀 by @yuichkun
- Drop several audio files to make a Sampler for each. Samplers have separate left,
  right and mono outputs. A Sampler or a codebox using `audio()` plays up to about
  87 seconds per file, including in exported players. ([#63](https://github.com/yuichkun/den-kit/pull/63), [#61](https://github.com/yuichkun/den-kit/pull/61), [#212](https://github.com/yuichkun/den-kit/pull/212)) 🚀 by @yuichkun
- **Step Sequencer** plays sixteenth notes. Set the tempo and swing, change the number
  of rows and steps in the inspector, and edit the pattern as it plays. ([#60](https://github.com/yuichkun/den-kit/pull/60)) 🚀 by @yuichkun
- Sound starts with less delay. Loud patches reach the clipper directly. In **Settings**
  → **Sound**, you can change output clipping and automatic muting. Both start on and
  carry over to exported players. **Glide** smooths parameter jumps and **Voice In**
  can fade a retriggered note to avoid clicks. ([#55](https://github.com/yuichkun/den-kit/pull/55), [#234](https://github.com/yuichkun/den-kit/pull/234), [#109](https://github.com/yuichkun/den-kit/pull/109), [#107](https://github.com/yuichkun/den-kit/pull/107)) 🚀 by @yuichkun and @Sheena0417
- Press `Ctrl+.` on Windows or `⌘.` on Mac to stop all sound, even in Settings or on the
  start screen. Unplugging a MIDI controller releases its notes. A mono signal on the
  left input of Ping-Pong Delay now echoes on alternating sides. ([#200](https://github.com/yuichkun/den-kit/pull/200), [#289](https://github.com/yuichkun/den-kit/pull/289), [#87](https://github.com/yuichkun/den-kit/pull/87), [#226](https://github.com/yuichkun/den-kit/pull/226)) 🚀 by @yuichkun and @Sheena0417

### Working with AI

- In **Settings** → **AI connections**, choose your ChatGPT plan, an OpenAI API key,
  an Anthropic API key or a local Ollama model that supports tools. Each connection
  remembers its model settings. Fast mode costs more on supported OpenAI API models. ([#284](https://github.com/yuichkun/den-kit/pull/284)) 🚀 by @Sheena0417
- Set up a connection again after updating. Conversations and model settings from
  the earlier Codex integration do not carry over. Check which connection is in use
  before sending a request. Switching providers can share earlier messages from the
  same work with the new provider. ([#282](https://github.com/yuichkun/den-kit/pull/282), [#284](https://github.com/yuichkun/den-kit/pull/284)) 🚀 by @Sheena0417
- The assistant can edit synthesis modules, arrange built-in controls and check the
  sound and screen. **Some AI editing tools from 0.2.1 are unavailable in this release.**
  The assistant cannot write code parts or codeboxes, edit project files, run project
  commands or import files from URLs. You can still edit codeboxes by hand and add
  downloaded files as assets. ([#284](https://github.com/yuichkun/den-kit/pull/284)) 🚀 by @Sheena0417

### Editing and saving

- Double-click empty patch space to add a block. Drag a cable from its input to move
  or unplug it. Hold Shift while drawing a box to add to a selection. Large patches
  respond faster, and turning a knob keeps nearby controls in place. ([#228](https://github.com/yuichkun/den-kit/pull/228), [#194](https://github.com/yuichkun/den-kit/pull/194), [#237](https://github.com/yuichkun/den-kit/pull/237), [#185](https://github.com/yuichkun/den-kit/pull/185), [#295](https://github.com/yuichkun/den-kit/pull/295)) 🚀 by @Sheena0417 and @yuichkun
- Type values such as `10ms` or `50%` in the inspector. Grouping modules and moving
  controls onto the plugin keep existing connections and parameter values intact.
  Copy a Sampler to another work with its sound, or paste a part with its nested parts. ([#222](https://github.com/yuichkun/den-kit/pull/222), [#168](https://github.com/yuichkun/den-kit/pull/168), [#287](https://github.com/yuichkun/den-kit/pull/287), [#250](https://github.com/yuichkun/den-kit/pull/250), [#263](https://github.com/yuichkun/den-kit/pull/263)) 🚀 by @Sheena0417 and @yuichkun and @BINGE-japan
- Rotated faders follow their grooves. Copying plugin layers between works carries
  pictures, fonts and skins. Sketch notes can be edited and moved. Undo brings back
  erased marks, and leaving full screen returns to the view you were editing. ([#231](https://github.com/yuichkun/den-kit/pull/231), [#289](https://github.com/yuichkun/den-kit/pull/289), [#219](https://github.com/yuichkun/den-kit/pull/219), [#104](https://github.com/yuichkun/den-kit/pull/104), [#255](https://github.com/yuichkun/den-kit/pull/255)) 🚀 by @Sheena0417 and @yuichkun
- Autosave keeps up with continuously moving controls. A damaged patch is refused
  on import without replacing the open work. Missing files are named, and My parts
  reports a successful save only after storage accepts it. ([#251](https://github.com/yuichkun/den-kit/pull/251), [#218](https://github.com/yuichkun/den-kit/pull/218), [#88](https://github.com/yuichkun/den-kit/pull/88), [#262](https://github.com/yuichkun/den-kit/pull/262)) 🚀 by @BINGE-japan and @Sheena0417 and @yuichkun

### Custom code and playable exports

- Codeboxes use [unworklet 0.6.0](https://github.com/yuichkun/unworklet/blob/main/CHANGELOG.md).
  Older code using `SAMPLES_PER_BLOCK` or passing a bare number or boolean where
  `instantiate` expects a node needs updating. Renaming a codebox port keeps its cables. ([#62](https://github.com/yuichkun/den-kit/pull/62), [#113](https://github.com/yuichkun/den-kit/pull/113)) 🚀 by @yuichkun
- Canvas code runs with tighter restrictions. Code that depends on browser storage,
  sockets, dynamic imports, `eval` or WebAssembly may need changes. Code parts cannot
  register service workers. Use npm registry packages for project dependencies. ([#98](https://github.com/yuichkun/den-kit/pull/98), [#188](https://github.com/yuichkun/den-kit/pull/188), [#198](https://github.com/yuichkun/den-kit/pull/198)) 🚀 by @yuichkun
- The exported player keeps its own files in `build/player/`, separate from the work's
  assets. It shows how to start audio and reports missing files. Serve the page over
  HTTPS or localhost. See [Playing a work outside den-kit](https://github.com/yuichkun/den-kit/blob/v0.3.0/docs/usage.md#playing-a-work-outside-den-kit)
  for hosting code parts on a second origin. ([#78](https://github.com/yuichkun/den-kit/pull/78), [#111](https://github.com/yuichkun/den-kit/pull/111), [#112](https://github.com/yuichkun/den-kit/pull/112), [#145](https://github.com/yuichkun/den-kit/pull/145), [#173](https://github.com/yuichkun/den-kit/pull/173)) 🚀 by @yuichkun

## 0.2.1 — 2026-11-12

- **Help** → **Licenses** shows den-kit's license and the licenses of the software it
  includes. ([#34](https://github.com/yuichkun/den-kit/pull/34)) 🚀 by @yuichkun
- Code in a codebox can no longer reach the network while the sound is built. Codeboxes
  that only make sound compile and play as before. ([#33](https://github.com/yuichkun/den-kit/pull/33)) 🚀 by @yuichkun
- den-kit runs on Electron 44.11.1. Its built-in Chromium and Node.js block the
  compromised eMudhra intermediate certificates, and it has the latest Chromium security
  fixes. ([#32](https://github.com/yuichkun/den-kit/pull/32)) 🚀 by @yuichkun

## 0.2.0 — 2026-11-11

A rebuilt den-kit with a new look. Works and My parts from 0.1 are not carried over, and
work files exported from 0.1 cannot be imported. ([#22](https://github.com/yuichkun/den-kit/pull/22), [#28](https://github.com/yuichkun/den-kit/pull/28)) 🚀 by @yuichkun

- den-kit opens in Tile Light. **Settings** → **Theme** offers Tile, Screen and Plate, each
  light or dark, and keeps the choice for the next start. Each work's plugin screen keeps
  its own look. ([#28](https://github.com/yuichkun/den-kit/pull/28)) 🚀 by @yuichkun
- Cables show what they carry: solid for audio, dashed for control, dotted for gate. ([#28](https://github.com/yuichkun/den-kit/pull/28)) 🚀 by @yuichkun
- The ready-made controls follow one set of rules. A knob takes 200 px of drag for its
  whole range wherever you grab it, the wheel and the arrow keys move a knob or a slider by
  1% of its range, Home and End go to the ends, and a double-click returns it to its
  default. A slider never jumps to the pointer. Every ready-made control works from the
  keyboard. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- A Sampler module plays an audio file from the work's assets, and a codebox reads assets
  with `import { audio, bytes } from '@den-kit/assets'`. A part saved to My parts carries
  its sounds. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- Each work has one AI conversation, which goes on after a restart. The AI splits a large
  request between sub-agents that work at once, and one ⌘Z takes back the whole request.
  It can read a pasted URL and import a file from a URL as an asset. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- A code part reaches nothing outside its work unless you allow it in **Network and
  devices for code parts** in the Project tab, which also allows the microphone, camera
  and MIDI for that work on this computer. A code part can import the work's assets and
  use the same behaviors as the ready-made controls. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- Each work has its own project disk. Commands in the project have no network; den-kit
  installs the packages in `package.json`. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- An exported work file also carries the work's playable build, a web page that plays the
  work without den-kit. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- Reopening den-kit opens the work as it was, with its project's installed packages. ([#22](https://github.com/yuichkun/den-kit/pull/22)) 🚀 by @yuichkun
- The asset panel credits den-kit's own showcase pictures as MIT OR Apache-2.0. ([#29](https://github.com/yuichkun/den-kit/pull/29)) 🚀 by @yuichkun

## 0.1.2 — 2026-10-17

- No changes to the app itself. This version comes from an updated release
  process that retries notarization when the connection to Apple drops. ([#11](https://github.com/yuichkun/den-kit/pull/11)) 🚀 by @yuichkun

## 0.1.1 — 2026-10-17

- The AI panel header shows "AI" once instead of twice. ([#8](https://github.com/yuichkun/den-kit/pull/8)) 🚀 by @yuichkun

## 0.1.0 — 2026-10-17

The first preview of the den-kit macOS app. ([#1](https://github.com/yuichkun/den-kit/pull/1), [#2](https://github.com/yuichkun/den-kit/pull/2)) 🚀 by @yuichkun

- Signed and notarized packages for Apple silicon and Intel Macs running macOS 13
  or later, published on GitHub Releases. ([#3](https://github.com/yuichkun/den-kit/pull/3)) 🚀 by @yuichkun
- In-app updates: den-kit downloads a new version in the background and installs
  it the next time you quit, or right away when you choose **Restart now** in
  Settings. Your work is saved first, and den-kit never restarts on its own. ([#3](https://github.com/yuichkun/den-kit/pull/3)) 🚀 by @yuichkun
- den-kit offers to move itself into the Applications folder, where updates can
  be installed. ([#3](https://github.com/yuichkun/den-kit/pull/3)) 🚀 by @yuichkun
- The interface is in English, including the menus and dialogs that macOS
  provides. ([#3](https://github.com/yuichkun/den-kit/pull/3)) 🚀 by @yuichkun
