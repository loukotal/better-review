import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  AutomaticReviewStatus,
  ReviewSession,
  ReviewSessionResult,
  ReviewSnapshot,
} from "@better-review/shared";

import { sleep } from "./io";

export function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export async function ensureApiAvailable(apiUrl: string): Promise<void> {
  const response = await fetch(`${apiUrl}/api/sessions/healthcheck`, {
    method: "GET",
  }).catch(() => null);

  if (response?.ok || response?.status === 404) {
    return;
  }

  throw new Error(
    `Could not reach better-review API at ${apiUrl}. Start the app with 'pnpm start', or pass --api-url.`,
  );
}

export async function createSession(
  apiUrl: string,
  apiToken: string | undefined,
  input: Omit<ReviewSession, "id" | "createdAt" | "status">,
): Promise<ReviewSession> {
  const response = await fetch(`${apiUrl}/api/sessions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getApiAuthHeaders(apiToken),
    },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    throw new Error(`Failed to create session: ${await response.text()}`);
  }

  return (await response.json()) as ReviewSession;
}

export async function getResult(
  apiUrl: string,
  apiToken: string | undefined,
  sessionId: string,
): Promise<ReviewSessionResult | null> {
  const response = await fetch(`${apiUrl}/api/sessions/${encodeURIComponent(sessionId)}/result`, {
    headers: {
      Connection: "close",
      ...getApiAuthHeaders(apiToken),
    },
  });
  if (response.status === 204 || response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch result: ${await response.text()}`);
  }
  return (await response.json()) as ReviewSessionResult;
}

export function getApiAuthHeaders(apiToken: string | undefined): Record<string, string> {
  const token = apiToken?.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function readDevApiToken(): string | undefined {
  const tokenFile = resolve(
    // The token file lives at the repository root, one level above this cli/ directory.
    fileURLToPath(new URL("..", import.meta.url)),
    ".better-review-api-token",
  );
  if (!existsSync(tokenFile)) return undefined;
  const token = readFileSync(tokenFile, "utf8").trim();
  return token.length > 0 ? token : undefined;
}

export function buildSessionUrl(webUrl: string, sessionId: string): string {
  return `${normalizeBaseUrl(webUrl)}/agent-review/${encodeURIComponent(sessionId)}`;
}

export function buildPrReviewUrl(webUrl: string, prUrl: string, sessionId?: string): string {
  const params = new URLSearchParams({ prUrl, tab: "changes" });
  if (sessionId) params.set("sessionId", sessionId);
  return `${normalizeBaseUrl(webUrl)}/review?${params.toString()}`;
}

export async function startPrReview(
  apiUrl: string,
  apiToken: string | undefined,
  input: {
    prUrl: string;
    adversarial?: boolean;
    rerun?: boolean;
    simplifiedEnglish?: boolean;
  },
): Promise<AutomaticReviewStatus> {
  const response = await fetch(`${apiUrl}/api/trpc/prReview.startAutomatic`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getApiAuthHeaders(apiToken),
    },
    body: JSON.stringify({ json: input }),
  });

  if (!response.ok) {
    throw new Error(`Failed to start PR review: ${await response.text()}`);
  }

  const payload = (await response.json()) as {
    result?: { data?: { json?: AutomaticReviewStatus } };
  };
  const status = payload.result?.data?.json;
  if (!status) {
    throw new Error("Unexpected response from prReview.startAutomatic");
  }
  return status;
}

export async function getPrReviewSnapshot(
  apiUrl: string,
  apiToken: string | undefined,
  sessionId: string,
): Promise<ReviewSnapshot> {
  const response = await fetch(`${apiUrl}/api/review/sessions/${encodeURIComponent(sessionId)}`, {
    headers: {
      Connection: "close",
      ...getApiAuthHeaders(apiToken),
    },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch PR review snapshot: ${await response.text()}`);
  }
  return (await response.json()) as ReviewSnapshot;
}

export async function waitForPrReview(
  apiUrl: string,
  apiToken: string | undefined,
  sessionId: string,
  timeoutMs: number,
  pollMs: number,
): Promise<ReviewSnapshot> {
  const startedAt = Date.now();
  while (Date.now() - startedAt <= timeoutMs) {
    const snapshot = await getPrReviewSnapshot(apiUrl, apiToken, sessionId);
    if (!snapshot.running && snapshot.messages.some((message) => message.role === "assistant")) {
      return snapshot;
    }
    await sleep(pollMs);
  }
  throw new Error(`Timed out waiting for PR review after ${timeoutMs}ms`);
}

export async function waitForResult(
  apiUrl: string,
  apiToken: string | undefined,
  sessionId: string,
  timeoutMs: number,
  pollMs: number,
): Promise<ReviewSessionResult> {
  const startedAt = Date.now();

  while (Date.now() - startedAt <= timeoutMs) {
    const result = await getResult(apiUrl, apiToken, sessionId);
    if (result) return result;
    await sleep(pollMs);
  }

  throw new Error(`Timed out waiting for review result after ${timeoutMs}ms`);
}
