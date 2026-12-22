import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mcpRoot = path.resolve(__dirname, "..");

describe("Nexus Focus MCP — Real Subprocess Stdio Transport E2E", () => {
  it("spawns stdio server subprocess cleanly (zero stdout noise) and executes tools/list + tools/call", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", path.join(mcpRoot, "tests", "inspector-stdio-harness.ts")],
      cwd: mcpRoot,
      stderr: "pipe",
    });

    const client = new Client({ name: "stdio-e2e-inspector-equiv", version: "1.0.0" });
    await client.connect(transport);

    try {
      const tools = await client.listTools();
      assert.equal(tools.tools.length, 21);

      const listRes = await client.callTool({
        name: "list_tasks",
        arguments: { status: "pending" },
      });
      assert.ok(!listRes.isError);
      const data = listRes.structuredContent as any;
      assert.equal(data.count, 1);
      assert.equal(data.tasks[0].title, "Revisar metas trimestrais no Nexus Focus");
    } finally {
      await client.close();
    }
  });
});
