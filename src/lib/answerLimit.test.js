import { MAX_CHARS, MAX_WORDS, clampAnswer, countWords } from "./answerLimit";

const wordsText = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("answerLimit", () => {
  it("counts words, not spaces, punctuation or unspaced scripts as one", () => {
    expect(countWords("  I build   APIs.\nIn Go!  ", "en")).toBe(5);
    expect(countWords("", "en")).toBe(0);
    expect(countWords("私はエンジニアです", "ja")).toBeGreaterThan(1);
  });

  it("cuts at the word limit and at the character backstop", () => {
    expect(clampAnswer(wordsText(MAX_WORDS), "en")).toBe(wordsText(MAX_WORDS));
    expect(clampAnswer(`${wordsText(MAX_WORDS)}. extra`, "en")).toBe(`${wordsText(MAX_WORDS)}. `);
    expect(clampAnswer("a".repeat(MAX_CHARS + 50), "en")).toHaveLength(MAX_CHARS);
  });
});
