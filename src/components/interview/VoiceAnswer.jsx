import { useState } from "react";
import { useTranslation } from "react-i18next";
import { safeMediaUrl } from "@/lib/mediaUrl";

// One recording plays at a time: starting one pauses the rest on the page.
function pauseOthers(event) {
  for (const audio of document.querySelectorAll("audio")) {
    if (audio !== event.currentTarget && !audio.paused) audio.pause();
  }
}

/**
 * The candidate's recorded voice answer, played from its presigned S3 URL.
 * Listen only: no download button and no "Save audio as…" menu.
 */
export default function VoiceAnswer({ url }) {
  const { t } = useTranslation("interview");
  const src = safeMediaUrl(url);
  // Keyed by src, so a new URL gets a fresh try after a failed one.
  const [failedSrc, setFailedSrc] = useState(null);

  if (!src) {
    return <p className="text-slate-500">{t("scoreCard.noRecording")}</p>;
  }

  // A presigned URL stops working after an hour; there is nothing to retry here.
  if (failedSrc === src) {
    return (
      <p role="status" className="text-slate-500">
        {t("scoreCard.recordingFailed")}
      </p>
    );
  }

  return (
    // The candidate's own speech: there is no caption track to offer.
    <audio
      controls
      preload="metadata"
      src={src}
      controlsList="nodownload"
      aria-label={t("scoreCard.recordingLabel")}
      onContextMenu={(event) => event.preventDefault()}
      onPlay={pauseOthers}
      onError={() => setFailedSrc(src)}
      className="w-full"
    >
      {t("scoreCard.audioUnsupported")}
    </audio>
  );
}
