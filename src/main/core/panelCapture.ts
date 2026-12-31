/**
 * Allow Windows to composite the desktop after the panel has hidden itself.
 * @param host Launcher host which may have been raised to dispatch a system command.
 * @returns Resolves before taking a fresh frame. Never closes a newly reopened panel.
 */
export async function settlePanelCapture(
  host: Pick<Electron.BrowserWindow, 'isDestroyed' | 'isVisible' | 'hide'> | null
): Promise<void> {
  if (host && !host.isDestroyed() && host.isVisible()) host.hide()
  await new Promise<void>((resolve) => setTimeout(resolve, 120))
}
