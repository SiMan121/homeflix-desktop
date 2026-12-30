'use strict';
/*
 * HomeFlix desktop app (Electron). Starts the media server inside the app and shows it in its own window.
 * It is built to stay on: closing the window keeps the server running in the system tray, it can start with
 * Windows, and it keeps the computer awake so your phone can always reach it.
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage, powerSaveBlocker, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Allow H.265/HEVC playback where the graphics hardware supports it (harmless when it does not).
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

// Packaged apps keep native files outside the .asar archive.
const unpacked = (p) => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

let win = null;
let tray = null;
let origin = '';
let quitting = false;
let blockerId = null;
let updater = null;
let updateReady = ''; // the version that has been downloaded and will install when HomeFlix restarts
let updateNote = '';

/* ---- small settings file for the always-on behaviour ---- */
const prefsFile = () => path.join(app.getPath('userData'), 'desktop.json');
const prefs = { startAtLogin: true, keepAwake: true };
function loadPrefs() { try { Object.assign(prefs, JSON.parse(fs.readFileSync(prefsFile(), 'utf8'))); } catch { /* first run */ } }
function savePrefs() { try { fs.writeFileSync(prefsFile(), JSON.stringify(prefs)); } catch { /* ignore */ } }

function applyPrefs() {
  if (app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: !!prefs.startAtLogin, args: ['--hidden'] });
  }
  if (prefs.keepAwake && blockerId == null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
  if (!prefs.keepAwake && blockerId != null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
}

// The window on this computer proves who it is with a secret only this app knows, so it never has to log in,
// and nothing else on the network can pretend to be it.
const LOCAL_KEY = crypto.randomBytes(24).toString('hex');

function prepareServerEnv() {
  process.env.HOMEFLIX_DATA = app.getPath('userData'); // settings + cover cache live here
  process.env.HOMEFLIX_PORT = process.env.HOMEFLIX_PORT || '38245'; // fixed, so phones and "continue watching" survive restarts
  process.env.HOMEFLIX_NO_OPEN = '1';
  process.env.HOMEFLIX_LOCAL_KEY = LOCAL_KEY;
  if (!process.env.HOMEFLIX_FFMPEG) {
    try { const ff = require('ffmpeg-static'); if (ff) process.env.HOMEFLIX_FFMPEG = unpacked(ff); } catch { /* optional */ }
  }
}

function showWindow() {
  if (!win) { createWindow().catch(() => {}); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 820, minHeight: 520,
    backgroundColor: '#000000', title: 'HomeFlix', autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
  const external = (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); external(url); } });
  // Closing the window does not stop the server: it keeps running in the tray.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });

  await win.loadURL(origin + '/');
}

/* ---- updates: HomeFlix looks for a newer version on GitHub, downloads it quietly, and installs it on the next restart ---- */
function setupUpdates() {
  if (!app.isPackaged) return;
  try { updater = require('electron-updater').autoUpdater; } catch { return; } // never let the updater stop HomeFlix from starting
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-available', (i) => { updateNote = 'Downloading ' + i.version + '...'; refreshTray(); });
  updater.on('update-not-available', () => { updateNote = 'Up to date'; refreshTray(); });
  updater.on('error', () => { updateNote = 'Could not check for updates'; refreshTray(); });
  updater.on('update-downloaded', (i) => { updateReady = i.version; updateNote = ''; refreshTray(); });
  const check = () => { try { updater.checkForUpdates().catch(() => {}); } catch { /* offline */ } };
  setTimeout(check, 20 * 1000);
  setInterval(check, 6 * 60 * 60 * 1000);
}
function refreshTray() { if (tray) tray.setContextMenu(trayMenu()); }
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open HomeFlix', click: showWindow },
    { type: 'separator' },
    ...(updateReady
      ? [{ label: 'Restart to update to ' + updateReady, click: () => { quitting = true; updater.quitAndInstall(false, true); } }]
      : [{ label: updateNote || 'Version ' + app.getVersion() + ' - check for updates', enabled: !!updater && !/^Downloading/.test(updateNote), click: () => { updateNote = 'Checking...'; refreshTray(); updater.checkForUpdates().catch(() => {}); } }]),
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: !!prefs.startAtLogin, click: (i) => { prefs.startAtLogin = i.checked; savePrefs(); applyPrefs(); } },
    { label: 'Keep this computer awake', type: 'checkbox', checked: !!prefs.keepAwake, click: (i) => { prefs.keepAwake = i.checked; savePrefs(); applyPrefs(); } },
    { type: 'separator' },
    { label: 'Quit HomeFlix (stops the server)', click: () => { quitting = true; app.quit(); } },
  ]);
}

function buildTray() {
  let img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('HomeFlix is running');
  tray.setContextMenu(trayMenu());
  tray.on('click', showWindow);
  tray.on('right-click', refreshTray);
}

async function start() {
  loadPrefs();
  prepareServerEnv();
  applyPrefs();
  const { port } = await require('./server.js').ready;
  origin = `http://127.0.0.1:${port}`;
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1:*/*'] }, (details, cb) => {
    details.requestHeaders['X-HomeFlix-Local'] = LOCAL_KEY;
    cb({ requestHeaders: details.requestHeaders });
  });
  Menu.setApplicationMenu(null);
  buildTray();
  setupUpdates();
  const hidden = process.argv.includes('--hidden') || (app.getLoginItemSettings().wasOpenedAtLogin);
  if (!hidden) await createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder', properties: ['openDirectory'] });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  });

  app.whenReady().then(start).catch((err) => {
    dialog.showErrorBox('HomeFlix could not start', String(err && err.stack || err));
    app.quit();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { /* stay alive in the tray */ });
}
