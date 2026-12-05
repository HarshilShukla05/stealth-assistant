const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, powerMonitor, session } = require('electron');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { guardedVisibility, windowsAffinityReader } = require('./protection.cjs');

const root = join(__dirname, '..');
const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
let window;
let server;
let origin;
let normalBounds;

function ownUrl(url) {
  try { return new URL(url).origin === origin; } catch { return false; }
}

app.whenReady().then(async () => {
  const { createServer } = await import('../server.mjs');
  server = createServer({ env: { ...process.env, HOST: '127.0.0.1' } });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(process.env.CUEPOINT_DESKTOP_PORT || 4312), '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const workspace = session.fromPartition('persist:cuepoint');
  const allowed = new Set(['media', 'display-capture', 'clipboard-sanitized-write']);
  workspace.setPermissionRequestHandler((contents, permission, confirm, details) =>
    confirm(contents === window?.webContents && allowed.has(permission) &&
      ownUrl(details.requestingUrl || contents.getURL())));
  workspace.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    contents === window?.webContents && allowed.has(permission) && ownUrl(requestingOrigin));
  workspace.setDisplayMediaRequestHandler(async (request, respond) => {
    if (!window || !ownUrl(request.securityOrigin) || process.platform !== 'win32' || !request.audioRequested) {
      respond({});
      return;
    }

    try {
      const decision = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Capture system audio',
        message: 'Allow Cuepoint to listen to this computer’s playback audio?',
        detail: 'This includes other sounds playing on your computer. Cuepoint processes audio only.',
        buttons: ['Cancel', 'Capture audio'],
        defaultId: 0,
        cancelId: 0,
      });
      if (decision.response !== 1) {
        respond({});
        return;
      }
      const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!screens.length) {
        respond({});
        return;
      }
      respond({ video: screens[0], audio: 'loopback' });
    } catch {
      respond({});
    }
  }, { useSystemPicker: true });

  window = new BrowserWindow({
    title: 'Cuepoint',
    width: 1240,
    height: 835,
    minWidth: 370,
    minHeight: 500,
    backgroundColor: '#f6f5f1',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      session: workspace,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const visibility = guardedVisibility(window, process.platform === 'win32' ? windowsAffinityReader(window) : null);
  visibility.enable();
  let ready = false;
  const verifyVisible = () => {
    if (window.isDestroyed() || !window.isVisible()) return;
    visibility.verify();
  };
  window.on('restore', verifyVisible);
  window.on('focus', verifyVisible);
  powerMonitor.on('resume', verifyVisible);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!ownUrl(url)) event.preventDefault();
  });
  ipcMain.on('cuepoint:focus', (event, enabled) => {
    if (event.sender !== window?.webContents || !ownUrl(event.senderFrame?.url)) return;
    if (!visibility.verify()) return;
    window.setAlwaysOnTop(enabled === true);
    if (enabled && !normalBounds) {
      normalBounds = window.getBounds();
      if (window.isMaximized()) window.unmaximize();
      window.setSize(540, 620, false);
    } else if (!enabled && normalBounds) {
      window.setBounds(normalBounds);
      normalBounds = undefined;
    }
  });
  globalShortcut.register('Alt+Shift+H', () => {
    if (!ready || window.isDestroyed()) return;
    if (window.isVisible()) window.hide();
    else visibility.show();
  });
  window.once('ready-to-show', () => {
    ready = true;
    if (!visibility.show()) {
      dialog.showErrorBox('Cuepoint window stayed hidden',
        'Windows did not confirm capture exclusion. Open the browser version and share a selected tab or window.');
      app.quit();
    }
  });
  await window.loadURL(origin);
}).catch(error => {
  dialog.showErrorBox('Cuepoint failed to start', error.message);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  server?.close();
});
