export const DEFAULT_MAX_WORDS = 100;
export const MAX_CHARS = 800;

const segmenters = new Map();

// Splitting on spaces miscounts ja, ko and similar scripts.
function wordsOf(text, locale) {
  if (!segmenters.has(locale)) {
    segmenters.set(locale, new Intl.Segmenter(locale, { granularity: "word" }));
  }
  return [...segmenters.get(locale).segment(text)].filter((s) => s.isWordLike);
}

export function countWords(text, locale) {
  return text ? wordsOf(text, locale).length : 0;
}

export function clampAnswer(text, maxWords, locale) {
  const extra = text ? wordsOf(text, locale)[maxWords] : undefined;
  const cut = extra ? text.slice(0, extra.index) : text;
  return cut.length > MAX_CHARS ? cut.slice(0, MAX_CHARS) : cut;
}

export function limitFor(question) {
  const n = Number(question?.max_words);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_WORDS;
}
