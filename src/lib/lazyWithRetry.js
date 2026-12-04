import { lazy } from "react";

/**
 * Lazy chunks are fetched the first time a question of that type shows up,
 * often minutes into the interview. A network blip, or a deploy that replaced
 * the hashed chunk files, makes that fetch fail. Retry a few times before
 * giving up, and let the error boundary recognise what's left so it can offer
 * a reload (which picks up the current build) instead of a retry that can't
 * work: React.lazy caches a rejected import for the life of the page.
 */

const CHUNK_ERROR =
  /dynamically imported module|importing a module script failed|loading (css )?chunk|unable to preload css/i;

export function isChunkLoadError(error) {
  if (!error) return false;
  if (error.name === "ChunkLoadError") return true;
  return CHUNK_ERROR.test(String(error.message ?? error));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function importWithRetry(load, { retries = 2, delayMs = 800, wait = sleep } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      if (attempt >= retries || !isChunkLoadError(error)) throw error;
      await wait(delayMs * (attempt + 1));
    }
  }
}

export function lazyWithRetry(load, options) {
  return lazy(() => importWithRetry(load, options));
}
