import { useEffect, useRef } from "react";
import { logger } from "@/lib/logger";
import { openRealCamera, VIRTUAL_ONLY } from "@/lib/cameraSource";
import { recordViolationEvent } from "@/lib/violationLog";
import { useVideoAspect } from "@hooks/useVideoAspect";

// A camera that drops out (driver hiccup, USB power saving, another app taking
// it) isn't the candidate's doing: it is reopened before CAMERA_OFF can strike.
const CAMERA_MUTED_REOPEN_MS = 3_000;
const CAMERA_REOPEN_DELAYS_MS = [500, 1_000, 2_000, 4_000];
const CAMERA_REOPEN_MAX_DELAY_MS = 5_000;

export default function CandidateCameraCard({
  videoRef,
  onStatusChange,
  openCamera = openRealCamera,
}) {
  const streamRef = useRef(null);
  const aspect = useVideoAspect(videoRef);

  useEffect(() => {
    let cancelled = false;
    let reopenTimer = null;
    let mutedTimer = null;
    let attempt = 0;
    let started = false;

    const stopStream = () => {
      clearTimeout(mutedTimer);
      mutedTimer = null;
      streamRef.current?.getTracks().forEach((t) => {
        t.onended = null;
        t.onmute = null;
        t.onunmute = null;
        t.stop();
      });
      streamRef.current = null;
    };

    const scheduleReopen = (reason) => {
      if (cancelled || reopenTimer) return;
      const delay = CAMERA_REOPEN_DELAYS_MS[attempt] ?? CAMERA_REOPEN_MAX_DELAY_MS;
      attempt += 1;
      logger.warn(`[Camera] ${reason}, reopening in ${delay}ms (attempt ${attempt})`);
      recordViolationEvent({
        source: "camera",
        type: "CAMERA_OFF",
        outcome: "reopening",
        reason,
        attempt,
      });
      reopenTimer = setTimeout(() => {
        reopenTimer = null;
        startCamera();
      }, delay);
    };

    const watch = (stream) => {
      for (const track of stream.getVideoTracks()) {
        track.onended = () => scheduleReopen("track_ended");
        track.onmute = () => {
          clearTimeout(mutedTimer);
          mutedTimer = setTimeout(() => scheduleReopen("track_muted"), CAMERA_MUTED_REOPEN_MS);
        };
        track.onunmute = () => {
          clearTimeout(mutedTimer);
          mutedTimer = null;
        };
      }
    };

    async function startCamera() {
      try {
        const stream = await openCamera();

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        stopStream();
        streamRef.current = stream;
        watch(stream);
        if (started) {
          logger.log(`[Camera] reopened after ${attempt} attempt(s)`);
          recordViolationEvent({
            source: "camera",
            type: "CAMERA_OFF",
            outcome: "reopened",
            attempt,
          });
        }
        attempt = 0;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.onloadedmetadata = () => {
            videoRef.current
              ?.play()
              .then(() => {
                started = true;
                onStatusChange?.("ok");
              })
              .catch((err) => {
                logger.error("[Camera] play() rejected:", err);
                onStatusChange?.("engine-error");
              });
          };
        }
      } catch (err) {
        if (cancelled) return;
        // Once the interview's camera has worked, keep trying: it is likely
        // busy or coming back. CAMERA_OFF strikes only if it never does.
        if (started) {
          scheduleReopen(err?.name || "reopen_failed");
          return;
        }
        if (err?.code === VIRTUAL_ONLY) {
          logger.warn("[Camera] Only a virtual camera is available");
          onStatusChange?.("virtual-camera");
          return;
        }
        logger.error("[Camera] Boot failed:", err);
        onStatusChange?.("engine-error");
      }
    }

    startCamera();

    return () => {
      cancelled = true;
      clearTimeout(reopenTimer);
      stopStream();
    };
  }, [videoRef, onStatusChange, openCamera]);

  return (
    <video
      ref={videoRef}
      autoPlay
      muted
      playsInline
      // The whole frame, never cropped: the screen recording only has what this
      // tile shows, so a second person at the edge must stay in it. The tile
      // takes the frame's own shape, so there are no bars; only a frame taller
      // than 320px at this width (a portrait camera) gets bars at the sides.
      style={{ aspectRatio: aspect }}
      data-aspect={aspect}
      className="block max-h-[320px] w-full rounded-2xl bg-slate-900 object-contain scale-x-[-1] shadow-xl"
    />
  );
}
