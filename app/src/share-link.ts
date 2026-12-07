/**
 * Share a spot link: the phone's share sheet when there is one, otherwise copy it.
 * Copying never claims success it did not have.
 */
export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

export interface ShareEnv {
  /** The native share sheet, when this device has one and it suits (phones). */
  share?: (data: { title: string; url: string }) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
  /** Old-style copy (execCommand); returns whether it worked. */
  legacyCopy?: (text: string) => boolean;
}

export async function shareLink(url: string, title: string, env: ShareEnv): Promise<ShareOutcome> {
  if (env.share) {
    try {
      await env.share({ title, url });
      return "shared";
    } catch (err) {
      // Closing the sheet is not a failure and must not also copy.
      if (err instanceof Error && err.name === "AbortError") return "cancelled";
    }
  }
  try {
    if (env.writeText) {
      await env.writeText(url);
      return "copied";
    }
  } catch {
    /* fall through to the old way */
  }
  try {
    if (env.legacyCopy?.(url)) return "copied";
  } catch {
    /* nothing left to try */
  }
  return "failed";
}

/** The real browser's capabilities. */
export function browserShareEnv(): ShareEnv {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  return {
    share: touch && nav && typeof nav.share === "function" ? (d) => nav.share(d) : undefined,
    writeText: nav?.clipboard?.writeText ? (t) => nav.clipboard.writeText(t) : undefined,
    legacyCopy(text) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        return document.execCommand("copy");
      } finally {
        ta.remove();
      }
    },
  };
}
