import {
  describeTrack,
  isVirtualCamera,
  openRealCamera,
  VIRTUAL_ONLY,
  widenView,
} from "./cameraSource";

const fakeStream = (label) => {
  const track = { label, stop: vi.fn() };
  return { track, getVideoTracks: () => [track], getTracks: () => [track] };
};

function fakeMedia({ defaultLabel, devices = [], byId = {} }) {
  const opened = [];
  return {
    opened,
    getUserMedia: vi.fn(async ({ video }) => {
      const id = video.deviceId?.exact;
      const stream = fakeStream(id ? byId[id] : defaultLabel);
      opened.push(stream);
      return stream;
    }),
    enumerateDevices: vi.fn(async () => devices),
  };
}

const cam = (deviceId, label) => ({ kind: "videoinput", deviceId, label });

describe("isVirtualCamera", () => {
  it.each(["OBS Virtual Camera", "ManyCam Virtual Webcam", "Snap Camera", "XSplit VCam"])(
    "flags %s",
    (label) => expect(isVirtualCamera(label)).toBe(true),
  );

  it.each(["Integrated Camera", "Logitech BRIO", "Camera (NVIDIA Broadcast)", "", undefined])(
    "lets %s through",
    (label) => expect(isVirtualCamera(label)).toBe(false),
  );
});

describe("openRealCamera", () => {
  it("keeps the default camera when it is real", async () => {
    const media = fakeMedia({ defaultLabel: "Integrated Camera" });
    const stream = await openRealCamera(media);
    expect(stream.track.label).toBe("Integrated Camera");
    expect(media.enumerateDevices).not.toHaveBeenCalled();
  });

  it("swaps a virtual default for the first real webcam", async () => {
    const media = fakeMedia({
      defaultLabel: "OBS Virtual Camera",
      devices: [cam("obs", "OBS Virtual Camera"), cam("int", "Integrated Camera")],
      byId: { int: "Integrated Camera" },
    });
    const stream = await openRealCamera(media);
    expect(stream.track.label).toBe("Integrated Camera");
    expect(media.getUserMedia).toHaveBeenLastCalledWith({
      video: expect.objectContaining({ deviceId: { exact: "int" } }),
      audio: false,
    });
    expect(media.opened[0].track.stop).toHaveBeenCalled();
  });

  it("refuses when every camera is virtual", async () => {
    const media = fakeMedia({
      defaultLabel: "OBS Virtual Camera",
      devices: [
        cam("obs", "OBS Virtual Camera"),
        { kind: "audioinput", deviceId: "m", label: "Mic" },
      ],
    });
    await expect(openRealCamera(media)).rejects.toMatchObject({ code: VIRTUAL_ONLY });
    expect(media.opened[0].track.stop).toHaveBeenCalled();
  });

  it("refuses when the chosen device still turns out virtual", async () => {
    const media = fakeMedia({
      defaultLabel: "ManyCam Virtual Webcam",
      devices: [cam("x", "USB Camera")],
      byId: { x: "ManyCam Virtual Webcam" },
    });
    await expect(openRealCamera(media)).rejects.toMatchObject({ code: VIRTUAL_ONLY });
    expect(media.opened[1].track.stop).toHaveBeenCalled();
  });
});

describe("widenView", () => {
  const zoomable = ({ min = 1, current = 2, fails = false } = {}) => ({
    getCapabilities: () => ({ zoom: { min, max: 4 } }),
    getSettings: () => ({ zoom: current }),
    applyConstraints: vi.fn(async () => {
      if (fails) throw new Error("OverconstrainedError");
    }),
  });

  it("zooms a zoomed-in camera all the way out", async () => {
    const track = zoomable();
    await expect(widenView(track)).resolves.toBe(true);
    expect(track.applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 1 }] });
  });

  it("leaves a camera that is already at its widest", async () => {
    const track = zoomable({ current: 1 });
    await expect(widenView(track)).resolves.toBe(false);
    expect(track.applyConstraints).not.toHaveBeenCalled();
  });

  it("leaves a camera that doesn't report zoom", async () => {
    const track = {
      getCapabilities: () => ({}),
      getSettings: () => ({}),
      applyConstraints: vi.fn(),
    };
    await expect(widenView(track)).resolves.toBe(false);
    await expect(widenView({ label: "no capabilities at all" })).resolves.toBe(false);
    await expect(widenView(undefined)).resolves.toBe(false);
    expect(track.applyConstraints).not.toHaveBeenCalled();
  });

  it("carries on with the camera as it is when zooming out is refused", async () => {
    await expect(widenView(zoomable({ fails: true }))).resolves.toBe(false);
  });

  it("still opens a camera whose zoom can't be changed", async () => {
    const media = fakeMedia({ defaultLabel: "Integrated Camera" });
    const stream = await openRealCamera(media);
    expect(stream).toBe(media.opened[0]);
  });
});

describe("describeTrack", () => {
  it("reports what the camera delivers, working out the shape when it isn't given", () => {
    const track = {
      label: "Integrated Camera",
      getSettings: () => ({ width: 640, height: 480, frameRate: 30 }),
    };
    expect(describeTrack(track)).toMatchObject({
      label: "Integrated Camera",
      width: 640,
      height: 480,
      aspectRatio: 640 / 480,
      frameRate: 30,
    });
  });
});
