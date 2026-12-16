import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getFirebaseServices } from "../config/firebase.js";
import { McpAuthError, type AuthenticatedPrincipal, type McpScope } from "../types/auth.js";

/**
 * Formato de Personal API Token do Nexus Focus MCP:
 *   nfmcp_<base64url(uid)>.<tokenId_12hex>.<secret_48hex>
 *
 * Segurança:
 * - O uid decodificado serve EXCLUSIVAMENTE como chave de caminho O(1) para buscar
 *   `users/{uid}/mcp_tokens/{tokenId}` sem depender de índices compostos no Firestore.
 * - O token bruto NUNCA é salvo no banco: apenas `tokenHash = SHA-256(fullToken)` é armazenado.
 * - A verificação usa `crypto.timingSafeEqual` sobre os digests SHA-256 de 32 bytes,
 *   impedindo falsificação de uid, timing attacks ou escalada entre contas.
 */
const TOKEN_PREFIX = "nfmcp_";
const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function timingSafeHexEqual(hexA: string, hexB: string): boolean {
  if (typeof hexA !== "string" || typeof hexB !== "string") return false;
  if (hexA.length !== 64 || hexB.length !== 64) return false;
  try {
    const bufA = Buffer.from(hexA, "hex");
    const bufB = Buffer.from(hexB, "hex");
    if (bufA.length !== 32 || bufB.length !== 32) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function isPersonalApiTokenFormat(bearerToken: string): boolean {
  return bearerToken.startsWith(TOKEN_PREFIX);
}

export function generatePersonalApiTokenString(uid: string): {
  rawToken: string;
  tokenId: string;
  tokenHash: string;
  displayPrefix: string;
} {
  const b64Uid = Buffer.from(uid, "utf8").toString("base64url");
  const tokenId = crypto.randomBytes(6).toString("hex"); // 12 chars hex
  const secret = crypto.randomBytes(24).toString("hex"); // 48 chars hex (192 bits de entropia)
  const rawToken = `${TOKEN_PREFIX}${b64Uid}.${tokenId}.${secret}`;
  const tokenHash = sha256Hex(rawToken);
  const displayPrefix = `${TOKEN_PREFIX}...${tokenId.slice(-4)}_${secret.slice(0, 4)}****`;

  return { rawToken, tokenId, tokenHash, displayPrefix };
}

export async function verifyPersonalApiToken(rawToken: string): Promise<AuthenticatedPrincipal> {
  if (!rawToken.startsWith(TOKEN_PREFIX)) {
    throw new McpAuthError("Formato de token MCP inválido.", 401, "unauthorized");
  }

  const body = rawToken.slice(TOKEN_PREFIX.length);
  const parts = body.split(".");
  if (parts.length !== 3) {
    throw new McpAuthError("Estrutura de token MCP malformada.", 401, "unauthorized");
  }

  const [b64Uid, tokenId, secret] = parts as [string, string, string];
  if (!b64Uid || !SAFE_ID_REGEX.test(tokenId) || secret.length < 32) {
    throw new McpAuthError("Token MCP inválido.", 401, "unauthorized");
  }

  let candidateUid = "";
  try {
    candidateUid = Buffer.from(b64Uid, "base64url").toString("utf8");
  } catch {
    throw new McpAuthError("Identificador de token inválido.", 401, "unauthorized");
  }

  if (!candidateUid || !SAFE_ID_REGEX.test(candidateUid)) {
    throw new McpAuthError("Token MCP inválido.", 401, "unauthorized");
  }

  const { db } = getFirebaseServices();
  const tokenRef = db
    .collection("users")
    .doc(candidateUid)
    .collection("mcp_tokens")
    .doc(tokenId);

  const snap = await tokenRef.get();
  if (!snap.exists) {
    throw new McpAuthError("Token MCP não encontrado ou revogado.", 401, "unauthorized");
  }

  const data = snap.data() || {};
  if (data.revokedAt || data.revoked === true) {
    throw new McpAuthError("Este token MCP foi revogado.", 401, "unauthorized");
  }

  if (data.expiresAt) {
    const expMs = typeof data.expiresAt.toMillis === "function"
      ? data.expiresAt.toMillis()
      : Date.parse(String(data.expiresAt));
    if (!Number.isNaN(expMs) && expMs < Date.now()) {
      throw new McpAuthError("Este token MCP expirou.", 401, "unauthorized");
    }
  }

  if (data.uid && data.uid !== candidateUid) {
    throw new McpAuthError("Inconsistência de titularidade do token.", 401, "unauthorized");
  }

  const incomingHash = sha256Hex(rawToken);
  const storedHash = typeof data.tokenHash === "string" ? data.tokenHash : "";

  if (!timingSafeHexEqual(incomingHash, storedHash)) {
    throw new McpAuthError("Credencial MCP inválida.", 401, "unauthorized");
  }

  const rawScopes: unknown[] = Array.isArray(data.scopes) ? data.scopes : ["mcp:read"];
  const scopes = new Set<McpScope>();
  for (const s of rawScopes) {
    if (s === "mcp:read" || s === "mcp:write") scopes.add(s);
  }
  if (scopes.size === 0) scopes.add("mcp:read");

  // Atualiza lastUsedAt de forma assíncrona sem bloquear a requisição
  tokenRef.set({ lastUsedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});

  return {
    uid: candidateUid,
    scopes,
    authMethod: "api_token",
    tokenId,
  };
}
