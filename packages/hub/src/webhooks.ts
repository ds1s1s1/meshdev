import type { Room } from '@meshdev/protocol';

/**
 * Fire-and-forget optional webhook notification for Discord, Telegram, or generic HTTPS endpoints.
 * Never throws or blocks Hub operations.
 */
export function sendRoomWebhook(room: Room, title: string, body: string): void {
  if (!room.webhookUrl || room.webhookType === 'none') return;
  const rawUrl = room.webhookUrl.trim();
  if (!/^https:\/\//i.test(rawUrl)) return;

  const text = `**${title}** (${room.code})\n${body}`.slice(0, 1900);

  let payload: Record<string, unknown>;
  if (room.webhookType === 'discord') {
    payload = { content: text };
  } else if (room.webhookType === 'telegram') {
    if (!room.telegramChatId) return;
    payload = {
      chat_id: room.telegramChatId,
      text: `${title} (${room.code})\n${body}`.slice(0, 3500),
    };
  } else {
    payload = {
      roomCode: room.code,
      roomName: room.name,
      title,
      body,
      timestamp: new Date().toISOString(),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  fetch(rawUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: controller.signal,
  })
    .catch(() => {
      // swallow webhook errors
    })
    .finally(() => clearTimeout(timer));
}
