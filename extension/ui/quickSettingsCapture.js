import GObject from 'gi://GObject';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

function addMenuItem(menu, label, callback) {
 const item = new PopupMenu.PopupMenuItem(label);
 item.connect('activate', () => {
 menu.close();
 callback();
 });
 menu.addMenuItem(item);
 return item;
}

function addHeading(menu, label) {
 const item = new PopupMenu.PopupMenuItem(label);
 item.setSensitive(false);
 item.actor.add_style_class_name('zorin-widgets-capture-menu-heading');
 menu.addMenuItem(item);
 return item;
}

const CaptureToggle = GObject.registerClass(
class CaptureToggle extends QuickSettings.QuickMenuToggle {
 constructor(service) {
 super({
 title: 'Capture',
 subtitle: 'Screenshots',
 iconName: 'camera-photo-symbolic',
 toggleMode: false,
 });
 this._service = service;

 this.menu.setHeader('camera-photo-symbolic', 'Capture', 'Take a screenshot');
 this._buildMenu();
 }

 _buildMenu() {
 addHeading(this.menu, 'Screenshot');
 addMenuItem(this.menu, 'Area…', () => this._service.captureScreenshot('area'));
 addMenuItem(this.menu, 'Full screen', () => this._service.captureScreenshot('screen'));
 addMenuItem(this.menu, 'Focused window', () => this._service.captureScreenshot('window'));
 this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
 addMenuItem(this.menu, 'Screenshots folder', () => this._service.openScreenshotFolder());
 addMenuItem(this.menu, 'Capture settings…', () => this._service.openPreferences());
 }
});

export const CaptureIndicator = GObject.registerClass(
class CaptureIndicator extends QuickSettings.SystemIndicator {
 constructor(service) {
 super();
 this._service = service;
 this._icon = this._addIndicator();
 this._icon.icon_name = 'camera-photo-symbolic';
 this._toggle = new CaptureToggle(service);
 this.quickSettingsItems.push(this._toggle);
 this._shown = true;
 }

 setShown(shown) {
 this._shown = Boolean(shown);
 this._icon.visible = this._shown;
 this._toggle.visible = this._shown;
 }

 destroy() {
 const toggle = this._toggle;
 this._toggle = null;
 if (toggle)
 toggle.destroy();
 if (this.get_parent())
 this.get_parent().remove_child(this);
 super.destroy();
 }
});
