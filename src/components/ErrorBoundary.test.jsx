import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";
import { subscribeToViolationLog } from "@/lib/violationLog";

let shouldThrow;
let thrown;

function Bomb() {
  if (shouldThrow) throw thrown;
  return <p>question</p>;
}

let records;
let unsubscribe;

beforeEach(() => {
  shouldThrow = true;
  records = [];
  unsubscribe = subscribeToViolationLog((record) => records.push(record));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

const tryAgain = () => fireEvent.click(screen.getByRole("button"));

describe("ErrorBoundary", () => {
  it("records a render crash in the proctoring log without a strike", () => {
    thrown = new TypeError("item.replace is not a function");
    render(
      <ErrorBoundary name="question_panel">
        <Bomb />
      </ErrorBoundary>,
    );

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      source: "session",
      type: "UI_ERROR",
      outcome: "render_failed",
      section: "question_panel",
      error: "item.replace is not a function",
      counts_as_strike: false,
    });
  });

  it("re-renders the section on retry after a render crash", () => {
    thrown = new Error("boom");
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    shouldThrow = false;
    tryAgain();

    expect(screen.getByText("question")).toBeInTheDocument();
  });

  it("reloads the page on retry when a code chunk failed to load", () => {
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload });
    thrown = new TypeError("Failed to fetch dynamically imported module: /assets/Mcq-abc.js");
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    expect(records[0].outcome).toBe("chunk_load_failed");
    tryAgain();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
