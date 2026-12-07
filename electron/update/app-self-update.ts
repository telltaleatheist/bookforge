/**
 * BookForge updating itself: @owen/app-updater, shared with every Electron app
 * of Owen's (README there). This file is only the wiring.
 *
 * Where releases live is in `app-updater.json` (shipped in resources/, at the
 * project root in a dev run): the catalog addresses. The catalog,
 * https://owenmorgan.com/apps/catalog.json, gives BookForge's release repo
 * (`bookforge-releases`, public, because this one is private) and the file
 * names `packaging/publish-update.js` uploads.
 *
 * The renderer draws it: the pulsing Update button beside the queue chip
 * (src/app/components/app-update-chip). Nothing installs until it is pressed.
 */
import { app, ipcMain } from 'electron';
import { createElectronUpdater, registerUpdaterIpc } from '@owen/app-updater/electron';

import { getMainLogger } from '../rolling-logger';

export function registerAppSelfUpdate(): void {
  const logger = getMainLogger();
  const made = createElectronUpdater(app, { log: (line) => logger.info(`[app-update] ${line}`) });
  made.then(
    ({ updater, problems }) => {
      for (const p of problems) logger.warn(`[app-update] settings: ${p}`);
      logger.info('[app-update] ready', { version: updater.current.text, target: updater.target.kind, app: updater.settings.app });
    },
    (err: unknown) => logger.error('[app-update] not available', { error: err instanceof Error ? err.message : String(err) }),
  );
  registerUpdaterIpc(ipcMain, made.then((m) => m.updater));
}
