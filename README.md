# zorin-os-widget

A GNOME Shell extension that puts draggable, resizable widgets on the Zorin OS desktop.

The extension is written in GJS and uses GNOME Shell's St/Clutter toolkit. It is designed for Zorin OS 18.2 with GNOME Shell 46 and has been developed and tested on Wayland.

## Included widgets

- **Clock** — time, optional seconds, date, and 12/24-hour format.
- **System monitor** — CPU, memory, disk usage, load average, uptime, and temperature. Each row can be shown or hidden.
- **Network** — live receive/transmit speed, data used today and this month, the active interface, and the tracking start date.
- **Power** — one-click lock screen, log out, suspend, restart, and power off.

## Features

- Draggable and resizable desktop widgets with per-widget bounds.
- Widgets sit above Zorin Desktop Icons and below normal application windows.
- Right-click menu for preferences, lock/unlock, hide, duplicate, and confirmed removal.
- Locking prevents accidental drags and resizes while keeping the context menu available.
- Preferences for widget visibility, pausing, locking, refresh interval, appearance preset, corner radius, and surface opacity.
- Per-widget appearance overrides on top of a global preset.
- Dedicated network accounting with local-calendar daily and monthly totals, plus live speed.
- One-click session actions through the desktop's standard D-Bus interfaces.
- Clipboard history for text and links with search, keyboard navigation, pause, and clear controls.
- Choose a clipboard entry to copy it back; optional auto-paste uses **Ctrl+V** or **Ctrl+Shift+V** in terminals.
- Versioned JSON persistence with safe writes and invalid-file quarantine.
- A shared scheduler deduplicates provider polling when multiple widgets are present.
- System readings come from `/proc`, `/sys`, hwmon, and an asynchronous GIO disk query.

## Requirements

- Zorin OS 18.x (tested on 18.2)
- GNOME Shell 46
- GJS 1.80 or newer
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

### Clipboard history

Press **Super+V** to open the clipboard panel. Type to filter the history, use the arrow keys to move, and press **Enter** (or click a row) to put that entry back on the clipboard. With **Paste after choosing** enabled, the entry is pasted into the focused app; terminals receive **Ctrl+Shift+V** instead.

**Manage entries:**

- **Delete** — hover a row and click the trash icon, or select it and press **Delete**.
- **Edit** — hover a row and click the edit icon, or select it and press **Ctrl+E**. Edit the text, then press **Ctrl+Enter** or click **Save** (Escape cancels). Saving updates the entry and copies the new text to the clipboard.
- **Clear** — use the footer **Clear** button to remove all history.
- **Pause/Resume** — footer button or Preferences; keeps existing history but stops recording new copies.

Preferences also expose history size, pause, auto-paste, and the shortcut. The history is stored locally in `clipboard-history.json` under the user data directory with owner-only permissions. Nothing is uploaded.

Only copied text and links are recorded. Images, copied files, and rich formatting are not stored. Pause recording before copying passwords or other sensitive text.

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

The check validates the GSettings schema, parses every extension module as an ES module, runs the network-accounting, power-action, and clipboard-model tests, and verifies that the committed package still matches the source tree. The tests cover synthetic counters, day/month rollover, reboot, counter reset, long-gap, and interface-switch cases, the exact D-Bus destinations and arguments used by each power action, and clipboard deduplication, trimming, filtering, and persistence. They run in GitHub Actions.

## Project layout

```text
extension/
  extension.js       Entry point and lifecycle
  prefs.js           GTK4/libadwaita preferences window
  core/              Controller, instances, scheduler, storage, settings
  host/              Desktop window-group integration
  providers/ System and network collection, power actions, clipboard history
  ui/                Frame, appearance, and clipboard panel
  widgets/ Clock, system-monitor, network, and power implementations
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
- Clipboard history supports text and links only. Images, copied files, and rich formatting are not recorded.
- Auto-paste is best-effort. If no window is focused, or the focused app ignores the synthetic shortcut, the entry remains copied and can be pasted manually.
- GNOME Shell caches extension ES modules, so JavaScript changes require a logout/login rather than a disable/enable cycle.
- The extension targets GNOME Shell 46. Other Shell versions may need porting.

## Development notes

The system widgets deliberately avoid external dependencies. System data is read from procfs/sysfs/hwmon, disk usage uses GIO's asynchronous filesystem query, and all state is stored as versioned JSON under the user's data directory. Clipboard history watches the Wayland selection through GNOME Shell and keeps a bounded local file; it does not need wl-clipboard or a clipboard daemon.

No license file is included yet.
