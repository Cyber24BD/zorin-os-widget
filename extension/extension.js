import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { DesktopWidgetsController } from './core/controller.js';

export default class ZorinDesktopWidgetsExtension extends Extension {
    enable() {
        this._controller = new DesktopWidgetsController({ extension: this });
        this._controller.enable();
    }

    disable() {
        if (this._controller) {
            this._controller.destroy();
            this._controller = null;
        }
    }
}
