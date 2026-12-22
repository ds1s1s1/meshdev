import type { RoomSnapshot } from '@meshdev/protocol';
import { say, UserError } from './messages.js';

export class HubError extends UserError {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export async function hubRequest<T>(hubUrl: string, token: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${hubUrl.replace(/\/+$/, '')}/api/rooms/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new HubError(say('ما قدرنا نوصل للغرفة. تأكد أن جهاز صاحبها شغال والبرنامج مفتوح.', "The room could not be reached. Make sure the host's PC is on and the app is open."), 0);
  }
  if (res.ok) return (await res.json()) as T;
  if (res.status === 401 || res.status === 404) {
    throw new HubError(say('الدعوة غلط أو انتهت. اطلب دعوة جديدة من صاحب الغرفة.', 'The invite is wrong or no longer valid. Ask the host for a new one.'), res.status);
  }
  const detail = ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
  throw new HubError(say(`الغرفة رفضت الطلب: ${detail}`, `The room refused the request: ${detail}`), res.status);
}

export function hubSnapshot(hubUrl: string, token: string, roomCode: string): Promise<RoomSnapshot> {
  return hubRequest(hubUrl, token, encodeURIComponent(roomCode));
}
