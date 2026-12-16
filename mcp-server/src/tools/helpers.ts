import { z, type ZodRawShape } from "zod";
import { assertScope, type AuthenticatedPrincipal, type McpScope } from "../types/auth.js";
import { enforceUserRateLimit } from "../security/rateLimiter.js";

export const ISO_DATE_SCHEMA = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use strict YYYY-MM-DD format (e.g. 2026-12-01).");

export const TIME_HHMM_SCHEMA = z
  .string()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use strict 24h HH:mm format (e.g. 14:30).");

export function withSafeOutputSchema<T extends ZodRawShape>(shape: T) {
  return {
    _dataOrigin: z.literal("untrusted_user_records"),
    _securityNotice: z.string(),
    ...shape,
  };
}

export function guardToolExecution(
  principal: AuthenticatedPrincipal,
  requiredScope: McpScope
): void {
  assertScope(principal, requiredScope);
  enforceUserRateLimit(principal.uid, requiredScope === "mcp:write" ? "write" : "read");
}

export function formatToolError(err: unknown) {
  const msg = err instanceof Error ? err.message : "Unexpected error executing tool.";
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Error: ${msg}`,
      },
    ],
  };
}
