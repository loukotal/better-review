import { createHash } from "node:crypto";

import type { GithubOutboxError } from "@better-review/shared";

export type Json = Record<string, unknown>;
export const object = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
export const text = (v: unknown): v is string => typeof v === "string";
export const error = (
  code: GithubOutboxError["code"],
  message: string,
  retryable = false,
): GithubOutboxError => ({ code, message, retryable });
export class Failure {
  constructor(
    readonly error: GithubOutboxError,
    readonly uncertain = false,
    readonly status?: number,
  ) {}
}
export const invalid = () =>
  new Failure(error("invalid", "GitHub returned invalid or incomplete evidence."));
export const markerPattern =
  /<!-- better-review:op:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} -->/gi;
export const marker = (id: string) => `<!-- better-review:op:${id} -->`;
// Only strip the adapter-owned suffix and its separator, never arbitrary user whitespace.
export function clean(body: string): string {
  return body.replace(
    /(?:\n\n)?<!-- better-review:op:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} -->$/i,
    "",
  );
}
export function wire(body: string, id: string): string {
  return body ? `${body}\n\n${marker(id)}` : marker(id);
}
export const hash = (body: string) => createHash("sha256").update(body).digest("hex");
