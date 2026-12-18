import { normalizeBaseUrl, readDevApiToken } from "./api";

export interface CliOptions {
  file?: string;
  title?: string;
  origin: string;
  cwd?: string;
  repoRoot?: string;
  label?: string;
  scope?: string;
  base?: string;
  apiUrl: string;
  webUrl: string;
  apiToken?: string;
  openBrowser: boolean;
  printUrlOnly: boolean;
  adversarial: boolean;
  rerun: boolean;
  wait: boolean;
  simplifiedEnglish: boolean;
  timeoutMs: number;
  pollMs: number;
}

export function printUsage(): void {
  console.log(`better-review

Usage:
  better-review plan [options]
  better-review last [options]
  better-review review [options]
  better-review pr-review <pr-url> [options]
  better-review open-session <session-id> [options]

Options:
  --file <path>          Read input from a file instead of stdin
  --title <text>         Override the session title
  --origin <name>        Set session origin (default: manual)
  --cwd <path>           Override cwd metadata
  --repo-root <path>     Override repo root metadata
  --label <text>         Label for diff payloads
  --scope <scope>        all (default), uncommitted, unstaged, staged, last-commit, branch
  --base <ref>           Override branch base (default: develop, main, or master)
  --api-url <url>        API base URL (default: http://127.0.0.1:3001)
  --web-url <url>        Web base URL (default: http://127.0.0.1:3000)
  --api-token <token>    API token (default: BETTER_REVIEW_API_TOKEN)
  --open                 Open the browser after creating the session
  --no-open              Do not open the browser
  --print-url            Print the review URL and exit immediately
  --adversarial          Run adversarial review (for pr-review)
  --rerun                Start a fresh review session instead of reusing (for pr-review)
  --wait                 Wait for pr-review completion and print JSON result
  --ste100               Use ASD-STE100 Simplified Technical English (for pr-review)
  --timeout-ms <ms>      Wait timeout (default: 3600000)
  --poll-ms <ms>         Poll interval (default: 1000)
  --help                 Show this help

Examples:
  better-review plan < AGENT_REVIEW_PLAN.md
  better-review last --file message.md
  better-review review
  better-review review --scope staged
  better-review review --scope all --base origin/develop
  better-review open-session 1234-5678 --web-url http://127.0.0.1:3001`);
}

export function parseArgs(argv: string[]): {
  command: string | null;
  positionals: string[];
  options: CliOptions;
} {
  const options: CliOptions = {
    origin: "manual",
    apiUrl: normalizeBaseUrl(process.env.BETTER_REVIEW_API_URL ?? "http://127.0.0.1:3001"),
    webUrl: normalizeBaseUrl(
      process.env.BETTER_REVIEW_WEB_URL ?? `http://127.0.0.1:${process.env.WEB_PORT ?? "3000"}`,
    ),
    apiToken: process.env.BETTER_REVIEW_API_TOKEN ?? readDevApiToken(),
    openBrowser: true,
    printUrlOnly: false,
    adversarial: false,
    rerun: false,
    wait: false,
    simplifiedEnglish: false,
    timeoutMs: 60 * 60 * 1000,
    pollMs: 1000,
  };

  if (argv.length === 0) {
    return { command: null, positionals: [], options };
  }

  const command = argv[0] ?? null;
  const rest = argv.slice(1);
  const positionals: string[] = [];

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    const next = rest[i + 1];
    if (!arg) continue;

    switch (arg) {
      case "--file":
        options.file = next;
        i += 1;
        break;
      case "--title":
        options.title = next;
        i += 1;
        break;
      case "--origin":
        options.origin = next ?? options.origin;
        i += 1;
        break;
      case "--cwd":
        options.cwd = next;
        i += 1;
        break;
      case "--repo-root":
        options.repoRoot = next;
        i += 1;
        break;
      case "--label":
        options.label = next;
        i += 1;
        break;
      case "--scope":
        if (
          !next ||
          !["all", "uncommitted", "unstaged", "staged", "last-commit", "branch"].includes(next)
        ) {
          throw new Error(
            "Invalid review scope. Use all, uncommitted, unstaged, staged, last-commit, or branch.",
          );
        }
        options.scope = next;
        i += 1;
        break;
      case "--base":
        if (!next || next.startsWith("--")) throw new Error("Missing review base ref");
        options.base = next;
        i += 1;
        break;
      case "--api-url":
        options.apiUrl = normalizeBaseUrl(next ?? options.apiUrl);
        i += 1;
        break;
      case "--web-url":
        options.webUrl = normalizeBaseUrl(next ?? options.webUrl);
        i += 1;
        break;
      case "--api-token":
        options.apiToken = next;
        i += 1;
        break;
      case "--open":
        options.openBrowser = true;
        break;
      case "--no-open":
        options.openBrowser = false;
        break;
      case "--print-url":
        options.printUrlOnly = true;
        break;
      case "--adversarial":
        options.adversarial = true;
        break;
      case "--rerun":
        options.rerun = true;
        break;
      case "--wait":
        options.wait = true;
        break;
      case "--ste100":
        options.simplifiedEnglish = true;
        break;
      case "--timeout-ms":
        options.timeoutMs = Number.parseInt(next ?? "", 10);
        i += 1;
        break;
      case "--poll-ms":
        options.pollMs = Number.parseInt(next ?? "", 10);
        i += 1;
        break;
      case "--help":
        printUsage();
        process.exit(0);
        break;
      default:
        positionals.push(arg);
        break;
    }
  }

  return { command, positionals, options };
}
