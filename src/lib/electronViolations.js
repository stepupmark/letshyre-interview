// How each desktop-app violation is shown and handled, keyed by the `code` the
// app sends. Extra displays, blocked apps, AI tools, renamed apps, remote
// sessions and virtual machines are strikes on the normal violation limit: one
// per incident, again only while it is held (useViolationMonitor). The app
// closes the apps it can. Everything else ends the interview when the app
// marks it a hard block.

export const DISPLAY_IMAGE = "/hdmi-display.svg";
const WINDOW_IMAGE = "/window-switch.svg";

const electronCopy = (key) => ({
  key,
  titleKey: `violations.electron.${key}.title`,
  descriptionKey: `violations.electron.${key}.description`,
  fixKey: `inInterview.fix.electron.${key}`,
});

// Found before the interview started: the app has already closed it, so the
// first report only warns (useViolationMonitor flushes it that way).
const appStrike = (key) => ({ ...electronCopy(key), strike: true, warnBeforeStart: true });

// Things the candidate didn't do (our own checks failing, Windows changing the
// window, a late launch link): the desktop app handles them, the site logs them.
const logged = (key, copyKey) => ({ ...electronCopy(copyKey), key, logOnly: true });

const BY_KEY = {
  blockedApp: appStrike("blockedApp"),
  aiTool: appStrike("aiTool"),
  // A window title or connection that looks like an AI service: background
  // software can cause either, so the first report of an incident only warns.
  aiSignal: { ...appStrike("aiTool"), key: "aiSignal", warnFirst: true },
  overlay: electronCopy("overlay"),
  renamedApp: appStrike("renamedApp"),
  externalDisplay: { ...electronCopy("externalDisplay"), strike: true, imagePath: DISPLAY_IMAGE },
  mirroredDisplay: { ...electronCopy("mirroredDisplay"), strike: true, imagePath: DISPLAY_IMAGE },
  screenSharing: { ...electronCopy("screenSharing"), imagePath: "/laptop.svg" },
  remoteSession: appStrike("remoteSession"),
  virtualMachine: appStrike("virtualMachine"),
  virtualCamera: electronCopy("virtualCamera"),
  securityMonitor: electronCopy("securityMonitor"),
  // The security agent is the desktop app's own: it restarts it silently, and an
  // outage is only logged. A long or repeated one flags the interview for review.
  agentOutage: logged("agentOutage", "securityMonitor"),
  checkOutage: logged("checkOutage", "securityMonitor"),
  windowMinimize: logged("windowMinimize", "windowAction"),
  launchLink: logged("launchLink", "generic"),
  windowAction: electronCopy("windowAction"),
  fullscreenExit: {
    key: "fullscreenExit",
    titleKey: "violations.fullscreenExit.title",
    descriptionKey: "violations.fullscreenExit.description",
    fixKey: "inInterview.fix.fullscreenExit",
    // Kiosk fullscreen can only be left by Windows (display changes); the app restores it.
    logOnly: true,
  },
  generic: electronCopy("generic"),
  // The site's own focus tracking already strikes leaving the window, so these are only logged.
  focusLost: {
    key: "focusLost",
    titleKey: "violations.windowFocus.title",
    descriptionKey: "violations.windowFocus.description",
    fixKey: "inInterview.fix.windowFocus",
    logOnly: true,
  },
  virtualDesktop: {
    key: "virtualDesktop",
    titleKey: "violations.windowFocus.title",
    descriptionKey: "violations.windowFocus.description",
    fixKey: "inInterview.fix.windowFocus",
    logOnly: true,
  },
};

export const KEY_BY_CODE = {
  blocked_app: "blockedApp",
  ai_tool: "aiTool",
  ai_signal: "aiSignal",
  overlay: "overlay",
  renamed_app: "renamedApp",
  external_display: "externalDisplay",
  mirrored_display: "mirroredDisplay",
  remote_session: "remoteSession",
  virtual_machine: "virtualMachine",
  virtual_camera: "virtualCamera",
  suspicious_activity: "generic",
  agent_unreachable: "agentOutage",
  check_unverified: "checkOutage",
  window_minimize: "windowMinimize",
  close_attempt: "windowAction",
  fullscreen_exit: "fullscreenExit",
  focus_lost: "focusLost",
  virtual_desktop: "virtualDesktop",
  launch_link: "launchLink",
};

export const ELECTRON_IMAGES = [
  ...new Set(Object.values(BY_KEY).map(({ imagePath = WINDOW_IMAGE }) => imagePath)),
];

// Desktop builds from before codes only send English text.
export function getElectronViolationKey(event = "") {
  const e = String(event).toLowerCase();
  if (e.includes("could not be verified")) return "securityMonitor";
  if (e.includes("virtual camera")) return "virtualCamera";
  if (e.includes("overlay")) return "overlay";
  if (e.includes("mirrored display")) return "mirroredDisplay";
  if (e.includes("hdmi") || e.includes("display")) return "externalDisplay";
  if (e.includes("mirror") || e.includes("sharing")) return "screenSharing";
  if (e.includes("agent") || e.includes("tamper")) return "securityMonitor";
  if (e.includes("fullscreen")) return "fullscreenExit";
  if (e.includes("minimize") || e.includes("close")) return "windowAction";
  if (e.includes("blocked application")) return "blockedApp";
  return "generic";
}

const PATH = /[A-Za-z]:\\[^'"]*|\/(?:Users|home)\/[^'"\s]*/g;

// Older desktop builds put the agent's raw finding in the text, file paths included.
export function redactEvent(event) {
  return typeof event === "string" ? event.replace(PATH, "[path]").slice(0, 300) : undefined;
}

const OUTAGE_FIELDS = {
  check: "outage_check",
  phase: "agent_outage_phase",
  number: "agent_outage_number",
  startedAt: "agent_outage_started_at",
  durationMs: "agent_outage_duration_ms",
  outages: "agent_outages",
  totalDownMs: "agent_down_total_ms",
  cause: "agent_outage_cause",
  exitCode: "agent_exit_code",
};

// What the reviewer needs about an agent outage, and the review flag.
function outageDetail(outage) {
  if (!outage || typeof outage !== "object") return {};
  const detail = {};
  for (const [from, to] of Object.entries(OUTAGE_FIELDS)) {
    const value = outage[from];
    if (typeof value === "string" || Number.isFinite(value)) detail[to] = value;
  }
  const evidence = appNames(outage.evidence);
  if (evidence.length) detail.agent_outage_evidence = evidence;
  if (outage.review === true) detail.review_needed = true;
  return detail;
}

function appNames(apps) {
  if (!Array.isArray(apps)) return [];
  return [...new Set(apps.filter((a) => typeof a === "string" && a.trim()).map((a) => a.trim()))];
}

// Both display codes are one incident: a mirrored display is still the extra screen.
const DISPLAY_KEYS = new Set(["externalDisplay", "mirroredDisplay"]);

/**
 * One incident per held condition: the displays share one, and a blocked app
 * has one per blocklist category (meeting, browser, ...).
 */
function strikeKeyFor(key, type, category) {
  if (DISPLAY_KEYS.has(key)) return "ELECTRON_DISPLAY";
  if (key === "blockedApp" && typeof category === "string") return `${type}:${category}`;
  return type;
}

/**
 * Everything the interview needs about one desktop-app violation.
 * @param {object} payload - what `window.electronAPI.onViolation` delivered
 */
export function resolveElectronViolation(payload = {}) {
  const key = KEY_BY_CODE[payload.code] ?? getElectronViolationKey(payload.event);
  const copy = BY_KEY[key] ?? BY_KEY.generic;
  const type = `ELECTRON_${copy.key.toUpperCase()}`;
  // The app closes what it found; a browser with no window was started by Windows.
  const autoClose = copy.strike === true && payload.autoClose === true;
  const background = key === "blockedApp" && payload.background === true;
  return {
    key: copy.key,
    type,
    strikeKey: strikeKeyFor(copy.key, type, payload.category),
    titleKey: copy.titleKey,
    descriptionKey: copy.descriptionKey,
    fixKey: autoClose ? "inInterview.fix.electron.appClosed" : copy.fixKey,
    imagePath: copy.imagePath ?? WINDOW_IMAGE,
    strike: copy.strike === true,
    logOnly: copy.logOnly === true || background,
    warnBeforeStart: copy.warnBeforeStart === true,
    warnFirst: copy.warnFirst === true,
    systemPopup: copy.key === "focusLost" && payload.systemPopup === true,
    apps: appNames(payload.apps),
    detail: {
      ...(typeof payload.code === "string" ? { code: payload.code } : {}),
      ...(typeof payload.category === "string" ? { electron_category: payload.category } : {}),
      ...(appNames(payload.apps).length ? { apps: appNames(payload.apps) } : {}),
      ...(typeof payload.id === "string" ? { electron_id: payload.id } : {}),
      ...(payload.redelivered ? { redelivered: true } : {}),
      ...(autoClose ? { auto_closed: true } : {}),
      ...(background ? { background: true } : {}),
      ...(copy.key === "agentOutage" ? outageDetail(payload.agentOutage) : {}),
      ...(copy.key === "checkOutage" ? outageDetail(payload.checkOutage) : {}),
      ...(payload.systemPopup === true ? { system_popup: true } : {}),
      ...(Number.isFinite(payload.recordingOffsetMs)
        ? { electron_recording_offset_ms: payload.recordingOffsetMs }
        : {}),
      event: redactEvent(payload.event),
      severity: payload.severity,
      electron_count: payload.count,
    },
  };
}

/** A strike code is a strike even when an older desktop build marks it a hard block. */
export function isElectronHardBlock(payload = {}) {
  const { strike, logOnly } = resolveElectronViolation(payload);
  return payload.isHardBlock === true && !strike && !logOnly;
}

const SEEN_KEY = "electron_violations_seen";
const MAX_SEEN = 200;
let seenInMemory = [];

function readSeen() {
  try {
    const stored = JSON.parse(sessionStorage.getItem(SEEN_KEY));
    return Array.isArray(stored) ? stored : seenInMemory;
  } catch {
    return seenInMemory;
  }
}

/**
 * The desktop app sends a violation again, same id, until it is acknowledged,
 * and after every page load. True only the first time an id is seen.
 */
export function firstDelivery(id) {
  if (typeof id !== "string" || !id) return true;
  const seen = readSeen();
  if (seen.includes(id)) return false;
  seenInMemory = [...seen, id].slice(-MAX_SEEN);
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify(seenInMemory));
  } catch {
    // storage blocked: this page still remembers it
  }
  return true;
}

export function resetElectronDeliveries() {
  seenInMemory = [];
  try {
    sessionStorage.removeItem(SEEN_KEY);
  } catch {
    // nothing stored
  }
}
