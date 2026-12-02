import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DailyGameService, MemoryDailyGameStore, createDailyGameHandler } from '../server/dailyGame';
import { puzzleFor, solve } from '../src/domain/dailyGame';
import { DailyGameClient, streakOf } from '../src/transport/dailyGame';
import type { LocalGameState } from '../src/transport/dailyGame';

const NOON = Date.parse('2026-12-02T04:00:00Z');
const PUZZLE = puzzleFor('2026-12-02');
const ANSWER = solve(PUZZLE.numbers).solution as string;

function memory(initial: LocalGameState | null = null) {
  let state = initial;
  return { read: () => state, write: (next: LocalGameState) => (state = structuredClone(next)), get: () => state };
}

let server: Server | null = null;
afterEach(async () => {
  await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

async function bridge(now: () => number) {
  const handler = createDailyGameHandler(new DailyGameService(new MemoryDailyGameStore(), now), () => []);
  server = createServer((request, response) => void handler(request, response));
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  const fetchAt: typeof fetch = (input, init) => fetch(`${base}${String(input)}`, init);
  return fetchAt;
}

describe('daily game client', () => {
  it('plays against the server and gets everyone’s results', async () => {
    let now = NOON;
    const fetchAt = await bridge(() => now);
    const storage = memory();
    const client = new DailyGameClient({ fetch: fetchAt, now: () => now, ...storage });

    let session = await client.open();
    expect(session.mode).toBe('shared');
    expect(session.puzzle).toEqual(PUZZLE);
    session = await client.start(session);
    expect(session.startedAt).toBe(NOON);

    now += 25_000;
    const wrong = await client.submit(session, { expression: '1 + 2' });
    expect(wrong).toEqual({ ok: false, problem: 'wrong_numbers' });

    const outcome = await client.submit(session, { expression: ANSWER });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.session.finished).toMatchObject({ ms: 25_000, shared: true });
    expect(outcome.session.stats?.solvers).toBe(1);
    expect(client.streak()).toBe(1);

    // A fresh install of the same player sees the finished result straight away.
    const reopened = await new DailyGameClient({ fetch: fetchAt, now: () => now, ...memory(storage.get()) }).open();
    expect(reopened.finished?.ms).toBe(25_000);
    expect(reopened.stats?.solvers).toBe(1);
  });

  it('plays offline without inventing anyone else’s results', async () => {
    let now = NOON;
    const offline: typeof fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    const client = new DailyGameClient({ fetch: offline, now: () => now, ...memory() });
    let session = await client.open();
    expect(session.mode).toBe('local');
    expect(session.puzzle).toEqual(PUZZLE);
    session = await client.start(session);
    now += 61_000;
    const outcome = await client.submit(session, { expression: ANSWER });
    expect(outcome.ok && outcome.session.finished).toMatchObject({ ms: 61_000, shared: false });
    expect(outcome.ok && outcome.session.stats).toBeNull();
    expect(outcome.ok && outcome.session.standing).toBeNull();
  });

  it('keeps one anonymous player id per install', () => {
    const storage = memory();
    const first = new DailyGameClient({ fetch: () => Promise.reject(new Error('offline')), ...storage });
    const second = new DailyGameClient({ fetch: () => Promise.reject(new Error('offline')), ...memory(storage.get()) });
    expect(first.state.playerId).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(second.state.playerId).toBe(first.state.playerId);
  });
});

describe('streaks', () => {
  const day = (ms: number | null, gaveUp = false) => ({ startedAt: 0, ms, gaveUp, shared: true });

  it('counts consecutive solved days and survives an unsolved today', () => {
    const days = { '2026-11-30': day(1), '2026-12-01': day(1), '2026-12-02': day(1) };
    expect(streakOf(days, '2026-12-02')).toBe(3);
    expect(streakOf({ '2026-11-30': day(1), '2026-12-01': day(1) }, '2026-12-02')).toBe(2);
    expect(streakOf({ ...days, '2026-12-01': day(null, true) }, '2026-12-02')).toBe(1);
    expect(streakOf({}, '2026-12-02')).toBe(0);
  });
});
