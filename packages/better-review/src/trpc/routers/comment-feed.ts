import { z } from "zod";

import { getCommentFeedRuntime } from "../../comment-feed/runtime";
import { publicProcedure, router } from "../index";

export const commentFeedRouter = router({
  list: publicProcedure
    .input(
      z
        .object({
          unreadOnly: z.boolean().optional(),
          hideBots: z.boolean().optional(),
          unresolvedOnly: z.boolean().optional(),
          repository: z.string().optional(),
          prUrl: z.string().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
        .optional(),
    )
    .query(({ input }) => getCommentFeedRuntime().list(input ?? {})),

  unreadCount: publicProcedure
    .input(z.object({ hideBots: z.boolean().optional() }).optional())
    .query(({ input }) => getCommentFeedRuntime().unreadCount(input ?? {})),

  refresh: publicProcedure.mutation(() => getCommentFeedRuntime().refresh()),

  markRead: publicProcedure
    .input(z.object({ ids: z.array(z.string().min(1)).max(500) }))
    .mutation(({ input }) => getCommentFeedRuntime().markRead(input.ids)),

  markUnread: publicProcedure
    .input(z.object({ ids: z.array(z.string().min(1)).max(500) }))
    .mutation(({ input }) => getCommentFeedRuntime().markUnread(input.ids)),

  markPrRead: publicProcedure
    .input(z.object({ prUrl: z.string().min(1) }))
    .mutation(({ input }) => getCommentFeedRuntime().markPrRead(input.prUrl)),

  markAllRead: publicProcedure.mutation(() => getCommentFeedRuntime().markAllRead()),
});
