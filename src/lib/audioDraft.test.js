import { fakeIndexedDb } from "@/test/fakeIndexedDb";
import { clearDrafts } from "./answerDraft";
import {
  MIN_AUDIO_BYTES,
  audioKeyFor,
  blobToDataUrl,
  discardAudio,
  keepAudio,
  persistChunk,
  registerRecorder,
  takeAudio,
} from "./audioDraft";

const audio = (bytes = MIN_AUDIO_BYTES) =>
  new Blob([new Uint8Array(bytes)], { type: "audio/webm;codecs=opus" });

const KEY = audioKeyFor({ session_id: "s1", current_index: 2 });

let db;

beforeAll(() => {
  db = fakeIndexedDb();
  vi.stubGlobal("indexedDB", db);
});

afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  clearDrafts();
  await vi.waitFor(() => expect(db.rows.size).toBe(0));
});

describe("audioDraft", () => {
  it("keys takes by session and question", () => {
    expect(KEY).toBe("s1:2");
    expect(audioKeyFor({ session_id: "s1" })).toBe("s1:1");
    expect(audioKeyFor(null)).toBeNull();
  });

  it("ends the recording before it returns, so the question can unmount", async () => {
    const take = audio();
    const finish = vi.fn(() => Promise.resolve(take));
    const unregister = registerRecorder(KEY, finish);

    const pending = takeAudio(KEY);
    expect(finish).toHaveBeenCalledTimes(1);

    unregister();
    await expect(pending).resolves.toBe(take);
  });

  it("gives a retry the same audio without asking the recorder again", async () => {
    const take = audio();
    const finish = vi.fn(() => Promise.resolve(take));
    const unregister = registerRecorder(KEY, finish);

    await takeAudio(KEY);
    unregister();

    await expect(takeAudio(KEY)).resolves.toBe(take);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("uses the accepted take when the recorder is gone", async () => {
    const take = audio();
    keepAudio(KEY, take);

    await expect(takeAudio(KEY)).resolves.toBe(take);
  });

  it("recovers a take from disk after a reload", async () => {
    persistChunk(KEY, audio(600));
    persistChunk(KEY, audio(600));
    // A fresh question after the reload has recorded nothing.
    const unregister = registerRecorder(KEY, () => Promise.resolve(null));

    const blob = await takeAudio(KEY);
    unregister();

    expect(blob.size).toBe(1_200);
    expect(blob.type).toBe("audio/webm;codecs=opus");
  });

  it("ignores a stored take too short to hold speech", async () => {
    persistChunk(KEY, audio(MIN_AUDIO_BYTES - 1));

    await expect(takeAudio(KEY)).resolves.toBeNull();
  });

  it("still recovers from disk when the recorder throws", async () => {
    persistChunk(KEY, audio());
    const unregister = registerRecorder(KEY, () => {
      throw new Error("recorder gone");
    });

    const blob = await takeAudio(KEY);
    unregister();

    expect(blob.size).toBe(MIN_AUDIO_BYTES);
  });

  it("never returns another question's audio", async () => {
    keepAudio(KEY, audio());
    persistChunk(KEY, audio());

    await expect(takeAudio("s1:3")).resolves.toBeNull();
    await expect(takeAudio("s2:2")).resolves.toBeNull();
  });

  it("forgets a discarded take, leaving other questions alone", async () => {
    keepAudio(KEY, audio());
    persistChunk(KEY, audio());
    persistChunk("s1:3", audio());

    discardAudio(KEY);

    await expect(takeAudio(KEY)).resolves.toBeNull();
    expect([...db.rows.values()].map((row) => row.take)).toEqual(["s1:3"]);
  });

  it("is cleared along with the answer drafts", async () => {
    keepAudio(KEY, audio());
    persistChunk(KEY, audio());

    clearDrafts();

    await expect(takeAudio(KEY)).resolves.toBeNull();
    expect(db.rows.size).toBe(0);
  });

  it("makes the data URL answer/ already receives", async () => {
    await expect(blobToDataUrl(audio(3))).resolves.toMatch(
      /^data:audio\/webm;codecs=opus;base64,AAAA$/,
    );
  });
});

describe("audioDraft without IndexedDB", () => {
  it("keeps the take in memory", async () => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", undefined);
    const draft = await import("./audioDraft");
    const take = audio();

    draft.persistChunk(KEY, take);
    draft.keepAudio(KEY, take);

    await expect(draft.takeAudio(KEY)).resolves.toBe(take);
    await expect(draft.takeAudio("s1:9")).resolves.toBeNull();
    vi.stubGlobal("indexedDB", db);
  });
});
