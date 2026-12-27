import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { MeshApi, OpenRoom } from './api.js';
import { generateQrSvg } from './qr.js';

declare const window: { meshdev: MeshApi };

interface PageResult {
  room: OpenRoom;
  createMs: number;
  hubStatus: number;
  reopened: OpenRoom;
  savedRooms: number;
  badInvite: string;
  checks: number;
}

/** Runs inside the page, through the same bridge the interface uses. */
async function inPage(projectDir: string): Promise<PageResult> {
  const api = window.meshdev;
  const started = performance.now();
  const room = await api.createRoom({ projectDir, ownerName: 'سعد', agents: [] });
  const createMs = Math.round(performance.now() - started);
  const headers = { Authorization: `Bearer ${room.token}` };
  const hub = await fetch(`${room.hubUrl}/api/rooms/${room.roomCode}`, { headers });
  await api.leaveRoom();
  const reopened = await api.openRoom(room.roomCode);
  const badInvite = await api.joinRoom({ invite: 'nothing', projectDir, ownerName: '', agents: [] }).then(
    () => '',
    (err: Error) => err.message
  );
  const { checks } = await api.runDoctor();
  return { room, createMs, hubStatus: hub.status, reopened, savedRooms: (await api.listRooms()).length, badInvite, checks: checks.length };
}

export async function runSmokeTest(win: BrowserWindow, page: string): Promise<void> {
  const errors: string[] = [];
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message);
  });
  const projectDir = path.join(app.getPath('userData'), 'مشروع تجربة');
  fs.mkdirSync(projectDir);

  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('The page took too long')), 40_000));
  const run = async () => {
    await win.loadURL(page);
    return (await win.webContents.executeJavaScript(`(${inPage.toString()})(${JSON.stringify(projectDir)})`)) as PageResult;
  };
  const result = await Promise.race([run(), timeout]);

  const problems = [
    result.hubStatus !== 200 && `hub answered ${result.hubStatus}`,
    result.savedRooms !== 1 && `expected 1 saved room, found ${result.savedRooms}`,
    result.reopened.token !== result.room.token && 'the token changed after reopening the room',
    result.room.roomName !== path.basename(projectDir) && `unexpected room name ${result.room.roomName}`,
    !/كود الدعوة/.test(result.badInvite) && `unexpected message for a bad invite: ${result.badInvite}`,
    result.checks === 0 && 'the health check returned nothing',
    !generateQrSvg('MESH1:test').startsWith('<svg') && 'no QR image',
    errors.length > 0 && `errors in the page: ${errors.join(' | ')}`,
  ].filter(Boolean);
  if (problems.length > 0) throw new Error(problems.join('; '));
  process.stdout.write(
    `${JSON.stringify({ ok: true, marker: 'SMOKE_TEST_OK', version: app.getVersion(), electron: process.versions.electron, createMs: result.createMs, checks: result.checks })}\n`
  );
}
