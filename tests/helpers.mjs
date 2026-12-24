import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHubServer } from '../packages/hub/dist/server.js';

/** Starts a hub on a free local port with its own database, plus small helpers to talk to it. */
export async function startTestHub(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev-test-'));
  const hub = await startHubServer({ port: 0, host: '127.0.0.1', dbPath: path.join(dir, 'hub.sqlite'), ...options });

  const api = async (urlPath, { method = 'GET', token, body, headers = {} } = {}) => {
    const res = await fetch(`${hub.url}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, headers: res.headers, json, text };
  };

  const createRoom = async (body = {}) => {
    const { status, json } = await api('/api/rooms', { method: 'POST', body: { name: 'Test room', ...body } });
    if (status !== 201) throw new Error(`Room was not created: ${status}`);
    const code = json.room.code;
    const base = `/api/rooms/${code}`;
    const operator = json.operatorSecret;
    return {
      code,
      base,
      secret: json.secret,
      operator,
      join: async (agentId, extra = {}) => {
        const res = await api(`${base}/agents/join`, {
          method: 'POST',
          token: json.secret,
          body: { agentId, name: agentId, runtime: 'claude-code', owner: 'tester', role: 'backend', capabilities: [], ...extra },
        });
        if (res.status !== 200) throw new Error(`Join failed: ${res.status} ${res.text}`);
        return res.json.agentToken;
      },
      get: (suffix = '', token = operator) => api(base + suffix, { token }),
      kick: (agentId) => api(`${base}/agents/${agentId}`, { method: 'DELETE', token: operator }),
      post: (suffix, body = {}, token = operator) => api(base + suffix, { method: 'POST', token, body }),
    };
  };

  return {
    hub,
    dir,
    api,
    createRoom,
    close: async () => {
      await hub.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

export async function waitFor(check, label, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
