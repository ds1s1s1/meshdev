import { z } from 'zod';

export const MagicInviteSchema = z.object({
  v: z.literal(1),
  hubUrl: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), { message: 'hubUrl must use http:// or https://' }),
  roomCode: z.string().min(3).max(32),
  token: z.string().min(6).max(256),
  roomName: z.string().max(120).optional(),
});

export type MagicInvite = z.infer<typeof MagicInviteSchema>;

const INVITE_PREFIX = 'MESH1:';
const INVITE_REGEX = /MESH1:([A-Za-z0-9_-]+)/;

export function encodeInviteCode(payload: Omit<MagicInvite, 'v'>): string {
  const normalized: MagicInvite = MagicInviteSchema.parse({
    v: 1,
    hubUrl: payload.hubUrl.trim().replace(/(?<!\/)\/+$/, ''),
    roomCode: payload.roomCode.trim().toUpperCase(),
    token: payload.token.trim(),
    roomName: payload.roomName?.trim() || undefined,
  });
  const json = JSON.stringify(normalized);
  return INVITE_PREFIX + Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeInviteCode(rawText: string): MagicInvite {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Invite text is empty');
  }
  const match = INVITE_REGEX.exec(rawText);
  if (!match) {
    throw new Error('No valid MESH1 invite code found in the pasted text');
  }
  let parsed: unknown;
  try {
    const json = Buffer.from(match[1], 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Invite code is corrupted or could not be decoded');
  }
  const validated = MagicInviteSchema.parse(parsed);
  return {
    ...validated,
    hubUrl: validated.hubUrl.trim().replace(/(?<!\/)\/+$/, ''),
    roomCode: validated.roomCode.trim().toUpperCase(),
    token: validated.token.trim(),
  };
}
