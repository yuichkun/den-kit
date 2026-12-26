# What den-kit sends

den-kit can send two kinds of data, and sends each only after the person says yes to it:
**usage data** (what is done in den-kit and when) and **crash reports** (what went wrong when
den-kit failed). It asks once, with both boxes empty. Settings → Data shows the answer and
changes it at any time.

The question and Settings name who receives the data and link to their privacy policy, which
says what they do with it and how long they keep it. A den-kit that was built without a
receiver asks nothing and sends nothing
([development.md](development.md#check-usage-data-and-crash-reports-locally)).

This page lists everything that is sent as usage data or as a crash report, and what goes
with the [feedback](#feedback) a person sends themselves. The player of a
shared work is apart from all three: it asks nothing, and tells the share's server when its sound
first starts, in a request with nothing in it, so that the server can count plays
([architecture.md](architecture.md#the-work)).

## Usage data

Usage data is a list of records. Each record says that one thing happened, such as "a module
was added" or "a request to the AI ended", with a few values about it.

### What it never holds

A value is true or false, a whole number, or one word that den-kit's own code wrote: a word
from a fixed list, a module type from den-kit's catalog, or the ID an AI service gives one of
its models. No value is text. So a record cannot hold:

- anything a person typed or named: a work's name, a module's or a control's label, a prompt
- a work's content: how its modules are connected, their values, its code, sounds and images
- AI conversations, file names, folder paths, sign-in details

Where an exact number could tell one work or one device from the others, den-kit sends a
rounded one: sizes in bytes and token counts keep their two leading digits, the window's size
is rounded down to 100 pixels, and the memory size is the nearest power of two. A local AI
model is only called `local`, because its name is the person's own.

### IDs

All three are random and made on the device.

| ID      | Made                                               | Ends                                                        |
| ------- | -------------------------------------------------- | ----------------------------------------------------------- |
| Install | When usage data is turned on in an app or browser. | When it is turned off. Turning it on again makes a new one. |
| Run     | Each time den-kit starts to record.                | When den-kit closes or usage data is turned off.            |
| Work    | For each work the person starts.                   | With the install. It is not in the work or its files.       |

Settings → Data shows the install ID, so that the person can ask the receiver for a copy of
their data. Because the work ID is kept beside den-kit's own records and not in the work, a
work that is exported or shared does not carry it.

den-kit sends no account ID. While the person is signed in, the request carries their session
as every request to the account service does, and the receiver links the install to the
account, including what the install sent before.

### What each run says

Every batch of records says this about den-kit and the device:

| Value            | Meaning                                                                         |
| ---------------- | ------------------------------------------------------------------------------- |
| `version`        | den-kit's version.                                                              |
| `host`           | `desktop` for the app, `web` for the browser editor.                            |
| `os`             | `mac`, `windows`, `linux`, `ios`, `android`, `chromeos` or `other`.             |
| `os_version`     | The system's version, as numbers. The app only.                                 |
| `arch`           | The processor's kind, such as `arm64`. The app only.                            |
| `engine`         | The browser's engine: `chromium`, `webkit`, `gecko` or `other`. A browser only. |
| `engine_version` | The engine's major version. A browser only.                                     |
| `lang`           | The language the system or browser is set to, such as `en-US`.                  |
| `tz`             | The time zone as its distance from UTC, such as `+08:00`.                       |
| `cores`          | The number of processor cores.                                                  |
| `memory_gb`      | The memory size as a class: the nearest power of two.                           |
| `first_month`    | The month the install began in, such as `2026-12`.                              |
| `run_n`          | Which run of the install this is, counting from 1.                              |
| `consent`        | The version of den-kit's question that was answered.                            |

den-kit sends no location. The receiver sees the network address a request comes from, as
every server does, and can tell the country from it.

### What each record says

| Field    | Meaning                                                                         |
| -------- | ------------------------------------------------------------------------------- |
| `seq`    | The record's number in its run, counting from 0.                                |
| `at`     | When it happened, or began: milliseconds since 1970 by the device's clock.      |
| `ms`     | How long it took, for things that take time.                                    |
| `name`   | What happened: one of the names in the tables below.                            |
| `work`   | The ID of the work it happened in.                                              |
| `parent` | The `seq` of the record it is part of, such as the tool call that made an edit. |
| `props`  | Its values. A value that is not known is left out.                              |

### The records

In the tables below, a value described as "a count" or "how many" is a whole number, and one
described with "whether" is true or false.

#### den-kit itself and the time spent in it

| Record        | When it is made                                                                              | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.start`   | A run begins: den-kit opens, or usage data is turned on.                                     | `first`: whether den-kit found no work from an earlier launch<br>`startup_ms`: how long den-kit took to open<br>`restore`: `ok` when the last work was opened again, `none` when there was none, `broken` when it could not be read<br>`from`: `share` or `site`, where a link to the browser editor was placed. Only in an install's first run                                                                                                                                                                                                                                                                                                                                                                                         |
| `app.state`   | Ten seconds into a run, or when den-kit closes or another work opens before that.            | `theme`: the theme in use<br>`clip`, `mute`: whether each of the two output safety settings is on<br>`ai_kind`, `ai_route`, `ai_model`, `ai_effort`, `ai_speed`: how the AI is reached and what is chosen for it (see `ai.request`)<br>`ai_ready`: whether the AI is ready to take a request<br>`crashes`: whether crash reports are on<br>`midi`: `off`, `on`, `denied` or `unsupported`<br>`width`, `height`: the window's size, rounded down to 100 pixels<br>`inspector`, `ai_panel`: whether each panel is open<br>`touch`: whether the main pointer is a finger<br>`persisted`: whether the browser has promised to keep den-kit's storage                                                                                        |
| `app.active`  | Each minute in one view in which there was input, a note, sound, or a value a code part set. | `view`: `sound`, `ui` or `code`<br>`front_ms`: how long den-kit was in front<br>`inputs`: how many times a key or the pointer was pressed<br>`notes_screen`, `notes_keys`, `notes_midi`: how many notes were played on the screen, with the computer's keys and over MIDI<br>`sound_ms`: how long there was sound at the output<br>`part_sets`: how many values code parts set by themselves<br>`blocked`: how many times a code part tried to reach something the person had not allowed<br>`underruns`, `underrun_ms`: how many times the sound ran dry, and for how long, as the browser counts them<br>`long_tasks`, `long_ms`: how many times den-kit's page was busy for more than 50 ms without a break, and for how long in all |
| `app.stop`    | den-kit closes.                                                                              | `open_ms`: how long it was open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `usage.lost`  | A run begins after records of the install were let go unsent.                                | `dropped`: how many because too many waited or they waited too long<br>`invalid`: how many because the receiver refused them<br>`off`: how many because the receiver had stopped their names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `consent.set` | The first run of an install begins.                                                          | `where`: `first` for a yes to den-kit's question, `settings` for one in Settings, `account` when the account's answer was followed at sign-in, `signout` when the device's own answer came back at sign-out<br>`version`: the version of the question                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

#### Works

| Record         | When it is made                                                                             | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start.show`   | The start screen opens.                                                                     | `first`: whether it opened by itself at launch                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `work.start`   | The person starts a work.                                                                   | `how`: `example`, `starter`, `empty`, `describe` (from a description given to the AI), `part` (beginning inside a part) or `import` (from a file, as part of `work.import`)<br>`name`: which of den-kit's examples or starters<br>`look`: the example whose look was chosen, when it is another one                                                                                                                                                                 |
| `work.import`  | A work file is opened, or refused.                                                          | `ok`: whether it opened<br>`reason`: why it was refused: `not-a-work`, `damaged`, `newer`, `older`, `json`, `too-large` or `other`<br>`bytes`: the file's size<br>`modules`: how many modules it has<br>`repairs`: how many things den-kit repaired in it<br>`repair`: the code of the most common repair                                                                                                                                                           |
| `work.export`  | A work file is written.                                                                     | `ok`: whether it was written<br>`bytes`: its size<br>`modules`: how many modules the work has<br>`playable`: whether its playable build could be made<br>`missing`: how many files' contents were missing                                                                                                                                                                                                                                                           |
| `work.state`   | A work that was changed is closed, and with each export and share, as part of its record.   | `modules`, `cables`, `codeboxes`, `parts`, `elements`, `controls`, `assets`: how many modules, cables, Codeboxes, parts, elements on its plugin screen, control modules and asset files the work has<br>`in_voice`, `in_source`, `in_filter`, `in_envelope`, `in_modulation`, `in_fx`, `in_dynamics`, `in_math`, `in_io`, `in_ui`, `in_code`, `in_part`: how many modules of each category<br>`bytes`: the size of its files<br>`effect`: whether it takes sound in |
| `work.module`  | With `work.state`, as part of it: one for each module type in the work.                     | `type`: the module type, or `other` for one den-kit's catalog does not have<br>`n`: how many                                                                                                                                                                                                                                                                                                                                                                        |
| `work.element` | With `work.state`, as part of it: one for each kind of element on the work's plugin screen. | `kind`: `text`, `shape`, `image`, `svg`, `led`, `canvas` or `code` (a code part)<br>`n`: how many                                                                                                                                                                                                                                                                                                                                                                   |

#### Changes to a work

| Record            | When it is made                                                                                                                                         | Values                                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edit`            | The work changes by one step of its history. A drag is one record, with how long it lasted. A change the AI made is part of the tool call that made it. | `by`: `person` or `ai`<br>`add_node`, `remove_node`, `add_edge`, `remove_edge`, `set_value`, `set_config`, `set_field`, `set_doc`, `set_size`, `add_element`, `remove_element`, `set_element`, `set_ui`, `add_part`, `remove_part`, `set_part`, `set_file`: how many operations of each kind the step has |
| `module.add`      | With `edit`, as part of it: a module was added.                                                                                                         | `type`: the module type, or `other`                                                                                                                                                                                                                                                                       |
| `module.remove`   | With `edit`, as part of it: a module was removed.                                                                                                       | `type`: the module type, or `other`                                                                                                                                                                                                                                                                       |
| `element.add`     | With `edit`, as part of it: an element was added to the plugin screen.                                                                                  | `kind`: as for `work.element`                                                                                                                                                                                                                                                                             |
| `element.remove`  | With `edit`, as part of it: an element was removed from the plugin screen.                                                                              | `kind`: as for `work.element`                                                                                                                                                                                                                                                                             |
| `value.set`       | With `edit`, as part of it: a module's value or setting was set.                                                                                        | `what`: `value` or `setting`<br>`type`: the module type, or `other`<br>`input`: the name den-kit's catalog gives the input or setting. Left out for a name that comes from a work                                                                                                                         |
| `asset.add`       | With `edit`, as part of it: a file was added to the work.                                                                                               | `kind`: `image`, `font`, `audio`, `video` or `other`<br>`bytes`: its size                                                                                                                                                                                                                                 |
| `undo`            | A step is undone.                                                                                                                                       | `by`: whose change it was: `person`, `ai`, `part` (a code part) or `other`<br>`age_ms`: how old the change was<br>`of`: the `seq` of the change's record                                                                                                                                                  |
| `redo`            | A step is redone.                                                                                                                                       | `by`, `age_ms`, `of`: as for `undo`                                                                                                                                                                                                                                                                       |
| `view.show`       | The view on screen changes.                                                                                                                             | `view`: `sound`, `ui` or `code`<br>`edit`: whether the UI view is in Edit, not Play<br>`full`: whether the UI view is full screen                                                                                                                                                                         |
| `settings.show`   | A section of Settings opens.                                                                                                                            | `section`: `ai`, `look`, `sound`, `data`, `account` or `updates`                                                                                                                                                                                                                                          |
| `settings.change` | A setting is changed.                                                                                                                                   | `item`: `theme`, `clip`, `mute`, `ai-way`, `ai-model`, `ai-effort`, `ai-speed` or `crashes`<br>`theme`: the theme chosen<br>`on`: whether `clip`, `mute` or `crashes` is now on<br>`route`, `model`, `effort`, `speed`: what was chosen for the AI (see `ai.request`)                                     |

#### Sound

| Record          | When it is made                                                                                                 | Values                                                                                                                                                                                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sound.compile` | A compile of the work's sound ends, or the sound cannot be generated. Not for a sound that was compiled before. | `result`: `ok`, `error`, `timeout`, `superseded`, `crashed` or `disposed`<br>`modules`: how many modules the work has<br>`bytes`: the size of the compiled sound<br>`effect`: whether the work takes sound in<br>`first`: whether it is the first compile since den-kit opened<br>`issue`: the code of the first error<br>`errors`, `warnings`: how many of each |
| `audio.state`   | The state of the sound output changes.                                                                          | `state`: `off`, `starting`, `running`, `suspended` or `error`<br>`rate`: the sample rate<br>`latency_ms`: the output latency the browser reports<br>`reason`: why no sound runs: `rate`, `resume`, `host`, `interrupted`, `closed` or `other`                                                                                                                    |
| `audio.muted`   | den-kit's safety stage mutes the output.                                                                        | `kind`: `once` for a moment, `held` until the work changes                                                                                                                                                                                                                                                                                                       |
| `midi.state`    | MIDI is connected, refused or not supported, or the number of inputs changes.                                   | `state`: `on`, `denied` or `unsupported`<br>`inputs`: how many MIDI inputs there are                                                                                                                                                                                                                                                                             |

#### The AI and code parts

| Record            | When it is made                                                                  | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai.state`        | The state of the AI's connection changes.                                        | `state`: `connecting`, `offline`, `refused`, `starting`, `setup`, `error` or `ok`<br>`kind`, `route`: as for `ai.request`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ai.request`      | A request to the AI ends, with how long it took, or is refused before it starts. | `result`: `applied` when it changed the work, `nothing`, `reply` when it only answered, `stopped` or `failed`<br>`kind`: how the AI is reached: `sign-in`, `key`, `local` or `account`<br>`route`: the ID den-kit gives that way<br>`model`: the model's ID, or `local`<br>`effort`, `speed`: the effort and speed chosen<br>`attachments`: how many files were attached<br>`sketch`: whether a sketch was attached<br>`screen`: whether the AI could see den-kit's screen<br>`agents`: how many sub-agents worked on it<br>`tools`: how many tool calls it made<br>`first_change_ms`: how long until its first change to the work<br>`tokens_in`, `tokens_cached`, `tokens_out`, `tokens_reasoning`: the tokens it used, by kind<br>`window_pct`: how full the model's context window was, in tens of percent<br>`fresh`: whether the conversation was new<br>`error`: why it failed: `auth`, `quota`, `busy`, `attachment`, `context`, `timeout`, `connection`, `permission`, `refused`, `unavailable` or `other` |
| `ai.add`          | The person adds to a request that is running.                                    | `attachments`, `sketch`, `screen`: as for `ai.request`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ai.tool`         | A tool call of the AI ends, with how long it took, as part of its request.       | `tool`: the tool's name, or `other` for one den-kit does not know<br>`sub`: whether a sub-agent made it<br>`ok`: whether it succeeded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `link.open`       | A link from den-kit to a page outside it is opened.                              | `link`: `get-ai` (how to get an AI), `data-list` (this page) or `data-policy` (the receiver's privacy policy)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `workspace.state` | The tools that build code parts come to rest.                                    | `state`: `ready`, `failed`, `unavailable` or `off`<br>`boot_ms`, `sync_ms`, `install_ms`, `builder_ms`: how long each step of starting took<br>`crashes`: how many times they restarted<br>`reason`: the step that failed: `booting`, `syncing`, `installing` or `starting`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `permission.set`  | The person allows a work's code parts to reach something, or stops allowing it.  | `kind`: `network`, `microphone`, `camera` or `midi`<br>`on`: whether it is now allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

#### Sharing, recording, the account and updates

| Record          | When it is made                                                              | Values                                                                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `share.show`    | The share dialog opens.                                                      | `signed_in`: whether the person is signed in                                                                                                                                                                                                      |
| `share.publish` | A work is shared or its share updated, with how long it took, or that fails. | `ok`: whether it worked<br>`update`: whether the work was shared before<br>`bytes`: the size of what was sent<br>`files`: how many files<br>`reason`: why it failed: `signin`, `too-large`, `not-found`, `network`, `invalid`, `build` or `other` |
| `share.stop`    | Sharing a work is stopped, or that fails.                                    | `ok`: whether it worked                                                                                                                                                                                                                           |
| `share.link`    | A share's link is used.                                                      | `action`: `copy` or `open`                                                                                                                                                                                                                        |
| `record.take`   | A recording ends, with how long it ran.                                      | `target`: `audio`, `window` or `ui` (the plugin screen alone)<br>`result`: `saved`, `canceled` or `failed`<br>`mark`: whether the video carries den-kit's mark<br>`reason`: why it did not start: `declined`, `refused` or `error`                |
| `account.state` | The person signs in or out.                                                  | `state`: `in` or `out`<br>`for`: `share`, `settings` or `feedback`, where they did it                                                                                                                                                             |
| `update.state`  | The state of the app's updates changes.                                      | `state`: `current`, `downloading`, `ready`, `error` or `move`<br>`reason`: what failed: `check` or `download`                                                                                                                                     |

### When it is sent

Nothing is recorded before the yes. From then on, records wait on the device in den-kit's own
storage and go to the receiver through the account service den-kit was built with: a minute
after the first record that waits, at once when 200 wait, when den-kit closes, and what is
left the next time den-kit opens. A request that fails is made again later. At most 20,000
records wait, and none for longer than 30 days: the oldest are let go, and the next run says
how many (`usage.lost`). The receiver can tell den-kit to stop making some records or all of
them.

### Turning it off

Turning usage data off deletes the records that wait, ends the install ID, and asks the
receiver to delete everything that was sent under the IDs this app or browser has used.
den-kit repeats the request until the receiver answers it.

While the person is signed in, the answer is their account's. If the account has an answer at
sign-in, den-kit follows it, and says so when that turns sending on. If it has none, the
answer given here becomes the account's. Turning usage data off while signed in asks the
receiver to delete what every app and browser linked to the account sent, and an account's no
at sign-in has what this one sent before deleted as well.

Changing one switch leaves the other answer alone, even while den-kit waits for the
first account check. A notice about the other switch still appears when you close
Settings. A pause during a check does not change a saved answer or delete records
already sent.

| What happens                                                             | What den-kit can send                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| No answer yet                                                            | Nothing.                                                                                                                              |
| Signed out                                                               | Only what you allowed on this device.                                                                                                 |
| Starting up, checking who is signed in, or checking a conflicting change | Only what both this device and the saved answer allow. This applies from the start of the check, even if the screen times out.        |
| Account confirmed                                                        | What the account allows, except anything kept off on this device from an unidentified account.                                        |
| An edit is waiting to be saved to the account                            | A new opt-out takes effect here as soon as it is saved on this device. An account-only permission still requires a confirmed account. |

If an earlier version saved an unsent choice without identifying the account, den-kit
keeps those opt-outs on this device until you turn the switch back on yourself.
Checking another account or copying the device's answer to an empty account cannot
lift them. **Settings** → **Data** shows which switches are off only here when the
current account still allows them. Choose **Turn off for my account** to
apply those choices to the current account without turning anything on. Settings shows
when a change is still waiting for the account to confirm it.

If a change cannot reach the account, den-kit tries again. It checks whether the account
has changed before saving a pending answer. If it has, den-kit keeps each kind turned off
in either answer at that check. A later change on another device can still turn it on.
Turning a switch off counts as a new choice even if the account already says off. An
older choice waiting on another device cannot undo it.

To check that a pending change belongs to the same account on this device, den-kit
keeps a comparison value from the account service with the answer. It returns that
value only with changes to these settings and clears it at sign-out. If the account
changes, den-kit keeps the device's opt-outs and tells you about any unconfirmed change.

Each change carries a fresh random ID. If the reply is lost, den-kit can recognize its
own last change and still apply a later choice you made offline. If it cannot tell whose
change turned a kind off, it keeps that kind off. Check the setting and turn it on again
if you want to send that data.

Before signing out, den-kit tries to send any pending change. If the session ends before
the account confirms it, den-kit keeps a notice until you dismiss it, even if you close
Settings or reopen den-kit. Check **Settings** → **Data** while signed in to make sure
the other devices follow your choice.

After sign-out or when the sign-in expires, this app or browser uses its own answer again.
Anything it learned was turned off on the account, even on another device, stays off here.
Turning it on for the account alone does not turn it back on here after sign-out. If usage
data stays on, den-kit uses a new install ID.

## Crash reports

A crash report says what went wrong when den-kit failed, so that it can be fixed. Reports go
to [Sentry](https://sentry.io) and are made with its SDK, of which den-kit keeps only the
parts that report errors ([consent/crash-report.ts](../consent/crash-report.ts)).

A report holds:

- an error nobody caught in den-kit's page or, in the app, in its main process: its type, its
  message (the first 500 characters) and where in den-kit's code it happened, with the ID each
  of those files got when den-kit was built, the same for everyone who runs that build
- den-kit's version
- the name of the environment that sent it, such as `production` or `staging`, as the release or
  the deployment gives it: the same for everyone who uses that release or deployment
- in the app, the system and its version, the processor's kind, the memory size, the graphics
  card and Electron's version
- in the app, when one of its processes crashes, that process's crash dump. A crash dump is the
  memory of the process at that moment, so it can hold parts of the open work and of anything
  else the process held

A report does not hold an ID of the person, the install or the device, the computer's name, a
record of what happened before the error, or the page's address. den-kit takes the person's
home folder and the keys the app holds out of every text in a report. Crash dumps go as they
are. The request that carries a report tells Sentry the network address it comes from and, in
a browser, which browser it is, as every request does.

Because a report carries no ID, it is not linked to usage data, an install or an account.

Nothing is sent while crash reports are off. The app starts Sentry only when they are on, and
a launch with them off removes the crash dumps and unsent reports an earlier launch left.
Turning them off stops all sending at once, unsent reports included. The browser editor loads
Sentry's SDK only once they are on.

## Feedback

Feedback is what a person writes to the people who make den-kit and sends from the feedback
form ([usage.md](usage.md#sending-feedback)). den-kit's question about usage data and crash
reports does not cover it: nothing of a feedback leaves the device before the person chooses
**Send**, and the form shows all of it first. It goes to the account service den-kit was built
with, under the account the person is signed in to, so the people who run that service know
who sent it. A den-kit built without an account service has no feedback form.

A feedback holds:

- the text the person wrote
- the files that have a check mark in the form: a picture of den-kit's window as it was when
  the form opened (the app only), the open work as a work file with the assets the form
  counts, the work's conversation with the AI, and the files the person added
- the diagnostics, which the form shows under **Diagnostics included** exactly as they are
  sent ([src/editor/feedback-diagnostics.ts](../src/editor/feedback-diagnostics.ts)):
  den-kit's version and build, and whether it runs as the app or in a browser; the system and
  its version, the processor's kind and number, the memory size as in usage data, the browser
  engine, the language and the window's size; the sound's state, sample rate and output
  latency, and how many MIDI inputs there are; how the AI is reached, its model and its state;
  the open view, the state of the compiler and of the code tools, and den-kit's own messages
  about the open work, which can name its modules and quote its code

The diagnostics hold no ID of the install or the device, no names of audio or MIDI devices
and no time zone.

The draft is kept in den-kit's own storage on the device until it is sent or deleted. The AI
can read and write it when the person asks it to ([architecture.md](architecture.md#feedback)),
and only the person sends it.

## Changing what is sent

[src/editor/usage/catalog.ts](../src/editor/usage/catalog.ts) is the list of records as code,
with the rules for changing it, and a test keeps the tables above in step with it. A record of
a kind of data that den-kit's question does not name needs a new version of the question
first ([src/editor/data-consent.ts](../src/editor/data-consent.ts)).
