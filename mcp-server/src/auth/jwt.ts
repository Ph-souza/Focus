import crypto from "crypto";
import { getEnv } from "../config/env.js";
import { McpAuthError, type AuthenticatedPrincipal, type McpScope } from "../types/auth.js";

interface McpJwtPayload {
  iss: string;
  sub: string;
  aud: string;
  scope: string;
  client_id: string;
  jti: string;
  iat: number;
  exp: number;
}

function getJwtSecret(): Buffer {
  const env = getEnv();
  if (env.MCP_JWT_SECRET && env.MCP_JWT_SECRET.length >= 32) {
    return Buffer.from(env.MCP_JWT_SECRET, "utf8");
  }
  if (env.FIREBASE_SERVICE_ACCOUNT_KEY && env.FIREBASE_SERVICE_ACCOUNT_KEY.length >= 32) {
    return crypto
      .createHmac("sha256", "nexus-focus-mcp-oauth-jwt-v1")
      .update(env.FIREBASE_SERVICE_ACCOUNT_KEY, "utf8")
      .digest();
  }
  throw new Error(
    "MCP_JWT_SECRET não configurado ou menor que 32 caracteres. Configure uma chave forte nas variáveis de ambiente."
  );
}

function base64UrlEncodeJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

export function signOAuthAccessToken(params: {
  uid: string;
  clientId: string;
  scopes: McpScope[];
  expiresInSeconds?: number;
}): { accessToken: string; expiresIn: number; expiresAtEpochSec: number } {
  const env = getEnv();
  const secret = getJwtSecret();
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresIn = params.expiresInSeconds ?? 3600;
  const expiresAtEpochSec = nowSec + expiresIn;

  const header = { alg: "HS256", typ: "at+jwt" };
  const payload: McpJwtPayload = {
    iss: env.publicUrlNormalized,
    sub: params.uid,
    aud: `${env.publicUrlNormalized}/mcp`,
    scope: params.scopes.join(" "),
    client_id: params.clientId,
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: expiresAtEpochSec,
  };

  const signingInput = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(payload)}`;
  const sig = crypto.createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");

  return {
    accessToken: `${signingInput}.${sig}`,
    expiresIn,
    expiresAtEpochSec,
  };
}

export function verifyOAuthAccessToken(token: string): AuthenticatedPrincipal & { expiresAtEpochSec: number } {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new McpAuthError("Access token JWT malformado.", 401, "unauthorized");
  }

  const [encodedHeader, encodedPayload, encodedSig] = parts as [string, string, string];
  const secret = getJwtSecret();
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(signingInput, "utf8").digest();

  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(encodedSig, "base64url");
  } catch {
    throw new McpAuthError("Assinatura JWT inválida.", 401, "unauthorized");
  }

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    throw new McpAuthError("Assinatura do access token inválida.", 401, "unauthorized");
  }

  let header: any;
  let payload: McpJwtPayload;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new McpAuthError("Payload do access token inválido.", 401, "unauthorized");
  }

  if (header?.alg !== "HS256") {
    throw new McpAuthError("Algoritmo JWT não suportado.", 401, "unauthorized");
  }

  const env = getEnv();
  const nowSec = Math.floor(Date.now() / 1000);
  const expectedAud = `${env.publicUrlNormalized}/mcp`;

  if (payload.iss !== env.publicUrlNormalized) {
    throw new McpAuthError("Emissor (iss) do token inválido.", 401, "unauthorized");
  }

  if (payload.aud !== expectedAud && payload.aud !== env.publicUrlNormalized) {
    throw new McpAuthError("Audiência (aud) do token inválida para este servidor MCP.", 401, "unauthorized");
  }

  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new McpAuthError("Access token expirado.", 401, "unauthorized");
  }

  if (!payload.sub || typeof payload.sub !== "string") {
    throw new McpAuthError("Sujeito (sub) ausente no token.", 401, "unauthorized");
  }

  const scopes = new Set<McpScope>();
  for (const raw of (payload.scope || "").split(/\s+/)) {
    if (raw === "mcp:read" || raw === "mcp:write") {
      scopes.add(raw);
    }
  }
  if (scopes.size === 0) {
    throw new McpAuthError("Token sem escopos MCP válidos.", 403, "insufficient_scope", "mcp:read");
  }

  return {
    uid: payload.sub,
    scopes,
    authMethod: "oauth",
    clientId: payload.client_id,
    tokenId: payload.jti,
    expiresAtEpochSec: payload.exp,
  };
}
