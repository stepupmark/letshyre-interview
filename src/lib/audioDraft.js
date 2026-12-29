/**
 * The voice answer not yet submitted, reachable from outside the question so
 * auto-submit can send it. The mounted recorder is asked first; the chunks on
 * disk cover a reload.
 */

import { clearTakes, deleteTake, loadTake, saveChunk } from "@/lib/audioChunkStore";

// Smaller than this is a header with no speech in it.
export const MIN_AUDIO_BYTES = 1_000;

// By session, not interview, so an earlier attempt's audio can never be sent.
export const audioKeyFor = (session) =>
  session ? `${session.session_id}:${session.current_index || 1}` : null;

const recorders = new Map(); // key -> finish()
const kept = new Map(); // key -> accepted take
const taken = new Map(); // key -> what takeAudio resolved, so a retry sends the same

export function registerRecorder(key, finish) {
  if (!key) return () => {};
  recorders.set(key, finish);
  return () => {
    if (recorders.get(key) === finish) recorders.delete(key);
  };
}

export function keepAudio(key, blob) {
  if (key && blob) kept.set(key, blob);
}

export function persistChunk(key, chunk) {
  if (key) saveChunk(key, chunk);
}

export function discardAudio(key) {
  if (!key) return;
  kept.delete(key);
  taken.delete(key);
  deleteTake(key);
}

export function clearAudioDrafts() {
  kept.clear();
  taken.clear();
  clearTakes();
}

async function storedTake(key) {
  const blob = await loadTake(key);
  return blob && blob.size >= MIN_AUDIO_BYTES ? blob : null;
}

// Not async: finish() has to run before the caller's next state change
// unmounts the recorder.
function collect(key) {
  let live;
  try {
    const finish = recorders.get(key);
    live = finish ? finish() : Promise.resolve(kept.get(key) ?? null);
  } catch (error) {
    live = Promise.reject(error);
  }
  return live.catch(() => null).then((blob) => blob ?? storedTake(key));
}

/** @returns {Promise<Blob | null>} the question's unsent audio, ending any recording */
export function takeAudio(key) {
  if (!key) return Promise.resolve(null);
  if (!taken.has(key)) taken.set(key, collect(key));
  return taken.get(key);
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
