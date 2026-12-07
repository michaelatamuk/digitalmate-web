import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n/I18nContext';
import { Icon } from './Icons';
import {
  addSpaceRecord,
  archiveSpaceItem,
  buildSpacePage,
  createSpaceItem,
  sortSpaceItems,
  type SpaceItem
} from '../lib/space';

interface SpaceViewProps {
  items: SpaceItem[];
  onChange: (items: SpaceItem[]) => void;
  onNotice: (message: string) => void;
}

function formatDate(at: number, locale: string): string {
  return new Date(at).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function SpaceView({ items, onChange, onNotice }: SpaceViewProps) {
  const { tr, locale } = useI18n();
  const [draft, setDraft] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recordDraft, setRecordDraft] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);

  const sorted = useMemo(() => sortSpaceItems(items), [items]);
  const selected = sorted.find(item => item.id === selectedId) ?? null;

  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    dialogRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const create = () => {
    const item = createSpaceItem(draft);
    if (!item) return;
    onChange([item, ...items]);
    setDraft('');
    onNotice(tr(`Created “${item.title}”.`, `已创建“${item.title}”。`));
  };

  const update = (next: SpaceItem) => {
    onChange(items.map(item => (item.id === next.id ? next : item)));
  };

  const addRecord = () => {
    if (!selected) return;
    const next = addSpaceRecord(selected, recordDraft);
    if (!next) return;
    update(next);
    setRecordDraft('');
    onNotice(tr('Entry saved.', '已保存记录。'));
  };

  const page = selected
    ? buildSpacePage(selected, {
        entries: tr(
          `${selected.records.length} ${selected.records.length === 1 ? 'entry' : 'entries'} · generated page`,
          `${selected.records.length} 条记录 · 生成页面`
        ),
        empty: tr('No entries yet. Add one below.', '还没有记录，可在下方添加。'),
        footer: tr('DigitalMate · Space · local demo', 'DigitalMate · 空间 · 本地演示')
      })
    : '';

  return (
    <section className="space-view" aria-label={tr('Space', '空间')}>
      <div className="space-head">
        <div>
          <h2>{tr('Your space', '你的空间')}</h2>
          <p>
            {tr(
              'Long-running items and the pages generated for them. Everything stays on this device.',
              '长期事项以及为它们生成的页面。所有内容都保存在本机。'
            )}
          </p>
        </div>
        <span className="space-count">
          {tr(`${sorted.length} ${sorted.length === 1 ? 'item' : 'items'}`, `${sorted.length} 个事项`)}
        </span>
      </div>

      {sorted.length === 0 ? (
        <div className="space-empty">
          <span className="space-empty-orb">
            <Icon name="grid" size={22} />
          </span>
          <strong>{tr('Nothing here yet', '这里还是空的')}</strong>
          <p>
            {tr(
              'Describe something you want to track or keep up with. A small page is created for it.',
              '描述一件想持续跟踪或记录的事，会为它生成一个小页面。'
            )}
          </p>
        </div>
      ) : (
        <ul className="space-list">
          {sorted.map(item => (
            <li key={item.id}>
              <button type="button" className="space-card" onClick={() => setSelectedId(item.id)}>
                <span className={`space-card-icon is-${item.kind}`}>
                  <Icon name={item.kind === 'notes' ? 'bookmark' : item.kind === 'guide' ? 'compass' : 'grid'} size={18} />
                </span>
                <span className="space-card-body">
                  <strong>{item.title}</strong>
                  <small>
                    {item.records.length === 0
                      ? tr('No entries yet', '还没有记录')
                      : tr(
                          `${item.records.length} ${item.records.length === 1 ? 'entry' : 'entries'} · updated ${formatDate(item.updatedAt, locale)}`,
                          `${item.records.length} 条记录 · 更新于 ${formatDate(item.updatedAt, locale)}`
                        )}
                  </small>
                </span>
                <span className={`space-chip ${item.status === 'archived' ? 'is-archived' : ''}`}>
                  <i />
                  {item.status === 'archived' ? tr('Archived', '已归档') : tr('In progress', '进行中')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="space-create">
        <label className="sr-only" htmlFor="space-create-input">
          {tr('Create a Space item', '创建空间事项')}
        </label>
        <input
          id="space-create-input"
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              create();
            }
          }}
          placeholder={tr('What do you want to follow in Space?', '想在空间里跟进什么？')}
          autoComplete="off"
        />
        <button type="button" className="space-create-button" disabled={!draft.trim()} onClick={create}>
          <Icon name="plus" size={15} />
          {tr('Create', '创建')}
        </button>
      </div>

      {selected
        ? createPortal(
            <div className="space-detail-layer" role="presentation" onClick={() => setSelectedId(null)}>
          <div
            className="space-detail"
            role="dialog"
            aria-modal="true"
            aria-label={selected.title}
            ref={dialogRef}
            tabIndex={-1}
            onClick={event => event.stopPropagation()}
          >
            <header className="space-detail-head">
              <button
                type="button"
                className="icon-button"
                aria-label={tr('Back to Space', '返回空间')}
                onClick={() => setSelectedId(null)}
              >
                <Icon name="back" size={19} />
              </button>
              <div>
                <strong>{selected.title}</strong>
                <span>
                  {selected.records.length === 0
                    ? tr('No entries yet', '还没有记录')
                    : tr(
                        `${selected.records.length} ${selected.records.length === 1 ? 'entry' : 'entries'}`,
                        `${selected.records.length} 条记录`
                      )}
                  {' · '}
                  {tr('created', '创建于')} {formatDate(selected.createdAt, locale)}
                </span>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={tr('Archive item', '归档事项')}
                onClick={() => update(archiveSpaceItem(selected))}
              >
                <Icon name="bookmark" size={18} />
              </button>
            </header>

            <div className="space-detail-scroll">
              <section className="space-page">
                <div className="space-page-label">
                  <Icon name="grid" size={13} />
                  {tr('Generated page', '生成页面')}
                  <span>{tr('static preview', '静态预览')}</span>
                </div>
                <iframe
                  title={tr('Generated app page', '生成的应用页面')}
                  sandbox=""
                  srcDoc={page}
                />
              </section>

              <section className="space-entries">
                <h3>{tr('Entries', '记录')}</h3>
                {selected.records.length === 0 ? (
                  <p className="space-entries-empty">
                    {tr('Add the first entry below.', '可在下方添加第一条记录。')}
                  </p>
                ) : (
                  <ol>
                    {selected.records.map(record => (
                      <li key={record.id}>
                        <span>{record.text}</span>
                        <small>{formatDate(record.at, locale)}</small>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="space-entry-form">
                  <label className="sr-only" htmlFor="space-entry-input">
                    {tr('New entry', '新记录')}
                  </label>
                  <input
                    id="space-entry-input"
                    value={recordDraft}
                    onChange={event => setRecordDraft(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addRecord();
                      }
                    }}
                    placeholder={tr('Add a record for this item…', '为这个事项添加一条记录…')}
                    autoComplete="off"
                  />
                  <button type="button" disabled={!recordDraft.trim()} onClick={addRecord}>
                    <Icon name="plus" size={14} />
                    {tr('Add entry', '添加记录')}
                  </button>
                </div>
              </section>

              <div className="space-detail-actions">
                <button
                  type="button"
                  className="space-danger"
                  onClick={() => {
                    onChange(items.filter(item => item.id !== selected.id));
                    setSelectedId(null);
                    onNotice(tr('Item removed.', '已删除该事项。'));
                  }}
                >
                  <Icon name="trash" size={15} />
                  {tr('Delete item', '删除事项')}
                </button>
                <p>
                  {tr(
                    'Local demo: this page and its data live in this browser only.',
                    '本地演示：页面和数据只保存在当前浏览器中。'
                  )}
                </p>
              </div>
            </div>
          </div>
        </div>,
          document.body
        )
        : null}
    </section>
  );
}


