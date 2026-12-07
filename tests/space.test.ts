import { describe, expect, it } from 'vitest';
import {
  addSpaceRecord,
  archiveSpaceItem,
  buildSpacePage,
  createSpaceItem,
  sortSpaceItems,
  spaceKind,
  spaceTitle
} from '../src/lib/space';

describe('space items', () => {
  it('collapses whitespace and truncates long titles on a word boundary', () => {
    expect(spaceTitle('  Track   my   swims  ')).toBe('Track my swims');
    const long = 'Track every single weekly swimming session for the next three months without fail';
    const title = spaceTitle(long, 30);
    expect(title.length).toBeLessThanOrEqual(31);
    expect(title.endsWith('…')).toBe(true);
  });

  it('rejects empty input', () => {
    expect(createSpaceItem('   ')).toBeNull();
  });

  it('creates an item with a stable id and empty records', () => {
    const item = createSpaceItem('Track my weekly swimming', 1000);
    expect(item).not.toBeNull();
    expect(item!.id.startsWith('space')).toBe(true);
    expect(item!.kind).toBe('tracker');
    expect(item!.status).toBe('active');
    expect(item!.records).toEqual([]);
    expect(item!.createdAt).toBe(1000);
  });

  it('guesses kinds from the wording', () => {
    expect(spaceKind('Weekly reading notes')).toBe('notes');
    expect(spaceKind('Travel guide for Sichuan')).toBe('guide');
    expect(spaceKind('Water turbidity samples')).toBe('tracker');
  });

  it('appends records and bumps updatedAt without mutating the original', () => {
    const item = createSpaceItem('Paper-plane flights', 1000)!;
    const next = addSpaceRecord(item, '6.25 m', 2000)!;
    expect(next.records).toHaveLength(1);
    expect(next.records[0].text).toBe('6.25 m');
    expect(next.updatedAt).toBe(2000);
    expect(item.records).toHaveLength(0);
    expect(addSpaceRecord(item, '   ')).toBeNull();
  });

  it('sorts by most recently updated', () => {
    const a = { ...createSpaceItem('A', 1)!, updatedAt: 10 };
    const b = { ...createSpaceItem('B', 2)!, updatedAt: 20 };
    expect(sortSpaceItems([a, b]).map(item => item.id)).toEqual([b.id, a.id]);
  });

  it('archives and restores an item', () => {
    const item = createSpaceItem('Reading', 1)!;
    expect(archiveSpaceItem(item, 2).status).toBe('archived');
    expect(archiveSpaceItem(archiveSpaceItem(item, 2), 3).status).toBe('active');
  });

  it('renders a static page and escapes user text', () => {
    const item = addSpaceRecord(createSpaceItem('Notes', 1)!, '<script>alert(1)</script>', 2)!;
    const page = buildSpacePage(item, { entries: '1 entry', empty: 'No entries', footer: 'DigitalMate' });
    expect(page).toContain('Notes');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page).not.toContain('<script>alert(1)</script>');
    expect(page).toContain('1 entry');
  });

  it('renders the empty state', () => {
    const page = buildSpacePage(createSpaceItem('Notes', 1)!, {
      entries: '0 entries',
      empty: 'No entries yet.',
      footer: 'DigitalMate'
    });
    expect(page).toContain('No entries yet.');
  });
});
