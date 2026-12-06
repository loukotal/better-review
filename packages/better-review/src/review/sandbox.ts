/**
 * Chooses the review agent's repository sandbox with `BETTER_REVIEW_SANDBOX`:
 *
 * - `microsandbox` (default): a network-less microVM per worktree (`pnpm setup:microsandbox`).
 * - `native`: the OS sandbox (Seatbelt on macOS, bubblewrap on Linux). Nothing to install or
 *   boot, but commands share the host kernel. See `native-sandbox.ts`.
 *
 * Each provider is imported lazily, so a server using `native` never loads the Microsandbox
 * package (and a distribution may leave it out).
 */
import type { PrReviewSession } from "../pr-review-sessions";
import type { SubmissionSandbox } from "./sandbox-types";

export type SandboxProvider = "microsandbox" | "native";

export function sandboxProvider(): SandboxProvider {
  const value = (process.env.BETTER_REVIEW_SANDBOX ?? "microsandbox").trim().toLowerCase();
  if (value === "microsandbox" || value === "native") return value;
  throw new Error(`Unknown BETTER_REVIEW_SANDBOX "${value}" (expected "microsandbox" or "native")`);
}

export async function createReviewSandbox(session: PrReviewSession): Promise<SubmissionSandbox> {
  if (sandboxProvider() === "native") {
    const { createNativeSandbox } = await import("./native-sandbox");
    return createNativeSandbox(session, session.id);
  }
  const { createReviewMicrosandbox } = await import("./microsandbox");
  return createReviewMicrosandbox(session, session.id);
}

/** Startup/shutdown: verifies the sandbox works and removes anything a previous run left. */
export async function cleanupOrphanedSandboxes(options: { check?: boolean } = {}): Promise<void> {
  if (sandboxProvider() === "native") {
    const { checkNativeSandbox, cleanupNativeScratch } = await import("./native-sandbox");
    await cleanupNativeScratch();
    if (options.check) await checkNativeSandbox();
    return;
  }
  const { cleanupOrphanedMicrosandboxes } = await import("./microsandbox");
  await cleanupOrphanedMicrosandboxes();
}

export async function removeSandboxForWorktree(worktreePath: string): Promise<void> {
  // Native sandboxes hold nothing per worktree.
  if (sandboxProvider() !== "microsandbox") return;
  const { removeMicrosandboxForWorktree } = await import("./microsandbox");
  await removeMicrosandboxForWorktree(worktreePath);
}
