import assert from "node:assert/strict";
import test from "node:test";
import { applyResponsePrivacy } from "../worker/response-privacy.ts";

test("private Studio responses override cache hints from a renderer or storage handler", () => {
  for (const [route, extra] of [
    ["app", { "Content-Type": "Text/HTML; charset=UTF-8" }],
    ["app", { "Content-Type": "text/x-component; charset=utf-8" }],
    ["app", { "Set-Cookie": "example=value" }],
    ["api", { "Content-Type": "image/png" }],
    ["api", { "Content-Type": "application/json" }],
    ["auth", { Location: "/editor" }],
  ]) {
    const headers = new Headers({
      "Cache-Control": "public, max-age=3600",
      "Cloudflare-CDN-Cache-Control": "max-age=3600",
      "CDN-Cache-Control": "public",
      "Referrer-Policy": "strict-origin",
      ...extra,
    });
    applyResponsePrivacy(headers, route);
    assert.equal(headers.get("cache-control"), "private, no-store");
    assert.equal(headers.get("cloudflare-cdn-cache-control"), null);
    assert.equal(headers.get("cdn-cache-control"), null);
    assert.equal(headers.get("referrer-policy"), route === "auth" ? "no-referrer" : "strict-origin");
    for (const [key, value] of Object.entries(extra)) assert.equal(headers.get(key), value);
  }
});

test("cacheable Studio assets retain the renderer's cache policy", () => {
  const headers = new Headers({
    "Content-Type": "application/wasm",
    "Cache-Control": "public, max-age=31536000, immutable",
    "CDN-Cache-Control": "max-age=3600",
  });
  const before = [...headers];
  applyResponsePrivacy(headers, "app");
  assert.deepEqual([...headers], before);
});
