import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { dateOfPuzzleId } from '../src/domain/dailyGame';
import type { DailyStats, PlayerStanding } from '../src/domain/dailyGame';
import type { DailyGameService, ResultView, StoredResult, TodayView } from './dailyGame';

/**
 * One leaderboard for every DigitalMate player.
 *
 * This server stays the judge for web and Android players. After it has checked and timed a
 * result, it reports it to the shared tally that DigitalMate's HarmonyOS sandboxes report to
 * (DigitalMate `docs/implementations/contracts/daily-game-v1.md`, DG-C4), and shows the tally's
 * statistics. Without a tally, or while it cannot be reached, this server's own statistics are
 * shown and labelled as such.
 */

export type StatsScope = 'everyone' | 'this-server';

export interface TallyAnswer {
  stats: DailyStats;
  standing: PlayerStanding;
}

export interface TallyPort {
  report(playerKey: string, puzzleId: string, result: StoredResult): Promise<TallyAnswer>;
  /** Null when the tally has no result from this player. */
  read(playerKey: string, puzzleId: string, result: StoredResult): Promise<TallyAnswer | null>;
}

/** The tally's key for a player: never the app's id itself, and distinct from DigitalMate's keys. */
export function tallyKey(playerId: string): string {
  return createHash('sha256').update(`digitalmate-web|v1|${playerId}`).digest('hex');
}

interface WireStats {
  solvers: number;
  gave_up: number;
  median_ms: number | null;
  bucket_seconds: number[];
  buckets: number[];
}

interface WireStanding {
  faster_than_percent: number | null;
  rank: number | null;
}

function isWireStats(value: unknown): value is WireStats {
  const stats = value as WireStats;
  return Boolean(stats) && Number.isInteger(stats.solvers) && Number.isInteger(stats.gave_up) &&
    (stats.median_ms === null || typeof stats.median_ms === 'number') &&
    Array.isArray(stats.bucket_seconds) && Array.isArray(stats.buckets) &&
    stats.buckets.length === stats.bucket_seconds.length + 1;
}

export class TallyUnavailable extends Error {}

/** Client of the shared tally service (PUT/GET `/daily-game/v1/{puzzle}/players/{key}`). */
export class HttpTally implements TallyPort {
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 5_000
  ) {
    if (!/^https?:\/\//.test(baseUrl)) throw new Error('DAILY_GAME_TALLY_URL must be http(s)');
    if (token.length < 32) throw new Error('DAILY_GAME_TALLY_TOKEN must be at least 32 characters');
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private async call(method: 'PUT' | 'GET', puzzleId: string, playerKey: string, result: StoredResult, body?: unknown) {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}/daily-game/v1/${encodeURIComponent(puzzleId)}/players/${playerKey}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      throw new TallyUnavailable(error instanceof Error ? error.message : 'tally unreachable');
    }
    const payload = (await response.json().catch(() => null)) as { code?: string; stats?: unknown; standing?: WireStanding | null } | null;
    if (method === 'GET' && response.status === 404 && payload?.code === 'not_reported') return null;
    if (response.status !== 200 || !payload || !isWireStats(payload.stats)) {
      throw new TallyUnavailable(`tally HTTP ${response.status}`);
    }
    return toAnswer(puzzleId, payload.stats, payload.standing ?? null, result);
  }

  report(playerKey: string, puzzleId: string, result: StoredResult): Promise<TallyAnswer> {
    return this.call('PUT', puzzleId, playerKey, result, { solved_ms: result.gaveUp ? null : result.ms, gave_up: result.gaveUp })
      .then(answer => {
        if (!answer) throw new TallyUnavailable('tally lost the report');
        return answer;
      });
  }

  read(playerKey: string, puzzleId: string, result: StoredResult): Promise<TallyAnswer | null> {
    return this.call('GET', puzzleId, playerKey, result);
  }
}

function toAnswer(puzzleId: string, stats: WireStats, standing: WireStanding | null, result: StoredResult): TallyAnswer {
  return {
    stats: {
      puzzleId,
      solvers: stats.solvers,
      gaveUp: stats.gave_up,
      medianMs: stats.median_ms,
      bucketSeconds: [...stats.bucket_seconds],
      buckets: [...stats.buckets]
    },
    standing: {
      solvedMs: result.gaveUp ? null : result.ms,
      gaveUp: result.gaveUp,
      fasterThanPercent: standing?.faster_than_percent ?? null,
      rank: standing?.rank ?? null
    }
  };
}

/** DAILY_GAME_TALLY_URL and DAILY_GAME_TALLY_TOKEN, or null when no tally is configured. */
export function tallyFromEnv(env: NodeJS.ProcessEnv = process.env): HttpTally | null {
  const url = env.DAILY_GAME_TALLY_URL?.trim();
  if (!url) return null;
  return new HttpTally(url, env.DAILY_GAME_TALLY_TOKEN?.trim() ?? '');
}

// ---------------------------------------------------------------------------------------------
// The game with the shared comparison

export interface SharedTodayView extends TodayView {
  statsScope: StatsScope;
}

export interface SharedResultView extends ResultView {
  statsScope: StatsScope;
}

function publicResult(result: StoredResult): StoredResult {
  return { ms: result.ms, gaveUp: result.gaveUp, at: result.at };
}

export class SharedDailyGame {
  constructor(
    readonly service: DailyGameService,
    private readonly tally: TallyPort | null,
    private readonly log: (message: string) => void = message => console.warn('[daily-game]', message)
  ) {}

  /** The tally's view of a finished player, reporting the result first if the tally has not taken it. */
  private async compare(playerId: string, puzzleId: string, result: StoredResult): Promise<TallyAnswer | null> {
    if (!this.tally) return null;
    try {
      const key = tallyKey(playerId);
      if (result.tallied) {
        const answer = await this.tally.read(key, puzzleId, result);
        if (answer) return answer;
      }
      const answer = await this.tally.report(key, puzzleId, result);
      this.service.markTallied(playerId, puzzleId);
      return answer;
    } catch (error) {
      this.log(`shared tally unavailable: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  async todayView(playerId?: unknown): Promise<SharedTodayView> {
    const view = this.service.todayView(playerId);
    const result = view.you.result;
    if (!result || typeof playerId !== 'string') {
      return { ...view, you: { ...view.you, result: result && publicResult(result) }, statsScope: 'this-server' };
    }
    const shared = await this.compare(playerId, view.puzzle.id, result);
    return {
      ...view,
      you: { ...view.you, result: publicResult(result), standing: shared?.standing ?? view.you.standing },
      stats: shared?.stats ?? view.stats,
      statsScope: shared ? 'everyone' : 'this-server'
    };
  }

  async submit(playerId: unknown, puzzleId: unknown, answer: { expression?: unknown; gaveUp?: unknown }): Promise<SharedResultView> {
    const view = this.service.submit(playerId, puzzleId, answer);
    const date = dateOfPuzzleId(puzzleId);
    const shared = date && typeof playerId === 'string' ? await this.compare(playerId, puzzleId as string, view.result) : null;
    return {
      result: publicResult(view.result),
      standing: shared?.standing ?? view.standing,
      stats: shared?.stats ?? view.stats,
      statsScope: shared ? 'everyone' : 'this-server'
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Network keys for the per-network new-player cap

/** The address a request came from, as this server can see it. */
export function clientAddress(request: IncomingMessage, trustProxy: boolean): string | undefined {
  if (trustProxy) {
    // The last hop added by our own proxy is the only entry a client cannot forge.
    const forwarded = request.headers['x-forwarded-for'];
    const value = Array.isArray(forwarded) ? forwarded[forwarded.length - 1] : forwarded;
    const last = value?.split(',').map(part => part.trim()).filter(Boolean).pop();
    if (last && isIP(last)) return last;
  }
  return request.socket.remoteAddress ?? undefined;
}

/** IPv4 as is; IPv6 by its /64, since one subscriber usually holds a whole /64. */
export function networkOf(address: string): string | null {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const ip = mapped ? mapped[1] : address;
  const kind = isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return null;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...new Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map(group => group.padStart(4, '0')).join(':')}::/64`;
}

/** A salted, per-day hash of a network: the day file never holds an address. */
export function networkKey(network: string, date: string, salt: Buffer): string {
  return createHmac('sha256', salt).update(`${date}|${network}`).digest('hex').slice(0, 32);
}

/** The secret salt for network keys, made once and kept next to the day files. */
export function loadNetworkSalt(directory: string): Buffer {
  const file = join(directory, 'network-salt');
  try {
    const salt = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    if (salt.length === 32) return salt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(directory, { recursive: true });
  const salt = randomBytes(32);
  writeFileSync(file, salt.toString('hex'), { mode: 0o600 });
  return salt;
}
