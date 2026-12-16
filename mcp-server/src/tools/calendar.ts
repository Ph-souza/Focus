import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";
import { buildSafeToolResponse } from "../security/contentGuard.js";
import { recordWriteAuditLog } from "../security/auditLogger.js";
import {
  createEventForUser,
  deleteEventForUser,
  findFreeSlotsForUser,
  listEventsForUser,
  updateEventForUser,
} from "../services/calendarService.js";
import {
  formatToolError,
  guardToolExecution,
  ISO_DATE_SCHEMA,
  TIME_HHMM_SCHEMA,
  withSafeOutputSchema,
} from "./helpers.js";

const calendarCategorySchema = z.enum(["Trabalho", "Pessoal", "Estudos"]);

const calendarEventOutputSchema = z.object({
  id: z.string(),
  title: z.string(),
  subtitle: z.string(),
  date: z.string(),
  time: z.string(),
  durationMinutes: z.number(),
  category: calendarCategorySchema,
  completed: z.boolean(),
  source: z.enum(["rotinas", "appointments_legacy"]),
});

export function registerCalendarTools(server: McpServer, principal: AuthenticatedPrincipal): void {
  // 1. list_events
  server.registerTool(
    "list_events",
    {
      title: "List Calendar Events",
      description:
        "Lists scheduled calendar events and daily routines between startDate and endDate (inclusive).",
      inputSchema: {
        startDate: ISO_DATE_SCHEMA.describe("Start date in YYYY-MM-DD format."),
        endDate: ISO_DATE_SCHEMA.describe("End date in YYYY-MM-DD format."),
        includeCompleted: z
          .boolean()
          .optional()
          .describe("Whether to include completed events. Defaults to true."),
        category: calendarCategorySchema.optional().describe("Optional category filter."),
      },
      outputSchema: withSafeOutputSchema({
        count: z.number(),
        events: z.array(calendarEventOutputSchema),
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
        const events = await listEventsForUser(principal.uid, args);
        return buildSafeToolResponse(
          `Found ${events.length} event(s) between ${args.startDate} and ${args.endDate}.`,
          { count: events.length, events }
        );
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 2. create_event
  server.registerTool(
    "create_event",
    {
      title: "Create Calendar Event",
      description:
        "Schedules a new timed event, meeting, or routine block on the user's Nexus Focus calendar.",
      inputSchema: {
        title: z.string().min(1).max(250).describe("Event title."),
        subtitle: z.string().max(500).optional().describe("Optional location, link, or notes."),
        date: ISO_DATE_SCHEMA.describe("Event date in YYYY-MM-DD format."),
        time: TIME_HHMM_SCHEMA.describe("Start time in 24h HH:mm format (e.g. '14:00')."),
        durationMinutes: z
          .number()
          .int()
          .min(15)
          .max(720)
          .optional()
          .describe("Duration in minutes (15-720, default 60)."),
        category: calendarCategorySchema
          .optional()
          .describe("Category ('Trabalho', 'Pessoal', or 'Estudos'). Defaults to 'Trabalho'."),
      },
      outputSchema: withSafeOutputSchema({
        event: calendarEventOutputSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        guardToolExecution(principal, "mcp:write");
        const event = await createEventForUser(principal.uid, args);
        await recordWriteAuditLog({
          principal,
          toolName: "create_event",
          action: "create",
          targetCollection: "rotinas",
          targetIds: [event.id],
        });
        return buildSafeToolResponse(
          `Event scheduled on ${event.date} at ${event.time} (ID: ${event.id}).`,
          { event }
        );
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. update_event
  server.registerTool(
    "update_event",
    {
      title: "Update Calendar Event",
      description: "Reschedules or edits an existing calendar event in Nexus Focus.",
      inputSchema: {
        eventId: z.string().min(1).max(128).describe("Exact ID of the event to update."),
        title: z.string().min(1).max(250).optional().describe("Updated title."),
        subtitle: z.string().max(500).optional().describe("Updated subtitle/notes."),
        date: ISO_DATE_SCHEMA.optional().describe("Updated date (YYYY-MM-DD)."),
        time: TIME_HHMM_SCHEMA.optional().describe("Updated start time (HH:mm)."),
        durationMinutes: z.number().int().min(15).max(720).optional().describe("Updated duration."),
        category: calendarCategorySchema.optional().describe("Updated category."),
        completed: z.boolean().optional().describe("Mark event as completed or pending."),
      },
      outputSchema: withSafeOutputSchema({
        event: calendarEventOutputSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventId, ...updates }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        const event = await updateEventForUser(principal.uid, eventId, updates);
        await recordWriteAuditLog({
          principal,
          toolName: "update_event",
          action: "update",
          targetCollection: "rotinas",
          targetIds: [event.id],
        });
        return buildSafeToolResponse(`Event ${event.id} updated.`, { event });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. delete_event
  server.registerTool(
    "delete_event",
    {
      title: "Delete Calendar Event",
      description:
        "Removes an event from the user's calendar. Requires explicit user confirmation via confirm=true.",
      inputSchema: {
        eventId: z.string().min(1).max(128).describe("Exact ID of the event to remove."),
        confirm: z
          .boolean()
          .describe("MUST be true only after explicit user confirmation to remove the event."),
      },
      outputSchema: withSafeOutputSchema({
        deletedId: z.string(),
        collection: z.enum(["rotinas", "appointments"]),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventId, confirm }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        if (confirm !== true) {
          throw new Error(
            "Explicit confirmation required: ask the user first and pass confirm=true to delete_event."
          );
        }
        const out = await deleteEventForUser(principal.uid, eventId);
        await recordWriteAuditLog({
          principal,
          toolName: "delete_event",
          action: "delete",
          targetCollection: out.collection,
          targetIds: [eventId],
        });
        return buildSafeToolResponse(`Event ${eventId} removed from calendar.`, out);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 5. find_free_slots
  server.registerTool(
    "find_free_slots",
    {
      title: "Find Free Calendar Slots",
      description:
        "Computes available time windows on the user's calendar within a date range (up to 14 days), subtracting existing scheduled events.",
      inputSchema: {
        startDate: ISO_DATE_SCHEMA.describe("Start date (YYYY-MM-DD)."),
        endDate: ISO_DATE_SCHEMA.optional().describe(
          "End date (YYYY-MM-DD, up to 14 days after startDate). Defaults to startDate."
        ),
        workdayStart: TIME_HHMM_SCHEMA.optional().describe("Daily window start (default '08:00')."),
        workdayEnd: TIME_HHMM_SCHEMA.optional().describe("Daily window end (default '20:00')."),
        minSlotMinutes: z
          .number()
          .int()
          .min(15)
          .max(480)
          .optional()
          .describe("Minimum free block duration in minutes (default 30)."),
      },
      outputSchema: withSafeOutputSchema({
        count: z.number(),
        freeSlots: z.array(
          z.object({
            date: z.string(),
            startTime: z.string(),
            endTime: z.string(),
            durationMinutes: z.number(),
          })
        ),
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
        const freeSlots = await findFreeSlotsForUser(principal.uid, {
          startDate: args.startDate,
          endDate: args.endDate || args.startDate,
          workdayStart: args.workdayStart,
          workdayEnd: args.workdayEnd,
          minSlotMinutes: args.minSlotMinutes,
        });
        return buildSafeToolResponse(`Found ${freeSlots.length} available time slot(s).`, {
          count: freeSlots.length,
          freeSlots,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );
}
