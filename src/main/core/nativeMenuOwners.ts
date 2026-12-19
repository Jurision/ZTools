// Native popup menus can receive mouse presses outside their originating BrowserWindow.
export const nativeMenuOwners = new WeakSet<Electron.WebContents>()
