# zorin-os-widget

A GNOME Shell extension that puts draggable, resizable widgets on the Zorin OS desktop.

The extension is written in GJS and uses GNOME Shell's St/Clutter toolkit. It is designed for Zorin OS 18.2 with GNOME Shell 46 and has been developed and tested on Wayland.

## Included widgets

- **Clock** — time, optional seconds, date, and 12/24-hour format.
- **System monitor** — CPU, memory, disk usage, load average, uptime, and temperature. Each row can be shown or hidden.
- **Network** — live receive/transmit speed, data used today and this month, the active interface, and the tracking start date.
- **Power** — one-click lock screen, log out, suspend, restart, and power off.
- **Capture** — screenshots and screen recordings from the desktop, with area selection, optional microphone/system audio, folder shortcuts, and quick capture options.

## Features

- Draggable and resizable desktop widgets with per-widget bounds.
- Widgets sit above Zorin Desktop Icons and below normal application windows.
- Right-click menu for preferences, lock/unlock, hide, duplicate, and confirmed removal.
- Locking prevents accidental drags and resizes while keeping the context menu available.
- Preferences for widget visibility, pausing, locking, refresh interval, appearance preset, corner radius, and surface opacity.
- Per-widget appearance overrides on top of a global preset.
- Dedicated network accounting with local-calendar daily and monthly totals, plus live speed.
- One-click session actions through the desktop's standard D-Bus interfaces.
- Screenshot and screen-recording controls in the Capture widget, Quick Settings, a full-screen overlay, and a floating button.
- Area, full-screen, and focused-window screenshots; area and full-screen recordings.
- Optional microphone, system-output monitor, or mixed audio recorded through PipeWire and muxed into the recording.
- Versioned JSON persistence with safe writes and invalid-file quarantine.
- A shared scheduler deduplicates provider polling when multiple widgets are present.
- System readings come from `/proc`, `/sys`, hwmon, and an asynchronous GIO disk query. Capture uses GNOME Shell's screenshot and screencast APIs plus `pw-record` and GStreamer for audio.

## Requirements

- Zorin OS 18.x (tested on 18.2)
- GNOME Shell 46
- GJS 1.80 or newer
- `pw-record` and `gst-launch-1.0` for recordings with audio (part of PipeWire and GStreamer)
- A Wayland session is recommended and is what the current test notes cover. X11 has not been tested.

## Install

### Install the packaged extension

A built package is committed at `dist/zorin-desktop-widgets@abid.local.shell-extension.zip`.

```sh
gnome-extensions install --force dist/zorin-desktop-widgets@abid.local.shell-extension.zip
gnome-extensions enable zorin-desktop-widgets@abid.local
```

Log out and back in after installing or updating the extension so GNOME Shell loads the new JavaScript modules and schema.

### Install from source

```sh
git clone https://github.com/Cyber24BD/zorin-os-widget.git
cd zorin-os-widget
./tools/install.sh
```

The installer compiles the schema and creates a development symlink. It refuses to overwrite an existing non-symlink installation.

Then log out and back in. A symlinked development install picks up edited files after the next login; disabling and re-enabling is not enough because GNOME Shell caches ES modules.

## Usage

- Drag a widget by its body to move it.
- Drag the bottom-right corner to resize it.
- Right-click a widget for Preferences, Lock/Unlock, Hide, Duplicate, and Remove.
- **Remove** is intentionally two-step: open the **Remove widget** submenu and choose **Confirm remove**.
- Hidden widgets can be restored from **Preferences → Your widgets**.
- Add the **Network** or **Power** widget from **Preferences → Add widgets**. Each widget's rows and compact layout can be changed independently.

Open preferences with:

```sh
gnome-extensions prefs zorin-desktop-widgets@abid.local
```

### Network accounting

The Network widget samples the active default-route interface every five seconds. Live rates are derived from the interface byte counters, while daily and monthly totals are accumulated locally and stored in `network-usage.json` under the user data directory.

Accounting runs while the extension is enabled, even when no Network widget is visible, so totals do not depend on having the widget on screen. It stops while the user is logged out or the extension is disabled. Only the active default-route interface is counted; VPN and other virtual interfaces are not added on top.

### Power actions

The Power widget runs an action as soon as its row is clicked. There is no second confirmation: **Log out**, **Restart**, and **Power off** can end the session and discard unsaved work. Use the per-widget switches in Preferences to hide actions you do not want on the desktop.

Actions use the standard session and login D-Bus services. Log out, restart, and power off go through the GNOME session manager so applications receive the normal shutdown request; suspend uses logind. Lock screen uses the GNOME ScreenSaver service.

### Screenshots and recordings

The Capture widget is the main control surface. Add it from **Preferences → Add widgets → Capture**. It provides **Area**, **Screen**, and **Window** screenshot buttons, a **Record** button for the full screen, an **Area** recording button, the last saved file, and shortcuts to the screenshot and recording folders. The gear button opens quick options; the full Capture preferences page holds defaults and hardware choices.

Capture is also available without returning to the desktop:

- **Super+Shift+S** opens the full-screen capture panel.
- **Super+Shift+R** starts or stops a full-screen recording.
- The floating **Capture** button stays above normal and full-screen windows. Click it to open the panel during a recording, or click it while recording to stop.
- The **Capture** Quick Settings tile exposes the same screenshot, recording, audio-mode, and folder actions.

Default folders are `~/Pictures/Screenshots` for PNG screenshots and `~/Videos/Screencasts` for recordings. Both can be changed in preferences; filenames use the configured prefix plus a timestamp.

Screenshots support a delay, an optional cursor, and an optional clipboard copy. Recordings support a countdown, frame rate, cursor, and a maximum duration. Audio is off by default. In **Preferences → Capture → Audio**, choose **Microphone**, **System audio**, or both, then optionally select specific PipeWire devices, gain, channel count, and Opus bitrate. Audio is captured separately with `pw-record` and muxed after recording stops; if no audio device is available the video is still saved, with a notification.

GNOME Shell has no native screencast audio path, so recording audio requires the `pw-record` and GStreamer command-line tools to be installed. System audio uses a PipeWire output monitor and may be silent for applications that block monitor capture. The shortcuts can be cleared in preferences to disable them.

## Build the package

The packaging script compiles the GSettings schema, packages the extension modules, and writes the installable ZIP to `dist/`.

```sh
./tools/pack.sh
```

## Checks

Run the local validation before committing:

```sh
./tools/check.sh
```

The check validates the GSettings schema, parses every extension module as an ES module, runs the network-accounting, power-action, and capture-helper tests, and verifies that the committed package still matches the source tree. The tests cover synthetic counters, day/month rollover, reboot, counter reset, long-gap, and interface-switch cases, the exact D-Bus destinations and arguments used by each power action; filename and folder helpers; and PipeWire device parsing. They run in GitHub Actions.

## Project layout

```text
extension/
  extension.js       Entry point and lifecycle
  prefs.js           GTK4/libadwaita preferences window
  core/              Controller, instances, scheduler, storage, settings
  host/              Desktop window-group integration
  providers/ System and network collection, power actions, capture service
  ui/                Frame, appearance, capture overlay, area selector, and floating button
  widgets/ Clock, system-monitor, network, power, and capture implementations
  schemas/           GSettings schema
  stylesheet.css     Shell/St styles
tools/pack.sh        Builds the installable ZIP
tools/check.sh       Schema, syntax, and package consistency checks
tools/install.sh     Development symlink installer
tests/               Provider unit tests
dist/                Packaged extension
Docs/                Architecture and test notes
```

## Documentation

- [Backend architecture](Docs/zorin-desktop-widgets-backend-architecture.md)
- [Stage 2 test notes](Docs/stage2-test-notes.md)
- [Stage 3 test notes](Docs/stage3-test-notes.md)

## Known limitations

- Tested with a single monitor; the multi-monitor code path is wired but has not been verified on real hardware.
- The system monitor is read-only. Battery reporting is not implemented; the development host has no battery.
- CPU rates appear one refresh interval after a widget subscribes. Network rates need two samples, so the first Network snapshot shows no rate.
- Network accounting covers only the active IPv4 default route. It cannot count while the extension is disabled or the user is logged out, and it does not provide per-application breakdowns.
- Starting with version 7, the System Monitor no longer has a network row. Use the Network widget for live speed and data totals.
- Power actions are intentionally immediate. Locking a widget only prevents moving and resizing; it does not protect its action buttons. Logout can be delayed or blocked by applications that inhibit session logout.
- GNOME Shell's screencast API produces video only. Capture records audio separately and muxes it after stopping, so the save step can take a few seconds for long recordings.
- MP4 recordings use the same Opus audio track as WebM. Some players have limited Opus-in-MP4 support; WebM is the recommended recording format.
- GNOME Shell caches extension ES modules, so JavaScript changes require a logout/login rather than a disable/enable cycle.
- The extension targets GNOME Shell 46. Other Shell versions may need porting.

## Development notes

The system widgets deliberately avoid external dependencies. System data is read from procfs/sysfs/hwmon, disk usage uses GIO's asynchronous filesystem query, and all state is stored as versioned JSON under the user's data directory. Capture uses the desktop's existing PipeWire and GStreamer tools for optional audio.

No license file is included yet.
