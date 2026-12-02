/**
 * Game of the day: the 24 game.
 *
 * Four numbers from 1 to 13. Combine all four, each exactly once, with + − × ÷ and brackets so the
 * result is 24. Every player gets the same four numbers on the same day.
 *
 * Pure functions only, shared by the app and the bridge server. The server never trusts the app:
 * it derives the day's numbers itself and checks every submitted expression with `checkAnswer`.
 */

export const TARGET = 24;
export const MIN_NUMBER = 1;
export const MAX_NUMBER = 13;
/** The puzzle day turns over at midnight in China (UTC+8, no daylight saving). */
export const PUZZLE_UTC_OFFSET_HOURS = 8;
/** Solve times faster than this are not humanly possible and are kept out of everyone's statistics. */
export const MIN_PLAUSIBLE_MS = 2_000;
/** A result submitted later than this after its start is not a solve time any more. */
export const MAX_SOLVE_MS = 24 * 60 * 60 * 1_000;
export const MAX_EXPRESSION_CHARS = 64;

export type Difficulty = 'easy' | 'medium' | 'hard';

export interface DailyPuzzle {
  /** Stable id shared by every client and the server, e.g. `24-2026-12-02`. */
  id: string;
  /** Puzzle day in China time, `YYYY-MM-DD`. */
  date: string;
  /** Sorted ascending. */
  numbers: [number, number, number, number];
  difficulty: Difficulty;
}

// ---------------------------------------------------------------------------------------------
// Exact arithmetic. 8 / (3 − 8 / 3) = 24 only works with fractions, so floats are never used.

interface Fraction {
  n: number;
  d: number;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x || 1;
}

function fraction(n: number, d = 1): Fraction {
  if (d === 0) throw new Error('Division by zero');
  const sign = d < 0 ? -1 : 1;
  const divisor = gcd(n, d);
  return { n: (sign * n) / divisor, d: Math.abs(d) / divisor };
}

const add = (a: Fraction, b: Fraction) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const subtract = (a: Fraction, b: Fraction) => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
const multiply = (a: Fraction, b: Fraction) => fraction(a.n * b.n, a.d * b.d);
const divide = (a: Fraction, b: Fraction) => fraction(a.n * b.d, a.d * b.n);
const isTarget = (value: Fraction) => value.d === 1 && value.n === TARGET;

// ---------------------------------------------------------------------------------------------
// Solver

interface Term {
  value: Fraction;
  text: string;
  /** Every result on the way to this term, including itself, was a positive whole number. */
  simple: boolean;
}

export interface SolveReport {
  /** Number of solving paths, counting each order of operations. */
  paths: number;
  /** Paths whose every step is a positive whole number: the routes a player is likely to find. */
  simplePaths: number;
  /** One readable solution, a simple one when there is one, or null when there is none. */
  solution: string | null;
}

function combine(a: Term, b: Term): Term[] {
  const results: Term[] = [];
  const push = (value: Fraction, text: string) =>
    results.push({ value, text, simple: a.simple && b.simple && value.d === 1 && value.n > 0 });
  push(add(a.value, b.value), `(${a.text} + ${b.text})`);
  push(multiply(a.value, b.value), `(${a.text} × ${b.text})`);
  push(subtract(a.value, b.value), `(${a.text} − ${b.text})`);
  push(subtract(b.value, a.value), `(${b.text} − ${a.text})`);
  if (b.value.n !== 0) push(divide(a.value, b.value), `(${a.text} ÷ ${b.text})`);
  if (a.value.n !== 0) push(divide(b.value, a.value), `(${b.text} ÷ ${a.text})`);
  return results;
}

function stripOuterBrackets(text: string): string {
  if (!text.startsWith('(') || !text.endsWith(')')) return text;
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') depth -= 1;
    if (depth === 0 && index < text.length - 1) return text;
  }
  return text.slice(1, -1);
}

export function solve(numbers: readonly number[]): SolveReport {
  const report: SolveReport = { paths: 0, simplePaths: 0, solution: null };
  let simpleSolution: string | null = null;

  const search = (terms: Term[]) => {
    if (terms.length === 1) {
      if (isTarget(terms[0].value)) {
        report.paths += 1;
        report.solution ??= terms[0].text;
        if (terms[0].simple) {
          report.simplePaths += 1;
          simpleSolution ??= terms[0].text;
        }
      }
      return;
    }
    for (let i = 0; i < terms.length; i += 1) {
      for (let j = i + 1; j < terms.length; j += 1) {
        const rest = terms.filter((_, index) => index !== i && index !== j);
        for (const next of combine(terms[i], terms[j])) search([...rest, next]);
      }
    }
  };

  search(numbers.map(value => ({ value: fraction(value), text: String(value), simple: true })));
  const chosen = simpleSolution ?? report.solution;
  report.solution = chosen ? stripOuterBrackets(chosen) : null;
  return report;
}

/**
 * Of the 1,820 hands, 1,362 can make 24. Only 16 of them need a fraction on the way (1 5 5 5,
 * 3 3 7 7 …); every other one has a route of positive whole-number steps. Difficulty counts those
 * simple routes: 2 or fewer (or a fraction needed) is hard, 3 to 10 medium, more is easy.
 */
export function difficultyOf(report: SolveReport): Difficulty | null {
  if (report.paths === 0) return null;
  if (report.simplePaths <= 2) return 'hard';
  if (report.simplePaths <= 10) return 'medium';
  return 'easy';
}

// ---------------------------------------------------------------------------------------------
// The day's puzzle

/** Monday and Tuesday are easy, Wednesday to Friday medium, the weekend hard. */
const WEEKDAY_DIFFICULTY: Difficulty[] = ['hard', 'easy', 'easy', 'medium', 'medium', 'medium', 'hard'];

/** `YYYY-MM-DD` of the puzzle day that contains `timeMs`. */
export function puzzleDate(timeMs: number): string {
  return new Date(timeMs + PUZZLE_UTC_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);
}

export function isPuzzleDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function puzzleIdFor(date: string): string {
  return `24-${date}`;
}

export function dateOfPuzzleId(id: unknown): string | null {
  if (typeof id !== 'string' || !id.startsWith('24-')) return null;
  const date = id.slice(3);
  return isPuzzleDate(date) ? date : null;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

/** mulberry32: small, fast and identical in every JavaScript runtime. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bump when the generator changes, so a changed puzzle can never share an id with an old one. */
export const GENERATOR_VERSION = 1;

export function puzzleFor(date: string): DailyPuzzle {
  if (!isPuzzleDate(date)) throw new Error('Puzzle date must be YYYY-MM-DD');
  const wanted = WEEKDAY_DIFFICULTY[new Date(`${date}T00:00:00Z`).getUTCDay()];
  const random = seededRandom(hashString(`digitalmate-24|v${GENERATOR_VERSION}|${date}`));
  const draw = () => MIN_NUMBER + Math.floor(random() * (MAX_NUMBER - MIN_NUMBER + 1));
  let fallback: DailyPuzzle | null = null;
  for (let attempt = 0; attempt < 5_000; attempt += 1) {
    const numbers = [draw(), draw(), draw(), draw()].sort((a, b) => a - b) as DailyPuzzle['numbers'];
    const difficulty = difficultyOf(solve(numbers));
    if (!difficulty) continue;
    const puzzle: DailyPuzzle = { id: puzzleIdFor(date), date, numbers, difficulty };
    if (difficulty === wanted) return puzzle;
    fallback ??= puzzle;
  }
  if (!fallback) throw new Error('No solvable puzzle found');
  return fallback;
}

// ---------------------------------------------------------------------------------------------
// Checking an answer

export type AnswerProblem =
  | 'empty'
  | 'too_long'
  | 'syntax'
  | 'wrong_numbers'
  | 'division_by_zero'
  | 'not_24';

export interface AnswerCheck {
  ok: boolean;
  problem?: AnswerProblem;
  /** The value reached, as text such as `23` or `47/2`, when the expression could be evaluated. */
  value?: string;
}

type Token = { kind: 'number'; value: number } | { kind: 'op'; value: '+' | '-' | '*' | '/' } | { kind: '(' } | { kind: ')' };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const text = input
    .replace(/[×xX]/g, '*')
    .replace(/[÷]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')');
  for (let index = 0; index < text.length; ) {
    const char = text[index];
    if (/\s/.test(char)) {
      index += 1;
    } else if (/\d/.test(char)) {
      let end = index;
      while (end < text.length && /\d/.test(text[end])) end += 1;
      tokens.push({ kind: 'number', value: Number(text.slice(index, end)) });
      index = end;
    } else if (char === '+' || char === '-' || char === '*' || char === '/') {
      tokens.push({ kind: 'op', value: char });
      index += 1;
    } else if (char === '(' || char === ')') {
      tokens.push({ kind: char });
      index += 1;
    } else {
      throw new SyntaxError(`Unexpected character ${char}`);
    }
  }
  return tokens;
}

/** Standard 24-game grammar: binary operators and brackets only, no unary minus, no joined digits. */
function parse(tokens: Token[]): { value: Fraction; numbers: number[] } {
  let position = 0;
  const numbers: number[] = [];
  const peek = () => tokens[position];

  const primary = (): Fraction => {
    const token = peek();
    if (!token) throw new SyntaxError('Unexpected end');
    if (token.kind === 'number') {
      position += 1;
      numbers.push(token.value);
      return fraction(token.value);
    }
    if (token.kind === '(') {
      position += 1;
      const value = expression();
      if (peek()?.kind !== ')') throw new SyntaxError('Missing )');
      position += 1;
      return value;
    }
    throw new SyntaxError('Expected a number or (');
  };

  const term = (): Fraction => {
    let value = primary();
    for (let token = peek(); token?.kind === 'op' && (token.value === '*' || token.value === '/'); token = peek()) {
      position += 1;
      const right = primary();
      value = token.value === '*' ? multiply(value, right) : divide(value, right);
    }
    return value;
  };

  const expression = (): Fraction => {
    let value = term();
    for (let token = peek(); token?.kind === 'op' && (token.value === '+' || token.value === '-'); token = peek()) {
      position += 1;
      const right = term();
      value = token.value === '+' ? add(value, right) : subtract(value, right);
    }
    return value;
  };

  const value = expression();
  if (position !== tokens.length) throw new SyntaxError('Unexpected token');
  return { value, numbers };
}

function sameNumbers(used: number[], given: readonly number[]): boolean {
  if (used.length !== given.length) return false;
  const a = [...used].sort((x, y) => x - y);
  const b = [...given].sort((x, y) => x - y);
  return a.every((value, index) => value === b[index]);
}

export function checkAnswer(expression: unknown, numbers: readonly number[]): AnswerCheck {
  if (typeof expression !== 'string' || expression.trim() === '') return { ok: false, problem: 'empty' };
  if (expression.length > MAX_EXPRESSION_CHARS) return { ok: false, problem: 'too_long' };
  let parsed: { value: Fraction; numbers: number[] };
  try {
    parsed = parse(tokenize(expression));
  } catch (error) {
    const problem = error instanceof Error && error.message === 'Division by zero' ? 'division_by_zero' : 'syntax';
    return { ok: false, problem };
  }
  const value = parsed.value.d === 1 ? String(parsed.value.n) : `${parsed.value.n}/${parsed.value.d}`;
  if (!sameNumbers(parsed.numbers, numbers)) return { ok: false, problem: 'wrong_numbers', value };
  if (!isTarget(parsed.value)) return { ok: false, problem: 'not_24', value };
  return { ok: true, value };
}

/** Value of a partial expression for live feedback, or null while it cannot be evaluated yet. */
export function previewValue(expression: string): string | null {
  try {
    const { value } = parse(tokenize(expression));
    return value.d === 1 ? String(value.n) : `${value.n}/${value.d}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Everyone's results

export interface DailyStats {
  puzzleId: string;
  /** Players who finished, with a plausible time. */
  solvers: number;
  /** Players who gave up. */
  gaveUp: number;
  /** Median solve time in milliseconds, or null with no solvers yet. */
  medianMs: number | null;
  /** Upper bounds, in seconds, of the histogram buckets. The last bucket is open ended. */
  bucketSeconds: number[];
  /** Solver counts per bucket; one more entry than `bucketSeconds`. */
  buckets: number[];
}

export interface PlayerStanding {
  solvedMs: number | null;
  gaveUp: boolean;
  /** Share of the other solvers who were slower, 0 to 100, or null when it cannot be said yet. */
  fasterThanPercent: number | null;
  /** 1-based position among solvers, fastest first. */
  rank: number | null;
}

export const BUCKET_SECONDS = [15, 30, 45, 60, 90, 120, 180, 300, 600];

export function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** `times` are the plausible solve times of all solvers that day. */
export function summarize(puzzleId: string, times: readonly number[], gaveUp: number): DailyStats {
  const sorted = [...times].sort((a, b) => a - b);
  const buckets = new Array<number>(BUCKET_SECONDS.length + 1).fill(0);
  for (const ms of sorted) {
    const index = BUCKET_SECONDS.findIndex(limit => ms < limit * 1_000);
    buckets[index === -1 ? BUCKET_SECONDS.length : index] += 1;
  }
  return {
    puzzleId,
    solvers: sorted.length,
    gaveUp,
    medianMs: median(sorted),
    bucketSeconds: [...BUCKET_SECONDS],
    buckets
  };
}

/** `othersTimes` are the plausible solve times of every other solver that day, not the player's own. */
export function standingOf(solvedMs: number | null, gaveUp: boolean, othersTimes: readonly number[]): PlayerStanding {
  if (solvedMs === null || gaveUp) return { solvedMs, gaveUp, fasterThanPercent: null, rank: null };
  const slower = othersTimes.filter(ms => ms > solvedMs).length;
  const faster = othersTimes.filter(ms => ms < solvedMs).length;
  return {
    solvedMs,
    gaveUp,
    fasterThanPercent: othersTimes.length > 0 ? Math.round((slower / othersTimes.length) * 100) : null,
    rank: faster + 1
  };
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
