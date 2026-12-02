import type { SearchedPr } from "@better-review/shared";

import { queryClient, queryKeys } from "./query";

/**
 * Whether the signed-in viewer authored a PR, known before PR detail loads.
 *
 * This only decides which button to show (Approve vs Ready for review). Every write is still
 * verified against live GitHub evidence, so a stale hint can never cause a wrong action.
 */
const STORAGE_KEY = "better-review:pr-authorship";
const MAX_REMEMBERED = 500;

const key = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

function readRemembered(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}

/** Record what PR detail confirmed, so the next visit needs no round trip. */
export function rememberPrAuthorship(url: string, authored: boolean): void {
  try {
    const remembered = readRemembered();
    if (remembered[key(url)] === authored) return;
    delete remembered[key(url)];
    remembered[key(url)] = authored;
    const entries = Object.entries(remembered).slice(-MAX_REMEMBERED);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* A hint only; without storage the detail read still decides. */
  }
}

/** The cached PR list already says who authored each row; fall back to the last confirmed value. */
export function knownPrAuthorship(url: string): boolean | undefined {
  const list = queryClient.getQueryData<{ prs?: readonly SearchedPr[] }>(queryKeys.prs.list);
  const row = list?.prs?.find((pr) => key(pr.url) === key(url));
  if (row) return row.isAuthor;
  const remembered = readRemembered()[key(url)];
  return typeof remembered === "boolean" ? remembered : undefined;
}
