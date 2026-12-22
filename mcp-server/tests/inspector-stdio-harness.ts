import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { setFirebaseServicesForTesting } from "../src/config/firebase.js";
import { generatePersonalApiTokenString, verifyPersonalApiToken } from "../src/auth/apiTokens.js";
import { createFocusMcpServer } from "../src/server.js";
import { createMockFirebaseServices } from "./helpers/inMemoryFirestore.js";

/**
 * Harness isolado em memória para validação E2E real com o CLI oficial do MCP Inspector
 * (`npx @modelcontextprotocol/inspector --cli ...`) sem tocar no Firestore de produção.
 */
async function runInspectorHarness() {
  process.env.NODE_ENV = "test";
  process.env.MCP_JWT_SECRET = "inspector_harness_secret_minimum_32_characters!!";

  const { mockDb, services } = createMockFirebaseServices();
  setFirebaseServicesForTesting(services);

  const generated = generatePersonalApiTokenString("inspector_demo_user");
  await mockDb
    .collection("users")
    .doc("inspector_demo_user")
    .collection("mcp_tokens")
    .doc(generated.tokenId)
    .set({
      id: generated.tokenId,
      uid: "inspector_demo_user",
      name: "MCP Inspector E2E",
      tokenHash: generated.tokenHash,
      scopes: ["mcp:read", "mcp:write"],
      revoked: false,
    });

  await mockDb
    .collection("users")
    .doc("inspector_demo_user")
    .collection("tasks")
    .doc("seed_task_1")
    .set({
      id: "seed_task_1",
      title: "Revisar metas trimestrais no Nexus Focus",
      priority: "high",
      deadline: "2026-12-02",
      dueDate: "2026-12-02",
      completed: false,
    });

  const principal = await verifyPersonalApiToken(generated.rawToken);
  const server = createFocusMcpServer(principal);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

runInspectorHarness().catch((err) => {
  console.error("Inspector harness error:", err);
  process.exit(1);
});
