import { useEffect, useRef } from "react";
import { Info } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import QuestionShell from "../QuestionShell";
import { useTranslation } from "react-i18next";
import { useAnswerDraft } from "@/lib/answerDraft";
import { MAX_CHARS, clampAnswer, countWords, limitFor } from "@/lib/answerLimit";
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
  const maxWords = limitFor(question);
  const words = countWords(value, locale);
  const atLimit = words >= maxWords;

  // A draft saved before the limit existed can be longer.
  useEffect(() => {
    setValue((v) => clampAnswer(v, maxWords, locale));
  }, [maxWords, locale, setValue]);

  const handleChange = (e) => {
    const next = e.target.value;
    // Clamping mid-composition would cut a half-typed IME word.
    setValue(composing.current ? next : clampAnswer(next, maxWords, locale));
  };

  const handleCompositionEnd = (e) => {
    composing.current = false;
    setValue(clampAnswer(e.target.value, maxWords, locale));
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
      <p
        id="typing-limit-notice"
        className="mb-3 flex items-start gap-2 rounded-xl bg-blue-50 px-3 py-2 text-sm text-slate-600"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" aria-hidden="true" />
        <span>{t("typing.limitNotice", { max: maxWords })}</span>
      </p>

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
              : words >= maxWords * 0.9
                ? "text-amber-600"
                : "text-slate-500",
          )}
        >
          {t("typing.wordCount", { count: words, max: maxWords })}
        </span>
      </div>
    </QuestionShell>
  );
}
