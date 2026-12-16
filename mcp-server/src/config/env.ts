import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MCP_PUBLIC_URL: z.string().url().default("http://localhost:3001"),
  MCP_ALLOWED_ORIGINS: z
    .string()
    .default(
      "https://claude.ai,https://chatgpt.com,https://chat.openai.com,https://nexusfocus.web.app,http://localhost:5173,http://localhost:3001,http://localhost:6274,http://127.0.0.1:6274"
    ),
  MCP_JWT_SECRET: z.string().min(32).optional(),
  FIREBASE_PROJECT_ID: z.string().default("planner-com-ia-assistant"),
  FIREBASE_SERVICE_ACCOUNT_KEY: z.string().optional(),
  FIREBASE_WEB_API_KEY: z.string().optional(),
  FIREBASE_WEB_AUTH_DOMAIN: z.string().default("planner-com-ia-assistant.firebaseapp.com"),
  NEXUS_MCP_TOKEN: z.string().optional(),
  MCP_RATE_LIMIT_READ_PER_MIN: z.coerce.number().int().positive().default(60),
  MCP_RATE_LIMIT_WRITE_PER_MIN: z.coerce.number().int().positive().default(25),
});

export type EnvConfig = z.infer<typeof envSchema> & {
  publicUrlNormalized: string;
  allowedOriginsSet: Set<string>;
};

let cachedEnv: EnvConfig | null = null;

export function getEnv(): EnvConfig {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`[MCP Config] Variáveis de ambiente inválidas: ${issues}`);
  }

  const rawPublicUrl =
    process.env.MCP_PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${parsed.data.PORT}`;

  const publicUrlNormalized = rawPublicUrl.replace(/\/+$/, "");
  const allowedOriginsSet = new Set(
    parsed.data.MCP_ALLOWED_ORIGINS.split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  );
  allowedOriginsSet.add(publicUrlNormalized);

  cachedEnv = {
    ...parsed.data,
    publicUrlNormalized,
    allowedOriginsSet,
  };
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
