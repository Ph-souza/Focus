import { initializeApp, getApps, cert, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getEnv } from "./env.js";

export interface FirebaseServices {
  app: App;
  db: Firestore;
  auth: Auth;
}

let injectedServices: FirebaseServices | null = null;
let hostServices: FirebaseServices | null = null;
let initializedServices: FirebaseServices | null = null;

/**
 * Permite injetar mocks em testes automatizados sem jamais tocar no Firestore real de produção.
 */
export function setFirebaseServicesForTesting(services: FirebaseServices | null): void {
  injectedServices = services;
}

/**
 * Permite reutilizar o singleton do Firebase Admin já inicializado pelo server.ts principal.
 */
export function setHostFirebaseServices(services: FirebaseServices | null): void {
  hostServices = services;
}

function parseServiceAccountKey(rawKey: string): Record<string, any> {
  let trimmed = rawKey.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  let parsed: Record<string, any> | null = null;
  if (trimmed.startsWith("{")) {
    parsed = JSON.parse(trimmed);
  } else {
    const decoded = Buffer.from(trimmed, "base64").toString("utf-8").trim();
    parsed = JSON.parse(decoded);
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY não resultou em um objeto JSON válido.");
  }

  if (typeof parsed.private_key === "string") {
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
  }

  return parsed;
}

export function getFirebaseServices(): FirebaseServices {
  if (injectedServices) return injectedServices;
  if (hostServices) return hostServices;
  if (initializedServices) return initializedServices;

  const env = getEnv();
  let app: App;

  if (!getApps().length) {
    if (env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      const sa = parseServiceAccountKey(env.FIREBASE_SERVICE_ACCOUNT_KEY);
      app = initializeApp({
        credential: cert(sa as any),
        projectId: sa.project_id || env.FIREBASE_PROJECT_ID,
      });
    } else {
      app = initializeApp({
        projectId: env.FIREBASE_PROJECT_ID,
      });
    }
  } else {
    app = getApps()[0]!;
  }

  const db = getFirestore(app);
  try {
    db.settings({ ignoreUndefinedProperties: true });
  } catch {
    // Firestore settings já aplicadas nesta instância
  }

  const auth = getAuth(app);
  initializedServices = { app, db, auth };
  return initializedServices;
}
