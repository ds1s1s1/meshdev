import path from 'node:path';
import { startHubServer } from './server.js';

async function main() {
  const port = Number(process.env.PORT || 3847);
  const host = process.env.MESHDEV_HOST || '127.0.0.1';
  const dbPath = process.env.MESHDEV_DB_PATH || path.resolve(process.cwd(), 'data', 'meshdev.sqlite');

  const hub = await startHubServer({ port, host, dbPath });

  let defaultInfo = '';
  if (process.env.MESHDEV_DEFAULT_ROOM) {
    try {
      const code = process.env.MESHDEV_DEFAULT_ROOM.trim().toUpperCase();
      const existing = hub.engine.getRoomSecret(code);
      if (!existing) {
        const created = hub.engine.createRoom({
          code,
          name: `Default Room ${code}`,
          secret: process.env.MESHDEV_DEFAULT_TOKEN || undefined,
        });
        const masked = created.secret.length > 8 ? `${created.secret.slice(0, 6)}...` : '***';
        defaultInfo = `\nDefault room created: ${created.room.code}\nRoom token (masked) : ${masked} (set MESHDEV_DEFAULT_TOKEN to manage explicitly)`;
      }
    } catch {
      // Ignore if already exists
    }
  }

  process.stdout.write(
    [
      '==========================================',
      '  MeshDev Hub is running',
      `  War Room UI : ${hub.url}`,
      `  Bind        : ${hub.host}:${hub.port}`,
      `  MCP Endpoint: ${hub.url}/mcp`,
      `  Database    : ${dbPath}`,
      defaultInfo,
      '==========================================',
    ]
      .filter(Boolean)
      .join('\n') + '\n'
  );

  const shutdown = async () => {
    process.stdout.write('\nShutting down MeshDev Hub...\n');
    await hub.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Failed to start MeshDev Hub:', err);
  process.exit(1);
});
