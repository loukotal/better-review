/** Subtracts N Mon-Fri business days in UTC, preserving time-of-day. */
export function subtractBusinessDays(from: Date, businessDays: number): Date {
  const result = new Date(from.getTime());
  let remaining = Math.max(0, Math.floor(businessDays));
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() - 1);
    const day = result.getUTCDay();
    if (day !== 0 && day !== 6) {
      remaining -= 1;
    }
  }
  return result;
}

export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
