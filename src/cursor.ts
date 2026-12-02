// R3-C: a server-signed, short-lived cursor that carries cross-round source progress. It authorises nothing
// else: no credits, no session, no source switch. Tampering is detected by the HMAC; expiry is judged by the caller.
import { createHmac, timingSafeEqual } from 'node:crypto';
const CONTEXT = 'resource-search-agent:cursor:v1:';
export const MAX_CURSOR_LENGTH = 12000;
export type CursorDecoded = {ok: true; value: any} | {ok: false; reason: 'malformed' | 'bad_signature'};
export class CursorCodec {
  private key: Buffer;
  constructor(secret: Buffer | string) {
    this.key = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'utf8');
    if (this.key.length < 16) throw new Error('cursor secret must be at least 16 bytes');
  }
  encode(payload: unknown): string {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `${body}.${this.sign(body)}`;
  }
  decode(token: unknown): CursorDecoded {
    if (typeof token !== 'string' || !token || token.length > MAX_CURSOR_LENGTH) return {ok: false, reason: 'malformed'};
    const dot = token.indexOf('.');
    if (dot <= 0 || dot === token.length - 1) return {ok: false, reason: 'malformed'};
    const body = token.slice(0, dot), given = Buffer.from(token.slice(dot + 1), 'utf8'), expected = Buffer.from(this.sign(body), 'utf8');
    // Compare only after the length check: timingSafeEqual throws on different lengths.
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return {ok: false, reason: 'bad_signature'};
    let value: unknown;
    try {value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));} catch {return {ok: false, reason: 'malformed'};}
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {ok: false, reason: 'malformed'};
    return {ok: true, value};
  }
  private sign(body: string) {return createHmac('sha256', this.key).update(CONTEXT).update(body).digest('base64url');}
}
