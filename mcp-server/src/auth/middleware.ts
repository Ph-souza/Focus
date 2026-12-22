import type { Request, Response, NextFunction } from "express";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { getEnv } from "../config/env.js";
import { isPersonalApiTokenFormat, verifyPersonalApiToken } from "./apiTokens.js";
import { verifyOAuthAccessToken } from "./jwt.js";
import { McpAuthError, type AuthenticatedPrincipal } from "../types/auth.js";

export interface McpAuthenticatedRequest extends Request {
  principal?: AuthenticatedPrincipal;
  auth?: AuthInfo;
}

/**
 * Valida o header Origin contra DNS Rebinding conforme exigido pela spec Streamable HTTP do MCP.
 * Clientes não-browser (Claude Server, ChatGPT Backend, Cursor, CLI) normalmente não enviam Origin.
 * Se Origin estiver presente, DEVE pertencer à allowlist explícita.
 */
export function validateOriginMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }

  const normalized = origin.trim().replace(/\/+$/, "");
  const env = getEnv();

  if (!env.allowedOriginsSet.has(normalized)) {
    res.status(403).json({
      jsonrpc: "2.0",
      error: {
        code: -32003,
        message: "Forbidden Origin header.",
      },
      id: null,
    });
    return;
  }

  next();
}

export function buildWwwAuthenticateHeader(requiredScope?: string): string {
  const env = getEnv();
  const resourceMetadataUrl = `${env.publicUrlNormalized}/.well-known/oauth-protected-resource`;
  const scopePart = requiredScope ? `, scope="${requiredScope}"` : `, scope="mcp:read mcp:write"`;
  return `Bearer resource_metadata="${resourceMetadataUrl}"${scopePart}`;
}

export async function authenticateBearerToken(rawAuthHeader: string | undefined): Promise<{
  principal: AuthenticatedPrincipal;
  authInfo: AuthInfo;
}> {
  if (!rawAuthHeader || !rawAuthHeader.startsWith("Bearer ")) {
    throw new McpAuthError(
      "Autenticação obrigatória. Envie Authorization: Bearer <token>.",
      401,
      "unauthorized"
    );
  }

  const token = rawAuthHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new McpAuthError("Bearer token vazio.", 401, "unauthorized");
  }

  const env = getEnv();

  if (isPersonalApiTokenFormat(token)) {
    const principal = await verifyPersonalApiToken(token);
    return {
      principal,
      authInfo: {
        token,
        clientId: `api_token:${principal.tokenId || "personal"}`,
        scopes: Array.from(principal.scopes),
        resource: new URL(`${env.publicUrlNormalized}/mcp`),
        extra: { uid: principal.uid, authMethod: principal.authMethod },
      },
    };
  }

  const oauthPrincipal = verifyOAuthAccessToken(token);
  return {
    principal: oauthPrincipal,
    authInfo: {
      token,
      clientId: oauthPrincipal.clientId || "oauth_client",
      scopes: Array.from(oauthPrincipal.scopes),
      expiresAt: oauthPrincipal.expiresAtEpochSec,
      resource: new URL(`${env.publicUrlNormalized}/mcp`),
      extra: { uid: oauthPrincipal.uid, authMethod: oauthPrincipal.authMethod },
    },
  };
}

export async function requireMcpAuthMiddleware(
  req: McpAuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  // Proíbe categoricamente passagem de token via query string (requisito OAuth 2.1 / MCP Auth)
  if (req.query && ("access_token" in req.query || "token" in req.query)) {
    res.setHeader("WWW-Authenticate", buildWwwAuthenticateHeader());
    res.status(400).json({
      error: "invalid_request",
      error_description: "Tokens must not be passed in URL query parameters. Use Authorization: Bearer header.",
    });
    return;
  }

  try {
    const { principal, authInfo } = await authenticateBearerToken(req.headers.authorization);
    req.principal = principal;
    req.auth = authInfo;
    next();
  } catch (err: any) {
    const status = err instanceof McpAuthError ? err.statusCode : 401;
    const scopeHint = err instanceof McpAuthError ? err.requiredScope : undefined;
    res.setHeader("WWW-Authenticate", buildWwwAuthenticateHeader(scopeHint));
    res.status(status).json({
      error: status === 403 ? "insufficient_scope" : "unauthorized",
      error_description: err?.message || "Invalid or missing credentials.",
    });
  }
}
