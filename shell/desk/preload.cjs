// The seam: the page learns it is in the desk app before its own script runs, and makes its own
// <webview partition="persist:blank"> where it would make a frame. Nothing else crosses.
require('electron').contextBridge.exposeInMainWorld('blankShell', { kind: 'electron' });
