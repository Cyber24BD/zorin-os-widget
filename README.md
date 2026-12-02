# zorin-os-widget

A GNOME Shell extension that puts draggable, resizable widgets on the Zorin OS desktop.

The extension is written in GJS and uses GNOME Shell's St/Clutter toolkit. It is designed for Zorin OS 18.2 with GNOME Shell 46 and has been developed and tested on Wayland.

## Included widgets

- **Clock** — time, optional seconds, date, and 12/24-hour format.
- **System monitor** — CPU, memory, network, disk usage, load average, uptime, and temperature. Each row can be shown or hidden.

## Features

- Draggable and resizable desktop widgets with per-widget bounds.
- Widgets sit above Zorin Desktop Icons and below normal application windows.
- Right-click menu for preferences, lock/unlock, hide, duplicate, and confirmed removal.
- Locking prevents accidental drags and resizes while keeping the context menu available.
- Preferences for widget visibility, pausing, locking, refresh interval, appearance preset, corner radius, and surface opacity.
- Per-widget appearance overrides on top of a global preset.
- Versioned JSON persistence with safe writes and invalid-file quarantine.
- A shared scheduler deduplicates provider polling when multiple system monitors are present.
- No external helper process or database; readings come from `/proc`, `/sys`, hwmon, and an asynchronous GIO disk query.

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

Open preferences with:

```sh
gnome-extensions prefs zorin-desktop-widgets@abid.local
```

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

It validates the GSettings schema, parses every extension module as an ES module, and verifies that the committed package still matches the source tree. The same script runs in GitHub Actions on every push to `main`.

## Project layout

```text
extension/
  extension.js        Entry point and lifecycle
  prefs.js            GTK4/libadwaita preferences window
  core/               Controller, instances, scheduler, storage, settings
  host/               Desktop window-group integration
  providers/          System metric collection
  ui/                 Frame, appearance, and input handling
  widgets/            Clock and system-monitor implementations
  schemas/            GSettings schema
  stylesheet.css      Shell/St styles
tools/pack.sh         Builds the installable ZIP
tools/check.sh        Schema, syntax, and package consistency checks
tools/install.sh      Development symlink installer
dist/                 Packaged extension
Docs/                 Architecture and test notes
```

## Documentation

- [Backend architecture](Docs/zorin-desktop-widgets-backend-architecture.md)
- [Stage 2 test notes](Docs/stage2-test-notes.md)

## Known limitations

- Tested with a single monitor; the multi-monitor code path is wired but has not been verified on real hardware.
- The system monitor is read-only. Battery reporting is not implemented; the development host has no battery.
- CPU and network rates appear one refresh interval after a widget subscribes.
- GNOME Shell caches extension ES modules, so JavaScript changes require a logout/login rather than a disable/enable cycle.
- The extension targets GNOME Shell 46. Other Shell versions may need porting.

## Development notes

The implementation deliberately avoids external dependencies. System data is read from procfs/sysfs/hwmon, disk usage uses GIO's asynchronous filesystem query, and all state is stored as versioned JSON under the user's data directory.

No license file is included yet.
