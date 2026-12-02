# Stage 2/3 Test Notes

**Scope:** appearance presets, preferences, shared scheduler, system provider, system-monitor widget (including disk/load/uptime), right-click actions, monitor reflow wiring, and packaging.

**Environment:** Zorin OS 18.2; GNOME Shell 46.0 (nested and real Wayland client); GJS 1.80.2; one 1920x1080 monitor; extension UUID `zorin-desktop-widgets@abid.local`.

The Stage 0 real-session gate is partly passed: the extension is active in the real session and the clock renders on the desktop. Drag responsiveness, desktop-icon interaction, and lifecycle checks remain under test.

## Resource guard

- Before each heavy test, the run checks `MemAvailable`.
- The prefs UI test skips when less than 1.2 GiB is available.
- Nested Shell sessions are run one at a time under `dbus-run-session` and are killed before the next step.
- After the runs, `ps` was checked for nested Shells. One earlier `dbus-run-session` wrapper left its nested Shell behind after the first action test; the exact process was identified by its nested display name, terminated, and rechecked. The final v5 action run used a process-group kill and a unique nested display; no test process remained afterward.
- The final nested action run started with 1.66 GiB `MemAvailable` and used `GSK_RENDERER=cairo`; it was skipped earlier while available memory was below the 1.5 GiB nested-shell guard.
- The v6 context-menu runs started with between 1.66 GiB and 2.18 GiB available; the packaged-load run started with 2.42 GiB. All stayed above the 1.5 GiB guard, used unique nested display names, and used process-group cleanup; no nested Shell remained afterward.
- No attempt was made to relieve memory pressure by closing the live session or its applications.

## Results

### Appearance model

- `normalizeAppearanceRecord()` accepts only `default`, `midnight`, `light`, `accent`, and `transparent` presets.
- Invalid colours and unknown override keys are dropped; border radius is clamped to 0–64.
- `ui/appearance.js` replaces preset classes rather than accumulating them and rebuilds inline overrides correctly.
- Unit test: **PASS**.

### Preferences

- Real GTK4/Adw window construction was exercised on the live Wayland display with the installed GNOME Shell `ExtensionPreferences` resource registered and the extension's actual `prefs.js` imported unmodified. The metadata/directory handed to the base was a test fixture.
- The test used isolated `XDG_DATA_HOME` files containing one clock and one system-monitor instance, with their layout and appearance documents.
- One **Widgets** page is created. **Your widgets** lists both instances with independent expander rows and Remove buttons.
- Clock rows expose 12/24-hour, seconds, and date. System rows expose CPU, memory, network, disk, load, uptime, temperature, title, and compact layout. Both expose visible, lock, pause, preset, corner radius, and surface opacity controls.
- The three new system switches were constructed from an isolated persisted widget with all rows enabled: all three started active. Toggling disk off produced a 402-byte full-state `update` action with disk false, load/uptime true, and both appearance and flags present. The action fits the 2048-byte channel limit.
- The preferences reader gives disk/load/uptime a false default when the keys are absent, so older widgets stay unclipped.
- Toggling the 24-hour switch queued an `update` action with the full clock settings; toggling date afterwards preserved the earlier 24-hour change rather than reverting it.
- Changing surface opacity queued the existing `light` preset, radius 20, and opacity 0.7 without losing the other overrides.
- The duplicate button queued `duplicate`; Remove queued `remove`; the Add buttons queued `create` with the correct type. Every action had a unique ID.
- Preset combo contains four items; interval spin starts at 5 with bounds 2–60; the global switches are present (resize handles, network, temperature).
- Closing the window disconnects the local settings listeners without error.
- On this Zorin installation the GNOME Extensions app is not installed and Zorin Appearance does not expose extension preferences. The same window is reachable with `gnome-extensions prefs zorin-desktop-widgets@abid.local`; a searchable **Desktop Widgets** launcher was added at `~/.local/share/applications/zorin-desktop-widgets-prefs.desktop`.
- Schema reads and writes succeeded with the keyfile backend in an isolated config directory.
- Result: **PASS**.

### Scheduler

- Two subscribers share one provider collection.
- The provider keeps running while one subscriber remains.
- The provider stops after the last unsubscribe and restarts for a new subscriber.
- `destroy()` is idempotent.
- Result: **PASS**.

### System provider

- Live readings were collected from the host.
- CPU percentage is computed from consecutive `/proc/stat` samples; the first sample is intentionally `null`.
- Memory reports total/used bytes from `/proc/meminfo`.
- Network reports receive/transmit rates for the default-route interface (`enp2s0` on this host).
- Temperature reports the warmest readable hwmon sensor (`coretemp`, 61 °C during the run).
- Disk capacity/usage comes from an asynchronous GIO filesystem-info query for the home filesystem, not from a spawned `df`. The result is cached for 60 seconds so the 5-second scheduler tick does not re-query the filesystem every time.
- Load average comes from `/proc/loadavg`; uptime comes from `/proc/uptime`.
- Missing optional sources return `null` rather than failing the whole provider.
- Result: **PASS**.

### Stage 2 nested test

Private D-Bus, isolated `XDG_DATA_HOME`/`XDG_CONFIG_HOME`, keyfile settings backend, and a temporary extension tree:

- Extension settings schema was available.
- Per-instance `light` preset and inline background/radius overrides were stored; unknown override keys were dropped.
- Global `accent` preset reached a new system-monitor actor.
- System-monitor settings inherited the global network/temperature preferences.
- Pause stopped the subscription; resume restarted it.
- Locking hid the resize handle; unlocking restored it.
- CPU rendered `13%` after 2250 ms at a 2 s sampling interval.
- Disabled network/temperature rows stayed hidden.
- Removing both widgets left an empty snapshot and persisted empty documents.
- Final assertions: **0 failures**.

### Context menu and v6 system rows

- A temporary nested extension imported the controller and created a system-monitor instance with disk, load, and uptime enabled.
- After the first scheduler tick, all three rows were visible and no longer showed the empty `—` value.
- `WidgetFrame._openContextMenu()` created a PopupMenu parented to `Main.uiGroup`; the menu opened without a parent/stage error.
- Lock, unlock, duplicate, hide, and the confirmed submenu remove path were exercised through the frame callback. The duplicate was removed; the original was hidden, restored, and later removed through the confirmed path.
- Menu teardown now closes first and destroys on a short deferred timer. The run contained no extension `JS ERROR` or menu/stage `CRITICAL`; the only critical was a GIO connection warning after the nested Shell was intentionally terminated.
- Locked-state menu opening, duplicate removal, hide/restore, and confirmed removal of the original were included; the final teardown delay was 400 ms.
- Result: **PASS**. The test invoked the opener directly and also drove `_onPress()` with a synthetic button-3 event, which opened the menu; the real Clutter pointer path still needs a desktop right-click check.

Command pattern used:

```sh
avail=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
[ "$avail" -ge 1200000 ] || exit 2
dbus-run-session -- gnome-shell --nested --wayland --no-x11 --wayland-display="$WAYLAND_DISPLAY"
```

### Packaged install

- `tools/pack.sh` compiles the schema, packages `compat`, `core`, `host`, `providers`, `ui`, and `widgets`, includes `prefs.js`, and appends `schemas/gschemas.compiled`.
- The ZIP was installed into a temporary `XDG_DATA_HOME`.
- A seeded system-monitor instance loaded from the installed package; the schema directory resolved and the widget ran.
- The v6 package was loaded in a fresh isolated nested Shell. It registered both widget types, restored/seeded the clock, and persisted its documents; it stayed alive for six seconds with no extension JS errors.
- Result: **PASS**.

### Release checks

- `tools/check.sh` validates the GSettings schema, parses all 21 extension modules as ES modules, and compares 23 packaged entries with the source tree. Result: **PASS**.
- `tools/install.sh` was exercised in an isolated `XDG_DATA_HOME`: first and repeated installs created the correct symlink, and a non-symlink target was refused without modification.
- The syntax checker was also tested against a deliberately malformed module and returned a non-zero exit.
- A GitHub Actions workflow runs the same checks on pushes and pull requests.

### Preference action path

- An isolated nested Shell loaded the controller through a temporary extension with private D-Bus, data/config directories, and the keyfile settings backend. The controller seeded a clock, then consumed JSON actions through the same `pending-action` consumer used by the real preferences window.
- `update` applied 12-hour mode, no seconds, hidden date, the `light` preset, radius 20, opacity 0.7, and the locked flag to the clock. The actor opacity became 179/255, the resize handle hid, and the date label hid.
- A second `update` paused the clock and stopped its timer.
- `update` on a new system monitor hid its CPU, memory, network, temperature, and title rows, applied the compact class, and persisted the new settings.
- `duplicate` preserved style and settings and offset the copy by 24 px; `remove` deleted the copy; `create` added another system monitor. Every action cleared the key and persisted the resulting documents.
- Result: **PASS**.

### Fallback settings

- The API harness was run with a metadata file that has no settings schema.
- `ExtensionSettings` fell back to defaults and the clock API/lifecycle tests still passed.
- Result: **PASS**.

### Real-session observations

- `gnome-extensions info` reports the extension as enabled and `ACTIVE`; the clock and system-monitor instances were restored at their persisted positions.
- The host selected the window-group option and logged stacking below normal windows and relative to `Desktop Icons`.
- The first real drag felt laggy. The frame now skips actor resizing, child layout, and unchanged geometry updates during a move; the installed live Shell still has the earlier cached ES module set, so this needs a logout/login and a real retest.
- The preferences window opens on the real Wayland display from the command above. The new per-widget list and action payloads were verified against isolated persisted documents; the live controller will accept them after the same logout/login.

## Known limitations

- The nested keyfile GSettings backend does not reliably emit change notifications because file monitoring is unavailable; live interval changes therefore need a real dconf session check. Initial values, direct writes, and the explicit action consumer were verified.
- Management is split between the desktop menu and preferences: the menu covers preferences, lock/unlock, hide, duplicate, and confirmed remove, while hidden widgets must be restored from preferences.
- Multi-monitor reflow is wired through `DesktopHost` but cannot be verified on this single-monitor host.
- The system monitor is read-only: CPU, memory, network, disk, load, uptime, and temperature. Battery is not implemented; this host has no battery.
- The first CPU and network rates appear one interval after subscription; the UI shows `—` until then.
- Zorin Desktop Icons coexistence is observed while idle, but dragging over icons, icon clicks outside the widget, and input quality still need a real-session retest.
- Measured idle RSS/CPU and disable/enable cleanup still need a real-session check.
- `gnome-extensions disable` followed by `enable` recreates the widgets but keeps cached ES modules; it does **not** load changed JavaScript. A Shell restart (logout/login) is required.

## Next real-session checks

1. Log out and back in to load the drag update, right-click menu, and per-widget action consumer, and to rescan the installed extension/schema.
2. Confirm the extension is enabled. Use the **Desktop Widgets** launcher (or the command above) for preferences.
3. Confirm the widget is above Zorin Desktop Icons and below normal windows.
4. Open preferences and inspect **Your widgets**. Toggle 12/24-hour mode, seconds, date, system rows including disk, load, and uptime, compact layout, lock, pause, and visibility; confirm each change reaches the running widget.
5. Change per-widget preset, radius, and opacity; confirm the change is limited to that widget and survives reopening preferences.
6. Right-click each widget while unlocked and locked. Confirm the menu opens in both states, Preferences launches the window, lock toggles, hide removes it from view, duplicate offsets the copy, and Remove requires the submenu confirmation.
7. Use Duplicate and Remove from preferences; confirm the list refreshes and placement is offset.
8. Drag, resize, and drag again to judge whether the frame optimization removed the lag. Click desktop icons outside the widget.
9. Disable and re-enable; confirm actors, timers, and subscriptions return to baseline.
10. Restart the Shell; confirm position, size, preset, and widget settings survive.
11. Record idle and loaded RSS/CPU.
