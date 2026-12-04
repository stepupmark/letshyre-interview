import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import i18next from "i18next";
import { useTranslation } from "react-i18next";
import { HELD_RESTRIKE_SECONDS, MAX_VIOLATIONS } from "@/config/interview";
import { createStrikePolicy } from "@/lib/strikePolicy";
import { ELECTRON_IMAGES, resolveElectronViolation } from "@/lib/electronViolations";
import { WARNING_IMAGES } from "@/lib/violationCopy";
import { recordViolationEvent } from "@/lib/violationLog";

// Slack against OS chrome and DPI rounding when deciding whether the window is
// still maximized, and how long a shrunk window must persist before it counts.
const RESIZE_TOLERANCE_PX = 40;
const RESIZE_CONFIRM_MS = 1_000;

// The warning only informs; the strike policy decides what counts. It still
// closes itself so it can't sit over the question for the rest of the interview.
const AUTO_DISMISS_MS = 20_000;

// An object or a switched-off camera is re-reported every few seconds while it
// lasts. Once reports stop for this long it is treated as gone.
export const HELD_TTL_MS = 12_000;

// Identity warnings run to their own limit and the next one may end the
// interview, so they always show, even over a warning already open.
const ALWAYS_SHOWN = new Set(["FACE_MISMATCH"]);

// Leaving fullscreen resizes the window, so the resize handler fires right
// behind fullscreenchange. Without this the candidate is struck twice for one
// action.
const CASCADE_WINDOW_MS = 2_000;

// Tab switches, fullscreen exits, resizes and focus loss are all one offence:
// leaving the interview. They share a strike key so one act strikes once, and
// each leave after coming back is a new incident that strikes straight away.
const LEFT_WINDOW = "LEFT_WINDOW";
// Staying away costs one more strike, like a phone kept in view.
const STILL_AWAY_MS = HELD_RESTRIKE_SECONDS * 1000;
// Retry interval when that strike is held back by the policy.
const STILL_AWAY_RETRY_MS = 1_000;
// Brief focus blips (OS notifications, a stray click on the taskbar) are not a leave.
const FOCUS_CONFIRM_MS = 2_000;
// Each focus loss shorter than that is free, so repeated quick peeks at another
// window add up: this many within the window cost one strike.
export const BRIEF_FOCUS_LIMIT = 3;
export const BRIEF_FOCUS_WINDOW_MS = 120_000;

let permissionPrompts = 0;

// A browser mic/camera prompt takes focus from the page, and answering it is
// not leaving the interview.
export async function whilePermissionPrompt(request) {
  permissionPrompts += 1;
  try {
    return await request;
  } finally {
    permissionPrompts -= 1;
  }
}

const STRIKES_KEY = "interview_strikes";

// Kept per session so a reload mid-interview doesn't drop the earlier strikes
// from the termination summary.
export function readStrikes(sessionId) {
  if (!sessionId) return [];
  try {
    const stored = JSON.parse(sessionStorage.getItem(`${STRIKES_KEY}:${sessionId}`));
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function writeStrikes(sessionId, strikes) {
  if (!sessionId) return;
  try {
    sessionStorage.setItem(`${STRIKES_KEY}:${sessionId}`, JSON.stringify(strikes));
  } catch {
    // storage blocked: the summary still has this page's strikes
  }
}

// The desktop app re-sends a held condition (a connected display, a blocked app
// it couldn't close) every 15s. A gap longer than this means it is gone, so the
// next report is a new incident.
export const DISPLAY_GONE_MS = 25_000;
export const INCIDENT_GONE_MS = DISPLAY_GONE_MS;
// A condition left in place strikes again after this, until the limit ends it.
const HELD_RESTRIKE_MS = HELD_RESTRIKE_SECONDS * 1000;
const WINDOW_SWITCH_IMAGE = "/window-switch.svg";

// Fetched up front so a warning never opens on a blank picture.
const inDesktopApp = () =>
  typeof window !== "undefined" && typeof window.electronAPI?.onViolation === "function";

function preloadWarningImages() {
  const paths = new Set([...WARNING_IMAGES, ...ELECTRON_IMAGES]);
  for (const path of paths) new Image().src = path;
}

function electronViolation(payload) {
  const {
    type,
    strikeKey,
    detail,
    titleKey,
    descriptionKey,
    fixKey,
    imagePath,
    apps,
    strike,
    logOnly,
    warnBeforeStart,
    warnFirst,
    systemPopup,
  } = resolveElectronViolation(payload);
  return {
    type,
    strikeKey,
    warnBeforeStart,
    warnFirst,
    systemPopup,
    source: "electron",
    detail,
    titleKey,
    descriptionKey,
    fixKey,
    imagePath,
    apps,
    strike,
    logOnly,
  };
}

/**
 * Owns the violation-warning modal (state + raise/dismiss), the anti-cheat DOM
 * listeners that raise it (tab switch, fullscreen exit, window resize, focus
 * loss, copy/paste/right-click), and the Electron hard/soft-block bridge. Split
 * out of the interview page so that component stays focused on layout/rendering.
 */
export function useViolationMonitor({
  isActive,
  incrementViolation,
  sessionViolations,
  sessionId,
  onHardBlock,
}) {
  const policyRef = useRef(createStrikePolicy());
  const lastFullscreenChangeRef = useRef(0);
  const [needsFullscreen, setNeedsFullscreen] = useState(false);
  const [showTabWarning, setShowTabWarning] = useState(false);
  const [violationInfo, setViolationInfo] = useState({
    titleKey: "",
    descriptionKey: "",
    imagePath: "",
    violationCount: 1,
    counts: true,
  });
  const [strikes, setStrikes] = useState([]);
  // Conditions still in view after their strike, and what else is going on
  // while a warning is open.
  const [heldViolations, setHeldViolations] = useState([]);
  const [alsoDetected, setAlsoDetected] = useState([]);
  const [securityBlock, setSecurityBlock] = useState(null);

  const { t } = useTranslation("interview");
  const tRef = useRef(t);

  const isWarningOpenRef = useRef(false);
  const shownKeyRef = useRef(null);
  const shownAtRef = useRef(0);
  const checkPresenceRef = useRef(null);
  const heldRef = useRef(new Map());
  const heldSignatureRef = useRef("[]");

  // Electron violations that arrived before isActive was true, in order.
  // Flushed by the effect below once the session loads.
  const pendingElectronRef = useRef([]);
  const pendingHardBlockRef = useRef(false);
  // Electron strike incidents by strike key: when each started and was last reported.
  const incidentsRef = useRef(new Map());
  // The desktop app said a Windows prompt (UAC, Windows Update...) took focus:
  // that focus loss isn't the candidate's. Cleared when focus comes back.
  const systemPopupRef = useRef(false);

  // Strikes held back by the reaction window, one per strike key, landed in the
  // order they started once the window is over.
  const queueRef = useRef({ pending: new Map(), timer: null });
  const raiseRef = useRef(null);

  const isActiveRef = useRef(isActive);
  const incrementViolationRef = useRef(incrementViolation);
  // Mirror the live violation count for warn-only modals that must NOT increment.
  const sessionViolationsRef = useRef(sessionViolations);
  const sessionIdRef = useRef(sessionId);
  const onHardBlockRef = useRef(onHardBlock);

  // Keep the refs read by the once-registered listeners in sync with the latest
  // render values. Synced in an effect (not during render) so a discarded
  // concurrent render can't leave a stale value behind.
  useEffect(() => {
    isActiveRef.current = isActive;
    incrementViolationRef.current = incrementViolation;
    sessionViolationsRef.current = sessionViolations;
    sessionIdRef.current = sessionId;
    onHardBlockRef.current = onHardBlock;
    tRef.current = t;
  });

  const refreshAlsoDetected = useCallback(() => {
    const others = new Map();
    for (const [key, { violation }] of queueRef.current.pending) others.set(key, violation);
    for (const [key, { entry }] of heldRef.current) if (!others.has(key)) others.set(key, entry);
    others.delete(shownKeyRef.current);
    setAlsoDetected(
      [...others.values()].map(({ titleKey, label, labels }) => ({ titleKey, label, labels })),
    );
  }, []);

  // Each entry carries nextStrikeAt, when it can next cost a strike, so the
  // banner can count down to it. Only a real change re-renders.
  const publishHeld = useCallback(() => {
    const next = [...heldRef.current].map(([key, { entry, restrike }]) => ({
      ...entry,
      nextStrikeAt: policyRef.current.restrikeAt(key, restrike),
    }));
    const signature = JSON.stringify(next);
    if (signature === heldSignatureRef.current) return;
    heldSignatureRef.current = signature;
    setHeldViolations(next);
    refreshAlsoDetected();
  }, [refreshAlsoDetected]);

  const trackHeld = useCallback(
    (
      key,
      {
        titleKey,
        descriptionKey,
        fixKey,
        label,
        labels,
        incidentStartedAt,
        restrikeAfterMs,
        maxRestrikes,
        heldTtlMs = HELD_TTL_MS,
      },
    ) => {
      const held = heldRef.current;
      const known = held.get(key);
      clearTimeout(known?.timer);
      const changed =
        !known ||
        known.entry.titleKey !== titleKey ||
        known.entry.label !== label ||
        String(known.entry.labels) !== String(labels);
      const entry = changed
        ? { key, titleKey, descriptionKey, fixKey, label, labels }
        : known.entry;
      const timer = setTimeout(() => {
        held.delete(key);
        publishHeld();
      }, heldTtlMs);
      const restrike = { startedAt: incidentStartedAt, restrikeAfterMs, maxRestrikes };
      held.set(key, { entry, timer, restrike });
      if (changed) publishHeld();
    },
    [publishHeld],
  );

  const clearHeld = useCallback(() => {
    for (const { timer } of heldRef.current.values()) clearTimeout(timer);
    heldRef.current.clear();
    heldSignatureRef.current = "[]";
    setHeldViolations([]);
  }, []);

  const scheduleNext = useCallback(function schedule() {
    const queue = queueRef.current;
    if (queue.timer || !queue.pending.size) return;

    const wait = Math.max(0, policyRef.current.nextStrikeAt() - Date.now());
    queue.timer = setTimeout(() => {
      queue.timer = null;
      if (!isActiveRef.current) {
        queue.pending.clear();
        return;
      }
      const [[key, { violation }]] = [...queue.pending].sort(([, a], [, b]) => a.at - b.at);
      queue.pending.delete(key);
      raiseRef.current(violation, { replay: true });
      schedule();
    }, wait);
  }, []);

  // Single gate for every violation, whatever raised it. Returns the outcome so
  // the AI loop knows whether its evidence was actually spent.
  // countsAsViolation=false shows the modal without adding a strike. A strike
  // held back by the reaction window is queued and lands after it, even if the
  // condition has stopped by then: it was already confirmed.
  const raiseViolation = useCallback(
    (violation, { replay = false } = {}) => {
      const {
        type,
        strikeKey,
        source,
        label,
        labels,
        detail,
        titleKey,
        descriptionKey,
        fixKey,
        imagePath,
        countsAsViolation = true,
        ongoing = false,
        incident = false,
        incidentStartedAt,
        restrikeAfterMs,
        maxRestrikes,
        remindWhileHeld = false,
        finalWarning,
        identityCheck,
      } = violation;
      const key = strikeKey ?? type ?? titleKey;

      const report = (outcome, violationCount, extra) => {
        const struck = countsAsViolation && (outcome === "raised" || outcome === "at_limit");
        recordViolationEvent({
          source,
          type: type ?? key,
          ...(strikeKey ? { strike_key: strikeKey } : {}),
          outcome,
          ...(label ? { label } : {}),
          ...(detail ?? {}),
          ...(violationCount === undefined ? {} : { violation_count: violationCount }),
          ...(struck ? { counts_as_strike: true, strike_count: violationCount } : {}),
          ...extra,
        });
        return outcome;
      };

      const show = (counts, violationCount) => {
        isWarningOpenRef.current = true;
        shownKeyRef.current = key;
        shownAtRef.current = Date.now();
        setViolationInfo({
          titleKey,
          descriptionKey,
          fixKey,
          imagePath,
          label,
          labels,
          violationCount,
          counts,
          finalWarning,
          identityCheck,
        });
        setShowTabWarning(true);
        refreshAlsoDetected();
      };

      // An event trailing an act that already struck has nothing left to land.
      const queue = () => {
        if (!countsAsViolation) return false;
        if (incident && policyRef.current.struckSince(key, incidentStartedAt)) return false;
        const { pending } = queueRef.current;
        if (!pending.has(key)) pending.set(key, { violation, at: incidentStartedAt ?? Date.now() });
        refreshAlsoDetected();
        scheduleNext();
        return true;
      };

      if (!isActiveRef.current) return report("inactive");

      if (remindWhileHeld && countsAsViolation && titleKey) trackHeld(key, violation);

      if (ALWAYS_SHOWN.has(type)) {
        show(countsAsViolation, sessionViolationsRef.current);
        return "raised";
      }

      // A warning that costs nothing never replaces the one on screen.
      if (isWarningOpenRef.current && !countsAsViolation) return report("modal_open");

      const outcome = policyRef.current.admit(key, {
        countsAsStrike: countsAsViolation,
        ongoing,
        incident,
        startedAt: incidentStartedAt,
        restrikeAfterMs,
        maxRestrikes,
        defer: !replay && queueRef.current.pending.size > 0,
      });
      if (heldRef.current.has(key)) publishHeld();

      if (outcome === "reaction_window" && queue()) {
        return report("queued", undefined, { held_back: outcome });
      }
      if (outcome !== "raised") return report(outcome);

      queueRef.current.pending.delete(key);
      const violationCount = countsAsViolation
        ? incrementViolationRef.current()
        : sessionViolationsRef.current;

      if (countsAsViolation && violationCount > 0) {
        const strike = {
          count: violationCount,
          type: type ?? key,
          at: Date.now(),
          titleKey,
          descriptionKey,
          imagePath,
          label,
          labels,
        };
        const all = [...readStrikes(sessionIdRef.current), strike];
        writeStrikes(sessionIdRef.current, all);
        setStrikes(all);
      }

      // At the limit the session is already terminating, and TerminationNotice
      // owns the screen — showing a dismissible "return to interview" modal on
      // top of it would promise a way back that no longer exists. The ref has to
      // be released here or nothing ever clears it.
      if (countsAsViolation && violationCount >= MAX_VIOLATIONS) {
        const held = queueRef.current;
        clearTimeout(held.timer);
        held.timer = null;
        held.pending.clear();
        isWarningOpenRef.current = false;
        shownKeyRef.current = null;
        setShowTabWarning(false);
        return report("at_limit", violationCount);
      }

      // A new strike replaces whatever warning is on screen.
      show(countsAsViolation, violationCount);
      scheduleNext();
      return report("raised", violationCount);
    },
    [publishHeld, refreshAlsoDetected, scheduleNext, trackHeld],
  );

  useEffect(() => {
    raiseRef.current = raiseViolation;
  }, [raiseViolation]);

  // Nothing held back may land once the session is over.
  useEffect(() => {
    const queue = queueRef.current;
    const drop = () => {
      clearTimeout(queue.timer);
      queue.timer = null;
      queue.pending.clear();
      clearHeld();
    };
    if (!isActive) drop();
    return drop;
  }, [isActive, clearHeld]);

  // Auto-dismiss any open violation warning when session ends
  // (e.g., auto-submit triggered while a warning dialog was open)
  useEffect(() => {
    if (!isActive && showTabWarning) {
      isWarningOpenRef.current = false;
      shownKeyRef.current = null;
      // Deferred so the setState isn't a direct synchronous call in the effect body.
      queueMicrotask(() => setShowTabWarning(false));
    }
  }, [isActive, showTabWarning]);

  const enterFullScreen = useCallback(() => {
    if (document.fullscreenElement) return;
    // Optional-chained because a browser that blocks or lacks the API would
    // otherwise throw here and take dismissWarning down with it.
    document.documentElement.requestFullscreen?.()?.catch(() => {
      toast.error(i18next.t("interview:inInterview.toasts.fullscreenFailed"));
    });
  }, []);

  // Reset the ref IMMEDIATELY, before enterFullScreen can re-trigger.
  const closeWarning = useCallback((how) => {
    if (how && isWarningOpenRef.current) {
      recordViolationEvent({
        source: "window",
        type: "WARNING",
        outcome: how,
        warning: shownKeyRef.current,
        open_ms: Date.now() - shownAtRef.current,
      });
    }
    isWarningOpenRef.current = false;
    shownKeyRef.current = null;
    setShowTabWarning(false);
  }, []);

  const dismissWarning = useCallback(() => {
    closeWarning("dismissed");
    setNeedsFullscreen(false);
    enterFullScreen();
  }, [closeWarning, enterFullScreen]);

  // requestFullscreen needs a user gesture, so the timer can only close the
  // modal — restoring fullscreen has to wait for a click.
  // A candidate on another tab must come back to the warning, not to a strike
  // count that changed with nothing on screen to explain it.
  useEffect(() => {
    if (!showTabWarning) return;

    let remaining = AUTO_DISMISS_MS;
    let resumedAt = 0;
    let timer = null;

    const pause = () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      remaining -= Date.now() - resumedAt;
    };
    const resume = () => {
      if (timer || document.hidden) return;
      resumedAt = Date.now();
      timer = setTimeout(() => {
        closeWarning("auto_closed");
        if (!document.fullscreenElement) setNeedsFullscreen(true);
      }, remaining);
    };
    const handleVisibilityChange = () => {
      if (document.hidden) pause();
      else if (document.hasFocus()) resume();
    };

    if (document.hasFocus()) resume();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", pause);
    window.addEventListener("focus", resume);

    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", pause);
      window.removeEventListener("focus", resume);
    };
  }, [showTabWarning, violationInfo, closeWarning]);

  const restoreFullscreen = useCallback(() => {
    setNeedsFullscreen(false);
    enterFullScreen();
  }, [enterFullScreen]);

  const handleAiViolation = useCallback(
    (violation) => {
      if (!isActiveRef.current) return;
      // Gaze and blinking are noisy, so they nudge rather than strike. A nudge
      // over an open warning is noise; the next frame brings it back if needed.
      // One toast per kind, updated in place as the nudge repeats.
      if (violation.soft) {
        if (isWarningOpenRef.current) return "soft";
        toast.warning(tRef.current(violation.titleKey), {
          id: `soft:${violation.type ?? violation.titleKey}`,
          description: tRef.current(violation.descriptionKey),
        });
        return "soft";
      }
      return raiseViolation({
        type: violation.strikeKey ?? violation.key ?? violation.type,
        source: "ai",
        label: violation.label,
        labels: violation.labels,
        detail: violation.detail,
        ongoing: violation.ongoing,
        incident: violation.incident,
        incidentStartedAt: violation.incidentStartedAt,
        restrikeAfterMs: violation.restrikeAfterMs,
        maxRestrikes: violation.maxRestrikes,
        remindWhileHeld: violation.remindWhileHeld,
        titleKey: violation.titleKey,
        descriptionKey: violation.descriptionKey,
        fixKey: violation.fixKey,
        imagePath: violation.imagePath,
        countsAsViolation: violation.countsAsViolation !== false,
        finalWarning: violation.finalWarning,
        identityCheck: violation.identityCheck,
      });
    },
    [raiseViolation],
  );

  const handleElectronViolation = useCallback(
    (violation, { beforeStart = false } = {}) => {
      const raised = electronViolation(violation);
      if (raised.systemPopup) systemPopupRef.current = true;
      if (raised.logOnly) {
        recordViolationEvent({
          source: "electron",
          type: raised.type,
          outcome: "logged",
          ...raised.detail,
        });
        return "logged";
      }
      if (!isActiveRef.current) {
        pendingElectronRef.current.push(violation);
        recordViolationEvent({
          source: "electron",
          type: raised.type,
          outcome: "buffered",
          ...raised.detail,
        });
        return "buffered";
      }
      if (!raised.strike) return raiseViolation(raised);

      // An app found before the interview started has already been closed by
      // the desktop app: warn without a strike. If it is still there, the next
      // report (15s later) is a strike like any other.
      if (beforeStart && raised.warnBeforeStart) {
        return raiseViolation({
          ...raised,
          countsAsViolation: false,
          detail: { ...raised.detail, before_start: true },
        });
      }

      // One held condition (a display, an app per category) is one incident
      // however often it is reported, and strikes again only while it stays.
      const now = Date.now();
      const incidents = incidentsRef.current;
      const known = incidents.get(raised.strikeKey);
      const ongoingIncident = known && now - known.lastSeenAt <= INCIDENT_GONE_MS;
      const startedAt = ongoingIncident ? known.startedAt : now;
      incidents.set(raised.strikeKey, { startedAt, lastSeenAt: now });

      // Something background software can cause: the first report only warns,
      // and it strikes only if it is still there after the held time.
      let strikeFrom = startedAt;
      if (raised.warnFirst) {
        if (now - startedAt < HELD_RESTRIKE_MS) {
          if (ongoingIncident) {
            recordViolationEvent({
              source: "electron",
              type: raised.type,
              outcome: "warned",
              ...raised.detail,
            });
            return "warned";
          }
          return raiseViolation({
            ...raised,
            countsAsViolation: false,
            detail: { ...raised.detail, warn_first: true },
          });
        }
        strikeFrom = startedAt + HELD_RESTRIKE_MS;
      }

      return raiseViolation({
        ...raised,
        incident: true,
        ongoing: true,
        incidentStartedAt: strikeFrom,
        restrikeAfterMs: HELD_RESTRIKE_MS,
        remindWhileHeld: true,
        heldTtlMs: INCIDENT_GONE_MS,
      });
    },
    [raiseViolation],
  );

  // A hard block ends the interview rather than adding a strike.
  const handleElectronHardBlock = useCallback((violation) => {
    const active = isActiveRef.current;
    const block = electronViolation(violation);
    const { type, detail } = block;
    setSecurityBlock(block);
    recordViolationEvent({
      source: "electron",
      type,
      outcome: active ? "terminated" : "buffered",
      hard_block: true,
      ...detail,
    });
    if (!active) {
      pendingHardBlockRef.current = true;
      return "buffered";
    }
    onHardBlockRef.current?.();
    return "terminated";
  }, []);

  // Flush anything that arrived before the session was ready.
  useEffect(() => {
    if (!isActive) return;
    const pending = pendingElectronRef.current;
    pendingElectronRef.current = [];
    if (pendingHardBlockRef.current) {
      pendingHardBlockRef.current = false;
      onHardBlockRef.current?.();
      return;
    }
    for (const violation of pending) handleElectronViolation(violation, { beforeStart: true });
  }, [isActive, handleElectronViolation]);

  // Anti-cheat: disable right-click, copy, paste, cut
  useEffect(() => {
    const logBlocked = (action) => {
      if (!isActiveRef.current) return;
      recordViolationEvent({ source: "input", type: "INPUT_BLOCKED", outcome: "blocked", action });
    };

    const handleContextMenu = (e) => {
      e.preventDefault();
      logBlocked("right_click");
      toast.warning(i18next.t("interview:inInterview.toasts.rightClick"));
    };

    const handleCopyPaste = (e) => {
      e.preventDefault();
      logBlocked(e.type);
      toast.warning(i18next.t("interview:inInterview.toasts.clipboard"));
    };

    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("copy", handleCopyPaste);
    document.addEventListener("paste", handleCopyPaste);
    document.addEventListener("cut", handleCopyPaste);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
      document.removeEventListener("copy", handleCopyPaste);
      document.removeEventListener("paste", handleCopyPaste);
      document.removeEventListener("cut", handleCopyPaste);
    };
  }, []);

  //Anti-cheat listeners registered ONCE (dep array: []).
  // isActive and incrementViolation are read via isActiveRef / incrementViolationRef
  // so handlers always use current values without any re-registration on state change.
  useEffect(() => {
    // The current leave. It stays open while the candidate is away, and a leave
    // made while still on the page (a fullscreen exit, a resize) stays joinable
    // for the cascade window so the events one act fires strike once.
    let leftWindow = null;
    let stillAwayTimer = null;

    const strikeStillAway = (delay) => {
      stillAwayTimer = setTimeout(() => {
        stillAwayTimer = null;
        if (!leftWindow?.away || !isActiveRef.current) return;
        const outcome = raiseViolation({
          ...leftWindow.violation,
          strikeKey: LEFT_WINDOW,
          incident: true,
          incidentStartedAt: leftWindow.startedAt,
          restrikeAfterMs: STILL_AWAY_MS,
          maxRestrikes: 1,
          detail: { reason: "still_away", away_ms: Date.now() - leftWindow.startedAt },
        });
        // The leave's own strike may have landed late, or another is waiting.
        if (["cooldown", "reaction_window", "queued"].includes(outcome)) {
          strikeStillAway(STILL_AWAY_RETRY_MS);
        }
      }, delay);
    };

    const leaveWindow = (violation, at = Date.now()) => {
      const away = document.hidden || !document.hasFocus();
      const joins = leftWindow && (leftWindow.away || at - leftWindow.lastAt < CASCADE_WINDOW_MS);
      const wasAway = joins && leftWindow.away;
      leftWindow = joins
        ? {
            startedAt: leftWindow.startedAt,
            lastAt: Math.max(leftWindow.lastAt, at),
            away: leftWindow.away || away,
            violation: leftWindow.violation,
          }
        : { startedAt: at, lastAt: at, away, violation };
      raiseViolation({
        ...violation,
        strikeKey: LEFT_WINDOW,
        incident: true,
        incidentStartedAt: leftWindow.startedAt,
        maxRestrikes: 0,
      });
      if (leftWindow.away && !wasAway) strikeStillAway(STILL_AWAY_MS);
    };

    const cameBack = () => {
      if (leftWindow?.away && isActiveRef.current) {
        recordViolationEvent({
          source: "window",
          type: LEFT_WINDOW,
          outcome: "returned",
          cause: leftWindow.violation.type,
          away_ms: Date.now() - leftWindow.startedAt,
        });
      }
      clearTimeout(stillAwayTimer);
      stillAwayTimer = null;
      leftWindow = null;
    };

    let focusTimer = null;
    let blurredAt = 0;
    let briefLosses = [];

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        if (document.hasFocus()) cameBack();
        return;
      }
      clearTimeout(focusTimer);
      leaveWindow({
        type: "TAB_SWITCH",
        source: "tab_switch",
        titleKey: "violations.tabSwitch.title",
        descriptionKey: "violations.tabSwitch.description",
        fixKey: "inInterview.fix.tabSwitch",
        imagePath: WINDOW_SWITCH_IMAGE,
      });
    };

    // Another app over a still-visible page never hides the tab, so focus is the
    // only sign the candidate left.
    const handleBlur = () => {
      if (document.hidden || permissionPrompts > 0) return;
      const leftAt = Date.now();
      blurredAt = leftAt;
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        focusTimer = null;
        if (document.hidden || document.hasFocus() || permissionPrompts > 0) return;
        if (systemPopupRef.current) {
          recordViolationEvent({
            source: "window_focus",
            type: "WINDOW_FOCUS",
            outcome: "system_popup",
          });
          return;
        }
        leaveWindow(
          {
            type: "WINDOW_FOCUS",
            source: "window_focus",
            titleKey: "violations.windowFocus.title",
            descriptionKey: "violations.windowFocus.description",
            fixKey: "inInterview.fix.windowFocus",
            imagePath: WINDOW_SWITCH_IMAGE,
          },
          leftAt,
        );
      }, FOCUS_CONFIRM_MS);
    };

    // Back before the focus loss was confirmed: no strike on its own, but it
    // happened, and enough of them close together are one.
    const handleFocus = () => {
      const systemPopup = systemPopupRef.current;
      systemPopupRef.current = false;
      if (focusTimer && isActiveRef.current && !systemPopup) {
        const now = Date.now();
        recordViolationEvent({
          source: "window_focus",
          type: "WINDOW_FOCUS",
          outcome: "brief",
          away_ms: now - blurredAt,
        });
        briefLosses = [...briefLosses.filter((at) => now - at < BRIEF_FOCUS_WINDOW_MS), now];
        if (briefLosses.length >= BRIEF_FOCUS_LIMIT) {
          raiseViolation({
            type: "WINDOW_FOCUS",
            source: "window_focus",
            titleKey: "violations.windowFocus.title",
            descriptionKey: "violations.windowFocus.description",
            fixKey: "inInterview.fix.windowFocus",
            imagePath: WINDOW_SWITCH_IMAGE,
            strikeKey: LEFT_WINDOW,
            incident: true,
            incidentStartedAt: now,
            maxRestrikes: 0,
            detail: { reason: "repeated_brief", brief_count: briefLosses.length },
          });
          briefLosses = [];
        }
      }
      clearTimeout(focusTimer);
      focusTimer = null;
      if (!document.hidden) cameBack();
    };

    const handleFullscreenChange = () => {
      lastFullscreenChangeRef.current = Date.now();
      if (document.fullscreenElement) {
        // Chromium only: Esc then has to be held to leave fullscreen. The desktop
        // app locks every key so Alt+Tab and the Windows key stay in the page;
        // narrowing it to Escape here would undo that.
        navigator.keyboard?.lock?.(window.electronAPI ? undefined : ["Escape"])?.catch(() => {});
        return;
      }
      // Esc pressed while reading a warning drops fullscreen without leaving the
      // page, and closing the warning restores it.
      if (isWarningOpenRef.current && !document.hidden && document.hasFocus()) return;
      // The desktop app holds its window in kiosk fullscreen; the page losing
      // fullscreen there is a display change, not the candidate.
      if (inDesktopApp() && !document.hidden && document.hasFocus()) {
        recordViolationEvent({
          source: "fullscreen_exit",
          type: "FULLSCREEN_EXIT",
          outcome: "logged",
        });
        return;
      }
      leaveWindow({
        type: "FULLSCREEN_EXIT",
        source: "fullscreen_exit",
        titleKey: "violations.fullscreenExit.title",
        descriptionKey: "violations.fullscreenExit.description",
        fixKey: "inInterview.fix.fullscreenExit",
        imagePath: WINDOW_SWITCH_IMAGE,
      });
    };

    let resizeTimer = null;
    let confirmTimer = null;
    let lastPixelRatio = window.devicePixelRatio;

    const isWindowShrunk = () => {
      if (document.fullscreenElement) return false;
      return !(
        window.innerWidth >= screen.availWidth - RESIZE_TOLERANCE_PX &&
        window.innerHeight >= screen.availHeight - RESIZE_TOLERANCE_PX
      );
    };

    const handleResize = () => {
      // A DPI or browser-zoom change resizes the viewport without the user ever
      // touching the window, and must not read as un-maximizing.
      if (window.devicePixelRatio !== lastPixelRatio) {
        lastPixelRatio = window.devicePixelRatio;
        return;
      }

      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!isWindowShrunk()) return;
        // Monitor hotplug and OS window animations report a transient small size
        // before settling, so only a size that persists counts.
        if (confirmTimer) clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => {
          if (!isWindowShrunk()) return;
          if (Date.now() - lastFullscreenChangeRef.current < CASCADE_WINDOW_MS) return;
          // The desktop app keeps its window covering the display; a smaller
          // page there is a display change settling, not the candidate.
          if (inDesktopApp()) {
            recordViolationEvent({
              source: "window_resize",
              type: "WINDOW_RESIZE",
              outcome: "logged",
            });
            return;
          }
          leaveWindow({
            type: "WINDOW_RESIZE",
            source: "window_resize",
            titleKey: "violations.windowResize.title",
            descriptionKey: "violations.windowResize.description",
            fixKey: "inInterview.fix.windowResize",
            imagePath: WINDOW_SWITCH_IMAGE,
          });
        }, RESIZE_CONFIRM_MS);
      }, 300);
    };

    // A candidate already away when the interview starts fired their leave
    // while it was inactive, so it is looked at again once it is active.
    checkPresenceRef.current = () => {
      if (document.hidden) handleVisibilityChange();
      else if (!document.hasFocus()) handleBlur();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("resize", handleResize);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (confirmTimer) clearTimeout(confirmTimer);
      clearTimeout(focusTimer);
      clearTimeout(stillAwayTimer);
      checkPresenceRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // ↑ intentional empty deps — raiseViolation reads isActive/incrementViolation via refs

  useEffect(() => {
    if (!isActive) return;
    preloadWarningImages();
    checkPresenceRef.current?.();
  }, [isActive]);

  return {
    showTabWarning,
    violationInfo,
    alsoDetected,
    heldViolations,
    strikes,
    securityBlock,
    dismissWarning,
    needsFullscreen,
    restoreFullscreen,
    handleAiViolation,
    handleElectronViolation,
    handleElectronHardBlock,
  };
}
