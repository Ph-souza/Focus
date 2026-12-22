import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setFirebaseServicesForTesting } from "../src/config/firebase.js";
import { resetEnvCacheForTests } from "../src/config/env.js";
import { resetRateLimiterForTests } from "../src/security/rateLimiter.js";
import {
  generatePersonalApiTokenString,
  verifyPersonalApiToken,
} from "../src/auth/apiTokens.js";
import { createFocusMcpServer } from "../src/server.js";
import type { AuthenticatedPrincipal } from "../src/types/auth.js";
import { createMockFirebaseServices, InMemoryFirestore } from "./helpers/inMemoryFirestore.js";

process.env.NODE_ENV = "test";
process.env.MCP_JWT_SECRET = "test_secret_key_with_at_least_32_characters_long!!";
process.env.MCP_PUBLIC_URL = "http://localhost:3001";

async function connectTestClient(principal: AuthenticatedPrincipal) {
  const server = createFocusMcpServer(principal);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "nexus-test-client", version: "1.0.0" });

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("Nexus Focus MCP — Tools, Security, Scopes & Multi-Tenant Isolation", () => {
  let mockDb: InMemoryFirestore;

  beforeEach(() => {
    resetEnvCacheForTests();
    resetRateLimiterForTests();
    const created = createMockFirebaseServices();
    mockDb = created.mockDb;
    setFirebaseServicesForTesting(created.services);
  });

  it("exposes all 21 tools with annotations, 3 resources, and 3 prompts", async () => {
    const alice: AuthenticatedPrincipal = {
      uid: "user_alice",
      scopes: new Set(["mcp:read", "mcp:write"]),
      authMethod: "api_token",
      tokenId: "tok_1",
    };

    const { client, close } = await connectTestClient(alice);
    try {
      const toolsList = await client.listTools();
      assert.equal(toolsList.tools.length, 21);

      for (const tool of toolsList.tools) {
        assert.ok(tool.description && tool.description.length > 10, `Missing description on ${tool.name}`);
        assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
        assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
        assert.equal(typeof tool.annotations.destructiveHint, "boolean");
      }

      const resourcesList = await client.listResources();
      assert.equal(resourcesList.resources.length, 3);

      const promptsList = await client.listPrompts();
      assert.equal(promptsList.prompts.length, 3);
    } finally {
      await close();
    }
  });

  it("strictly isolates data per authenticated UID and writes PII-free audit logs", async () => {
    const alice: AuthenticatedPrincipal = {
      uid: "user_alice",
      scopes: new Set(["mcp:read", "mcp:write"]),
      authMethod: "api_token",
      tokenId: "tok_alice",
    };
    const bob: AuthenticatedPrincipal = {
      uid: "user_bob",
      scopes: new Set(["mcp:read", "mcp:write"]),
      authMethod: "api_token",
      tokenId: "tok_bob",
    };

    const aliceConn = await connectTestClient(alice);
    const bobConn = await connectTestClient(bob);

    try {
      // Alice cria tarefa, projeto, evento e transação
      const createdTask = await aliceConn.client.callTool({
        name: "create_task",
        arguments: {
          title: "Pagar fornecedor confidencial",
          priority: "high",
          deadline: "2026-12-05",
        },
      });
      assert.ok(!createdTask.isError);
      const aliceTaskId = (createdTask.structuredContent as any).task.id;

      await aliceConn.client.callTool({
        name: "create_transaction",
        arguments: {
          title: "Salário Confidencial Alice",
          amount: 12500.5,
          type: "income",
          category: "Salário",
          date: "2026-12-01",
        },
      });

      // Bob lista tarefas e transações: DEVE ver zero registros da Alice
      const bobTasks = await bobConn.client.callTool({
        name: "list_tasks",
        arguments: { status: "all" },
      });
      assert.equal((bobTasks.structuredContent as any).count, 0);

      const bobTxs = await bobConn.client.callTool({
        name: "list_transactions",
        arguments: {},
      });
      assert.equal((bobTxs.structuredContent as any).count, 0);

      // Bob tenta apagar ou concluir a tarefa da Alice pelo ID: DEVE falhar
      const bobStealDelete = await bobConn.client.callTool({
        name: "delete_task",
        arguments: { taskId: aliceTaskId, confirm: true },
      });
      assert.equal(bobStealDelete.isError, true);

      // Tarefa da Alice continua intacta e sincronizada com deadline + dueDate
      const rawAliceTask = mockDb.getRawDoc(`users/user_alice/tasks/${aliceTaskId}`);
      assert.ok(rawAliceTask);
      assert.equal(rawAliceTask.deadline, "2026-12-05");
      assert.equal(rawAliceTask.dueDate, "2026-12-05");

      // Verifica log de auditoria gravado para Alice SEM títulos/valores sensíveis
      const auditPaths = mockDb.dumpCollectionPaths("users/user_alice/mcp_audit_logs");
      assert.equal(auditPaths.length, 2);
      const firstAudit = mockDb.getRawDoc(auditPaths[0]!)!;
      const serializedAudit = JSON.stringify(firstAudit);
      assert.ok(!serializedAudit.includes("fornecedor confidencial"));
      assert.ok(!serializedAudit.includes("12500"));
      assert.equal(firstAudit.uid, "user_alice");
    } finally {
      await aliceConn.close();
      await bobConn.close();
    }
  });

  it("enforces read vs write scopes and explicit confirmation gates", async () => {
    const readOnlyPrincipal: AuthenticatedPrincipal = {
      uid: "user_alice",
      scopes: new Set(["mcp:read"]),
      authMethod: "api_token",
      tokenId: "tok_ro",
    };
    const rwPrincipal: AuthenticatedPrincipal = {
      uid: "user_alice",
      scopes: new Set(["mcp:read", "mcp:write"]),
      authMethod: "api_token",
      tokenId: "tok_rw",
    };

    const roConn = await connectTestClient(readOnlyPrincipal);
    const rwConn = await connectTestClient(rwPrincipal);

    try {
      // Escopo mcp:read bloqueia qualquer escrita
      const deniedWrite = await roConn.client.callTool({
        name: "create_task",
        arguments: { title: "Tentativa sem escopo" },
      });
      assert.equal(deniedWrite.isError, true);
      assert.match((deniedWrite.content as any)[0].text, /mcp:write/);

      // Escopo mcp:write cria tarefa normalmente
      const created = await rwConn.client.callTool({
        name: "create_task",
        arguments: { title: "Tarefa para testar confirmação" },
      });
      const taskId = (created.structuredContent as any).task.id;

      // Exclusão sem confirm=true é bloqueada
      const unconfirmedDelete = await rwConn.client.callTool({
        name: "delete_task",
        arguments: { taskId, confirm: false },
      });
      assert.equal(unconfirmedDelete.isError, true);
      assert.match((unconfirmedDelete.content as any)[0].text, /confirm=true/);

      // Exclusão em massa sem confirm=true também é bloqueada
      const unconfirmedBulk = await rwConn.client.callTool({
        name: "bulk_update_tasks",
        arguments: { taskIds: [taskId], operation: "complete", confirm: false },
      });
      assert.equal(unconfirmedBulk.isError, true);

      // Exclusão com confirm=true funciona
      const confirmedDelete = await rwConn.client.callTool({
        name: "delete_task",
        arguments: { taskId, confirm: true },
      });
      assert.ok(!confirmedDelete.isError);
    } finally {
      await roConn.close();
      await rwConn.close();
    }
  });

  it("computes free calendar slots, project stats, family ledger verification, and daily summary", async () => {
    const alice: AuthenticatedPrincipal = {
      uid: "user_alice",
      scopes: new Set(["mcp:read", "mcp:write"]),
      authMethod: "oauth",
      clientId: "claude_connector",
    };

    const conn = await connectTestClient(alice);
    try {
      // Cria projeto e tarefa vinculada
      const projRes = await conn.client.callTool({
        name: "create_project",
        arguments: {
          name: "Lançamento SaaS 2027",
          category: "Trabalho",
          deadline: "2026-12-31",
        },
      });
      const projectId = (projRes.structuredContent as any).project.id;

      const tRes = await conn.client.callTool({
        name: "create_task",
        arguments: {
          title: "Preparar pitch deck",
          priority: "high",
          deadline: "2026-12-02",
          projectId,
        },
      });
      const taskId = (tRes.structuredContent as any).task.id;
      await conn.client.callTool({ name: "complete_task", arguments: { taskId } });

      const projTasks = await conn.client.callTool({
        name: "get_project_tasks",
        arguments: { projectId },
      });
      assert.equal((projTasks.structuredContent as any).project.stats.progressPercent, 100);

      // Cria 2 eventos em 2026-12-02: 09:00 (60m) e 14:00 (90m)
      await conn.client.callTool({
        name: "create_event",
        arguments: {
          title: "Daily Standup",
          date: "2026-12-02",
          time: "09:00",
          durationMinutes: 60,
          category: "Trabalho",
        },
      });
      await conn.client.callTool({
        name: "create_event",
        arguments: {
          title: "Reunião Cliente",
          date: "2026-12-02",
          time: "14:00",
          durationMinutes: 90,
          category: "Trabalho",
        },
      });

      const slotsRes = await conn.client.callTool({
        name: "find_free_slots",
        arguments: {
          startDate: "2026-12-02",
          workdayStart: "08:00",
          workdayEnd: "18:00",
          minSlotMinutes: 30,
        },
      });
      const slots = (slotsRes.structuredContent as any).freeSlots;
      assert.deepEqual(
        slots.map((s: any) => `${s.startTime}-${s.endTime}`),
        ["08:00-09:00", "10:00-14:00", "15:30-18:00"]
      );

      // Finanças no mês 2026-12
      await conn.client.callTool({
        name: "create_transaction",
        arguments: {
          title: "Cliente Enterprise",
          amount: 8000,
          type: "income",
          category: "Venda",
          date: "2026-12-01",
        },
      });
      await conn.client.callTool({
        name: "create_transaction",
        arguments: {
          title: "Infraestrutura Cloud",
          amount: 450,
          type: "expense",
          category: "Serviços",
          date: "2026-12-02",
        },
      });

      // Tentar usar cofre familiar sem pertencer a um -> bloqueado
      const unauthorizedFamily = await conn.client.callTool({
        name: "create_transaction",
        arguments: {
          title: "Mercado",
          amount: 200,
          type: "expense",
          category: "Mercado",
          date: "2026-12-02",
          ledger: "family",
        },
      });
      assert.equal(unauthorizedFamily.isError, true);

      // Resumo executivo do dia
      const daySummary = await conn.client.callTool({
        name: "get_agenda_and_day_summary",
        arguments: { period: "day", referenceDate: "2026-12-02" },
      });
      const summaryData = daySummary.structuredContent as any;
      assert.equal(summaryData.agenda.totalEvents, 2);
      assert.equal(summaryData.monthFinancialSnapshot.netBalance, 7550);
    } finally {
      await conn.close();
    }
  });

  it("verifies hashed Personal API Tokens with timingSafeEqual and honors revocation", async () => {
    const generated = generatePersonalApiTokenString("user_alice");

    await mockDb
      .collection("users")
      .doc("user_alice")
      .collection("mcp_tokens")
      .doc(generated.tokenId)
      .set({
        id: generated.tokenId,
        uid: "user_alice",
        name: "Cursor Local",
        tokenHash: generated.tokenHash,
        scopes: ["mcp:read", "mcp:write"],
        revoked: false,
      });

    const verified = await verifyPersonalApiToken(generated.rawToken);
    assert.equal(verified.uid, "user_alice");
    assert.ok(verified.scopes.has("mcp:write"));

    // Adulterar 1 caractere do segredo -> rejeitado
    const tampered = generated.rawToken.slice(0, -1) + (generated.rawToken.endsWith("a") ? "b" : "a");
    await assert.rejects(() => verifyPersonalApiToken(tampered));

    // Revogar o token -> rejeitado imediatamente
    await mockDb
      .collection("users")
      .doc("user_alice")
      .collection("mcp_tokens")
      .doc(generated.tokenId)
      .set({ revoked: true }, { merge: true });

    await assert.rejects(() => verifyPersonalApiToken(generated.rawToken));
  });
});
