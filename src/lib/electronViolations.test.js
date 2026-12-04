import {
  DISPLAY_IMAGE,
  ELECTRON_IMAGES,
  firstDelivery,
  getElectronViolationKey,
  isElectronHardBlock,
  redactEvent,
  resetElectronDeliveries,
  resolveElectronViolation,
} from "./electronViolations";
import interviewEn from "@/i18n/locales/en/interview.json";

const valueAt = (path) => path.split(".").reduce((node, key) => node?.[key], interviewEn);

const CODES = [
  ["blocked_app", "blockedApp"],
  ["ai_tool", "aiTool"],
  ["ai_signal", "aiSignal"],
  ["overlay", "overlay"],
  ["renamed_app", "renamedApp"],
  ["external_display", "externalDisplay"],
  ["mirrored_display", "mirroredDisplay"],
  ["remote_session", "remoteSession"],
  ["virtual_machine", "virtualMachine"],
  ["suspicious_activity", "generic"],
  ["agent_unreachable", "agentOutage"],
  ["check_unverified", "checkOutage"],
  ["window_minimize", "windowMinimize"],
  ["close_attempt", "windowAction"],
  ["fullscreen_exit", "fullscreenExit"],
  ["focus_lost", "focusLost"],
  ["virtual_desktop", "virtualDesktop"],
  ["launch_link", "launchLink"],
];

describe("resolveElectronViolation", () => {
  it.each(CODES)("maps %s to %s with copy that exists", (code, key) => {
    const resolved = resolveElectronViolation({ code, event: "anything" });
    expect(resolved.key).toBe(key);
    expect(typeof valueAt(resolved.titleKey)).toBe("string");
    expect(typeof valueAt(resolved.descriptionKey)).toBe("string");
  });

  it("prefers the code over the text", () => {
    const resolved = resolveElectronViolation({
      code: "blocked_app",
      event: "External display detected",
    });
    expect(resolved.key).toBe("blockedApp");
  });

  it("extra displays and found apps are strikes, the displays with the HDMI art", () => {
    const strikes = CODES.filter(([code]) => resolveElectronViolation({ code }).strike);
    expect(strikes.map(([code]) => code)).toEqual([
      "blocked_app",
      "ai_tool",
      "ai_signal",
      "renamed_app",
      "external_display",
      "mirrored_display",
      "remote_session",
      "virtual_machine",
    ]);
    expect(resolveElectronViolation({ code: "external_display" }).imagePath).toBe(DISPLAY_IMAGE);
    expect(resolveElectronViolation({ code: "mirrored_display" }).imagePath).toBe(DISPLAY_IMAGE);
    expect(ELECTRON_IMAGES).toContain(DISPLAY_IMAGE);
  });

  it("keeps what the log needs and drops the rest", () => {
    const { apps, detail, type } = resolveElectronViolation({
      id: "a1",
      code: "blocked_app",
      category: "browser",
      apps: ["Google Chrome", "Google Chrome", "", 3],
      event: "Blocked application running during interview: Google Chrome",
      severity: "high",
      count: 1,
      redelivered: true,
    });
    expect(type).toBe("ELECTRON_BLOCKEDAPP");
    expect(apps).toEqual(["Google Chrome"]);
    expect(detail).toEqual({
      code: "blocked_app",
      electron_category: "browser",
      apps: ["Google Chrome"],
      electron_id: "a1",
      redelivered: true,
      event: "Blocked application running during interview: Google Chrome",
      severity: "high",
      electron_count: 1,
    });
  });

  it("keeps where a newer desktop app says it happened in the recording", () => {
    expect(
      resolveElectronViolation({ code: "overlay", recordingOffsetMs: 81_250 }).detail,
    ).toMatchObject({ electron_recording_offset_ms: 81_250 });
    expect(
      resolveElectronViolation({ code: "overlay", recordingOffsetMs: "81250" }).detail,
    ).not.toHaveProperty("electron_recording_offset_ms");
    expect(resolveElectronViolation({ code: "overlay" }).detail).not.toHaveProperty(
      "electron_recording_offset_ms",
    );
  });
});

describe("getElectronViolationKey (desktop builds without codes)", () => {
  it.each([
    ["HDMI cable connected", "externalDisplay"],
    ["External display detected", "externalDisplay"],
    ["Duplicate/mirrored display detected (2 physical monitors)", "mirroredDisplay"],
    ["External display check could not be verified for 3 consecutive scans", "securityMonitor"],
    ["Screen mirroring active", "screenSharing"],
    ["Screen sharing detected", "screenSharing"],
    ["Security agent stopped", "securityMonitor"],
    ["Tamper detected", "securityMonitor"],
    ["Window minimize blocked", "windowAction"],
    ["Close attempt blocked", "windowAction"],
    ["Fullscreen exit attempt", "fullscreenExit"],
    ["Blocked application running during interview: Zoom", "blockedApp"],
    ["Suspicious transparent overlay detected: 'x.exe' (PID 1)", "overlay"],
    ["Something unexpected", "generic"],
    ["", "generic"],
  ])("maps %j to %j", (event, expected) => {
    expect(getElectronViolationKey(event)).toBe(expected);
  });
});

describe("leaving the window", () => {
  it("is only logged: the site's own focus tracking already strikes it", () => {
    for (const code of ["focus_lost", "virtual_desktop"]) {
      const resolved = resolveElectronViolation({ code });
      expect(resolved.logOnly).toBe(true);
      expect(resolved.strike).toBe(false);
      expect(isElectronHardBlock({ code, isHardBlock: true })).toBe(false);
    }
  });
});

describe("isElectronHardBlock", () => {
  it("follows the desktop app, except for strike codes", () => {
    expect(isElectronHardBlock({ code: "close_attempt", isHardBlock: true })).toBe(true);
    expect(isElectronHardBlock({ code: "agent_unreachable", isHardBlock: true })).toBe(false);
    for (const code of [
      "blocked_app",
      "ai_tool",
      "renamed_app",
      "remote_session",
      "virtual_machine",
    ])
      expect(isElectronHardBlock({ code, isHardBlock: true })).toBe(false);
    expect(isElectronHardBlock({ code: "overlay", isHardBlock: false })).toBe(false);
    expect(isElectronHardBlock({ code: "external_display", isHardBlock: true })).toBe(false);
    expect(isElectronHardBlock({ event: "External display detected", isHardBlock: true })).toBe(
      false,
    );
  });
});

describe("apps found during the interview", () => {
  it("keeps one incident per blocklist category, and one for both displays", () => {
    const key = (p) => resolveElectronViolation(p).strikeKey;
    expect(key({ code: "blocked_app", category: "meeting" })).toBe("ELECTRON_BLOCKEDAPP:meeting");
    expect(key({ code: "blocked_app", category: "browser" })).toBe("ELECTRON_BLOCKEDAPP:browser");
    expect(key({ code: "ai_tool", category: "ai" })).toBe(
      key({ code: "ai_tool", category: "agent" }),
    );
    expect(key({ code: "external_display" })).toBe(key({ code: "mirrored_display" }));
  });

  it("says the app was closed when the desktop app closed it", () => {
    const closed = resolveElectronViolation({ code: "blocked_app", autoClose: true });
    expect(closed.fixKey).toBe("inInterview.fix.electron.appClosed");
    expect(typeof valueAt(closed.fixKey)).toBe("string");
    expect(closed.detail.auto_closed).toBe(true);
    expect(resolveElectronViolation({ code: "blocked_app" }).fixKey).toBe(
      "inInterview.fix.electron.blockedApp",
    );
    // Only for a strike code: a hard block never says "we closed it".
    expect(resolveElectronViolation({ code: "close_attempt", autoClose: true }).fixKey).not.toBe(
      "inInterview.fix.electron.appClosed",
    );
  });

  it("only logs a browser with no window, which Windows started on its own", () => {
    const bg = resolveElectronViolation({
      code: "blocked_app",
      category: "browser",
      background: true,
    });
    expect(bg.logOnly).toBe(true);
    expect(bg.detail.background).toBe(true);
    expect(isElectronHardBlock({ code: "blocked_app", background: true, isHardBlock: true })).toBe(
      false,
    );
    expect(resolveElectronViolation({ code: "ai_tool", background: true }).logOnly).toBe(false);
  });

  it("only warns, before the interview starts, about apps the desktop app closes", () => {
    const warns = CODES.filter(([code]) => resolveElectronViolation({ code }).warnBeforeStart);
    expect(warns.map(([code]) => code)).toEqual([
      "blocked_app",
      "ai_tool",
      "ai_signal",
      "renamed_app",
      "remote_session",
      "virtual_machine",
    ]);
  });
});

describe("security agent outages", () => {
  it("are only logged, whatever an older desktop build says", () => {
    expect(resolveElectronViolation({ code: "agent_unreachable" }).logOnly).toBe(true);
    expect(isElectronHardBlock({ code: "agent_unreachable", isHardBlock: true })).toBe(false);
    // Nor does the app's own display or process check failing.
    expect(isElectronHardBlock({ code: "check_unverified", isHardBlock: true })).toBe(false);
  });

  it("keep what the reviewer needs and flag the interview for review", () => {
    const { detail } = resolveElectronViolation({
      code: "agent_unreachable",
      agentOutage: {
        phase: "down",
        number: 6,
        startedAt: "2026-12-04T10:00:00.000Z",
        outages: 6,
        totalDownMs: 42000,
        review: true,
        cause: "exited",
        exitCode: 1,
        evidence: ["focus_lost", "running:taskmgr.exe", 7],
        extra: "dropped",
      },
    });
    expect(detail).toMatchObject({
      agent_outage_phase: "down",
      agent_outage_number: 6,
      agent_outage_started_at: "2026-12-04T10:00:00.000Z",
      agent_outages: 6,
      agent_down_total_ms: 42000,
      agent_outage_cause: "exited",
      agent_exit_code: 1,
      agent_outage_evidence: ["focus_lost", "running:taskmgr.exe"],
      review_needed: true,
    });
    expect(detail.extra).toBeUndefined();
  });

  it("are not flagged for review until the desktop app says so", () => {
    const { detail } = resolveElectronViolation({
      code: "agent_unreachable",
      agentOutage: { phase: "up", number: 1, durationMs: 8000, review: false },
    });
    expect(detail.review_needed).toBeUndefined();
    expect(detail.agent_outage_duration_ms).toBe(8000);
  });
});

describe("things the candidate didn't do", () => {
  it.each(["check_unverified", "window_minimize", "fullscreen_exit", "launch_link"])(
    "%s is only logged, whatever an older desktop build says",
    (code) => {
      expect(resolveElectronViolation({ code }).logOnly).toBe(true);
      expect(isElectronHardBlock({ code, isHardBlock: true })).toBe(false);
    },
  );

  it("an AI-looking window or connection is a strike that warns first", () => {
    const signal = resolveElectronViolation({ code: "ai_signal", category: "agent" });
    expect(signal).toMatchObject({ strike: true, warnFirst: true, logOnly: false });
    expect(isElectronHardBlock({ code: "ai_signal", isHardBlock: true })).toBe(false);
  });

  it("keeps which check was unverified for the reviewer", () => {
    const { detail } = resolveElectronViolation({
      code: "check_unverified",
      checkOutage: { check: "process", phase: "review", totalDownMs: 300000, review: true },
    });
    expect(detail).toMatchObject({
      outage_check: "process",
      agent_outage_phase: "review",
      review_needed: true,
    });
  });

  it("marks a focus loss to a Windows prompt", () => {
    const popup = resolveElectronViolation({ code: "focus_lost", systemPopup: true });
    expect(popup.systemPopup).toBe(true);
    expect(popup.detail.system_popup).toBe(true);
    expect(resolveElectronViolation({ code: "focus_lost" }).systemPopup).toBe(false);
    expect(resolveElectronViolation({ code: "blocked_app", systemPopup: true }).systemPopup).toBe(
      false,
    );
  });
});

describe("redactEvent", () => {
  it("removes file paths an older desktop build put in the text", () => {
    expect(
      redactEvent("AI tool detected (install path): 'p.exe' at 'C:\\Users\\alice\\p.exe' (PID 4)"),
    ).toBe("AI tool detected (install path): 'p.exe' at '[path]' (PID 4)");
    expect(redactEvent("Found /Users/alice/app")).toBe("Found [path]");
    expect(redactEvent(undefined)).toBeUndefined();
  });
});

describe("firstDelivery", () => {
  beforeEach(() => resetElectronDeliveries());

  it("is true once per id, and survives a reload through sessionStorage", () => {
    expect(firstDelivery("x")).toBe(true);
    expect(firstDelivery("x")).toBe(false);
    expect(JSON.parse(sessionStorage.getItem("electron_violations_seen"))).toEqual(["x"]);
    expect(firstDelivery("y")).toBe(true);
  });

  it("never drops a violation without an id", () => {
    expect(firstDelivery(undefined)).toBe(true);
    expect(firstDelivery(undefined)).toBe(true);
  });
});

describe("fix lines", () => {
  it.each([
    "blocked_app",
    "ai_tool",
    "overlay",
    "renamed_app",
    "external_display",
    "mirrored_display",
    "remote_session",
    "virtual_machine",
    "suspicious_activity",
    "agent_unreachable",
    "window_minimize",
    "fullscreen_exit",
  ])("tells the candidate what to do about %s", (code) => {
    const { fixKey } = resolveElectronViolation({ code });
    expect(typeof valueAt(fixKey)).toBe("string");
  });

  it("has one for screen sharing reported by an older build", () => {
    const { fixKey } = resolveElectronViolation({ event: "Screen sharing detected" });
    expect(typeof valueAt(fixKey)).toBe("string");
  });
});
