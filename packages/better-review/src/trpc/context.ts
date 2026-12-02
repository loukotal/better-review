import type { AppServices } from "../runtime";

// Re-export the shared runtime for use in tRPC procedures
export { runtime } from "../runtime";

// Type representing all services provided by the runtime
export type RuntimeContext = AppServices;

// Procedures read services from the runtime, not from the tRPC context.
export type TRPCContext = Record<string, never>;

// Create context is called for each request
export async function createContext(): Promise<TRPCContext> {
  return {};
}
