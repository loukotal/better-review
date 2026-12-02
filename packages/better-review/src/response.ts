// =============================================================================
// HTTP Response Helpers
// =============================================================================

/**
 * Extract a human-readable error message from various error types
 */
export const getErrorMessage = (error: unknown): string => {
  let current = error;

  // Unwrap Effect FiberFailure/Cause wrappers before reading Error.message.
  while (current && typeof current === "object") {
    const obj = current as Record<PropertyKey, unknown>;
    const fiberCauseSymbol = Object.getOwnPropertySymbols(current).find(
      (symbol) => symbol.description === "effect/Runtime/FiberFailure/Cause",
    );

    if (fiberCauseSymbol) {
      current = obj[fiberCauseSymbol];
      continue;
    }

    if (obj._tag === "Fail" && obj.error) {
      current = obj.error;
      continue;
    }
    if (obj._tag === "Die" && obj.defect) {
      current = obj.defect;
      continue;
    }

    break;
  }

  // Unwrap nested .cause (GhError, etc)
  while (current && typeof current === "object" && "cause" in current) {
    const cause = (current as { cause: unknown }).cause;
    if (typeof cause === "string") return cause;
    current = cause;
  }

  // Check stderr first (shell errors)
  if (current && typeof current === "object" && "stderr" in current) {
    const stderr = String((current as { stderr: unknown }).stderr || "").trim();
    if (stderr.includes("HTTP 404")) return "PR not found";
    if (stderr) return stderr;
  }

  // For Error objects, use message
  if (current instanceof Error) return current.message;

  return String(current);
};
