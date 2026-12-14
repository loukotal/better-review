import { Effect, Schema } from "effect";

import { runCommand } from "../command";
import { GhError } from "./errors";
import { parseJsonPreserve, PullRequestSchema, type PullRequest } from "./schemas";

const GH_COMMAND_TIMEOUT_MS = Number(process.env.GH_COMMAND_TIMEOUT_MS ?? 45_000);

let ghCommandRunner: typeof runCommand = runCommand;

/** Test seam: replace the `gh` process runner. Returns a function that restores the original. */
export function setGhCommandRunnerForTests(runner: typeof runCommand): () => void {
  const previous = ghCommandRunner;
  ghCommandRunner = runner;
  return () => {
    ghCommandRunner = previous;
  };
}

export const runGh = (...args: string[]) =>
  Effect.tryPromise({
    try: async () => {
      const { stdout, stderr, exitCode, timedOut } = await ghCommandRunner("gh", args, {
        timeoutMs: GH_COMMAND_TIMEOUT_MS,
      });

      if (timedOut) {
        throw new Error(
          `gh command timed out after ${GH_COMMAND_TIMEOUT_MS}ms: gh ${args.join(" ")}`,
        );
      }

      if (exitCode !== 0) {
        throw new Error(stderr.trim() || stdout.trim() || `gh exited with code ${exitCode}`);
      }

      return stdout;
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });

// REST list endpoints return 30 items per page by default. Request full pages, follow every
// page, and slurp them into one JSON array of pages (`--paginate` alone concatenates arrays).
export const readAllPages = <S extends Schema.ConstraintDecoder<unknown>>(path: string, item: S) =>
  runGh("api", `${path}?per_page=100`, "--paginate", "--slurp").pipe(
    Effect.flatMap((json) =>
      json.trim() ? parseJsonPreserve(Schema.Array(Schema.Array(item)))(json) : Effect.succeed([]),
    ),
    Effect.map((pages): readonly S["Type"][] => pages.flat()),
  );

// Validate it's a PR number or valid PR URL (not an issue URL)
export const validatePrUrl = (url: string): Effect.Effect<void, GhError> => {
  // Pure number is valid (PR number)
  if (/^\d+$/.test(url.trim())) {
    return Effect.void;
  }
  if (/^.+\/pull\/\d+/.test(url)) {
    return Effect.void;
  }
  return Effect.fail(
    new GhError({
      command: "validateUrl",
      cause: "Invalid pull request URL/number. E.g. github.com/john/demo/pull/12582",
    }),
  );
};

// Parse PR URL or get repo info from gh CLI
export const getPrInfo = (urlOrNumber: string) =>
  Effect.gen(function* () {
    yield* validatePrUrl(urlOrNumber);

    // If it's a full URL, parse it
    const urlMatch = urlOrNumber.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
    if (urlMatch) {
      return { owner: urlMatch[1], repo: urlMatch[2], number: urlMatch[3] };
    }

    // Otherwise, use gh to get the repo info from the current directory
    const repoInfo = (yield* runGh(
      "repo",
      "view",
      "--json",
      "owner,name",
      "--jq",
      '.owner.login + "/" + .name',
    )).trim();
    const [owner, repo] = repoInfo.split("/");

    return { owner, repo, number: urlOrNumber };
  });

const PULL_REQUEST_CACHE_MS = 30_000;
const MAX_CACHED_PULL_REQUESTS = 128;
const pullRequestCache = new Map<
  string,
  { fetchedAt: number; pullRequest: Promise<PullRequest> }
>();

const pullRequestKey = (owner: string, repo: string, number: string) =>
  `${owner}/${repo}#${number}`.toLowerCase();

const fetchPullRequest = (owner: string, repo: string, number: string) =>
  Effect.gen(function* () {
    const json = yield* runGh("api", `repos/${owner}/${repo}/pulls/${number}`);
    return yield* parseJsonPreserve(PullRequestSchema)(json);
  });

// Page loads ask for the same PR several times (status, head/base SHAs, refs) within
// seconds. Share one request and reuse it briefly instead of calling GitHub for each field.
export const getCachedPullRequest = (urlOrNumber: string, options: { fresh?: boolean } = {}) =>
  Effect.gen(function* () {
    const { owner, repo, number } = yield* getPrInfo(urlOrNumber);
    const key = pullRequestKey(owner, repo, number);
    const cached = pullRequestCache.get(key);
    const entry =
      !options.fresh && cached && Date.now() - cached.fetchedAt < PULL_REQUEST_CACHE_MS
        ? cached
        : {
            fetchedAt: Date.now(),
            pullRequest: Effect.runPromise(fetchPullRequest(owner, repo, number)),
          };
    pullRequestCache.delete(key);
    pullRequestCache.set(key, entry);
    if (pullRequestCache.size > MAX_CACHED_PULL_REQUESTS)
      pullRequestCache.delete(pullRequestCache.keys().next().value!);
    return yield* Effect.tryPromise({
      try: () => entry.pullRequest,
      catch: (cause) => {
        if (pullRequestCache.get(key) === entry) pullRequestCache.delete(key);
        return cause instanceof Error ? cause : new Error(String(cause));
      },
    });
  });

export const parseJsonUnknown = (json: string): Effect.Effect<unknown, GhError> =>
  Effect.try({
    try: () => JSON.parse(json) as unknown,
    catch: (cause) => new GhError({ command: "parseJson", cause }),
  });
