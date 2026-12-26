# Troubleshooting

What to try when den-kit makes no sound, cannot connect to AI, cannot start its code
tools, cannot record a video, or cannot save or update. For help running den-kit from source, see
[development.md](development.md).

## No sound

den-kit starts its sound on the first click or key press. What it shows, and what to do:

- **Click anywhere to start** over the window: click anywhere, or press a key.
- **Sound paused**: click anywhere to resume.
- **No sound**, with the reason under it: click anywhere to try again.
- A reason at the top of the view, or a module marked **!**: the patch does not compile, or
  its sound could not start, so den-kit keeps playing the last version that did. Hold the
  pointer over the mark to read its reason. Fix the patch, or undo (`Ctrl+Z` on Windows or
  `⌘Z` on Mac).
- None of these, and still no sound: connect a module to **Out**.
- A **Sampler** or **codebox** marked **!** that says a file **is not in the work**: it
  names a path the work does not have, so it plays nothing. Paths match exactly, letter
  case included, and start with `assets/`; the mark names the asset it likely means.
- **Sound is muted** at the top of the view: the patch kept making runaway or invalid audio,
  often from a feedback loop. Change the patch or undo, and the sound comes back. Press
  `Ctrl+.` on Windows or `⌘.` on Mac to turn it back on. To disable automatic muting, turn off **Mute runaway sound** in **Settings** → **Sound**.
- **Sound is stopped** at the top of the view: `Ctrl+.` on Windows or `⌘.` on Mac stopped it.
  Play a note, change the
  patch, choose an **Input** or open another work, and the sound comes back.

An instrument sounds while you play it ([Basic workflow](usage.md#basic-workflow) says how).
An effect plays only what it hears. Choose that in **Input**, on the **UI** tab or in the
inspector of the **Audio In** module: **Silence** plays nothing, and **Audio input (mic /
line)** uses your computer's audio input. On Windows, allow desktop apps to access your microphone in
**Settings** → **Privacy & security** → **Microphone**. On macOS,
check that den-kit is turned on under **System Settings** → **Privacy & Security** →
**Microphone**
([Apple's guide](https://support.apple.com/guide/mac-help/control-access-to-the-microphone-on-mac-mchla1b1e1fe/mac)),
or choose a test input.

Choose the output device and volume in your computer's sound settings.

## An AI connection is unavailable

The static browser build runs without AI. For the local development editor, check
the [AI configuration](development.md#ai-configuration) and restart the host after edits.

In the desktop app, open **Settings** and check which connection is in use. If sign-in ended, choose the
account again in the app and finish the consent screen in your browser. **Manage usage**
opens the plan's usage settings. For an API key, remove the connection and enter the
replacement in the separate window. For Ollama, start the local server and check that
the installed model supports tool calls. If the AI process stops during a request,
check your work before sending the request again. If the AI panel shows **Reconnect AI**, click it.
If earlier messages do not load, choose **Retry** in the AI panel.
Your instrument and manual edits stay available. If you removed the selected
connection, choose the one you want under **Connected** in Settings → **AI**. See
[Using den-kit](usage.md) for the choices about sharing previous messages.

## The code tools do not start

Code parts and the terminal use BrowserPod. The tools start when a code part needs
them. A dot on the **Code** tab signals setup in progress or a failure. Open the
tab to see the status and what to do next.

- If you see **Not started**, choose **Start code tools**.
- If you see **Preparing** or **Starting**, wait. Installing the project's packages
  can take a few minutes.
- If you see **Needs attention** or **Unavailable**, follow the instructions next to
  the message. **Retry code tools** leaves your work intact. If copying a saved edit to
  the project failed, the edit stays in the work. Retry to update the project copy.

The first start needs a connection to BrowserPod and the npm registry. The last successful
build can still appear while the tools are stopped. See [Custom code parts](usage.md#custom-code-parts).

## den-kit cannot save

den-kit saves each change by itself ([Saving and backups](usage.md#saving-and-backups)). When
it cannot, it says **den-kit could not save your changes; export the work to keep it.** Export
the work right away with **Patch** → **Export**, and choose where to save the work file.
den-kit keeps trying to save as you edit. While the warning is visible, further failures
show no additional warning. After it disappears, the next failed save shows it again.

If the desktop app cannot save an export or recording, choose **Save As…** to try again
with the same file. Choose another location or free up space first. To replace a file,
you need space for both copies until the new one is complete. Canceling the save dialog
discards an unsaved recording.

If saving or importing into **My parts** fails, the palette shows the last saved library.
Choose **My parts** → **Export…** to keep a copy of that library. Remove parts you no
longer need and try the save or import again.

When den-kit says as it opens that it **could not read some of what it saved**, what it saved
stays as it was: den-kit saves no changes over it, and says that it could not save them. Quit
den-kit and open it again to read it again.

## A video cannot be recorded

**Rec** shows what it cannot record here as greyed out, with the reason under it:

- **Could not check video recording** means the check failed. Choose **Audio** or reopen den-kit to try again.
- **This computer cannot make MP4 video**: den-kit encodes a video with the computer's own
  H.264 and AAC encoders, and one of them is missing. Windows N editions have none until the
  Media Feature Pack is installed from Windows' optional features; Linux has no AAC encoder.
  **Audio** still records.
- **Update your browser to record the UI alone**: the browser cannot make a video of one part
  of a page. A current Chrome or Edge can; **Window** still records.

If the browser's dialog offered another tab, a window or a screen and you chose it, den-kit
stops and says that it records only its own screen: start again and choose this tab.

If the picture stops arriving because the screen can no longer be read, den-kit stops
recording and tries to save what it captured. Check the file before recording again.

## Work files show a question mark in Finder

On a Mac, Finder draws a work file (`.denkit`) with den-kit's icon when den-kit opens such files.
If it still shows a page with a question mark after den-kit was installed or updated, Finder is
showing the icon it drew before. It draws den-kit's icon once it starts again, for example after you
restart your Mac. A double-click opens the file in den-kit either way.

## Windows warns about the installer

The Windows installer is unsigned. If Windows shows an unknown publisher, check that you
downloaded the installer from [den-kit's releases](../README.md#get-den-kit). If your device
blocks unsigned apps, check with its administrator.

## den-kit does not update

[The desktop app](usage.md#the-desktop-app) says how updates download and install. **Settings** →
**Updates** shows how they are going:

- On macOS, when it says to move den-kit to your Applications folder, den-kit runs from somewhere else,
  such as its disk image or the Downloads folder. Quit den-kit, open it again, and choose
  **Move to Applications** when it asks. If it cannot move itself, quit it, drag it into the
  Applications folder in Finder, and open it from there.
- When it says den-kit could not check for updates, or the update could not be downloaded,
  den-kit tries again later by itself. **Check for updates** tries now when available.
- If an update takes too long, it may still finish in the background. Keep working.
  Quit and reopen den-kit later if the update still has not finished.
