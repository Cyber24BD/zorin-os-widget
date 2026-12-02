# Stage 0 host-layer test notes

Date: 2026-12-02

## Scope

Validate the Option A host model before starting Stage 1:

- A widget actor is inserted into `global.window_group`.
- It is stacked directly above the desktop-icons window and below normal windows.
- Pointer input inside the widget reaches the widget; input outside it reaches the desktop.
- Position and size persist across extension reload and Shell restart.
- Disable/enable removes the actor, timers, and signal handlers.

The fully interactive gate still has to be confirmed in the real logged-in session. This note records what the nested harness proved and what it cannot prove.

## Environment

- Zorin OS 18.2, GNOME Shell 46.0 (Zorin build), GJS 1.80.2, Wayland.
- One 1920x1080 monitor.
- Zorin Desktop Icons 50.3.1 installed. The nested test uses a DING-like Wayland window instead of the real extension process.

## Nested harness

The harness starts an isolated GNOME Shell:

```sh
gnome-shell --nested --wayland --no-x11 --wayland-display=wayland-wigeds-test
```

It uses a separate D-Bus session, isolated `XDG_CONFIG_HOME` and `XDG_DATA_HOME`, and `GSETTINGS_BACKEND=keyfile`. A GTK4/GJS test window titled `@!0,0;BDHF` is made fullscreen on the nested display to imitate the DING desktop window. The extension detects it through the same title prefix and window-type rules used for the real desktop.

The real DING process cannot start reliably inside this isolated bus, so the test window is the only desktop-like client. This is why the result below is evidence for the host mechanism, not a substitute for the real-session gate.

## Results

| Check | Result | Evidence |
|---|---|---|
| Actor host | Pass | `actor added to global.window_group; children=2` |
| DING-like detection | Pass | Detected the fullscreen Wayland window titled `@!0,0;BDHF` |
| Stacking above desktop | Pass | `stacking: widget placed above desktop-icons window` |
| Input inside widget | Pass | Center pick at `PickMode.REACTIVE` returned the widget actor |
| Input outside widget | Pass | Pick returned the desktop surface actor, not the widget |
| Resize handle | Pass | Bottom-right handle is mapped and picked at its corner |
| Position persistence | Pass | State restored after a nested Shell restart |
| Size persistence | Pass | A 446x284 size was restored after restart |
| Disable cleanup | Pass | Disable removed the actor; re-enable restored `children=2` |
| Extension errors | Pass | No extension JS errors in the nested logs |
| Real DING window | **Not yet verified** | Requires the real session |
| Real click/drag/resize | **Not yet verified** | Requires the real session |

The test also produced unrelated GNOME Shell and portal noise from the isolated bus and from shell shutdown. That noise is not attributed to the extension.

## Real-session gate

1. Log out and back in once so GNOME Shell scans the installed extension directory.
2. Enable `zorin-desktop-widgets@abid.local` and keep Zorin Desktop Icons enabled.
3. Confirm the clock actor is visible above the wallpaper and above the icons window, and below normal application windows.
4. Click and drag the widget. Confirm that only the widget moves.
5. Drag the bottom-right handle. Confirm that the widget resizes and stays inside the work area.
6. Click desktop icons and empty desktop outside the widget. Confirm that both still work.
7. Disable and re-enable the extension. Confirm that the widget reappears at the saved position and size.
8. Restart the Shell or log out/in. Confirm that the position and size survive.
9. Watch the Shell log for new errors:

```sh
journalctl -f -o cat /usr/bin/gnome-shell
```

10. Disable the extension and confirm that no widget actor remains. The extension logs `destroyed; host actors/timers released`.

## Packaging

```sh
./tools/pack.sh
```

Output: `dist/zorin-desktop-widgets@abid.local.shell-extension.zip`.

Development install uses a symlink instead of the zip:

```sh
ln -s "$PWD/extension" \
  "$HOME/.local/share/gnome-shell/extensions/zorin-desktop-widgets@abid.local"
```

Do not enable the prototype until the real-session gate is being run.

## Stage 1 recheck

Date: 2026-12-02

The Stage 1 clock uses the same host adapter and was rechecked in the nested
harness:

- one clock actor was inserted into `global.window_group`;
- the host placed it above the fake `@!0,0;BDHF` window;
- disable destroyed the actor and re-enable recreated it;
- the packaged zip was tested in an isolated profile, not only the source symlink.

A nested Shell was also started with the real Zorin Desktop Icons extension
enabled. The DING process launched, but it did not create a desktop window in
the isolated session, so the real desktop-window interaction is still not
verified. The live Shell has not yet scanned the newly installed extension;
logging out and back in is required before the real gate.

See `Docs/stage1-test-notes.md` for the Stage 1 test matrix and remaining checks.
