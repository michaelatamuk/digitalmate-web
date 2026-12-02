import type { FeedCard } from '../types';
import { cardKind } from './discoveryExperience';

/**
 * "Learn this": turn one discovery article into a short lesson (key points, quiz, terms).
 *
 * Ported from the HarmonyOS client (WaterfallLesson.ets, feat/learn). The rule that matters is
 * grounding: every kept item quotes the paragraph it cites, and the quote is checked here against
 * that paragraph. Output that fails is dropped, never repaired, whoever produced it.
 *
 * Only the local provider exists today. It builds the lesson from the article's own sentences, so it
 * runs offline and is deterministic. A model-backed provider will produce the same JSON shape and go
 * through the same `parseLesson` gate.
 */

export type LessonLevel = 'simple' | 'standard' | 'expert';
export const LESSON_LEVELS: LessonLevel[] = ['simple', 'standard', 'expert'];
export type LessonLanguage = 'zh' | 'en';

export interface LessonPolicy {
  /**
   * Fewer normalized characters than this is a teaser, not a lesson source. Per language because
   * Chinese packs more meaning into each character. HarmonyOS uses 400 for full web articles; the
   * cards here carry shorter bodies.
   */
  minSourceChars: Record<LessonLanguage, number>;
  maxSourceChars: number;
  maxBlockChars: number;
  minKeyPoints: number;
  maxKeyPoints: number;
  minQuiz: number;
  maxQuiz: number;
  maxTerms: number;
  minQuoteChars: number;
  maxQuoteChars: number;
  maxTitleChars: number;
  maxSummaryChars: number;
  maxPointChars: number;
  maxQuestionChars: number;
  maxOptionChars: number;
  maxExplanationChars: number;
  maxTermChars: number;
  maxDefinitionChars: number;
  /** The correct option may not be longer than this many times the longest wrong option. */
  maxAnswerLengthRatio: number;
}

export const LESSON_POLICY: LessonPolicy = {
  minSourceChars: { zh: 100, en: 250 },
  maxSourceChars: 12000,
  maxBlockChars: 2000,
  minKeyPoints: 3,
  maxKeyPoints: 5,
  minQuiz: 2,
  maxQuiz: 3,
  maxTerms: 4,
  minQuoteChars: 8,
  maxQuoteChars: 200,
  maxTitleChars: 60,
  maxSummaryChars: 200,
  maxPointChars: 160,
  maxQuestionChars: 140,
  maxOptionChars: 80,
  maxExplanationChars: 200,
  maxTermChars: 30,
  maxDefinitionChars: 140,
  maxAnswerLengthRatio: 2
};

export interface LessonSourceBlock {
  /** Position in `card.body`, so the reader can scroll to the rendered paragraph. */
  index: number;
  text: string;
}

export interface LessonSource {
  title: string;
  language: LessonLanguage;
  blocks: LessonSourceBlock[];
  chars: number;
}

export type LessonFailure = 'no_article' | 'too_short' | 'invalid_output' | 'not_grounded';

export interface LessonKeyPoint { text: string; blockRef: number; quote: string }
export interface LessonQuizItem {
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  blockRef: number;
  quote: string;
}
export interface LessonTerm { term: string; definition: string; blockRef: number; quote: string }

export interface Lesson {
  title: string;
  summary: string;
  keyPoints: LessonKeyPoint[];
  quiz: LessonQuizItem[];
  terms: LessonTerm[];
}

export interface LessonResult {
  lesson?: Lesson;
  failure?: LessonFailure;
  /** Items removed by validation. A count only, never content. */
  dropped: number;
}

const LESSON_KEYS = ['keyPoints', 'quiz', 'summary', 'terms', 'title'];
const POINT_KEYS = 'blockRef,quote,text';
const QUIZ_KEYS = 'answerIndex,blockRef,explanation,options,question,quote';
const TERM_KEYS = 'blockRef,definition,quote,term';

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Comparison form for quotes: no whitespace, punctuation, quote marks or case. */
export function normalizeLessonText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s 　]+/g, '')
    .replace(/[.,;:!?'"`()[\]{}<>\-‐-―‘-‟…·、-〃〈-】〔-〟！-／：-＠［-｀｛-･]/g, '');
}

export function lessonLanguage(text: string): LessonLanguage {
  const cjk = (text.match(/[㐀-鿿]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return cjk * 3 >= latin ? 'zh' : 'en';
}

/** Numbered text blocks from the card body, or why the card cannot be taught from. */
export function lessonSource(
  card: Pick<FeedCard, 'title' | 'body'> | undefined,
  policy: LessonPolicy = LESSON_POLICY
): { source?: LessonSource; failure?: LessonFailure } {
  if (!card || !Array.isArray(card.body)) return { failure: 'no_article' };
  const blocks: LessonSourceBlock[] = [];
  let chars = 0;
  let sentChars = 0;
  let sample = '';
  for (let index = 0; index < card.body.length; index += 1) {
    const text = collapse(String(card.body[index] ?? '')).slice(0, policy.maxBlockChars);
    const size = normalizeLessonText(text).length;
    if (size === 0) continue;
    if (sentChars + text.length > policy.maxSourceChars && blocks.length > 0) break;
    blocks.push({ index, text });
    chars += size;
    sentChars += text.length;
    if (sample.length < 2000) sample += text;
  }
  const language = lessonLanguage(sample);
  if (chars < policy.minSourceChars[language]) return { failure: 'too_short' };
  return { source: { title: collapse(card.title).slice(0, 160), language, blocks, chars } };
}

/**
 * Whether a card shows "Learn this". Text articles only (LT-D2): video, audio and discussion cards
 * do not, and neither do imported RSS items, whose body is the feed summary plus app-written notes.
 */
export function canLearnCard(card: FeedCard, policy: LessonPolicy = LESSON_POLICY): boolean {
  if (cardKind(card) !== 'article' || card.id.startsWith('rss_')) return false;
  return lessonSource(card, policy).source !== undefined;
}

// ---------------------------------------------------------------------------------------------
// Validation (LT-C2, LT-C3)

type Json = unknown;

function record(value: Json): Record<string, Json> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : null;
}

function keysOf(value: Record<string, Json>): string {
  return Object.keys(value).sort().join(',');
}

function boundedText(value: Json, limit: number): string {
  if (typeof value !== 'string') return '';
  const text = collapse(value);
  return text.length <= limit ? text : '';
}

function jsonObjectText(raw: string): string {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : '';
}

interface Grounding { blocks: Map<number, string>; policy: LessonPolicy }

/** blockRef must name a block that was sent, and quote must appear in that block. */
function groundedRef(item: Record<string, Json>, grounding: Grounding): number {
  const ref = item.blockRef;
  if (typeof ref !== 'number' || !Number.isInteger(ref)) return -1;
  const block = grounding.blocks.get(ref);
  const quote = typeof item.quote === 'string' ? item.quote : '';
  if (block === undefined || quote.trim().length > grounding.policy.maxQuoteChars) return -1;
  const needle = normalizeLessonText(quote);
  return needle.length >= grounding.policy.minQuoteChars && block.includes(needle) ? ref : -1;
}

function keyPoint(value: Json, grounding: Grounding): LessonKeyPoint | null {
  const item = record(value);
  if (!item || keysOf(item) !== POINT_KEYS) return null;
  const text = boundedText(item.text, grounding.policy.maxPointChars);
  const ref = groundedRef(item, grounding);
  return text && ref >= 0 ? { text, blockRef: ref, quote: collapse(item.quote as string) } : null;
}

function quizItem(value: Json, grounding: Grounding): LessonQuizItem | null {
  const item = record(value);
  if (!item || keysOf(item) !== QUIZ_KEYS || !Array.isArray(item.options)) return null;
  const policy = grounding.policy;
  const question = boundedText(item.question, policy.maxQuestionChars);
  const explanation = boundedText(item.explanation, policy.maxExplanationChars);
  const options: string[] = [];
  const seen = new Set<string>();
  for (const raw of item.options as Json[]) {
    const option = boundedText(raw, policy.maxOptionChars);
    const key = normalizeLessonText(option);
    if (!option || !key || seen.has(key)) return null;
    options.push(option);
    seen.add(key);
  }
  const answer = item.answerIndex;
  if (!question || !explanation || options.length < 3 || options.length > 4) return null;
  if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < 0 || answer >= options.length) return null;
  const longestWrong = Math.max(...options.filter((_, index) => index !== answer).map(option => option.length));
  if (options[answer].length > longestWrong * policy.maxAnswerLengthRatio) return null;
  const ref = groundedRef(item, grounding);
  if (ref < 0) return null;
  return { question, options, answerIndex: answer, explanation, blockRef: ref, quote: collapse(item.quote as string) };
}

function term(value: Json, grounding: Grounding): LessonTerm | null {
  const item = record(value);
  if (!item || keysOf(item) !== TERM_KEYS) return null;
  const name = boundedText(item.term, grounding.policy.maxTermChars);
  const definition = boundedText(item.definition, grounding.policy.maxDefinitionChars);
  const ref = groundedRef(item, grounding);
  return name && definition && ref >= 0
    ? { term: name, definition, blockRef: ref, quote: collapse(item.quote as string) }
    : null;
}

/** Parse a raw lesson answer and keep only grounded items. */
export function parseLesson(raw: string, source: LessonSource, policy: LessonPolicy = LESSON_POLICY): LessonResult {
  let parsed: Json = null;
  try {
    const text = jsonObjectText(raw);
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const root = record(parsed);
  if (!root) return { failure: 'invalid_output', dropped: 0 };
  if (
    Object.keys(root).some(key => !LESSON_KEYS.includes(key)) ||
    !Array.isArray(root.keyPoints) ||
    !Array.isArray(root.quiz) ||
    (root.terms !== undefined && !Array.isArray(root.terms))
  ) {
    return { failure: 'invalid_output', dropped: 0 };
  }
  const title = boundedText(root.title, policy.maxTitleChars) || source.title.slice(0, policy.maxTitleChars);
  const summary = boundedText(root.summary, policy.maxSummaryChars);
  const grounding: Grounding = {
    blocks: new Map(source.blocks.map(block => [block.index, normalizeLessonText(block.text)])),
    policy
  };
  let dropped = 0;

  const keyPoints: LessonKeyPoint[] = [];
  for (const value of root.keyPoints as Json[]) {
    const point = keyPoint(value, grounding);
    if (!point) dropped += 1;
    else if (keyPoints.length < policy.maxKeyPoints && !keyPoints.some(kept => kept.text === point.text)) keyPoints.push(point);
  }
  const quiz: LessonQuizItem[] = [];
  for (const value of root.quiz as Json[]) {
    const question = quizItem(value, grounding);
    if (!question) dropped += 1;
    else if (quiz.length < policy.maxQuiz) quiz.push(question);
  }
  const terms: LessonTerm[] = [];
  for (const value of (root.terms ?? []) as Json[]) {
    const item = term(value, grounding);
    if (!item) dropped += 1;
    else if (terms.length < policy.maxTerms) terms.push(item);
  }

  if (keyPoints.length < policy.minKeyPoints || quiz.length < policy.minQuiz) {
    return { failure: 'not_grounded', dropped };
  }
  return { lesson: { title, summary, keyPoints, quiz, terms }, dropped };
}

// ---------------------------------------------------------------------------------------------
// Local provider: an extractive lesson built from the article's own sentences

interface Sentence { blockRef: number; text: string; first: boolean }

function splitSentences(source: LessonSource, policy: LessonPolicy): Sentence[] {
  const output: Sentence[] = [];
  for (const block of source.blocks) {
    const parts =
      source.language === 'zh'
        ? block.text.split(/(?<=[。！？!?])/)
        : block.text.split(/(?<=[.!?])\s+(?=[A-Z0-9“"‘'(])/);
    let first = true;
    for (const part of parts) {
      const text = part.trim();
      if (normalizeLessonText(text).length < policy.minQuoteChars) continue;
      output.push({ blockRef: block.index, text, first });
      first = false;
    }
  }
  return output;
}

/** Cuts at a word boundary in English. The result is always a contiguous span of `text`. */
function clip(text: string, limit: number, language: LessonLanguage): string {
  if (text.length <= limit) return text;
  let cut = text.slice(0, limit);
  if (language === 'en') {
    const space = cut.lastIndexOf(' ');
    if (space > limit - 30) cut = cut.slice(0, space);
  }
  return cut.replace(/[\s,;:，；：、]+$/, '');
}

function clipWithEllipsis(text: string, limit: number, language: LessonLanguage): string {
  return text.length <= limit ? text : `${clip(text, limit - 1, language)}…`;
}

/** The shortest readable form of a sentence: its first clause, when that clause can stand alone. */
function firstClause(text: string, language: LessonLanguage): string {
  const clause = text.split(language === 'zh' ? /[，；：]/ : /[,;:]\s/)[0].trim();
  return normalizeLessonText(clause).length >= (language === 'zh' ? 8 : 24) ? clause : text;
}

/** A small stable hash, so the correct option does not always sit in the same place. */
function seedOf(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

function placeAnswer(correct: string, wrong: string[], seed: number): { options: string[]; answerIndex: number } {
  const options = [...wrong];
  const answerIndex = seed % (wrong.length + 1);
  options.splice(answerIndex, 0, correct);
  return { options, answerIndex };
}

const EN_STOP = new Set(
  'about after again against because before between could every first other their there these those through under where which while would should article author'.split(' ')
);

type TokenClass = 'number' | 'name' | 'word';
interface Token { text: string; kind: TokenClass; at: number }

/** Gap candidates: numbers, then names and acronyms, then (English only) long content words. */
function tokens(text: string, language: LessonLanguage): Token[] {
  const output: Token[] = [];
  const pattern =
    language === 'zh'
      ? /\d+(?:\.\d+)?[%A-Za-z]*|[A-Za-z][A-Za-z0-9+-]*[A-Za-z0-9]/g
      : /\b(?:\d+(?:\.\d+)?%?|[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9])\b/g;
  for (const match of text.matchAll(pattern)) {
    const word = match[0];
    const at = match.index ?? 0;
    let kind: TokenClass | null = null;
    if (/^\d/.test(word)) kind = 'number';
    else if (/[A-Z].*[A-Z0-9]|^[A-Z][a-z]+[A-Z]/.test(word) || (language === 'en' && /^[A-Z]/.test(word) && at > 0))
      kind = 'name';
    else if (language === 'zh' && /^[A-Za-z]{2,}/.test(word)) kind = 'name';
    else if (language === 'en' && word.length >= 8 && !EN_STOP.has(word.toLowerCase())) kind = 'word';
    if (kind) output.push({ text: word, kind, at });
  }
  return output;
}

const CLASS_RANK: Record<TokenClass, number> = { number: 0, name: 1, word: 2 };

interface QuizDraft {
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  blockRef: number;
  quote: string;
}

function windowAround(text: string, at: number, length: number, limit: number): { start: number; end: number } {
  if (text.length <= limit) return { start: 0, end: text.length };
  let start = Math.max(0, at - Math.floor((limit - length) / 2));
  const end = Math.min(text.length, start + limit);
  start = Math.max(0, end - limit);
  return { start, end };
}

function explanationFor(sentence: Sentence, language: LessonLanguage, policy: LessonPolicy): string {
  const lead = language === 'zh' ? `原文第 ${sentence.blockRef + 1} 段：` : `Paragraph ${sentence.blockRef + 1} says: `;
  return lead + clipWithEllipsis(sentence.text, policy.maxExplanationChars - lead.length, language);
}

function clozeQuestion(
  sentence: Sentence,
  pool: Token[],
  language: LessonLanguage,
  seed: number,
  policy: LessonPolicy
): QuizDraft | null {
  const candidates = tokens(sentence.text, language).sort((a, b) => CLASS_RANK[a.kind] - CLASS_RANK[b.kind]);
  const normalizedSentence = normalizeLessonText(sentence.text);
  for (const answer of candidates) {
    const answerKey = normalizeLessonText(answer.text);
    const used = new Set([answerKey]);
    const wrong: string[] = [];
    const sameClass = pool.filter(token => token.kind === answer.kind);
    const ranked = [...sameClass, ...pool.filter(token => token.kind !== answer.kind)];
    for (const token of ranked) {
      const key = normalizeLessonText(token.text);
      // A distractor that also appears in this sentence would make two options look right.
      if (!key || used.has(key) || normalizedSentence.includes(key)) continue;
      used.add(key);
      wrong.push(token.text);
      if (wrong.length === 3) break;
    }
    if (wrong.length < 2) continue;
    const gap = '____';
    const blanked = sentence.text.slice(0, answer.at) + gap + sentence.text.slice(answer.at + answer.text.length);
    const lead = language === 'zh' ? '填空：' : 'Fill the gap: ';
    const room = policy.maxQuestionChars - lead.length - 2;
    const span = windowAround(blanked, answer.at, gap.length, room);
    const question =
      lead +
      (span.start > 0 ? '…' : '') +
      blanked.slice(span.start, span.end).trim() +
      (span.end < blanked.length ? '…' : '');
    const quoteSpan = windowAround(sentence.text, answer.at, answer.text.length, policy.maxQuoteChars);
    const { options, answerIndex } = placeAnswer(answer.text, wrong, seed);
    return {
      question,
      options,
      answerIndex,
      explanation: explanationFor(sentence, language, policy),
      blockRef: sentence.blockRef,
      quote: sentence.text.slice(quoteSpan.start, quoteSpan.end).trim()
    };
  }
  return null;
}

function statementQuestion(
  sentence: Sentence,
  others: string[],
  articleKey: string,
  language: LessonLanguage,
  seed: number,
  policy: LessonPolicy
): QuizDraft | null {
  const correct = clipWithEllipsis(sentence.text, policy.maxOptionChars, language);
  const wrong: string[] = [];
  const used = new Set([normalizeLessonText(correct)]);
  const byLength = [...others].sort(
    (a, b) => Math.abs(a.length - sentence.text.length) - Math.abs(b.length - sentence.text.length)
  );
  for (const text of byLength) {
    const option = clipWithEllipsis(text, policy.maxOptionChars, language);
    const key = normalizeLessonText(option);
    if (!key || used.has(key) || articleKey.includes(key)) continue;
    used.add(key);
    wrong.push(option);
    if (wrong.length === 3) break;
  }
  if (wrong.length < 2) return null;
  const { options, answerIndex } = placeAnswer(correct, wrong, seed);
  return {
    question: language === 'zh' ? '文章里说了下面哪一句？' : 'Which of these does the article say?',
    options,
    answerIndex,
    explanation: explanationFor(sentence, language, policy),
    blockRef: sentence.blockRef,
    quote: clip(sentence.text, policy.maxQuoteChars, language)
  };
}

const KEY_POINTS_BY_LEVEL: Record<LessonLevel, number> = { simple: 3, standard: 4, expert: 5 };

export interface LocalLessonInput {
  card: FeedCard;
  level: LessonLevel;
  /** Other cards; their sentences and names become wrong options. Never taught from. */
  pool: FeedCard[];
}

/**
 * The raw lesson JSON (LT-C2 shape) for one card. It is still passed through `parseLesson`, so the
 * local provider is held to the same grounding check as a model.
 */
export function localLessonOutput(input: LocalLessonInput, source: LessonSource, policy: LessonPolicy = LESSON_POLICY): string {
  const { card, level } = input;
  const language = source.language;
  const sentences = splitSentences(source, policy);
  const articleKey = normalizeLessonText(source.blocks.map(block => block.text).join(' '));

  const ordered = [...sentences.filter(sentence => sentence.first), ...sentences.filter(sentence => !sentence.first)];
  const pointSentences = ordered.slice(0, Math.min(KEY_POINTS_BY_LEVEL[level], policy.maxKeyPoints));
  const keyPoints = pointSentences.map(sentence => {
    const text = level === 'simple' ? firstClause(sentence.text, language) : sentence.text;
    return {
      text: clipWithEllipsis(text, policy.maxPointChars, language),
      blockRef: sentence.blockRef,
      quote: clip(sentence.text, policy.maxQuoteChars, language)
    };
  });

  const otherCards = input.pool.filter(other => other.id !== card.id);
  const otherSentences = otherCards.flatMap(other => {
    const otherSource = lessonSource(other, { ...policy, minSourceChars: { zh: 0, en: 0 } }).source;
    return otherSource && otherSource.language === language
      ? splitSentences(otherSource, policy).map(sentence => sentence.text)
      : [];
  });
  const tokenPool = [
    ...sentences.flatMap(sentence => tokens(sentence.text, language)),
    ...otherSentences.flatMap(text => tokens(text, language))
  ];

  // Simple asks "which sentence is in the article"; standard and expert ask for the missing word.
  const quiz: QuizDraft[] = [];
  // A question about a sentence shown as a key point just above it gives the answer away, so those
  // sentences are only used when the article has nothing else left.
  const shown = new Set(pointSentences);
  const quizOrder = [...sentences].sort(
    (a, b) => Number(shown.has(a)) - Number(shown.has(b)) || Number(a.first) - Number(b.first)
  );
  for (const sentence of quizOrder) {
    if (quiz.length >= policy.maxQuiz) break;
    const seed = seedOf(`${card.id}:${level}:${quiz.length}`);
    const cloze = level === 'simple' ? null : clozeQuestion(sentence, tokenPool, language, seed, policy);
    const item = cloze ?? statementQuestion(sentence, otherSentences, articleKey, language, seed, policy);
    if (item && !quiz.some(existing => existing.blockRef === item.blockRef && existing.quote === item.quote)) quiz.push(item);
  }

  const terms = card.tags
    .map(tag => collapse(tag))
    .filter(tag => tag.length > 0 && tag.length <= policy.maxTermChars)
    .flatMap(tag => {
      const found = sentences.find(sentence => sentence.text.toLowerCase().includes(tag.toLowerCase()));
      return found
        ? [{
            term: tag,
            definition: clipWithEllipsis(found.text, policy.maxDefinitionChars, language),
            blockRef: found.blockRef,
            quote: clip(found.text, policy.maxQuoteChars, language)
          }]
        : [];
    })
    .slice(0, policy.maxTerms);

  return JSON.stringify({
    title: clipWithEllipsis(collapse(card.title), policy.maxTitleChars, language),
    summary: clipWithEllipsis(collapse(card.summary), policy.maxSummaryChars, language),
    keyPoints,
    quiz,
    terms
  });
}

// ---------------------------------------------------------------------------------------------
// Provider

export interface LessonRequest extends LocalLessonInput {}

export interface LessonOutcome extends LessonResult {
  source?: LessonSource;
}

export interface LessonProvider {
  readonly id: 'local';
  generate(request: LessonRequest, signal: AbortSignal): Promise<LessonOutcome>;
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

export const localLessonProvider: LessonProvider = {
  id: 'local',
  async generate(request, signal) {
    if (signal.aborted) throw abortError();
    const prepared = lessonSource(request.card);
    if (!prepared.source) return { failure: prepared.failure, dropped: 0 };
    const result = parseLesson(localLessonOutput(request, prepared.source), prepared.source);
    if (signal.aborted) throw abortError();
    return { ...result, source: prepared.source };
  }
};
