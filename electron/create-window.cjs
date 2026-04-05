const path = require('path')
const { BrowserWindow } = require('electron')

const rootDir = path.join(__dirname, '..')
const preloadPath = path.join(rootDir, 'preload.js')
const iconPath = path.join(rootDir, 'icone.png')

function createWindow() {
  const win = new BrowserWindow({
    width: 450,
    height: 720,
    icon: iconPath,
    frame: false,          // sem barra nativa — usamos a nossa customizada
    transparent: true,     // fundo transparente para o modal flutuar
    // resizable: false,
    skipTaskbar: false,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  win.loadFile(path.join(rootDir, 'renderer', 'index.html'))
  win.webContents.setZoomFactor(1)
  win.webContents.setVisualZoomLevelLimits(1, 1)
  // win.setResizable(false)
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false })

  win.on('focus', () => {
    if (win.isDestroyed()) return
    try {
      win.webContents.focus()
    } catch (_) {}
  })
}

module.exports = { createWindow }
