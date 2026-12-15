import contract from "@/contract/interview-contract.json";
import { logger } from "@/lib/logger";

const { nameKeywords, allowed } = contract.virtualCameras;

export const VIRTUAL_ONLY = "virtual_only";

const SIZE = { width: 1280, height: 720 };

/** Same rule as the desktop agent: a keyword match that isn't on the allowed list. */
export function isVirtualCamera(label) {
  const name = String(label ?? "").toLowerCase();
  if (!name || allowed.some((ok) => name.includes(ok))) return false;
  return nameKeywords.some((kw) => name.includes(kw));
}

const labelOf = (stream) => stream.getVideoTracks()[0]?.label ?? "";
const stop = (stream) => stream.getTracks().forEach((t) => t.stop());

function virtualOnly() {
  const err = new Error("Only a virtual camera is available");
  err.code = VIRTUAL_ONLY;
  return err;
}

/**
 * Asks for the widest view the camera allows. Some webcams open zoomed in, and
 * a second person at the edge of the room is what the proctor has to see.
 * Browsers only expose zoom once pan-tilt-zoom permission is granted, which is
 * never asked for (it would add a prompt), so this is best effort: a camera
 * that doesn't report zoom is left as it opened.
 */
export async function widenView(track) {
  const zoom = track?.getCapabilities?.()?.zoom;
  const current = track?.getSettings?.()?.zoom;
  if (typeof zoom?.min !== "number" || typeof current !== "number" || current <= zoom.min) {
    return false;
  }
  try {
    await track.applyConstraints({ advanced: [{ zoom: zoom.min }] });
    return true;
  } catch (err) {
    logger.warn("[Camera] Could not zoom out:", err?.message);
    return false;
  }
}

/** What the camera actually delivers, which may not be what was asked for. */
export function describeTrack(track) {
  const s = track?.getSettings?.() ?? {};
  return {
    label: track?.label ?? "",
    width: s.width,
    height: s.height,
    aspectRatio: s.aspectRatio ?? (s.width && s.height ? s.width / s.height : undefined),
    frameRate: s.frameRate,
    zoom: s.zoom,
    resizeMode: s.resizeMode,
  };
}

async function ready(stream) {
  const track = stream.getVideoTracks()[0];
  const zoomedOut = await widenView(track);
  logger.log("[Camera] Opened:", { ...describeTrack(track), zoomedOut });
  return stream;
}

/**
 * Opens the webcam, never a virtual camera (OBS, ManyCam...). The default
 * device is tried first; if that is virtual, the first real one by name is
 * opened instead. Throws VIRTUAL_ONLY when there is no real one.
 */
export async function openRealCamera(media = navigator.mediaDevices) {
  const first = await media.getUserMedia({ video: { facingMode: "user", ...SIZE }, audio: false });
  if (!isVirtualCamera(labelOf(first))) return ready(first);
  stop(first);

  // Labels are only filled in once camera permission is granted, which it now is.
  const devices = await media.enumerateDevices().catch(() => []);
  const real = devices.find(
    (d) => d.kind === "videoinput" && d.deviceId && d.label && !isVirtualCamera(d.label),
  );
  if (!real) throw virtualOnly();

  const stream = await media.getUserMedia({
    video: { deviceId: { exact: real.deviceId }, ...SIZE },
    audio: false,
  });
  if (isVirtualCamera(labelOf(stream))) {
    stop(stream);
    throw virtualOnly();
  }
  return ready(stream);
}
