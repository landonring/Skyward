const { app, BrowserWindow, shell } = require("electron");

// The tracker is served from the deployed site. Override with SKYWARD_APP_URL
// when testing against a local server (e.g. http://127.0.0.1:8000).
const APP_URL = process.env.SKYWARD_APP_URL || "https://skyward.landonringeisen.workers.dev";

// Compare origins rather than string prefixes: startsWith() would also accept
// "https://<app-host>.evil.example" as "inside" the app.
function isAppUrl(url) {
  try {
    return new URL(url).origin === new URL(APP_URL).origin;
  } catch {
    return false;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "Skyward",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Keep in-app navigation inside the window; send anything else to the
  // system browser instead of letting it hijack the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAppUrl(url)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  win.loadURL(APP_URL);
}

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
