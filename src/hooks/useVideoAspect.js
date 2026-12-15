import { useEffect, useState } from "react";

// Until the camera says otherwise. Most webcams deliver 16:9 at 1280×720.
export const DEFAULT_VIDEO_ASPECT = 16 / 9;

/** Width over height of the frame the video is playing, or null before it has one. */
export function aspectOf(video) {
  const width = video?.videoWidth;
  const height = video?.videoHeight;
  return width > 0 && height > 0 ? width / height : null;
}

/**
 * The aspect ratio of what a <video> is actually playing. 1280×720 is only
 * asked for: a camera may deliver 4:3, or portrait (a phone used as a webcam),
 * and a reopened camera can be a different one, so it is re-read whenever the
 * frame size changes.
 */
export function useVideoAspect(videoRef) {
  const [aspect, setAspect] = useState(DEFAULT_VIDEO_ASPECT);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const update = () => {
      const next = aspectOf(video);
      if (next) setAspect(next);
    };
    update();
    video.addEventListener("loadedmetadata", update);
    video.addEventListener("resize", update);
    return () => {
      video.removeEventListener("loadedmetadata", update);
      video.removeEventListener("resize", update);
    };
  }, [videoRef]);

  return aspect;
}
