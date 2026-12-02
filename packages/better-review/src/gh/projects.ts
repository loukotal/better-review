import { Effect } from "effect";

import type {
  ProjectSummary,
  ProjectBoard,
  ProjectBoardColumn,
  ProjectBoardItem,
  ProjectStatusField,
  ProjectGraphqlRateLimit,
} from "@better-review/shared";

import { GhError } from "./errors";
import { parseJsonUnknown, runGh } from "./transport";

export interface MoveProjectItemParams {
  owner: string;
  number: number;
  itemId: string;
  statusOptionId: string | null;
  projectId?: string;
  statusFieldId?: string;
}

const toCamelCase = (value: string): string => {
  if (!value) return "";
  return value.charAt(0).toLowerCase() + value.slice(1);
};

const normalizeOwner = (owner: string): string => {
  const trimmed = owner.trim();
  return trimmed.length > 0 ? trimmed : "@me";
};

const toProjectSummary = (raw: unknown): ProjectSummary | null => {
  if (!raw || typeof raw !== "object") return null;
  const project = raw as Record<string, unknown>;
  const owner =
    project.owner && typeof project.owner === "object"
      ? (project.owner as Record<string, unknown>)
      : null;

  const id = typeof project.id === "string" ? project.id : null;
  const number = typeof project.number === "number" ? project.number : null;
  const title = typeof project.title === "string" ? project.title : null;
  const url = typeof project.url === "string" ? project.url : null;
  const closed = typeof project.closed === "boolean" ? project.closed : false;
  const ownerLogin = owner && typeof owner.login === "string" ? owner.login : null;
  const ownerType = owner && typeof owner.type === "string" ? owner.type : null;

  if (!id || number === null || !title || !url || !ownerLogin || !ownerType) {
    return null;
  }

  return {
    id,
    number,
    title,
    url,
    closed,
    owner: {
      login: ownerLogin,
      type: ownerType,
    },
  };
};

const toProjectStatusField = (rawFields: unknown[]): ProjectStatusField | null => {
  const normalized = rawFields
    .map((field) => {
      if (!field || typeof field !== "object") return null;
      const f = field as Record<string, unknown>;
      const id = typeof f.id === "string" ? f.id : null;
      const name = typeof f.name === "string" ? f.name : null;
      const optionsRaw = Array.isArray(f.options) ? f.options : null;
      if (!id || !name || !optionsRaw) return null;

      const options = optionsRaw
        .map((opt) => {
          if (!opt || typeof opt !== "object") return null;
          const o = opt as Record<string, unknown>;
          const optionId = typeof o.id === "string" ? o.id : null;
          const optionName = typeof o.name === "string" ? o.name : null;
          if (!optionId || !optionName) return null;
          return { id: optionId, name: optionName };
        })
        .filter((opt): opt is { id: string; name: string } => opt !== null);

      if (options.length === 0) return null;

      return {
        id,
        name,
        key: toCamelCase(name),
        options,
      } satisfies ProjectStatusField;
    })
    .filter((field): field is ProjectStatusField => field !== null);

  if (normalized.length === 0) return null;

  return (
    normalized.find((field) => field.name.toLowerCase() === "status") ??
    normalized.find((field) => field.key === "status") ??
    normalized[0]
  );
};

const findField = (
  rawFields: unknown[],
  matcher: (fieldName: string) => boolean,
): { key: string; name: string } | null => {
  for (const field of rawFields) {
    if (!field || typeof field !== "object") continue;
    const record = field as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : null;
    if (!name) continue;
    if (matcher(name.trim().toLowerCase())) {
      return { key: toCamelCase(name), name };
    }
  }
  return null;
};

const findFieldKey = (
  rawFields: unknown[],
  matcher: (fieldName: string) => boolean,
): string | null => findField(rawFields, matcher)?.key ?? null;

const toStringList = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  if (typeof value === "string" && value.length > 0) {
    return [value];
  }
  return [];
};

const toProjectFieldDisplay = (value: unknown): string | null => {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => toProjectFieldDisplay(entry))
      .filter((entry): entry is string => !!entry);
    return parts.length > 0 ? parts.join(", ") : null;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const titled = typeof record.title === "string" ? record.title.trim() : "";
    if (titled.length > 0) return titled;

    const named = typeof record.name === "string" ? record.name.trim() : "";
    if (named.length > 0) return named;

    const startDate = typeof record.startDate === "string" ? record.startDate.trim() : "";
    if (startDate.length > 0) return startDate;
  }

  return null;
};

const getUnknownErrorMessage = (error: unknown): string => {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};

const isUnsupportedProjectItemQueryError = (errorMessage: string): boolean => {
  const normalized = errorMessage.toLowerCase();
  return (
    normalized.includes("unknown flag: --query") ||
    normalized.includes("`--query` flag is not supported on this github host")
  );
};

const normalizeProjectQueryFieldName = (fieldName: string): string =>
  fieldName.toLowerCase().replace(/[\s_\-"]/g, "");

const isTargetWeekLteNextQuery = (query: string, targetWeekFieldName: string | null): boolean => {
  const trimmed = query.trim();
  if (!trimmed.endsWith(":<=@next")) return false;

  const fieldPart = trimmed.slice(0, -":<=@next".length).replace(/^"|"$/g, "");
  const normalizedFieldPart = normalizeProjectQueryFieldName(fieldPart);

  if (normalizedFieldPart === "targetweek") return true;

  if (targetWeekFieldName) {
    return normalizedFieldPart === normalizeProjectQueryFieldName(targetWeekFieldName);
  }

  return false;
};

const parseIsoDateOnlyUtc = (raw: string): Date | null => {
  const value = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;

  return new Date(Date.UTC(year, month - 1, day));
};

const resolveTargetWeekStartDate = (value: unknown): Date | null => {
  if (!value) return null;

  if (typeof value === "string") {
    const date = parseIsoDateOnlyUtc(value);
    if (date) return date;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const startDate = typeof record.startDate === "string" ? record.startDate : null;
    if (startDate) {
      const parsedStartDate = parseIsoDateOnlyUtc(startDate) ?? new Date(startDate);
      if (!Number.isNaN(parsedStartDate.getTime())) return parsedStartDate;
    }
  }

  return null;
};

const isTargetWeekAtOrBeforeNext = (value: unknown): boolean => {
  const targetDate = resolveTargetWeekStartDate(value);
  if (!targetDate) return false;

  const now = new Date();
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 7, 23, 59, 59, 999),
  );

  return targetDate.getTime() <= cutoff.getTime();
};

const filterProjectItemsByQuery = (
  itemsRaw: unknown[],
  itemQuery: string,
  targetWeekKey: string | null,
  targetWeekFieldName: string | null,
): unknown[] => {
  if (!itemQuery.trim()) return itemsRaw;

  if (!isTargetWeekLteNextQuery(itemQuery, targetWeekFieldName)) {
    return itemsRaw;
  }

  if (!targetWeekKey) {
    return [];
  }

  return itemsRaw.filter((item) => {
    if (!item || typeof item !== "object") return false;
    const record = item as Record<string, unknown>;
    return isTargetWeekAtOrBeforeNext(record[targetWeekKey]);
  });
};

const toProjectBoardItem = (
  raw: unknown,
  statusKey: string | null,
  assigneesKey: string | null,
  targetWeekKey: string | null,
): ProjectBoardItem | null => {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" ? item.id : null;
  if (!id) return null;

  const rawStatus = statusKey ? item[statusKey] : null;
  const status = typeof rawStatus === "string" ? rawStatus : null;

  const assignees = assigneesKey ? toStringList(item[assigneesKey]) : [];

  const targetWeek = targetWeekKey ? toProjectFieldDisplay(item[targetWeekKey]) : null;

  const contentRaw =
    item.content && typeof item.content === "object"
      ? (item.content as Record<string, unknown>)
      : null;

  const content = contentRaw
    ? {
        type: typeof contentRaw.type === "string" ? contentRaw.type : "Unknown",
        title: typeof contentRaw.title === "string" ? contentRaw.title : "Untitled",
        body: typeof contentRaw.body === "string" ? contentRaw.body : null,
        url: typeof contentRaw.url === "string" ? contentRaw.url : null,
        number: typeof contentRaw.number === "number" ? contentRaw.number : null,
        repository: typeof contentRaw.repository === "string" ? contentRaw.repository : null,
      }
    : null;

  return {
    id,
    status,
    targetWeek,
    assignees,
    content,
  };
};

const toProjectGraphqlRateLimit = (raw: unknown): ProjectGraphqlRateLimit | null => {
  if (!raw || typeof raw !== "object") return null;
  const limit =
    typeof (raw as { limit?: unknown }).limit === "number"
      ? (raw as { limit: number }).limit
      : null;
  const remaining =
    typeof (raw as { remaining?: unknown }).remaining === "number"
      ? (raw as { remaining: number }).remaining
      : null;
  const used =
    typeof (raw as { used?: unknown }).used === "number" ? (raw as { used: number }).used : null;
  const reset =
    typeof (raw as { reset?: unknown }).reset === "number"
      ? (raw as { reset: number }).reset
      : null;

  if (limit === null || remaining === null || used === null || reset === null) {
    return null;
  }

  return {
    limit,
    remaining,
    used,
    reset,
    resetAt: new Date(reset * 1000).toISOString(),
  };
};

/** GitHub Projects v2 methods of the GhService. */
export const ghProjectMethods = {
  listProjects: (owner: string) =>
    Effect.gen(function* () {
      const normalizedOwner = normalizeOwner(owner);
      const result = yield* runGh(
        "project",
        "list",
        "--owner",
        normalizedOwner,
        "--limit",
        "100",
        "--format",
        "json",
      );

      const parsed = yield* parseJsonUnknown(result);
      const projectsRaw =
        parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { projects?: unknown[] }).projects)
          ? ((parsed as { projects: unknown[] }).projects ?? [])
          : [];

      return projectsRaw
        .map(toProjectSummary)
        .filter((project): project is ProjectSummary => project !== null)
        .sort((a, b) => {
          if (a.closed !== b.closed) return a.closed ? 1 : -1;
          return a.number - b.number;
        });
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "listProjects", cause })),
      Effect.withSpan("GhService.listProjects", { attributes: { owner } }),
    ),

  getProjectBoard: (owner: string, number: number, itemQuery?: string) =>
    Effect.gen(function* () {
      const normalizedOwner = normalizeOwner(owner);

      const [viewResult, fieldsResult] = yield* Effect.all(
        [
          runGh("project", "view", String(number), "--owner", normalizedOwner, "--format", "json"),
          runGh(
            "project",
            "field-list",
            String(number),
            "--owner",
            normalizedOwner,
            "--limit",
            "100",
            "--format",
            "json",
          ),
        ],
        { concurrency: "unbounded" },
      );

      const parsedView = yield* parseJsonUnknown(viewResult);
      const parsedFields = yield* parseJsonUnknown(fieldsResult);

      const project = toProjectSummary(parsedView);
      if (!project) {
        return yield* Effect.fail(
          new GhError({ command: "getProjectBoard", cause: "Could not parse project metadata" }),
        );
      }

      const fields =
        parsedFields &&
        typeof parsedFields === "object" &&
        Array.isArray((parsedFields as { fields?: unknown[] }).fields)
          ? ((parsedFields as { fields: unknown[] }).fields ?? [])
          : [];

      const targetWeekField = findField(fields, (fieldName) => {
        const normalized = fieldName.replace(/\s+/g, "-");
        return normalized === "target-week" || normalized === "targetweek";
      });

      let resolvedItemQuery = itemQuery?.trim() || "";
      if (resolvedItemQuery === "target-week:<=@next" && targetWeekField) {
        const needsQuotes = /[^a-z0-9-]/i.test(targetWeekField.name);
        const queryFieldName = needsQuotes ? `"${targetWeekField.name}"` : targetWeekField.name;
        resolvedItemQuery = `${queryFieldName}:<=@next`;
      }

      const baseItemListArgs = [
        "project",
        "item-list",
        String(number),
        "--owner",
        normalizedOwner,
        "--limit",
        "200",
        "--format",
        "json",
      ];

      const itemListArgs =
        resolvedItemQuery.length > 0
          ? [...baseItemListArgs, "--query", resolvedItemQuery]
          : [...baseItemListArgs];

      let usedClientSideQueryFallback = false;
      const itemsResult = yield* runGh(...itemListArgs).pipe(
        Effect.catch((error: unknown) => {
          if (resolvedItemQuery.length === 0) {
            return Effect.fail(error);
          }

          const errorMessage = getUnknownErrorMessage(error);
          if (!isUnsupportedProjectItemQueryError(errorMessage)) {
            return Effect.fail(error);
          }

          usedClientSideQueryFallback = true;
          return runGh(...baseItemListArgs);
        }),
      );
      const parsedItems = yield* parseJsonUnknown(itemsResult);

      const statusField = toProjectStatusField(fields);
      const statusKey = statusField?.key ?? null;
      const assigneesKey = findFieldKey(
        fields,
        (fieldName) => fieldName === "assignees" || fieldName === "assignee",
      );
      const targetWeekKey =
        targetWeekField?.key ??
        findFieldKey(fields, (fieldName) => {
          const normalized = fieldName.replace(/\s+/g, "-");
          return normalized === "target-week" || normalized === "targetweek";
        });

      let itemsRaw =
        parsedItems &&
        typeof parsedItems === "object" &&
        Array.isArray((parsedItems as { items?: unknown[] }).items)
          ? ((parsedItems as { items: unknown[] }).items ?? [])
          : [];

      if (resolvedItemQuery.length > 0) {
        itemsRaw = filterProjectItemsByQuery(
          itemsRaw,
          resolvedItemQuery,
          targetWeekKey,
          targetWeekField?.name ?? null,
        );
      }

      const boardItems = itemsRaw
        .map((item) => toProjectBoardItem(item, statusKey, assigneesKey, targetWeekKey))
        .filter((item): item is ProjectBoardItem => item !== null);

      const columns: ProjectBoardColumn[] = [];

      if (statusField) {
        for (const option of statusField.options) {
          columns.push({
            id: option.id,
            name: option.name,
            items: boardItems.filter((item) => item.status === option.name),
          });
        }

        const uncategorized = boardItems.filter(
          (item) =>
            !item.status || !statusField.options.some((option) => option.name === item.status),
        );

        if (uncategorized.length > 0) {
          columns.push({
            id: null,
            name: "No status",
            items: uncategorized,
          });
        }
      } else {
        columns.push({
          id: null,
          name: "Items",
          items: boardItems,
        });
      }

      const totalCount =
        resolvedItemQuery.length > 0 || usedClientSideQueryFallback
          ? boardItems.length
          : parsedItems &&
              typeof parsedItems === "object" &&
              typeof (parsedItems as { totalCount?: unknown }).totalCount === "number"
            ? ((parsedItems as { totalCount: number }).totalCount ?? boardItems.length)
            : boardItems.length;

      return {
        project,
        statusField,
        columns,
        totalCount,
      } satisfies ProjectBoard;
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getProjectBoard", cause })),
      Effect.withSpan("GhService.getProjectBoard", {
        attributes: {
          owner,
          projectNumber: number,
          itemQuery: itemQuery?.trim() || "",
        },
      }),
    ),

  moveProjectItem: (params: MoveProjectItemParams) =>
    Effect.gen(function* () {
      const normalizedOwner = normalizeOwner(params.owner);

      let projectId = params.projectId ?? null;
      let statusFieldId = params.statusFieldId ?? null;

      if (!projectId || !statusFieldId) {
        const [viewResult, fieldsResult] = yield* Effect.all(
          [
            runGh(
              "project",
              "view",
              String(params.number),
              "--owner",
              normalizedOwner,
              "--format",
              "json",
            ),
            runGh(
              "project",
              "field-list",
              String(params.number),
              "--owner",
              normalizedOwner,
              "--limit",
              "100",
              "--format",
              "json",
            ),
          ],
          { concurrency: "unbounded" },
        );

        const parsedView = yield* parseJsonUnknown(viewResult);
        const parsedFields = yield* parseJsonUnknown(fieldsResult);

        const project = toProjectSummary(parsedView);
        if (!project) {
          return yield* Effect.fail(
            new GhError({ command: "moveProjectItem", cause: "Could not parse project metadata" }),
          );
        }

        const fields =
          parsedFields &&
          typeof parsedFields === "object" &&
          Array.isArray((parsedFields as { fields?: unknown[] }).fields)
            ? ((parsedFields as { fields: unknown[] }).fields ?? [])
            : [];

        const statusField = toProjectStatusField(fields);
        if (!statusField) {
          return yield* Effect.fail(
            new GhError({
              command: "moveProjectItem",
              cause: "No single-select Status field found",
            }),
          );
        }

        projectId = project.id;
        statusFieldId = statusField.id;
      }

      if (!projectId || !statusFieldId) {
        return yield* Effect.fail(
          new GhError({ command: "moveProjectItem", cause: "Missing projectId or statusFieldId" }),
        );
      }

      const args = [
        "project",
        "item-edit",
        "--id",
        params.itemId,
        "--field-id",
        statusFieldId,
        "--project-id",
        projectId,
      ];

      if (params.statusOptionId) {
        args.push("--single-select-option-id", params.statusOptionId);
      } else {
        args.push("--clear");
      }

      yield* runGh(...args);
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "moveProjectItem", cause })),
      Effect.withSpan("GhService.moveProjectItem", {
        attributes: {
          owner: params.owner,
          projectNumber: params.number,
          itemId: params.itemId,
          statusOptionId: params.statusOptionId ?? "clear",
        },
      }),
    ),

  getProjectGraphqlRateLimit: () =>
    Effect.gen(function* () {
      const result = yield* runGh("api", "rate_limit", "--jq", ".resources.graphql");
      const parsed = yield* parseJsonUnknown(result);
      const rateLimit = toProjectGraphqlRateLimit(parsed);

      if (!rateLimit) {
        return yield* Effect.fail(
          new GhError({
            command: "getProjectGraphqlRateLimit",
            cause: "Could not parse GraphQL rate limit",
          }),
        );
      }

      return rateLimit;
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getProjectGraphqlRateLimit", cause })),
      Effect.withSpan("GhService.getProjectGraphqlRateLimit"),
    ),
};
