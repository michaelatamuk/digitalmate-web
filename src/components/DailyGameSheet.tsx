import { useEffect, useMemo, useRef, useState } from 'react';
import { Sheet } from './Overlays';
import { useI18n } from '../i18n/I18nContext';
import { TARGET, formatDuration, previewValue, solve } from '../domain/dailyGame';
import type { AnswerProblem, DailyStats } from '../domain/dailyGame';
import { DailyGameClient } from '../transport/dailyGame';
import type { DailyGameSession } from '../transport/dailyGame';

type Piece = { kind: 'tile'; tile: number } | { kind: 'op'; value: '+' | '−' | '×' | '÷' | '(' | ')' };

const OPERATORS: Array<Extract<Piece, { kind: 'op' }>['value']> = ['+', '−', '×', '÷', '(', ')'];

function expressionOf(pieces: Piece[], numbers: readonly number[]): string {
  return pieces.map(piece => (piece.kind === 'tile' ? String(numbers[piece.tile]) : piece.value)).join(' ');
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function Histogram({ stats, yourMs }: { stats: DailyStats; yourMs: number | null }) {
  const { tr } = useI18n();
  const peak = Math.max(1, ...stats.buckets);
  const yours = yourMs === null ? -1 : stats.bucketSeconds.findIndex(limit => yourMs < limit * 1_000);
  const yourBucket = yourMs === null ? -1 : yours === -1 ? stats.bucketSeconds.length : yours;
  const label = (index: number) =>
    index < stats.bucketSeconds.length ? `<${formatDuration(stats.bucketSeconds[index] * 1_000)}` : `${formatDuration(stats.bucketSeconds[stats.bucketSeconds.length - 1] * 1_000)}+`;
  return (
    <figure className="game-histogram">
      <figcaption>{tr('Everyone’s solve times today', '今天所有人的用时')}</figcaption>
      <ol>
        {stats.buckets.map((count, index) => (
          <li key={label(index)} className={index === yourBucket ? 'is-you' : undefined}>
            <span className="game-bar" style={{ height: `${Math.max(4, (count / peak) * 100)}%` }} />
            <span className="game-bar-label">{label(index)}</span>
            <span className="sr-only">
              {tr(`${count} players`, `${count} 人`)}
              {index === yourBucket ? tr(', including you', '，包括你') : ''}
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

export function DailyGameSheet({
  onClose,
  onShare,
  onChanged
}: {
  onClose: () => void;
  onShare: (text: string) => void;
  /** Called after a result is saved, so the home card can refresh. */
  onChanged?: () => void;
}) {
  const { tr, lang } = useI18n();
  const client = useMemo(() => new DailyGameClient(), []);
  const [session, setSession] = useState<DailyGameSession | null>(null);
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [problem, setProblem] = useState<AnswerProblem | 'unavailable' | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmGiveUp, setConfirmGiveUp] = useState(false);
  const opened = useRef(false);

  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void client.open().then(setSession);
  }, [client]);

  const playing = Boolean(session && session.startedAt !== null && !session.finished);
  const now = useNow(playing);

  if (!session) {
    return (
      <Sheet title={tr('Game of the day', '每日一题')} onClose={onClose}>
        <p className="game-loading" role="status">{tr('Loading today’s puzzle…', '正在加载今天的题目…')}</p>
      </Sheet>
    );
  }

  const { puzzle } = session;
  const expression = expressionOf(pieces, puzzle.numbers);
  const used = new Set(pieces.flatMap(piece => (piece.kind === 'tile' ? [piece.tile] : [])));
  const preview = pieces.length > 0 ? previewValue(expression) : null;
  const elapsed = session.startedAt !== null ? Math.max(0, now + session.clockOffsetMs - session.startedAt) : 0;
  const difficulty = { easy: tr('Easy', '简单'), medium: tr('Medium', '中等'), hard: tr('Hard', '困难') }[puzzle.difficulty];
  const dateLabel = new Date(`${puzzle.date}T12:00:00Z`).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  });

  const problemText: Record<AnswerProblem | 'unavailable', string> = {
    empty: tr('Build an expression with all four numbers.', '用四个数字组成一个算式。'),
    too_long: tr('That expression is too long.', '算式太长了。'),
    syntax: tr('That expression is not complete yet.', '算式还不完整。'),
    wrong_numbers: tr('Use each of the four numbers exactly once.', '四个数字都要用到，且每个只能用一次。'),
    division_by_zero: tr('You can’t divide by zero.', '不能除以零。'),
    not_24: tr(`Close, but that makes ${preview ?? '?'}, not ${TARGET}.`, `差一点，结果是 ${preview ?? '?'}，不是 ${TARGET}。`),
    unavailable: tr('Could not check the answer. Try again.', '暂时无法提交，请重试。')
  };

  const start = async () => {
    setBusy(true);
    setSession(await client.start(session));
    setBusy(false);
  };

  const submit = async (answer: { expression: string } | { gaveUp: true }) => {
    setBusy(true);
    setProblem(null);
    const outcome = await client.submit(session, answer);
    setBusy(false);
    if (!outcome.ok) {
      setProblem(outcome.problem);
      return;
    }
    setSession(outcome.session);
    setConfirmGiveUp(false);
    onChanged?.();
  };

  const add = (piece: Piece) => {
    setProblem(null);
    setPieces(previous => [...previous, piece]);
  };

  const header = (
    <div className="game-meta">
      <span>{dateLabel}</span>
      <span className={`game-difficulty is-${puzzle.difficulty}`}>{difficulty}</span>
      {playing ? (
        <span className="game-timer" aria-label={tr('Time', '用时')}>
          {formatDuration(elapsed)}
        </span>
      ) : null}
    </div>
  );

  // ---- Finished ------------------------------------------------------------------------------
  if (session.finished) {
    const { finished, stats, standing } = session;
    const streak = client.streak();
    const solution = finished.gaveUp ? solve(puzzle.numbers).solution : null;
    const shareLine = finished.gaveUp
      ? tr(`DigitalMate 24 · ${puzzle.date} · I’ll get tomorrow’s 🎯`, `DigitalMate 24点 · ${puzzle.date} · 明天再战 🎯`)
      : tr(
          `DigitalMate 24 · ${puzzle.date} · solved in ${formatDuration(finished.ms ?? 0)}${standing?.fasterThanPercent != null ? ` · faster than ${standing.fasterThanPercent}% of players` : ''} 🎯`,
          `DigitalMate 24点 · ${puzzle.date} · 用时 ${formatDuration(finished.ms ?? 0)}${standing?.fasterThanPercent != null ? ` · 超过 ${standing.fasterThanPercent}% 的玩家` : ''} 🎯`
        );
    const hoursLeft = Math.max(0, Math.ceil((session.nextPuzzleAt - (Date.now() + session.clockOffsetMs)) / 3_600_000));

    return (
      <Sheet title={tr('Game of the day', '每日一题')} subtitle={tr('24 game', '24点')} onClose={onClose}>
        <div className="daily-game is-finished">
          {header}
          <section className="game-result" aria-live="polite">
            {finished.gaveUp ? (
              <>
                <strong>{tr('Here’s one way', '参考解法')}</strong>
                <p className="game-solution">
                  {solution} = {TARGET}
                </p>
              </>
            ) : (
              <>
                <span className="game-result-label">{tr('Your time', '你的用时')}</span>
                <strong className="game-result-time">{formatDuration(finished.ms ?? 0)}</strong>
              </>
            )}
          </section>

          {stats && stats.solvers > 0 ? (
            <section className="game-compare">
              <dl>
                <div>
                  <dt>{tr('Median time', '中位用时')}</dt>
                  <dd>{stats.medianMs !== null ? formatDuration(stats.medianMs) : '—'}</dd>
                </div>
                <div>
                  <dt>{tr('Players solved', '解出人数')}</dt>
                  <dd>{stats.solvers.toLocaleString()}</dd>
                </div>
                {standing?.fasterThanPercent != null ? (
                  <div>
                    <dt>{tr('Faster than', '超过')}</dt>
                    <dd>{standing.fasterThanPercent}%</dd>
                  </div>
                ) : null}
              </dl>
              <Histogram stats={stats} yourMs={finished.gaveUp ? null : finished.ms} />
              <p className="game-note">{tr('Results so far today; they keep updating until midnight (China time).', '以上为今日目前的数据，北京时间午夜前会持续更新。')}</p>
              <p className="game-note">
                {session.statsScope === 'everyone'
                  ? tr('Compared with every DigitalMate player, on HarmonyOS, Android and the web.', '与所有 DigitalMate 玩家比较，包括鸿蒙、安卓和网页。')
                  : tr('Compared with players on this server only.', '仅与本服务器上的玩家比较。')}
              </p>
            </section>
          ) : session.mode === 'shared' ? (
            <p className="game-note">{tr('You’re one of the first today. Check back later to see how others did.', '你是今天最早完成的玩家之一，稍后再来看看其他人的成绩。')}</p>
          ) : (
            <p className="game-note">
              {tr(
                'Playing offline: your result is saved on this device only. Connect to the DigitalMate server to compare with other players.',
                '离线模式：成绩只保存在本机。连接 DigitalMate 服务器后可以和其他玩家比较。'
              )}
            </p>
          )}

          <div className="game-footer">
            <span>
              {streak > 0 ? tr(`🔥 ${streak}-day streak`, `🔥 连续 ${streak} 天`) : null}
              {streak > 0 ? ' · ' : ''}
              {tr(`Next puzzle in ${hoursLeft} h`, `${hoursLeft} 小时后出新题`)}
            </span>
            <button type="button" className="secondary-action" onClick={() => onShare(shareLine)}>
              {tr('Share', '分享')}
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  // ---- Not started ---------------------------------------------------------------------------
  if (session.startedAt === null) {
    return (
      <Sheet title={tr('Game of the day', '每日一题')} subtitle={tr('24 game', '24点')} onClose={onClose}>
        <div className="daily-game">
          {header}
          <p className="game-rules">
            {tr(
              `Use all four numbers, each exactly once, with + − × ÷ and brackets to make ${TARGET}. Everyone gets the same numbers today. The clock starts when you press Start.`,
              `用 + − × ÷ 和括号把四个数字算成 ${TARGET}，每个数字必须且只能用一次。今天所有人的题目都一样，按“开始”后计时。`
            )}
          </p>
          <div className="game-tiles is-hidden" aria-hidden="true">
            {puzzle.numbers.map((_, index) => (
              <span key={index} className="game-tile">?</span>
            ))}
          </div>
          {session.mode === 'local' ? (
            <p className="game-note">{tr('Offline: you can play, but results won’t be compared with others.', '离线：可以作答，但成绩不会与其他人比较。')}</p>
          ) : null}
          <button type="button" className="primary-action game-start" disabled={busy} onClick={() => void start()}>
            {tr('Start', '开始')}
          </button>
        </div>
      </Sheet>
    );
  }

  // ---- Playing -------------------------------------------------------------------------------
  return (
    <Sheet title={tr('Game of the day', '每日一题')} subtitle={tr('24 game', '24点')} onClose={onClose}>
      <div className="daily-game">
        {header}
        <div className="game-tiles" role="group" aria-label={tr('Numbers', '数字')}>
          {puzzle.numbers.map((value, index) => (
            <button
              type="button"
              key={index}
              className="game-tile"
              disabled={used.has(index) || busy}
              onClick={() => add({ kind: 'tile', tile: index })}
              aria-label={used.has(index) ? tr(`${value}, used`, `${value}，已使用`) : String(value)}
            >
              {value}
            </button>
          ))}
        </div>

        <output className="game-expression" aria-live="polite" aria-label={tr('Your expression', '你的算式')}>
          <span>{expression || tr('Tap numbers and operators', '点击数字和运算符')}</span>
          {preview !== null ? <em>= {preview}</em> : null}
        </output>

        <div className="game-operators" role="group" aria-label={tr('Operators', '运算符')}>
          {OPERATORS.map(value => (
            <button type="button" key={value} disabled={busy} onClick={() => add({ kind: 'op', value })}>
              {value}
            </button>
          ))}
          <button
            type="button"
            disabled={busy || pieces.length === 0}
            onClick={() => {
              setProblem(null);
              setPieces(previous => previous.slice(0, -1));
            }}
            aria-label={tr('Undo', '撤销')}
          >
            ⌫
          </button>
        </div>

        {problem ? (
          <p className="game-problem" role="alert">
            {problemText[problem]}
          </p>
        ) : null}

        <div className="game-actions">
          <button
            type="button"
            className="primary-action"
            disabled={busy || used.size < puzzle.numbers.length}
            onClick={() => void submit({ expression: expression.replace(/−/g, '-').replace(/×/g, '*').replace(/÷/g, '/') })}
          >
            {tr('Check', '提交')}
          </button>
          <button
            type="button"
            className="secondary-action"
            disabled={busy || pieces.length === 0}
            onClick={() => {
              setProblem(null);
              setPieces([]);
            }}
          >
            {tr('Clear', '清空')}
          </button>
          {confirmGiveUp ? (
            <button type="button" className="secondary-action game-giveup is-confirm" disabled={busy} onClick={() => void submit({ gaveUp: true })}>
              {tr('Show the answer', '显示答案')}
            </button>
          ) : (
            <button type="button" className="secondary-action game-giveup" disabled={busy} onClick={() => setConfirmGiveUp(true)}>
              {tr('Give up', '放弃')}
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
