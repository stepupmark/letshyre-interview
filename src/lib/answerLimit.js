export const MAX_WORDS = 200;
export const MAX_CHARS = 1600;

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

export function clampAnswer(text, locale) {
  const extra = text ? wordsOf(text, locale)[MAX_WORDS] : undefined;
  const cut = extra ? text.slice(0, extra.index) : text;
  return cut.length > MAX_CHARS ? cut.slice(0, MAX_CHARS) : cut;
}
