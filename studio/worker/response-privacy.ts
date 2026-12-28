export type StudioResponseRoute = "auth" | "api" | "app";

/**
 * Applied after framework and route headers. The shell can contain an account
 * identity, and Studio project data belongs only to the current session.
 * Preserve the renderer's cache policy for ordinary static assets.
 */
export function applyResponsePrivacy(headers: Headers, route: StudioResponseRoute): void {
  const type = headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (route !== "app" || type === "text/html" || type === "text/x-component" || headers.has("Set-Cookie")) {
    headers.set("Cache-Control", "private, no-store");
    // A CDN-specific directive can take precedence over Cache-Control.
    headers.delete("CDN-Cache-Control");
    headers.delete("Cloudflare-CDN-Cache-Control");
  }

  // Do not propagate the sign-in redirect's URL to the next request.
  if (route === "auth") headers.set("Referrer-Policy", "no-referrer");
}
