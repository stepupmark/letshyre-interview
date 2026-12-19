import { useEffect, useRef } from "react";
import { Keyboard } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import QuestionShell from "../QuestionShell";
import { useTranslation } from "react-i18next";
import { useAnswerDraft } from "@/lib/answerDraft";
import { MAX_CHARS, MAX_WORDS, clampAnswer, countWords } from "@/lib/answerLimit";
import { cn } from "@/lib/utils";

import { toast } from "sonner";

export default function TypingQuestion({
  question,
  onSubmit,
  questionNumber,
  endTime,
  submitting,
  isLastQuestion,
  draftKey,
}) {
  const { t, i18n } = useTranslation("questions");
  const [value, setValue] = useAnswerDraft(draftKey);
  const composing = useRef(false);
  const locale = i18n.language;
  const words = countWords(value, locale);
  const atLimit = words >= MAX_WORDS;

  // A draft saved before the limit existed can be longer.
  useEffect(() => {
    setValue((v) => clampAnswer(v, locale));
  }, [locale, setValue]);

  const handleChange = (e) => {
    const next = e.target.value;
    // Clamping mid-composition would cut a half-typed IME word.
    setValue(composing.current ? next : clampAnswer(next, locale));
  };

  const handleCompositionEnd = (e) => {
    composing.current = false;
    setValue(clampAnswer(e.target.value, locale));
  };

  const handleNext = () => {
    if (!value.trim()) {
      toast.error(t("typing.provideAnswer"));
      return;
    }
    onSubmit({
      answer_text: value,
    });
  };

  const questionText = question?.text || question?.question || "";

  return (
    <QuestionShell
      badgeText={t("typing.badge")}
      questionNumber={questionNumber}
      questionText={questionText}
      onNext={handleNext}
      endTime={endTime}
      submitting={submitting}
      isLastQuestion={isLastQuestion}
    >
      <div
        id="typing-limit-notice"
        className="mb-4 flex items-start gap-3 rounded-xl border border-blue-200 border-l-4 border-l-blue-500 bg-blue-50 px-4 py-3"
      >
        <Keyboard className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
        <div className="text-sm leading-6">
          <p className="font-semibold text-blue-900">{t("typing.noticeTitle")}</p>
          <p className="text-slate-700">{t("typing.limitNotice", { max: MAX_WORDS })}</p>
        </div>
      </div>

      <Textarea
        value={value}
        onChange={handleChange}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={handleCompositionEnd}
        onCopy={(e) => e.preventDefault()}
        onPaste={(e) => e.preventDefault()}
        onCut={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        maxLength={MAX_CHARS}
        aria-describedby="typing-limit-notice"
        placeholder={t("typing.placeholder")}
        className="min-h-[160px] resize-none rounded-2xl border-blue-200 px-4 py-3 focus-visible:ring-2 focus-visible:ring-blue-300"
      />

      <div className="mt-3 flex items-center justify-end gap-3 text-sm">
        <span aria-live="polite" className="font-medium text-red-600">
          {atLimit ? t("typing.limitReached") : ""}
        </span>
        <span
          className={cn(
            "tabular-nums",
            atLimit
              ? "text-red-600"
              : words >= MAX_WORDS * 0.9
                ? "text-amber-600"
                : "text-slate-500",
          )}
        >
          {t("typing.wordCount", { count: words, max: MAX_WORDS })}
        </span>
      </div>
    </QuestionShell>
  );
}
