import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";
import { buildSafeToolResponse } from "../security/contentGuard.js";
import { getOverviewSummaryForUser } from "../services/summaryService.js";
import {
  formatToolError,
  guardToolExecution,
  ISO_DATE_SCHEMA,
  withSafeOutputSchema,
} from "./helpers.js";

export function registerSummaryTools(server: McpServer, principal: AuthenticatedPrincipal): void {
  server.registerTool(
    "get_agenda_and_day_summary",
    {
      title: "Get Daily or Weekly Executive Summary",
      description:
        "Answers 'How is my day?' or 'How does my week look?' in a single call: aggregates calendar events, pending/overdue tasks, completed Pomodoro focus minutes, and current month financial balance.",
      inputSchema: {
        period: z
          .enum(["day", "week"])
          .optional()
          .describe("Whether to summarize a single 'day' (default) or a 7-day 'week'."),
        referenceDate: ISO_DATE_SCHEMA.optional().describe(
          "Start/reference date in YYYY-MM-DD format. Defaults to today (UTC)."
        ),
      },
      outputSchema: withSafeOutputSchema({
        period: z.enum(["day", "week"]),
        startDate: z.string(),
        endDate: z.string(),
        agenda: z.object({
          totalEvents: z.number(),
          upcomingEvents: z.array(z.record(z.any())),
          completedEventsCount: z.number(),
        }),
        tasks: z.object({
          totalPending: z.number(),
          overdueCount: z.number(),
          overdue: z.array(z.record(z.any())),
          dueInPeriodCount: z.number(),
          dueInPeriod: z.array(z.record(z.any())),
          highPriorityBacklog: z.array(z.record(z.any())),
        }),
        focusStats: z.object({
          completedSessions: z.number(),
          totalFocusMinutes: z.number(),
        }),
        monthFinancialSnapshot: z.object({
          month: z.string(),
          currency: z.literal("BRL"),
          totalIncome: z.number(),
          totalExpense: z.number(),
          netBalance: z.number(),
          topExpenseCategories: z.array(
            z.object({
              category: z.string(),
              amount: z.number(),
              count: z.number(),
              sharePercent: z.number(),
            })
          ),
        }),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        guardToolExecution(principal, "mcp:read");
        const overview = await getOverviewSummaryForUser(principal.uid, args);
        return buildSafeToolResponse(
          `Overview for ${overview.period} (${overview.startDate} to ${overview.endDate}): ${overview.agenda.upcomingEvents.length} upcoming event(s), ${overview.tasks.dueInPeriodCount} task(s) due, ${overview.tasks.overdueCount} overdue, month net balance BRL ${overview.monthFinancialSnapshot.netBalance.toFixed(2)}.`,
          overview
        );
      } catch (err) {
        return formatToolError(err);
      }
    }
  );
}
