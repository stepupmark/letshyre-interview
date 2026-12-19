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
const atLimit = `${Array.from({ length: 200 }, (_, i) => `w${i}`).join(" ")} `;

const renderTyping = () => {
  const onSubmit = vi.fn();
  render(
    <TypingQuestion
      question={{ text: "Tell me about yourself." }}
      onSubmit={onSubmit}
      questionNumber={1}
      endTime={Date.now() + 60_000}
      draftKey={draftKey}
    />,
  );
  return onSubmit;
};

describe("TypingQuestion", () => {
  it("tells the candidate the limit and stops input past it", () => {
    const onSubmit = renderTyping();
    expect(screen.getByText(/This is a typing question/)).toBeInTheDocument();
    expect(screen.getByText(/up to 200 words/)).toBeInTheDocument();

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: `${atLimit}extra` } });

    expect(input).toHaveValue(atLimit);
    expect(screen.getByText("200 / 200 words")).toBeInTheDocument();
    expect(screen.getByText("Word limit reached")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /next question/i }));
    expect(onSubmit).toHaveBeenCalledWith({ answer_text: atLimit });
  });

  it("trims a restored draft that is over the limit", () => {
    sessionStorage.setItem(draftKey, `${atLimit}one two`);
    renderTyping();

    expect(screen.getByRole("textbox")).toHaveValue(atLimit);
    expect(sessionStorage.getItem(draftKey)).toBe(atLimit);
  });

  it("waits for IME composition to finish before trimming", () => {
    renderTyping();
    const input = screen.getByRole("textbox");

    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: `${atLimit}fo` } });
    expect(input).toHaveValue(`${atLimit}fo`);

    fireEvent.compositionEnd(input, { target: { value: `${atLimit}four` } });
    expect(input).toHaveValue(atLimit);
  });
});
