// folio Electron shell — a thin desktop window that loads the same SPA the
// backend serves at /folio, so desktop and web stay identical (see the folio
// architecture: one frontend, one backend, one DB). No electron-builder; this is
// packaged on Nix by wrapping nixpkgs' electron over this directory.
const { app, BrowserWindow, shell } = require('electron');
const { SCHEME, parseLink, hash, isLocal } = require('./links');

// Thin shell over a LOCAL SPA: never serve a cached bundle. Electron's HTTP cache
// persists across launches, so after a backend redeploy the shell would otherwise
// render a stale SPA (e.g. miss reading-position restore) while the web UI is current.
// Disabling the cache guarantees desktop == web; the cost is nil over localhost.
app.commandLine.appendSwitch('disable-http-cache');

const PORT = process.env.FOLIO_PORT || '6666';
const URL = process.env.FOLIO_URL || `http://localhost:${PORT}/folio`;
// The hub's folio, for links this machine can't open. Ends in a slash.
const PUBLIC_URL = process.env.FOLIO_PUBLIC_URL || '';

function createWindow(at = '') {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    title: 'folio',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadURL(at ? `${URL}/${at}` : URL);
  // The agent terminal iframe (ttyd) registers a `beforeunload` "leave alert".
  // In Electron a beforeunload that returns a value silently cancels the window
  // close, so the shell becomes unclosable once a terminal is open. Override it:
  // let the window close anyway (agent tmux sessions persist independently of the
  // shell, so nothing is lost). The web keeps ttyd's warning.
  win.webContents.on('will-prevent-unload', (event) => event.preventDefault());
  // Open external links (e.g. an exported Notion URL) in the system browser,
  // not inside the shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const link = parseLink(url, PUBLIC_URL);
    if (link) {
      void openLink(link);
      return { action: 'deny' };
    }
    if (!url.startsWith(URL)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
}

// Show a linked passage here if this machine's folio has it, else on the hub in the browser.
async function openLink(link) {
  if (!(await isLocal(link, URL)) && PUBLIC_URL) {
    await shell.openExternal(PUBLIC_URL + hash(link));
    return;
  }
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!win) {
    createWindow(hash(link));
    return;
  }
  // Changing only the hash keeps the page, and with it any agent session in view.
  if (win.webContents.getURL().startsWith(URL)) {
    await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash(link))}`);
  } else {
    await win.loadURL(`${URL}/${hash(link)}`);
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// What a launch asks for: a link if it was given one, else a window.
async function launch(argv) {
  const url = argv.find((a) => a.startsWith(SCHEME));
  const link = parseLink(url, PUBLIC_URL);
  if (link) await openLink(link);
  else createWindow();
}

// One process, so that a link reaches the window already open. Launching folio again still
// opens another window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => void app.whenReady().then(() => launch(argv)));
  app.whenReady().then(async () => {
    await launch(process.argv);
    // The link went to the browser and there is nothing to show here.
    if (BrowserWindow.getAllWindows().length === 0) app.quit();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
