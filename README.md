# den-kit

den-kit is an app for making instruments and effects. You build the sound by patching
[den](https://www.npmjs.com/package/@denaudio/den) DSP blocks, build the screen that
plays it, and play it with your keyboard or a MIDI controller. In the desktop app or
[browser editor](docs/usage.md#the-browser-editor), choose a starting work or begin with an empty patch.

den-kit gives you good starting points: den blocks that sound good as they are, and
ready-made UI components that are easy to use and look right together. When those are
not enough, write your own DSP in a codebox inside the patch, or write your own screen in
code with libraries such as three.js in a BrowserPod workspace. Project tools run without a BrowserPod account or key.

den-kit runs on its own as a desktop app. Other hosts, such as a DAW plugin, can run it
through the same interfaces, so that you can make an instrument while you hear it in your
DAW.

## Get den-kit

Download signed desktop builds from [GitHub Releases](https://github.com/yuichkun/den-kit/releases).
Choose the `.dmg` for your Mac (Apple silicon or Intel), or the `win-x64.exe` installer for Windows when listed.

## Documentation

[Using den-kit](docs/usage.md) explains the app. [AGENTS.md](AGENTS.md) is how the team
works on den-kit, with a table of where each topic is documented.

Bug reports and suggestions are welcome as GitHub issues. Include reproduction steps and
the relevant browser or app version, and do not include credentials or private logs.
This repository does not accept pull requests from outside the maintainers.

## License

Copyright © 2026 Escentier, LLC. den-kit is available under either the
[MIT License](LICENSE-MIT) or [Apache License 2.0](LICENSE-APACHE), at your
option. Third-party packages and services have their own terms. Attribution
for bundled showcase assets is in [SOURCES.md](public/showcase/SOURCES.md).
