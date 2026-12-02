# Stage 1 core-foundation test notes

Date: 2026-12-02

## Scope

Stage 1 covers the backend foundation:

- widget registry and definition contract;
- instance manager with multiple instances, duplicate, remove, flags, settings, and geometry;
- versioned JSON documents and atomic, permission-restricted persistence;
- lifecycle flags (enabled, visible, paused, locked) and cleanup;
- desktop host adapter, widget frame, clock widget, and diagnostics.

This note records nested-Shell evidence. It does not replace the real-session host gate.

## Implementation map

| Area | File |
|---|---|
| Extension entry point | `extension/extension.js` |
| Controller and persistence wiring | `extension/core/controller.js` |
| Versioned documents and validation | `extension/core/documents.js` |
| Atomic JSON storage and quarantine | `extension/core/storage.js` |
| Widget definition registry | `extension/core/registry.js` |
| Instance manager and geometry | `extension/core/instanceManager.js` |
| Instance lifecycle and cleanup | `extension/core/widgetInstance.js`, `extension/core/lifecycle.js` |
| Desktop host insertion and restacking | `extension/host/desktopHost.js` |
| Shell private-API boundary | `extension/compat/shell.js` |
| Frame drag/resize | `extension/ui/widgetFrame.js` |
| Clock widget | `extension/widgets/clockWidget.js` |
| Diagnostics | `extension/core/diagnostics.js` |
| Stylesheet | `extension/stylesheet.css` |
| Packaging | `tools/pack.sh` |

The packaged artifact has 20 entries and is built from the source tree, excluding
the unused `stage0Widget.js` prototype.

## Test environment

- Zorin OS 18.2, GNOME Shell 46.0, GJS 1.80.2, Wayland.
- Nested Shell: `gnome-shell --nested --wayland --no-x11`, isolated D-Bus session, isolated `XDG_DATA_HOME` and `XDG_CONFIG_HOME`, `GSETTINGS_BACKEND=keyfile`.
- Nested screen: 800x600 work area, with a GTK4/GJS fullscreen window titled `@!0,0;BDHF` used as a DING-like desktop window.
- The real Zorin Desktop Icons extension was also enabled in one nested run. Its DING process launched, but no desktop window appeared in that isolated session, so coexistence remains unverified.

## Results

| Check | Result | Evidence |
|---|---|---|
| All modules parse | Pass | GJS module parse check: 14 files, 0 failures |
| First-run seed | Pass | Missing `instances.json` created one clock plus layout and appearance documents |
| File permissions | Pass | `instances.json`, `layout.json`, `appearance.json` are mode 600 |
| Default placement | Pass | Clock placed at top-right of the nested work area; `536,32` at 800 px width |
| Multi-instance restore | Pass | 5 records restored: 3 actors, 2 without actors (disabled and unknown type) |
| Unknown type retention | Pass | `futureWidget` retained in `instances.json`, skipped at runtime with one warning |
| Paused instance | Pass | Actor exists, clock timer is stopped (`running=false`) |
| Hidden instance | Pass | Actor exists, actor hidden, clock timer is stopped |
| Disabled instance | Pass | No actor, no timer, configuration retained |
| Disable/enable cleanup | Pass | Actors destroyed and recreated; 5 records and 3 actors after re-enable |
| State stability across reload | Pass | Save-file hashes unchanged when no geometry or settings changed |
| Controller API | Pass | Create, duplicate, settings, pause, hide, remove, geometry, and snapshots |
| Geometry clamping | Pass | Out-of-range request became `620,516,180x84` inside the 800x600 work area; monitor 99 became 0 |
| Duplicate offset | Pass | Duplicate placed 24 px down/right of its source |
| Frame move | Pass | Simulated drag moved `100,100` to `150,130`; one commit |
| Frame resize | Pass | Simulated resize changed `200x100` to `250x130`; second commit |
| Locked frame | Pass | Press returned propagate and left no stage capture |
| Corrupt JSON recovery | Pass | Invalid file quarantined as `instances.invalid-*.json`; a default clock replaced it |
| Missing-document repair | Pass | Valid instances plus missing layout and appearance loaded one clock; both documents were written with mode 600 |
| Packaged extension | Pass | Built zip unzipped into an isolated profile; first-run flow and persisted documents worked |
| Extension JS errors | Pass | No extension JS errors or import errors in the tested flows |

Two implementation bugs were found and fixed during this test round:

- `GLib.timeout_add_seconds` requires the priority argument in GJS; the diagnostics snapshot timer was corrected.
- `Gio.File.copy_async` requires the progress-callback slot; quarantine copies now pass `null`.
- Malformed JSON was initially rethrown before quarantine; parsing now happens inside the recoverable load path.
- A missing or recovered layout/appearance file was not rewritten when instances were already valid; the controller now repairs every non-ok document.

## Not yet verified

- Real Zorin Desktop Icons window stacking and pointer coexistence.
- Real mouse click, drag, and resize in the logged-in session.
- Shell restart/login restoration in the real session.
- Lock screen, overview, fullscreen-window, and workspace transitions.
- Multi-monitor behaviour.
- Measured CPU and RSS.
- GSettings, preferences UI, themes, providers, and the shared scheduler (later stages).

## Real-session status

The extension is installed as a symlink:

```text
~/.local/share/gnome-shell/extensions/zorin-desktop-widgets@abid.local
  -> /home/abid/Desktop/Wigeds/extension
```

At the time of this note the live Shell had not scanned that directory, so
`gnome-extensions list --user` returned no entries and
`gnome-extensions enable zorin-desktop-widgets@abid.local` reported that the
extension does not exist. A logout/login is required before the real gate can
run. GNOME Shell on Wayland does not hot-load a newly installed extension.

The UUID has been added to `org.gnome.shell enabled-extensions` so the extension
will load on the next login. If it fails to load, check
`~/.local/share/gnome-shell/extensions/` and the Shell journal first.

## Real-session gate commands

```sh
# After logout/login:
gnome-extensions enable zorin-desktop-widgets@abid.local
journalctl -f -o cat /usr/bin/gnome-shell
```

Manual checks:

1. The clock is visible above the wallpaper and above desktop icons.
2. The clock is below normal application windows.
3. Drag the clock; only the clock moves.
4. Resize from the bottom-right handle.
5. Click icons and empty desktop outside the widget; both still work.
6. Disable and re-enable the extension; position and size are restored.
7. Log out/in; position and size are restored.
8. Disable the extension; no widget actor or timer remains.
9. No new Shell errors appear.

## Next implementation step

Run the real-session gate, then proceed to Stage 2: multi-monitor placement,
theme/appearance resolution, GSettings, and preferences. Do not claim host
compatibility until the real-session result is recorded.
