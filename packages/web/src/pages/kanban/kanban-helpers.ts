export type KanbanCardStyle = "readable" | "compact" | "split";

export interface QueuedMove {
  owner: string;
  number: number;
  itemId: string;
  statusOptionId: string | null;
  projectId?: string;
  statusFieldId?: string;
}

export const getTypeBadgeVariant = (
  type: string | null | undefined,
): "accent" | "warning" | "neutral" => {
  const normalized = (type ?? "").toLowerCase();
  if (normalized.includes("pullrequest")) return "accent";
  if (normalized.includes("draft")) return "warning";
  return "neutral";
};

export const isDoneStatus = (status: string | null): boolean => {
  const normalized = (status ?? "").toLowerCase();
  return ["done", "closed", "complete", "completed", "merged", "shipped"].some((keyword) =>
    normalized.includes(keyword),
  );
};

export const statusIconClass = (status: string | null): string => {
  const normalized = (status ?? "").toLowerCase();
  if (isDoneStatus(status)) return "text-success";
  if (["blocked", "stuck"].some((keyword) => normalized.includes(keyword))) return "text-warning";
  if (["progress", "review", "qa"].some((keyword) => normalized.includes(keyword))) {
    return "text-accent";
  }
  return "text-text-faint";
};

export const getStatusBadgeVariant = (
  status: string | null,
): "neutral" | "success" | "warning" | "accent" => {
  const normalized = (status ?? "").toLowerCase();
  if (isDoneStatus(status)) return "success";
  if (["blocked", "stuck"].some((keyword) => normalized.includes(keyword))) return "warning";
  if (["progress", "review", "qa"].some((keyword) => normalized.includes(keyword))) return "accent";
  return "neutral";
};

export const parseRepositoryContext = (
  repository: string | null | undefined,
): { owner: string; repo: string } | null => {
  if (!repository) return null;
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) return null;
  return { owner, repo };
};

export const isRateLimitError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return /rate limit/i.test(message) || /API rate limit already exceeded/i.test(message);
};

export const formatResetAt = (resetAt: string | null | undefined): string | null => {
  if (!resetAt) return null;
  const date = new Date(resetAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

export const formatTargetWeekBadgeText = (targetWeek: string): string => {
  const trimmed = targetWeek.trim();
  const withoutPrefix = trimmed.replace(/^target\s*week\s*:?\s*/i, "").trim();
  if (withoutPrefix.length > 0 && withoutPrefix.length < trimmed.length) {
    return `TW ${withoutPrefix}`;
  }
  return `TW ${trimmed}`;
};
