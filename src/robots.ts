/** Keep search engines out: every response says noindex, and robots.txt disallows everything. */

export const X_ROBOTS_TAG = "noindex, nofollow, noarchive, nosnippet";

export const ROBOTS_TXT = "User-agent: *\nDisallow: /\n";

export function robotsTxtResponse(): Response {
  return new Response(ROBOTS_TXT, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=86400",
    },
  });
}

/** Copy a response with X-Robots-Tag set. Asset and cache responses have immutable headers. */
export function withNoIndex(response: Response): Response {
  if (response.status === 101) return response;
  const out = new Response(response.body, response);
  out.headers.set("X-Robots-Tag", X_ROBOTS_TAG);
  return out;
}
