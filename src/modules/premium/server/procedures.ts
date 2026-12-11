import { eq, count } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { db } from "@/db";
import { agents, meetings } from "@/db/schema";

import { polarClient } from "@/lib/polar";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";
import { getActiveSubscription, getPolarCustomerId } from "./subscription";

export const premiumRouter = createTRPCRouter({
  getCurrentSubscription: protectedProcedure.query(async ({ ctx }) => {
    const subscription = await getActiveSubscription(ctx.auth.user);
    if (!subscription) return null;

    const product = await polarClient.products.get({
      id: subscription.productId,
    });

    return product;
  }),

  getProducts: protectedProcedure.query(async () => {
    const products = await polarClient.products.list({
      isArchived: false,
      isRecurring: true,
      sorting: ["price_amount"],
    });

    return products.result.items;
  }),

  getPortalUrl: protectedProcedure.mutation(async ({ ctx }) => {
    const customerId = await getPolarCustomerId(ctx.auth.user);
    if (!customerId) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "No billing account found",
      });
    }

    const session = await polarClient.customerSessions.create({ customerId });
    return session.customerPortalUrl;
  }),

  getFreeUsage: protectedProcedure.query(async ({ ctx }) => {
    const subscription = await getActiveSubscription(ctx.auth.user);
    if (subscription) return null;

    const [userMeetings] = await db
      .select({ count: count(meetings.id) })
      .from(meetings)
      .where(eq(meetings.userId, ctx.auth.user.id));

    const [userAgents] = await db
      .select({ count: count(agents.id) })
      .from(agents)
      .where(eq(agents.userId, ctx.auth.user.id));

    return {
      meetingCount: userMeetings.count,
      agentCount: userAgents.count,
    };
  }),
});