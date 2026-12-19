import { DEFAULT_MAX_WORDS, MAX_CHARS, clampAnswer, countWords, limitFor } from "./answerLimit";

describe("answerLimit", () => {
  it("counts words, not spaces, punctuation or unspaced scripts as one", () => {
    expect(countWords("  I build   APIs.\nIn Go!  ", "en")).toBe(5);
    expect(countWords("", "en")).toBe(0);
    expect(countWords("私はエンジニアです", "ja")).toBeGreaterThan(1);
  });

  it("cuts at the word limit and at the character backstop", () => {
    expect(clampAnswer("one two three", 3, "en")).toBe("one two three");
    expect(clampAnswer("one, two. three four", 2, "en")).toBe("one, two. ");
    expect(clampAnswer("a".repeat(MAX_CHARS + 50), 100, "en")).toHaveLength(MAX_CHARS);
  });

  it("uses the question's max_words only when it is a positive integer", () => {
    expect(limitFor({ max_words: 40 })).toBe(40);
    expect(limitFor({ max_words: "40" })).toBe(40);
    expect(limitFor({ max_words: 0 })).toBe(DEFAULT_MAX_WORDS);
    expect(limitFor({ max_words: "abc" })).toBe(DEFAULT_MAX_WORDS);
    expect(limitFor(undefined)).toBe(DEFAULT_MAX_WORDS);
  });
});
