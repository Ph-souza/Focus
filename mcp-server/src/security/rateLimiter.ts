import { getEnv } from "../config/env.js";
import { McpAuthError } from "../types/auth.js";

interface WindowBucket {
  count: number;
  resetAtMs: number;
}

const WINDOW_MS = 60_000;
const buckets = new Map<string, WindowBucket>();

function checkBucket(key: string, maxPerMinute: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();

  // Limpeza leve oportunista para não crescer memória indefinidamente
  if (buckets.size > 5_000) {
    for (const [k, v] of buckets.entries()) {
      if (v.resetAtMs <= now) buckets.delete(k);
    }
  }

  const current = buckets.get(key);
  if (!current || current.resetAtMs <= now) {
    buckets.set(key, { count: 1, resetAtMs: now + WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (current.count >= maxPerMinute) {
    const retryAfterSec = Math.max(1, Math.ceil((current.resetAtMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  current.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function enforceUserRateLimit(uid: string, kind: "read" | "write"): void {
  const env = getEnv();
  const limit = kind === "write" ? env.MCP_RATE_LIMIT_WRITE_PER_MIN : env.MCP_RATE_LIMIT_READ_PER_MIN;
  const result = checkBucket(`uid:${kind}:${uid}`, limit);

  if (!result.allowed) {
    throw new McpAuthError(
      `Limite de requisições excedido (${limit}/${kind === "write" ? "escritas" : "leituras"} por minuto). Tente novamente em ${result.retryAfterSec}s.`,
      429,
      "rate_limited"
    );
  }
}

export function checkIpRateLimit(ip: string, bucketPrefix = "ip", maxPerMinute = 30): {
  allowed: boolean;
  retryAfterSec: number;
} {
  return checkBucket(`${bucketPrefix}:${ip || "unknown"}`, maxPerMinute);
}

export function resetRateLimiterForTests(): void {
  buckets.clear();
}
