import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "./types/auth.js";
import { registerTaskTools } from "./tools/tasks.js";
import { registerProjectTools } from "./tools/projects.js";
import { registerCalendarTools } from "./tools/calendar.js";
import { registerFinanceTools } from "./tools/finances.js";
import { registerSummaryTools } from "./tools/summary.js";
import { registerFocusResources } from "./resources/index.js";
import { registerFocusPrompts } from "./prompts/index.js";

/**
 * Cria uma instância isolada do McpServer vinculada ao usuário autenticado (`principal`).
 * Nenhum `userId` vindo dos argumentos do cliente é aceito.
 */
export function createFocusMcpServer(principal: AuthenticatedPrincipal): McpServer {
  const server = new McpServer(
    {
      name: "nexus-focus-mcp",
      version: "1.0.0",
    },
    {
      maxToolInputElements: 200,
    }
  );

  registerTaskTools(server, principal);
  registerProjectTools(server, principal);
  registerCalendarTools(server, principal);
  registerFinanceTools(server, principal);
  registerSummaryTools(server, principal);
  registerFocusResources(server, principal);
  registerFocusPrompts(server);

  return server;
}
