import { newId } from './storage';

export type SpaceItemKind = 'tracker' | 'notes' | 'guide';

export interface SpaceRecord {
  id: string;
  text: string;
  at: number;
}

export interface SpaceItem {
  id: string;
  title: string;
  summary: string;
  kind: SpaceItemKind;
  status: 'active' | 'archived';
  createdAt: number;
  updatedAt: number;
  records: SpaceRecord[];
}

export const SPACE_TITLE_LIMIT = 60;

/** Collapse whitespace and keep a readable single-line title. */
export function spaceTitle(input: string, limit = SPACE_TITLE_LIMIT): string {
  const clean = input.replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const boundary = cut.lastIndexOf(' ');
  return `${(boundary > limit * 0.6 ? cut.slice(0, boundary) : cut).trimEnd()}…`;
}

export function spaceKind(input: string): SpaceItemKind {
  const text = input.toLowerCase();
  if (/note|read|journal|diary|笔记|阅读/.test(text)) return 'notes';
  if (/guide|travel|trip|plan|攻略|旅行|行程/.test(text)) return 'guide';
  return 'tracker';
}

export function createSpaceItem(input: string, now = Date.now()): SpaceItem | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const title = spaceTitle(trimmed);
  if (!title) return null;
  return {
    id: newId('space'),
    title,
    summary: trimmed.length > title.length ? trimmed : '',
    kind: spaceKind(trimmed),
    status: 'active',
    createdAt: now,
    updatedAt: now,
    records: []
  };
}

export function addSpaceRecord(item: SpaceItem, input: string, now = Date.now()): SpaceItem | null {
  const text = input.trim();
  if (!text) return null;
  return {
    ...item,
    records: [...item.records, { id: newId('entry'), text, at: now }],
    updatedAt: now
  };
}

export function archiveSpaceItem(item: SpaceItem, now = Date.now()): SpaceItem {
  return { ...item, status: item.status === 'active' ? 'archived' : 'active', updatedAt: now };
}

export function sortSpaceItems(items: SpaceItem[]): SpaceItem[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The generated app page. It is deliberately static: records only, no scripts,
 * so it can render inside a sandboxed iframe in the browser and the Android shell.
 */
export function buildSpacePage(item: SpaceItem, labels: { entries: string; empty: string; footer: string }): string {
  const rows = item.records.length
    ? item.records
        .map(
          (record, index) =>
            `<li><span class="n">${index + 1}</span><span class="v">${escapeHtml(record.text)}</span></li>`
        )
        .join('')
    : `<li class="empty">${escapeHtml(labels.empty)}</li>`;
  return `<!doctype html><html><head><meta charset="utf-8">
<style>
  :root{color-scheme:light}
  body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:#faf8f3;color:#2f2a25;padding:20px}
  h1{font-size:20px;margin:0 0 4px}
  p.meta{margin:0 0 18px;font-size:12px;color:#8b8379}
  ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
  li{display:flex;gap:10px;align-items:baseline;background:#fffdf8;border-radius:12px;padding:10px 12px;box-shadow:0 1px 2px rgba(0,0,0,.03)}
  li .n{font-size:11px;color:#b3a99d;min-width:18px}
  li .v{font-size:14px}
  li.empty{color:#8b8379;font-size:13px;justify-content:center}
  footer{margin-top:18px;font-size:11px;color:#b3a99d}
</style></head><body>
<h1>${escapeHtml(item.title)}</h1>
<p class="meta">${escapeHtml(labels.entries)}</p>
<ul>${rows}</ul>
<footer>${escapeHtml(labels.footer)}</footer>
</body></html>`;
}
