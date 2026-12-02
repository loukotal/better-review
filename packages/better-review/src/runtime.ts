// =============================================================================
// Shared Runtime - Single source of truth for all Effect services
// =============================================================================

import { Layer, ManagedRuntime } from "effect";

import { ReviewSessionServiceLive } from "./agent-sessions";
import { GhServiceLive } from "./gh/gh";
import { PrCheckoutServiceLive } from "./pr-checkout";
import { PrReviewSessionServiceLive } from "./pr-review-sessions";
import { PrContextServiceLive, PrListCacheServiceLive } from "./state";

export const appLayers = Layer.mergeAll(
  GhServiceLive,
  PrContextServiceLive,
  PrListCacheServiceLive,
  ReviewSessionServiceLive,
  PrReviewSessionServiceLive,
  PrCheckoutServiceLive,
);

export type AppServices = Layer.Success<typeof appLayers>;

// Single shared runtime for the whole app.
export const runtime = ManagedRuntime.make(appLayers);
