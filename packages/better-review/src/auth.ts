import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

// API authentication. This module has no import-time side effects: the server entry reads the
// environment and the dev token file, then builds `requireApiAuth` from the result.

export const apiTokenCookieName = "better_review_api_token";

export function readDevTokenFile(devTokenFile: string): string | null {
  if (!existsSync(devTokenFile)) return null;
  const token = readFileSync(devTokenFile, "utf8").trim();
  return token.length > 0 ? token : null;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);
  if (aBuffer.length !== bBuffer.length) return false;
  return timingSafeEqual(aBuffer, bBuffer);
}

export function getRequestToken(req: Request): string | null {
  const authorization = req.headers.get("authorization");
  if (authorization?.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim();
  }

  const connectionParamsToken = getConnectionParamsToken(req);
  if (connectionParamsToken) return connectionParamsToken;

  return getCookie(req, apiTokenCookieName);
}

export function getConnectionParamsToken(req: Request): string | null {
  const rawParams = new URL(req.url).searchParams.get("connectionParams");
  if (!rawParams) return null;

  try {
    const params = JSON.parse(rawParams) as { authorization?: unknown };
    const value = typeof params.authorization === "string" ? params.authorization : "";
    return value.startsWith("Bearer ") ? value.slice("Bearer ".length).trim() : null;
  } catch {
    return null;
  }
}

export function getCookie(req: Request, name: string): string | null {
  const cookie = req.headers.get("cookie");
  if (!cookie) return null;

  for (const part of cookie.split(";")) {
    const [rawKey, ...rawValue] = part.trim().split("=");
    if (rawKey !== name) continue;
    const value = rawValue.join("=");
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  return null;
}

export function isPublicApiRequest(req: Request): boolean {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return true;
  if (url.pathname === "/api/sessions/healthcheck") return true;
  if (req.method === "GET" && url.pathname.startsWith("/api/github-asset/")) return true;
  return false;
}

export type RequireApiAuth = (req: Request) => Response | null;

export function createRequireApiAuth({
  apiToken,
  apiAuthDisabled,
}: {
  apiToken: string | null;
  apiAuthDisabled: boolean;
}): RequireApiAuth {
  return function requireApiAuth(req: Request): Response | null {
    if (apiAuthDisabled || !apiToken || isPublicApiRequest(req)) return null;

    const requestToken = getRequestToken(req);
    if (!requestToken || !constantTimeEqual(requestToken, apiToken)) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    return null;
  };
}
