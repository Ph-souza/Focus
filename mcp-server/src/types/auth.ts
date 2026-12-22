export type McpScope = "mcp:read" | "mcp:write";

export const ALL_MCP_SCOPES: readonly McpScope[] = ["mcp:read", "mcp:write"] as const;

export interface AuthenticatedPrincipal {
  /** UID exclusivo do usuário no Firebase Auth — nunca fornecido pelo cliente nas tools */
  uid: string;
  /** Escopos concedidos ao token atual */
  scopes: Set<McpScope>;
  /** Método pelo qual a requisição foi autenticada */
  authMethod: "oauth" | "api_token";
  /** Identificador opaco do token ou client OAuth para trilha de auditoria (nunca o segredo) */
  tokenId?: string;
  clientId?: string;
}

export class McpAuthError extends Error {
  public readonly statusCode: number;
  public readonly code: "unauthorized" | "insufficient_scope" | "rate_limited";
  public readonly requiredScope?: McpScope;

  constructor(
    message: string,
    statusCode: 401 | 403 | 429,
    code: "unauthorized" | "insufficient_scope" | "rate_limited",
    requiredScope?: McpScope
  ) {
    super(message);
    this.name = "McpAuthError";
    this.statusCode = statusCode;
    this.code = code;
    this.requiredScope = requiredScope;
  }
}

export function hasScope(principal: AuthenticatedPrincipal, required: McpScope): boolean {
  if (required === "mcp:read") {
    return principal.scopes.has("mcp:read") || principal.scopes.has("mcp:write");
  }
  return principal.scopes.has(required);
}

export function assertScope(principal: AuthenticatedPrincipal, required: McpScope): void {
  if (!hasScope(principal, required)) {
    throw new McpAuthError(
      `Escopo insuficiente: esta ação requer permissão '${required}'.`,
      403,
      "insufficient_scope",
      required
    );
  }
}
