import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setFirebaseServicesForTesting } from "../src/config/firebase.js";
import { resetEnvCacheForTests } from "../src/config/env.js";
import { resetRateLimiterForTests } from "../src/security/rateLimiter.js";
import { createHttpApp } from "../src/httpApp.js";
import { createMockFirebaseServices, InMemoryFirestore } from "./helpers/inMemoryFirestore.js";

describe("Nexus Focus MCP — Streamable HTTP & OAuth 2.1 PKCE End-to-End", () => {
  let httpServer: HttpServer;
  let baseUrl = "";
  let mockDb: InMemoryFirestore;

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.MCP_JWT_SECRET = "e2e_super_strong_jwt_secret_minimum_32_bytes_ok!";
    process.env.FIREBASE_WEB_API_KEY = "AIzaSyMockPublicWebKeyForOAuthScreen";

    const created = createMockFirebaseServices();
    mockDb = created.mockDb;
    setFirebaseServicesForTesting(created.services);

    // Inicia servidor em porta efêmera e sincroniza MCP_PUBLIC_URL
    const tempApp = createHttpApp();
    await new Promise<void>((resolve) => {
      httpServer = tempApp.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = httpServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 3001;
    baseUrl = `http://127.0.0.1:${port}`;

    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    process.env.MCP_PUBLIC_URL = baseUrl;
    process.env.MCP_ALLOWED_ORIGINS = `https://claude.ai,https://chatgpt.com,${baseUrl}`;
    resetEnvCacheForTests();
    resetRateLimiterForTests();

    const app = createHttpApp();
    await new Promise<void>((resolve) => {
      httpServer = app.listen(port, "127.0.0.1", () => resolve());
    });
  });

  after(async () => {
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it("serves RFC 9728 Protected Resource Metadata, RFC 8414 Auth Metadata, and blocks unauthenticated or DNS-rebinding requests", async () => {
    // 1. RFC 9728 discovery
    const prmRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
    assert.equal(prmRes.status, 200);
    const prm = await prmRes.json();
    assert.equal(prm.resource, `${baseUrl}/mcp`);
    assert.deepEqual(prm.authorization_servers, [baseUrl]);

    // 2. RFC 8414 discovery
    const asRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(asRes.status, 200);
    const asMeta = await asRes.json();
    assert.deepEqual(asMeta.code_challenge_methods_supported, ["S256"]);

    // 3. Unauthenticated /mcp returns 401 + WWW-Authenticate header
    const unauthRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
    });
    assert.equal(unauthRes.status, 401);
    const wwwAuth = unauthRes.headers.get("www-authenticate") || "";
    assert.match(wwwAuth, /resource_metadata=/);

    // 4. Query-string token passing is explicitly rejected (OAuth 2.1 rule)
    const queryTokenRes = await fetch(`${baseUrl}/mcp?access_token=secret`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
    });
    assert.equal(queryTokenRes.status, 400);

    // 5. Untrusted Origin header is blocked with 403 (DNS rebinding defense)
    const evilOriginRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil-attacker.example.com",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
    });
    assert.equal(evilOriginRes.status, 403);
  });

  it("completes full OAuth 2.1 DCR + PKCE S256 + Refresh Rotation and executes Streamable HTTP MCP session", async () => {
    // 1. Dynamic Client Registration (RFC 7591)
    const regRes = await fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude Custom Connector Test",
        redirect_uris: ["http://localhost:6274/oauth/callback"],
      }),
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    const clientId = regData.client_id;
    assert.ok(clientId.startsWith("nfmcp_client_"));

    // 2. PKCE S256 generation
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier, "ascii").digest("base64url");

    // 3. User approves consent with Firebase Auth ID Token
    const decisionRes = await fetch(`${baseUrl}/oauth/authorize/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firebaseIdToken: "mock_firebase_id_token_alice",
        client_id: clientId,
        redirect_uri: "http://localhost:6274/oauth/callback",
        state: "xyz_state_123",
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        scopes: ["mcp:read", "mcp:write"],
      }),
    });
    assert.equal(decisionRes.status, 200);
    const { redirectTo } = await decisionRes.json();
    const callbackUrl = new URL(redirectTo);
    const authCode = callbackUrl.searchParams.get("code")!;
    assert.equal(callbackUrl.searchParams.get("state"), "xyz_state_123");

    // 4. Token exchange with PKCE verifier
    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: authCode,
        code_verifier: codeVerifier,
        client_id: clientId,
        redirect_uri: "http://localhost:6274/oauth/callback",
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokenPayload = await tokenRes.json();
    assert.ok(tokenPayload.access_token);
    assert.ok(tokenPayload.refresh_token);

    // Reutilizar o mesmo authorization_code DEVE falhar (single-use)
    const replayRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: authCode,
        code_verifier: codeVerifier,
        client_id: clientId,
        redirect_uri: "http://localhost:6274/oauth/callback",
      }),
    });
    assert.equal(replayRes.status, 400);

    // 5. Refresh Token Rotation
    const refreshRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: tokenPayload.refresh_token,
      }),
    });
    assert.equal(refreshRes.status, 200);
    const rotated = await refreshRes.json();
    assert.notEqual(rotated.refresh_token, tokenPayload.refresh_token);

    // 6. Connect official StreamableHTTPClientTransport using the OAuth 2.1 access_token
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${rotated.access_token}`,
        },
      },
    });
    const mcpClient = new Client({ name: "e2e-streamable-client", version: "1.0.0" });
    await mcpClient.connect(transport);

    try {
      const created = await mcpClient.callTool({
        name: "create_task",
        arguments: {
          title: "Validar Streamable HTTP E2E",
          priority: "high",
          deadline: "2026-12-10",
        },
      });
      assert.ok(!created.isError);

      const catResource = await mcpClient.readResource({ uri: "focus://categories" });
      assert.ok(catResource.contents[0]!.text?.includes("Alimentação"));

      const prompt = await mcpClient.getPrompt({
        name: "plan_week",
        arguments: { startDate: "2026-12-01", dailyFocusHoursGoal: "4" },
      });
      assert.equal(prompt.messages.length, 1);

      const tasksSnap = mockDb.dumpCollectionPaths("users/user_alice/tasks");
      assert.equal(tasksSnap.length, 1);
    } finally {
      await mcpClient.close();
    }
  });
});
