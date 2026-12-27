import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { MeshApi } from './api.js';
import type { Call, Events } from './ipc.js';

function call<K extends Call>(name: K): MeshApi[K] {
  const invoke = async (...args: unknown[]) => {
    try {
      return (await ipcRenderer.invoke(name, ...args)) as unknown;
    } catch (err) {
      // Electron puts the channel name in front of the message, and the user would see it.
      const text = err instanceof Error ? err.message : String(err);
      throw new Error(text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
    }
  };
  return invoke as MeshApi[K];
}

function on<K extends keyof Events>(event: K): (cb: (payload: Events[K]) => void) => () => void {
  return (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Events[K]) => cb(payload);
    ipcRenderer.on(`event:${event}`, listener);
    return () => {
      ipcRenderer.removeListener(`event:${event}`, listener);
    };
  };
}

const api: MeshApi = {
  minimize: call('minimize'),
  maximize: call('maximize'),
  close: call('close'),
  isMaximized: call('isMaximized'),
  onWindowMaximized: on('windowMaximized'),

  getPrefs: call('getPrefs'),
  savePrefs: call('savePrefs'),
  getTools: call('getTools'),
  pickFolder: call('pickFolder'),
  installTool: call('installTool'),
  onToolsChanged: on('toolsChanged'),
  appVersion: call('appVersion'),
  checkUpdate: call('checkUpdate'),

  listRooms: call('listRooms'),
  createRoom: call('createRoom'),
  joinRoom: call('joinRoom'),
  openRoom: call('openRoom'),
  leaveRoom: call('leaveRoom'),
  forgetRoom: call('forgetRoom'),
  onOpenRoom: on('openRoom'),

  startAgent: call('startAgent'),
  stopAgent: call('stopAgent'),
  interruptAgent: call('interruptAgent'),
  removeAgent: call('removeAgent'),
  updateAgent: call('updateAgent'),
  listAgents: call('listAgents'),
  signIn: call('signIn'),
  pendingPermissions: call('pendingPermissions'),
  answerPermission: call('answerPermission'),
  onAgentState: on('agentState'),
  onPermission: on('permission'),
  onPermissionClosed: on('permissionClosed'),
  onAgentLog: on('agentLog'),

  getInvite: call('getInvite'),
  renewInvite: call('renewInvite'),
  startTunnel: call('startTunnel'),
  stopTunnel: call('stopTunnel'),
  onTunnel: on('tunnel'),

  pathOf: (file) => webUtils.getPathForFile(file),
  attachFile: call('attachFile'),

  gitStatus: call('gitStatus'),
  gitInit: call('gitInit'),
  gitWorkingDiff: call('gitWorkingDiff'),
  gitDiff: call('gitDiff'),
  gitCommitPush: call('gitCommitPush'),
  gitFetch: call('gitFetch'),
  gitMerge: call('gitMerge'),
  gitSnapshots: call('gitSnapshots'),
  gitRestore: call('gitRestore'),

  runDoctor: call('runDoctor'),
  connectEditor: call('connectEditor'),
  saveReportFile: call('saveReportFile'),
  openFolder: call('openFolder'),
  openExternal: call('openExternal'),
  notify: call('notify'),
};

contextBridge.exposeInMainWorld('meshdev', api);
