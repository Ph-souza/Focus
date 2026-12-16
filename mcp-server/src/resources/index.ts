import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";
import { UNTRUSTED_DATA_NOTICE } from "../security/contentGuard.js";
import { getCategoriesCatalog } from "../services/categories.js";
import { listAvailableLedgersForUser } from "../services/financesService.js";
import { listProjectsForUser } from "../services/projectsService.js";
import { guardToolExecution } from "../tools/helpers.js";

export function registerFocusResources(server: McpServer, principal: AuthenticatedPrincipal): void {
  // 1. focus://categories
  server.registerResource(
    "focus-categories",
    "focus://categories",
    {
      title: "Nexus Focus Official Categories",
      description:
        "Read-only catalog of valid expense, income, calendar, and project categories supported by Nexus Focus.",
      mimeType: "application/json",
    },
    async (uri) => {
      guardToolExecution(principal, "mcp:read");
      const catalog = getCategoriesCatalog();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(catalog, null, 2),
          },
        ],
      };
    }
  );

  // 2. focus://projects
  server.registerResource(
    "focus-projects",
    "focus://projects",
    {
      title: "User Projects Catalog",
      description:
        "Read-only snapshot of the authenticated user's active Nexus Focus projects and progress counters.",
      mimeType: "application/json",
    },
    async (uri) => {
      guardToolExecution(principal, "mcp:read");
      const projects = await listProjectsForUser(principal.uid);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                _dataOrigin: "untrusted_user_records",
                _securityNotice: UNTRUSTED_DATA_NOTICE,
                projects,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 3. focus://ledgers
  server.registerResource(
    "focus-ledgers",
    "focus://ledgers",
    {
      title: "Available Financial Vaults (Ledgers)",
      description:
        "Lists financial vaults available to the authenticated user ('personal' and optional verified 'family' shared vault).",
      mimeType: "application/json",
    },
    async (uri) => {
      guardToolExecution(principal, "mcp:read");
      const ledgers = await listAvailableLedgersForUser(principal.uid);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                _dataOrigin: "untrusted_user_records",
                _securityNotice: UNTRUSTED_DATA_NOTICE,
                ledgers,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );
}
