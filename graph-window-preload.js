const { contextBridge, ipcRenderer } = require('electron')

// Carpeta de ESTA ventana. main guarda los datos del grafo en una sola
// variable compartida (la pisa la siguiente ventana de grafo que se abra), así
// que se memoriza al arrancar en vez de volver a pedirla después.
let ownCwd = null

contextBridge.exposeInMainWorld('api', {
  // Solo los datos iniciales; si hay que calcular el grafo lo pide el renderer
  // con fetchGraph. Antes se calculaba aquí con `null` y main usaba la carpeta
  // de la ventana ACTIVA, no la de esta ventana.
  getGraphWindowData: async () => {
    const initial = await ipcRenderer.invoke('graph-window:get-data')
    if (initial && typeof initial.cwd === 'string' && initial.cwd) ownCwd = initial.cwd
    return initial || { nodes: [], edges: [], dirs: [] }
  },
  // Sin argumento a propósito: el renderer no elige carpeta, solo recalcula la suya.
  fetchGraph: () => ipcRenderer.invoke('graph-window:fetch-graph', ownCwd),
  // "Abrir" un nodo = el visor de la app (mismo canal que la ventana principal).
  // Sin fileRead/fileWrite: el visor ya lee, edita y distingue binarios, y esta
  // ventana no necesita esa superficie IPC.
  openViewerWindow: (filePath) => ipcRenderer.invoke('viewer-open', { path: filePath }),
  closeWindow: () => ipcRenderer.send('window-close')
})
