import { fireEvent, render, screen } from "@testing-library/react";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import TypingQuestion from "./TypingQuestion";
import questionsEn from "@/i18n/locales/en/questions.json";

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { questions: questionsEn } },
    ns: ["questions"],
    defaultNS: "questions",
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => sessionStorage.clear());

const draftKey = "answer_draft:i1:1";

const renderTyping = (props = {}) => {
  const onSubmit = vi.fn();
  render(
    <TypingQuestion
      question={{ text: "Tell me about yourself.", max_words: 3 }}
      onSubmit={onSubmit}
      questionNumber={1}
      endTime={Date.now() + 60_000}
      draftKey={draftKey}
      {...props}
    />,
  );
  return onSubmit;
};

describe("TypingQuestion", () => {
  it("tells the candidate the limit and stops input past it", () => {
    const onSubmit = renderTyping();
    expect(screen.getByText(/up to 3 words/)).toBeInTheDocument();

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "I build APIs daily" } });

    expect(input).toHaveValue("I build APIs ");
    expect(screen.getByText("3 / 3 words")).toBeInTheDocument();
    expect(screen.getByText("Word limit reached")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /next question/i }));
    expect(onSubmit).toHaveBeenCalledWith({ answer_text: "I build APIs " });
  });

  it("trims a restored draft that is over the limit", () => {
    sessionStorage.setItem(draftKey, "one two three four five");
    renderTyping();

    expect(screen.getByRole("textbox")).toHaveValue("one two three ");
    expect(sessionStorage.getItem(draftKey)).toBe("one two three ");
  });

  it("waits for IME composition to finish before trimming", () => {
    renderTyping();
    const input = screen.getByRole("textbox");

    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "one two three fo" } });
    expect(input).toHaveValue("one two three fo");

    fireEvent.compositionEnd(input, { target: { value: "one two three four" } });
    expect(input).toHaveValue("one two three ");
  });
});
