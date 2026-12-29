import { useEffect, useRef, useState } from "react";
import { useAutoSubmitMutation } from "@mutations/useAutoSubmitMutation";
import { MAX_INTERNET_DISCONNECTS, SESSION_STATUS } from "@/config/interview";
import { TERMINATION_REASONS, toEndReason } from "@/lib/terminationReasons";
import { logger } from "@/lib/logger";
import { clearDrafts, draftKeyFor, readDraft } from "@/lib/answerDraft";
import { audioKeyFor, blobToDataUrl, takeAudio } from "@/lib/audioDraft";
import { isAudioQuestion } from "@/lib/questionType";
import { recordInterviewEnded, recordViolationEvent } from "@/lib/violationLog";
import { readStrikes } from "@hooks/proctoring/useViolationMonitor";

export const AUDIO_WAIT_MS = 3_000;
// Statuses that can mean the audio itself was the problem.
const AUDIO_REFUSALS = [400, 413, 415, 422];

const logAudio = (outcome, extra) =>
  recordViolationEvent({ source: "voice", type: "AUTO_SUBMIT_AUDIO", outcome, ...extra });

// Never rejects and never waits long: no submission is held up for its audio.
async function readAudio(recording) {
  let timer;
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(resolve, AUDIO_WAIT_MS, null);
  });
  const read = recording.then(
    async (blob) => blob && { dataUrl: await blobToDataUrl(blob), bytes: blob.size },
  );
  try {
    return await Promise.race([read, gaveUp]);
  } catch (error) {
    logger.warn("[AutoSubmit] could not read the recording:", error?.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Owns the auto-submit flow: the async submit-and-freeze-session action plus
 * every trigger condition that can fire it (timer expiry, violation/disconnect
 * limits, a restored expired session, and retry-on-reconnect). Split out of
 * useInterviewSession so that hook stays focused on session lifecycle/CRUD;
 * this one owns everything downstream of "submission is due".
 */
export function useAutoSubmitFlow({ session, setSession, timeLeft, violationsAllowed }) {
  const autoSubmitMutation = useAutoSubmitMutation();
  const [autoSubmitting, setAutoSubmitting] = useState(false);
  const [autoSubmitReason, setAutoSubmitReason] = useState("");
  const [autoSubmitSuccess, setAutoSubmitSuccess] = useState(false);
  const [autoSubmitError, setAutoSubmitError] = useState(null);

  // Guards against a double submit, and has to be a ref rather than the
  // autoSubmitting state: when several triggers fire in the same commit their
  // queued microtasks all run before React flushes setAutoSubmitting, so each
  // one would still read `false` and submit. Cleared on failure so a retry can
  // get through.
  const submitInFlightRef = useRef(false);
  // How the interview stopped is recorded once, whatever retries follow.
  const endRecordedRef = useRef(false);

  // Better the interview submitted without the recording than not at all.
  const send = async (requestData) => {
    try {
      return await autoSubmitMutation.mutateAsync(requestData);
    } catch (error) {
      const status = error?.response?.status;
      if (!requestData.audio_file || !AUDIO_REFUSALS.includes(status)) throw error;
      logAudio("dropped", { status });
      const withoutAudio = { ...requestData };
      delete withoutAudio.audio_file;
      return autoSubmitMutation.mutateAsync(withoutAudio);
    }
  };

  /**
   * Auto-submit interview session when trigger conditions are met
   */
  const autoSubmit = async (reason) => {
    if (
      !session ||
      (session.status !== SESSION_STATUS.ACTIVE && session.status !== SESSION_STATUS.EXPIRED) ||
      submitInFlightRef.current
    )
      return;

    submitInFlightRef.current = true;

    try {
      const isAudio = isAudioQuestion(session.question ?? session.next_question);
      // Before any state change: the next render unmounts the question and its recorder.
      const recording = isAudio ? takeAudio(audioKeyFor(session)) : null;

      setAutoSubmitting(true);
      setAutoSubmitError(null);
      setAutoSubmitSuccess(false);
      setAutoSubmitReason(reason || "Automated submission");
      logger.log(`[AutoSubmit] 🚨 Triggering auto-submit. Reason: ${reason}`);

      // Stop the session first by setting status to EXPIRED. This freezes the
      // timer and stops proctoring; the log is sent once this submission answers.
      if (session.status === SESSION_STATUS.ACTIVE) {
        if (!endRecordedRef.current) {
          endRecordedRef.current = true;
          recordInterviewEnded({
            outcome: toEndReason(reason, { timeUp: session.end_time <= Date.now() }),
            reason,
            strikes: readStrikes(session.session_id),
            strike_count: session.violations ?? 0,
            internet_disconnects: session.internet_disconnect_count ?? 0,
          });
        }
        setSession((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            status: SESSION_STATUS.EXPIRED,
          };
        });
      }

      // `reason` says how it ended even if the proctoring log arrives late; a
      // backend that doesn't read it yet just ignores it.
      const requestData = {
        interview_id: session.interview_id,
        session_id: session.session_id,
        reason: reason || "automated",
      };
      const draft = isAudio ? "" : readDraft(draftKeyFor(session));
      if (draft.trim()) requestData.answer = draft;

      // The desktop app keeps a copy and sends it only if this page dies first.
      const handOver = () =>
        window.electronAPI?.submitPending?.(
          {
            interviewId: String(session.interview_id),
            sessionId: String(session.session_id),
            reason: requestData.reason,
            ...(requestData.answer ? { answer: requestData.answer } : {}),
            ...(isAudio ? { questionNumber: session.current_index || 1 } : {}),
            ...(requestData.audio_file ? { audioFile: requestData.audio_file } : {}),
          },
          sessionStorage.getItem("ac") ?? undefined,
        );
      // At once, since the window can close while the recording is still being read.
      handOver();

      if (recording) {
        const audio = await readAudio(recording);
        logAudio(audio ? "attached" : "missing", { bytes: audio?.bytes ?? 0 });
        if (audio) {
          requestData.audio_file = audio.dataUrl;
          handOver();
        }
      }

      const response = await send(requestData);

      if (!response?.success || !response?.data) {
        throw new Error("Invalid auto submit response");
      }
      window.electronAPI?.submitSettled?.(String(session.session_id));

      const aiData = response.data.ai;
      const scorecard = aiData?.scorecard || response.data.scorecard || null;
      const endReason = toEndReason(reason, {
        terminated: aiData?.terminated === true,
        timeUp: session.end_time <= Date.now(),
      });

      logger.log("[AutoSubmit] ✅ Auto-submit response parsed successfully.", response.data);

      recordInterviewEnded({ outcome: "submitted", reason, end_reason: endReason });
      clearDrafts();
      setAutoSubmitSuccess(true);

      // Let the success UI animation run smoothly
      await new Promise((resolve) => setTimeout(resolve, 1500));

      setSession((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          ...aiData,
          question: null,
          ...(scorecard ? { scorecard } : {}),
          end_reason: endReason,
          status: SESSION_STATUS.COMPLETED,
        };
      });
      setAutoSubmitting(false);
    } catch (error) {
      submitInFlightRef.current = false;
      logger.error("[AutoSubmit] ❌ Auto submit failed:", error);
      // Surface the real reason. Only attribute it to connectivity when the
      // browser is actually offline; otherwise pass the server/error message
      // through so the UI doesn't mislabel a server failure as "no internet".
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      const serverMessage = error?.response?.data?.message || error?.message;
      recordInterviewEnded({
        outcome: "submit_failed",
        reason,
        error: offline ? "offline" : serverMessage || "unknown",
      });
      setAutoSubmitError(
        offline
          ? "You appear to be offline. We'll submit automatically once you're back online."
          : serverMessage || "Submission failed. Please try again.",
      );
    }
  };

  const autoSubmitRef = useRef(autoSubmit);
  useEffect(() => {
    autoSubmitRef.current = autoSubmit;
  });

  const isSessionActive = session?.status === SESSION_STATUS.ACTIVE;
  const isSessionExpired = session?.status === SESSION_STATUS.EXPIRED;
  const violations = session?.violations ?? 0;
  const disconnectCount = session?.internet_disconnect_count ?? 0;
  const hasScorecard = Boolean(session?.scorecard);

  /**
   * Auto-expire session when the timer runs out
   */
  useEffect(() => {
    if (!isSessionActive || timeLeft > 0) {
      return;
    }

    queueMicrotask(() => autoSubmitRef.current(TERMINATION_REASONS.TIME_EXPIRED));
  }, [timeLeft, isSessionActive]);

  /**
   * Auto-submit when violations strikes reach limit
   * NOTE: This only tracks proctoring violations (tab switch, fullscreen exit,
   *       window resize, AI-detected object violations). Internet disconnects
   *       are tracked separately via internet_disconnect_count.
   */
  useEffect(() => {
    if (!isSessionActive) return;

    if (violations >= violationsAllowed) {
      queueMicrotask(() => autoSubmitRef.current(TERMINATION_REASONS.VIOLATION_LIMIT));
    }
  }, [isSessionActive, violations, violationsAllowed]);

  /**
   * Auto-submit when the internet disconnect count reaches its limit.
   * This is a SEPARATE category from proctoring violations.
   */
  useEffect(() => {
    if (!isSessionActive) return;

    if (disconnectCount >= MAX_INTERNET_DISCONNECTS) {
      logger.log(
        `[Network] 🚨 ${MAX_INTERNET_DISCONNECTS} internet disconnects reached — triggering auto-submit.`,
      );
      queueMicrotask(() => autoSubmitRef.current(TERMINATION_REASONS.NETWORK_DISCONNECTS));
    }
  }, [isSessionActive, disconnectCount]);

  /**
   * Auto-submit if session is restored/loaded in EXPIRED state but has no scorecard
   */
  useEffect(() => {
    if (!isSessionExpired || hasScorecard || autoSubmitting) return;

    logger.log(
      "[useAutoSubmitFlow] Restored expired session without scorecard. Auto-submitting...",
    );
    queueMicrotask(() => autoSubmitRef.current(autoSubmitReason || "Resuming expired session"));
  }, [isSessionExpired, hasScorecard, autoSubmitting, autoSubmitReason]);

  /**
   * Auto-retry auto-submit when internet comes back online after a failure.
   * This handles the case where auto-submit was triggered while offline
   * (e.g., 3 internet disconnects) and the API call failed.
   */
  useEffect(() => {
    if (!autoSubmitError) return;

    const handleOnlineRetry = () => {
      logger.log("[Network] 🔄 Internet restored — automatically retrying auto-submit...");
      autoSubmitRef.current(autoSubmitReason || "Retrying after reconnection");
    };

    window.addEventListener("online", handleOnlineRetry);
    return () => window.removeEventListener("online", handleOnlineRetry);
  }, [autoSubmitError, autoSubmitReason]);

  return {
    autoSubmitting,
    autoSubmitReason,
    autoSubmitSuccess,
    autoSubmitError,
    autoSubmit,
  };
}
