import { fireEvent, render, screen, within } from "@testing-library/react";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import ScoreCard from "./ScoreCard";
import interviewEn from "@/i18n/locales/en/interview.json";
import commonEn from "@/i18n/locales/en/common.json";

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { interview: interviewEn, common: commonEn } },
    ns: ["interview", "common"],
    defaultNS: "interview",
    interpolation: { escapeValue: false },
  });
});

vi.mock("@/lib/electronRecording", () => ({ stopProctoringOnce: vi.fn() }));

const VOICE_URL =
  "https://letshyre-aws-prod.s3.amazonaws.com/media/interview_answer_audio/61aa04d1/7_b51d1bb6.webm?X-Amz-Expires=3600&X-Amz-Signature=8845931f";

// Shapes copied from real scorecard responses.
const breakdown = [
  {
    question_number: 1,
    type: "AUDIO",
    question_text: "Voice question 1",
    answer_provided: "",
    audio_file_provided: true,
    audio_data: "audio_answer.webm",
    candidate_audio_file_url: VOICE_URL,
    transcript: "MBC 뉴스 이덕영입니다.",
    is_correct: false,
  },
  {
    question_number: 2,
    type: "TYPING",
    question_text: "Typed question 2",
    answer_provided: "line one\nline two",
    is_correct: false,
  },
  {
    question_number: 3,
    type: "PSEUDOCODE_MCQ",
    question_text: "Pseudocode question 3",
    answer_provided: "A. Returns the fetched data every time",
    correct_answer: "B. Returns cached data if valid, else fetches new data",
    is_correct: false,
  },
  {
    question_number: 4,
    type: "MCQ",
    question_text: "Choice question 4",
    answer_provided: "B. It prevents reassignment.",
    correct_answer: "B. It prevents reassignment.",
    is_correct: true,
  },
  {
    question_number: 5,
    type: "CODING",
    question_text: "Coding question 5",
    answer_provided: "var a = 10",
    is_correct: false,
  },
  {
    question_number: 6,
    type: "TYPING",
    question_text: "Typed question 6",
    answer_provided: "   ",
    is_correct: false,
  },
  {
    question_number: 7,
    type: "AUDIO",
    question_text: "Voice question 7",
    answer_provided: "",
    audio_file_provided: false,
    audio_data: null,
    candidate_audio_file_url: null,
    transcript: null,
    is_correct: false,
  },
];

const renderCard = (props = {}) =>
  render(
    <ScoreCard
      scorecard={{
        overall_score: 21.5,
        comm_metrics: {},
        strengths: [],
        areas_for_improvement: [],
        recommendations: [],
        question_breakdown: breakdown,
      }}
      {...props}
    />,
  );

const card = (text) => within(screen.getByText(text).closest(".rounded-2xl"));

describe("ScoreCard question breakdown", () => {
  it("shows every question in the response, in order", () => {
    renderCard();

    const shown = screen.getAllByText(/question \d$/i).map((node) => node.textContent);
    expect(shown).toEqual(breakdown.map((q) => q.question_text));
  });

  it("shows only correct or incorrect for voice questions, never the transcript", () => {
    renderCard();

    for (const text of ["Voice question 1", "Voice question 7"]) {
      const voice = card(text);
      expect(voice.getByText("Incorrect")).toBeInTheDocument();
      expect(voice.queryByText("Not answered")).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/MBC/)).not.toBeInTheDocument();
    expect(screen.queryByText(/audio_answer/)).not.toBeInTheDocument();
  });

  it("plays a voice answer from its recording URL", () => {
    renderCard();

    const voice = card("Voice question 1");
    expect(voice.getByText("Your Answer")).toBeInTheDocument();
    const player = voice.getByLabelText("Recording of your answer");
    expect(player.tagName).toBe("AUDIO");
    expect(player).toHaveAttribute("src", VOICE_URL);
    expect(player).toHaveAttribute("controls");
    expect(player).toHaveAttribute("preload", "metadata");
  });

  it("offers no way to download a recording", () => {
    renderCard();

    const player = screen.getByLabelText("Recording of your answer");
    expect(player).toHaveAttribute("controlsList", "nodownload");
    // Right-click would offer "Save audio as…".
    expect(fireEvent.contextMenu(player)).toBe(false);
  });

  it("says so when a voice question has no recording", () => {
    renderCard();

    const voice = card("Voice question 7");
    expect(voice.getByText("No recording available")).toBeInTheDocument();
    expect(voice.queryByLabelText("Recording of your answer")).not.toBeInTheDocument();
  });

  it.each([
    ["a javascript: URL", "javascript:alert(1)"],
    ["plain http from another site", "http://example.com/answer.webm"],
  ])("does not play %s", (_label, url) => {
    renderCard({
      scorecard: {
        overall_score: 0,
        question_breakdown: [{ ...breakdown[0], candidate_audio_file_url: url }],
      },
    });

    expect(screen.queryByLabelText("Recording of your answer")).not.toBeInTheDocument();
    expect(screen.getByText("No recording available")).toBeInTheDocument();
  });

  it("says the recording couldn't load when the URL has expired", () => {
    renderCard();

    fireEvent.error(screen.getByLabelText("Recording of your answer"));

    const voice = card("Voice question 1");
    expect(voice.getByRole("status")).toHaveTextContent("Couldn't load this recording.");
    expect(voice.queryByLabelText("Recording of your answer")).not.toBeInTheDocument();
  });

  it("plays one recording at a time", () => {
    renderCard({
      scorecard: {
        overall_score: 0,
        question_breakdown: [breakdown[0], { ...breakdown[0], question_number: 2 }],
      },
    });

    const [first, second] = screen.getAllByLabelText("Recording of your answer");
    Object.defineProperty(first, "paused", { value: false, configurable: true });
    first.pause = vi.fn();

    fireEvent.play(second);

    expect(first.pause).toHaveBeenCalledTimes(1);
  });

  it("shows a typed answer as it was entered", () => {
    renderCard();

    expect(card("Typed question 2").getByText(/line one\s+line two/)).toBeInTheDocument();
  });

  it("shows the picked and the correct answer for choice questions", () => {
    renderCard();

    const wrong = card("Pseudocode question 3");
    expect(wrong.getByText(/A\. Returns the fetched data every time/)).toBeInTheDocument();
    expect(wrong.getByText("Correct answer")).toBeInTheDocument();
    expect(
      wrong.getByText("B. Returns cached data if valid, else fetches new data"),
    ).toBeInTheDocument();
    expect(wrong.getByText("✗")).toBeInTheDocument();

    const right = card("Choice question 4");
    expect(right.getByText("Correct")).toBeInTheDocument();
    expect(right.getByText("✓")).toBeInTheDocument();
  });

  it("shows a coding answer in a code block", () => {
    renderCard();

    const code = card("Coding question 5").getByText("var a = 10");
    expect(code.closest("pre")).not.toBeNull();
  });

  it("marks a blank typed answer as not answered", () => {
    renderCard();

    const blank = card("Typed question 6");
    expect(blank.getByText("Not answered")).toBeInTheDocument();
    expect(blank.getByText("No answer provided")).toBeInTheDocument();
  });

  it("counts the answered questions", () => {
    renderCard();

    expect(screen.getByText("5 of 7 answered")).toBeInTheDocument();
  });
});

describe("ScoreCard overall score", () => {
  it("shows a whole-number percentage", async () => {
    render(
      <ScoreCard
        scorecard={{ overall_score: 17.7, comm_metrics: { clarity: 33.3 }, question_breakdown: [] }}
      />,
    );

    expect(await screen.findByText("18")).toBeInTheDocument();
    expect(screen.queryByText("17.7")).not.toBeInTheDocument();
    expect(await screen.findByText("33%")).toBeInTheDocument();
  });
});

describe("ScoreCard ending", () => {
  it.each([
    ["completed", "Interview complete"],
    ["expired", "Time's up"],
    ["terminated", "Interview ended early"],
    ["auto-submitted", "Interview submitted"],
  ])("titles a %s interview %j", (endReason, title) => {
    renderCard({ endReason });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(title);
  });

  it("treats a missing reason as a normal finish", () => {
    renderCard();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Interview complete");
  });
});

describe("ScoreCard next steps", () => {
  it("says what happens next, with no reference code", () => {
    renderCard();

    expect(screen.getByText("What happens next")).toBeInTheDocument();
    expect(screen.queryByText(/Reference code|LH-/)).not.toBeInTheDocument();
  });

  it("explains a cut-short interview differently from a finished one", () => {
    renderCard({ endReason: "terminated" });
    expect(screen.getByText(/answers you gave so far/)).toBeInTheDocument();
  });
});
