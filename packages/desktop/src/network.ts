import { spawn } from 'node:child_process';
import type http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { say, UserError } from './messages.js';
import type { Command } from './tools.js';

function listen(server: net.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

/** The preferred port, or any free one when another program holds it. */
export async function pickPort(preferred: number): Promise<number> {
  for (const port of [preferred, 0]) {
    const probe = net.createServer();
    try {
      await listen(probe, port, '127.0.0.1');
      return (probe.address() as net.AddressInfo).port;
    } catch (err) {
      if (port === 0) throw err;
    } finally {
      await new Promise((resolve) => probe.close(resolve));
    }
  }
  throw new Error('unreachable');
}

function isTailscale(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

/** Addresses other PCs may use to reach this one, best guess first. */
export function addresses(): { ip: string; reach: 'tailscale' | 'lan' }[] {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? [])
      .filter((e) => e.family === 'IPv4' && !e.internal && !e.address.startsWith('169.254.'))
      .map((e) => ({ name, ip: e.address, reach: isTailscale(e.address) ? ('tailscale' as const) : ('lan' as const) }))
  );
  return all
    .filter((a) => a.reach === 'tailscale' || !/vethernet|wsl|hyper-v|docker|virtualbox|vmware|vpn|warp/i.test(a.name))
    .sort((a, b) => Number(b.reach === 'tailscale') - Number(a.reach === 'tailscale'))
    .map(({ ip, reach }) => ({ ip, reach }));
}

/**
 * Lets other PCs reach the hub at this address without restarting it.
 * The hub gets the real connection, so it still sees who is remote.
 */
export async function openDoor(hub: http.Server, port: number, ip: string): Promise<net.Server> {
  const door = net.createServer((socket) => hub.emit('connection', socket));
  await listen(door, port, ip);
  door.on('error', () => undefined);
  return door;
}

export interface Tunnel {
  url: string;
  stop(): void;
}

/** Resolves when friends can use the address. `onStopped` runs only if it ends by itself later. */
export function openTunnel(cloudflared: Command, port: number, onStopped: () => void): { ready: Promise<Tunnel>; stop(): void } {
  const child = spawn(cloudflared.file, [...cloudflared.args, 'tunnel', '--url', `http://127.0.0.1:${port}`], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stopped = false;
  const stop = () => {
    stopped = true;
    child.kill();
  };
  const ready = new Promise<Tunnel>((resolve, reject) => {
    let log = '';
    let url = '';
    const fail = () => {
      stop();
      reject(new UserError(say('ما قدرنا نفتح رابط الإنترنت. تأكد من اتصالك وجرّب مرة ثانية.', 'The internet link could not be opened. Check your connection and try again.')));
    };
    const timer = setTimeout(fail, 40_000);
    const onOutput = (chunk: Buffer) => {
      if (url) return;
      log = (log + chunk.toString('utf8')).slice(-20_000);
      const address = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(log)?.[0];
      // The address is printed a few seconds before it works.
      if (!address || !/Registered tunnel connection/i.test(log)) return;
      url = address;
      clearTimeout(timer);
      resolve({ url, stop });
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.on('error', () => undefined);
    child.on('close', () => {
      clearTimeout(timer);
      if (!url) fail();
      else if (!stopped) onStopped();
    });
  });
  return { ready, stop };
}
