import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getEnv } from "./config/env.js";
import { verifyPersonalApiToken } from "./auth/apiTokens.js";
import { createFocusMcpServer } from "./server.js";
import { createHttpApp } from "./httpApp.js";

function resolveTransportMode(): "stdio" | "http" {
  const args = process.argv.slice(2);
  if (args.includes("--stdio")) return "stdio";
  if (args.includes("--http")) return "http";
  const envMode = (process.env.MCP_TRANSPORT || "").trim().toLowerCase();
  if (envMode === "stdio") return "stdio";
  return "http";
}

async function startStdioMode(): Promise<void> {
  const env = getEnv();
  const rawToken = (env.NEXUS_MCP_TOKEN || "").trim();

  if (!rawToken) {
    console.error(
      "[Nexus Focus MCP] ERRO: Defina a variável de ambiente NEXUS_MCP_TOKEN (gerada em Mais > Conectar IA Externa no Nexus Focus) para iniciar em modo --stdio."
    );
    process.exit(1);
  }

  const principal = await verifyPersonalApiToken(rawToken);
  const server = createFocusMcpServer(principal);
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error(
    `[Nexus Focus MCP] Modo stdio ativo (escopos: ${Array.from(principal.scopes).join(", ")}).`
  );
}

async function startHttpMode(): Promise<void> {
  const env = getEnv();
  const app = createHttpApp();

  app.listen(env.PORT, () => {
    console.error(
      `[Nexus Focus MCP] Streamable HTTP ativo em http://0.0.0.0:${env.PORT}/mcp (public: ${env.publicUrlNormalized}/mcp)`
    );
  });
}

async function main(): Promise<void> {
  const mode = resolveTransportMode();
  if (mode === "stdio") {
    await startStdioMode();
  } else {
    await startHttpMode();
  }
}

main().catch((err) => {
  console.error("[Nexus Focus MCP] Falha fatal na inicialização:", err?.message || err);
  process.exit(1);
});
