const { app, BrowserWindow, ipcMain } = require('electron')
const { createWindow } = require('./electron/create-window.cjs')
const { registerIpcHandlers } = require('./electron/ipc-handlers.cjs')

registerIpcHandlers(ipcMain)

app.whenReady().then(() => {
  createWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})
