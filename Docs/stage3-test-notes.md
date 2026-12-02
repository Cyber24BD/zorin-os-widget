# Stage 3 test notes — shared services, Network and Power widgets

**Environment:** Zorin OS 18.2, GNOME Shell 46.0, GJS 1.80.2, Wayland, 1920×1080.

## What changed in version 7

- Added the standalone **Network** widget with live rates, today/month totals, active interface, and tracking start date.
- Removed the network row and `system-monitor-show-network` setting from System Monitor.
- Added persisted local network accounting with `network-usage.json`.
- The Network provider keeps sampling while the extension is enabled even when no Network widget is visible.

## Automated checks

```sh
./tools/check.sh
```

Result:

- GSettings schema compiles with `--strict`.
- 25 extension modules parse as ES modules.
- Network provider and power action tests pass.
- Packaged payload matches all 27 source entries.

Covered accounting cases:

- first sample establishes a baseline and shows zero usage;
- byte deltas update today, month, and lifetime totals;
- live rates use the elapsed time between samples;
- local midnight rolls over to a new day and keeps the month total;
- a new month starts with fresh day/month buckets;
- reboot (`boot_id` change) discards the baseline without adding a false delta;
- counter reset and gaps over five minutes discard attribution;
- interface switch starts a new baseline;
- state saves and reloads as version 1;
- invalid version files are rejected;
- a null store document falls back to a zero state.

Power action tests cover:

- the exact D-Bus destination, path, interface, and method for Lock screen, Log out, Suspend, Restart, and Power off;
- logout mode 1 and non-interactive suspend arguments;
- request timeout and unavailable-bus errors;
- propagation of D-Bus failures to the widget.

The automated tests use fake buses and never invoke a live power action.

Run the provider tests directly with:

```sh
gjs -m tests/networkUsage.test.js
gjs -m tests/powerActions.test.js
```

## Live provider smoke test

The provider was exercised against the real host `/proc` and `/sys` interfaces with a synthetic store:

- default route resolved to `enp2s0`;
- `/sys/class/net/enp2s0/operstate` reported `up`;
- first sample returned no rate and zero totals;
- after 2.2 seconds the second sample reported approximately 4.2 KiB/s receive and 4.7 KiB/s transmit;
- the same byte delta was added to today, month, and lifetime totals;
- a version 1 document was produced on flush.

## Nested Shell validation

A nested GNOME Shell 46 session was run with isolated `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, and `GSETTINGS_BACKEND=keyfile` settings, using the packaged version 7 extension and a single Network widget:

- `gnome-extensions info` reported version 7 and state `ACTIVE`;
- the Network widget was created and restored from `instances.json`;
- the controller log showed `registered network v1` and a running Network instance;
- the provider resolved `enp2s0` and wrote an isolated `network-usage.json` with 111,440 receive bytes and 23,426 transmit bytes over roughly 30 seconds;
- no extension JavaScript errors or criticals appeared in the Shell log.

This validates the controller wiring, scheduler subscription, provider reads, widget creation, and persistence path. Visual inspection of the widget on the live desktop still needs the logout/login checklist below.

## Nested Shell validation — version 8

A second isolated nested Shell run installed packaged version 8 with both a Network and a Power widget:

- `gnome-extensions info` reported version 8 and state `ACTIVE`;
- both widgets were created (`2 instance(s), 2 actor(s)`);
- the Power instance reported `hasActor: true` and `running: true`;
- no St CSS warnings or extension-originated errors appeared while the widgets were running;
- the real lock action was invoked through the extension provider against the isolated nested ScreenSaver service; `GetActive` changed from `false` to `true`, proving the destination, method, and callback path.

No logout, restart, suspend, or power-off action was invoked during testing. Those remain for the real-session checklist.

## Version 8 — Power widget

Version 8 adds a Power widget with one-click **Lock screen**, **Log out**, **Suspend**, **Restart**, and **Power off** rows. Actions go through the GNOME session manager, logind, and the ScreenSaver service; no shell command is constructed. Each action can be hidden per widget, destructive rows are styled separately, and the buttons are disabled while a request is in flight.

The actions are intentionally immediate and do not show a confirmation dialog. Save work before testing Log out, Restart, or Power off.

## Real-session validation checklist

These items require a logout/login so GNOME Shell reloads the ESM modules and the new schema:

1. Log out and back in.
2. Confirm `gnome-extensions info zorin-desktop-widgets@abid.local` reports version 8.
3. Open Preferences and confirm **Network** and **Power** appear under **Add widgets**.
4. Add a Network widget and confirm the five rows render with the approved labels.
5. Confirm the live **Now** row updates every five seconds.
6. Confirm **Today** and **This month** increase while browsing or downloading.
7. Confirm `~/.local/share/zorin-desktop-widgets/network-usage.json` appears with mode `0600`.
8. Confirm the existing System Monitor no longer shows a network row or network default switch.
9. Add a Power widget and confirm all five rows render. Test **Lock screen** first.
10. Test **Suspend** only after saving work. Test **Log out**, **Restart**, and **Power off** only when ready to end the session.
11. Restart the extension, or log out/in again, and confirm widget geometry, Network totals, and Power settings survive.
12. Disable and re-enable the extension and confirm both widgets restore.

## Known limits

- Only the active default-route interface is counted; VPN/virtual interfaces are not added separately.
- Accounting stops while the extension is disabled or the user is logged out.
- The first live rate appears after the second sample (about five seconds after enable).
- Up to about 30 seconds of accounting can be lost if the Shell exits abruptly before the periodic flush.
- No per-application or per-interface breakdown is stored.
- Power actions run immediately. Locking the Power widget prevents moving and resizing only; it does not guard the action rows.
- Logout may be delayed or blocked by applications that inhibit session logout. Suspend availability depends on system policy.
