# Zorin Desktop Widgets — Backend Architecture

**Document type:** Backend and host-boundary architecture specification
**Architecture direction:** GNOME Shell Extension (GJS) frontend with a modular backend
**Primary goals:** User-controlled widgets, extensibility, low resource usage, reliable state persistence, and long-term maintainability
**Status:** Design specification — Stage 0 mechanism observed in the real session (clock and system monitor rendered in the window group); drag quality, desktop-icon coexistence, and restart restoration remain under test; Stages 1–3 implemented against the host interface (Stage 3 is partial: CPU, memory, disk, temperature, live network throughput with daily/monthly usage totals, and one-click session actions). Per-widget preferences now cover add, remove, duplicate, options, flags, and design overrides.
**Validated environment:** Zorin OS 18.2, GNOME Shell 46.0, GJS 1.80.2, Wayland session, single 1920×1080 display
**Revision note:** This revision adds verified platform facts, an orthogonal lifecycle and cleanup contract, provider and scheduler contracts, the open desktop host-layer decision, implementation status for Stages 1–3, and real-session observations including the window-group host path and drag-update optimization. It also records the per-widget preferences surface (options, flags, duplicate/remove, preset/radius/opacity), the one-shot preference action channel, and the allowlisted one-click Power actions. See sections 14–16 and `Docs/stage1-test-notes.md` / `Docs/stage2-test-notes.md`.

---

## 1. Purpose and scope

This document defines the backend architecture for a personal desktop widget system on Zorin OS. It describes the responsibilities and boundaries of the backend that supports a GNOME Shell-based widget interface.

The system must allow the user to:

- Add as many widget instances as practical, without a hard-coded widget-count limit.
- Create multiple instances of the same widget, each with independent settings and placement.
- Enable, disable, show, hide, pause, and resume widgets independently.
- Drag widgets around the desktop and persist their positions.
- Resize, layer, align, and optionally lock widgets in place.
- Choose global themes, per-widget styles, and per-instance appearance settings.
- Configure each widget's data sources, refresh behaviour, and actions.
- Add new widget types without changing the core engine.
- Keep data and settings across logout, restart, extension updates, and system reboot.
- Keep idle CPU and memory use low by sharing services and avoiding unnecessary work.

This is primarily a backend and host-boundary architecture. It defines the contracts, lifecycle, persistence, scheduling, and the open desktop host decision; it does not define final visual design, installation packaging, or implementation code.

## 2. Architectural principles

1. **One host, many widgets:** The system should run through one extension runtime rather than starting a separate process for every widget.
2. **Widget type is not widget instance:** A widget definition describes a type. A widget instance is one user-created copy of that type, with its own identity, settings, style, state, and position.
3. **No fixed widget-count limit:** The engine must not impose an arbitrary count limit. Practical capacity is governed by resource budgets, display space, and the work requested by active instances.
4. **Shared services:** Widgets obtain system information, time, storage, scheduling, and actions through shared backend services rather than implementing duplicate polling or storage logic.
5. **Event-driven by default:** Widgets update when relevant data changes or when a scheduled refresh is due. Unchanged content should not cause unnecessary rendering work.
6. **UI thread stays responsive:** Blocking file access, long-running commands, network requests, and expensive calculations must not run synchronously on the GNOME Shell main loop.
7. **Independent lifecycle:** A failure or invalid configuration in one widget should not unnecessarily disable other widgets or the whole extension.
8. **User-owned configuration and data:** Widget layout, settings, todos, bookmarks, and notes must be stored separately from application code and survive upgrades.
9. **Explicit capabilities:** Widgets receive only the services and actions they need. Custom commands must not become unrestricted shell execution by default.
10. **Backend first, optional acceleration later:** Start with a single GJS runtime. Add a Rust helper service only when profiling demonstrates a real need.

## 3. Runtime and responsibility boundaries

### 3.1 GNOME Shell extension layer

The GNOME Shell extension is responsible for desktop integration and presentation-facing behaviour:

- Creating and removing widget actors on the desktop layer.
- Handling pointer input, drag-and-drop, resizing, selection, and context menus.
- Applying CSS, theme tokens, and visual state.
- Forwarding user actions to backend services.
- Displaying backend data and status.
- Reporting widget visibility and interaction state to the backend.
- Owning the desktop host layer: actor stacking, hit-testing, drag capture, and coexistence with other desktop actors such as Zorin Desktop Icons.

The extension layer should remain thin. It should not independently poll system files, own separate databases, or run its own refresh timers for each widget.

### 3.2 Backend core

The backend core manages widget definitions and instances, lifecycle, configuration, placement state, scheduling, data subscriptions, persistence, and actions.

Initially, these modules can run inside the same GJS extension process. They should still be separated by clear module interfaces so that a service can be moved out of process later without redesigning every widget.

### 3.3 Optional external worker/service

A separate Rust service is an optional future component, not a starting requirement. It may be introduced for workloads that should not run in the Shell process, such as expensive calculations, sustained monitoring, or integrations that need isolation.

If introduced, the worker should expose a small, versioned D-Bus interface. It should not own desktop rendering, widget placement, or GNOME Shell actors. The extension remains responsible for the desktop interface.

### 3.4 Widget host layer

The widget host layer is the part of the extension that turns logical instances into desktop actors. It owns:

- Actor creation and destruction on the correct Shell layer.
- Stacking relative to the wallpaper, desktop icons, and normal application windows.
- Hit-testing, pointer capture, drag and resize gestures, and context menus.
- Mapping between monitor and work-area coordinates and persisted layout coordinates.
- Suppression or deferral while the overview, lock screen, or a fullscreen application is active.

The host layer is deliberately thin and, outside the compatibility module, is the only place allowed to use private Shell internals. Its current platform risk is coexistence with Zorin Desktop Icons; see section 15 for the open decision and its validation gate.

### 3.5 Compatibility boundary

Version-specific or private APIs must be isolated behind one compatibility module rather than used throughout the backend. The module should expose small, documented capabilities, detect unsupported operations at load time, and degrade with a diagnostic instead of throwing during user interaction.

The initial target is GNOME Shell 46 as shipped by Zorin OS 18.2. Any Zorin point update that changes GNOME Shell or its bundled extensions requires a compatibility re-check, because Zorin ships patched builds and several desktop extensions that touch the same desktop layer.

## 4. Logical backend modules

### 4.1 Widget Registry

Maintains the catalogue of widget types available to the system.

Responsibilities:

- Register built-in widget types.
- Discover approved third-party or user-created widget packages, if that feature is enabled later.
- Track each type's identifier, display name, version, compatibility, category, settings definition, capabilities, and required services.
- Validate widget metadata before allowing an instance to be created.
- Detect missing dependencies and incompatible widget versions.
- Prevent duplicate registration of the same widget type identifier.

The registry stores widget definitions, not user-created widget instances.

### 4.2 Widget Instance Manager

Creates and manages individual widget instances.

Responsibilities:

- Create, duplicate, configure, enable, disable, remove, and restore widget instances.
- Assign each instance a stable unique identifier.
- Associate an instance with its widget type.
- Maintain instance-specific settings, style overrides, state, and placement.
- Validate settings against the widget type's declared settings definition.
- Restore instances in a predictable order after login or extension restart.
- Support multiple copies of the same widget type without shared-state collisions.

The number of instances must be data-driven. The manager must not assume a fixed number of widgets or hard-code a list of supported instances.

### 4.3 Lifecycle and State Manager

Owns the lifecycle state of every widget instance and coordinates transitions.

The architecture must not model lifecycle as one flat enum. Availability, instance intent, capability, and placement change independently, and flattening them makes valid combinations impossible to express.

**Axis 1 — type availability (property of the widget type):**

| Value | Meaning |
|---|---|
| Available | The type is registered and can be added. |
| Installed | The package or built-in module is present on disk. |
| Incompatible | The type declares an unsupported API or Shell version. |
| Missing | A previously configured instance refers to a type that is no longer installed. |

**Axis 2 — instance flags (independent booleans):**

| Flag | Meaning |
|---|---|
| Enabled | The user allows this instance to participate in the runtime. |
| Visible | The instance is currently displayed on the desktop. |
| Paused | Routine updates are suspended; configuration and placement are retained. |
| Locked | Placement (drag and resize) is disabled; runtime behaviour is unaffected. |

An instance is **active** when it is enabled and not paused. It performs visual refreshes when it is active and visible. A hidden instance may remain active only when the widget type declares a genuine background requirement (for example, a reminder); otherwise hiding stops visual refresh work.

**Axis 3 — capability (property of providers, not lifecycle):**

`Available`, `Partial`, or `Unavailable`, with a reason and timestamp. A widget whose required sensor or service is missing shows a defined fallback and must not enter a retry loop. Missing hardware is normal.

**Axis 4 — deletion:** `Removed` is an operation, not a persisted state. Configuration is deleted only after confirmation or a defined undo window.

**Cleanup contract:**

| Transition | Actors | Timers, subscriptions, actions | Persisted state |
|---|---|---|---|
| Hide | Retained, invisible | Visual refresh stopped; background subscriptions only if declared | Retained |
| Pause | Retained, frozen | All routine timers and subscriptions cancelled; actions deregistered | Retained |
| Disable | Destroyed | All timers, subscriptions, signals, and actions released | Retained |
| Remove | Destroyed | All resources released | Deleted after confirmation or undo window |
| Capability unavailable | Fallback shown | No tight retry loop; discovery backoff applied | Retained |
| Extension unload | All destroyed | All timers, subscriptions, and signal handlers released; pending writes flushed | Retained |

The lifecycle manager must guarantee cleanup of timers, subscriptions, event handlers, and temporary resources on every transition above, and must be able to report the count of live resources for diagnostics. A transition must be idempotent: applying "disable" twice must not remove other instances' resources.

### 4.4 Layout and Placement Manager

Stores and coordinates desktop placement. Actual pointer handling is performed by the extension's UI layer; the backend is the source of truth for saved layout state.

Responsibilities:

- Persist each instance's position and size.
- Support multiple monitors and monitor-specific placement.
- Store placement relative to a monitor or desktop work area, rather than relying only on absolute screen coordinates.
- Preserve z-order and widget grouping where supported by the desktop layer. The host layer owns actual stacking relative to desktop icons and application windows (section 15); the Layout Manager stores only the logical order and flags.
- Support optional snap-to-grid, alignment guides, edge snapping, and spacing rules.
- Support a locked-position state to prevent accidental movement.
- Restore layout after login, monitor changes, resolution changes, and extension restart.
- Handle invalid or out-of-range coordinates safely by applying a defined recovery policy.

Drag-and-drop sequence:

1. The UI layer starts a drag operation and previews the new position.
2. The UI layer reports the completed placement to the Layout Manager.
3. The Layout Manager validates the target monitor, coordinates, size, and lock state.
4. The updated layout is persisted.
5. The extension applies the committed layout and confirms the final placement.

The backend must avoid writing to disk continuously during pointer movement. It should persist after a completed drag or resize, with a short coalescing delay where appropriate.

### 4.5 Appearance and Theme Manager

Separates appearance preferences from widget functionality and data settings.

Responsibilities:

- Provide global themes, such as dark, light, and system-matched themes.
- Allow a widget type to define supported appearance options.
- Allow each instance to select a style preset independently.
- Support per-instance overrides such as opacity, background, border, corner radius, spacing, typography, icon style, and density where the widget supports them.
- Resolve style precedence consistently: built-in defaults, global theme, widget-type defaults, then instance-level overrides.
- Persist style selections independently from data settings.
- Validate style values and fall back safely when a theme or preset is missing.

A widget may expose several named style presets, but the backend must not require every widget to support every visual option. The widget definition declares its supported appearance capabilities.

The validated Shell uses St CSS, which is not web CSS: there are no CSS variables, flexbox or grid layout, and only a limited subset of effects. Themes should be expressed as bounded class-and-rule tokens. Per-instance overrides should resolve into a small validated token set rather than arbitrary style strings, and must be re-applied when the global theme or light/dark state changes. GTK4 and libadwaita are used only by the preferences process; they are not a rendering path for desktop widgets.

### 4.6 Scheduler and Refresh Manager

Provides one shared scheduling system for all widget instances.

Responsibilities:

- Schedule refresh work based on each widget's declared data needs and configured interval.
- Deduplicate requests when multiple widgets need the same data.
- Avoid creating an independent permanent timer for every widget.
- Apply minimum and maximum refresh intervals to prevent excessive polling.
- Suspend routine polling for paused or disabled instances.
- Reduce or suspend visual refresh work for hidden instances unless a background capability is explicitly required.
- Coalesce updates and avoid repeated refreshes when data is already current.
- Support one-time tasks, recurring tasks, and event-triggered updates.
- Cancel pending work during lifecycle transitions and extension unload.

Recommended refresh policy categories:

| Data category | Default policy |
|---|---|
| Clock display | Update only at the precision displayed by the widget. |
| CPU, memory, and network | Shared polling, typically every 5–10 seconds initially. |
| Temperature and battery | Lower-frequency polling, configurable by the user. |
| Disk capacity | Infrequent polling, typically tens of seconds or longer. |
| To-do and bookmark data | Update on data change, not on a repeating timer. |
| External or network data | Explicit interval, timeout, and failure backoff. |

These are starting policies, not fixed limits. Each widget may request a supported interval, while the Scheduler enforces system-wide limits and resource policies.

**Scheduler contract (normative):**

- One timer per provider, never one timer per widget instance.
- Subscribers receive the latest value plus its timestamp and freshness; they do not create their own polling loops.
- A provider refreshes only while it has at least one active subscriber.
- Requested intervals are clamped to a system minimum and maximum; a widget cannot request a faster rate than the budget allows.
- Multiple requests due in the same tick are coalesced into one provider refresh.
- The scheduler emits only when data changed, or at a declared heartbeat rate where change detection is impossible.
- Clock-like widgets align updates to the boundary of the displayed precision (second or minute) rather than drifting with a fixed interval.
- Failing external sources use exponential backoff with a cap and produce one diagnostic, not one per tick.
- Every timer and source ID is registered and removed on pause, disable, remove, and extension unload.

Starting defaults for the validated environment:

| Category | Default interval | Notes |
|---|---|---|
| Clock | Aligned to displayed precision | No polling of other sources |
| System statistics (CPU, memory) | 5 s | One shared poll; 2 s floor |
| Network speed and accounting | 5 s | Always sampled while the extension is enabled |
| Temperature | 15 s | 5 s floor only if the user explicitly asks |
| Battery | 30 s | Not applicable on the validated desktop build |
| Disk capacity | 60 s | Asynchronous filesystem query |
| To-do, notes, bookmarks | On change | No repeating timer |
| External network data | User interval, timeout, backoff | Disabled by default |

### 4.7 Data Provider and System Information Manager

Provides reusable data services to widgets.

Responsibilities:

- Read CPU, memory, swap, disk, network counters, uptime, battery, and available temperature data.
- Normalize platform-specific data into consistent backend data models.
- Cache recent readings and share them with all subscribed instances.
- Calculate rates such as network throughput from successive readings, and accumulate network totals independently of widget visibility.
- Track data freshness and report unavailable sensors or permissions clearly.
- Avoid launching shell commands for data that can be read directly from supported system interfaces.
- Perform file access asynchronously and keep blocking work off the GNOME Shell main loop.

Providers should be modular. A widget subscribes to a provider capability rather than knowing which file, command, or operating-system interface supplies the data.

Initial provider groups:

- System load: CPU usage, per-core usage, memory, and swap.
- Storage: filesystem capacity and usage.
- Network: interface state, receive/transmit rates, and persisted daily, monthly, and lifetime byte totals.
- Hardware: temperature and fan readings when exposed by the system.
- Power: battery state and power information where available.
- Session: uptime, session details, and user activity state where appropriate.

**Discovery and capability rules:**

- Discover hardware by stable identity, not by index: hwmon entries by their `name` and `temp*_label`, never by `hwmon0`, `hwmon1`, and so on, because enumeration order changes across reboots. The validated machine exposes `coretemp`, `acpitz`, and `nvme`.
- Select the active network interface from the default route, not from a hard-coded name. The validated machine has a wired interface and an inactive wireless interface.
- Query disk capacity through asynchronous GIO filesystem-info calls (`filesystem::size`, `filesystem::free`) rather than spawning `df`.
- Read `/proc` and `/sys` files asynchronously through GIO. Even cheap reads should not run on the Shell main loop synchronously.
- Compute rates (network, CPU deltas) from two samples and discard the baseline after counter resets, interface changes, long gaps, or a reboot.
- Report every reading with a unit, a timestamp, and a capability status. Consumers must be able to tell "zero" from "not available".
- Do not spawn shell commands for data that the provider can read directly.

The absence of a sensor or data source must be treated as a normal capability limitation, not as a fatal error.

#### 4.7.1 Network usage accounting

The Network widget is backed by a dedicated provider, separate from the system-monitor sample. Every five seconds it reads `/proc/net/route`, resolves the active default-route interface, reads that interface's counters from `/proc/net/dev`, and reads `/sys/class/net/<iface>/operstate`. The byte delta between consecutive samples drives the live rate and is added to the current local-calendar day, month, and lifetime totals.

Accounting must not depend on a Network widget being visible. The controller keeps a permanent no-op scheduler subscription so the provider runs whenever the extension is enabled; this avoids gaps caused by hiding or removing the widget. Totals are buffered in memory and flushed to `network-usage.json` at most every 30 seconds and on extension disable. The state is versioned, validated on load, written with an atomic replace, and limited to 90 daily buckets and 24 monthly buckets plus lifetime totals.

The provider skips attribution when more than five minutes have passed between samples, when `/proc/sys/kernel/random/boot_id` changes, when counters move backwards, or when the default route switches interfaces. A skipped attribution still refreshes the live-rate baseline so later rates recover without adding the unobserved interval. Because this is an in-process extension responsibility, usage is not counted while the extension is disabled or the user is logged out; there is no background service in this phase.

### 4.8 Data and Persistence Manager

Provides a storage abstraction so widgets do not manage files or database connections directly.

Responsibilities:

- Store global preferences separately from widget-instance data.
- Store layout and appearance independently from widget business data.
- Provide repositories for todos, bookmarks, notes, and other persistent widget data.
- Validate and migrate stored data when the configuration format changes.
- Use atomic writes or transactional storage where appropriate to reduce corruption risk.
- Create backups or recovery copies before risky migrations.
- Handle missing, invalid, or partially written data safely.

Storage strategy:

- Use GNOME's settings mechanism for extension-level preferences and standard user-facing extension settings.
- Use versioned local data files for simple structured state during the initial implementation, where that keeps the runtime dependency-free.
- Keep a storage interface between widgets and the chosen storage mechanism.
- Consider SQLite when the amount of data, querying requirements, relationships, or transactional needs justify it. Do not add a separate database service solely for a small todo list or bookmark collection.
- If SQLite requires an external helper in the chosen GJS environment, keep that helper optional and communicate through a narrow, versioned interface.

**Validated storage baseline:**

- Global preferences live in a GSettings schema installed with the extension and declared in `metadata.json`.
- Instance configuration, layout, appearance, and personal data live under `$XDG_DATA_HOME/zorin-desktop-widgets/` (normally `~/.local/share/zorin-desktop-widgets/`), in separate versioned documents: instance list and flags, layout, appearance, and per-data repositories such as todos, notes, and bookmarks.
- Writes use GIO's atomic replace operation (`Gio.File.replace_contents_async`) rather than truncate-and-write. Drag and resize commits are coalesced before writing.
- Each document carries a format version and is written by exactly one writer (the running extension instance). Concurrent writers are not supported.
- A migration creates a backup copy first, leaves the last known-good data intact on failure, and quarantines records it cannot interpret rather than discarding the whole file.
- Files that may contain personal data are created with owner-only permissions. Secrets and tokens are never stored in widget configuration or data files.
- SQLite is not part of the initial implementation. No SQLite GJS binding is installed on the validated environment, and the data volumes do not justify a helper yet.
- The preferences UI is a separate GTK4/libadwaita process launched by the Shell. It reads and writes through the same validated storage boundary; it must not mutate instance or layout documents directly while the extension is running. Changes are sent to the running extension through a narrow, versioned channel, or applied with a document-level compare-and-replace when the extension is not running.

Widget data must be stored under the user's application data/configuration locations, not inside the installed extension package. Uninstalling or upgrading application files must not silently erase user data.

### 4.9 Event and Subscription Manager

Provides communication between backend modules and widget instances.

Responsibilities:

- Publish events such as data updated, instance enabled, instance paused, layout changed, theme changed, and storage changed.
- Allow widgets and providers to subscribe only to the events they need.
- Remove subscriptions automatically when an instance is unloaded.
- Avoid tight direct dependencies between widgets.
- Coalesce repeated events when several updates arrive close together.

Widgets must not call other widgets directly. Shared functionality belongs in backend services or providers.

### 4.10 Action and Integration Manager

Executes user-requested actions from widgets through a controlled interface.

Supported action categories may include:

- Open a URL in the default browser.
- Open an installed application by desktop application identifier.
- Open a file or folder through the desktop environment.
- Trigger a predefined system action.
- Run a user-approved custom script or command.

Security requirements:

- Do not treat widget-provided text as a shell command by default.
- Custom commands must be explicitly configured and user-approved.
- Prefer named, allowlisted actions and argument validation over arbitrary shell strings.
- Clearly distinguish harmless actions from actions that modify system state.
- Require confirmation for potentially destructive or privileged actions. A deliberate one-click surface is allowed only for a short allowlisted set of system actions, with destructive entries visually distinct and each entry individually hideable.
- Never store passwords or secret tokens in ordinary widget configuration files.

#### 4.10.1 Power widget actions

The Power widget is the intentional one-click exception to the general confirmation rule. It offers Lock screen, Log out, Suspend, Restart, and Power off as allowlisted D-Bus calls; it does not accept commands, scripts, or arbitrary arguments. Destructive entries use a warning treatment, can each be hidden in preferences, and all buttons are disabled while a call is in flight.

Lock screen calls `org.gnome.ScreenSaver.Lock`. Suspend calls `org.freedesktop.login1.Manager.Suspend(false)`. Log out calls `org.gnome.SessionManager.Logout(1)`, which asks the session manager to end the session without a second in-widget prompt. Restart and power off call `org.gnome.SessionManager.Reboot()` and `Shutdown()`, respectively, so applications receive the normal session shutdown request. Calls time out after 30 seconds and surface a short failure message in the widget.

The architecture still treats arbitrary action execution as out of scope. New actions require an explicit allowlist entry, argument validation, and a matching unit test.

### 4.11 Diagnostics and Error Manager

Provides consistent diagnostics without overwhelming the user or consuming resources.

Responsibilities:

- Record backend errors with module and widget-instance identifiers.
- Track provider failures, stale data, missed refreshes, and invalid configuration.
- Isolate widget-level failures where possible.
- Prevent repeated failing operations from creating rapid error loops.
- Apply backoff to failing external sources.
- Provide a user-accessible diagnostic status without exposing sensitive data.
- Keep logs bounded and avoid collecting unnecessary personal information.

## 5. Widget definition and widget instance model

The system must treat a widget definition and its instances as different concepts.

### Widget definition

A definition describes what a widget type can do. It includes:

- A stable type identifier and human-readable name.
- A version and compatibility declaration.
- A category and description.
- Supported settings and their validation rules.
- Supported style options and style presets.
- Required data providers and event subscriptions.
- Supported actions and declared capabilities.
- Default refresh policy and whether background activity is genuinely required.

### Widget instance

An instance represents one copy placed by the user. It includes:

- A stable unique instance identifier.
- The widget type identifier and definition version.
- Its enabled, visible, paused, and locked flags, with active derived as enabled and not paused.
- Its own settings and data reference.
- Its own style preset and appearance overrides.
- Its own position, size, monitor assignment, and z-order.
- Its refresh preferences, subject to system-wide limits.

Multiple instances of the same type must be allowed. For example, the user may have several clocks for different time zones or more than one system monitor with different displayed metrics.

## 6. Widget lifecycle and user controls

Every widget instance should expose consistent controls through the host interface:

- **Add:** Create a new instance from an available widget type.
- **Duplicate:** Create another instance with copied settings and a new unique identity. Placement should be offset to avoid exact overlap.
- **Configure:** Open the instance's settings.
- **Change style:** Choose a preset or supported appearance options.
- **Move:** Enable drag-and-drop placement.
- **Resize:** Change the instance's supported size.
- **Lock / unlock:** Prevent or allow accidental movement and resizing.
- **Hide / show:** Change visibility without deleting the instance.
- **Pause / resume:** Suspend or resume routine updates.
- **Enable / disable:** Control whether the instance participates in the runtime.
- **Remove:** Remove the instance from the layout and configuration, with an appropriate confirmation or undo opportunity.

The system should preserve an instance's settings when it is hidden, paused, or disabled. Removing an instance is a separate operation.

The implemented desktop path exposes Configure, Lock/Unlock, Hide, Duplicate, and Remove from a right-click menu on the widget surface; the preferences window exposes the same lifecycle operations plus the full settings and appearance forms. Right-click must not be gated by the locked flag: a locked widget still needs management access. Remove is a submenu with a separate confirmation action, and a hidden widget is restored from preferences rather than from the desktop surface.

## 7. Resource management and performance policy

Low resource use is an architectural requirement, not a claim based only on the implementation language.

The backend should:

- Use one shared runtime and common providers.
- Share a single system-statistics poll among all interested widgets.
- Avoid duplicate timers, duplicate file reads, and duplicate subprocesses.
- Prefer event-driven updates for data that changes only after user interaction.
- Pause work for disabled instances.
- Reduce work for hidden instances unless background behaviour is explicitly needed.
- Cache readings and expose their age to consumers.
- Avoid unnecessary allocations and full-widget redraws.
- Use bounded queues for events and actions.
- Apply timeouts and backoff to operations that can stall.
- Clean up every subscription, timer, and signal handler when no longer needed.
- Measure real memory and CPU use before introducing a Rust helper or other optimization.

### 7.1 Resource budget model

There should be no arbitrary maximum number of widget instances in the architecture. Instead, the engine should account for:

- Number of visible instances.
- Number of active data subscriptions.
- Refresh frequency and cost.
- Number of external integrations.
- Memory retained by each widget.
- Rendering complexity and update frequency.

The engine may warn the user when the configured workload becomes expensive. It should prioritize predictable behaviour and let the user reduce refresh rates or pause selected widgets.

### 7.2 Validated-environment budget

The validated desktop has 7.4 GiB of RAM, typically 1.3–1.6 GiB available, and active swap use, so memory pressure is real. Initial soft targets, to be replaced by measurements rather than treated as guarantees:

| Metric | Initial target |
|---|---|
| Visible widget instances | 8–12 without a warning; no architectural hard limit |
| System-statistics polls | 1 shared poll at 5 s |
| Extension overhead | Below about 30 MB RSS |
| Idle CPU | Close to zero when nothing is due |
| Active data providers | At most 6 running simultaneously |

These are warnings and tuning inputs, not caps. Exceeding a target should produce a diagnostic and a settings suggestion, not a failure. Measurements must be taken in the real login session; a nested development session runs two Shells and is not a valid performance environment. Because the extension runs inside the Shell process, there is no memory or fault isolation: one leaking widget or uncaught exception can affect the whole desktop session, which makes cleanup and error containment mandatory rather than optional.

## 8. Configuration, migration, and recovery

- Global preferences, widget-instance configuration, layout, themes, and widget data should have separate ownership and storage boundaries.
- Every persisted structure must include a format version.
- Updates must include explicit migrations when stored formats change.
- A failed migration must not overwrite the last known-good data.
- Missing widget types should not cause the entire layout to fail; unknown instances should be retained or safely quarantined so they can be restored if the widget becomes available again.
- Invalid placement data should be repaired using a predictable fallback, such as placing the widget within the primary available monitor area.
- Theme or style failures should fall back to defaults without deleting the user's selected settings.

## 9. Extensibility and compatibility

The architecture should make it possible to add new widget types without modifying the central lifecycle, scheduler, storage, or layout systems.

A new widget type should integrate through declared contracts for:

- Registration and metadata.
- Settings and validation.
- Lifecycle notifications.
- Data provider subscriptions.
- Refresh requirements.
- Style capabilities.
- Persistent data repositories.
- User actions and permissions.

Widget packages should be versioned and checked against the host's supported API version. Third-party widget discovery and installation can be added later; it is not required for the first release. The initial implementation should load only built-in or explicitly trusted widget modules.

Widget code runs inside the GNOME Shell process with the full privileges of the user session. GNOME Shell provides no sandbox for extension JavaScript, and there is no supported way to restrict a widget's file or process access from inside the extension. Third-party widget installation must therefore stay disabled until a review and trust model exists; "trusted package" should not be used as a synonym for "arbitrary downloaded code".

## 10. Optional Rust backend evolution

Do not begin with a separate Rust daemon unless a measured requirement justifies it.

A Rust service may later be appropriate for:

- High-frequency or expensive system monitoring.
- Work that must be isolated from GNOME Shell responsiveness.
- Complex parsing or calculations.
- Long-lived integrations that do not belong on the Shell main loop.

If added:

- Keep its responsibilities limited to data collection or background work.
- Use a narrow, versioned D-Bus contract.
- Keep widget definitions, user preferences, layout, styles, and desktop interaction under the extension's ownership.
- Make service failure recoverable; the desktop and basic widgets should continue to function where possible.
- Avoid running multiple worker processes for individual widgets.

## 11. Suggested delivery stages

### Stage 0 — Desktop host-layer gate

- Build a disposable prototype with one clock-like widget actor.
- Verify it is visible above the wallpaper, accepts click, drag, and resize, and persists its position.
- Verify Zorin Desktop Icons remains usable outside the widget bounds and that the widget is not blocked by the icons window.
- Verify the prototype disappears cleanly on disable with no actors, timers, or signal handlers left behind.
- Record the chosen host-layer option in section 15.

Do not accept Option A or start desktop-specific interaction work until the gate passes or a documented fallback is accepted. Backend work may proceed against the host interface while the gate is open; it does not constitute host acceptance. The result determines whether the UI boundary is a shell-actor host, an embedded-client host, or a reduced mode without desktop icons.

### Stage 1 — Core foundation

- Backend module boundaries and service interfaces.
- Widget registry and instance manager.
- Flag-based lifecycle model and the cleanup contract from section 4.3.
- Versioned settings and layout persistence.
- Basic diagnostics.

### Stage 2 — Desktop placement and appearance

- Layout persistence and multi-monitor handling.
- Drag-and-drop commit flow.
- Lock, resize, hide, show, and z-order state.
- Global themes and per-instance style selection.

**Implementation note:** Appearance presets (`midnight`, `light`, `accent`, `transparent`) and per-instance overrides are implemented, along with the global resize-handle setting and monitor-change reflow. Drag/resize, lock, hide, show, and z-order state were implemented in Stage 1. Preferences list every persisted instance and expose clock options (12/24-hour, seconds, date), system-monitor options (CPU, memory, disk, load, uptime, temperature, title, compact), network-widget options (today, month, current speed, interface, tracking date, title, compact), per-instance flags (visible, locked, paused), design overrides (preset, radius, opacity), duplicate, and confirmed remove. Mutations use the one-shot `pending-action` channel. A right-click desktop menu now exposes Preferences, lock/unlock, hide, duplicate, and a two-step confirmed remove; it remains available while the widget is locked, while left-button dragging and resizing remain blocked. Multi-monitor reflow is wired through the host callback but still needs a test double or a real multi-monitor session.

### Stage 3 — Shared data services

- Scheduler and subscription manager.
- CPU, memory, network, disk, battery, and available temperature providers.
- Shared caching and refresh policies.

**Implementation note:** A single scheduler deduplicates subscriptions and stops polling when the last subscriber leaves. The Linux system provider reads `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/uptime`, and hwmon temperature inputs asynchronously; disk capacity/usage is queried through asynchronous GIO filesystem info and cached for 60 seconds. The system-monitor widget renders CPU, memory, disk, load, uptime, and temperature. The network provider independently samples the default-route interface every five seconds, exposes live rates, and accumulates daily/monthly totals; the controller keeps it alive while the extension is enabled. Version 7 removes the network row from System Monitor; the standalone Network widget is the only network surface. Battery is not implemented; this host has no battery.

### Stage 4 — Productivity data and actions

- Persistent repositories for todos, bookmarks, and notes.
- URL and application launching.
- Explicitly approved custom actions.

### Stage 5 — Extensibility and optimization

- Widget compatibility and versioning.
- Additional widget types and optional trusted package discovery.
- Performance profiling under realistic workloads.
- Decide from measurements whether any work should move to Rust.

## 12. Acceptance criteria

The backend architecture is ready for an initial implementation when the following are true:

- The user can create multiple instances of the same widget type.
- There is no hard-coded widget-count limit.
- Every instance has independent settings, style, state, and placement.
- Enabling, disabling, pausing, hiding, and removing have distinct and predictable behaviour.
- Dragging or resizing a widget updates its persisted layout without writing continuously during pointer movement.
- Widget placement can be restored after extension reload and login.
- Multiple widgets share the same system data provider and scheduler.
- Inactive widgets do not continue unnecessary polling.
- A widget's failure does not routinely disable unrelated widgets.
- User data survives an extension update.
- Invalid or missing configuration can be recovered without losing all other widgets.
- Custom actions are controlled and do not execute arbitrary widget-supplied shell text by default.
- With Zorin Desktop Icons enabled, widgets accept clicks and drags where they are drawn, and desktop icons remain usable everywhere else.
- Disabling and removing a widget returns live timer, subscription, and actor counts to their pre-transition baseline.
- No provider runs more than one timer for all of its subscribers, and no widget owns a private polling timer.
- A hidden widget performs no visual refreshes; a paused widget performs no routine updates; neither loses its configuration.
- An unavailable sensor or service is reported once as a capability limitation and does not produce a repeating error loop.
- A forced termination during a save leaves the previous valid document intact, and an interrupted migration leaves the last known-good data readable.
- No secret or token appears in instance, layout, appearance, or personal-data files.
- The measured extension overhead and idle CPU remain within the soft budget in section 7.2 on this installation.
- CPU and memory are measured on the target Zorin installation before performance claims are made.

## 13. Key architecture decisions

| Decision | Initial direction |
|---|---|
| Desktop integration | GNOME Shell Extension |
| Extension language | GJS / JavaScript |
| Styling | CSS with global themes and per-instance overrides |
| Backend deployment | Modular services inside one extension runtime initially |
| Widget scaling | Data-driven registry and unlimited-by-design instances, subject to resources |
| Scheduling | One shared scheduler with deduplicated provider work |
| System data | Shared provider modules using Linux system interfaces asynchronously |
| Preferences | GNOME settings mechanism where appropriate |
| Structured user data | Storage abstraction; simple versioned files initially, SQLite when justified |
| Background worker | Optional Rust service only after profiling |
| Inter-process communication | Versioned D-Bus interface if a separate worker is introduced |
| Desktop host layer | Stage 0 decision: shell actors above the desktop-icons window and below application windows, with documented fallbacks (section 15) |
| Desktop-icons coexistence | Zorin Desktop Icons stays functional; widgets must not block it outside their own bounds |
| Lifecycle model | Independent instance flags with derived active state (section 4.3) |
| Preferences process | Separate GTK4/libadwaita process; no desktop rendering from GTK |
| Compatibility | Private Shell APIs confined to one compatibility module; target Shell 46 |
| Development vs measurement | Nested Shell for function, real login for performance |
| Third-party widgets | Disabled until a trust model exists; built-ins only initially |
| Widget count | No architectural cap; soft budget of 8–12 visible instances initially (section 7.2) |

---

## 14. Validated environment baseline

The following facts were verified on the target machine while this revision was prepared. They are a snapshot and must be re-checked after a Zorin or GNOME Shell upgrade.

| Item | Verified value | Consequence |
|---|---|---|
| Operating system | Zorin OS 18.2 (Ubuntu 24.04 base) | Zorin-shipped Shell and extensions, not upstream GNOME |
| Shell | GNOME Shell 46.0, Zorin build `46.0-0ubuntu6~24.04.18+zorin2` | Target API is Shell 46; pin and test against Zorin builds |
| Session | Wayland | No arbitrary window positioning; widgets must be shell actors or embedded clients |
| JavaScript runtime | GJS 1.80.2, ES modules | Use ESM only; no legacy `imports` module pattern |
| Display | One 1920×1080 monitor at 60 Hz, scale 1.0 | Single-monitor path is testable; multi-monitor needs virtual or nested validation |
| CPU | Intel i3-14100, 8 threads | Shared 5 s statistics poll is affordable |
| Memory | 7.4 GiB total; measured `MemAvailable` was 1.4–2.2 GiB during development depending on browser load; swap in use | Keep everything in one process; no per-widget daemons; enforce budgets and the nested-test guard |
| Temperature | `coretemp`, `acpitz`, `nvme` hwmon entries readable | Temperature widgets are feasible without special permissions |
| Battery | No power supply present | Battery widget must report "not available" cleanly |
| Network | Wired interface active; wireless interface present but down | Interface selection must follow the default route |
| Storage | About 406 GB free | JSON documents and backups are not space-constrained |
| Libraries | GTK4 and libadwaita present; no SQLite GJS binding | GTK4/Adw only for preferences; JSON initially |
| Toolchain | `gnome-extensions`, `glib-compile-schemas`, `git`, Python 3.12; no Node.js, no Rust | Native GJS workflow; Rust remains a measured future option |
| Desktop extension | Zorin Desktop Icons 50.3.1 active | The host layer must coexist with its desktop window; see section 15 |

The baseline also determines what cannot be validated here: multi-monitor behaviour, battery reporting, and login-time restoration under a second session. Those paths must be validated in a nested session, a virtual monitor, or an explicit test matrix, and should not be claimed as verified until then.

## 15. Desktop host layer decision

### 15.1 Problem

On Wayland, a widget cannot be an ordinary application window placed at a desktop coordinate. The extension must place widget actors in the Shell's scene. Zorin Desktop Icons is a separate Wayland client whose desktop window is stacked above the Shell background layer. Widgets placed only in the background group are therefore likely to be drawn below the icons window and to lose pointer input to it. This affects click, drag, resize, and context menus, which are the core of the widget experience.

The host layer must satisfy these requirements:

- Visible above the wallpaper, with the user's chosen stacking relative to desktop icons.
- Clickable and draggable in the surface where the widget is drawn.
- Below normal application windows, so it does not cover applications.
- Correct behaviour during the overview, lock screen, fullscreen windows, workspace changes, monitor changes, and extension unload.
- No interference with desktop-icons clicks outside widget bounds.

### 15.2 Options

| Option | Approach | Advantages | Risks |
|---|---|---|---|
| A | Shell actors inserted into the window stack above the desktop-icons window and below normal application windows | Native rendering, low overhead, real input in the widget area, icons keep working elsewhere | Uses private window-group ordering; must be verified not to reorder or break during Shell restacks |
| B | Widget rendering in embedded Wayland clients launched through `Meta.WaylandClient`, similar to the mechanism used by desktop-icons implementations | Strong input and rendering isolation; proven pattern | Much more complex; still depends on private Mutter APIs; process and lifecycle management overhead |
| C | Background-group actors, with Zorin Desktop Icons disabled while widgets are in use | Simplest and most stable | Removes a core Zorin feature; a fallback, not a first-class result |

Preferred direction: **Option A.** The nested harness validates actor insertion, stacking above a DING-like window, pointer picking, resize-handle picking, and cleanup. Real coexistence with Zorin Desktop Icons remains the Stage 0 gate. Choose B only if A cannot deliver reliable input or stacking. Choose C only with explicit user acceptance and a visible settings explanation.

### 15.3 Validation gate

Stage 0 passes when all of the following hold on the real session:

1. A clock actor renders on the wallpaper with Zorin Desktop Icons enabled.
2. Clicking, dragging, and resizing the widget works and changes only the widget.
3. Clicking desktop icons and empty desktop outside the widget still works.
4. The position and size survive extension disable/enable and a Shell restart.
5. Disabling the test extension leaves no actors, timers, or signal handlers behind.
6. The Shell log contains no new errors during the test.

Enabling the prototype may require a logout and login on Wayland. A nested session can be used for functional pre-checks, but the gate result must be confirmed in the real session, because only that session reproduces the actual desktop-icons window, startup order, and extension load sequence. Nested-harness results and the remaining manual checks are recorded in `Docs/stage0-test-notes.md`.

The Stage 1–3 backend was developed against the host interface while the real gate remained pending. That does not constitute acceptance of Option A. At the time of this revision the installed extension is active in the real session and restores a clock and system-monitor actor, so gate checks 1 and 6 are observed. Clicking/dragging/resizing, desktop-icon coexistence, disable/enable cleanup, and restart restoration still require a fresh login with the current module set; a logout/login is also required before testing the latest drag optimization because Wayland does not hot-reload changed ES modules.

If the gate fails, do not accept Option A or build further desktop-specific interaction until a fallback is chosen and recorded here.

### 15.4 Compatibility ownership

Only the host layer and the compatibility module may use private Shell internals. Each use should be documented with the Shell version it was validated against and covered by the Stage 0 test. The rest of the backend must depend only on the host layer's documented interface, so that a future host implementation can replace it without rewriting widgets or providers.

## 16. Development and verification workflow

- Install the extension through a symlink from the project directory into `~/.local/share/gnome-shell/extensions/<uuid>/` so source edits are visible after a reload.
- On Wayland, new extension code does not hot-reload. Enable and verify a new version in a nested Shell; use the real session for final activation and performance measurement.
- Run nested development with an isolated settings backend and temporary data paths so development messages and settings do not pollute the user's session. Verify that the nested session's Shell version and extension list match the target.
- Use the Shell journal for diagnostics (`journalctl -f -o cat /usr/bin/gnome-shell`) and treat any new error as a failure, not as acceptable noise.
- Run `./tools/check.sh` before committing: it validates the schema, parses all extension modules, runs the network and power action tests, and verifies that the committed package matches the source. CI runs the same checks.
- Before starting a nested Shell or any other heavy test, leave at least 1.2 GiB of `MemAvailable` for the system and the active desktop; run one nested session at a time and confirm that the test processes have exited afterward. A memory-pressure shortcut that sacrifices the live session is a failed test, not a test result.
- Nested sessions validate layout, input, lifecycle, and the isolated lock service, but not login restoration, actual power events, or true resource cost. Test those in the real session after logout.
- Multi-monitor logic should be exercised with a nested virtual monitor or a test double; it cannot be validated on the current single-monitor desktop.
- After every Zorin update, re-check the Shell version, the desktop-icons extension version, and the compatibility module's API assumptions before shipping.
- Record measured idle and loaded RSS and CPU for the extension in the project's test notes; do not rely on estimates.

---

**Compatibility note:** This revision is validated against Zorin OS 18.2, GNOME Shell 46.0 (Zorin build), GJS 1.80.2, and a Wayland session. That validation is a point-in-time snapshot. The desktop host layer is still an open decision (section 15) and is the gating risk for the implementation. Stages 1–3 are implemented at the backend, host-adapter, preferences, and widget level; nested test evidence is in `Docs/stage1-test-notes.md` and `Docs/stage2-test-notes.md`. Private Shell internals must remain confined to the compatibility module, and any Zorin or GNOME Shell update requires revalidation before release. The one-click Power actions use public D-Bus interfaces and are not part of the private host layer.
