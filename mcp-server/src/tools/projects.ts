import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";
import { buildSafeToolResponse } from "../security/contentGuard.js";
import { recordWriteAuditLog } from "../security/auditLogger.js";
import {
  createProjectForUser,
  getProjectTasksForUser,
  listProjectsForUser,
  updateProjectForUser,
} from "../services/projectsService.js";
import {
  formatToolError,
  guardToolExecution,
  ISO_DATE_SCHEMA,
  withSafeOutputSchema,
} from "./helpers.js";

const projectCategorySchema = z.enum(["Geral", "Pessoal", "Trabalho", "Estudos"]);

const projectOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  category: projectCategorySchema,
  deadline: z.string(),
  tags: z.array(z.string()),
  stats: z.object({
    totalTasks: z.number(),
    doneTasks: z.number(),
    doingTasks: z.number(),
    todoTasks: z.number(),
    progressPercent: z.number(),
  }),
});

export function registerProjectTools(server: McpServer, principal: AuthenticatedPrincipal): void {
  // 1. list_projects
  server.registerTool(
    "list_projects",
    {
      title: "List Projects",
      description:
        "Lists all projects of the authenticated Nexus Focus user along with task completion statistics.",
      inputSchema: {
        category: projectCategorySchema.optional().describe("Filter by project category."),
        search: z.string().max(120).optional().describe("Search in project name or description."),
      },
      outputSchema: withSafeOutputSchema({
        count: z.number(),
        projects: z.array(projectOutputSchema),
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
        const projects = await listProjectsForUser(principal.uid, args);
        return buildSafeToolResponse(`Found ${projects.length} project(s).`, {
          count: projects.length,
          projects,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 2. create_project
  server.registerTool(
    "create_project",
    {
      title: "Create Project",
      description: "Creates a new project in Nexus Focus.",
      inputSchema: {
        name: z.string().min(1).max(200).describe("Project name."),
        description: z.string().max(1500).optional().describe("Project goal or description."),
        category: projectCategorySchema
          .optional()
          .describe("Project category ('Geral', 'Pessoal', 'Trabalho', 'Estudos')."),
        deadline: ISO_DATE_SCHEMA.optional().describe("Optional target deadline (YYYY-MM-DD)."),
        tags: z.array(z.string().max(40)).max(10).optional().describe("Optional list of tags."),
      },
      outputSchema: withSafeOutputSchema({
        project: projectOutputSchema,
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
        const project = await createProjectForUser(principal.uid, args);
        await recordWriteAuditLog({
          principal,
          toolName: "create_project",
          action: "create",
          targetCollection: "projects",
          targetIds: [project.id],
        });
        return buildSafeToolResponse(`Project created with ID ${project.id}.`, { project });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. update_project
  server.registerTool(
    "update_project",
    {
      title: "Update Project",
      description: "Updates an existing project's name, description, category, deadline, or tags.",
      inputSchema: {
        projectId: z.string().min(1).max(128).describe("Exact project ID."),
        name: z.string().min(1).max(200).optional().describe("Updated project name."),
        description: z.string().max(1500).optional().describe("Updated description."),
        category: projectCategorySchema.optional().describe("Updated category."),
        deadline: z
          .union([ISO_DATE_SCHEMA, z.literal("")])
          .optional()
          .describe("Updated deadline (YYYY-MM-DD) or empty string to clear."),
        tags: z.array(z.string().max(40)).max(10).optional().describe("Updated tags array."),
      },
      outputSchema: withSafeOutputSchema({
        project: projectOutputSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId, ...updates }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        const project = await updateProjectForUser(principal.uid, projectId, updates);
        await recordWriteAuditLog({
          principal,
          toolName: "update_project",
          action: "update",
          targetCollection: "projects",
          targetIds: [project.id],
        });
        return buildSafeToolResponse(`Project ${project.id} updated.`, { project });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. get_project_tasks
  server.registerTool(
    "get_project_tasks",
    {
      title: "Get Project Tasks",
      description:
        "Returns a project's metadata and all tasks associated with that project (both Kanban project_tasks and general tasks linked via projectId).",
      inputSchema: {
        projectId: z.string().min(1).max(128).describe("Exact project ID."),
        status: z
          .enum(["all", "todo", "doing", "done"])
          .optional()
          .describe("Optional Kanban status filter. Defaults to 'all'."),
      },
      outputSchema: withSafeOutputSchema({
        project: projectOutputSchema,
        count: z.number(),
        tasks: z.array(
          z.object({
            id: z.string(),
            projectId: z.string(),
            title: z.string(),
            status: z.enum(["todo", "doing", "done"]),
            priority: z.enum(["low", "medium", "high"]),
            deadline: z.string(),
            source: z.enum(["project_tasks", "tasks"]),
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
    async ({ projectId, status }) => {
      try {
        guardToolExecution(principal, "mcp:read");
        const res = await getProjectTasksForUser(principal.uid, projectId, status || "all");
        return buildSafeToolResponse(
          `Project '${res.project.name}' has ${res.tasks.length} matching task(s).`,
          {
            project: res.project,
            count: res.tasks.length,
            tasks: res.tasks,
          }
        );
      } catch (err) {
        return formatToolError(err);
      }
    }
  );
}
