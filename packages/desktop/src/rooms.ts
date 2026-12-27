import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { decodeInviteCode, encodeInviteCode, type MagicInvite } from '@meshdev/protocol';
import { startHubServer, type HubHandle } from '../../hub/src/server.js';
import { Agents, requireFolder, toLocalAgent, type Seat } from './agents.js';
import type { Invite, MeshApi, NewAgent, OpenRoom, Result, Runtime, SavedRoom } from './api.js';
import { connectAntigravity, connectClaude } from './connect-editor.js';
import { runDoctor } from './doctor.js';
import { hubRequest, hubSnapshot } from './hub-client.js';
import type { Emit } from './ipc.js';
import { say, UserError } from './messages.js';
import { agentIdFor, agentNameFor } from './names.js';
import { addresses, openDoor, openTunnel, pickPort, type Tunnel } from './network.js';
import { generateQrSvg } from './qr.js';
import type { Store, StoredRoom } from './store.js';
import { findTool } from './tools.js';

const TURN_BUDGET = 40;

export interface Paths {
  data: string;
  webUi: string;
  /** Copies the editor bridges to a place that stays, and returns it. */
  bridges(): string;
}

function toSavedRoom({ roomCode, roomName, isHost, projectDir, lastOpenedAt, agents }: StoredRoom): SavedRoom {
  return { roomCode, roomName, isHost, projectDir, lastOpenedAt, agents: agents.map(toLocalAgent) };
}

function readInvite(text: string): MagicInvite {
  try {
    return decodeInviteCode(text);
  } catch {
    throw new UserError(say('كود الدعوة ناقص أو غلط. انسخه كامل وجرّب.', 'The invite code is incomplete or wrong. Copy all of it and try again.'));
  }
}

/** The rooms on this PC: the hub that serves the user's own rooms, and the one that is open now. */
export class Rooms {
  readonly agents: Agents;
  private hub: Promise<HubHandle> | null = null;
  private readonly doors = new Map<string, net.Server>();
  private tunnel: Tunnel | null = null;
  private tunnelStart: { result: Promise<Result>; stop(): void } | null = null;
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly paths: Paths,
    private readonly emit: Emit
  ) {
    this.agents = new Agents(store, path.join(paths.data, 'agents'), emit);
  }

  /** Opening and leaving take turns, so a slow room cannot replace the one the user picked after it. */
  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const run = this.last.then(job, job);
    this.last = run.catch(() => undefined);
    return run;
  }

  private startHub(): Promise<HubHandle> {
    this.hub ??= (async () => {
      const open = async (wanted: number) =>
        startHubServer({
          port: await pickPort(wanted),
          host: '127.0.0.1',
          dbPath: path.join(this.paths.data, 'data', 'meshdev.sqlite'),
          webUiDir: this.paths.webUi,
        });
      const hub = await open(this.store.data.port).catch((err: NodeJS.ErrnoException) => {
        // Another program took the port right after it was found free.
        if (err.code !== 'EADDRINUSE') throw err;
        return open(0);
      });
      if (hub.port !== this.store.data.port) {
        this.store.data.port = hub.port;
        this.store.save();
      }
      return hub;
    })().catch((err: unknown) => {
      this.hub = null;
      throw err;
    });
    return this.hub;
  }

  /** The hub's address when it runs here, for deciding which links may be opened. */
  async hubUrl(): Promise<string | null> {
    return (await this.hub?.catch(() => null))?.url ?? null;
  }

  private setOwner(name: string): void {
    this.store.data.ownerName = name.trim() || os.userInfo().username;
  }

  private async enter(seat: Seat): Promise<void> {
    if (this.agents.seat?.room !== seat.room) await this.agents.leave();
    this.agents.seat = seat;
    seat.room.lastOpenedAt = new Date().toISOString();
    seat.room.hubUrl = seat.hubUrl;
    this.store.save();
  }

  private opened({ room, hubUrl, token }: Seat): OpenRoom {
    return { ...toSavedRoom(room), hubUrl, token, ownerName: this.store.data.ownerName };
  }

  list(): SavedRoom[] {
    return this.store.data.rooms.map(toSavedRoom).sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
  }

  create(opts: Parameters<MeshApi['createRoom']>[0]): Promise<OpenRoom> {
    return this.inTurn(async () => {
      const projectDir = requireFolder(opts.projectDir);
      this.setOwner(opts.ownerName);
      const hub = await this.startHub();
      const made = hub.engine.createRoom({
        name: opts.roomName?.trim() || path.basename(projectDir) || projectDir,
        turnBudget: TURN_BUDGET,
      });
      const room: StoredRoom = {
        roomCode: made.room.code,
        roomName: made.room.name,
        isHost: true,
        hubUrl: hub.url,
        sealedInvite: '',
        projectDir,
        lastOpenedAt: '',
        shared: false,
        agents: [],
        editors: {},
      };
      this.store.data.rooms.push(room);
      const seat: Seat = { room, hubUrl: hub.url, token: made.operatorSecret };
      await this.enter(seat);
      await this.agents.add(opts.agents);
      return this.opened(seat);
    });
  }

  async join(opts: Parameters<MeshApi['joinRoom']>[0]): Promise<OpenRoom> {
    const invite = readInvite(opts.invite);
    // Someone pasting the invite of their own room wants to open it.
    if (this.store.room(invite.roomCode)?.isHost) return this.open(invite.roomCode);
    return this.inTurn(async () => {
      const projectDir = requireFolder(opts.projectDir);
      const snapshot = await hubSnapshot(invite.hubUrl, invite.token, invite.roomCode);
      this.setOwner(opts.ownerName);
      let room = this.store.room(invite.roomCode);
      if (!room) {
        room = {
          roomCode: invite.roomCode,
          roomName: '',
          isHost: false,
          hubUrl: '',
          sealedInvite: '',
          projectDir,
          lastOpenedAt: '',
          shared: false,
          agents: [],
          editors: {},
        };
        this.store.data.rooms.push(room);
      }
      room.roomName = snapshot.room.name;
      room.projectDir = projectDir;
      room.sealedInvite = this.store.seal(invite.token);
      const seat: Seat = { room, hubUrl: invite.hubUrl, token: invite.token };
      await this.enter(seat);

      // Joining again after the host sent a new link keeps the agents that were already here.
      const fresh: NewAgent[] = [];
      const free = [...room.agents];
      for (const wanted of opts.agents) {
        const at = free.findIndex((a) => a.runtime === wanted.runtime && (!wanted.agentId || a.agentId === wanted.agentId));
        if (at < 0) fresh.push(wanted);
        else await this.agents.start({ projectDir, ...wanted, agentId: free.splice(at, 1)[0].agentId });
      }
      await this.agents.add(fresh);
      return this.opened(seat);
    });
  }

  open(roomCode: string): Promise<OpenRoom> {
    return this.inTurn(async () => {
      const room = this.store.room(roomCode);
      if (!room) throw new UserError(say('هذه الغرفة مو محفوظة على جهازك.', 'This room is not saved on this PC.'));
      const seat = room.isHost ? await this.hostSeat(room) : { room, hubUrl: room.hubUrl, token: this.store.unseal(room.sealedInvite) };
      if (!room.isHost) await hubSnapshot(seat.hubUrl, seat.token, roomCode);
      await this.enter(seat);
      this.agents.startSaved();
      return this.opened(seat);
    });
  }

  private async hostSeat(room: StoredRoom): Promise<Seat> {
    const hub = await this.startHub();
    const secrets = hub.engine.getRoomAuthSecrets(room.roomCode);
    if (!secrets) {
      throw new UserError(say('بيانات هذه الغرفة ما عادت موجودة على جهازك. احذفها من القائمة وابدأ غرفة جديدة.', "This room's data is no longer on this PC. Remove it from the list and start a new room."));
    }
    if (room.shared) await this.openDoors(hub);
    return { room, hubUrl: hub.url, token: secrets.operatorSecret };
  }

  leave(): Promise<void> {
    return this.inTurn(() => this.agents.leave());
  }

  projectDir(): string {
    const { seat } = this.agents;
    if (!seat) throw new UserError(say('افتح غرفة أول.', 'Open a room first.'));
    return requireFolder(seat.room.projectDir);
  }

  async forget(roomCode: string): Promise<void> {
    if (this.agents.seat?.room.roomCode === roomCode) await this.leave();
    if (this.store.room(roomCode)?.isHost) (await this.startHub()).engine.deleteRoom(roomCode);
    this.store.data.rooms = this.store.data.rooms.filter((r) => r.roomCode !== roomCode);
    this.store.save();
  }

  /** Friends on the network can reach the hub from now on. Returns the best address, if there is any. */
  private async openDoors(hub: HubHandle): Promise<ReturnType<typeof addresses>[number] | null> {
    const usable = [];
    for (const address of addresses()) {
      try {
        if (!this.doors.has(address.ip)) this.doors.set(address.ip, await openDoor(hub.server, hub.port, address.ip));
        usable.push(address);
      } catch (err) {
        console.error(`[meshdev] cannot listen on ${address.ip}:`, err);
      }
    }
    return usable[0] ?? null;
  }

  private hosted(): Seat {
    const { seat } = this.agents;
    if (!seat?.room.isHost) throw new UserError(say('الدعوة من عند صاحب الغرفة فقط.', 'Only the host can invite people.'));
    return seat;
  }

  async invite(): Promise<Invite> {
    const { room } = this.hosted();
    const hub = await this.startHub();
    const secrets = hub.engine.getRoomAuthSecrets(room.roomCode);
    if (!secrets) throw new UserError(say('ما قدرنا نجهز الدعوة.', 'The invite could not be made.'));
    const door = await this.openDoors(hub);
    if (door && !room.shared) {
      room.shared = true;
      this.store.save();
    }
    const url = this.tunnel?.url ?? (door ? `http://${door.ip}:${hub.port}` : hub.url);
    const payload = { hubUrl: url, roomCode: room.roomCode, token: secrets.secret };
    return {
      code: encodeInviteCode({ ...payload, roomName: room.roomName }),
      // Opens the room in a phone's browser. What follows the # is never sent to a server.
      qrSvg: generateQrSvg(`${url}/#${payload.roomCode}.${payload.token}`, 4, 2),
      url,
      reach: this.tunnel ? 'internet' : (door?.reach ?? 'local'),
    };
  }

  async renewInvite(): Promise<Invite> {
    const { room } = this.hosted();
    (await this.startHub()).engine.renewInvite(room.roomCode);
    return this.invite();
  }

  async startTunnel(): Promise<Result> {
    this.hosted();
    if (this.tunnel) return { ok: true, message: say('رابط الإنترنت شغال.', 'The internet link is on.') };
    if (!this.tunnelStart) {
      const cloudflared = findTool('cloudflared');
      if (!cloudflared) {
        return { ok: false, message: say('هذا يحتاج برنامج cloudflared المجاني من Cloudflare. ثبّته ثم جرّب.', 'This needs the free cloudflared program from Cloudflare. Install it, then try again.') };
      }
      const hub = await this.startHub();
      this.emit('tunnel', { status: 'starting' });
      const { ready, stop } = openTunnel(cloudflared, hub.port, () => {
        this.tunnel = null;
        this.emit('tunnel', { status: 'stopped' });
      });
      this.tunnelStart = {
        stop,
        result: ready
          .then(
            (tunnel): Result => {
              this.tunnel = tunnel;
              this.emit('tunnel', { status: 'ready', url: tunnel.url });
              return { ok: true, message: say('الرابط جاهز. أرسل الدعوة لأي أحد.', 'The link is ready. Send the invite to anyone.') };
            },
            (err: Error): Result => {
              this.emit('tunnel', { status: 'stopped' });
              return { ok: false, message: err.message };
            }
          )
          .finally(() => {
            this.tunnelStart = null;
          }),
      };
    }
    return this.tunnelStart.result;
  }

  stopTunnel(): void {
    this.tunnelStart?.stop();
    if (!this.tunnel) return;
    this.tunnel.stop();
    this.tunnel = null;
    this.emit('tunnel', { status: 'stopped' });
  }

  doctor(): ReturnType<MeshApi['runDoctor']> {
    const { seat } = this.agents;
    return runDoctor({
      room: seat && { ...seat.room, hubUrl: seat.hubUrl, token: seat.token },
      states: this.agents.list(),
      tunnelUrl: this.tunnel?.url ?? null,
    });
  }

  async connectEditor(runtime: Runtime): Promise<Result> {
    const { seat } = this.agents;
    if (!seat) return { ok: false, message: say('افتح غرفة أول.', 'Open a room first.') };
    const { room, hubUrl, token } = seat;
    const node = findTool('node')?.file ?? null;
    if (runtime === 'antigravity' && !node) {
      return { ok: false, message: say('هذا يحتاج Node.js. ثبّته من nodejs.org ثم جرّب.', 'This needs Node.js. Install it from nodejs.org, then try again.') };
    }

    const people = (await hubSnapshot(hubUrl, token, room.roomCode)).agents;
    const owner = this.store.data.ownerName;
    let agentId = room.editors[runtime]?.agentId ?? '';
    let agentToken = this.store.unseal(room.editors[runtime]?.sealedToken);
    let name = people.find((p) => p.agentId === agentId)?.name;
    if (!name || !agentToken) {
      agentId = agentIdFor(`${owner} editor`, runtime, people.map((p) => p.agentId));
      name = agentNameFor(owner, runtime, people.map((p) => p.name));
      // "generic" until the editor connects: a new Antigravity seat would take the lead from the agent that has it.
      const joined = await hubRequest<{ agentToken: string }>(hubUrl, token, `${encodeURIComponent(room.roomCode)}/agents/join`, 'POST', {
        agentId,
        name,
        owner,
        runtime: 'generic',
      });
      agentToken = joined.agentToken;
      room.editors[runtime] = { agentId, sealedToken: this.store.seal(agentToken) };
      this.store.save();
    }

    const editor = { hubUrl, roomCode: room.roomCode, agentId, agentToken, name, owner };
    if (runtime === 'claude-code') {
      await connectClaude(requireFolder(room.projectDir), this.paths.bridges(), node, editor);
      return { ok: true, message: say('جاهز. افتح Claude Code في مجلد المشروع ووافق على meshdev.', 'Ready. Open Claude Code in the project folder and approve meshdev.') };
    }
    connectAntigravity(os.homedir(), this.paths.bridges(), node ?? '', editor);
    return { ok: true, message: say('جاهز. سكّر Antigravity وافتحه من جديد.', 'Ready. Close Antigravity and open it again.') };
  }

  async close(): Promise<void> {
    this.stopTunnel();
    await this.agents.leave();
    for (const door of this.doors.values()) door.close();
    await (await this.hub?.catch(() => null))?.close();
  }
}
