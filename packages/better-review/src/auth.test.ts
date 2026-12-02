import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  apiTokenCookieName,
  constantTimeEqual,
  createRequireApiAuth,
  getConnectionParamsToken,
  getCookie,
  getRequestToken,
  isPublicApiRequest,
  readDevTokenFile,
} from "./auth";

// Characterization tests: these pin the current behaviour of the API auth policy.

const origin = "http://127.0.0.1:3001";
const request = (pathname: string, init: RequestInit = {}) =>
  new Request(`${origin}${pathname}`, init);
const connectionParams = (value: unknown) =>
  `connectionParams=${encodeURIComponent(JSON.stringify(value))}`;

test("public API policy: OPTIONS, the healthcheck and GET github-asset are public", () => {
  assert.equal(isPublicApiRequest(request("/api/trpc", { method: "OPTIONS" })), true);
  assert.equal(isPublicApiRequest(request("/api/anything", { method: "OPTIONS" })), true);
  assert.equal(isPublicApiRequest(request("/api/sessions/healthcheck")), true);
  // The healthcheck is public for every method, not only GET.
  assert.equal(isPublicApiRequest(request("/api/sessions/healthcheck", { method: "POST" })), true);
  assert.equal(isPublicApiRequest(request("/api/github-asset/abc")), true);
  // Prefix match: anything under /api/github-asset/ is public for GET.
  assert.equal(isPublicApiRequest(request("/api/github-asset/")), true);
  assert.equal(isPublicApiRequest(request("/api/github-asset/a/b?x=1")), true);
});

test("public API policy: everything else requires auth", () => {
  assert.equal(isPublicApiRequest(request("/api/github-asset/abc", { method: "POST" })), false);
  assert.equal(isPublicApiRequest(request("/api/github-asset")), false);
  assert.equal(isPublicApiRequest(request("/api/sessions/healthcheck/")), false);
  assert.equal(isPublicApiRequest(request("/api/sessions")), false);
  assert.equal(isPublicApiRequest(request("/api/trpc")), false);
  assert.equal(isPublicApiRequest(request("/api/review/stream")), false);
  assert.equal(isPublicApiRequest(request("/")), false);
});

test("getCookie finds a named cookie, URL-decodes it and keeps '=' in values", () => {
  const withCookie = (cookie: string) => request("/api/trpc", { headers: { cookie } });
  assert.equal(getCookie(request("/api/trpc"), "a"), null);
  assert.equal(getCookie(withCookie("a=1; b=2"), "b"), "2");
  assert.equal(getCookie(withCookie("a=1;b=2"), "b"), "2");
  assert.equal(getCookie(withCookie("a=x%20y"), "a"), "x y");
  assert.equal(getCookie(withCookie("a=b=c=="), "a"), "b=c==");
  // Malformed percent-encoding falls back to the raw value.
  assert.equal(getCookie(withCookie("a=%E0%A4%A"), "a"), "%E0%A4%A");
  // A cookie without '=' has an empty value.
  assert.equal(getCookie(withCookie("a"), "a"), "");
  assert.equal(getCookie(withCookie("aa=1"), "a"), null);
  // The first matching cookie wins.
  assert.equal(getCookie(withCookie("a=1; a=2"), "a"), "1");
});

test("getConnectionParamsToken reads a Bearer authorization from the connectionParams query", () => {
  assert.equal(getConnectionParamsToken(request("/api/trpc")), null);
  assert.equal(
    getConnectionParamsToken(
      request(`/api/trpc?${connectionParams({ authorization: "Bearer  tok " })}`),
    ),
    "tok",
  );
  assert.equal(
    getConnectionParamsToken(request(`/api/trpc?${connectionParams({ authorization: "tok" })}`)),
    null,
  );
  assert.equal(
    getConnectionParamsToken(request(`/api/trpc?${connectionParams({ authorization: 1 })}`)),
    null,
  );
  assert.equal(getConnectionParamsToken(request("/api/trpc?connectionParams=not-json")), null);
  // "Bearer " with nothing after it yields an empty string, which callers treat as no token.
  assert.equal(
    getConnectionParamsToken(
      request(`/api/trpc?${connectionParams({ authorization: "Bearer " })}`),
    ),
    "",
  );
});

test("getRequestToken prefers the Authorization header, then connectionParams, then the cookie", () => {
  const cookie = `${apiTokenCookieName}=from-cookie`;
  const query = connectionParams({ authorization: "Bearer from-params" });

  assert.equal(
    getRequestToken(
      request(`/api/trpc?${query}`, {
        headers: { authorization: "Bearer from-header", cookie },
      }),
    ),
    "from-header",
  );
  assert.equal(
    getRequestToken(
      request(`/api/trpc?${query}`, { headers: { authorization: "Basic abc", cookie } }),
    ),
    "from-params",
  );
  assert.equal(getRequestToken(request("/api/trpc", { headers: { cookie } })), "from-cookie");
  assert.equal(getRequestToken(request("/api/trpc")), null);
  // The header scheme is case-sensitive.
  assert.equal(
    getRequestToken(request("/api/trpc", { headers: { authorization: "bearer x" } })),
    null,
  );
  // Headers strip trailing whitespace, so "Bearer " arrives as "Bearer" and falls through.
  assert.equal(
    getRequestToken(request("/api/trpc", { headers: { authorization: "Bearer ", cookie } })),
    "from-cookie",
  );
  // Extra whitespace between the scheme and the token is trimmed.
  assert.equal(
    getRequestToken(request("/api/trpc", { headers: { authorization: "Bearer  x" } })),
    "x",
  );
  assert.equal(apiTokenCookieName, "better_review_api_token");
});

test("constantTimeEqual compares strings exactly", () => {
  assert.equal(constantTimeEqual("secret", "secret"), true);
  assert.equal(constantTimeEqual("secret", "secreT"), false);
  assert.equal(constantTimeEqual("secret", "secret2"), false);
  assert.equal(constantTimeEqual("", ""), true);
});

test("requireApiAuth accepts the configured token from any source and rejects others", async () => {
  const requireApiAuth = createRequireApiAuth({ apiToken: "secret", apiAuthDisabled: false });

  assert.equal(
    requireApiAuth(request("/api/trpc", { headers: { authorization: "Bearer secret" } })),
    null,
  );
  assert.equal(
    requireApiAuth(request(`/api/trpc?${connectionParams({ authorization: "Bearer secret" })}`)),
    null,
  );
  assert.equal(
    requireApiAuth(request("/api/trpc", { headers: { cookie: `${apiTokenCookieName}=secret` } })),
    null,
  );
  assert.equal(requireApiAuth(request("/api/sessions/healthcheck")), null);
  assert.equal(requireApiAuth(request("/api/trpc", { method: "OPTIONS" })), null);

  for (const denied of [
    request("/api/trpc"),
    request("/api/trpc", { headers: { authorization: "Bearer wrong" } }),
    request("/api/trpc", { headers: { authorization: "Bearer " } }),
    // A wrong header token is not rescued by a correct cookie.
    request("/api/trpc", {
      headers: { authorization: "Bearer wrong", cookie: `${apiTokenCookieName}=secret` },
    }),
    request("/api/github-asset/abc", { method: "POST" }),
  ]) {
    const response = requireApiAuth(denied);
    assert.ok(response);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Unauthorized" });
  }
});

test("requireApiAuth is a no-op when auth is disabled or no token is configured", () => {
  const disabled = createRequireApiAuth({ apiToken: "secret", apiAuthDisabled: true });
  assert.equal(disabled(request("/api/trpc")), null);

  const noToken = createRequireApiAuth({ apiToken: null, apiAuthDisabled: false });
  assert.equal(noToken(request("/api/trpc")), null);
});

test("readDevTokenFile returns the trimmed token, or null when missing or blank", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "better-review-auth-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, ".better-review-api-token");

  assert.equal(readDevTokenFile(file), null);
  await writeFile(file, "  token-value \n");
  assert.equal(readDevTokenFile(file), "token-value");
  await writeFile(file, " \n");
  assert.equal(readDevTokenFile(file), null);
});
