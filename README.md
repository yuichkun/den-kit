# den-kit

den-kit is an app for making instruments and effects. You build the sound by patching
[den](https://www.npmjs.com/package/@denaudio/den) DSP blocks, build the screen that
plays it, and play it with your keyboard or a MIDI controller. In the desktop app or
[browser editor](docs/usage.md#the-browser-editor), choose a starting work or begin with an empty patch.

den-kit gives you good starting points: den blocks that sound good as they are, and
ready-made UI components that are easy to use and look right together. When those are
not enough, write your own DSP in a codebox inside the patch, or write your own screen in
code with libraries such as three.js in a BrowserPod workspace. Code tools run without a BrowserPod account or key.

den-kit runs on its own as a desktop app. Other hosts, such as a DAW plugin, can run it
through the same interfaces, so that you can make an instrument while you hear it in your
DAW.

## Get den-kit

Download den-kit from [GitHub Releases](https://github.com/yuichkun/den-kit/releases).

- **Windows x64** — Run the `win-x64.exe` installer to install den-kit for your user account.
  The Windows build is unsigned, so Windows may warn you about an unknown publisher.
- **Mac** — Open the signed and notarized app's `.dmg` for Apple silicon (`arm64`) or Intel
  (`x64`) and drag den-kit to Applications.

## Documentation

[Using den-kit](docs/usage.md) explains the app. [AGENTS.md](AGENTS.md) is how the team
works on den-kit, with a table of where each topic is documented.

Send bug reports and suggestions from den-kit itself: the flag at the right end of its
toolbar opens the feedback form ([Sending feedback](docs/usage.md#sending-feedback)). If you
cannot sign in or den-kit does not start, write to info@escentier.com instead. Report a
security vulnerability by email to that address, not in public.
This repository does not accept pull requests from outside the maintainers.

## License

Copyright © 2026 Escentier, LLC. den-kit is available under either the
[MIT License](LICENSE-MIT) or [Apache License 2.0](LICENSE-APACHE), at your
option. Third-party packages and services have their own terms. Attribution
for bundled showcase assets is in [SOURCES.md](public/showcase/SOURCES.md).
