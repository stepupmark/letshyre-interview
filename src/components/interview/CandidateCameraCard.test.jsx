import { act, render } from "@testing-library/react";
import { createRef } from "react";
import CandidateCameraCard from "./CandidateCameraCard";
import { subscribeToViolationLog } from "@/lib/violationLog";

function fakeStream() {
  const track = { stop: vi.fn(), onended: null, onmute: null, onunmute: null };
  return { track, getTracks: () => [track], getVideoTracks: () => [track] };
}

async function mount(openCamera) {
  const videoRef = createRef();
  const onStatusChange = vi.fn();
  let utils;
  await act(async () => {
    utils = render(
      <CandidateCameraCard
        videoRef={videoRef}
        onStatusChange={onStatusChange}
        openCamera={openCamera}
      />,
    );
  });
  // jsdom never loads media: play it by hand.
  await act(async () => {
    await videoRef.current.onloadedmetadata?.();
  });
  return { ...utils, videoRef, onStatusChange };
}

describe("CandidateCameraCard reopening the camera", () => {
  let events;
  let unsubscribe;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    events = [];
    unsubscribe = subscribeToViolationLog((e) => events.push(e));
  });

  afterEach(() => {
    unsubscribe();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("reopens a camera whose track ended, and shows the new stream", async () => {
    const first = fakeStream();
    const second = fakeStream();
    const openCamera = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { videoRef } = await mount(openCamera);

    act(() => first.track.onended());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(openCamera).toHaveBeenCalledTimes(2);
    expect(videoRef.current.srcObject).toBe(second);
    expect(first.track.stop).toHaveBeenCalled();
    expect(events).toContainEqual(expect.objectContaining({ outcome: "reopening" }));
  });

  it("reopens a camera that stays muted, but not one that unmutes", async () => {
    const first = fakeStream();
    const openCamera = vi.fn().mockResolvedValue(fakeStream()).mockResolvedValueOnce(first);
    await mount(openCamera);

    act(() => first.track.onmute());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    act(() => first.track.onunmute());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(openCamera).toHaveBeenCalledTimes(1);

    act(() => first.track.onmute());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(openCamera).toHaveBeenCalledTimes(2);
  });

  it("keeps trying while the camera is busy, then logs that it is back", async () => {
    const first = fakeStream();
    const busy = Object.assign(new Error("busy"), { name: "NotReadableError" });
    const openCamera = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(busy)
      .mockRejectedValueOnce(busy)
      .mockResolvedValue(fakeStream());
    const { onStatusChange } = await mount(openCamera);

    act(() => first.track.onended());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500 + 1_000 + 2_000);
    });

    expect(openCamera).toHaveBeenCalledTimes(4);
    expect(onStatusChange).not.toHaveBeenCalledWith("engine-error");
    expect(events).toContainEqual(expect.objectContaining({ outcome: "reopened" }));
  });

  it("stops trying once unmounted", async () => {
    const first = fakeStream();
    const openCamera = vi.fn().mockResolvedValue(fakeStream()).mockResolvedValueOnce(first);
    const { unmount } = await mount(openCamera);

    act(() => first.track.onended());
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(openCamera).toHaveBeenCalledTimes(1);
  });
});

describe("CandidateCameraCard showing the whole frame", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  const frameSize = (video, width, height) => {
    Object.defineProperty(video, "videoWidth", { value: width, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: height, configurable: true });
  };

  it("never crops the frame: it is contained, not covered", async () => {
    const { videoRef } = await mount(vi.fn().mockResolvedValue(fakeStream()));

    expect(videoRef.current).toHaveClass("object-contain");
    expect(videoRef.current).not.toHaveClass("object-cover");
    expect(videoRef.current).toHaveClass("max-h-[320px]");
    // A floor on the height would put bars above and below a wide frame.
    expect(videoRef.current.className).not.toMatch(/min-h-/);
  });

  it("assumes 16:9 until the camera reports its size", async () => {
    const { videoRef } = await mount(vi.fn().mockResolvedValue(fakeStream()));

    expect(Number(videoRef.current.dataset.aspect)).toBeCloseTo(16 / 9);
  });

  it("takes the shape of what the camera delivers, and follows it when it changes", async () => {
    const { videoRef } = await mount(vi.fn().mockResolvedValue(fakeStream()));

    frameSize(videoRef.current, 640, 480);
    act(() => videoRef.current.dispatchEvent(new Event("loadedmetadata")));
    expect(Number(videoRef.current.dataset.aspect)).toBeCloseTo(4 / 3);

    // A phone used as a webcam, turned upright.
    frameSize(videoRef.current, 720, 1280);
    act(() => videoRef.current.dispatchEvent(new Event("resize")));
    expect(Number(videoRef.current.dataset.aspect)).toBeCloseTo(720 / 1280);
  });

  it("keeps the last known shape while the camera reports none", async () => {
    const { videoRef } = await mount(vi.fn().mockResolvedValue(fakeStream()));

    frameSize(videoRef.current, 640, 480);
    act(() => videoRef.current.dispatchEvent(new Event("loadedmetadata")));
    frameSize(videoRef.current, 0, 0);
    act(() => videoRef.current.dispatchEvent(new Event("resize")));

    expect(Number(videoRef.current.dataset.aspect)).toBeCloseTo(4 / 3);
  });
});
