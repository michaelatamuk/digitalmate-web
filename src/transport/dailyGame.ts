import { apiUrl } from '../lib/api';
import { liveBackendBase } from '../lib/liveBackend';
import { readStorage, writeStorage } from '../lib/storage';
import { checkAnswer, puzzleDate, puzzleFor } from '../domain/dailyGame';
import type { AnswerProblem, DailyPuzzle, DailyStats, PlayerStanding } from '../domain/dailyGame';

/**
 * Game of the day client.
 *
 * `shared` mode talks to the bridge server, which times the solve and compares it with everyone.
 * When no server answers, `local` mode still lets the player solve today's puzzle (the numbers are
 * derived from the date, so they are the same everywhere) and keeps their own history. Local mode
 * never shows or invents other players' results.
 */

export const DAILY_GAME_STORAGE_KEY = 'digitalmate.web.v2.dailyGame.v1';
const HISTORY_DAYS = 120;

export interface LocalDay {
  startedAt: number;
  ms: number | null;
  gaveUp: boolean;
  /** The result reached the server and counts in everyone's statistics. */
  shared: boolean;
}

export interface LocalGameState {
  playerId: string;
  days: Record<string, LocalDay>;
}

export interface DailyGameSession {
  mode: 'shared' | 'local';
  puzzle: DailyPuzzle;
  /** Server clock minus this device's clock, so the on-screen timer matches the server's. */
  clockOffsetMs: number;
  /** Start time on the server's clock (shared) or the device's (local); null before the first start. */
  startedAt: number | null;
  nextPuzzleAt: number;
  finished: LocalDay | null;
  standing: PlayerStanding | null;
  stats: DailyStats | null;
  /** Whose results `stats` covers: every DigitalMate player, or only this server's; null offline. */
  statsScope: StatsScope | null;
  /** The challenge this player issued for today's puzzle, if any. */
  challengeCode: string | null;
}

/** A friend's challenge, as the server reports it (see server/dailyGame.ts ChallengeView). */
export interface ChallengeView {
  code: string;
  puzzleId: string;
  date: string;
  name: string | null;
  ms: number;
  current: boolean;
  you: 'owner' | 'taker' | 'visitor';
  yourResult: { ms: number | null; gaveUp: boolean } | null;
  takers: number;
  beatOwner: number;
}

export const CHALLENGE_PARAM = 'challenge';
const CHALLENGE_CODE = /^[a-z2-9]{8}$/;

/** The challenge code in a link such as `https://app.example/?challenge=k7m2q9xr`, or null. */
export function challengeCodeFrom(search: string): string | null {
  const code = new URLSearchParams(search).get(CHALLENGE_PARAM)?.trim().toLowerCase() ?? '';
  return CHALLENGE_CODE.test(code) ? code : null;
}

/**
 * Where a friend can open a challenge: the configured server, which also serves the web app, or
 * this page's own origin on the web. Null inside the Android app without a server address, since
 * its https://localhost origin means nothing on another phone.
 */
export function challengeLink(code: string, origin: string = typeof window === 'undefined' ? '' : window.location.origin): string | null {
  const appShell = origin === 'https://localhost' || origin.startsWith('capacitor://');
  const base = liveBackendBase() || (appShell ? '' : origin);
  if (!base) return null;
  return `${base}/?${CHALLENGE_PARAM}=${encodeURIComponent(code)}`;
}

export type StatsScope = 'everyone' | 'this-server';

function scopeOf(value: unknown): StatsScope {
  return value === 'everyone' ? 'everyone' : 'this-server';
}

export type SubmitOutcome =
  | { ok: true; session: DailyGameSession }
  | { ok: false; problem: AnswerProblem | 'unavailable' };

type Fetch = typeof fetch;

export interface DailyGameDeps {
  fetch?: Fetch;
  now?: () => number;
  read?: () => LocalGameState | null;
  write?: (state: LocalGameState) => void;
}

function newPlayerId(): string {
  const random = globalThis.crypto;
  if (random && typeof random.randomUUID === 'function') return random.randomUUID().replace(/-/g, '');
  let id = '';
  while (id.length < 32) id += Math.floor(Math.random() * 36).toString(36);
  return id;
}

export function loadLocalState(read: () => LocalGameState | null = () => readStorage<LocalGameState | null>(DAILY_GAME_STORAGE_KEY, null)): LocalGameState {
  const stored = read();
  if (stored && typeof stored.playerId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(stored.playerId) && stored.days && typeof stored.days === 'object') {
    return stored;
  }
  return { playerId: newPlayerId(), days: {} };
}

function trimHistory(days: Record<string, LocalDay>): Record<string, LocalDay> {
  const keys = Object.keys(days).sort().slice(-HISTORY_DAYS);
  return Object.fromEntries(keys.map(key => [key, days[key]]));
}

/** Consecutive solved days ending today, or ending yesterday while today is still unsolved. */
export function streakOf(days: Record<string, LocalDay>, today: string): number {
  const solved = (date: string) => {
    const day = days[date];
    return Boolean(day && !day.gaveUp && day.ms !== null);
  };
  const previous = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  let cursor = solved(today) ? today : previous(today);
  let streak = 0;
  while (solved(cursor)) {
    streak += 1;
    cursor = previous(cursor);
  }
  return streak;
}

function nextLocalPuzzleAt(date: string): number {
  return Date.parse(`${date}T00:00:00+08:00`) + 86_400_000;
}

export class DailyGameClient {
  private readonly fetchImpl: Fetch;
  private readonly now: () => number;
  private readonly writeState: (state: LocalGameState) => void;
  state: LocalGameState;

  constructor(deps: DailyGameDeps = {}) {
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
    this.writeState = deps.write ?? (state => writeStorage(DAILY_GAME_STORAGE_KEY, state));
    this.state = loadLocalState(deps.read);
    this.save();
  }

  private save(): void {
    this.state = { ...this.state, days: trimHistory(this.state.days) };
    this.writeState(this.state);
  }

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.fetchImpl(apiUrl(path), {
      ...init,
      headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      signal: init?.signal ?? AbortSignal.timeout(8_000)
    });
    const payload = (await response.json().catch(() => null)) as (T & { code?: string; problem?: AnswerProblem }) | null;
    if (!response.ok || !payload) {
      const error = new Error(`Daily game HTTP ${response.status}`) as Error & { status?: number; problem?: AnswerProblem };
      error.status = response.status;
      error.problem = payload?.problem;
      throw error;
    }
    return payload;
  }

  private localSession(): DailyGameSession {
    const date = puzzleDate(this.now());
    const day = this.state.days[date] ?? null;
    return {
      mode: 'local',
      puzzle: puzzleFor(date),
      clockOffsetMs: 0,
      startedAt: day?.startedAt ?? null,
      nextPuzzleAt: nextLocalPuzzleAt(date),
      finished: day && (day.ms !== null || day.gaveUp) ? day : null,
      standing: null,
      stats: null,
      statsScope: null,
      challengeCode: null
    };
  }

  streak(): number {
    return streakOf(this.state.days, puzzleDate(this.now()));
  }

  /** Today's game: from the server when one answers, otherwise local. */
  async open(): Promise<DailyGameSession> {
    try {
      const view = await this.call<{
        puzzle: DailyPuzzle;
        serverTime: number;
        nextPuzzleAt: number;
        you: {
          startedAt: number | null;
          result: { ms: number | null; gaveUp: boolean } | null;
          standing: PlayerStanding | null;
          challengeCode?: string | null;
        };
        stats: DailyStats | null;
        statsScope?: StatsScope;
      }>(`/api/daily-game/today?player=${encodeURIComponent(this.state.playerId)}`);
      if (!view?.puzzle?.id || !Array.isArray(view.puzzle.numbers)) throw new Error('Unexpected daily game payload');
      const date = view.puzzle.date;
      const local = this.state.days[date];
      let finished: LocalDay | null = null;
      if (view.you.result) {
        finished = { startedAt: view.you.startedAt ?? local?.startedAt ?? 0, ms: view.you.result.ms, gaveUp: view.you.result.gaveUp, shared: true };
        this.state.days[date] = finished;
        this.save();
      }
      return {
        mode: 'shared',
        puzzle: view.puzzle,
        clockOffsetMs: view.serverTime - this.now(),
        startedAt: view.you.startedAt,
        nextPuzzleAt: view.nextPuzzleAt,
        finished,
        standing: view.you.standing,
        stats: view.stats,
        statsScope: view.stats ? scopeOf(view.statsScope) : null,
        challengeCode: view.you.challengeCode ?? null
      };
    } catch {
      return this.localSession();
    }
  }

  /** Issues this player's challenge for a puzzle they solved; the server copies the judged time. */
  async createChallenge(session: DailyGameSession, name: string): Promise<ChallengeView> {
    const view = await this.call<ChallengeView>('/api/daily-game/challenge', {
      method: 'POST',
      body: JSON.stringify({ playerId: this.state.playerId, puzzleId: session.puzzle.id, name })
    });
    if (!view || typeof view.code !== 'string') throw new Error('Unexpected challenge payload');
    return view;
  }

  /** A challenge as this player sees it; null when it has ended, does not exist or cannot be reached. */
  async openChallenge(code: string): Promise<ChallengeView | null> {
    try {
      const view = await this.call<ChallengeView>(
        `/api/daily-game/challenge/${encodeURIComponent(code)}?player=${encodeURIComponent(this.state.playerId)}`
      );
      return view && typeof view.ms === 'number' ? view : null;
    } catch {
      return null;
    }
  }

  async start(session: DailyGameSession): Promise<DailyGameSession> {
    if (session.startedAt !== null) return session;
    const date = session.puzzle.date;
    if (session.mode === 'shared') {
      try {
        const started = await this.call<{ startedAt: number; serverTime: number }>('/api/daily-game/start', {
          method: 'POST',
          body: JSON.stringify({ playerId: this.state.playerId, puzzleId: session.puzzle.id })
        });
        this.state.days[date] = { startedAt: started.startedAt, ms: null, gaveUp: false, shared: false };
        this.save();
        return { ...session, startedAt: started.startedAt, clockOffsetMs: started.serverTime - this.now() };
      } catch {
        // Fall through to a local game; this result will not be compared with others.
      }
    }
    const startedAt = this.now();
    this.state.days[date] = { startedAt, ms: null, gaveUp: false, shared: false };
    this.save();
    return { ...this.localSession(), startedAt };
  }

  /** Checks the answer here first, then lets the server judge and time it in shared mode. */
  async submit(session: DailyGameSession, answer: { expression: string } | { gaveUp: true }): Promise<SubmitOutcome> {
    if ('expression' in answer) {
      const check = checkAnswer(answer.expression, session.puzzle.numbers);
      if (!check.ok) return { ok: false, problem: check.problem ?? 'syntax' };
    }
    const date = session.puzzle.date;
    const startedAt = session.startedAt ?? this.now();
    const gaveUp = 'gaveUp' in answer;

    if (session.mode === 'shared') {
      try {
        const view = await this.call<{ result: { ms: number | null; gaveUp: boolean }; standing: PlayerStanding; stats: DailyStats; statsScope?: StatsScope }>(
          '/api/daily-game/result',
          {
            method: 'POST',
            body: JSON.stringify({ playerId: this.state.playerId, puzzleId: session.puzzle.id, ...answer })
          }
        );
        const finished: LocalDay = { startedAt, ms: view.result.ms, gaveUp: view.result.gaveUp, shared: true };
        this.state.days[date] = finished;
        this.save();
        return { ok: true, session: { ...session, finished, standing: view.standing, stats: view.stats, statsScope: scopeOf(view.statsScope) } };
      } catch (error) {
        const problem = (error as { problem?: AnswerProblem }).problem;
        if (problem) return { ok: false, problem };
        // The server could not be reached: keep the player's own result locally.
      }
    }

    const finished: LocalDay = {
      startedAt,
      ms: gaveUp ? null : Math.max(0, this.now() + session.clockOffsetMs - startedAt),
      gaveUp,
      shared: false
    };
    this.state.days[date] = finished;
    this.save();
    return { ok: true, session: { ...session, mode: 'local', finished, standing: null, stats: null, statsScope: null } };
  }
}

export interface DailyGameHomeStatus {
  solvedMs: number | null;
  gaveUp: boolean;
  started: boolean;
  streak: number;
}

/** What the home card shows, from this device's history only; no network call. */
export function dailyGameHomeStatus(now: number = Date.now()): DailyGameHomeStatus {
  const state = loadLocalState();
  const today = puzzleDate(now);
  const day = state.days[today];
  return {
    solvedMs: day && !day.gaveUp ? day.ms : null,
    gaveUp: Boolean(day?.gaveUp),
    started: Boolean(day),
    streak: streakOf(state.days, today)
  };
}
