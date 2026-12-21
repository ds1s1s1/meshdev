import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebSocket, WebSocketServer } from 'ws';
import {
  AgentRoleSchema,
  HumanGatesSchema,
  MeshGitSyncInputSchema,
  MeshJoinInputSchema,
  MeshLockInputSchema,
  MeshReviewInputSchema,
  MeshSendInputSchema,
  MeshSubmitInputSchema,
  PlanSliceSchema,
  RoomModeSchema,
  WebhookTypeSchema,
  type WsEvent,
} from '@meshdev/protocol';
import { z } from 'zod';
import { extractBearerToken, verifyToken } from './auth.js';
import { openMeshDatabase } from './db.js';
import { MeshEngine, MeshError } from './engine.js';
import { createHubMcpServer } from './mcp.js';
import { computeUsageInsights, exportHtmlReport, exportMarkdownReport } from './reports.js';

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

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new MeshError('Request body too large', 413);
    }
    chunks.push(buf);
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
  url: URL
): void {
  const secret = engine.getRoomSecret(roomCode);
  if (!secret) throw new MeshError(`Room "${roomCode}" not found`, 404);
  const token =
    extractBearerToken(req.headers.authorization) ??
    (typeof req.headers['x-meshdev-token'] === 'string' ? req.headers['x-meshdev-token'].trim() : null) ??
    url.searchParams.get('token');
  if (!verifyToken(token, secret)) {
    throw new MeshError('Unauthorized: invalid or missing room token', 401);
  }
}

function setCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin) {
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
  const wsClients = new Set<WsClientMeta>();

  const onEngineEvent = (event: WsEvent) => {
    const serialized = JSON.stringify(event);
    for (const client of wsClients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.roomCode !== event.roomCode) continue;
      client.ws.send(serialized);
    }
  };
  engine.on('event', onEngineEvent);

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    try {
      if (pathname === '/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, service: 'meshdev-hub', version: '0.2.0' });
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
        authorizeRoom(engine, roomCode, req, reqUrl);

        if (req.method === 'DELETE') {
          res.writeHead(204);
          res.end();
          return;
        }

        const parsedBody = req.method === 'POST' ? await readJsonBody(req) : undefined;
        const mcpServer = createHubMcpServer(engine, roomCode);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await mcpServer.connect(transport);
        res.on('close', () => {
          void transport.close();
          void mcpServer.close();
        });
        await transport.handleRequest(req, res, parsedBody);
        return;
      }

      if (pathname === '/api/rooms' && req.method === 'GET') {
        if (adminSecret) {
          const provided = extractBearerToken(req.headers.authorization);
          if (!verifyToken(provided, adminSecret)) throw new MeshError('Unauthorized', 401);
        }
        sendJson(res, 200, { rooms: engine.listRooms() });
        return;
      }

      if (pathname === '/api/rooms' && req.method === 'POST') {
        if (adminSecret) {
          const provided = extractBearerToken(req.headers.authorization);
          if (!verifyToken(provided, adminSecret)) {
            throw new MeshError('Unauthorized: invalid admin secret', 401);
          }
        }
        const parsed = z
          .object({
            code: z.string().min(3).max(32).optional(),
            name: z.string().min(1).max(120).optional(),
            mode: RoomModeSchema.optional(),
            turnBudget: z.number().int().min(1).max(500).optional(),
          })
          .parse(await readJsonBody(req));
        sendJson(res, 201, engine.createRoom(parsed));
        return;
      }

      const roomMatch = /^\/api\/rooms\/([^/]+)(.*)$/.exec(pathname);
      if (roomMatch) {
        const roomCode = roomMatch[1].toUpperCase();
        const subPath = roomMatch[2] || '';
        authorizeRoom(engine, roomCode, req, reqUrl);

        if (subPath === '' && req.method === 'GET') {
          sendJson(res, 200, engine.getRoomSnapshot(roomCode));
          return;
        }

        // --- Agents & Squad Management ---
        if (subPath === '/agents/join' && req.method === 'POST') {
          const body = MeshJoinInputSchema.parse(await readJsonBody(req));
          sendJson(res, 200, { agent: engine.joinAgent(roomCode, body) });
          return;
        }

        const agentProfileMatch = /^\/agents\/([^/]+)\/profile$/.exec(subPath);
        if (agentProfileMatch && req.method === 'POST') {
          const agentId = decodeURIComponent(agentProfileMatch[1]);
          const body = z
            .object({
              role: AgentRoleSchema.optional(),
              model: z.string().max(64).nullable().optional(),
              effort: z.string().max(24).nullable().optional(),
              activity: z.string().max(160).optional(),
              turnBudget: z.number().int().min(0).max(500).optional(),
              ready: z.boolean().optional(),
              isLead: z.boolean().optional(),
              color: z.string().max(16).optional(),
            })
            .parse(await readJsonBody(req));
          sendJson(res, 200, { agent: engine.updateAgentProfile(roomCode, agentId, body) });
          return;
        }

        const agentCooldownMatch = /^\/agents\/([^/]+)\/cooldown$/.exec(subPath);
        if (agentCooldownMatch && req.method === 'POST') {
          const agentId = decodeURIComponent(agentCooldownMatch[1]);
          const body = z
            .object({ minutes: z.number().min(0).max(360), reason: z.string().max(300).optional() })
            .parse(await readJsonBody(req));
          sendJson(res, 200, { agent: engine.setAgentCooldown(roomCode, agentId, body.minutes, body.reason) });
          return;
        }

        const agentReassignMatch = /^\/agents\/([^/]+)\/reassign$/.exec(subPath);
        if (agentReassignMatch && req.method === 'POST') {
          const fromAgentId = decodeURIComponent(agentReassignMatch[1]);
          const body = z.object({ toAgentId: z.string().nullable().optional() }).parse(await readJsonBody(req));
          sendJson(res, 200, engine.reassignAgentWork(roomCode, fromAgentId, body.toAgentId));
          return;
        }

        const agentDelMatch = /^\/agents\/([^/]+)$/.exec(subPath);
        if (agentDelMatch && req.method === 'DELETE') {
          const agentId = decodeURIComponent(agentDelMatch[1]);
          sendJson(res, 200, { removed: engine.kickAgent(roomCode, agentId) });
          return;
        }

        if (subPath === '/ready-check' && req.method === 'POST') {
          sendJson(res, 200, { agents: engine.requestReadyCheck(roomCode) });
          return;
        }

        // --- Messages & Search ---
        if (subPath === '/messages' && req.method === 'POST') {
          const body = MeshSendInputSchema.parse(await readJsonBody(req));
          sendJson(res, 201, engine.sendMessage(roomCode, body));
          return;
        }

        if (subPath === '/search' && req.method === 'GET') {
          const q = reqUrl.searchParams.get('q') ?? '';
          sendJson(res, 200, { messages: engine.searchMessages(roomCode, q) });
          return;
        }

        // --- Plans & Missions ---
        if (subPath === '/plans' && req.method === 'GET') {
          sendJson(res, 200, { plans: engine.listPlans(roomCode) });
          return;
        }

        if (subPath === '/plans' && req.method === 'POST') {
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
          const planId = decodeURIComponent(planActionMatch[1]);
          const action = planActionMatch[2];
          const raw = await readJsonBody(req);

          if (action === 'propose') {
            const parsed = z
              .object({ slices: z.array(PlanSliceSchema).min(1), authorId: z.string().optional() })
              .parse(raw);
            sendJson(res, 200, { plan: engine.proposePlan(roomCode, planId, parsed.slices, parsed.authorId) });
            return;
          }
          if (action === 'revise') {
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
            sendJson(res, 200, { plan: engine.signOffPlan(roomCode, planId, parsed.agentId, parsed.approved) });
            return;
          }
          if (action === 'approve') {
            const parsed = z.object({ authorName: z.string().optional() }).parse(raw);
            sendJson(res, 200, engine.approvePlan(roomCode, planId, parsed));
            return;
          }
          const parsed = z
            .object({
              targetAgentId: z.string().nullable().optional(),
              model: z.string().nullable().optional(),
              effort: z.string().nullable().optional(),
            })
            .parse(raw);
          sendJson(res, 200, engine.executePlan(roomCode, planId, parsed));
          return;
        }

        const slicePatchMatch = /^\/plans\/([^/]+)\/slices\/([^/]+)$/.exec(subPath);
        if (slicePatchMatch && req.method === 'PATCH') {
          const planId = decodeURIComponent(slicePatchMatch[1]);
          const sliceId = decodeURIComponent(slicePatchMatch[2]);
          const patch = z
            .object({
              assignee: z.string().max(64).nullable().optional(),
              model: z.string().max(64).nullable().optional(),
              effort: z.string().max(24).nullable().optional(),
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
          sendJson(res, 201, { task: engine.createTask(roomCode, body) });
          return;
        }

        const taskActionMatch = /^\/tasks\/([^/]+)\/(claim|submit|review|merge)$/.exec(subPath);
        if (taskActionMatch && req.method === 'POST') {
          const taskId = taskActionMatch[1];
          const action = taskActionMatch[2];
          const raw = await readJsonBody(req);
          if (action === 'claim') {
            const { agentId } = z.object({ agentId: z.string().min(1) }).parse(raw);
            sendJson(res, 200, { task: engine.claimTask(roomCode, taskId, agentId) });
            return;
          }
          if (action === 'submit') {
            sendJson(res, 200, engine.submitTask(roomCode, MeshSubmitInputSchema.parse({ ...raw, taskId })));
            return;
          }
          if (action === 'merge') {
            sendJson(res, 200, { task: engine.markTaskMerged(roomCode, taskId) });
            return;
          }
          sendJson(res, 200, engine.reviewTask(roomCode, MeshReviewInputSchema.parse({ ...raw, taskId })));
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
          sendJson(res, 201, { decision: engine.addDecision(roomCode, body) });
          return;
        }

        if (subPath === '/insights' && req.method === 'GET') {
          sendJson(res, 200, computeUsageInsights(engine.getRoomSnapshot(roomCode)));
          return;
        }

        if (subPath === '/export' && req.method === 'GET') {
          const format = (reqUrl.searchParams.get('format') ?? 'md').toLowerCase();
          const snap = engine.getRoomSnapshot(roomCode);
          if (format === 'html') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(exportHtmlReport(snap));
          } else {
            res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
            res.end(exportMarkdownReport(snap));
          }
          return;
        }

        // --- Git Sync & Room Controls ---
        if (subPath === '/git-sync' && req.method === 'POST') {
          const body = MeshGitSyncInputSchema.parse(await readJsonBody(req));
          sendJson(res, 200, engine.recordGitSync(roomCode, body));
          return;
        }

        if (subPath === '/pause' && req.method === 'POST') {
          sendJson(res, 200, { room: engine.pauseRoom(roomCode) });
          return;
        }

        if (subPath === '/emergency-stop' && req.method === 'POST') {
          const { reason } = z.object({ reason: z.string().max(300).optional() }).parse(await readJsonBody(req));
          sendJson(res, 200, { room: engine.emergencyStop(roomCode, reason) });
          return;
        }

        if (subPath === '/resume' && req.method === 'POST') {
          sendJson(res, 200, { room: engine.resumeRoom(roomCode) });
          return;
        }

        if (subPath === '/budget' && req.method === 'POST') {
          const { delta } = z.object({ delta: z.number().int().min(1).max(200).default(5) }).parse(await readJsonBody(req));
          sendJson(res, 200, { room: engine.addTurnBudget(roomCode, delta) });
          return;
        }

        if (subPath === '/mode' && req.method === 'POST') {
          const { mode } = z.object({ mode: RoomModeSchema }).parse(await readJsonBody(req));
          sendJson(res, 200, { room: engine.updateRoomMode(roomCode, mode) });
          return;
        }

        if (subPath === '/settings' && req.method === 'POST') {
          const body = z
            .object({
              ecoMode: z.boolean().optional(),
              humanGates: HumanGatesSchema.partial().optional(),
              webhookUrl: z.string().max(500).nullable().optional(),
              webhookType: WebhookTypeSchema.optional(),
              telegramChatId: z.string().max(64).nullable().optional(),
            })
            .parse(await readJsonBody(req));
          sendJson(res, 200, { room: engine.updateRoomSettings(roomCode, body) });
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
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const roomCode = (reqUrl.searchParams.get('room') ?? '').trim().toUpperCase();
    try {
      authorizeRoom(engine, roomCode, req, reqUrl);
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const agentId = reqUrl.searchParams.get('agentId')?.trim() || null;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const meta: WsClientMeta = { ws, roomCode, agentId };
      wsClients.add(meta);

      if (agentId) {
        engine.setAgentPresence(roomCode, agentId, 'online');
      }

      ws.send(
        JSON.stringify({
          type: 'snapshot',
          roomCode,
          timestamp: new Date().toISOString(),
          payload: engine.getRoomSnapshot(roomCode),
        })
      );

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

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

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
      engine.off('event', onEngineEvent);
      for (const client of wsClients) {
        client.ws.terminate();
      }
      wsClients.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
