/**
 * Electron application and context menus.
 */
import { Menu, app, shell, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

const isLinux = process.platform === "linux";

/** Build the native context menu for a right-click when enabled by the page's setting. */
export const menuFor = (
  win: BrowserWindow,
  params: Electron.ContextMenuParams,
): MenuItemConstructorOptions[] => {
  const template: MenuItemConstructorOptions[] = [];
  if (params.isEditable) {
    template.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" });
  } else if (params.selectionText.trim()) {
    template.push({ role: "copy" });
  }
  if (params.linkURL) {
    template.push({
      label: "Open link in browser",
      click: () => void shell.openExternal(params.linkURL),
    });
  }
  if (!app.isPackaged) {
    if (template.length) template.push({ type: "separator" });
    template.push({
      label: "Inspect element",
      click: () => win.webContents.inspectElement(params.x, params.y),
    });
  }
  return template;
};

/** Install the platform application menu (none on Linux so Ctrl+W/T/N reach the page). */
export const buildMenu = (): void => {
  if (isLinux) {
    Menu.setApplicationMenu(null);
    return;
  }
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [{ role: "hide" }, { type: "separator" }, { role: "quit" }],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [{ role: "reload" }, { role: "togglefullscreen" }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};
