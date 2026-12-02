import { useEffect, useState } from 'react';
import type { FeedCard } from '../types';
import { Icon } from './Icons';
import { useI18n } from '../i18n/I18nContext';
import { LESSON_LEVELS, localLessonProvider } from '../lib/lesson';
import type { LessonFailure, LessonLevel, LessonOutcome, LessonProvider } from '../lib/lesson';

interface LessonPanelProps {
  card: FeedCard;
  /** Other cards, used by the local provider for wrong quiz options. */
  pool: FeedCard[];
  onShowBlock: (index: number) => void;
  onClose: () => void;
  provider?: LessonProvider;
}

type PanelState =
  | { status: 'loading' }
  | { status: 'ready'; outcome: LessonOutcome }
  | { status: 'error' };

/**
 * "Learn this" inside the article view. Everything shown here passed `parseLesson`, so every point,
 * answer and term quotes the paragraph it links to. The quiz is checked here and nothing is stored.
 */
export function LessonPanel({ card, pool, onShowBlock, onClose, provider = localLessonProvider }: LessonPanelProps) {
  const { tr } = useI18n();
  const [level, setLevel] = useState<LessonLevel>('standard');
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const [openQuotes, setOpenQuotes] = useState<number[]>([]);
  const [question, setQuestion] = useState(0);
  const [choices, setChoices] = useState<number[]>([]);
  const [quizStarted, setQuizStarted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    setOpenQuotes([]);
    setQuestion(0);
    setChoices([]);
    setQuizStarted(false);
    provider
      .generate({ card, level, pool }, controller.signal)
      .then(outcome => {
        if (!controller.signal.aborted) setState({ status: 'ready', outcome });
      })
      .catch(error => {
        // A retired request (panel closed, card or level changed) shows nothing.
        if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
        setState({ status: 'error' });
      });
    return () => controller.abort();
    // `pool` only feeds wrong options; a new array identity must not regenerate the lesson.
  }, [card.id, level, provider]);

  const levelLabel = (value: LessonLevel) =>
    value === 'simple' ? tr('Simple', '入门') : value === 'standard' ? tr('Standard', '标准') : tr('Expert', '进阶');

  const failureText = (failure: LessonFailure | undefined) => {
    if (failure === 'too_short' || failure === 'no_article') {
      return tr('Not enough text to teach from.', '文章内容太少，没法生成课程。');
    }
    return tr(
      'Could not build a lesson where every point quotes the article.',
      '无法生成每一条都能在原文中找到依据的课程。'
    );
  };

  const sourceLink = (blockRef: number) => (
    <button type="button" className="lesson-source-link" onClick={() => onShowBlock(blockRef)}>
      <Icon name="arrowUpRight" size={12} />
      {tr(`Show in article · ¶${blockRef + 1}`, `在原文中查看 · 第 ${blockRef + 1} 段`)}
    </button>
  );

  const lesson = state.status === 'ready' ? state.outcome.lesson : undefined;
  const quiz = lesson?.quiz ?? [];
  const finished = quiz.length > 0 && question >= quiz.length;
  const current = finished ? undefined : quiz[question];
  const chosen = choices[question];
  const score = choices.filter((choice, index) => quiz[index] && choice === quiz[index].answerIndex).length;
  // Questions often test a key point, so the notes are hidden while the quiz runs (recall, then review).
  const quizActive = quizStarted && !finished;

  const notes = lesson ? (
    <>
      <h3>{tr('Key points', '要点')}</h3>
      <ol className="lesson-points">
        {lesson.keyPoints.map((point, index) => {
          const open = openQuotes.includes(index);
          return (
            <li key={`${point.blockRef}-${index}`}>
              <span>{point.text}</span>
              <div className="lesson-point-actions">
                <button
                  type="button"
                  className="lesson-quote-toggle"
                  aria-expanded={open}
                  onClick={() =>
                    setOpenQuotes(previous => (open ? previous.filter(item => item !== index) : [...previous, index]))
                  }
                >
                  {open ? tr('Hide quote', '收起原文') : tr('Quote', '原文')}
                </button>
                {sourceLink(point.blockRef)}
              </div>
              {open ? <blockquote className="lesson-quote">{point.quote}</blockquote> : null}
            </li>
          );
        })}
      </ol>

      {lesson.terms.length > 0 ? (
        <>
          <h3>{tr('Terms in context', '术语与语境')}</h3>
          <dl className="lesson-terms">
            {lesson.terms.map(item => (
              <div key={item.term}>
                <dt>{item.term}</dt>
                <dd>
                  {item.definition}
                  {sourceLink(item.blockRef)}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </>
  ) : null;

  return (
    <section className="lesson-panel" aria-label={tr('Lesson', '课程')}>
      <div className="lesson-head">
        <span className="eyebrow">
          <Icon name="spark" size={12} />
          {tr('Learn this', '学一学')}
        </span>
        <button type="button" className="icon-button" onClick={onClose} aria-label={tr('Close lesson', '关闭课程')}>
          <Icon name="close" size={15} />
        </button>
      </div>

      <div className="lesson-levels" role="group" aria-label={tr('Level', '难度')}>
        {LESSON_LEVELS.map(value => (
          <button
            type="button"
            key={value}
            className={`lesson-level ${level === value ? 'is-active' : ''}`}
            aria-pressed={level === value}
            onClick={() => setLevel(value)}
          >
            {levelLabel(value)}
          </button>
        ))}
      </div>

      {state.status === 'loading' ? (
        <p className="lesson-status" role="status">{tr('Preparing the lesson…', '正在准备课程…')}</p>
      ) : null}

      {state.status === 'error' || (state.status === 'ready' && !lesson) ? (
        <div className="lesson-notice" role="status">
          <Icon name="info" size={15} />
          <span>{state.status === 'ready' ? failureText(state.outcome.failure) : failureText(undefined)}</span>
          <button type="button" className="secondary-action" onClick={onClose}>
            {tr('Read the article', '阅读原文')}
          </button>
        </div>
      ) : null}

      {lesson ? (
        <>
          <h2 className="lesson-title">{lesson.title}</h2>
          {lesson.summary ? <p className="lesson-summary">{lesson.summary}</p> : null}

          {quizActive ? (
            <p className="lesson-hidden-note">
              {tr('Key points are hidden during the quiz. They come back with your score.', '答题期间要点已隐藏，交卷后会重新显示。')}
            </p>
          ) : (
            notes
          )}

          <div className="lesson-quiz">
            <div className="lesson-quiz-head">
              <h3>{tr('Quiz', '小测验')}</h3>
              {quizActive ? <span>{question + 1} / {quiz.length}</span> : null}
            </div>
            {!quizStarted ? (
              <button type="button" className="primary-action" onClick={() => setQuizStarted(true)}>
                {tr(`Start quiz · ${quiz.length} questions`, `开始测验 · ${quiz.length} 题`)}
              </button>
            ) : null}
            {quizStarted && current ? (
              <>
                <p className="lesson-question">{current.question}</p>
                <div className="lesson-options">
                  {current.options.map((option, index) => {
                    const answered = chosen !== undefined;
                    const mark = !answered
                      ? ''
                      : index === current.answerIndex
                        ? 'is-right'
                        : index === chosen
                          ? 'is-wrong'
                          : '';
                    return (
                      <button
                        type="button"
                        key={`${question}-${index}`}
                        className={`lesson-option ${mark}`}
                        disabled={answered}
                        onClick={() =>
                          setChoices(previous => {
                            const next = [...previous];
                            next[question] = index;
                            return next;
                          })
                        }
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
                <div aria-live="polite">
                  {chosen !== undefined ? (
                    <div className={`lesson-feedback ${chosen === current.answerIndex ? 'is-right' : 'is-wrong'}`}>
                      <strong>{chosen === current.answerIndex ? tr('Correct', '答对了') : tr('Not quite', '答错了')}</strong>
                      <p>{current.explanation}</p>
                      {sourceLink(current.blockRef)}
                      <button type="button" className="primary-action" onClick={() => setQuestion(value => value + 1)}>
                        {question + 1 < quiz.length ? tr('Next question', '下一题') : tr('See score', '查看得分')}
                      </button>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
            {finished ? (
              <div className="lesson-score" aria-live="polite">
                <strong>{tr(`You got ${score} / ${quiz.length}`, `答对 ${score} / ${quiz.length} 题`)}</strong>
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => {
                    setChoices([]);
                    setQuestion(0);
                  }}
                >
                  <Icon name="refresh" size={13} />
                  {tr('Try again', '再做一次')}
                </button>
              </div>
            ) : null}
          </div>

          <p className="lesson-note">
            {tr(
              'Built on this device from the article’s own sentences. No AI model was used, and nothing is saved.',
              '在本机直接用文章原句生成，没有调用 AI 模型，也不会保存。'
            )}
          </p>
        </>
      ) : null}
    </section>
  );
}
