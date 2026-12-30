'use strict';
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const server = require('./server');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let win = null, srv = null;
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch (e) { return {}; } }
function saveSettings(s) { try { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(s)); } catch (e) { /* not fatal */ } }

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  const saved = loadSettings();
  srv = server.create({
    appDir: __dirname,
    wwwDir: path.join(__dirname, 'dash-www'),
    host: saved.host || '192.168.4.1',
    version: app.getVersion(),
    dataDir: path.join(app.getPath('userData'), 'work'),
    saveHost: (host) => saveSettings(Object.assign(loadSettings(), { host }))
  });
  await srv.listen();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] }
  ]));
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 640, title: 'StreetModStudio', backgroundColor: '#0b0e12',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  const origin = new URL(srv.url()).origin;
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  // A page can ask "leave without applying?" (the CAN table, the layout editor). Electron shows nothing for
  // that and simply stays on the page, so the menus seemed dead. Ask here instead.
  win.webContents.on('will-prevent-unload', (e) => {
    const leave = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Leave this page', 'Stay'], defaultId: 1, cancelId: 1, title: 'Unapplied changes',
      message: 'You have changes that are not applied to the dash yet.',
      detail: 'Leave anyway and lose them, or stay on this page and press Apply first?'
    }) === 0;
    if (leave) e.preventDefault();   // ignores the page's objection: the page unloads
  });
  win.loadURL(srv.url());
  win.on('closed', () => { win = null; });
});

app.on('window-all-closed', () => { if (srv) srv.close(); app.quit(); });
