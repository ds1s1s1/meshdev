import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebSocket, WebSocketServer } from 'ws';
import {
  AgentRoleSchema,
  AgentStreamInputSchema,
  InboxDoneInputSchema,
  HumanGatesSchema,
  MeshGitSyncInputSchema,
  MeshJoinInputSchema,
  MeshLockInputSchema,
  MeshReviewInputSchema,
  MeshSendInputSchema,
  MeshSubmitInputSchema,
  PlanSliceSchema,
  RoomModeSchema,
  SafeCliTokenSchema,
  WebhookTypeSchema,
  type Room,
  type WsEvent,
} from '@meshdev/protocol';
import { z } from 'zod';
import { extractBearerToken, verifyToken } from './auth.js';
import { openMeshDatabase } from './db.js';
import { MeshEngine, MeshError, sanitizeRoomForClient, type AuthContext, type AuthRole } from './engine.js';
import { createHubMcpServer } from './mcp.js';
import { computeUsageInsights, exportHtmlReport, exportMarkdownReport } from './reports.js';
import { assertSafeWebhookUrl } from './webhooks.js';

const moduleDir =
  typeof import.meta !== 'undefined' && typeof import.meta.url === 'string'
    ? path.dirname(fileURLToPath(import.meta.url))
    : process.cwd();
const DEFAULT_WEB_UI_DIR = path.resolve(moduleDir, '../../web-ui');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;

interface WsClientMeta {
  ws: WebSocket;
  roomCode: string;
  agentId: string | null;
  role: AuthRole;
}

interface WsTicket {
  roomCode: string;
  agentId: string | null;
  role: AuthRole;
  expiresAt: number;
}

export interface StartHubOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  webUiDir?: string;
  adminSecret?: string;
}

export interface HubHandle {
  server: http.Server;
  engine: MeshEngine;
  port: number;
  host: string;
  url: string;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

const ROOM_CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;

function isLoopbackAddress(remote?: string | null): boolean {
  if (!remote) return false;
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

function isProxiedRequest(req: IncomingMessage): boolean {
  return Boolean(
    req.headers['cf-connecting-ip'] ||
    req.headers['cf-ray'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-forwarded-host'] ||
    req.headers['x-forwarded-proto'] ||
    req.headers['x-real-ip'] ||
    req.headers.forwarded
  );
}

function isAllowedOrigin(origin: string | undefined, reqHost?: string): boolean {
  if (!origin) return true;
  if (origin === 'meshdev://app') return true;
  const extra = (process.env.MESHDEV_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (reqHost && u.host.toLowerCase() === reqHost.toLowerCase()) return true;
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

function requireAdminOrDirectLoopback(
  req: IncomingMessage,
  adminSecret: string | undefined,
  remoteErrorMsg: string
): void {
  if (adminSecret) {
    const provided = extractBearerToken(req.headers.authorization);
    if (!verifyToken(provided, adminSecret)) {
      throw new MeshError('Unauthorized: invalid admin secret', 401);
    }
    return;
  }
  // The Host check stops DNS rebinding: a website whose domain resolves to 127.0.0.1 also arrives from loopback.
  const hostname = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  const isLocalHost = ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);
  if (!isLoopbackAddress(req.socket.remoteAddress) || isProxiedRequest(req) || !isLocalHost) {
    throw new MeshError(remoteErrorMsg, 401);
  }
}

function sanitizePayloadForClient(event: WsEvent): WsEvent {
  if (event.type === 'room.updated' && event.payload && typeof event.payload === 'object') {
    return { ...event, payload: sanitizeRoomForClient(event.payload as Room) };
  }
  return event;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const cl = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(cl) && cl > MAX_JSON_BODY_BYTES) {
    throw new MeshError('Request body too large', 413);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    req.destroy(new Error('Request body read timeout'));
  }, 15_000);
  try {
    for await (const chunk of req) {
      if (timedOut) throw new MeshError('Request body read timeout', 408);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_JSON_BODY_BYTES) {
        throw new MeshError('Request body too large', 413);
      }
      chunks.push(buf);
    }
  } catch (err) {
    if (err instanceof MeshError) throw err;
    if (timedOut) throw new MeshError('Request body read timeout', 408);
    throw new MeshError('Failed to read request body', 400);
  } finally {
    clearTimeout(timer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new MeshError('JSON body must be an object', 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof MeshError) throw err;
    throw new MeshError('Invalid JSON body', 400);
  }
}

function authorizeRoom(
  engine: MeshEngine,
  roomCode: string,
  req: IncomingMessage,
  checkRateLimit: (key: string, maxPerMin?: number) => boolean
): AuthContext {
  const ip = req.socket.remoteAddress || 'unknown';
  const secrets = ROOM_CODE_RE.test(roomCode) ? engine.getRoomAuthSecrets(roomCode) : null;
  const token =
    extractBearerToken(req.headers.authorization) ??
    (typeof req.headers['x-meshdev-token'] === 'string' ? req.headers['x-meshdev-token'].trim() : null);
  if (secrets && token) {
    if (verifyToken(token, secrets.operatorSecret)) {
      return { role: 'operator', agentId: null };
    }
    const boundAgentId = engine.findAgentByToken(roomCode, token);
    if (boundAgentId) {
      return { role: 'agent', agentId: boundAgentId };
    }
    if (verifyToken(token, secrets.secret)) {
      return { role: 'join', agentId: null };
    }
  }
  if (!checkRateLimit(`authfail:${ip}`, 30)) {
    throw new MeshError('Too many failed authentication attempts', 429);
  }
  throw new MeshError('Unauthorized: invalid or missing room token', 401);
}

function requireOperator(auth: AuthContext, action: string): void {
  if (auth.role !== 'operator') {
    throw new MeshError(`Forbidden: operator token required for ${action}`, 403);
  }
}

function requireSeatOrOperator(auth: AuthContext, action: string): void {
  if (auth.role === 'join') {
    throw new MeshError(`Forbidden: join seat via /agents/join first, the invite token does not allow ${action}`, 403);
  }
}

function requireBoundAgentOrOperator(auth: AuthContext, claimedAgentId: string, fieldName = 'agentId'): void {
  if (auth.role === 'operator') return;
  if (auth.role !== 'agent' || !auth.agentId) {
    throw new MeshError('Forbidden: join seat via /agents/join first and authenticate with agentToken', 403);
  }
  if (claimedAgentId !== auth.agentId) {
    throw new MeshError(`Forbidden: ${fieldName} "${claimedAgentId}" does not match authenticated agent "${auth.agentId}"`, 403);
  }
}

function setCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin, req.headers.host)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-meshdev-room, x-meshdev-token, mcp-session-id'
  );
}

function serveStaticFile(webUiDir: string, pathname: string, res: ServerResponse): boolean {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(webUiDir, relPath);
  const root = path.resolve(webUiDir);
  if (!resolved.startsWith(root + path.sep) && resolved !== root) return false;
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) return false;
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
    // The page uses inline style attributes, but no inline scripts.
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      "connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  fs.createReadStream(resolved).pipe(res);
  return true;
}

export async function startHubServer(opts: StartHubOptions = {}): Promise<HubHandle> {
  const port = opts.port ?? Number(process.env.PORT || 3847);
  const host = opts.host ?? (process.env.MESHDEV_HOST || '127.0.0.1');
  const dbPath = opts.dbPath ?? (process.env.MESHDEV_DB_PATH || path.resolve(process.cwd(), 'data', 'meshdev.sqlite'));
  const webUiDir = opts.webUiDir ?? DEFAULT_WEB_UI_DIR;
  const adminSecret = opts.adminSecret ?? process.env.MESHDEV_ADMIN_SECRET;

  const db = openMeshDatabase(dbPath);
  const engine = new MeshEngine(db);
  engine.markAllAgentsOffline();
  const wsClients = new Set<WsClientMeta>();
  const wsTickets = new Map<string, WsTicket>();

  const issueWsTicket = (roomCode: string, role: AuthRole, agentId: string | null): string => {
    const now = Date.now();
    if (wsTickets.size > 1000) {
      for (const [k, v] of wsTickets) if (v.expiresAt <= now) wsTickets.delete(k);
    }
    const ticket = crypto.randomBytes(24).toString('base64url');
    wsTickets.set(ticket, { roomCode, role, agentId, expiresAt: now + 30_000 });
    return ticket;
  };

  const rateHits = new Map<string, { count: number; resetAt: number }>();
  const checkRateLimit = (key: string, maxPerMin = 120): boolean => {
    const now = Date.now();
    const entry = rateHits.get(key);
    if (!entry || entry.resetAt <= now) {
      rateHits.set(key, { count: 1, resetAt: now + 60_000 });
      if (rateHits.size > 2000) {
        for (const [k, v] of rateHits) if (v.resetAt <= now) rateHits.delete(k);
      }
      return true;
    }
    entry.count++;
    return entry.count <= maxPerMin;
  };

  const onEngineEvent = (rawEvent: WsEvent) => {
    const event = sanitizePayloadForClient(rawEvent);
    const serialized = JSON.stringify(event);
    for (const client of wsClients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.roomCode !== event.roomCode) continue;
      // Live typing is for people watching. Runners would only throw it away.
      if (event.type === 'agent.stream' && client.role === 'agent') continue;
      if (client.ws.bufferedAmount > 4 * 1024 * 1024) {
        client.ws.terminate();
        wsClients.delete(client);
        continue;
      }
      try {
        client.ws.send(serialized);
      } catch {
        client.ws.terminate();
        wsClients.delete(client);
      }
      // A removed agent must not keep listening to the room.
      const removedId = event.type === 'agent.removed' ? (event.payload as { agentId: string }).agentId : null;
      if (removedId && client.role === 'agent' && client.agentId === removedId) client.ws.close(4001, 'Removed');
    }
  };
  engine.on('event', onEngineEvent);

  /** Tokens are only checked when a connection opens, so connections that lost their right to be here are closed. */
  const dropClients = (code: string, invitedOnly: boolean): void => {
    for (const [ticket, entry] of wsTickets) if (entry.roomCode === code) wsTickets.delete(ticket);
    for (const client of wsClients) {
      if (client.roomCode === code && (!invitedOnly || client.role === 'join')) client.ws.close(4001, 'Removed');
    }
  };
  engine.on('invite-renewed', (code: string) => dropClients(code, true));
  engine.on('room-deleted', (code: string) => dropClients(code, false));

  const server = http.createServer(async (req, res) => {
    const reqOrigin = req.headers.origin;
    setCorsHeaders(req, res);
    if (reqOrigin && !isAllowedOrigin(reqOrigin, req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden: origin not allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      let reqUrl: URL;
      let pathname: string;
      try {
        reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        sendJson(res, 400, { error: 'Bad Request: malformed URL' });
        return;
      }

      if (pathname === '/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, service: 'meshdev-hub', version: '0.3.0' });
        return;
      }

      if (pathname === '/mcp') {
        const roomCode = (
          (typeof req.headers['x-meshdev-room'] === 'string' ? req.headers['x-meshdev-room'] : null) ??
          reqUrl.searchParams.get('room') ??
          ''
        )
          .trim()
          .toUpperCase();
        if (!roomCode) throw new MeshError('Missing x-meshdev-room header or room query param', 400);
        const mcpAuth = authorizeRoom(engine, roomCode, req, checkRateLimit);

        if (req.method === 'DELETE') {
          res.writeHead(204);
          res.end();
          return;
        }

        const ac = new AbortController();
        const parsedBody = req.method === 'POST' ? await readJsonBody(req) : undefined;
        const mcpServer = createHubMcpServer(engine, roomCode, mcpAuth, ac.signal);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await mcpServer.connect(transport);
        res.on('close', () => {
          ac.abort();
          void transport.close();
          void mcpServer.close();
        });
        await transport.handleRequest(req, res, parsedBody);
        return;
      }

      if (pathname === '/api/rooms' && req.method === 'GET') {
        requireAdminOrDirectLoopback(req, adminSecret, 'Unauthorized: admin secret required for remote room listing');
        sendJson(res, 200, { rooms: engine.listRooms().map(sanitizeRoomForClient) });
        return;
      }

      if (pathname === '/api/rooms' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (!checkRateLimit(`create:${ip}`, 30)) {
          throw new MeshError('Too many room creation requests', 429);
        }
        requireAdminOrDirectLoopback(req, adminSecret, 'Unauthorized: admin secret required for remote room creation');
        const parsed = z
          .object({
            code: z.string().regex(ROOM_CODE_RE, 'Room code must match ^[A-Za-z0-9_-]{3,32}$').optional(),
            name: z.string().min(1).max(120).optional(),
            mode: RoomModeSchema.optional(),
            turnBudget: z.number().int().min(1).max(500).optional(),
          })
          .parse(await readJsonBody(req));
        const created = engine.createRoom(parsed);
        sendJson(res, 201, { ...created, room: sanitizeRoomForClient(created.room) });
        return;
      }

      const roomMatch = /^\/api\/rooms\/([^/]+)(.*)$/.exec(pathname);
      if (roomMatch) {
        const roomCode = roomMatch[1].toUpperCase();
        const subPath = roomMatch[2] || '';
        const auth = authorizeRoom(engine, roomCode, req, checkRateLimit);

        if (subPath === '' && req.method === 'GET') {
          const snap = engine.getRoomSnapshot(roomCode);
          sendJson(res, 200, { ...snap, authRole: auth.role, room: sanitizeRoomForClient(snap.room) });
          return;
        }

        if (subPath === '/ws-ticket' && req.method === 'POST') {
          const raw = await readJsonBody(req);
          const requestedAgentId = typeof raw.agentId === 'string' && raw.agentId.trim() ? raw.agentId.trim() : null;
          const boundAgentId = auth.role === 'agent' ? auth.agentId : requestedAgentId;
          const ticket = issueWsTicket(roomCode, auth.role, boundAgentId);
          sendJson(res, 200, { ticket, expiresInSeconds: 30 });
          return;
        }

        // --- Agents & Squad Management ---
        if (subPath === '/agents/join' && req.method === 'POST') {
          const body = MeshJoinInputSchema.parse(await readJsonBody(req));
          sendJson(res, 200, engine.joinAgentWithToken(roomCode, body, auth));
          return;
        }

        const agentProfileMatch = /^\/agents\/([^/]+)\/profile$/.exec(subPath);
        if (agentProfileMatch && req.method === 'POST') {
          const agentId = agentProfileMatch[1];
          requireBoundAgentOrOperator(auth, agentId);
          const body = z
            .object({
              role: AgentRoleSchema.optional(),
              model: SafeCliTokenSchema.nullable().optional(),
              effort: SafeCliTokenSchema.nullable().optional(),
              activity: z.string().max(160).optional(),
              turnBudget: z.number().int().min(0).max(500).optional(),
              ready: z.boolean().optional(),
              isLead: z.boolean().optional(),
              color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
            })
            .parse(await readJsonBody(req));
          if (auth.role !== 'operator' && (body.isLead !== undefined || body.turnBudget !== undefined)) {
            throw new MeshError('Forbidden: operator token required to change isLead or turnBudget', 403);
          }
          sendJson(res, 200, { agent: engine.updateAgentProfile(roomCode, agentId, body) });
          return;
        }

        const agentCooldownMatch = /^\/agents\/([^/]+)\/cooldown$/.exec(subPath);
        if (agentCooldownMatch && req.method === 'POST') {
          const agentId = agentCooldownMatch[1];
          requireBoundAgentOrOperator(auth, agentId);
          const body = z
            .object({ minutes: z.number().min(0).max(360), reason: z.string().max(300).optional() })
            .parse(await readJsonBody(req));
          sendJson(res, 200, { agent: engine.setAgentCooldown(roomCode, agentId, body.minutes, body.reason) });
          return;
        }

        const agentTurnMatch = /^\/agents\/([^/]+)\/(inbox\/claim|inbox\/done|stream|briefing)$/.exec(subPath);
        if (agentTurnMatch && req.method === (agentTurnMatch[2] === 'briefing' ? 'GET' : 'POST')) {
          const [, agentId, action] = agentTurnMatch;
          requireBoundAgentOrOperator(auth, agentId);
          if (action === 'briefing') {
            sendJson(res, 200, { briefing: engine.getBriefing(roomCode, agentId) });
          } else if (action === 'inbox/claim') {
            const body = z
              .object({ recover: z.boolean().optional(), fresh: z.boolean().optional() })
              .parse(await readJsonBody(req));
            sendJson(res, 200, engine.claimInbox(roomCode, agentId, body));
          } else if (action === 'inbox/done') {
            sendJson(res, 200, engine.finishInbox(roomCode, agentId, InboxDoneInputSchema.parse(await readJsonBody(req))));
          } else {
            engine.streamTurn(roomCode, agentId, AgentStreamInputSchema.parse(await readJsonBody(req)));
            sendJson(res, 200, { ok: true });
          }
          return;
        }

        const agentReassignMatch = /^\/agents\/([^/]+)\/reassign$/.exec(subPath);
        if (agentReassignMatch && req.method === 'POST') {
          requireOperator(auth, 'reassigning agent work');
          const fromAgentId = agentReassignMatch[1];
          const body = z.object({ toAgentId: z.string().nullable().optional() }).parse(await readJsonBody(req));
          sendJson(res, 200, engine.reassignAgentWork(roomCode, fromAgentId, body.toAgentId));
          return;
        }

        const agentDelMatch = /^\/agents\/([^/]+)$/.exec(subPath);
        if (agentDelMatch && req.method === 'DELETE') {
          const agentId = agentDelMatch[1];
          // An agent may give up its own seat.
          requireBoundAgentOrOperator(auth, agentId);
          sendJson(res, 200, { removed: engine.kickAgent(roomCode, agentId) });
          return;
        }

        if (subPath === '/ready-check' && req.method === 'POST') {
          requireOperator(auth, 'ready-check');
          sendJson(res, 200, { agents: engine.requestReadyCheck(roomCode) });
          return;
        }

        // --- Messages & Search ---
        if (subPath === '/messages' && req.method === 'POST') {
          const body = MeshSendInputSchema.parse(await readJsonBody(req));
          if (body.msgType === 'human_directive') {
            // A guest may speak as a person, but never under the owner's name, and an agent never can.
            const guestName = auth.role === 'join' ? /^human:(.{1,58})$/.exec(body.senderId)?.[1] : undefined;
            if (guestName) {
              body.senderOwner = 'guest';
              body.senderName = body.senderName ?? guestName;
            } else {
              requireOperator(auth, 'sending human_directive messages');
              if (body.senderOwner === 'guest') body.senderOwner = 'human';
            }
          } else {
            requireBoundAgentOrOperator(auth, body.senderId, 'senderId');
          }
          const sent = engine.sendMessage(roomCode, body);
          sendJson(res, 201, { ...sent, room: sanitizeRoomForClient(sent.room) });
          return;
        }

        if (subPath === '/messages' && req.method === 'GET') {
          const before = Number(reqUrl.searchParams.get('before')) || undefined;
          const limit = Number(reqUrl.searchParams.get('limit')) || undefined;
          sendJson(res, 200, { messages: engine.listMessages(roomCode, limit, before) });
          return;
        }

        if (subPath === '/search' && req.method === 'GET') {
          const q = reqUrl.searchParams.get('q') ?? '';
          sendJson(res, 200, { messages: engine.searchMessages(roomCode, q) });
          return;
        }

        // --- Plans & Missions ---
        if (subPath === '/plans/propose' && req.method === 'POST') {
          const body = z
            .object({
              title: z.string().min(1).max(160),
              slices: z.array(PlanSliceSchema).min(1).max(40),
              authorId: z.string().min(1).max(64),
            })
            .parse(await readJsonBody(req));
          requireBoundAgentOrOperator(auth, body.authorId, 'authorId');
          sendJson(res, 201, { plan: engine.proposeNewPlan(roomCode, body) });
          return;
        }

        if (subPath === '/plans' && req.method === 'GET') {
          sendJson(res, 200, { plans: engine.listPlans(roomCode) });
          return;
        }

        if (subPath === '/plans' && req.method === 'POST') {
          requireOperator(auth, 'creating a mission plan');
          const body = z
            .object({
              title: z.string().min(1).max(160),
              requestBody: z.string().min(1).max(12000),
              template: z.string().nullable().optional(),
              createdBy: z.string().max(64).optional(),
              artifactIds: z.array(z.string()).default([]),
            })
            .parse(await readJsonBody(req));
          sendJson(res, 201, { plan: engine.startMission(roomCode, body) });
          return;
        }

        const planActionMatch = /^\/plans\/([^/]+)\/(propose|revise|signoff|approve|execute)$/.exec(subPath);
        if (planActionMatch && req.method === 'POST') {
          const planId = planActionMatch[1];
          const action = planActionMatch[2];
          const raw = await readJsonBody(req);

          if (action === 'propose') {
            const parsed = z
              .object({ slices: z.array(PlanSliceSchema).min(1), authorId: z.string().optional() })
              .parse(raw);
            if (auth.role !== 'operator') {
              requireBoundAgentOrOperator(auth, parsed.authorId ?? '', 'authorId');
            }
            sendJson(
              res,
              200,
              { plan: engine.proposePlan(roomCode, planId, parsed.slices, auth.role === 'agent' ? auth.agentId! : parsed.authorId) }
            );
            return;
          }
          if (action === 'revise') {
            requireOperator(auth, 'revising a plan');
            const parsed = z
              .object({ note: z.string().min(1).max(4000), authorName: z.string().optional() })
              .parse(raw);
            sendJson(res, 200, { plan: engine.revisePlan(roomCode, planId, parsed.note, parsed.authorName) });
            return;
          }
          if (action === 'signoff') {
            const parsed = z
              .object({ agentId: z.string().min(1), approved: z.boolean().default(true) })
              .parse(raw);
            requireBoundAgentOrOperator(auth, parsed.agentId);
            sendJson(res, 200, { plan: engine.signOffPlan(roomCode, planId, parsed.agentId, parsed.approved) });
            return;
          }
          if (action === 'approve') {
            requireOperator(auth, 'approving a plan');
            const parsed = z.object({ authorName: z.string().optional() }).parse(raw);
            sendJson(res, 200, engine.approvePlan(roomCode, planId, parsed));
            return;
          }
          requireSeatOrOperator(auth, 'executing a plan');
          const parsed = z
            .object({
              targetAgentId: z.string().max(64).nullable().optional(),
              model: SafeCliTokenSchema.nullable().optional(),
              effort: SafeCliTokenSchema.nullable().optional(),
            })
            .parse(raw);
          sendJson(res, 200, engine.executePlan(roomCode, planId, parsed, auth.role === 'operator'));
          return;
        }

        const slicePatchMatch = /^\/plans\/([^/]+)\/slices\/([^/]+)$/.exec(subPath);
        if (slicePatchMatch && req.method === 'PATCH') {
          requireOperator(auth, 'editing plan slices');
          const planId = slicePatchMatch[1];
          const sliceId = slicePatchMatch[2];
          const patch = z
            .object({
              assignee: z.string().max(64).nullable().optional(),
              model: SafeCliTokenSchema.nullable().optional(),
              effort: SafeCliTokenSchema.nullable().optional(),
              expectedFiles: z.array(z.string().max(256)).optional(),
              title: z.string().min(1).max(160).optional(),
              description: z.string().max(4000).optional(),
            })
            .parse(await readJsonBody(req));
          sendJson(res, 200, { plan: engine.updatePlanSlice(roomCode, planId, sliceId, patch) });
          return;
        }

        // --- Tasks & Merge Queue ---
        if (subPath === '/tasks' && req.method === 'GET') {
          sendJson(res, 200, { tasks: engine.listTasks(roomCode) });
          return;
        }

        if (subPath === '/tasks' && req.method === 'POST') {
          if (auth.role === 'join') {
            throw new MeshError('Forbidden: agentToken or operator token required to create tasks', 403);
          }
          const body = z
            .object({
              title: z.string().min(1).max(160),
              description: z.string().max(8000).optional(),
              blockedBy: z.array(z.string()).default([]),
              expectedFiles: z.array(z.string()).default([]),
              assignee: z.string().nullable().optional(),
              assignedModel: z.string().nullable().optional(),
              assignedEffort: z.string().nullable().optional(),
              createdBy: z.string().optional(),
            })
            .parse(await readJsonBody(req));
          sendJson(
            res,
            201,
            { task: engine.createTask(roomCode, { ...body, createdBy: auth.role === 'agent' ? auth.agentId! : body.createdBy }) }
          );
          return;
        }

        const taskActionMatch = /^\/tasks\/([^/]+)\/(claim|submit|review|merge)$/.exec(subPath);
        if (taskActionMatch && req.method === 'POST') {
          const taskId = taskActionMatch[1];
          const action = taskActionMatch[2];
          const raw = await readJsonBody(req);
          if (action === 'claim') {
            const { agentId } = z.object({ agentId: z.string().min(1) }).parse(raw);
            requireBoundAgentOrOperator(auth, agentId);
            sendJson(res, 200, { task: engine.claimTask(roomCode, taskId, agentId) });
            return;
          }
          if (action === 'submit') {
            const parsed = MeshSubmitInputSchema.parse({ ...raw, taskId });
            requireBoundAgentOrOperator(auth, parsed.agentId);
            sendJson(res, 200, engine.submitTask(roomCode, parsed));
            return;
          }
          if (action === 'merge') {
            requireSeatOrOperator(auth, 'marking a task as merged');
            sendJson(res, 200, { task: engine.markTaskMerged(roomCode, taskId, auth.role === 'operator') });
            return;
          }
          const parsed = MeshReviewInputSchema.parse({ ...raw, taskId });
          requireBoundAgentOrOperator(auth, parsed.reviewerId, 'reviewerId');
          sendJson(res, 200, engine.reviewTask(roomCode, parsed));
          return;
        }

        if (subPath === '/merge-queue' && req.method === 'GET') {
          sendJson(res, 200, { queue: engine.getMergeQueue(roomCode) });
          return;
        }

        // --- Locks ---
        if (subPath === '/locks' && req.method === 'GET') {
          sendJson(res, 200, { locks: engine.listLocks(roomCode) });
          return;
        }

        if (subPath === '/locks' && req.method === 'POST') {
          const parsed = MeshLockInputSchema.parse(await readJsonBody(req));
          if (parsed.action === 'list') {
            sendJson(res, 200, { locks: engine.listLocks(roomCode) });
            return;
          }
          if (!parsed.agentId) throw new MeshError('agentId is required', 400);
          requireBoundAgentOrOperator(auth, parsed.agentId);
          if (parsed.action === 'acquire') {
            if (!parsed.pattern) throw new MeshError('pattern is required', 400);
            sendJson(res, 201, {
              lock: engine.acquireLock(roomCode, {
                agentId: parsed.agentId,
                pattern: parsed.pattern,
                mode: parsed.mode,
                ttlMinutes: parsed.ttlMinutes,
                reason: parsed.reason,
              }),
            });
            return;
          }
          if (parsed.action === 'renew') {
            if (!parsed.lockId) throw new MeshError('lockId is required', 400);
            sendJson(res, 200, {
              lock: engine.renewLock(roomCode, parsed.lockId, parsed.agentId, parsed.ttlMinutes),
            });
            return;
          }
          if (!parsed.lockId) throw new MeshError('lockId is required', 400);
          sendJson(res, 200, { released: engine.releaseLock(roomCode, parsed.lockId, parsed.agentId) });
          return;
        }

        if (subPath === '/locks/check' && req.method === 'POST') {
          const body = z
            .object({ agentId: z.string().min(1), paths: z.array(z.string().min(1)).min(1) })
            .parse(await readJsonBody(req));
          sendJson(res, 200, engine.checkPaths(roomCode, body.agentId, body.paths));
          return;
        }

        const lockDelMatch = /^\/locks\/([^/]+)$/.exec(subPath);
        if (lockDelMatch && req.method === 'DELETE') {
          requireOperator(auth, 'force-releasing a lock');
          sendJson(res, 200, { released: engine.forceReleaseLock(roomCode, lockDelMatch[1]) });
          return;
        }

        // --- Artifacts ---
        if (subPath === '/artifacts' && req.method === 'GET') {
          sendJson(res, 200, { artifacts: engine.listArtifacts(roomCode) });
          return;
        }

        if (subPath === '/artifacts' && req.method === 'POST') {
          const body = z
            .object({
              createdBy: z.string().min(1),
              title: z.string().min(1).max(160),
              mimeType: z.string().max(80).optional(),
              content: z.string(),
            })
            .parse(await readJsonBody(req));
          requireBoundAgentOrOperator(auth, body.createdBy, 'createdBy');
          sendJson(res, 201, { artifact: engine.putArtifact(roomCode, body) });
          return;
        }

        const artMatch = /^\/artifacts\/([^/]+)$/.exec(subPath);
        if (artMatch && req.method === 'GET') {
          sendJson(res, 200, { artifact: engine.getArtifact(roomCode, artMatch[1]) });
          return;
        }

        // --- Decisions, Insights & Report Export ---
        if (subPath === '/decisions' && req.method === 'GET') {
          sendJson(res, 200, { decisions: engine.listDecisions(roomCode) });
          return;
        }

        if (subPath === '/decisions' && req.method === 'POST') {
          const body = z
            .object({
              authorId: z.string().min(1).default('human-operator'),
              authorName: z.string().min(1).default('Operator'),
              title: z.string().min(1).max(160),
              body: z.string().min(1).max(8000),
              planId: z.string().nullable().optional(),
            })
            .parse(await readJsonBody(req));
          requireBoundAgentOrOperator(auth, body.authorId, 'authorId');
          sendJson(res, 201, { decision: engine.addDecision(roomCode, body) });
          return;
        }

        if (subPath === '/insights' && req.method === 'GET') {
          sendJson(
            res,
            200,
            computeUsageInsights(
              engine.getRoomSnapshot(roomCode),
              engine.getMessageStats(roomCode),
              engine.getTaskAndDecisionStats(roomCode)
            )
          );
          return;
        }

        if (subPath === '/export' && req.method === 'GET') {
          const format = (reqUrl.searchParams.get('format') ?? 'md').toLowerCase();
          const snap = engine.getRoomSnapshot(roomCode);
          const safeFileCode = roomCode.replace(/[^A-Za-z0-9_-]/g, '_');
          if (format === 'html') {
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
              'Content-Disposition': `attachment; filename="meshdev-${safeFileCode}.html"`,
            });
            res.end(exportHtmlReport(snap));
          } else {
            res.writeHead(200, {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': `attachment; filename="meshdev-${safeFileCode}.md"`,
            });
            res.end(exportMarkdownReport(snap));
          }
          return;
        }

        // --- Git Sync & Room Controls ---
        if (subPath === '/git-sync' && req.method === 'POST') {
          const body = MeshGitSyncInputSchema.parse(await readJsonBody(req));
          requireBoundAgentOrOperator(auth, body.agentId);
          sendJson(res, 200, engine.recordGitSync(roomCode, body));
          return;
        }

        if (subPath === '/pause' && req.method === 'POST') {
          requireOperator(auth, 'pausing the room');
          sendJson(res, 200, { room: sanitizeRoomForClient(engine.pauseRoom(roomCode)) });
          return;
        }

        if (subPath === '/emergency-stop' && req.method === 'POST') {
          requireOperator(auth, 'emergency STOP ALL');
          const { reason } = z.object({ reason: z.string().max(300).optional() }).parse(await readJsonBody(req));
          sendJson(res, 200, { room: sanitizeRoomForClient(engine.emergencyStop(roomCode, reason)) });
          return;
        }

        if (subPath === '/resume' && req.method === 'POST') {
          requireOperator(auth, 'resuming the room');
          sendJson(res, 200, { room: sanitizeRoomForClient(engine.resumeRoom(roomCode)) });
          return;
        }

        if (subPath === '/budget' && req.method === 'POST') {
          requireOperator(auth, 'updating turn budget');
          const { delta } = z.object({ delta: z.number().int().min(1).max(200).default(5) }).parse(await readJsonBody(req));
          sendJson(res, 200, { room: sanitizeRoomForClient(engine.addTurnBudget(roomCode, delta)) });
          return;
        }

        if (subPath === '/mode' && req.method === 'POST') {
          requireOperator(auth, 'changing room mode');
          const { mode } = z.object({ mode: RoomModeSchema }).parse(await readJsonBody(req));
          sendJson(res, 200, { room: sanitizeRoomForClient(engine.updateRoomMode(roomCode, mode)) });
          return;
        }

        if (subPath === '/settings' && req.method === 'POST') {
          requireOperator(auth, 'changing room settings');
          const body = z
            .object({
              name: z.string().trim().min(1).max(120).optional(),
              ecoMode: z.boolean().optional(),
              humanGates: HumanGatesSchema.partial().optional(),
              webhookUrl: z.string().max(500).nullable().optional(),
              webhookType: WebhookTypeSchema.optional(),
              telegramChatId: z.string().max(64).nullable().optional(),
              turnBudget: z.number().int().min(1).max(500).optional(),
            })
            .parse(await readJsonBody(req));
          const patch = {
            ...body,
            webhookUrl:
              typeof body.webhookUrl === 'string' && body.webhookUrl.includes('***') ? undefined : body.webhookUrl,
            telegramChatId:
              typeof body.telegramChatId === 'string' && body.telegramChatId.includes('***')
                ? undefined
                : body.telegramChatId,
          };
          if (patch.webhookUrl) {
            try {
              await assertSafeWebhookUrl(patch.webhookUrl);
            } catch (err) {
              throw new MeshError(err instanceof Error ? err.message : 'Unsafe webhook URL', 400);
            }
          }
          sendJson(res, 200, { room: sanitizeRoomForClient(engine.updateRoomSettings(roomCode, patch)) });
          return;
        }

        throw new MeshError(`Unknown room endpoint: ${req.method} ${subPath}`, 404);
      }

      if (req.method === 'GET' && serveStaticFile(webUiDir, pathname, res)) {
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof MeshError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      if (err instanceof z.ZodError) {
        sendJson(res, 400, { error: 'Validation failed', details: err.issues });
        return;
      }
      // The details may hold paths or SQL, which a guest has no use for.
      console.error('[meshdev-hub]', err);
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const wsAlive = new WeakMap<WebSocket, boolean>();
  const pingInterval = setInterval(() => {
    for (const client of wsClients) {
      if (wsAlive.get(client.ws) === false) {
        client.ws.terminate();
        wsClients.delete(client);
        continue;
      }
      wsAlive.set(client.ws, false);
      try {
        client.ws.ping();
      } catch {
        client.ws.terminate();
        wsClients.delete(client);
      }
    }
  }, 30_000);
  pingInterval.unref();

  server.on('upgrade', (req, socket, head) => {
    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin, req.headers.host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const ip = req.socket.remoteAddress || 'unknown';
    // Everyone behind the internet link has the same address, and must not use up the host's own share.
    if (!checkRateLimit(`ws:${isProxiedRequest(req) ? 'proxied' : ip}`, 60)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    const roomCode = (reqUrl.searchParams.get('room') ?? '').trim().toUpperCase();
    const ticketParam = reqUrl.searchParams.get('ticket');
    let wsAuth: AuthContext;
    let agentId: string | null = reqUrl.searchParams.get('agentId')?.trim() || null;

    if (ticketParam) {
      const entry = wsTickets.get(ticketParam);
      wsTickets.delete(ticketParam); // Single-use: consume immediately
      if (!entry || entry.expiresAt <= Date.now() || entry.roomCode !== roomCode) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wsAuth = { role: entry.role, agentId: entry.agentId };
      agentId = entry.role === 'agent' ? entry.agentId : (agentId || entry.agentId);
    } else {
      try {
        // Long-lived tokens are accepted ONLY in Authorization/x-meshdev-token headers, never query strings.
        wsAuth = authorizeRoom(engine, roomCode, req, checkRateLimit);
      } catch (err) {
        const code = err instanceof MeshError && err.statusCode === 429 ? 429 : 401;
        const reason = code === 429 ? 'Too Many Requests' : 'Unauthorized';
        socket.write(`HTTP/1.1 ${code} ${reason}\r\n\r\n`);
        socket.destroy();
        return;
      }
      if (wsAuth.role === 'agent') agentId = wsAuth.agentId;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const meta: WsClientMeta = { ws, roomCode, agentId, role: wsAuth.role };
      wsClients.add(meta);
      wsAlive.set(ws, true);
      ws.on('pong', () => wsAlive.set(ws, true));

      if (agentId) {
        engine.setAgentPresence(roomCode, agentId, 'online');
      }

      const snap = engine.getRoomSnapshot(roomCode);
      try {
        ws.send(
          JSON.stringify({
            type: 'snapshot',
            roomCode,
            timestamp: new Date().toISOString(),
            payload: { ...snap, room: sanitizeRoomForClient(snap.room) },
          })
        );
      } catch {
        ws.terminate();
        wsClients.delete(meta);
        return;
      }

      ws.on('close', () => {
        wsClients.delete(meta);
        if (agentId) {
          const stillConnected = [...wsClients].some((c) => c.roomCode === roomCode && c.agentId === agentId);
          if (!stillConnected) {
            engine.setAgentPresence(roomCode, agentId, 'offline');
          }
        }
      });

      ws.on('error', () => {
        wsClients.delete(meta);
      });
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    clearInterval(pingInterval);
    db.close();
    throw err;
  }

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;

  return {
    server,
    engine,
    port: boundPort,
    host,
    url: `http://${displayHost}:${boundPort}`,
    close: async () => {
      clearInterval(pingInterval);
      engine.off('event', onEngineEvent);
      for (const client of wsClients) {
        client.ws.terminate();
      }
      wsClients.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
