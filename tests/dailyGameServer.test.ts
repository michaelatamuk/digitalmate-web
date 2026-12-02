import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DailyGameError,
  DailyGameService,
  FileDailyGameStore,
  MemoryDailyGameStore,
  createDailyGameHandler
} from '../server/dailyGame';
import { puzzleFor, solve } from '../src/domain/dailyGame';

const NOON = Date.parse('2026-12-02T04:00:00Z'); // 12:00 in China
const TODAY = '2026-12-02';
const PUZZLE = puzzleFor(TODAY);
const ANSWER = solve(PUZZLE.numbers).solution as string;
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

describe('daily game service', () => {
  it('times a solve on the server clock and compares it with others', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    for (const [index, ms] of [20_000, 40_000, 60_000].entries()) {
      service.start(player(index), PUZZLE.id);
      time.advance(ms);
      service.submit(player(index), PUZZLE.id, { expression: ANSWER });
    }
    service.start(player(9), PUZZLE.id);
    time.advance(30_000);
    const view = service.submit(player(9), PUZZLE.id, { expression: ANSWER });
    expect(view.result.ms).toBe(30_000);
    expect(view.standing).toEqual({ solvedMs: 30_000, gaveUp: false, fasterThanPercent: 67, rank: 2 });
    expect(view.stats.solvers).toBe(4);
    expect(view.stats.medianMs).toBe(35_000);
  });

  it('hides everyone’s results until the player has finished', () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now);
    const before = service.todayView(player(1));
    expect(before.puzzle).toEqual(PUZZLE);
    expect(before.stats).toBeNull();
    expect(before.you).toEqual({ startedAt: null, result: null, standing: null, challengeCode: null });
    expect(before.nextPuzzleAt).toBe(Date.parse('2026-12-02T16:00:00Z'));
  });

  it('keeps the first start and the first result', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    const first = service.start(player(1), PUZZLE.id).startedAt;
    time.advance(5_000);
    expect(service.start(player(1), PUZZLE.id).startedAt).toBe(first);
    time.advance(5_000);
    const solved = service.submit(player(1), PUZZLE.id, { expression: ANSWER });
    time.advance(60_000);
    expect(service.submit(player(1), PUZZLE.id, { gaveUp: true }).result).toEqual(solved.result);
  });

  it('rejects a wrong answer without recording it', () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now);
    service.start(player(1), PUZZLE.id);
    const error = errorOf(() => service.submit(player(1), PUZZLE.id, { expression: '1 + 1' }));
    expect(error.code).toBe('wrong_answer');
    expect(error.problem).toBe('wrong_numbers');
    expect(service.todayView(player(1)).you.result).toBeNull();
  });

  it('requires a start, a valid player and a current puzzle', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    expect(errorOf(() => service.submit(player(1), PUZZLE.id, { expression: ANSWER })).code).toBe('not_started');
    expect(errorOf(() => service.start('short', PUZZLE.id)).code).toBe('bad_request');
    expect(errorOf(() => service.start(player(1), '24-2026-11-20')).code).toBe('unknown_puzzle');
    expect(errorOf(() => service.start(player(1), '24-2026-12-03')).code).toBe('unknown_puzzle');
  });

  it('lets a player finish yesterday’s puzzle after midnight but not start it', () => {
    const time = clock(Date.parse('2026-12-02T15:59:00Z'));
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    service.start(player(1), PUZZLE.id);
    time.advance(120_000);
    expect(service.todayView().puzzle.date).toBe('2026-12-03');
    expect(service.submit(player(1), PUZZLE.id, { expression: ANSWER }).result.ms).toBe(120_000);
    expect(errorOf(() => service.start(player(2), PUZZLE.id)).code).toBe('unknown_puzzle');
  });

  it('keeps implausibly fast times out of everyone’s statistics', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    service.start(player(1), PUZZLE.id);
    time.advance(500);
    const view = service.submit(player(1), PUZZLE.id, { expression: ANSWER });
    expect(view.stats.solvers).toBe(0);
    expect(view.standing.rank).toBeNull();
  });

  it('counts give-ups separately', () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now);
    service.start(player(1), PUZZLE.id);
    const view = service.submit(player(1), PUZZLE.id, { gaveUp: true });
    expect(view.result).toMatchObject({ ms: null, gaveUp: true });
    expect(view.stats).toMatchObject({ solvers: 0, gaveUp: 1 });
  });

  it('stops new players at the daily limit', () => {
    const service = new DailyGameService(new MemoryDailyGameStore(), clock().now, { maxPlayersPerDay: 2, retentionDays: 90 });
    service.start(player(1), PUZZLE.id);
    service.start(player(2), PUZZLE.id);
    expect(errorOf(() => service.start(player(3), PUZZLE.id)).code).toBe('day_full');
    expect(service.start(player(1), PUZZLE.id).startedAt).toBe(NOON);
  });
});

describe('file store', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('survives a restart and deletes days past retention', () => {
    const dir = mkdtempSync(join(tmpdir(), 'daily-game-'));
    dirs.push(dir);
    writeFileSync(join(dir, '2026-08-01.json'), JSON.stringify({ version: 1, puzzleId: '24-2026-08-01', starts: {}, results: {} }));
    const time = clock();
    const first = new DailyGameService(new FileDailyGameStore(dir), time.now);
    first.start(player(1), PUZZLE.id);
    time.advance(42_000);
    first.submit(player(1), PUZZLE.id, { expression: ANSWER });
    expect(readdirSync(dir)).toEqual([`${TODAY}.json`]);

    const restarted = new DailyGameService(new FileDailyGameStore(dir), time.now);
    expect(restarted.todayView(player(1)).you.result?.ms).toBe(42_000);
  });

  it('refuses to treat a damaged day file as empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'daily-game-'));
    dirs.push(dir);
    writeFileSync(join(dir, `${TODAY}.json`), '{ not json');
    const service = new DailyGameService(new FileDailyGameStore(dir), clock().now);
    expect(() => service.start(player(1), PUZZLE.id)).toThrow();
  });
});

describe('daily game HTTP routes', () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  async function listen(allowed: string[] = []) {
    const time = clock();
    const handler = createDailyGameHandler(new DailyGameService(new MemoryDailyGameStore(), time.now), () => allowed);
    server = createServer((request, response) => void handler(request, response));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { base, post, time };
  }

  it('plays a full game over HTTP', async () => {
    const { base, post, time } = await listen();
    const today = await (await fetch(`${base}/api/daily-game/today?player=${player(1)}`)).json();
    expect(today.puzzle.id).toBe(PUZZLE.id);
    expect((await post('/api/daily-game/start', { playerId: player(1), puzzleId: PUZZLE.id })).status).toBe(200);
    time.advance(15_000);
    const wrong = await post('/api/daily-game/result', { playerId: player(1), puzzleId: PUZZLE.id, expression: '1+1' });
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({ code: 'wrong_answer', problem: 'wrong_numbers' });
    const right = await post('/api/daily-game/result', { playerId: player(1), puzzleId: PUZZLE.id, expression: ANSWER });
    expect(right.status).toBe(200);
    expect((await right.json()).result.ms).toBe(15_000);
    const after = await (await fetch(`${base}/api/daily-game/today?player=${player(1)}`)).json();
    expect(after.stats.solvers).toBe(1);
  });

  it('rejects other origins and answers CORS only for allowed ones', async () => {
    const { post } = await listen(['https://localhost']);
    const foreign = await post('/api/daily-game/start', { playerId: player(1), puzzleId: PUZZLE.id }, { origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    const app = await post('/api/daily-game/start', { playerId: player(1), puzzleId: PUZZLE.id }, { origin: 'https://localhost' });
    expect(app.status).toBe(200);
    expect(app.headers.get('access-control-allow-origin')).toBe('https://localhost');
  });

  it('rejects bad bodies and unknown routes', async () => {
    const { base, post } = await listen();
    const big = await post('/api/daily-game/start', { playerId: player(1), puzzleId: PUZZLE.id, pad: 'x'.repeat(3_000) });
    expect(big.status).toBe(413);
    const notJson = await fetch(`${base}/api/daily-game/start`, { method: 'POST', body: '[1]' });
    expect(notJson.status).toBe(400);
    expect((await fetch(`${base}/api/daily-game/leaderboard`)).status).toBe(404);
  });
});
