const { contextBridge, ipcRenderer, webUtils } = require('electron')

const names = ['state', 'settingsSave', 'settingsTest', 'settingsClear', 'pickCa', 'envCheck', 'envInstall',
  'deckCreate', 'deckPick', 'deckOpen', 'deckClose', 'deckForget', 'pickFiles', 'start', 'send', 'answer', 'comments', 'draft',
  'approve', 'permit', 'stop', 'pptx', 'archive', 'restore', 'openFile']
const api = Object.fromEntries(names.map(n => [n, arg => ipcRenderer.invoke(n, arg)]))
api.onChange = fn => ipcRenderer.on('change', (_e, s) => fn(s))
api.pathOf = f => webUtils.getPathForFile(f)
contextBridge.exposeInMainWorld('deck', api)
