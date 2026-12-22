/** A stand-in for the app behind window.meshdev. Room data still comes from a real hub. */
const { contextBridge } = require('electron');

const mock = JSON.parse(process.argv.find((a) => a.startsWith('--mock=')).slice('--mock='.length));
const listeners = {};
const calls = [];
const on = (event) => (cb) => {
  (listeners[event] ??= []).push(cb);
  return () => (listeners[event] = listeners[event].filter((x) => x !== cb));
};
const emit = (event, payload) => (listeners[event] ?? []).forEach((cb) => cb(payload));
const call = (name, result) => async (...args) => {
  calls.push([name, ...args]);
  if (mock.fail?.[name]) throw new Error(`Error invoking remote method '${name}': Error: ${mock.fail[name]}`);
  return typeof result === 'function' ? result(...args) : result;
};

const result = (message) => ({ ok: true, message });
const { room, prefs, tools } = mock;
const local = (id) => room.agents.find((a) => a.agentId === id);
let asks = mock.asks ?? [];
let reach = mock.reach ?? 'lan';

contextBridge.exposeInMainWorld('meshdev', {
  minimize: call('minimize'),
  maximize: call('maximize'),
  close: call('close'),
  isMaximized: call('isMaximized', false),
  onWindowMaximized: on('windowMaximized'),
  getPrefs: call('getPrefs', () => ({ ...prefs })),
  savePrefs: call('savePrefs', (patch) => ({ ...Object.assign(prefs, patch) })),
  getTools: call('getTools', tools),
  pickFolder: call('pickFolder', mock.folder),
  listRooms: call('listRooms', mock.rooms ?? []),
  createRoom: call('createRoom', room),
  joinRoom: call('joinRoom', room),
  openRoom: call('openRoom', room),
  leaveRoom: call('leaveRoom'),
  forgetRoom: call('forgetRoom'),
  startAgent: call('startAgent', (a) => ({ ...(local(a.agentId) ?? { ...room.agents[0], agentId: 'agy-2', name: 'Antigravity 2' }), autoStart: true })),
  stopAgent: call('stopAgent'),
  interruptAgent: call('interruptAgent'),
  removeAgent: call('removeAgent'),
  updateAgent: call('updateAgent', (id, patch) => ({ ...Object.assign(local(id), patch) })),
  listAgents: call('listAgents', mock.runs ?? []),
  signIn: call('signIn', result('Opened the sign-in window.')),
  pendingPermissions: call('pendingPermissions', () => asks),
  answerPermission: call('answerPermission', (id) => {
    asks = asks.filter((a) => a.id !== id);
    return true;
  }),
  onAgentState: on('agentState'),
  onPermission: on('permission'),
  onPermissionClosed: on('permissionClosed'),
  onAgentLog: on('agentLog'),
  getInvite: call('getInvite', () => ({ ...mock.invite, reach })),
  startTunnel: call('startTunnel', () => {
    reach = 'internet';
    return result('');
  }),
  stopTunnel: call('stopTunnel', () => {
    reach = 'lan';
  }),
  onTunnel: on('tunnel'),
  gitStatus: call('gitStatus', { isRepo: true, branch: 'main', commitSha: '4c2d1e0', dirtyCount: 3, hasRemote: true }),
  gitWorkingDiff: call('gitWorkingDiff', { ok: true, branch: 'main', files: mock.files }),
  gitDiff: call('gitDiff', (dir, branch) => ({ ok: true, branch, files: mock.files.slice(0, 2) })),
  gitCommitPush: call('gitCommitPush', result('Saved.')),
  gitFetch: call('gitFetch', result('Up to date.')),
  gitMerge: call('gitMerge', result('Merged.')),
  gitSnapshots: call('gitSnapshots', mock.snapshots),
  gitRestore: call('gitRestore', result('The files are back.')),
  runDoctor: call('runDoctor', { checks: mock.checks }),
  connectEditor: call('connectEditor', result('Connected.')),
  saveReportFile: call('saveReportFile', result('Saved.')),
  openFolder: call('openFolder'),
  openExternal: call('openExternal'),
  notify: call('notify'),
});

contextBridge.exposeInMainWorld('mock', { emit, calls: () => calls });
