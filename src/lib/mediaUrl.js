/**
 * A media URL from the backend that is safe to hand to <audio src>: https
 * anywhere, or plain http only from the page's own origin (the dev mock).
 * Anything else, including javascript: and data:, comes back as null.
 *
 * @param {unknown} value
 * @param {string} [base] - the page URL relative paths resolve against
 * @returns {string|null}
 */
export function safeMediaUrl(value, base = globalThis.location?.href) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    if (url.protocol === "https:") return url.href;
    if (url.protocol === "http:" && base && url.origin === new URL(base).origin) return url.href;
    return null;
  } catch {
    return null;
  }
}
