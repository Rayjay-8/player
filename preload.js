import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  getMusic: () => ipcRenderer.invoke('get-music-files'),
  readAudio: (path) => ipcRenderer.invoke('read-audio-file', path),
  closeWindow: () => ipcRenderer.send('window-close'),
  setWindowCompact: (compact) => ipcRenderer.invoke('window-set-compact', compact),
  resolveAlbumCover: (query) => ipcRenderer.invoke('resolve-album-cover', query),
})