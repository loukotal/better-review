export const REVIEW_ORDER_STORE_KEY = "better-review:review-orders:v1";
const MAX_PRS = 200;
type OrderStorage = Pick<Storage, "getItem" | "setItem">;
type Stored = { version: 1; orders: [prUrl: string, files: string[]][] };

function read(storage: OrderStorage): Stored["orders"] {
  try {
    const value: unknown = JSON.parse(storage.getItem(REVIEW_ORDER_STORE_KEY) ?? "null");
    if (
      value &&
      typeof value === "object" &&
      "version" in value &&
      value.version === 1 &&
      "orders" in value &&
      Array.isArray(value.orders)
    )
      return value.orders.filter(
        (entry: unknown): entry is [string, string[]] =>
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          Array.isArray(entry[1]) &&
          entry[1].every((file: unknown) => typeof file === "string"),
      );
  } catch {}
  return [];
}

/** Displayed file order per PR. Outlives the 24-hour query cache, like order consumption does. */
export function loadStoredReviewOrder(prUrl: string, storage?: OrderStorage): string[] | null {
  try {
    return read(storage ?? localStorage).find(([url]) => url === prUrl)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function saveStoredReviewOrder(prUrl: string, files: string[], storage?: OrderStorage) {
  try {
    const target = storage ?? localStorage;
    const orders = read(target).filter(([url]) => url !== prUrl);
    orders.push([prUrl, files]);
    target.setItem(
      REVIEW_ORDER_STORE_KEY,
      JSON.stringify({ version: 1, orders: orders.slice(-MAX_PRS) } satisfies Stored),
    );
  } catch {}
}
