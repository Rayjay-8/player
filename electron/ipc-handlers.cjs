const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const { BrowserWindow, app } = require('electron')

const musicDir = path.join(os.homedir(), 'Music')

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav'])

/** LRU em memória: evita reler disco ao voltar para uma faixa já tocada. */
const audioReadCache = new Map()
const audioReadOrder = []
/** Máximo de buffers brutos em RAM (faixas distintas já decodificadas no renderer são outro cache). */
const MAX_AUDIO_CACHE = 48

function readAudioCached(filePath) {
  const hit = audioReadCache.get(filePath)
  if (hit) {
    const i = audioReadOrder.indexOf(filePath)
    if (i >= 0) {
      audioReadOrder.splice(i, 1)
      audioReadOrder.push(filePath)
    }
    return hit
  }
  const buf = fs.readFileSync(filePath)
  audioReadCache.set(filePath, buf)
  audioReadOrder.push(filePath)
  while (audioReadOrder.length > MAX_AUDIO_CACHE) {
    const evict = audioReadOrder.shift()
    audioReadCache.delete(evict)
  }
  return buf
}

function registerIpcHandlers(ipcMain) {
  ipcMain.on('window-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.close()
  })

  const FULL_SIZE = { width: 450, height: 720 }
  const COMPACT_SIZE = { width: 370, height: 370 }

  ipcMain.handle('window-set-compact', (event, compact) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    const b = win.getBounds()
    const next = compact ? COMPACT_SIZE : FULL_SIZE
    win.setBounds({ x: b.x, y: b.y, width: next.width, height: next.height }, true)
  })

  ipcMain.handle('get-music-files', async () => {
    const files = fs.readdirSync(musicDir)
    return files
      .filter((f) => {
        const ext = path.extname(f).toLowerCase()
        return AUDIO_EXTENSIONS.has(ext)
      })
      .map((f) => ({
        name: f,
        path: path.join(musicDir, f),
      }))
  })

  ipcMain.handle('read-audio-file', async (_, filePath) => {
    return readAudioCached(filePath)
  })

  /**
   * Busca capa na API Deezer pelo nome da faixa, guarda em userData/albuns/<hash>.jpg
   * e devolve data URL para o fundo (evita restrições de file:// no renderer).
   */
  ipcMain.handle('resolve-album-cover', async (_, rawQuery) => {
    try {
      const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
      if (!query) return { dataUrl: null }

      const albumsDir = path.join(app.getPath('userData'), 'albuns')
      await fs.promises.mkdir(albumsDir, { recursive: true })
      const key = crypto.createHash('sha256').update(query, 'utf8').digest('hex').slice(0, 32)
      const cachePath = path.join(albumsDir, `${key}.jpg`)

      let buf
      if (fs.existsSync(cachePath)) {
        buf = await fs.promises.readFile(cachePath)
      } else {
        const searchUrl = `https://api.deezer.com/search?q=${encodeURIComponent(query.slice(0, 300))}`
        const res = await fetch(searchUrl)
        if (!res.ok) return { dataUrl: null }
        const json = await res.json()
        const coverUrl =
          json?.data?.[0]?.album?.cover_xl ||
          json?.data?.[0]?.album?.cover_big ||
          json?.data?.[0]?.album?.cover_medium
        if (!coverUrl || typeof coverUrl !== 'string') return { dataUrl: null }
        const imgRes = await fetch(coverUrl)
        if (!imgRes.ok) return { dataUrl: null }
        buf = Buffer.from(await imgRes.arrayBuffer())
        await fs.promises.writeFile(cachePath, buf)
      }

      const mime = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : 'image/jpeg'
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`
      return { dataUrl }
    } catch (e) {
      console.warn('resolve-album-cover', e)
      return { dataUrl: null }
    }
  })
}

module.exports = { registerIpcHandlers }
