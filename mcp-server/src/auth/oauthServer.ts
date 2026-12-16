import crypto from "crypto";
import express, { type Request, type Response, type Router } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { getEnv } from "../config/env.js";
import { getFirebaseServices } from "../config/firebase.js";
import { sha256Hex } from "./apiTokens.js";
import { signOAuthAccessToken } from "./jwt.js";
import { checkIpRateLimit } from "../security/rateLimiter.js";
import type { McpScope } from "../types/auth.js";

/**
 * Implementação OAuth 2.1 + PKCE (S256) + RFC 9728 + RFC 8414 + RFC 7591
 * para conectores remotos (Claude Custom Connectors, ChatGPT Connectors, MCP Inspector).
 * Autentica o usuário usando a conta real do Nexus Focus (Firebase Auth).
 */

interface RegisteredOAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  created_at: number;
}

function isAllowedRedirectUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri);
    if (parsed.username || parsed.password || parsed.hash) return false;
    if (parsed.protocol === "https:") return true;
    // OAuth 2.1 permite loopback HTTP apenas para clientes nativos/CLI locais
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
    ) {
      return true;
    }
    // Schemes nativos controlados (Cursor / VS Code)
    if (parsed.protocol === "cursor:" || parsed.protocol === "vscode:") {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function computePkceS256Challenge(codeVerifier: string): string {
  return crypto.createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseScopes(rawScope: string | undefined): McpScope[] {
  if (!rawScope || !rawScope.trim()) {
    return ["mcp:read", "mcp:write"];
  }
  const parsed: McpScope[] = [];
  for (const token of rawScope.split(/[\s,]+/)) {
    if ((token === "mcp:read" || token === "mcp:write") && !parsed.includes(token)) {
      parsed.push(token);
    }
  }
  return parsed.length > 0 ? parsed : ["mcp:read"];
}

export function createOAuthRouter(): Router {
  const router = express.Router();
  router.use(express.urlencoded({ extended: false }));
  router.use(express.json());

  // Rate limit por IP em todas as rotas de OAuth / Discovery
  router.use((req: Request, res: Response, next) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const rl = checkIpRateLimit(ip, "oauth", 40);
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ error: "slow_down", error_description: "Too many OAuth requests. Please retry shortly." });
      return;
    }
    next();
  });

  // 1. OAuth 2.0 Protected Resource Metadata (RFC 9728)
  const handleProtectedResourceMetadata = (_req: Request, res: Response) => {
    const env = getEnv();
    res.json({
      resource: `${env.publicUrlNormalized}/mcp`,
      authorization_servers: [env.publicUrlNormalized],
      scopes_supported: ["mcp:read", "mcp:write"],
      bearer_methods_supported: ["header"],
      resource_documentation: `${env.publicUrlNormalized}/`,
    });
  };

  router.get("/.well-known/oauth-protected-resource", handleProtectedResourceMetadata);
  router.get("/.well-known/oauth-protected-resource/mcp", handleProtectedResourceMetadata);

  // 2. OAuth 2.0 Authorization Server Metadata (RFC 8414)
  router.get("/.well-known/oauth-authorization-server", (_req: Request, res: Response) => {
    const env = getEnv();
    const base = env.publicUrlNormalized;
    res.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      scopes_supported: ["mcp:read", "mcp:write"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
    });
  });

  // 3. Dynamic Client Registration (RFC 7591) — usado por Claude e ChatGPT automaticamente
  router.post("/oauth/register", async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const redirectUrisRaw = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (redirectUrisRaw.length === 0 || redirectUrisRaw.length > 10) {
        res.status(400).json({
          error: "invalid_redirect_uri",
          error_description: "At least one valid redirect_uri is required.",
        });
        return;
      }

      const redirectUris: string[] = [];
      for (const u of redirectUrisRaw) {
        if (typeof u !== "string" || !isAllowedRedirectUri(u)) {
          res.status(400).json({
            error: "invalid_redirect_uri",
            error_description: `Disallowed redirect_uri: ${String(u)}`,
          });
          return;
        }
        redirectUris.push(u);
      }

      const clientId = `nfmcp_client_${crypto.randomBytes(12).toString("hex")}`;
      const clientName =
        typeof body.client_name === "string" && body.client_name.trim()
          ? body.client_name.trim().slice(0, 80)
          : "Cliente MCP Externo";

      const clientDoc: RegisteredOAuthClient = {
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        created_at: Math.floor(Date.now() / 1000),
      };

      const { db } = getFirebaseServices();
      await db.collection("mcp_oauth_clients").doc(clientId).set({
        ...clientDoc,
        createdAt: FieldValue.serverTimestamp(),
      });

      res.status(201).json(clientDoc);
    } catch (err: any) {
      res.status(500).json({ error: "server_error", error_description: "Failed to register OAuth client." });
    }
  });

  // 4. Authorization Endpoint (GET /oauth/authorize) — Tela de Login Firebase Auth & Consentimento
  router.get("/oauth/authorize", async (req: Request, res: Response) => {
    const clientId = String(req.query.client_id || "").trim();
    const redirectUri = String(req.query.redirect_uri || "").trim();
    const responseType = String(req.query.response_type || "").trim();
    const state = String(req.query.state || "");
    const codeChallenge = String(req.query.code_challenge || "").trim();
    const codeChallengeMethod = String(req.query.code_challenge_method || "").trim();
    const requestedScopes = parseScopes(typeof req.query.scope === "string" ? req.query.scope : undefined);

    if (!clientId || !redirectUri || !isAllowedRedirectUri(redirectUri)) {
      res.status(400).send("Parâmetros OAuth inválidos: client_id ou redirect_uri ausente/não permitido.");
      return;
    }

    if (responseType !== "code") {
      res.status(400).send("OAuth 2.1 exige response_type=code.");
      return;
    }

    if (!codeChallenge || codeChallengeMethod !== "S256") {
      res.status(400).send("OAuth 2.1 exige PKCE com code_challenge_method=S256.");
      return;
    }

    const { db } = getFirebaseServices();
    const clientSnap = await db.collection("mcp_oauth_clients").doc(clientId).get();
    if (!clientSnap.exists) {
      res.status(400).send("Cliente OAuth não registrado. Execute Dynamic Client Registration primeiro.");
      return;
    }

    const clientData = clientSnap.data() as RegisteredOAuthClient;
    if (!clientData.redirect_uris.includes(redirectUri)) {
      res.status(400).send("redirect_uri não corresponde ao registro do cliente.");
      return;
    }

    const env = getEnv();
    if (!env.FIREBASE_WEB_API_KEY) {
      res.status(503).send("FIREBASE_WEB_API_KEY não configurada no servidor MCP para login OAuth interativo.");
      return;
    }

    const firebaseClientConfigJson = JSON.stringify({
      apiKey: env.FIREBASE_WEB_API_KEY,
      authDomain: env.FIREBASE_WEB_AUTH_DOMAIN,
      projectId: env.FIREBASE_PROJECT_ID,
    });

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("X-Frame-Options", "DENY");
    res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Conectar IA • Nexus Focus</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; }
    body { background: #111111; color: #ffffff; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { width: 100%; max-width: 420px; background: #1a1a1a; border: 1px solid #2a2a2a; border-radius: 20px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.6); }
    .badge { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #a1a1aa; background: #262626; padding: 4px 10px; border-radius: 999px; margin-bottom: 14px; }
    h1 { font-size: 20px; font-weight: 800; margin-bottom: 6px; }
    p.sub { font-size: 13px; color: #afafaf; line-height: 1.5; margin-bottom: 20px; }
    .client-box { background: #141414; border: 1px solid #2a2a2a; border-radius: 12px; padding: 12px 14px; margin-bottom: 18px; font-size: 13px; }
    .client-box strong { color: #fff; }
    .scopes { margin-bottom: 18px; display: flex; flex-direction: column; gap: 8px; }
    .scope-item { display: flex; align-items: flex-start; gap: 10px; font-size: 13px; color: #d4d4d8; background: #141414; padding: 10px 12px; border-radius: 10px; border: 1px solid #262626; }
    input[type="email"], input[type="password"] { width: 100%; padding: 11px 13px; border-radius: 10px; border: 1px solid #333; background: #111; color: #fff; font-size: 14px; margin-bottom: 10px; }
    button { width: 100%; padding: 12px; border-radius: 12px; border: none; font-weight: 700; font-size: 14px; cursor: pointer; transition: opacity 0.15s; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-primary { background: #ffffff; color: #111111; margin-top: 4px; }
    .btn-google { background: #262626; color: #ffffff; border: 1px solid #3a3a3a; margin-bottom: 14px; }
    .divider { text-align: center; font-size: 11px; color: #71717a; margin: 10px 0 14px; text-transform: uppercase; letter-spacing: 0.08em; }
    .err { background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.35); color: #fca5a5; padding: 10px 12px; border-radius: 10px; font-size: 12px; margin-bottom: 14px; display: none; }
    .user-pill { display: none; align-items: center; justify-content: space-between; background: #141414; border: 1px solid #2e2e2e; padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-bottom: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Nexus Focus • OAuth 2.1 MCP</span>
    <h1>Autorizar Assistente IA</h1>
    <p class="sub">Conecte sua conta do Nexus Focus para gerenciar agenda, tarefas, projetos e finanças conversando.</p>

    <div class="client-box">
      Aplicação solicitante: <strong>${escapeHtml(clientData.client_name)}</strong>
    </div>

    <div id="errorBox" class="err"></div>

    <div id="authSection">
      <button type="button" id="googleBtn" class="btn-google">Entrar com Google</button>
      <div class="divider">ou e-mail da conta Focus</div>
      <input type="email" id="emailInput" placeholder="Seu e-mail" autocomplete="email" />
      <input type="password" id="passInput" placeholder="Sua senha" autocomplete="current-password" />
      <button type="button" id="emailBtn" class="btn-primary">Entrar na conta</button>
    </div>

    <div id="consentSection" style="display:none;">
      <div id="userPill" class="user-pill">
        <span id="userEmailLabel"></span>
      </div>
      <div class="scopes">
        <label class="scope-item">
          <input type="checkbox" id="scopeRead" checked disabled />
          <span><strong>Leitura (mcp:read)</strong> — Consultar tarefas, agenda, projetos e resumos financeiros.</span>
        </label>
        <label class="scope-item">
          <input type="checkbox" id="scopeWrite" ${requestedScopes.includes("mcp:write") ? "checked" : ""} />
          <span><strong>Escrita (mcp:write)</strong> — Criar, concluir e editar tarefas, eventos e lançamentos.</span>
        </label>
      </div>
      <button type="button" id="approveBtn" class="btn-primary">Autorizar Conexão</button>
    </div>
  </div>

  <script type="module">
    import { initializeApp } from "https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js";
    import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js";

    const app = initializeApp(${firebaseClientConfigJson});
    const auth = getAuth(app);
    const errorBox = document.getElementById("errorBox");
    const authSection = document.getElementById("authSection");
    const consentSection = document.getElementById("consentSection");
    const userPill = document.getElementById("userPill");
    const userEmailLabel = document.getElementById("userEmailLabel");

    function showError(msg) {
      errorBox.textContent = msg;
      errorBox.style.display = "block";
    }

    onAuthStateChanged(auth, (user) => {
      if (user) {
        authSection.style.display = "none";
        consentSection.style.display = "block";
        userPill.style.display = "flex";
        userEmailLabel.textContent = user.email || "Conta autenticada";
      }
    });

    document.getElementById("googleBtn").addEventListener("click", async () => {
      errorBox.style.display = "none";
      try {
        await signInWithPopup(auth, new GoogleAuthProvider());
      } catch (e) {
        showError("Falha no login Google: " + (e.message || "tente por e-mail e senha."));
      }
    });

    document.getElementById("emailBtn").addEventListener("click", async () => {
      errorBox.style.display = "none";
      const email = document.getElementById("emailInput").value.trim();
      const pass = document.getElementById("passInput").value;
      if (!email || !pass) return showError("Informe e-mail e senha.");
      try {
        await signInWithEmailAndPassword(auth, email, pass);
      } catch (e) {
        showError("Credenciais inválidas ou erro ao autenticar.");
      }
    });

    document.getElementById("approveBtn").addEventListener("click", async () => {
      const btn = document.getElementById("approveBtn");
      btn.disabled = true;
      errorBox.style.display = "none";
      try {
        const user = auth.currentUser;
        if (!user) throw new Error("Faça login primeiro.");
        const idToken = await user.getIdToken(true);
        const scopes = ["mcp:read"];
        if (document.getElementById("scopeWrite").checked) scopes.push("mcp:write");

        const res = await fetch("/oauth/authorize/decision", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firebaseIdToken: idToken,
            client_id: ${JSON.stringify(clientId)},
            redirect_uri: ${JSON.stringify(redirectUri)},
            state: ${JSON.stringify(state)},
            code_challenge: ${JSON.stringify(codeChallenge)},
            code_challenge_method: "S256",
            scopes
          })
        });
        const data = await res.json();
        if (!res.ok || !data.redirectTo) {
          throw new Error(data.error_description || "Falha ao emitir código OAuth.");
        }
        window.location.assign(data.redirectTo);
      } catch (e) {
        btn.disabled = false;
        showError(e.message || "Erro ao aprovar autorização.");
      }
    });
  </script>
</body>
</html>`);
  });

  // 5. Consent Decision Endpoint (POST /oauth/authorize/decision)
  router.post("/oauth/authorize/decision", async (req: Request, res: Response) => {
    try {
      const {
        firebaseIdToken,
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
        scopes: rawScopes,
      } = req.body || {};

      if (!firebaseIdToken || typeof firebaseIdToken !== "string") {
        res.status(401).json({ error: "access_denied", error_description: "Firebase ID Token ausente." });
        return;
      }

      if (!clientId || !redirectUri || codeChallengeMethod !== "S256" || !codeChallenge) {
        res.status(400).json({ error: "invalid_request", error_description: "Parâmetros PKCE ou client inválidos." });
        return;
      }

      const { auth, db } = getFirebaseServices();
      const decoded = await auth.verifyIdToken(firebaseIdToken);
      const uid = decoded.uid;

      const clientSnap = await db.collection("mcp_oauth_clients").doc(String(clientId)).get();
      if (!clientSnap.exists) {
        res.status(400).json({ error: "invalid_client", error_description: "Client OAuth não encontrado." });
        return;
      }

      const clientData = clientSnap.data() as RegisteredOAuthClient;
      if (!clientData.redirect_uris.includes(String(redirectUri))) {
        res.status(400).json({ error: "invalid_redirect_uri", error_description: "redirect_uri não autorizado." });
        return;
      }

      const scopes: McpScope[] = ["mcp:read"];
      if (Array.isArray(rawScopes) && rawScopes.includes("mcp:write")) {
        scopes.push("mcp:write");
      }

      const rawAuthCode = crypto.randomBytes(32).toString("base64url");
      const codeHash = sha256Hex(rawAuthCode);
      const expiresAtMs = Date.now() + 5 * 60 * 1000; // 5 minutos

      await db.collection("mcp_oauth_codes").doc(codeHash).set({
        uid,
        clientId: String(clientId),
        redirectUri: String(redirectUri),
        codeChallenge: String(codeChallenge),
        scopes,
        expiresAtMs,
        createdAt: FieldValue.serverTimestamp(),
      });

      const targetUrl = new URL(String(redirectUri));
      targetUrl.searchParams.set("code", rawAuthCode);
      if (typeof state === "string" && state.length > 0) {
        targetUrl.searchParams.set("state", state);
      }

      res.json({ redirectTo: targetUrl.toString() });
    } catch (err: any) {
      res.status(401).json({
        error: "access_denied",
        error_description: "Não foi possível validar a sessão do Nexus Focus.",
      });
    }
  });

  // 6. Token Endpoint (POST /oauth/token) — Authorization Code + PKCE S256 & Refresh Token Rotation
  router.post("/oauth/token", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");

    try {
      const grantType = String(req.body?.grant_type || "").trim();
      const { db } = getFirebaseServices();

      if (grantType === "authorization_code") {
        const code = String(req.body?.code || "").trim();
        const codeVerifier = String(req.body?.code_verifier || "").trim();
        const clientId = String(req.body?.client_id || "").trim();
        const redirectUri = String(req.body?.redirect_uri || "").trim();

        if (!code || !codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) {
          res.status(400).json({
            error: "invalid_request",
            error_description: "code e code_verifier PKCE válido (43..128 chars) são obrigatórios.",
          });
          return;
        }

        const codeHash = sha256Hex(code);
        const codeRef = db.collection("mcp_oauth_codes").doc(codeHash);
        const codeSnap = await codeRef.get();

        if (!codeSnap.exists) {
          res.status(400).json({ error: "invalid_grant", error_description: "Authorization code inválido ou já utilizado." });
          return;
        }

        // Uso único estrito: apaga imediatamente antes de emitir tokens
        const codeData = codeSnap.data() || {};
        await codeRef.delete();

        if (typeof codeData.expiresAtMs !== "number" || codeData.expiresAtMs < Date.now()) {
          res.status(400).json({ error: "invalid_grant", error_description: "Authorization code expirado." });
          return;
        }

        if (clientId && codeData.clientId !== clientId) {
          res.status(400).json({ error: "invalid_grant", error_description: "client_id divergente do código." });
          return;
        }

        if (redirectUri && codeData.redirectUri !== redirectUri) {
          res.status(400).json({ error: "invalid_grant", error_description: "redirect_uri divergente do código." });
          return;
        }

        const computedChallenge = computePkceS256Challenge(codeVerifier);
        if (!timingSafeStringEqual(computedChallenge, String(codeData.codeChallenge || ""))) {
          res.status(400).json({ error: "invalid_grant", error_description: "Falha na verificação PKCE S256." });
          return;
        }

        const scopes: McpScope[] = Array.isArray(codeData.scopes) ? codeData.scopes : ["mcp:read"];
        const resolvedClientId = String(codeData.clientId);
        const uid = String(codeData.uid);

        const { accessToken, expiresIn } = signOAuthAccessToken({
          uid,
          clientId: resolvedClientId,
          scopes,
        });

        const rawRefreshToken = `nfmcp_rt_${crypto.randomBytes(32).toString("base64url")}`;
        const refreshHash = sha256Hex(rawRefreshToken);

        await db.collection("mcp_oauth_refresh_tokens").doc(refreshHash).set({
          uid,
          clientId: resolvedClientId,
          scopes,
          expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 dias
          createdAt: FieldValue.serverTimestamp(),
        });

        res.json({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: expiresIn,
          refresh_token: rawRefreshToken,
          scope: scopes.join(" "),
        });
        return;
      }

      if (grantType === "refresh_token") {
        const rawRefreshToken = String(req.body?.refresh_token || "").trim();
        if (!rawRefreshToken) {
          res.status(400).json({ error: "invalid_request", error_description: "refresh_token ausente." });
          return;
        }

        const oldHash = sha256Hex(rawRefreshToken);
        const oldRef = db.collection("mcp_oauth_refresh_tokens").doc(oldHash);
        const oldSnap = await oldRef.get();

        if (!oldSnap.exists) {
          res.status(400).json({ error: "invalid_grant", error_description: "Refresh token inválido ou já rotacionado." });
          return;
        }

        const rtData = oldSnap.data() || {};
        // Rotação obrigatória OAuth 2.1: invalida o refresh token usado imediatamente
        await oldRef.delete();

        if (typeof rtData.expiresAtMs !== "number" || rtData.expiresAtMs < Date.now()) {
          res.status(400).json({ error: "invalid_grant", error_description: "Refresh token expirado." });
          return;
        }

        const uid = String(rtData.uid);
        const clientId = String(rtData.clientId);
        const scopes: McpScope[] = Array.isArray(rtData.scopes) ? rtData.scopes : ["mcp:read"];

        const { accessToken, expiresIn } = signOAuthAccessToken({
          uid,
          clientId,
          scopes,
        });

        const newRefreshToken = `nfmcp_rt_${crypto.randomBytes(32).toString("base64url")}`;
        await db.collection("mcp_oauth_refresh_tokens").doc(sha256Hex(newRefreshToken)).set({
          uid,
          clientId,
          scopes,
          expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000,
          createdAt: FieldValue.serverTimestamp(),
        });

        res.json({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: expiresIn,
          refresh_token: newRefreshToken,
          scope: scopes.join(" "),
        });
        return;
      }

      res.status(400).json({ error: "unsupported_grant_type", error_description: "Use authorization_code ou refresh_token." });
    } catch {
      res.status(500).json({ error: "server_error", error_description: "Erro interno ao emitir token OAuth." });
    }
  });

  // 7. Token Revocation (RFC 7009)
  router.post("/oauth/revoke", async (req: Request, res: Response) => {
    try {
      const token = String(req.body?.token || "").trim();
      if (token && token.startsWith("nfmcp_rt_")) {
        const { db } = getFirebaseServices();
        await db.collection("mcp_oauth_refresh_tokens").doc(sha256Hex(token)).delete();
      }
      res.status(200).json({ revoked: true });
    } catch {
      res.status(200).json({ revoked: true });
    }
  });

  return router;
}
