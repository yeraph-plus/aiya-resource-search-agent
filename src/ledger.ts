// R3-D: durable idempotency for chat rounds and their credit charge. One row per (owner, roundId) holds the content
// fingerprint, the charge state and usage metadata — never the query text or the result body. The main site's
// ledger dedupes a spend by (dedupe, user) for as long as it keeps closed rows (default 30 days, configurable up to
// 3650); this table therefore keeps its rows far longer than that default and is the reason a resubmitted roundId
// can never be charged twice, whatever the network or a restart did in between.
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from './settings.ts';
import type { AppStore } from './storage.ts';

export type Owner = 'admin' | `site:${number}`;
export type ChargeStatus = 'free' | 'pending' | 'charged' | 'duplicate' | 'unknown' | 'refused';
export type RoundState = 'running' | 'completed' | 'failed' | 'interrupted';
export type BeginResult = {action: 'free'} | {action: 'charge'; price: number; dedupe: string; retry: boolean};
export type RoundMeta = {traceId: string | null; sources: {sourceId: string; status: string}[]; used: Record<string, unknown>};
const RETENTION_MS = 400 * 24 * 60 * 60 * 1000;
const MAX_CHARGE_ATTEMPTS = 4, MAX_RESUBMITS = 20;

export function newInstanceId(): string {return randomBytes(6).toString('hex');}
export class RoundLedger {
  private store: AppStore;
  constructor(store: AppStore) {this.store = store;}
  private key(owner: string, roundId: string) {return `${owner}:${roundId}`;}
  // dedupe must stay below 80 characters and be stable across restarts: a keyed digest of instance, owner and round.
  private dedupe(owner: string, roundId: string) {return 'rsr:' + createHash('sha256').update(`${this.store.instanceId}:${owner}:${roundId}`).digest('hex').slice(0, 48);}
  // ref is what the holder sees in their site history; it needs no uniqueness (dedupe carries it) and stays below 64.
  static ref(roundId: string) {return `search:${roundId}`.slice(0, 64);}

  // Claims a round for execution. Throws a 409 AppError when this roundId must not run again.
  begin(owner: Owner, roundId: string, fingerprint: string, price: number, settingsVersion: number): BeginResult {
    const s = this.store, id = this.key(owner, roundId);
    return s.transaction(() => {
      const now = s.now();
      const row = s.db.prepare('SELECT fingerprint,state,charge,price,dedupe,attempts FROM rounds WHERE id=?').get(id) as any;
      if (row && row.fingerprint !== fingerprint) throw new AppError(409, 'round_id_reused');
      const freeNow = price === 0;
      if (!row) {
        const dedupe = freeNow ? null : this.dedupe(owner, roundId);
        s.db.prepare('INSERT INTO rounds(id,owner,round_id,fingerprint,state,charge,price,dedupe,settings_version,attempts,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)')
          .run(id, owner, roundId, fingerprint, 'running', freeNow ? 'free' : 'pending', price, dedupe, settingsVersion, now, now);
        return freeNow ? {action: 'free'} : {action: 'charge', price, dedupe: dedupe!, retry: false};
      }
      // Free rounds (administrator, public mode, price 0) carry no charge risk and may simply run again — but a round
      // that already reached the site's ledger (charged, duplicate) stays closed even if the price has since become 0.
      const rerunnable = row.charge === 'free' || (freeNow && (row.charge === 'pending' || row.charge === 'refused' || row.charge === 'unknown'));
      if (rerunnable) {
        if (row.state === 'running') throw new AppError(409, 'round_in_progress');
        s.db.prepare('UPDATE rounds SET state=?,charge=?,price=?,attempts=attempts+1,updated_at=? WHERE id=?').run('running', 'free', 0, now, id);
        return {action: 'free'};
      }
      switch (row.charge as ChargeStatus) {
        // Booked but never completed: never charge again, never re-run upstream work automatically. A completed paid
        // round cannot be fetched again either (no result body is stored), so the visitor starts a new round.
        case 'charged': case 'duplicate':
          throw new AppError(409, row.state === 'interrupted' ? 'round_interrupted' : 'round_already_completed');
        // The site never answered definitively: retry only with the same key and amount, a bounded number of times.
        case 'unknown': {
          if (row.attempts >= MAX_CHARGE_ATTEMPTS) throw new AppError(409, 'round_charge_unknown');
          s.db.prepare('UPDATE rounds SET state=?,attempts=attempts+1,updated_at=? WHERE id=?').run('running', now, id);
          return {action: 'charge', price: row.price as number, dedupe: row.dedupe as string, retry: true};
        }
        // pending: the request died before reaching the charge step. refused: a definitive refusal (insufficient,
        // banned, bad key); the visitor may resubmit after fixing it. Either way only with the stored key.
        default: {
          if (row.state === 'running') throw new AppError(409, 'round_in_progress');
          if (row.attempts >= MAX_RESUBMITS) throw new AppError(409, 'round_refused');
          const dedupe = row.dedupe ?? this.dedupe(owner, roundId);
          s.db.prepare('UPDATE rounds SET state=?,charge=?,price=?,dedupe=?,settings_version=?,attempts=attempts+1,updated_at=? WHERE id=?').run('running', 'pending', price, dedupe, settingsVersion, now, id);
          return {action: 'charge', price, dedupe, retry: true};
        }
      }
    });
  }
  setCharge(owner: string, roundId: string, charge: ChargeStatus, balance: number | null = null) {
    const s = this.store;
    s.db.prepare('UPDATE rounds SET charge=?,balance=?,updated_at=? WHERE id=?').run(charge, balance, s.now(), this.key(owner, roundId));
  }
  finish(owner: string, roundId: string, state: 'completed' | 'failed', meta: RoundMeta) {
    const s = this.store;
    s.db.prepare("UPDATE rounds SET state=?,trace_id=?,sources=?,used=?,updated_at=? WHERE id=? AND state='running'").run(state, meta.traceId, JSON.stringify(meta.sources), JSON.stringify(meta.used), s.now(), this.key(owner, roundId));
  }
  // A request that died without a result keeps whatever charge state it had reached.
  interrupt(owner: string, roundId: string) {
    const s = this.store;
    s.db.prepare("UPDATE rounds SET state='interrupted',updated_at=? WHERE id=? AND state='running'").run(s.now(), this.key(owner, roundId));
  }
  get(owner: string, roundId: string) {return this.store.db.prepare('SELECT state,charge,price,balance,attempts FROM rounds WHERE id=?').get(this.key(owner, roundId)) as Record<string, any> | undefined;}
  // Single process: any row still running at startup belongs to a dead request.
  recover() {
    const s = this.store;
    s.transaction(() => {s.db.prepare("UPDATE rounds SET state='interrupted',updated_at=? WHERE state='running'").run(s.now());s.db.prepare('DELETE FROM rounds WHERE updated_at<?').run(s.now() - RETENTION_MS);});
  }
}
