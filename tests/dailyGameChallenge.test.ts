import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DailyGameError,
  DailyGameService,
  MemoryDailyGameStore,
  cleanChallengeName,
  createDailyGameHandler
} from '../server/dailyGame';
import { puzzleFor, solve } from '../src/domain/dailyGame';
import { challengeCodeFrom, challengeLink } from '../src/transport/dailyGame';

const NOON = Date.parse('2026-12-02T04:00:00Z');
const PUZZLE = puzzleFor('2026-12-02');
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

function play(service: DailyGameService, time: ReturnType<typeof clock>, n: number, ms: number | 'give up') {
  service.start(player(n), PUZZLE.id);
  if (ms === 'give up') return service.submit(player(n), PUZZLE.id, { gaveUp: true });
  time.advance(ms);
  return service.submit(player(n), PUZZLE.id, { expression: ANSWER });
}

describe('challenge a friend', () => {
  it('issues a challenge with the server’s own time and one code per player', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    play(service, time, 1, 98_000);
    const first = service.createChallenge(player(1), PUZZLE.id, '  Mei  ');
    expect(first).toMatchObject({ puzzleId: PUZZLE.id, date: '2026-12-02', name: 'Mei', ms: 98_000, current: true, you: 'owner', takers: 0 });
    expect(first.code).toMatch(/^[a-z2-9]{8}$/);
    const again = service.createChallenge(player(1), PUZZLE.id, 'Mei Lin');
    expect([again.code, again.name, again.ms]).toEqual([first.code, 'Mei Lin', 98_000]);
    expect(service.todayView(player(1)).you.challengeCode).toBe(first.code);
    expect(service.todayView(player(2)).you.challengeCode).toBeNull();
  });

  it('only lets a player who solved the puzzle challenge others', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    expect(errorOf(() => service.createChallenge(player(1), PUZZLE.id, '')).code).toBe('not_finished');
    play(service, time, 2, 'give up');
    expect(errorOf(() => service.createChallenge(player(2), PUZZLE.id, '')).code).toBe('not_finished');
    play(service, time, 3, 500); // implausibly fast
    expect(errorOf(() => service.createChallenge(player(3), PUZZLE.id, '')).code).toBe('not_finished');
  });

  it('counts friends who finish and tells the owner how many beat them', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    play(service, time, 1, 60_000);
    const { code } = service.createChallenge(player(1), PUZZLE.id, 'Mei');

    // A friend opens the link before playing: shown, not counted.
    expect(service.challenge(code, player(2))).toMatchObject({ you: 'visitor', yourResult: null, takers: 0 });
    play(service, time, 2, 45_000);
    expect(service.challenge(code, player(2))).toMatchObject({ you: 'taker', yourResult: { ms: 45_000, gaveUp: false }, takers: 1, beatOwner: 1 });
    // Opening again does not count twice.
    expect(service.challenge(code, player(2)).takers).toBe(1);

    play(service, time, 3, 90_000);
    service.challenge(code, player(3));
    play(service, time, 4, 'give up');
    service.challenge(code, player(4));

    expect(service.challenge(code, player(1))).toMatchObject({ you: 'owner', takers: 3, beatOwner: 1 });
    expect(service.challenge(code)).toMatchObject({ you: 'visitor', takers: 3 });
  });

  it('stays readable the day after, then ends', () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    play(service, time, 1, 60_000);
    const { code } = service.createChallenge(player(1), PUZZLE.id, null);
    time.advance(86_400_000);
    expect(service.challenge(code, player(2))).toMatchObject({ current: false, date: '2026-12-02', name: null });
    time.advance(86_400_000);
    expect(errorOf(() => service.challenge(code, player(2))).code).toBe('unknown_challenge');
    expect(errorOf(() => service.challenge('../../etc')).status).toBe(404);
  });

  it('keeps names short and plain', () => {
    expect(cleanChallengeName('  Mei   Lin \u0000‮ ')).toBe('Mei Lin');
    expect(cleanChallengeName('x'.repeat(40))).toHaveLength(24);
    expect(cleanChallengeName('   ')).toBeNull();
    expect(cleanChallengeName(42)).toBeNull();
  });
});

describe('challenge HTTP routes', () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  it('creates and opens a challenge', async () => {
    const time = clock();
    const service = new DailyGameService(new MemoryDailyGameStore(), time.now);
    const handler = createDailyGameHandler(service, () => []);
    server = createServer((request, response) => void handler(request, response));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/daily-game`;
    play(service, time, 1, 75_000);

    const created = await fetch(`${base}/challenge`, {
      method: 'POST',
      body: JSON.stringify({ playerId: player(1), puzzleId: PUZZLE.id, name: 'Mei' })
    });
    expect(created.status).toBe(200);
    const { code } = (await created.json()) as { code: string };
    const opened = await fetch(`${base}/challenge/${code}?player=${player(2)}`);
    expect(await opened.json()).toMatchObject({ name: 'Mei', ms: 75_000, you: 'visitor' });
    const view = await (await fetch(`${base}/today?player=${player(1)}`)).json();
    expect(view.you.challengeCode).toBe(code);

    expect((await fetch(`${base}/challenge/zzzzzzzz`)).status).toBe(404);
    const early = await fetch(`${base}/challenge`, { method: 'POST', body: JSON.stringify({ playerId: player(5), puzzleId: PUZZLE.id }) });
    expect([early.status, (await early.json()).code]).toEqual([409, 'not_finished']);
  });
});

describe('challenge links', () => {
  it('reads only well-formed codes', () => {
    expect(challengeCodeFrom('?challenge=k7m2q9xr')).toBe('k7m2q9xr');
    expect(challengeCodeFrom('?challenge=K7M2Q9XR&x=1')).toBe('k7m2q9xr');
    expect(challengeCodeFrom('?challenge=<script>')).toBeNull();
    expect(challengeCodeFrom('')).toBeNull();
  });

  it('links to the web app, never to the Android app’s private origin', () => {
    expect(challengeLink('k7m2q9xr', 'https://mate.example.com')).toBe('https://mate.example.com/?challenge=k7m2q9xr');
    expect(challengeLink('k7m2q9xr', 'https://localhost')).toBeNull();
    expect(challengeLink('k7m2q9xr', 'capacitor://localhost')).toBeNull();
  });
});
