# Releasing den-kit

den-kit follows the release-PR model of [den](https://github.com/yuichkun/den/blob/main/RELEASE.md)
and [unworklet](https://github.com/yuichkun/unworklet/blob/main/RELEASE.md): you prepare and review a
release pull request, and merging it publishes both apps and the web bundle to one GitHub Release.
Mac builds are signed and notarized. The Windows x64 installer is unsigned by default, so Windows
may warn that the publisher is unknown. Mention this in the release notes for unsigned builds.
Ordinary pull requests and merges never publish anything.

## Prepare a release

1. Start from current `main` on a branch named `release/vX.Y.Z` in this repository (not a fork).
   Use plain version numbers; prereleases and `0.0.0` are not release targets. Versions before
   `1.0.0` are previews.
2. Run `vp run release:version X.Y.Z`. This updates `package.json` and `package-lock.json` only.
   It does not create a tag, commit, push or publish.
3. In `CHANGELOG.md`, add `## X.Y.Z — YYYY-MM-DD` with what people using den-kit will notice since
   the previous release, from the "What people using den-kit will notice" sections of the pull
   requests merged since then. End each entry with the pull requests it comes from and who made
   them: `([#N](https://github.com/yuichkun/den-kit/pull/N)) 🚀 by @account`.
4. Open the pull request with the title `vX.Y.Z — <headline>`. Its description becomes the public
   release notes, so make it the new CHANGELOG section, without the pull request template's sections.
   Before its Downloads, add these two, and leave out one that would be empty
   ([v0.4.0](https://github.com/yuichkun/den-kit/releases/tag/v0.4.0) shows the form):
   - `### 📸 What changed on screen`: the before and after from the pull requests' Screenshots
     sections, one pair for each change people notice, under its name and a link to its pull request.
   - `### 🔧 Under the hood`: the title, link and author of each pull request that no entry names.
5. Wait for all checks, including **desktop-package** for macOS and **windows-installer** for the x64 installer and updates. Bring the branch up to date with `main` and review again if it changes. Merge only
   when the release is ready to publish.

## What the Release workflow does

The workflow runs on every push to `main`. It reads the pull request number in the pushed merge
commit's subject (`Merge pull request #N from …`) and asks GitHub for that pull request, and
continues only for a merged `release/v*` pull request from this repository. Other pushes finish
without doing anything.

It runs on the push rather than on the pull request event because, for pull request events, GitHub
checks the `release` environment's branch rule against the pull request's merge ref instead of
`main`. On the push, only workflow code that is already on `main` can use the signing secrets. den and
unworklet publish without such secrets, so they run on the pull request event.

1. **validate** finds the release pull request, then checks that the merge commit's tree equals the
   reviewed pull request head, that the commit belongs to `main`, that the versions and changelog
   match the branch, that an existing tag points to the same commit, and that no newer release exists.
2. **verify** runs CI on that exact commit with read-only permissions. The unsigned Mac package
   and an isolated Windows installation must start BrowserPod, build and edit a project, and play
   the delay with its interactive Three.js screen. This needs network access for the runtime and
   npm packages. The test model runs locally.
3. **build** runs on macOS in the `release` environment. It builds den-kit for Apple silicon and
   Intel, signs every executable with the Developer ID Application certificate and the hardened
   runtime, notarizes the apps with `notarytool` and staples their tickets, and verifies them with
   `codesign`, `stapler` and `spctl`. electron-builder runs `scripts/notarize.ts` after signing each
   app; its own notarization is turned off because it gives up on the first dropped connection while
   stapling. It cannot write to the repository.
   It writes the account service and who receives data from the repository's variables into the
   apps and checks both.
4. **build-windows** packages the x64 app as a per-user NSIS installer. It checks the production
   identity and GitHub feed, the account service, who receives data, the version, file size,
   SHA-512 and blockmap.
   When Azure signing is enabled, it also verifies the publisher and the Authenticode signatures of
   both the app and the installer. Any failure stops the release.
5. **build-web** packages the [browser editor, share player and sandbox](docs/architecture.md#the-work)
   as `den-kit-<version>-web.zip` and writes its SHA-256 to `den-kit-<version>-web.zip.sha256`.
   It reads the ZIP back and checks each file against the manifest.
6. **source-maps** runs in the `release` environment. Each build gathers the source maps of its
   own code that sends crash reports ([scripts/source-maps.ts](scripts/source-maps.ts)), and this
   job uploads them with Sentry's CLI to the Sentry project that takes the reports, so that
   Sentry shows where in den-kit's source an error happened. It cannot write to the repository,
   and nothing is published until it has uploaded them. Sentry deletes source maps that no report
   has used for some time
   ([its retention policy](https://docs.sentry.io/platforms/javascript/guides/electron/sourcemaps/troubleshooting_js/debug-ids/#retention-policy)).
7. **publish** runs without signing secrets. It rechecks the source, tags and web checksum and matches the
   downloaded files against all three build digests before tagging the commit. It attaches
   both Mac architectures' DMGs, ZIPs and ZIP blockmaps, the Windows installer and its blockmap,
   both update feeds, the web ZIP and its checksum to a draft and publishes it as the latest release.

The publish job reads the pull request's title and description through the GitHub API. They become the
release title and notes as data, never as shell code.

## How the app updates

- The app reads `latest-mac.yml` from the latest published release. Each Mac downloads the `.zip` for
  its own architecture.
- Windows reads `latest.yml` from the same GitHub Release and verifies the installer's checksum.
  Unsigned installations rely on GitHub and the feed for integrity. They can update to the first
  signed release. Once a signed version is installed, updates require its certificate publisher.
  Keep signing enabled and the publisher name stable from that release on.
- Prereleases and older versions are never installed.

What people see when an update arrives is in [docs/usage.md](docs/usage.md#the-desktop-app).

## One-time maintainer setup

None of this is needed to open or test pull requests.

1. **Signing certificate.** In Keychain Access, export the **Developer ID Application** certificate
   with its private key as a `.p12` file protected by a password. Then run
   `base64 -i DeveloperID.p12 | pbcopy` to copy it for the secret below. Delete the exported file
   afterwards.
2. **Notarization.** In App Store Connect, under Users and Access → Integrations, create a team API
   key with the Developer role. Download the `.p8` file once and note its Key ID and the Issuer ID.
   An Apple ID with an app-specific password also works; see the optional secrets below.
3. **GitHub environment.** Under Settings → Environments, create `release`, allow deployments only
   from `main` (the Release workflow runs on pushes to `main`), and add these secrets:

   | Secret             | Value                               |
   | ------------------ | ----------------------------------- |
   | `CSC_LINK`         | The base64 text of the `.p12` file  |
   | `CSC_KEY_PASSWORD` | The `.p12` password                 |
   | `APPLE_API_KEY_P8` | The full contents of the `.p8` file |
   | `APPLE_API_KEY_ID` | The API key's Key ID                |
   | `APPLE_API_ISSUER` | The Issuer ID                       |

   To notarize with an Apple ID instead of an API key, set `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`
   and `APPLE_TEAM_ID`, and leave the three `APPLE_API_*` secrets empty.

4. **Optional Windows signing.** Leave `WINDOWS_SIGNING` unset or set it to `unsigned` to release
   without Azure. To enable signing, grant the signing identity the certificate profile signer role.
   Set the `release` environment variables `WINDOWS_PUBLISHER_NAME` (the verified certificate subject
   common name), `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE`,
   `AZURE_TENANT_ID` and `AZURE_CLIENT_ID`. Store `AZURE_CLIENT_SECRET` as a secret. Set the variable
   `WINDOWS_SIGNING` to `azure`. Missing settings or a failed signature stop both apps from publishing.
5. **Account service.** Under Settings → Secrets and variables → Actions → Variables, set
   `KIT_ACCOUNT_API` to the origin of the account service the desktop app signs in with, and
   `KIT_WEB_ORIGIN` to the origin of the web version that share links open. Both are `https`
   origins. The release writes them into the app, which offers no account without them, and a
   release without them stops before publishing. The repository names no deployment
   ([principle 7](docs/principles.md#7-den-kit-does-not-know-where-it-is-deployed)).
6. **Who receives data.** In the same place, set `KIT_DATA_RECEIVER` to the name den-kit's
   question gives for who receives usage data and crash reports, `KIT_DATA_CONTACT` to the email
   address a person writes to about their data, `KIT_DATA_POLICY` to the `https` address of the
   receiver's privacy policy, `KIT_CRASH_REPORTS` to the DSN of the Sentry project that takes
   crash reports, and `KIT_CRASH_ENVIRONMENT` to `production`, the name Sentry shows for the
   environment of the released apps' reports. Other builds that send to the same project give
   another name, such as `staging`. The release writes them into the app, which asks nothing and
   sends nothing without them ([docs/usage-data.md](docs/usage-data.md)), and a release without
   them stops before publishing.
7. **Source maps.** Add the secret `SENTRY_AUTH_TOKEN` to the `release` environment: an
   organization token of the Sentry organization that takes crash reports. In the same place as
   the variables above, set `SENTRY_ORG` and `SENTRY_PROJECT` to the slugs of that organization
   and of the project that `KIT_CRASH_REPORTS` names. The release uploads the source maps of its
   builds with them, and a release without them stops before publishing.
8. **Repository settings.** Enable immutable releases, and allow only collaborators to create pull
   requests (Settings → General → Features). Protect `main` with pull requests and the `verify`,
   `desktop-package` and `UI Tests` checks, and make sure tag rules allow the workflow to create
   `v*` tags. A maintainer reviews every release pull request before merging it. The ruleset
   requires no approvals, because GitHub does not let authors approve their own pull requests. Who
   merges is set in [AGENTS.md](AGENTS.md#pull-requests), not by the ruleset.
   Do not require branches to be up to date before merging. Pushes to `main` run CI only for a
   merged release pull request: changes that break each other are caught when the release pull
   request, brought up to date with `main`, runs the checks (step 5 of "Prepare a release"), and
   the Release workflow runs them again on the merge commit and refuses to publish unless it
   matches the reviewed release pull request. No personal access token is needed.

## Building and checking locally

- `vp run web:dist` builds and checks the web bundle in `release/`. Run
  `node scripts/release-publish.ts release --digest web` to check its checksum and compute the release digest.
- `vp run desktop:dist` on macOS builds the `.dmg` and `.zip` packages for both architectures. It signs them
  when a Developer ID Application identity is in your keychain and never publishes. It notarizes and
  staples the signed apps when `APPLE_API_KEY` (the path of the `.p8` file), `APPLE_API_KEY_ID` and
  `APPLE_API_ISSUER` are set, or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`, or
  `APPLE_KEYCHAIN_PROFILE` with a profile saved by `xcrun notarytool store-credentials`. Without
  them, or for apps that are not signed with a Developer ID, it skips notarization.
- On Windows, `vp run desktop:dist` builds an isolated test installer with a loopback update feed.
  For the production installer, run `vp run desktop:build`, `node scripts/package-desktop.ts windows-release`
  and `vp run desktop:check-artifacts release --windows-release`. Keep the same signing settings
  for packaging and verification. These commands run locally without publishing.
- On macOS, `vp run desktop:check-artifacts release [--signed | --notarized]` checks both
  architectures and the update feed, and optionally the signatures and notarization.
- After `vp run desktop:build`, quit den-kit and run `vp run desktop:check-update`. It serves local
  builds on `127.0.0.1` and installs updates on ordinary quit and through **Restart now**. It checks
  the complete instrument, theme, model settings and connection files in an isolated profile.
  On macOS, the first version declares no work files, and the last one must declare them and open
  the ones macOS hands it. On Windows, Explorer must not offer the first version for work files. It
  must offer the last one, which must open them, and forget it once it is uninstalled.
  Windows uses its own test identity and cache. It also checks that credentials encrypted with
  Windows secure storage can be decrypted after each update. All credentials are synthetic.
  The third Windows build requires a test publisher for updates and must reject the fourth unsigned
  installer. Test the transition with a real signed installer when a certificate is available.
  The Mac check needs a Developer ID Application identity and shares updater caches with the
  installed app. It removes only caches it created.

### Checking code tools

Every pull request runs BrowserPod in the packaged Mac and Windows apps, installs project
dependencies, builds the starter project and verifies that the project disk survives a restart.
Run **CI** manually with **live** enabled to also run code diagnostics and the AI delay
scenario in the packaged Mac app and the installed Windows app. These checks run automatically
before signing and publishing a release.

## Failure and retry

Merge release pull requests one at a time. Only the publish job is serialized: a release that waits
to publish is canceled when another one queues behind it.

Until **publish** has pushed a release's tag, do not merge a pull request that changes
`.github/workflows/`. GitHub refuses that push if a workflow file on `main` changed after the release
merged, because the workflow's token may not create or update workflow files. If that happens, push
the tag to the release's merge commit yourself and rerun the failed jobs.

Fix the cause of a failure and rerun the failed Release workflow. It keeps a tag only if it points at
the same commit, completes an unfinished draft by replacing all of its files, and leaves a complete
published release unchanged. If the draft contains unexpected attachments, review them and
remove any that do not belong to this release before retrying. Published releases are immutable,
so a release with a problem needs a new version.

Stapling a ticket and `stapler validate` both fetch the ticket from Apple's ticket service. When the
connection drops (stapler exits with code 68 or reports an `NSURLErrorDomain` error), the **build**
job tries again after 15, 30 and 60 seconds. Each failed attempt prints everything stapler reported.
If the last attempt fails too, rerun the failed jobs once Apple is reachable.

If **validate** reports that no pull request is linked to the commit yet, rerun it. This happens only
for a commit whose subject names no pull request, such as one from a rebase merge: validate then asks
GitHub which pull request contains it, and GitHub links the two shortly after the push.

If the reviewed tree differs from the merge, nothing is published: prepare a fresh release pull
request from current `main` and review it again.
