import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { PACKAGE_VERSION } from 'resource:///org/gnome/shell/misc/config.js';
import Meta from 'gi://Meta';

// GNOME Shell 46 compatibility boundary.
// Keep private Shell APIs in this file so the rest of the extension
// can be audited against a small, documented surface.
export const SHELL_API_VERSION = 1;
export const SUPPORTED_SHELL_MAJOR = 46;

export function getShellVersion() {
    try {
        return Main.shellVersion || PACKAGE_VERSION || 'unknown';
    } catch (e) {
        return 'unknown';
    }
}

export function getWindowGroup() {
    return global.window_group ?? null;
}

export function getBackgroundGroup() {
    try {
        return Main.layoutManager._backgroundGroup ?? null;
    } catch (e) {
        return null;
    }
}

export function getStage() {
    return global.stage;
}

export function getDisplay() {
    return global.display;
}

export function getLayoutManager() {
    return Main.layoutManager;
}

export function getWindowActors() {
    try {
        return global.get_window_actors();
    } catch (e) {
        return [];
    }
}

export function getWindowForActor(actor) {
    try {
        return actor.meta_window ?? null;
    } catch (e) {
        return null;
    }
}

export function isDesktopWindow(window) {
    if (!window)
        return false;
    try {
        const title = window.get_title() || '';
        if (title.startsWith('@!'))
            return true;
        return window.get_window_type() === Meta.WindowType.DESKTOP;
    } catch (e) {
        return false;
    }
}

export function isDesktopActor(actor) {
    return isDesktopWindow(getWindowForActor(actor));
}

export function setActorAboveSibling(actor, sibling) {
    const parent = actor.get_parent();
    if (!parent || !sibling || sibling.get_parent() !== parent)
        throw new Error('actors do not share a parent');
    parent.set_child_above_sibling(actor, sibling);
}

export function setActorBelowSibling(actor, sibling) {
    const parent = actor.get_parent();
    if (!parent || !sibling || sibling.get_parent() !== parent)
        throw new Error('actors do not share a parent');
    parent.set_child_below_sibling(actor, sibling);
}

export function getMonitors() {
    return Main.layoutManager.monitors || [];
}

export function getPrimaryIndex() {
    return Main.layoutManager.primaryIndex;
}

export function getWorkArea(index) {
    const monitors = getMonitors();
    if (monitors.length === 0)
        return { x: 0, y: 0, width: 232, height: 96 };
    if (index < 0 || index >= monitors.length) {
        index = getPrimaryIndex();
        if (index < 0 || index >= monitors.length)
            index = 0;
    }
    try {
        return Main.layoutManager.getWorkAreaForMonitor(index);
    } catch (e) {
        return monitors[index];
    }
}

export function getMonitorAt(x, y) {
    const monitors = getMonitors();
    for (let i = 0; i < monitors.length; i++) {
        const monitor = monitors[i];
        if (x >= monitor.x && x < monitor.x + monitor.width &&
            y >= monitor.y && y < monitor.y + monitor.height)
            return i;
    }
    if (monitors.length === 0)
        return 0;
    const primary = getPrimaryIndex();
    return primary >= 0 && primary < monitors.length ? primary : 0;
}
