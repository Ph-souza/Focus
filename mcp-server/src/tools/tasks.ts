import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";
import { buildSafeToolResponse } from "../security/contentGuard.js";
import { recordWriteAuditLog } from "../security/auditLogger.js";
import {
  bulkUpdateTasksForUser,
  completeTaskForUser,
  createTaskForUser,
  deleteTaskForUser,
  listTasksForUser,
  updateTaskForUser,
} from "../services/tasksService.js";
import {
  formatToolError,
  guardToolExecution,
  ISO_DATE_SCHEMA,
  withSafeOutputSchema,
} from "./helpers.js";

const taskItemOutputSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  completed: z.boolean(),
  priority: z.enum(["low", "medium", "high"]),
  deadline: z.string(),
  projectId: z.string(),
  category: z.string(),
  completedPomodoros: z.number(),
  totalFocusMinutes: z.number(),
});

export function registerTaskTools(server: McpServer, principal: AuthenticatedPrincipal): void {
  // 1. list_tasks
  server.registerTool(
    "list_tasks",
    {
      title: "List Tasks",
      description:
        "Lists tasks of the authenticated Nexus Focus user with optional filters for status, priority, projectId, deadline range, and keyword search.",
      inputSchema: {
        status: z
          .enum(["pending", "completed", "all"])
          .optional()
          .describe("Filter by completion status. Defaults to 'pending'."),
        priority: z
          .enum(["low", "medium", "high"])
          .optional()
          .describe("Filter by priority level."),
        projectId: z
          .string()
          .max(100)
          .optional()
          .describe("Filter tasks belonging to a specific project ID."),
        dueFrom: ISO_DATE_SCHEMA.optional().describe("Minimum deadline date (YYYY-MM-DD)."),
        dueTo: ISO_DATE_SCHEMA.optional().describe("Maximum deadline date (YYYY-MM-DD)."),
        search: z
          .string()
          .max(120)
          .optional()
          .describe("Case-insensitive keyword search in title and description."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of tasks to return (1-100, default 50)."),
      },
      outputSchema: withSafeOutputSchema({
        count: z.number(),
        tasks: z.array(taskItemOutputSchema),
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
        const tasks = await listTasksForUser(principal.uid, args);
        return buildSafeToolResponse(`Found ${tasks.length} task(s).`, {
          count: tasks.length,
          tasks,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 2. create_task
  server.registerTool(
    "create_task",
    {
      title: "Create Task",
      description:
        "Creates a new task in the authenticated user's Nexus Focus task list. For scheduled appointments with a specific clock time, use create_event instead.",
      inputSchema: {
        title: z.string().min(1).max(300).describe("Task title."),
        description: z.string().max(2000).optional().describe("Optional task notes or details."),
        priority: z
          .enum(["low", "medium", "high"])
          .optional()
          .describe("Task priority ('low', 'medium', or 'high'). Defaults to 'medium'."),
        deadline: ISO_DATE_SCHEMA.optional().describe("Optional due date in YYYY-MM-DD format."),
        projectId: z
          .string()
          .max(100)
          .optional()
          .describe("Optional project ID to associate this task with."),
        category: z.string().max(80).optional().describe("Optional category label (e.g. 'Trabalho', 'Pessoal')."),
      },
      outputSchema: withSafeOutputSchema({
        task: taskItemOutputSchema,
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
        const task = await createTaskForUser(principal.uid, args);
        await recordWriteAuditLog({
          principal,
          toolName: "create_task",
          action: "create",
          targetCollection: "tasks",
          targetIds: [task.id],
        });
        return buildSafeToolResponse(`Task created with ID ${task.id}.`, { task });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. update_task
  server.registerTool(
    "update_task",
    {
      title: "Update Task",
      description: "Updates fields (title, description, priority, deadline, projectId, completed) of an existing task.",
      inputSchema: {
        taskId: z.string().min(1).max(128).describe("Exact ID of the task to update."),
        title: z.string().min(1).max(300).optional().describe("New title."),
        description: z.string().max(2000).optional().describe("New description."),
        priority: z.enum(["low", "medium", "high"]).optional().describe("New priority."),
        deadline: z
          .union([ISO_DATE_SCHEMA, z.literal("")])
          .optional()
          .describe("New deadline (YYYY-MM-DD) or empty string to clear."),
        projectId: z.string().max(100).optional().describe("New linked project ID."),
        category: z.string().max(80).optional().describe("New category."),
        completed: z.boolean().optional().describe("Set completion boolean state."),
      },
      outputSchema: withSafeOutputSchema({
        task: taskItemOutputSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId, ...updates }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        const task = await updateTaskForUser(principal.uid, taskId, updates);
        await recordWriteAuditLog({
          principal,
          toolName: "update_task",
          action: "update",
          targetCollection: "tasks",
          targetIds: [task.id],
        });
        return buildSafeToolResponse(`Task ${task.id} updated.`, { task });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. complete_task
  server.registerTool(
    "complete_task",
    {
      title: "Complete Task",
      description:
        "Marks a task as completed by exact taskId or by titleMatch. If titleMatch matches multiple pending tasks, no changes are made and candidates are returned.",
      inputSchema: {
        taskId: z.string().max(128).optional().describe("Preferred: exact task ID."),
        titleMatch: z
          .string()
          .max(200)
          .optional()
          .describe("Fallback search string if taskId is unknown."),
      },
      outputSchema: withSafeOutputSchema({
        outcome: z.enum(["completed", "ambiguous", "not_found"]),
        task: taskItemOutputSchema.optional(),
        candidates: z.array(taskItemOutputSchema).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        guardToolExecution(principal, "mcp:write");
        if (!args.taskId && !args.titleMatch) {
          throw new Error("Provide either 'taskId' or 'titleMatch'.");
        }
        const res = await completeTaskForUser(principal.uid, args);
        if (res.status === "completed") {
          await recordWriteAuditLog({
            principal,
            toolName: "complete_task",
            action: "complete",
            targetCollection: "tasks",
            targetIds: [res.task.id],
          });
          return buildSafeToolResponse(`Task ${res.task.id} marked as completed.`, {
            outcome: "completed" as const,
            task: res.task,
          });
        }
        if (res.status === "ambiguous") {
          return buildSafeToolResponse(
            `Multiple tasks matched. Ask the user which taskId to complete.`,
            {
              outcome: "ambiguous" as const,
              candidates: res.candidates,
            }
          );
        }
        return buildSafeToolResponse(`No matching pending task was found.`, {
          outcome: "not_found" as const,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 5. delete_task
  server.registerTool(
    "delete_task",
    {
      title: "Delete Task",
      description:
        "Permanently deletes a task by taskId. Requires explicit user confirmation via confirm=true.",
      inputSchema: {
        taskId: z.string().min(1).max(128).describe("Exact ID of the task to delete."),
        confirm: z
          .boolean()
          .describe("MUST be true only after the user explicitly confirmed deleting this task."),
      },
      outputSchema: withSafeOutputSchema({
        deletedId: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId, confirm }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        if (confirm !== true) {
          throw new Error(
            "Explicit confirmation required: ask the user first and pass confirm=true to delete_task."
          );
        }
        const out = await deleteTaskForUser(principal.uid, taskId);
        await recordWriteAuditLog({
          principal,
          toolName: "delete_task",
          action: "delete",
          targetCollection: "tasks",
          targetIds: [taskId],
        });
        return buildSafeToolResponse(`Task ${taskId} deleted.`, out);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 6. bulk_update_tasks
  server.registerTool(
    "bulk_update_tasks",
    {
      title: "Bulk Update or Delete Tasks",
      description:
        "Completes, reschedules, or deletes multiple tasks at once (up to 25 taskIds). Always requires explicit confirmation via confirm=true.",
      inputSchema: {
        taskIds: z
          .array(z.string().min(1).max(128))
          .min(1)
          .max(25)
          .describe("List of task IDs to modify (maximum 25)."),
        operation: z
          .enum(["complete", "reschedule", "delete"])
          .describe("Bulk operation to perform."),
        newDeadline: ISO_DATE_SCHEMA.optional().describe(
          "Required when operation='reschedule' (YYYY-MM-DD)."
        ),
        confirm: z
          .boolean()
          .describe("MUST be true only after explicit user confirmation of the batch action."),
      },
      outputSchema: withSafeOutputSchema({
        operation: z.enum(["complete", "reschedule", "delete"]),
        affectedIds: z.array(z.string()),
        skippedIds: z.array(z.string()),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskIds, operation, newDeadline, confirm }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        if (confirm !== true) {
          throw new Error(
            "Bulk task operations require explicit user confirmation (pass confirm=true)."
          );
        }
        if (operation === "reschedule" && !newDeadline) {
          throw new Error("newDeadline (YYYY-MM-DD) is required when operation='reschedule'.");
        }
        const result = await bulkUpdateTasksForUser(principal.uid, {
          taskIds,
          operation,
          newDeadline,
        });
        await recordWriteAuditLog({
          principal,
          toolName: "bulk_update_tasks",
          action: "bulk_update",
          targetCollection: "tasks",
          targetIds: result.affectedIds,
        });
        return buildSafeToolResponse(
          `Bulk '${operation}' processed: ${result.affectedIds.length} affected, ${result.skippedIds.length} skipped.`,
          {
            operation,
            ...result,
          }
        );
      } catch (err) {
        return formatToolError(err);
      }
    }
  );
}
