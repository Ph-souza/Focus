import express, { type Express, type Request, type Response } from "express";
import cors from "cors";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { getEnv } from "./config/env.js";
import { setHostFirebaseServices, type FirebaseServices } from "./config/firebase.js";
import { createOAuthRouter } from "./auth/oauthServer.js";
import {
  requireMcpAuthMiddleware,
  validateOriginMiddleware,
  type McpAuthenticatedRequest,
} from "./auth/middleware.js";
import { createFocusMcpServer } from "./server.js";

export interface MountMcpRoutesOptions {
  /**
   * Quando true (modo standalone), expõe também GET / e GET /health além de GET /mcp/health.
   * Quando false (acoplado ao server.ts principal), expõe apenas GET /mcp/health para não conflitar com GET /.
   */
  includeRootHealth?: boolean;
  /**
   * Instância Firebase Admin já inicializada pelo host (server.ts) para compartilhamento de singleton.
   */
  firebaseServices?: FirebaseServices;
}

export function mountMcpRoutes(app: Express, options: MountMcpRoutesOptions = {}): void {
  const { includeRootHealth = false, firebaseServices } = options;

  if (firebaseServices) {
    setHostFirebaseServices(firebaseServices);
  }

  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const mcpCorsMiddleware = cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.trim().replace(/\/+$/, "");
      const env = getEnv();
      if (env.allowedOriginsSet.has(normalized)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Accept",
      "Mcp-Session-Id",
      "Mcp-Protocol-Version",
      "Last-Event-ID",
    ],
    exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate"],
    maxAge: 86400,
  });

  const mcpScopedPaths = [
    "/mcp",
    "/mcp/health",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/oauth",
    ...(includeRootHealth ? ["/", "/health"] : []),
  ];

  app.use(mcpScopedPaths, mcpCorsMiddleware);

  const handleMcpHealth = (_req: Request, res: Response) => {
    const env = getEnv();
    res.status(200).json({
      service: "nexus-focus-mcp",
      version: "1.0.0",
      status: "ok",
      transport: "streamable-http",
      mcpEndpoint: `${env.publicUrlNormalized}/mcp`,
      oauthProtectedResourceMetadata: `${env.publicUrlNormalized}/.well-known/oauth-protected-resource`,
      aiCallsInsideServer: false,
    });
  };

  // Healthcheck dedicado do MCP (e rotas raiz apenas no modo standalone)
  app.get(includeRootHealth ? ["/", "/health", "/mcp/health"] : ["/mcp/health"], handleMcpHealth);

  // Endpoints OAuth 2.1 + PKCE + RFC 9728 + RFC 8414 + RFC 7591 na raiz do domínio
  app.use(createOAuthRouter());

  // Endpoint MCP único (Streamable HTTP stateless)
  const mcpJsonParser = express.json({ limit: "256kb" });

  app.post(
    "/mcp",
    validateOriginMiddleware,
    mcpJsonParser,
    requireMcpAuthMiddleware,
    async (req: McpAuthenticatedRequest, res: Response) => {
      const principal = req.principal;
      if (!principal) {
        res.status(401).json({ error: "unauthorized" });
        return;
      }

      const server = createFocusMcpServer(principal);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // Modo stateless: resiliente a cold starts no Render
      });

      res.on("close", () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (err: any) {
        console.error(
          JSON.stringify({
            level: "error",
            event: "mcp_http_request_failed",
            uid: principal.uid,
            reason: err?.message || "unknown",
          })
        );
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal MCP server error" },
            id: null,
          });
        }
      }
    }
  );

  // Em modo stateless Streamable HTTP, GET e DELETE em /mcp retornam 405 Method Not Allowed conforme a spec MCP
  app.get("/mcp", validateOriginMiddleware, (_req, res) => {
    res.status(405).setHeader("Allow", "POST, OPTIONS").json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed: server runs in stateless Streamable HTTP mode (use POST /mcp).",
      },
      id: null,
    });
  });

  app.delete("/mcp", validateOriginMiddleware, (_req, res) => {
    res.status(405).setHeader("Allow", "POST, OPTIONS").json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed: stateless mode does not maintain server-side sessions.",
      },
      id: null,
    });
  });
}

export function createHttpApp(): Express {
  const app = express();
  mountMcpRoutes(app, { includeRootHealth: true });
  return app;
}
