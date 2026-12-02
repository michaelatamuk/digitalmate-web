import { describe, expect, it } from 'vitest';
import {
  LESSON_LEVELS,
  LESSON_POLICY as policy,
  canLearnCard,
  lessonSource,
  localLessonOutput,
  localLessonProvider,
  normalizeLessonText,
  parseLesson
} from '../src/lib/lesson';
import { seedFor } from '../src/data/seed';
import type { FeedCard } from '../src/types';

// Empty paragraphs stand in for the HarmonyOS image blocks: they keep their index but are never sent.
const englishBody = [
  '',
  'Most electric cars today use lithium-ion batteries filled with a liquid electrolyte that moves charge between the two electrodes.',
  'In a solid-state battery, the liquid inside is replaced by a solid layer, which makers say lowers the risk of fire.',
  '',
  'Early lab cells suggest charging could take about 10 minutes, far faster than the 30 to 40 minutes common today.',
  'A solid layer could also allow lithium-metal anodes, which store more energy in the same space and extend driving range.',
  'However, makers still struggle to produce them cheaply, and keeping the solid layer in contact with the electrodes over many cycles is hard.'
];

const card = (extra: Partial<FeedCard> = {}): FeedCard => ({
  id: 'fc-battery',
  source: 'news',
  sourceLabel: 'News',
  topic: 'AI & Tech',
  title: 'Why solid-state batteries could change electric cars',
  summary: 'A solid layer replaces the liquid inside the battery.',
  glyph: 'B',
  cover: '',
  readingTime: '3 min',
  published: 'today',
  url: 'https://example.test/batteries',
  body: englishBody,
  tags: ['Electrolyte', 'Batteries'],
  metric: '',
  ...extra
});

function goodOutput(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Solid-state batteries',
    summary: 'A solid layer replaces the liquid, promising safer and faster-charging cars.',
    keyPoints: [
      { text: 'The liquid electrolyte is swapped for a solid layer.', blockRef: 2, quote: 'the liquid inside is replaced by a solid layer' },
      { text: 'Charging could drop to about ten minutes.', blockRef: 4, quote: 'charging could take about 10 minutes' },
      { text: 'Cheap mass production is still the main problem.', blockRef: 6, quote: 'makers still struggle to produce them cheaply' }
    ] as Record<string, unknown>[],
    quiz: [
      { question: 'What replaces the liquid inside?', options: ['A solid layer', 'A metal case', 'A gas'], answerIndex: 0,
        explanation: 'The article says the liquid is replaced by a solid layer.', blockRef: 2, quote: 'replaced by a solid layer' },
      { question: 'How long could charging take?', options: ['About 10 minutes', 'Two hours', 'One day'], answerIndex: 0,
        explanation: 'Early lab cells suggest about 10 minutes.', blockRef: 4, quote: 'could take about 10 minutes' },
      { question: 'What is still hard?', options: ['Making them cheaply', 'Naming them', 'Painting them'], answerIndex: 0,
        explanation: 'Makers still struggle to produce them cheaply.', blockRef: 6, quote: 'struggle to produce them cheaply' }
    ] as Record<string, unknown>[],
    terms: [
      { term: 'Electrolyte', definition: 'The material that carries charge between electrodes.', blockRef: 1,
        quote: 'liquid electrolyte that moves charge between the two electrodes' }
    ] as Record<string, unknown>[] | undefined,
    ...overrides
  };
}

function source() {
  const result = lessonSource(card());
  if (!result.source) throw new Error('fixture article must be long enough');
  return result.source;
}

describe('lesson source', () => {
  it('keeps non-empty paragraphs with their reader positions and rejects missing or short articles', () => {
    expect(source().blocks.map(block => block.index)).toEqual([1, 2, 4, 5, 6]);
    expect(source().language).toBe('en');
    expect(lessonSource(undefined).failure).toBe('no_article');
    expect(lessonSource(card({ body: englishBody.slice(0, 3) })).failure).toBe('too_short');
    const capped = lessonSource(card(), { ...policy, maxSourceChars: 260, minSourceChars: { zh: 10, en: 10 } }).source;
    expect(capped?.blocks.map(block => block.index)).toEqual([1, 2]);
  });

  it('uses a lower minimum for Chinese text', () => {
    const zh = card({ body: ['固态电池用一层固体材料取代了电池内部的液体电解质，厂商表示这能降低起火风险。'.repeat(3), '早期实验电池显示，充电时间可能缩短到大约十分钟。'] });
    expect(lessonSource(zh).source?.language).toBe('zh');
    expect(lessonSource(zh, { ...policy, minSourceChars: { zh: policy.minSourceChars.en, en: policy.minSourceChars.en } }).failure)
      .toBe('too_short');
    expect(lessonSource(card({ body: ['太短了，只有一句话。'] })).failure).toBe('too_short');
  });

  it('offers lessons on loadable text articles only', () => {
    expect(canLearnCard(card())).toBe(true);
    expect(canLearnCard(card({ kind: 'video' }))).toBe(false);
    expect(canLearnCard(card({ source: 'youtube' }))).toBe(false);
    expect(canLearnCard(card({ source: 'reddit' }))).toBe(false);
    expect(canLearnCard(card({ audioUrl: 'https://example.test/a.mp3' }))).toBe(false);
    expect(canLearnCard(card({ id: 'rss_abc_123' })), 'an imported feed summary is not a lesson source').toBe(false);
    expect(canLearnCard(card({ body: ['Short teaser.'] }))).toBe(false);
  });
});

describe('lesson validation', () => {
  it('turns grounded output into a lesson whose every quote is found in its cited block', () => {
    const result = parseLesson(JSON.stringify(goodOutput()), source());
    expect(result.failure).toBeUndefined();
    expect(result.dropped).toBe(0);
    const lesson = result.lesson!;
    expect([lesson.keyPoints.length, lesson.quiz.length, lesson.terms.length]).toEqual([3, 3, 1]);
    const blocks = new Map(source().blocks.map(block => [block.index, normalizeLessonText(block.text)]));
    for (const item of [...lesson.keyPoints, ...lesson.quiz, ...lesson.terms]) {
      expect(blocks.get(item.blockRef)).toContain(normalizeLessonText(item.quote));
    }
  });

  it('accepts fenced JSON and spacing or punctuation differences in quotes', () => {
    const output = goodOutput();
    output.keyPoints[0].quote = 'the  liquid inside is replaced by a solid layer.';
    expect(parseLesson('```json\n' + JSON.stringify(output) + '\n```', source()).lesson?.keyPoints).toHaveLength(3);
  });

  it('drops a misquoted item, and too few items means no lesson', () => {
    const misquoted = goodOutput();
    misquoted.keyPoints.push({ text: 'They will be in every car by 2027.', blockRef: 4, quote: 'in every car by 2027' });
    const kept = parseLesson(JSON.stringify(misquoted), source());
    expect(kept.lesson?.keyPoints).toHaveLength(3);
    expect(kept.dropped).toBe(1);

    const ungrounded = goodOutput();
    ungrounded.keyPoints[1].quote = 'charging takes under a minute';
    const rejected = parseLesson(JSON.stringify(ungrounded), source());
    expect(rejected.lesson).toBeUndefined();
    expect(rejected.failure).toBe('not_grounded');
  });

  it.each([
    ['real text, wrong block', (point: Record<string, unknown>) => { point.blockRef = 4; }],
    ['empty paragraph, never sent', (point: Record<string, unknown>) => { point.blockRef = 3; }],
    ['non-integer ref', (point: Record<string, unknown>) => { point.blockRef = 2.5; }],
    ['quote too short', (point: Record<string, unknown>) => { point.quote = 'solid'; }],
    ['quote too long', (point: Record<string, unknown>) => { point.quote = 'x'.repeat(201); }],
    ['extra key', (point: Record<string, unknown>) => { point.extra = true; }]
  ])('rejects a key point: %s', (_name, change) => {
    const output = goodOutput();
    output.keyPoints.push({ text: 'Extra point.', blockRef: 2, quote: 'the liquid inside is replaced by a solid layer' });
    change(output.keyPoints[3]);
    const result = parseLesson(JSON.stringify(output), source());
    expect(result.lesson?.keyPoints).toHaveLength(3);
    expect(result.dropped).toBe(1);
  });

  it.each([
    ['duplicate options', (item: Record<string, unknown>) => { item.options = ['A solid layer', 'a solid layer!', 'A gas']; }],
    ['two options', (item: Record<string, unknown>) => { item.options = ['A solid layer', 'A gas']; }],
    ['answer out of range', (item: Record<string, unknown>) => { item.answerIndex = 3; }],
    ['answer as string', (item: Record<string, unknown>) => { item.answerIndex = '0'; }],
    ['give-away answer', (item: Record<string, unknown>) => {
      item.options = ['A thin solid ceramic layer that replaces the liquid electrolyte', 'Gas', 'Air'];
    }]
  ])('rejects a quiz item: %s', (_name, change) => {
    const output = goodOutput();
    change(output.quiz[0]);
    const result = parseLesson(JSON.stringify(output), source());
    expect(result.lesson?.quiz).toHaveLength(2);
    expect(result.dropped).toBe(1);
  });

  it('rejects malformed or schema-breaking output instead of repairing it', () => {
    expect(parseLesson('I cannot help with that.', source()).failure).toBe('invalid_output');
    expect(parseLesson('{"title":', source()).failure).toBe('invalid_output');
    expect(parseLesson(JSON.stringify(goodOutput({ html: '<b>x</b>' })), source()).failure).toBe('invalid_output');
    expect(parseLesson(JSON.stringify(goodOutput({ quiz: 'none' })), source()).failure).toBe('invalid_output');
    expect(parseLesson(JSON.stringify(goodOutput({ terms: undefined })), source()).lesson?.terms).toEqual([]);
  });

  it('matches Chinese quotes across full-width punctuation and spacing', () => {
    const zh = lessonSource(card({ body: [
      '固态电池用一层固体材料取代了电池内部的液体电解质，厂商表示这能降低起火风险。'.repeat(2),
      '早期实验电池显示，充电时间可能缩短到大约十分钟，远快于目前常见的三十到四十分钟。'.repeat(2),
      '不过，厂商仍难以低成本量产，而且让固体层在多次循环中与电极保持接触也很困难。'.repeat(2)
    ] })).source!;
    const output = goodOutput({
      keyPoints: [
        { text: '液体换成固体。', blockRef: 0, quote: '用一层固体材料取代了电池内部的液体电解质' },
        { text: '充电更快。', blockRef: 1, quote: '充电时间可能缩短到大约十分钟,远快于' },
        { text: '量产仍难。', blockRef: 2, quote: '厂商仍难以低成本量产' }
      ],
      quiz: goodOutput().quiz.slice(0, 2).map((item, index) => ({
        ...item,
        blockRef: index,
        quote: index === 0 ? '取代了电池内部的液体电解质' : '可能缩短到大约十分钟'
      })),
      terms: []
    });
    const result = parseLesson(JSON.stringify(output), zh);
    expect(result.failure).toBeUndefined();
    expect(result.lesson?.keyPoints).toHaveLength(3);
  });
});

describe('local lesson provider', () => {
  for (const lang of ['en', 'zh'] as const) {
    const cards = seedFor(lang).seedCards;
    const learnable = cards.filter(item => canLearnCard(item));

    it(`builds a grounded lesson for every ${lang} seed article at every level`, () => {
      expect(learnable.length).toBeGreaterThanOrEqual(5);
      for (const item of learnable) {
        for (const level of LESSON_LEVELS) {
          const prepared = lessonSource(item).source!;
          const result = parseLesson(localLessonOutput({ card: item, level, pool: cards }, prepared), prepared);
          expect(result.failure, `${item.id} ${level}`).toBeUndefined();
          expect(result.dropped, `${item.id} ${level}: the local provider must pass its own check`).toBe(0);
          expect(result.lesson!.keyPoints.length).toBeGreaterThanOrEqual(policy.minKeyPoints);
          expect(result.lesson!.quiz.length).toBeGreaterThanOrEqual(policy.minQuiz);
        }
      }
    });
  }

  it('is deterministic, follows the level and spreads the correct answer', () => {
    const cards = seedFor('en').seedCards;
    const item = cards.find(entry => canLearnCard(entry))!;
    const prepared = lessonSource(item).source!;
    const once = localLessonOutput({ card: item, level: 'standard', pool: cards }, prepared);
    expect(localLessonOutput({ card: item, level: 'standard', pool: cards }, prepared)).toBe(once);
    const counts = LESSON_LEVELS.map(level =>
      parseLesson(localLessonOutput({ card: item, level, pool: cards }, prepared), prepared).lesson!.keyPoints.length
    );
    expect(counts).toEqual([3, 4, 5]);
    const answers = new Set(
      cards.filter(entry => canLearnCard(entry)).flatMap(entry => {
        const lesson = parseLesson(localLessonOutput({ card: entry, level: 'expert', pool: cards }, lessonSource(entry).source!), lessonSource(entry).source!).lesson!;
        return lesson.quiz.map(question => question.answerIndex);
      })
    );
    expect(answers.size).toBeGreaterThan(1);
  });

  it('does not quiz on a sentence the key points already show, while others are left', () => {
    for (const lang of ['en', 'zh'] as const) {
      const cards = seedFor(lang).seedCards;
      for (const item of cards.filter(entry => canLearnCard(entry))) {
        const prepared = lessonSource(item).source!;
        const lesson = parseLesson(localLessonOutput({ card: item, level: 'standard', pool: cards }, prepared), prepared).lesson!;
        const sentenceCount = prepared.blocks
          .flatMap(block => block.text.split(lang === 'zh' ? /(?<=[。！？])/ : /(?<=[.!?])\s+/))
          .filter(text => text.trim()).length;
        const pointQuotes = new Set(lesson.keyPoints.map(point => normalizeLessonText(point.quote)));
        const repeated = lesson.quiz.filter(question =>
          [...pointQuotes].some(quote => quote.includes(normalizeLessonText(question.quote)))
        ).length;
        const free = Math.max(0, sentenceCount - lesson.keyPoints.length);
        expect(repeated, `${lang} ${item.id}`).toBeLessThanOrEqual(Math.max(0, lesson.quiz.length - free));
      }
    }
  });

  it('never offers a wrong option that the article itself contains', () => {
    for (const lang of ['en', 'zh'] as const) {
      const cards = seedFor(lang).seedCards;
      for (const item of cards.filter(entry => canLearnCard(entry))) {
        const prepared = lessonSource(item).source!;
        const article = normalizeLessonText(prepared.blocks.map(block => block.text).join(' '));
        const lesson = parseLesson(localLessonOutput({ card: item, level: 'simple', pool: cards }, prepared), prepared).lesson!;
        for (const question of lesson.quiz) {
          question.options.forEach((option, index) => {
            if (index !== question.answerIndex) expect(article.includes(normalizeLessonText(option)), option).toBe(false);
          });
        }
      }
    }
  });

  it('reports why a card cannot be taught and honours cancellation', async () => {
    const controller = new AbortController();
    expect((await localLessonProvider.generate({ card: card({ body: ['Too short.'] }), level: 'standard', pool: [] }, controller.signal)).failure).toBe('too_short');
    const ok = await localLessonProvider.generate({ card: card(), level: 'standard', pool: seedFor('en').seedCards }, controller.signal);
    expect(ok.lesson).toBeDefined();
    expect(ok.source?.blocks.length).toBeGreaterThan(0);
    controller.abort();
    await expect(localLessonProvider.generate({ card: card(), level: 'standard', pool: [] }, controller.signal)).rejects.toThrow(/Abort/);
  });
});
