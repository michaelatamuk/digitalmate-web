import { describe, expect, it } from 'vitest';
import {
  MAX_EXPRESSION_CHARS,
  checkAnswer,
  dateOfPuzzleId,
  difficultyOf,
  formatDuration,
  isPuzzleDate,
  median,
  previewValue,
  puzzleDate,
  puzzleFor,
  solve,
  standingOf,
  summarize
} from '../src/domain/dailyGame';

function daysFrom(start: string, count: number): string[] {
  const base = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => new Date(base + index * 86_400_000).toISOString().slice(0, 10));
}

describe('24 game solver', () => {
  it('finds a solution that needs a fraction', () => {
    const report = solve([3, 3, 8, 8]);
    expect(report.paths).toBeGreaterThan(0);
    expect(report.simplePaths).toBe(0);
    expect(difficultyOf(report)).toBe('hard');
    expect(checkAnswer(report.solution, [3, 3, 8, 8]).ok).toBe(true);
  });

  it('reports unsolvable hands', () => {
    const report = solve([1, 1, 1, 1]);
    expect(report).toEqual({ paths: 0, simplePaths: 0, solution: null });
    expect(difficultyOf(report)).toBeNull();
  });

  it('prefers a solution with simple whole-number steps', () => {
    const report = solve([4, 7, 7, 8]);
    expect(report.solution).not.toBeNull();
    expect(report.solution).not.toContain('÷');
    expect(checkAnswer(report.solution, [4, 7, 7, 8]).ok).toBe(true);
  });
});

describe('puzzle of the day', () => {
  it('turns over at midnight China time', () => {
    expect(puzzleDate(Date.parse('2026-12-01T15:59:59Z'))).toBe('2026-12-01');
    expect(puzzleDate(Date.parse('2026-12-01T16:00:00Z'))).toBe('2026-12-02');
  });

  it('is the same for every caller on the same day', () => {
    expect(puzzleFor('2026-12-02')).toEqual(puzzleFor('2026-12-02'));
    expect(puzzleFor('2026-12-02').id).toBe('24-2026-12-02');
  });

  it('is always solvable, in range, and follows the weekday difficulty', () => {
    const wanted = ['hard', 'easy', 'easy', 'medium', 'medium', 'medium', 'hard'];
    for (const date of daysFrom('2026-12-01', 120)) {
      const puzzle = puzzleFor(date);
      const report = solve(puzzle.numbers);
      expect(report.paths, date).toBeGreaterThan(0);
      expect(checkAnswer(report.solution, puzzle.numbers).ok, date).toBe(true);
      expect(puzzle.numbers.every(value => value >= 1 && value <= 13)).toBe(true);
      expect([...puzzle.numbers]).toEqual([...puzzle.numbers].sort((a, b) => a - b));
      expect(puzzle.difficulty).toBe(wanted[new Date(`${date}T00:00:00Z`).getUTCDay()]);
    }
  }, 30_000);

  it('varies from day to day', () => {
    const hands = new Set(daysFrom('2026-12-01', 60).map(date => puzzleFor(date).numbers.join(',')));
    expect(hands.size).toBeGreaterThan(45);
  });

  it('validates dates and ids', () => {
    expect(isPuzzleDate('2026-02-29')).toBe(false);
    expect(isPuzzleDate('2028-02-29')).toBe(true);
    expect(dateOfPuzzleId('24-2026-12-02')).toBe('2026-12-02');
    expect(dateOfPuzzleId('24-2026-13-02')).toBeNull();
    expect(dateOfPuzzleId('sudoku-2026-12-02')).toBeNull();
    expect(() => puzzleFor('tomorrow')).toThrow();
  });
});

describe('checking an answer', () => {
  const hand = [3, 3, 8, 8];

  it('accepts a correct expression in any operator spelling', () => {
    expect(checkAnswer('8 / (3 - 8 / 3)', hand)).toEqual({ ok: true, value: '24' });
    expect(checkAnswer('8÷(3−8÷3)', hand).ok).toBe(true);
    expect(checkAnswer('（8）÷（3 − 8 ÷ 3）', hand).ok).toBe(true);
    expect(checkAnswer('(1 + 2 + 3) × 4', [1, 2, 3, 4]).ok).toBe(true);
    expect(checkAnswer('12 * (13 - 11) * 1', [1, 11, 12, 13]).ok).toBe(true);
  });

  it('respects operator precedence', () => {
    expect(checkAnswer('1 + 2 + 3 * 4', [1, 2, 3, 4])).toEqual({ ok: false, problem: 'not_24', value: '15' });
  });

  it('needs every number exactly once', () => {
    expect(checkAnswer('8 * 3', hand).problem).toBe('wrong_numbers');
    expect(checkAnswer('8 * 3 * (8 / 8)', hand).problem).toBe('wrong_numbers');
    expect(checkAnswer('83 - 38 - 21', hand).problem).toBe('wrong_numbers');
  });

  it('rejects malformed input without throwing', () => {
    expect(checkAnswer('', hand).problem).toBe('empty');
    expect(checkAnswer(42, hand).problem).toBe('empty');
    expect(checkAnswer('8 / (3 - 8 / 3', hand).problem).toBe('syntax');
    expect(checkAnswer('-8 + 3 * 8 + 8 / 3', hand).problem).toBe('syntax');
    expect(checkAnswer('8 ^ 3', hand).problem).toBe('syntax');
    expect(checkAnswer('8 / (3 - 3) + 8', hand).problem).toBe('division_by_zero');
    expect(checkAnswer('1'.repeat(MAX_EXPRESSION_CHARS + 1), hand).problem).toBe('too_long');
  });

  it('previews the value of a partial expression', () => {
    expect(previewValue('8 / 3')).toBe('8/3');
    expect(previewValue('8 / (3 -')).toBeNull();
  });
});

describe('everyone’s results', () => {
  it('summarizes times into a median and buckets', () => {
    const stats = summarize('24-2026-12-02', [40_000, 10_000, 20_000, 700_000], 2);
    expect(stats.solvers).toBe(4);
    expect(stats.gaveUp).toBe(2);
    expect(stats.medianMs).toBe(30_000);
    expect(stats.buckets.reduce((sum, count) => sum + count, 0)).toBe(4);
    expect(stats.buckets[0]).toBe(1);
    expect(stats.buckets[stats.buckets.length - 1]).toBe(1);
    expect(median([])).toBeNull();
  });

  it('places a player among the others', () => {
    expect(standingOf(30_000, false, [10_000, 20_000, 40_000, 50_000])).toEqual({
      solvedMs: 30_000,
      gaveUp: false,
      fasterThanPercent: 50,
      rank: 3
    });
    expect(standingOf(30_000, false, []).fasterThanPercent).toBeNull();
    expect(standingOf(null, true, [10_000]).rank).toBeNull();
  });

  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(102_400)).toBe('1:42');
    expect(formatDuration(3_600_000)).toBe('60:00');
  });
});
