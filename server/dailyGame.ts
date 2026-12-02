import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import {
  MAX_SOLVE_MS,
  MIN_PLAUSIBLE_MS,
  checkAnswer,
  dateOfPuzzleId,
  puzzleDate,
  puzzleFor,
  standingOf,
  summarize
} from '../src/domain/dailyGame';
import type { AnswerProblem, DailyPuzzle, DailyStats, PlayerStanding } from '../src/domain/dailyGame';
import { isSameOrigin, readAllowedOrigins } from './orbit';
import { SharedDailyGame, clientAddress, loadNetworkSalt, networkKey, networkOf, tallyFromEnv } from './dailyGameTally';

/**
 * Game of the day server.
 *
 * The server is the only judge: it derives the day's puzzle itself, checks every expression, and
 * measures the solve time from its own clock between `start` and `result`. A player is an anonymous
 * id the app generates; no name, account or device detail is received or stored.
 */

const MAX_BODY_BYTES = 2_000;
const PLAYER_ID = /^[A-Za-z0-9_-]{16,64}$/;
/** Keep per-player rows this many days; older day files are deleted. */
export const RETENTION_DAYS = 90;
/** A day stops accepting new players past this count, protecting the disk from a flood of ids. */
export const MAX_PLAYERS_PER_DAY = 200_000;
/**
 * New players one network may add per day. Anonymous ids are free to make, so this keeps one
 * address from flooding everyone's statistics. Mobile carriers share addresses (CGNAT), so the
 * default is generous; DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK changes it, 0 turns it off.
 */
export const MAX_NEW_PLAYERS_PER_NETWORK = 50;

export interface StoredResult {
  /** Server-measured solve time, or null when the player gave up. */
  ms: number | null;
  gaveUp: boolean;
  /** Server time the result was accepted. */
  at: number;
  /** The shared tally has taken this result (see dailyGameTally.ts). */
  tallied?: boolean;
}

export interface DayRecord {
  version: 1;
  puzzleId: string;
  /** Server time each player first opened the puzzle. */
  starts: Record<string, number>;
  results: Record<string, StoredResult>;
  /** New players per network key today. Keys are salted hashes, never addresses; dropped after the day. */
  networks?: Record<string, number>;
  /** Challenges issued from this day's results, by code. */
  challenges?: Record<string, ChallengeRecord>;
}

/** A challenge a solver sends to friends: "beat my time on today's puzzle". */
export interface ChallengeRecord {
  owner: string;
  /** The owner's judged time, copied when the challenge was issued. */
  ms: number;
  /** Display name the owner chose for the link, or null for "a friend". */
  name: string | null;
  createdAt: number;
  /** Friends who finished the same puzzle after opening the challenge. */
  takers: Record<string, { ms: number | null; gaveUp: boolean }>;
}

/** What a challenge link shows; never the answer, never other players' ids. */
export interface ChallengeView {
  code: string;
  puzzleId: string;
  date: string;
  name: string | null;
  ms: number;
  /** The challenge is for today's puzzle (false once its day is over). */
  current: boolean;
  you: 'owner' | 'taker' | 'visitor';
  /** The viewer's own result on that puzzle, when they have one. */
  yourResult: { ms: number | null; gaveUp: boolean } | null;
  takers: number;
  /** Takers who solved faster than the owner. */
  beatOwner: number;
}

const CHALLENGE_CODE = /^[a-z2-9]{8}$/;
const CHALLENGE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const MAX_CHALLENGE_TAKERS = 500;
const MAX_NAME_CHARS = 24;

function challengeCode(): string {
  let code = '';
  for (let index = 0; index < 8; index += 1) code += CHALLENGE_ALPHABET[randomInt(CHALLENGE_ALPHABET.length)];
  return code;
}

/** A short display name: no control characters, single spaces, at most 24 characters. */
export function cleanChallengeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = [...value.normalize('NFC').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()]
    .slice(0, MAX_NAME_CHARS)
    .join('')
    .trim();
  return clean || null;
}

export interface DailyGameStore {
  read(date: string): DayRecord | null;
  write(date: string, record: DayRecord): void;
  /** Deletes stored days strictly before `date`. */
  pruneBefore(date: string): void;
}

export class MemoryDailyGameStore implements DailyGameStore {
  readonly days = new Map<string, DayRecord>();
  read(date: string): DayRecord | null {
    const record = this.days.get(date);
    return record ? structuredClone(record) : null;
  }
  write(date: string, record: DayRecord): void {
    this.days.set(date, structuredClone(record));
  }
  pruneBefore(date: string): void {
    for (const key of [...this.days.keys()]) if (key < date) this.days.delete(key);
  }
}

/** One JSON file per day, replaced atomically. Node runs the handlers on one thread, so writes never interleave. */
export class FileDailyGameStore implements DailyGameStore {
  private readonly cache = new Map<string, DayRecord>();

  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true });
  }

  private file(date: string): string {
    return join(this.directory, `${date}.json`);
  }

  read(date: string): DayRecord | null {
    const cached = this.cache.get(date);
    if (cached) return cached;
    try {
      const parsed = JSON.parse(readFileSync(this.file(date), 'utf8')) as DayRecord;
      if (parsed?.version !== 1 || typeof parsed.starts !== 'object' || typeof parsed.results !== 'object') {
        throw new Error(`Unreadable daily game file for ${date}`);
      }
      this.cache.set(date, parsed);
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      // A damaged file is never overwritten with an empty day; the operator has to look at it.
      throw error;
    }
  }

  write(date: string, record: DayRecord): void {
    const target = this.file(date);
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(record));
    renameSync(temporary, target);
    this.cache.set(date, record);
  }

  pruneBefore(date: string): void {
    for (const name of readdirSync(this.directory)) {
      const match = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
      if (match && match[1] < date) {
        rmSync(join(this.directory, name), { force: true });
        this.cache.delete(match[1]);
      }
    }
    for (const key of [...this.cache.keys()]) if (key < date) this.cache.delete(key);
  }
}

export type DailyGameErrorCode =
  | 'bad_request'
  | 'unknown_puzzle'
  | 'not_started'
  | 'expired'
  | 'day_full'
  | 'rate_limited'
  | 'not_finished'
  | 'unknown_challenge'
  | 'wrong_answer';

export class DailyGameError extends Error {
  constructor(
    readonly code: DailyGameErrorCode,
    readonly status: number,
    message: string,
    readonly problem?: AnswerProblem
  ) {
    super(message);
  }
}

export interface PlayerView {
  startedAt: number | null;
  result: StoredResult | null;
  standing: PlayerStanding | null;
  /** The challenge this player issued today, so a reinstalled app finds it again. */
  challengeCode: string | null;
}

export interface TodayView {
  puzzle: DailyPuzzle;
  serverTime: number;
  /** Start of the next puzzle day, so the app can count down. */
  nextPuzzleAt: number;
  you: PlayerView;
  /** Shown only once this player has finished, so nobody sees others' times before playing. */
  stats: DailyStats | null;
}

export interface ResultView {
  result: StoredResult;
  standing: PlayerStanding;
  stats: DailyStats;
}

function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

function dayAfter(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function dayStartMs(date: string): number {
  return Date.parse(`${date}T00:00:00+08:00`);
}

export interface DailyGameLimits {
  maxPlayersPerDay: number;
  retentionDays: number;
  /** 0 means no per-network limit. */
  maxNewPlayersPerNetwork?: number;
}

const DEFAULT_LIMITS: DailyGameLimits = {
  maxPlayersPerDay: MAX_PLAYERS_PER_DAY,
  retentionDays: RETENTION_DAYS,
  maxNewPlayersPerNetwork: MAX_NEW_PLAYERS_PER_NETWORK
};

export class DailyGameService {
  private lastPrunedFor = '';

  constructor(
    private readonly store: DailyGameStore,
    private readonly now: () => number = Date.now,
    private readonly limits: DailyGameLimits = DEFAULT_LIMITS
  ) {}

  private today(): string {
    const date = puzzleDate(this.now());
    if (date !== this.lastPrunedFor) {
      this.lastPrunedFor = date;
      const cutoff = new Date(Date.parse(`${date}T00:00:00Z`) - this.limits.retentionDays * 86_400_000)
        .toISOString()
        .slice(0, 10);
      this.store.pruneBefore(cutoff);
      // Network counts are only needed while their day can still gain players.
      const old = dayBefore(dayBefore(date));
      const stale = this.store.read(old);
      if (stale?.networks) {
        delete stale.networks;
        this.store.write(old, stale);
      }
    }
    return date;
  }

  /** Today's puzzle, and yesterday's for a player who started it before midnight. */
  private playableDate(puzzleId: unknown): string {
    const date = dateOfPuzzleId(puzzleId);
    const today = this.today();
    if (!date || (date !== today && dayAfter(date) !== today)) {
      throw new DailyGameError('unknown_puzzle', 404, 'That puzzle is not being played now');
    }
    return date;
  }

  private record(date: string): DayRecord {
    return this.store.read(date) ?? { version: 1, puzzleId: puzzleFor(date).id, starts: {}, results: {} };
  }

  private static player(playerId: unknown): string {
    if (typeof playerId !== 'string' || !PLAYER_ID.test(playerId)) {
      throw new DailyGameError('bad_request', 400, 'playerId must be 16 to 64 letters, digits, - or _');
    }
    return playerId;
  }

  private static plausibleTimes(record: DayRecord, except?: string): number[] {
    const times: number[] = [];
    for (const [id, result] of Object.entries(record.results)) {
      if (id !== except && !result.gaveUp && result.ms !== null && result.ms >= MIN_PLAUSIBLE_MS) times.push(result.ms);
    }
    return times;
  }

  private static stats(record: DayRecord): DailyStats {
    const gaveUp = Object.values(record.results).filter(result => result.gaveUp).length;
    return summarize(record.puzzleId, DailyGameService.plausibleTimes(record), gaveUp);
  }

  private static standing(record: DayRecord, playerId: string): PlayerStanding | null {
    const result = record.results[playerId];
    if (!result) return null;
    // An implausibly fast time is kept for the player but compared with nobody.
    if (result.ms !== null && result.ms < MIN_PLAUSIBLE_MS) {
      return { solvedMs: result.ms, gaveUp: false, fasterThanPercent: null, rank: null };
    }
    return standingOf(result.ms, result.gaveUp, DailyGameService.plausibleTimes(record, playerId));
  }

  todayView(playerId?: unknown): TodayView {
    const date = this.today();
    const record = this.record(date);
    const id = playerId === undefined ? null : DailyGameService.player(playerId);
    const result = id ? record.results[id] ?? null : null;
    return {
      puzzle: puzzleFor(date),
      serverTime: this.now(),
      nextPuzzleAt: dayStartMs(dayAfter(date)),
      you: {
        startedAt: id ? record.starts[id] ?? null : null,
        result,
        standing: id ? DailyGameService.standing(record, id) : null,
        challengeCode: id ? DailyGameService.ownChallenge(record, id) : null
      },
      stats: result ? DailyGameService.stats(record) : null
    };
  }

  /** Records the first time a player opens the puzzle. Later calls keep the first time. */
  start(playerId: unknown, puzzleId: unknown, network?: string): { startedAt: number; serverTime: number } {
    const id = DailyGameService.player(playerId);
    const date = this.playableDate(puzzleId);
    if (date !== this.today()) throw new DailyGameError('unknown_puzzle', 404, 'Start today’s puzzle instead');
    const record = this.record(date);
    const existing = record.starts[id];
    if (existing !== undefined) return { startedAt: existing, serverTime: this.now() };
    if (Object.keys(record.starts).length >= this.limits.maxPlayersPerDay) {
      throw new DailyGameError('day_full', 503, 'Today’s game has reached its player limit');
    }
    const perNetwork = this.limits.maxNewPlayersPerNetwork ?? 0;
    if (network && perNetwork > 0) {
      const networks = (record.networks ??= {});
      if ((networks[network] ?? 0) >= perNetwork) {
        throw new DailyGameError('rate_limited', 429, 'Too many new players from this network today');
      }
      networks[network] = (networks[network] ?? 0) + 1;
    }
    record.starts[id] = this.now();
    this.store.write(date, record);
    return { startedAt: record.starts[id], serverTime: this.now() };
  }

  private static ownChallenge(record: DayRecord, playerId: string): string | null {
    for (const [code, challenge] of Object.entries(record.challenges ?? {})) if (challenge.owner === playerId) return code;
    return null;
  }

  /**
   * Issues (or returns) this player's challenge for a puzzle they solved. The time comes from the
   * server's own record, so a link can never claim a time its owner did not get.
   */
  createChallenge(playerId: unknown, puzzleId: unknown, name: unknown): ChallengeView {
    const id = DailyGameService.player(playerId);
    const date = this.playableDate(puzzleId);
    const record = this.record(date);
    const result = record.results[id];
    if (!result || result.gaveUp || result.ms === null || result.ms < MIN_PLAUSIBLE_MS) {
      throw new DailyGameError('not_finished', 409, 'Solve the puzzle before challenging a friend');
    }
    const challenges = (record.challenges ??= {});
    let code = DailyGameService.ownChallenge(record, id);
    const cleanName = cleanChallengeName(name);
    if (code) {
      challenges[code] = { ...challenges[code], name: cleanName ?? challenges[code].name };
    } else {
      do code = challengeCode();
      while (challenges[code]);
      challenges[code] = { owner: id, ms: result.ms, name: cleanName, createdAt: this.now(), takers: {} };
    }
    this.store.write(date, record);
    return this.viewOf(code, date, record, id);
  }

  /**
   * What a challenge link shows. A viewer who has finished the same puzzle is counted as a taker,
   * so the owner sees how their friends did.
   */
  challenge(code: unknown, viewerId?: unknown): ChallengeView {
    if (typeof code !== 'string' || !CHALLENGE_CODE.test(code)) {
      throw new DailyGameError('unknown_challenge', 404, 'That challenge does not exist');
    }
    const viewer = viewerId === undefined || viewerId === null ? null : DailyGameService.player(viewerId);
    const today = this.today();
    for (const date of [today, dayBefore(today)]) {
      const record = this.store.read(date);
      const challenge = record?.challenges?.[code];
      if (!record || !challenge) continue;
      const result = viewer ? record.results[viewer] : undefined;
      if (viewer && viewer !== challenge.owner && result && !challenge.takers[viewer] &&
          Object.keys(challenge.takers).length < MAX_CHALLENGE_TAKERS) {
        challenge.takers[viewer] = { ms: result.ms, gaveUp: result.gaveUp };
        this.store.write(date, record);
      }
      return this.viewOf(code, date, record, viewer);
    }
    throw new DailyGameError('unknown_challenge', 404, 'That challenge has ended or does not exist');
  }

  private viewOf(code: string, date: string, record: DayRecord, viewer: string | null): ChallengeView {
    const challenge = record.challenges![code];
    const takers = Object.values(challenge.takers);
    const result = viewer ? record.results[viewer] : undefined;
    return {
      code,
      puzzleId: record.puzzleId,
      date,
      name: challenge.name,
      ms: challenge.ms,
      current: date === this.today(),
      you: viewer === challenge.owner ? 'owner' : viewer && challenge.takers[viewer] ? 'taker' : 'visitor',
      yourResult: result ? { ms: result.ms, gaveUp: result.gaveUp } : null,
      takers: takers.length,
      beatOwner: takers.filter(taker => !taker.gaveUp && taker.ms !== null && taker.ms < challenge.ms).length
    };
  }

  /** Remembers that the shared tally has taken this player's result, so it is not reported twice. */
  markTallied(playerId: string, puzzleId: string): void {
    const date = dateOfPuzzleId(puzzleId);
    const record = date ? this.store.read(date) : null;
    const result = record?.results[playerId];
    if (!date || !record || !result || result.tallied) return;
    record.results[playerId] = { ...result, tallied: true };
    this.store.write(date, record);
  }

  /**
   * Accepts a solved expression or a give-up. The first accepted result is final: sending again
   * returns it unchanged, so a retried request after a lost response is safe.
   */
  submit(playerId: unknown, puzzleId: unknown, answer: { expression?: unknown; gaveUp?: unknown }): ResultView {
    const id = DailyGameService.player(playerId);
    const date = this.playableDate(puzzleId);
    const record = this.record(date);
    const startedAt = record.starts[id];
    if (startedAt === undefined) throw new DailyGameError('not_started', 409, 'Start the puzzle first');

    if (!record.results[id]) {
      const gaveUp = answer.gaveUp === true;
      if (!gaveUp) {
        const check = checkAnswer(answer.expression, puzzleFor(date).numbers);
        if (!check.ok) {
          throw new DailyGameError('wrong_answer', 422, 'That expression does not solve the puzzle', check.problem);
        }
      }
      const elapsed = this.now() - startedAt;
      if (elapsed > MAX_SOLVE_MS) throw new DailyGameError('expired', 410, 'This start is too old to finish');
      record.results[id] = { ms: gaveUp ? null : Math.max(0, elapsed), gaveUp, at: this.now() };
      this.store.write(date, record);
    }

    return {
      result: record.results[id],
      standing: DailyGameService.standing(record, id) as PlayerStanding,
      stats: DailyGameService.stats(record)
    };
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.end(JSON.stringify(payload));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new DailyGameError('bad_request', 413, 'Request body is too large');
    chunks.push(buffer);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new DailyGameError('bad_request', 400, 'Body must be a JSON object');
}

/**
 * The Android app and a separately hosted web build call from another origin. Only origins the
 * operator listed in ORBIT_ALLOWED_ORIGINS get CORS headers; everyone else is same-origin only.
 */
function applyCors(request: IncomingMessage, response: ServerResponse, allowed: string[]): void {
  const origin = request.headers.origin;
  if (!origin || !allowed.includes(origin)) return;
  response.setHeader('access-control-allow-origin', origin);
  response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  response.setHeader('access-control-allow-headers', 'content-type');
  response.setHeader('access-control-max-age', '600');
  response.setHeader('vary', 'origin');
}

export const DAILY_GAME_PREFIX = '/api/daily-game/';

export interface DailyGameHandlerOptions {
  /** The new-player cap's key for a request on a puzzle day; undefined leaves the request uncapped. */
  networkFor?: (request: IncomingMessage, date: string) => string | undefined;
}

export function createDailyGameHandler(
  game: DailyGameService | SharedDailyGame,
  allowedOrigins: () => string[] = readAllowedOrigins,
  options: DailyGameHandlerOptions = {}
) {
  const shared = game instanceof SharedDailyGame ? game : new SharedDailyGame(game, null);
  return async function handleDailyGameRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith(DAILY_GAME_PREFIX)) return;
    const route = url.pathname.slice(DAILY_GAME_PREFIX.length);
    const allowed = allowedOrigins();
    applyCors(request, response, allowed);

    try {
      if (request.method === 'OPTIONS') {
        response.statusCode = isSameOrigin(request, allowed) ? 204 : 403;
        response.end();
        return;
      }
      if (!isSameOrigin(request, allowed)) {
        sendJson(response, 403, { error: 'Cross-origin request rejected', code: 'forbidden' });
        return;
      }
      if (route === 'today' && request.method === 'GET') {
        const player = url.searchParams.get('player');
        sendJson(response, 200, await shared.todayView(player ?? undefined));
        return;
      }
      if (route === 'start' && request.method === 'POST') {
        const body = await readJson(request);
        const date = dateOfPuzzleId(body.puzzleId);
        const network = date ? options.networkFor?.(request, date) : undefined;
        sendJson(response, 200, shared.service.start(body.playerId, body.puzzleId, network));
        return;
      }
      if (route === 'challenge' && request.method === 'POST') {
        const body = await readJson(request);
        sendJson(response, 200, shared.service.createChallenge(body.playerId, body.puzzleId, body.name));
        return;
      }
      if (route.startsWith('challenge/') && request.method === 'GET') {
        const player = url.searchParams.get('player');
        sendJson(response, 200, shared.service.challenge(route.slice('challenge/'.length), player ?? undefined));
        return;
      }
      if (route === 'result' && request.method === 'POST') {
        const body = await readJson(request);
        sendJson(response, 200, await shared.submit(body.playerId, body.puzzleId, body));
        return;
      }
      sendJson(response, 404, { error: 'Unknown daily game route', code: 'not_found' });
    } catch (error) {
      if (error instanceof DailyGameError) {
        sendJson(response, error.status, { error: error.message, code: error.code, problem: error.problem });
        return;
      }
      console.error('[daily-game]', error instanceof Error ? error.message : error);
      sendJson(response, 500, { error: 'Daily game is unavailable', code: 'server_error' });
    }
  };
}

/** Where day files live: DAILY_GAME_DATA_DIR, or `.data/daily-game` under the working directory. */
export function dailyGameDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.DAILY_GAME_DATA_DIR?.trim() || join(process.cwd(), '.data', 'daily-game'));
}

/** DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK, default MAX_NEW_PLAYERS_PER_NETWORK; 0 turns the cap off. */
export function newPlayersPerNetwork(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK?.trim();
  if (!raw) return MAX_NEW_PLAYERS_PER_NETWORK;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error('DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK must be a whole number');
  return value;
}

/** The handler a deployment runs, configured from the environment (see services/bridge/README.md). */
export function createConfiguredDailyGameHandler(env: NodeJS.ProcessEnv = process.env) {
  const directory = dailyGameDataDir(env);
  const service = new DailyGameService(new FileDailyGameStore(directory), Date.now, {
    ...DEFAULT_LIMITS,
    maxNewPlayersPerNetwork: newPlayersPerNetwork(env)
  });
  const salt = loadNetworkSalt(directory);
  const trustProxy = env.DAILY_GAME_TRUST_PROXY?.trim() === '1';
  return createDailyGameHandler(new SharedDailyGame(service, tallyFromEnv(env)), readAllowedOrigins, {
    networkFor: (request, date) => {
      const address = clientAddress(request, trustProxy);
      const network = address ? networkOf(address) : null;
      return network ? networkKey(network, date, salt) : undefined;
    }
  });
}

let sharedHandler: ReturnType<typeof createDailyGameHandler> | null = null;

/** The process-wide handler, created on first use. */
export function handleDailyGameRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  sharedHandler ??= createConfiguredDailyGameHandler();
  return sharedHandler(request, response);
}

export function dailyGamePlugin(): Plugin {
  const use = (middlewares: { use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void }) =>
    middlewares.use((request, response, next) => {
      if (!(request.url ?? '').startsWith(DAILY_GAME_PREFIX)) {
        next();
        return;
      }
      void handleDailyGameRequest(request, response).then(() => {
        if (!response.writableEnded) next();
      });
    });
  return {
    name: 'digitalmate-daily-game',
    configureServer(server) {
      use(server.middlewares);
    },
    configurePreviewServer(server) {
      use(server.middlewares);
    }
  };
}
