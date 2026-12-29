import { act, renderHook, waitFor } from "@testing-library/react";
import { AUDIO_WAIT_MS, useAutoSubmitFlow } from "./useAutoSubmitFlow";
import { clearAudioDrafts, keepAudio, registerRecorder } from "@/lib/audioDraft";
import { TERMINATION_REASONS } from "@/lib/terminationReasons";
import { MAX_INTERNET_DISCONNECTS, SESSION_STATUS } from "@/config/interview";
import { resetViolationSummary, subscribeToViolationLog } from "@/lib/violationLog";

const mutateAsync = vi.fn();

vi.mock("@mutations/useAutoSubmitMutation", () => ({
  useAutoSubmitMutation: () => ({ mutateAsync }),
}));

const VIOLATIONS_ALLOWED = 3;

const SUCCESS_RESPONSE = {
  success: true,
  data: { ai: { total_score: 8 }, scorecard: { total: 8 } },
};

function activeSession(overrides = {}) {
  return {
    interview_id: "i1",
    session_id: "s1",
    status: SESSION_STATUS.ACTIVE,
    violations: 0,
    internet_disconnect_count: 0,
    ...overrides,
  };
}

function setup({ session, timeLeft = 600 } = {}) {
  const setSession = vi.fn();
  const utils = renderHook(() =>
    useAutoSubmitFlow({
      session,
      setSession,
      timeLeft,
      violationsAllowed: VIOLATIONS_ALLOWED,
    }),
  );
  return { ...utils, setSession };
}

describe("useAutoSubmitFlow triggers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
  });

  it("submits with TIME_EXPIRED when the timer runs out", async () => {
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(result.current.autoSubmitReason).toBe(TERMINATION_REASONS.TIME_EXPIRED);
  });

  it("submits with VIOLATION_LIMIT when violations reach the allowance", async () => {
    const { result } = setup({
      session: activeSession({ violations: VIOLATIONS_ALLOWED }),
    });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(result.current.autoSubmitReason).toBe(TERMINATION_REASONS.VIOLATION_LIMIT);
  });

  it("submits with NETWORK_DISCONNECTS when disconnects reach the limit", async () => {
    const { result } = setup({
      session: activeSession({ internet_disconnect_count: MAX_INTERNET_DISCONNECTS }),
    });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(result.current.autoSubmitReason).toBe(TERMINATION_REASONS.NETWORK_DISCONNECTS);
  });

  it("stays put while time remains and no limit is reached", async () => {
    setup({ session: activeSession(), timeLeft: 120 });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("does not submit one violation short of the allowance", async () => {
    setup({ session: activeSession({ violations: VIOLATIONS_ALLOWED - 1 }) });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("does not re-submit a session that already completed", async () => {
    setup({
      session: activeSession({ status: SESSION_STATUS.COMPLETED, violations: 99 }),
      timeLeft: 0,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("resumes a restored expired session that never got a scorecard", async () => {
    setup({ session: activeSession({ status: SESSION_STATUS.EXPIRED }) });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  });

  it("leaves a restored expired session alone once it has a scorecard", async () => {
    setup({
      session: activeSession({ status: SESSION_STATUS.EXPIRED, scorecard: { total: 5 } }),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});

describe("useAutoSubmitFlow submission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
  });

  it("freezes the session to EXPIRED before calling the API", async () => {
    const { setSession } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());

    const updater = setSession.mock.calls[0][0];
    expect(updater(activeSession())).toMatchObject({ status: SESSION_STATUS.EXPIRED });
  });

  const finalUpdate = async (setSession) => {
    await waitFor(() => expect(setSession).toHaveBeenCalledTimes(2), { timeout: 3000 });
    return setSession.mock.calls[1][0](activeSession());
  };

  it("records how the interview ended with the scorecard", async () => {
    const { setSession } = setup({ session: activeSession(), timeLeft: 0 });

    expect(await finalUpdate(setSession)).toMatchObject({
      status: SESSION_STATUS.COMPLETED,
      end_reason: "expired",
    });
  });

  it("records a backend termination as terminated", async () => {
    mutateAsync.mockResolvedValue({
      success: true,
      data: { ai: { completed: true, terminated: true, scorecard: {} } },
    });
    const { setSession } = setup({
      session: activeSession({ internet_disconnect_count: MAX_INTERNET_DISCONNECTS }),
    });

    expect(await finalUpdate(setSession)).toMatchObject({ end_reason: "terminated" });
  });

  it("sends the interview and session ids", async () => {
    setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync).toHaveBeenCalledWith({
      interview_id: "i1",
      session_id: "s1",
      reason: TERMINATION_REASONS.TIME_EXPIRED,
    });
  });

  it("sends the unsubmitted answer of the current question", async () => {
    sessionStorage.setItem("answer_draft:i1:10", "def solve(): pass");
    setup({ session: activeSession({ current_index: 10 }), timeLeft: 0 });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync).toHaveBeenCalledWith({
      interview_id: "i1",
      session_id: "s1",
      reason: TERMINATION_REASONS.TIME_EXPIRED,
      answer: "def solve(): pass",
    });
    await waitFor(() => expect(sessionStorage.getItem("answer_draft:i1:10")).toBeNull());
    sessionStorage.clear();
  });

  it("flags success once the response is parsed", async () => {
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitSuccess).toBe(true));
    expect(result.current.autoSubmitError).toBeNull();
  });

  it("surfaces the server message when submission fails", async () => {
    mutateAsync.mockRejectedValue({ response: { data: { message: "Server exploded" } } });
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitError).toBe("Server exploded"));
  });

  it("treats a malformed response as a failure", async () => {
    mutateAsync.mockResolvedValue({ success: false });
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() =>
      expect(result.current.autoSubmitError).toBe("Invalid auto submit response"),
    );
  });

  it("submits once when every trigger fires in the same render", async () => {
    const { result } = setup({
      session: activeSession({
        violations: VIOLATIONS_ALLOWED,
        internet_disconnect_count: MAX_INTERNET_DISCONNECTS,
      }),
      timeLeft: 0,
    });

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    await waitFor(() => expect(result.current.autoSubmitSuccess).toBe(true));

    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("still allows a retry after a failure", async () => {
    mutateAsync.mockRejectedValueOnce(new Error("Server exploded"));
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitError).toBe("Server exploded"));

    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
    await act(async () => {
      await result.current.autoSubmit(TERMINATION_REASONS.TIME_EXPIRED);
    });

    expect(mutateAsync).toHaveBeenCalledTimes(2);
    expect(result.current.autoSubmitSuccess).toBe(true);
  });

  it("blames connectivity only when the browser is actually offline", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    mutateAsync.mockRejectedValue(new Error("Network Error"));

    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitError).toMatch(/offline/i));
    onLine.mockRestore();
  });
});

describe("useAutoSubmitFlow log", () => {
  let ended;
  let stop;

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    resetViolationSummary();
    ended = [];
    stop = subscribeToViolationLog((event) => {
      if (event.type === "INTERVIEW_ENDED") ended.push(event);
    });
  });

  afterEach(() => stop());

  it("records why the interview stopped, with its strikes, then the submission", async () => {
    sessionStorage.setItem(
      "interview_strikes:s1",
      JSON.stringify([
        { count: 1, type: "PROHIBITED_OBJECT", label: "cell phone", at: 0 },
        { count: 2, type: "NO_FACE", at: 1_000 },
        { count: 3, type: "TAB_SWITCH", at: 2_000 },
      ]),
    );
    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
    setup({ session: activeSession({ violations: VIOLATIONS_ALLOWED }) });

    await waitFor(() => expect(ended).toHaveLength(2), { timeout: 3000 });

    expect(ended[0]).toMatchObject({
      outcome: "terminated",
      reason: TERMINATION_REASONS.VIOLATION_LIMIT,
      strike_count: VIOLATIONS_ALLOWED,
      internet_disconnects: 0,
      face_mismatches: { in_a_row: 0, total: 0 },
    });
    expect(ended[0].strikes.map((strike) => strike.type)).toEqual([
      "PROHIBITED_OBJECT",
      "NO_FACE",
      "TAB_SWITCH",
    ]);
    expect(ended[1]).toMatchObject({ outcome: "submitted", end_reason: "terminated" });
  });

  it.each([
    [{ timeLeft: 0 }, "expired", TERMINATION_REASONS.TIME_EXPIRED],
    [
      { session: activeSession({ internet_disconnect_count: MAX_INTERNET_DISCONNECTS }) },
      "auto-submitted",
      TERMINATION_REASONS.NETWORK_DISCONNECTS,
    ],
  ])("records the ending %#", async (options, outcome, reason) => {
    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
    setup({ session: activeSession(), ...options });

    await waitFor(() => expect(ended.length).toBeGreaterThan(0));
    expect(ended[0]).toMatchObject({ outcome, reason });
  });

  it("records a failed submission, and the stop only once across retries", async () => {
    mutateAsync.mockRejectedValueOnce({ response: { data: { message: "Server exploded" } } });
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitError).toBe("Server exploded"));
    expect(ended.map((event) => event.outcome)).toEqual(["expired", "submit_failed"]);
    expect(ended[1]).toMatchObject({ error: "Server exploded" });

    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
    await act(async () => {
      await result.current.autoSubmit(TERMINATION_REASONS.TIME_EXPIRED);
    });

    expect(ended.filter((event) => event.outcome === "expired")).toHaveLength(1);
    expect(ended.at(-1).outcome).toBe("submitted");
  });
});

describe("useAutoSubmitFlow desktop app hand-off", () => {
  let submitPending;
  let submitSettled;

  beforeEach(() => {
    vi.clearAllMocks();
    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
    submitPending = vi.fn();
    submitSettled = vi.fn();
    window.electronAPI = { submitPending, submitSettled };
    sessionStorage.setItem("ac", "site-token");
  });

  afterEach(() => {
    delete window.electronAPI;
    sessionStorage.clear();
  });

  it("gives the app a copy before sending, and settles it on success", async () => {
    sessionStorage.setItem("answer_draft:i1:2", "half an answer");
    const { result } = setup({ session: activeSession({ current_index: 2 }), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitSuccess).toBe(true));

    expect(submitPending).toHaveBeenCalledWith(
      {
        interviewId: "i1",
        sessionId: "s1",
        reason: TERMINATION_REASONS.TIME_EXPIRED,
        answer: "half an answer",
      },
      "site-token",
    );
    expect(submitPending.mock.invocationCallOrder[0]).toBeLessThan(
      mutateAsync.mock.invocationCallOrder[0],
    );
    expect(submitSettled).toHaveBeenCalledWith("s1");
  });

  it("leaves the app's copy held when the submission fails", async () => {
    mutateAsync.mockRejectedValue(new Error("Network Error"));
    const { result } = setup({ session: activeSession(), timeLeft: 0 });

    await waitFor(() => expect(result.current.autoSubmitError).toBe("Network Error"));
    expect(submitPending).toHaveBeenCalledTimes(1);
    expect(submitSettled).not.toHaveBeenCalled();
  });

  it("works without the desktop app", async () => {
    delete window.electronAPI;
    const { result } = setup({ session: activeSession(), timeLeft: 0 });
    await waitFor(() => expect(result.current.autoSubmitSuccess).toBe(true));
  });
});

describe("useAutoSubmitFlow audio questions", () => {
  const audio = () => new Blob([new Uint8Array(3_000)], { type: "audio/webm;codecs=opus" });
  const AUDIO_PREFIX = "data:audio/webm;codecs=opus;base64,";

  let submitPending;
  let events;
  let unsubscribe;
  let cleanups;

  const audioSession = (overrides = {}) =>
    activeSession({ current_index: 2, question: { type: "AUDIO" }, ...overrides });

  const record = (finish) => cleanups.push(registerRecorder("s1:2", finish));

  const sent = () => mutateAsync.mock.calls[0][0];
  const audioEvents = () =>
    events.filter((e) => e.type === "AUTO_SUBMIT_AUDIO").map((e) => e.outcome);
  const succeed = (result) => waitFor(() => expect(result.current.autoSubmitSuccess).toBe(true));
  const refuse = (status) =>
    Object.assign(new Error("refused"), { response: { status, data: {} } });

  beforeEach(() => {
    vi.clearAllMocks();
    mutateAsync.mockResolvedValue(SUCCESS_RESPONSE);
    submitPending = vi.fn();
    window.electronAPI = { submitPending, submitSettled: vi.fn() };
    events = [];
    unsubscribe = subscribeToViolationLog((event) => events.push(event));
    cleanups = [];
    sessionStorage.setItem("answer_draft:i1:2", "left over");
  });

  afterEach(() => {
    cleanups.forEach((cleanup) => cleanup());
    unsubscribe();
    clearAudioDrafts();
    delete window.electronAPI;
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it.each(["AUDIO", "VOICE"])("sends a %s recording as audio_file, not answer", async (type) => {
    keepAudio("s1:2", audio());
    const { result } = setup({ session: audioSession({ question: { type } }), timeLeft: 0 });
    await succeed(result);

    expect(sent().audio_file.startsWith(AUDIO_PREFIX)).toBe(true);
    expect(sent()).not.toHaveProperty("answer");
    expect(audioEvents()).toEqual(["attached"]);
  });

  it("ends a recording still running, before the screen changes", async () => {
    const finish = vi.fn(() => Promise.resolve(audio()));
    record(finish);
    const { result, setSession } = setup({ session: audioSession(), timeLeft: 0 });
    await succeed(result);

    expect(finish.mock.invocationCallOrder[0]).toBeLessThan(setSession.mock.invocationCallOrder[0]);
    expect(sent().audio_file.startsWith(AUDIO_PREFIX)).toBe(true);
  });

  it("hands the app the submit at once, then again with the audio", async () => {
    keepAudio("s1:2", audio());
    const { result } = setup({ session: audioSession(), timeLeft: 0 });
    await succeed(result);

    const [[first], [second]] = submitPending.mock.calls;
    expect(submitPending).toHaveBeenCalledTimes(2);
    expect(first).toMatchObject({ sessionId: "s1", questionNumber: 2 });
    expect(first).not.toHaveProperty("audioFile");
    expect(first).not.toHaveProperty("answer");
    expect(second).toEqual({ ...first, audioFile: sent().audio_file });
  });

  it("sends neither field when nothing was recorded", async () => {
    const { result } = setup({ session: audioSession(), timeLeft: 0 });
    await succeed(result);

    expect(sent()).not.toHaveProperty("audio_file");
    expect(sent()).not.toHaveProperty("answer");
    expect(submitPending).toHaveBeenCalledTimes(1);
    expect(audioEvents()).toEqual(["missing"]);
  });

  it("keeps sending a typed answer for other questions", async () => {
    keepAudio("s1:2", audio());
    const finish = vi.fn();
    record(finish);
    const { result } = setup({
      session: audioSession({ question: { type: "TYPING" } }),
      timeLeft: 0,
    });
    await succeed(result);

    expect(sent().answer).toBe("left over");
    expect(sent()).not.toHaveProperty("audio_file");
    expect(submitPending.mock.calls[0][0]).not.toHaveProperty("questionNumber");
    expect(finish).not.toHaveBeenCalled();
  });

  it("submits without audio when the recording can't be read", async () => {
    record(() => Promise.resolve({ size: 3_000 }));
    const { result } = setup({ session: audioSession(), timeLeft: 0 });
    await succeed(result);

    expect(sent()).not.toHaveProperty("audio_file");
    expect(audioEvents()).toEqual(["missing"]);
  });

  it("does not wait long for the recording", async () => {
    vi.useFakeTimers();
    record(() => new Promise(() => {}));
    setup({ session: audioSession(), timeLeft: 0 });

    await vi.advanceTimersByTimeAsync(AUDIO_WAIT_MS - 100);
    expect(mutateAsync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(sent()).not.toHaveProperty("audio_file");
  });

  it("sends the same audio on a retry after being offline", async () => {
    const finish = vi.fn(() => Promise.resolve(audio()));
    record(finish);
    mutateAsync.mockRejectedValueOnce(new Error("Network Error"));
    const { result } = setup({ session: audioSession(), timeLeft: 0 });
    await waitFor(() => expect(result.current.autoSubmitError).toBe("Network Error"));

    window.dispatchEvent(new Event("online"));
    await succeed(result);

    expect(mutateAsync.mock.calls[1][0].audio_file).toBe(sent().audio_file);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it.each([400, 413, 415, 422])("submits without the audio after a %s", async (status) => {
    keepAudio("s1:2", audio());
    mutateAsync.mockRejectedValueOnce(refuse(status));
    const { result } = setup({ session: audioSession(), timeLeft: 0 });
    await succeed(result);

    expect(mutateAsync).toHaveBeenCalledTimes(2);
    expect(mutateAsync.mock.calls[1][0]).not.toHaveProperty("audio_file");
    expect(audioEvents()).toEqual(["attached", "dropped"]);
  });

  it("keeps the audio through a server error", async () => {
    keepAudio("s1:2", audio());
    mutateAsync.mockRejectedValueOnce(refuse(503));
    const { result } = setup({ session: audioSession(), timeLeft: 0 });
    await waitFor(() => expect(result.current.autoSubmitError).toBe("refused"));

    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("sends one request when several triggers fire together", async () => {
    keepAudio("s1:2", audio());
    const { result } = setup({
      session: audioSession({ violations: VIOLATIONS_ALLOWED }),
      timeLeft: 0,
    });
    await succeed(result);

    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });
});
