import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import type { Room } from '@meshdev/protocol';

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0)) >>> 0;
}

function inCidrV4(ipInt: number, base: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

function parseIpv6Groups(raw: string): number[] | null {
  let ip = raw;
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const lastColon = ip.lastIndexOf(':');
  if (lastColon >= 0 && ip.includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    if (net.isIP(v4Part) !== 4) return null;
    const [a, b, c, d] = v4Part.split('.').map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const fam = net.isIP(ip);
  if (fam === 4) {
    const n = ipv4ToInt(ip);
    return (
      inCidrV4(n, '0.0.0.0', 8) ||
      inCidrV4(n, '10.0.0.0', 8) ||
      inCidrV4(n, '100.64.0.0', 10) ||
      inCidrV4(n, '127.0.0.0', 8) ||
      inCidrV4(n, '169.254.0.0', 16) ||
      inCidrV4(n, '172.16.0.0', 12) ||
      inCidrV4(n, '192.0.0.0', 24) ||
      inCidrV4(n, '192.0.2.0', 24) ||
      inCidrV4(n, '192.168.0.0', 16) ||
      inCidrV4(n, '198.18.0.0', 15) ||
      inCidrV4(n, '198.51.100.0', 24) ||
      inCidrV4(n, '203.0.113.0', 24) ||
      inCidrV4(n, '224.0.0.0', 4) ||
      inCidrV4(n, '240.0.0.0', 4)
    );
  }
  if (fam === 6) {
    const g = parseIpv6Groups(ip);
    if (!g) return true;
    const allZero5 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    // :: (unspecified), ::1 (loopback), ::/96 (IPv4-compatible)
    if (allZero5 && g[5] === 0) return true;
    // ::ffff:0:0/96 (IPv4-mapped)
    if (allZero5 && g[5] === 0xffff) return isPrivateOrReservedIp(groupsToIpv4(g[6], g[7]));
    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      return isPrivateOrReservedIp(groupsToIpv4(g[6], g[7])) || g[2] === 0x0001;
    }
    // 100::/64 (discard-only)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
    if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;
    // 2002::/16 (6to4)
    if (g[0] === 0x2002) return true;
    // fc00::/7 (ULA)
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local) and fec0::/10 (deprecated site-local)
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((g[0] & 0xff00) === 0xff00) return true;
  }
  return false;
}

interface ResolvedWebhookTarget {
  url: URL;
  hostname: string;
  pinned: { address: string; family: number };
}

async function resolveSafeWebhookTarget(rawUrl: string): Promise<ResolvedWebhookTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid webhook URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must start with https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL must not contain embedded credentials');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const hostNoTrail = hostname.replace(/\.+$/, '');
  if (!hostNoTrail || hostNoTrail === 'localhost' || hostNoTrail.endsWith('.localhost') || hostNoTrail.endsWith('.local')) {
    throw new Error('Webhook hostname is not allowed');
  }
  const literalFam = net.isIP(hostname);
  if (literalFam) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Webhook URL must not target private or reserved IP addresses');
    }
    return { url: parsed, hostname, pinned: { address: hostname, family: literalFam } };
  }
  const resolved = await dns.promises.lookup(hostNoTrail, { all: true });
  if (!resolved.length) {
    throw new Error('Webhook hostname could not be resolved');
  }
  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Webhook hostname resolves to a private or reserved IP address');
    }
  }
  return { url: parsed, hostname, pinned: { address: resolved[0].address, family: resolved[0].family } };
}

export async function assertSafeWebhookUrl(rawUrl: string): Promise<URL> {
  const target = await resolveSafeWebhookTarget(rawUrl);
  return target.url;
}

/** The JSON body for the chosen service, or null when a setting is missing. */
export function buildWebhookPayload(
  room: Pick<Room, 'code' | 'name' | 'webhookType' | 'telegramChatId'>,
  title: string,
  body: string
): Record<string, unknown> | null {
  if (room.webhookType === 'discord') {
    // Agents write this text, so it must not be able to ping @everyone.
    return { content: `**${title}** (${room.code})\n${body}`.slice(0, 1900), allowed_mentions: { parse: [] } };
  }
  if (room.webhookType === 'telegram') {
    if (!room.telegramChatId) return null;
    return { chat_id: room.telegramChatId, text: `${title} (${room.code})\n${body}`.slice(0, 3500) };
  }
  return { roomCode: room.code, roomName: room.name, title, body, timestamp: new Date().toISOString() };
}

/**
 * Fire-and-forget optional webhook notification for Discord, Telegram, or generic HTTPS endpoints.
 * Enforces SSRF guards, manual redirects, and 4s timeout. Never throws or blocks Hub operations.
 */
export function sendRoomWebhook(room: Room, title: string, body: string): void {
  if (!room.webhookUrl || room.webhookType === 'none') return;
  const rawUrl = room.webhookUrl.trim();
  if (!/^https:\/\//i.test(rawUrl)) return;

  const payload = buildWebhookPayload(room, title, body);
  if (!payload) return;

  void (async () => {
    try {
      const target = await resolveSafeWebhookTarget(rawUrl);
      const bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');
      const isIpLiteral = Boolean(net.isIP(target.hostname));
      // Pin DNS result directly into https.request lookup to prevent DNS rebinding TOCTOU.
      await new Promise<void>((resolve) => {
        const req = https.request(
          {
            protocol: 'https:',
            hostname: target.hostname,
            port: target.url.port ? Number(target.url.port) : 443,
            path: `${target.url.pathname}${target.url.search}`,
            method: 'POST',
            family: target.pinned.family,
            servername: isIpLiteral ? undefined : target.hostname,
            lookup: (_host, opts, cb) => {
              if (opts && opts.all) {
                cb(null, [{ address: target.pinned.address, family: target.pinned.family }]);
              } else {
                cb(null, target.pinned.address, target.pinned.family);
              }
            },
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': bodyBuf.length,
            },
            timeout: 4000,
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve());
            res.on('error', () => resolve());
          }
        );
        const timer = setTimeout(() => {
          req.destroy();
          resolve();
        }, 4000);
        req.on('timeout', () => req.destroy());
        req.on('error', () => {
          clearTimeout(timer);
          resolve();
        });
        req.on('close', () => clearTimeout(timer));
        req.end(bodyBuf);
      });
    } catch {
      // swallow webhook errors
    }
  })();
}
