const { contextBridge, ipcRenderer, webUtils } = require('electron')

const names = ['state', 'language', 'settingsSave', 'settingsTest', 'settingsClear', 'pickCa', 'envCheck', 'envInstall',
  'deckCreate', 'deckPick', 'deckOpen', 'deckRelocate', 'deckInto', 'deckForget', 'exportPptx', 'remake', 'openUrl', 'pickFiles', 'dropFile', 'editText', 'halt', 'versionText', 'start', 'send', 'comments', 'draft',
  'approve', 'permit', 'askAgain', 'alert', 'stop', 'pptx', 'archive', 'restore', 'openFile']
const api = Object.fromEntries(names.map(n => [n, arg => ipcRenderer.invoke(n, arg)]))
api.onChange = fn => ipcRenderer.on('change', (_e, s) => fn(s))
api.onGoto = fn => ipcRenderer.on('goto', (_e, s) => fn(s))
api.pathOf = f => webUtils.getPathForFile(f)
contextBridge.exposeInMainWorld('deck', api)
