import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const DEFAULT_PUBLIC_FIREBASE_WEB_API_KEY = "AIzaSyCy9wq6g4I8IlxfWOiPQZQ1RJsXN5Q1dH8";

const optionalNonEmptyString = z.preprocess(
  (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
  z.string().optional()
);

const optionalUrlString = z.preprocess(
  (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
  z.string().url().optional()
);

const normalizedNodeEnv = z.preprocess((val) => {
  if (val === "production" || val === "test" || val === "development") return val;
  return "development";
}, z.enum(["development", "test", "production"]));

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  NODE_ENV: normalizedNodeEnv,
  MCP_PUBLIC_URL: optionalUrlString,
  PUBLIC_BASE_URL: optionalUrlString,
  MCP_ALLOWED_ORIGINS: z
    .string()
    .default(
      "https://claude.ai,https://chatgpt.com,https://chat.openai.com,https://nexusfocus.web.app,https://nexus-focus.onrender.com,http://localhost:5173,http://localhost:3000,http://localhost:3001,http://localhost:6274,http://127.0.0.1:6274"
    ),
  MCP_JWT_SECRET: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(32).optional()
  ),
  FIREBASE_PROJECT_ID: z.string().default("planner-com-ia-assistant"),
  FIREBASE_SERVICE_ACCOUNT_KEY: optionalNonEmptyString,
  FIREBASE_WEB_API_KEY: optionalNonEmptyString,
  FIREBASE_WEB_AUTH_DOMAIN: z.string().default("planner-com-ia-assistant.firebaseapp.com"),
  NEXUS_MCP_TOKEN: optionalNonEmptyString,
  MCP_RATE_LIMIT_READ_PER_MIN: z.coerce.number().int().positive().default(60),
  MCP_RATE_LIMIT_WRITE_PER_MIN: z.coerce.number().int().positive().default(25),
});

export type EnvConfig = Omit<z.infer<typeof envSchema>, "MCP_PUBLIC_URL" | "FIREBASE_WEB_API_KEY"> & {
  MCP_PUBLIC_URL: string;
  FIREBASE_WEB_API_KEY: string;
  publicUrlNormalized: string;
  allowedOriginsSet: Set<string>;
};

let cachedEnv: EnvConfig | null = null;

function firstNonEmptyUrl(...candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    const trimmed = typeof candidate === "string" ? candidate.trim() : "";
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return trimmed;
      }
    } catch {
      // Ignora valor malformado e tenta o próximo candidato
    }
  }
  return undefined;
}

export function getEnv(): EnvConfig {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`[MCP Config] Variáveis de ambiente inválidas: ${issues}`);
  }

  const fallbackBaseUrl =
    parsed.data.NODE_ENV === "production" || Boolean(process.env.RENDER)
      ? "https://nexus-focus.onrender.com"
      : `http://localhost:${parsed.data.PORT}`;

  const rawPublicUrl =
    firstNonEmptyUrl(
      parsed.data.MCP_PUBLIC_URL,
      parsed.data.PUBLIC_BASE_URL,
      process.env.RENDER_EXTERNAL_URL
    ) || fallbackBaseUrl;

  const publicUrlNormalized = rawPublicUrl.replace(/\/+$/, "");
  const allowedOriginsSet = new Set(
    parsed.data.MCP_ALLOWED_ORIGINS.split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  );
  allowedOriginsSet.add(publicUrlNormalized);

  const resolvedWebApiKey =
    parsed.data.FIREBASE_WEB_API_KEY ||
    (process.env.VITE_FIREBASE_API_KEY || "").trim() ||
    DEFAULT_PUBLIC_FIREBASE_WEB_API_KEY;

  cachedEnv = {
    ...parsed.data,
    MCP_PUBLIC_URL: publicUrlNormalized,
    FIREBASE_WEB_API_KEY: resolvedWebApiKey,
    publicUrlNormalized,
    allowedOriginsSet,
  };
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
