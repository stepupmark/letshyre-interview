import { importWithRetry, isChunkLoadError } from "./lazyWithRetry";

const chunkError = () =>
  new TypeError("Failed to fetch dynamically imported module: https://x/assets/Mcq-abc.js");
const noWait = () => Promise.resolve();

describe("isChunkLoadError", () => {
  it.each([
    "Failed to fetch dynamically imported module: /assets/a.js",
    "Importing a module script failed.",
    "error loading dynamically imported module",
    "Unable to preload CSS for /assets/a.css",
  ])("recognises %s", (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true);
  });

  it("ignores ordinary render errors", () => {
    expect(isChunkLoadError(new TypeError("item.replace is not a function"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe("importWithRetry", () => {
  it("returns the module once a retry succeeds", async () => {
    const module = { default: () => null };
    const load = vi.fn().mockRejectedValueOnce(chunkError()).mockResolvedValueOnce(module);

    await expect(importWithRetry(load, { wait: noWait })).resolves.toBe(module);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("gives up after the last retry with the chunk error", async () => {
    const load = vi.fn().mockRejectedValue(chunkError());

    await expect(importWithRetry(load, { retries: 2, wait: noWait })).rejects.toThrow(
      /dynamically imported module/,
    );
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("does not retry errors that aren't about loading the chunk", async () => {
    const load = vi.fn().mockRejectedValue(new SyntaxError("Unexpected token"));

    await expect(importWithRetry(load, { wait: noWait })).rejects.toThrow("Unexpected token");
    expect(load).toHaveBeenCalledTimes(1);
  });
});
