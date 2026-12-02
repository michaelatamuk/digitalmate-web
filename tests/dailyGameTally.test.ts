import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DailyGameError,
  DailyGameService,
  MemoryDailyGameStore,
  createDailyGameHandler,
  newPlayersPerNetwork
} from '../server/dailyGame';
import {
  HttpTally,
  SharedDailyGame,
  TallyUnavailable,
  clientAddress,
  loadNetworkSalt,
  networkKey,
  networkOf,
  tallyFromEnv,
  tallyKey
} from '../server/dailyGameTally';
import { MIN_PLAUSIBLE_MS, puzzleFor, solve, standingOf, summarize } from '../src/domain/dailyGame';

const NOON = Date.parse('2026-12-02T04:00:00Z');
const PUZZLE = puzzleFor('2026-12-02');
const ANSWER = solve(PUZZLE.numbers).solution as string;
const TOKEN = 't'.repeat(40);
const player = (n: number) => `player${String(n).padStart(12, '0')}`;

function clock(start = NOON) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

function errorOf(run: () => unknown): DailyGameError {
  try {
    run();
  } catch (error) {
    if (error instanceof DailyGameError) return error;
    throw error;
  }
  throw new Error('Expected a DailyGameError');
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

async function listen(handler: (request: IncomingMessage, response: import('node:http').ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A stand-in for DigitalMate's tally service with the same routes and answers (daily-game-v1 DG-C4). */
async function fakeTally() {
  const results = new Map<string, Map<string, { ms: number | null; gave_up: boolean }>>();
  const state = { down: false, calls: [] as string[] };
  const answer = (puzzle: string, key: string) => {
    const day = results.get(puzzle) ?? new Map();
    const plausible = (ms: number | null) => ms !== null && ms >= MIN_PLAUSIBLE_MS;
    const times = [...day.values()].filter(entry => plausible(entry.ms)).map(entry => entry.ms as number);
    const stats = summarize(puzzle, times, [...day.values()].filter(entry => entry.gave_up).length);
    const own = day.get(key)!;
    const others = [...day.entries()].filter(([id, entry]) => id !== key && plausible(entry.ms)).map(([, entry]) => entry.ms as number);
    const standing = own.gave_up || plausible(own.ms) ? standingOf(own.ms, own.gave_up, others) : { fasterThanPercent: null, rank: null };
    return {
      stats: { solvers: stats.solvers, gave_up: stats.gaveUp, median_ms: stats.medianMs, bucket_seconds: stats.bucketSeconds, buckets: stats.buckets },
      standing: { faster_than_percent: standing.fasterThanPercent, rank: standing.rank }
    };
  };
  const base = await listen((request, response) => {
    const send = (status: number, body: unknown) => {
      response.statusCode = status;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(body));
    };
    state.calls.push(`${request.method} ${request.url}`);
    if (state.down) return send(503, { code: 'down' });
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { code: 'unauthenticated' });
    const match = /^\/daily-game\/v1\/([^/]+)\/players\/([0-9a-f]{64})$/.exec(request.url ?? '');
    if (!match) return send(404, { code: 'not_found' });
    const [, puzzle, key] = match;
    if (request.method === 'GET') {
      return results.get(puzzle)?.has(key) ? send(200, answer(puzzle, key)) : send(404, { code: 'not_reported' });
    }
    let body = '';
    request.on('data', chunk => (body += chunk));
    request.on('end', () => {
      const parsed = JSON.parse(body) as { solved_ms: number | null; gave_up: boolean };
      const day = results.get(puzzle) ?? new Map();
      results.set(puzzle, day);
      if (!day.has(key)) day.set(key, { ms: parsed.solved_ms, gave_up: parsed.gave_up });
      send(200, answer(puzzle, key));
    });
  });
  return { base, state, results };
}

describe('network keys', () => {
  it('groups IPv6 by /64 and unwraps IPv4-mapped addresses', () => {
    expect(networkOf('203.0.113.7')).toBe('203.0.113.7');
    expect(networkOf('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe('2001:0db8:0001:0002::/64');
    expect(networkOf('2001:db8:1:2:bbbb:cccc:dddd:eeee')).toBe('2001:0db8:0001:0002::/64');
    expect(networkOf('2001:db8::1')).toBe('2001:0db8:0000:0000::/64');
    expect(networkOf('not an address')).toBeNull();
  });

  it('trusts the forwarded address only behind a configured proxy', () => {
    const request = { headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' }, socket: { remoteAddress: '10.0.0.5' } } as unknown as IncomingMessage;
    expect(clientAddress(request, false)).toBe('10.0.0.5');
    expect(clientAddress(request, true)).toBe('203.0.113.9');
  });

  it('stores salted per-day hashes, never addresses, with a salt kept across restarts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'daily-game-salt-'));
    try {
      const salt = loadNetworkSalt(dir);
      expect(loadNetworkSalt(dir).equals(salt)).toBe(true);
      expect(readFileSync(join(dir, 'network-salt'), 'utf8')).toMatch(/^[0-9a-f]{64}$/);
      const key = networkKey('203.0.113.7', '2026-12-02', salt);
      expect(key).toMatch(/^[0-9a-f]{32}$/);
      expect(key).not.toContain('203');
      expect(networkKey('203.0.113.7', '2026-12-03', salt)).not.toBe(key);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads the cap from the environment', () => {
    expect(newPlayersPerNetwork({})).toBe(50);
    expect(newPlayersPerNetwork({ DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK: '0' })).toBe(0);
    expect(() => newPlayersPerNetwork({ DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK: '-1' })).toThrow();
  });
});

describe('new players per network', () => {
  const limits = { maxPlayersPerDay: 1_000, retentionDays: 90, maxNewPlayersPerNetwork: 2 };

  it('stops a network adding more new players, but never a returning one', () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now, limits);
    service.start(player(1), PUZZLE.id, 'net-a');
    service.start(player(2), PUZZLE.id, 'net-a');
    const error = errorOf(() => service.start(player(3), PUZZLE.id, 'net-a'));
    expect([error.code, error.status]).toEqual(['rate_limited', 429]);
    expect(service.start(player(1), PUZZLE.id, 'net-a').startedAt).toBe(NOON);
    expect(service.start(player(3), PUZZLE.id, 'net-b').startedAt).toBe(NOON);
    expect(service.start(player(4), PUZZLE.id).startedAt).toBe(NOON); // no key, no cap
  });

  it('can be turned off', () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now, { ...limits, maxNewPlayersPerNetwork: 0 });
    for (let n = 0; n < 5; n += 1) service.start(player(n), PUZZLE.id, 'net-a');
  });

  it('drops the network counts once their day can no longer gain players', () => {
    const store = new MemoryDailyGameStore();
    const time = clock();
    new DailyGameService(store, time.now, limits).start(player(1), PUZZLE.id, 'net-a');
    expect(store.read('2026-12-02')?.networks).toEqual({ 'net-a': 1 });
    time.advance(2 * 86_400_000);
    new DailyGameService(store, time.now, limits).todayView();
    expect(store.read('2026-12-02')?.networks).toBeUndefined();
    expect(store.read('2026-12-02')?.starts[player(1)]).toBe(NOON);
  });

  it('answers 429 over HTTP', async () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now, { ...limits, maxNewPlayersPerNetwork: 1 });
    const handler = createDailyGameHandler(service, () => [], { networkFor: () => 'same-network' });
    const base = await listen((request, response) => void handler(request, response));
    const start = (n: number) =>
      fetch(`${base}/api/daily-game/start`, { method: 'POST', body: JSON.stringify({ playerId: player(n), puzzleId: PUZZLE.id }) });
    expect((await start(1)).status).toBe(200);
    const refused = await start(2);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'rate_limited' });
  });
});

describe('shared tally client', () => {
  it('reports, reads back and translates the tally’s answer', async () => {
    const { base } = await fakeTally();
    const tally = new HttpTally(base, TOKEN);
    const result = { ms: 30_000, gaveUp: false, at: NOON };
    expect(await tally.read(tallyKey(player(1)), PUZZLE.id, result)).toBeNull();
    await tally.report(tallyKey(player(2)), PUZZLE.id, { ms: 20_000, gaveUp: false, at: NOON });
    const answer = await tally.report(tallyKey(player(1)), PUZZLE.id, result);
    expect(answer.stats).toMatchObject({ puzzleId: PUZZLE.id, solvers: 2, gaveUp: 0, medianMs: 25_000 });
    expect(answer.standing).toEqual({ solvedMs: 30_000, gaveUp: false, fasterThanPercent: 0, rank: 2 });
    expect((await tally.read(tallyKey(player(1)), PUZZLE.id, result))?.stats.solvers).toBe(2);
  });

  it('treats a wrong token, an error or no answer as unavailable', async () => {
    const { base, state } = await fakeTally();
    const result = { ms: 30_000, gaveUp: false, at: NOON };
    await expect(new HttpTally(base, 'x'.repeat(40)).report(tallyKey(player(1)), PUZZLE.id, result)).rejects.toBeInstanceOf(TallyUnavailable);
    state.down = true;
    await expect(new HttpTally(base, TOKEN).report(tallyKey(player(1)), PUZZLE.id, result)).rejects.toBeInstanceOf(TallyUnavailable);
    await expect(new HttpTally('http://127.0.0.1:9', TOKEN, fetch, 1_000).read(tallyKey(player(1)), PUZZLE.id, result)).rejects.toBeInstanceOf(TallyUnavailable);
  });

  it('is configured only with an address and a long enough token', () => {
    expect(tallyFromEnv({})).toBeNull();
    expect(() => tallyFromEnv({ DAILY_GAME_TALLY_URL: 'https://tally.example' })).toThrow();
    expect(() => tallyFromEnv({ DAILY_GAME_TALLY_URL: 'ftp://tally.example', DAILY_GAME_TALLY_TOKEN: TOKEN })).toThrow();
    expect(tallyFromEnv({ DAILY_GAME_TALLY_URL: 'https://tally.example/', DAILY_GAME_TALLY_TOKEN: TOKEN })).toBeInstanceOf(HttpTally);
    expect(tallyKey(player(1))).toMatch(/^[0-9a-f]{64}$/);
    expect(tallyKey(player(1))).not.toBe(tallyKey(player(2)));
  });
});

describe('one leaderboard for everyone', () => {
  it('shows everyone’s statistics, including HarmonyOS players already in the tally', async () => {
    const { base, results, state } = await fakeTally();
    // Two HarmonyOS players reported by their sandboxes.
    results.set(PUZZLE.id, new Map([['a'.repeat(64), { ms: 10_000, gave_up: false }], ['b'.repeat(64), { ms: 50_000, gave_up: false }]]));
    const time = clock();
    const store = new MemoryDailyGameStore();
    const game = new SharedDailyGame(new DailyGameService(store, time.now), new HttpTally(base, TOKEN), () => {});
    game.service.start(player(1), PUZZLE.id);
    time.advance(30_000);
    const done = await game.submit(player(1), PUZZLE.id, { expression: ANSWER });
    expect(done.statsScope).toBe('everyone');
    expect(done.stats.solvers).toBe(3);
    expect(done.standing).toMatchObject({ solvedMs: 30_000, rank: 2, fasterThanPercent: 50 });
    expect(done.result).toEqual({ ms: 30_000, gaveUp: false, at: NOON + 30_000 });
    expect(store.read('2026-12-02')?.results[player(1)].tallied).toBe(true);

    const reopened = await game.todayView(player(1));
    expect([reopened.statsScope, reopened.stats?.solvers]).toEqual(['everyone', 3]);
    expect(state.calls.filter(call => call.startsWith('PUT'))).toHaveLength(1);
  });

  it('falls back to this server’s statistics and reports later when the tally is down', async () => {
    const { base, state } = await fakeTally();
    state.down = true;
    const time = clock();
    const store = new MemoryDailyGameStore();
    const game = new SharedDailyGame(new DailyGameService(store, time.now), new HttpTally(base, TOKEN), () => {});
    game.service.start(player(1), PUZZLE.id);
    time.advance(42_000);
    const done = await game.submit(player(1), PUZZLE.id, { expression: ANSWER });
    expect([done.statsScope, done.stats.solvers, done.result.ms]).toEqual(['this-server', 1, 42_000]);
    expect(store.read('2026-12-02')?.results[player(1)].tallied).toBeUndefined();

    state.down = false;
    const later = await game.todayView(player(1));
    expect([later.statsScope, later.stats?.solvers]).toEqual(['everyone', 1]);
    expect(store.read('2026-12-02')?.results[player(1)].tallied).toBe(true);
  });

  it('without a tally behaves exactly as before', async () => {
    const time = clock();
    const game = new SharedDailyGame(new DailyGameService(new MemoryDailyGameStore(), time.now), null);
    game.service.start(player(1), PUZZLE.id);
    time.advance(15_000);
    const done = await game.submit(player(1), PUZZLE.id, { expression: ANSWER });
    expect([done.statsScope, done.stats.solvers]).toEqual(['this-server', 1]);
    expect((await game.todayView(player(9))).stats).toBeNull();
  });
});
