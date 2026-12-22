import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import path from "path";
import crypto from "crypto";
import { initializeApp, getApps, cert, App } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { Customer, CustomerCard, MercadoPagoConfig, Payment, PreApproval, Preference } from "mercadopago";
import { GoogleGenAI, Type, FunctionDeclaration } from "@google/genai";
import { GoogleGenerativeAI } from "@google/generative-ai";
import OpenAI from "openai";
import webpush from "web-push";
import Stripe from "stripe";
import QRCode from "qrcode";

// Feature flag reversível para desativar endpoints do Mentor Focus (evita chamadas/custos com API de IA)
const ENABLE_MENTOR_FOCUS = process.env.ENABLE_MENTOR_FOCUS === "true";

// Tratamento global de erros assíncronos para manter o servidor Node sempre online na Render
process.on("unhandledRejection", (reason: any) => {
  console.warn("⚠️ [Server] Unhandled Rejection capturado:", reason?.message || reason);
});
process.on("uncaughtException", (error: any) => {
  console.error("❌ [Server] Uncaught Exception capturado:", error?.message || error);
});

// Firebase Admin SDK initialization (Singleton)
let adminApp: App;
let hasServiceAccount = false;

if (!getApps().length) {
  let serviceAccount: any = null;
  const rawKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;

  // 1. Verifique se process.env.FIREBASE_SERVICE_ACCOUNT_KEY existe
  if (rawKey) {
    try {
      let trimmed = rawKey.trim();
      // Remove aspas externas adicionadas por variáveis de ambiente
      if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
        trimmed = trimmed.slice(1, -1).trim();
      }

      // 2. Faça o JSON.parse() dessa variável com suporte a JSON direto ou Base64
      if (trimmed.startsWith("{")) {
        serviceAccount = JSON.parse(trimmed);
      } else {
        try {
          const decoded = Buffer.from(trimmed, "base64").toString("utf-8");
          if (decoded.trim().startsWith("{")) {
            serviceAccount = JSON.parse(decoded);
          }
        } catch {
          // Não é base64, tenta parsing direto
        }
        if (!serviceAccount) {
          serviceAccount = JSON.parse(trimmed);
        }
      }

      // Garante que eventuais quebras de linha escapadas (\n) na private_key sejam restauradas
      if (serviceAccount && typeof serviceAccount.private_key === "string") {
        serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
      }
    } catch (parseError: any) {
      console.error("❌ [Firebase Admin] Erro ao fazer JSON.parse da variável FIREBASE_SERVICE_ACCOUNT_KEY. Verifique se o JSON da service account foi colado corretamente na Render:", parseError?.message);
    }
  } else {
    console.warn("⚠️ [Firebase Admin] Variável FIREBASE_SERVICE_ACCOUNT_KEY não encontrada nas variáveis de ambiente da Render.");
  }

  // 3. Inicialize o app passando credential.cert
  if (serviceAccount) {
    try {
      adminApp = initializeApp({
        credential: cert(serviceAccount),
        projectId: serviceAccount.project_id || process.env.FIREBASE_PROJECT_ID || "planner-com-ia-assistant"
      });
      hasServiceAccount = true;
      console.log("✅ [Firebase Admin] Inicializado com sucesso via Service Account Key (credential.cert).");
    } catch (initError: any) {
      console.error("❌ [Firebase Admin] Erro ao inicializar com credential.cert:", initError?.message);
      const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "planner-com-ia-assistant";
      adminApp = initializeApp({ projectId });
    }
  } else {
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "planner-com-ia-assistant";
    console.warn(`⚠️ [Firebase Admin] Inicializando apenas com projectId (${projectId}). Atenção: Sem Service Account, o Firestore falhará no ambiente externo da Render com NO_ADC_FOUND.`);
    adminApp = initializeApp({ projectId });
  }
} else {
  adminApp = getApps()[0];
}

const adminDb = getFirestore(adminApp);
try {
  adminDb.settings({ ignoreUndefinedProperties: true });
} catch {
  // Ignora se já inicializado com settings
}

const adminAuth = getAuth(adminApp);

/**
 * Inicialização e Seed da coleção 'coupons' no Firestore.
 * Prepara e garante a estrutura dos documentos na coleção 'coupons' com ID sendo o próprio código
 * (ex: NEXUSELITE) para busca O(1).
 * Campos: discountPercentage (número), maxUses (número), active (booleano).
 */
export type CouponBillingMode =
  | "one_time_lifetime"       // NEXUSELITE: taxa de adesão única (R$ 1,00) + acesso vitalício (R$ 0,00/mês)
  | "recurring_temp_discount" // FOCUS50: desconto nos N primeiros ciclos (R$ 9,95 por 3 meses) -> valor cheio (R$ 19,90/mês)
  | "recurring_discount";     // Desconto percentual recorrente padrão

export interface FirestoreCouponSchema {
  code: string;
  active: boolean;
  billingMode: CouponBillingMode;
  discountType: "fixed_price" | "percentage";
  discountPercentage: number;
  fixedPrice?: number | null;
  baseMonthlyAmount: number;
  promotionalAmount: number;
  recurringAmountAfterPromo: number;
  durationCycles: number | null; // null = vitalício/indefinido, 3 = 3 ciclos mensais
  grantsLifetime: boolean;
  targetPlan: "elite" | "pro";
  maxUses: number;
  usedCount: number;
  expiresAt?: any | null;
  description: string;
  createdAt?: any;
  updatedAt?: any;
}

async function initCouponsCollection() {
  if (!hasServiceAccount) {
    console.warn("⚠️ [Firestore] Sem Service Account configurada. Ignorando initCouponsCollection no startup para evitar NO_ADC_FOUND.");
    return;
  }

  try {
    const eliteRef = adminDb.collection("coupons").doc("NEXUSELITE");
    const snap = await eliteRef.get();
    const eliteDefaults: Partial<FirestoreCouponSchema> = {
      code: "NEXUSELITE",
      active: true,
      billingMode: "one_time_lifetime",
      discountType: "fixed_price",
      discountPercentage: 95,
      fixedPrice: 1.00,
      baseMonthlyAmount: 19.90,
      promotionalAmount: 1.00,
      recurringAmountAfterPromo: 0.00,
      durationCycles: null,
      grantsLifetime: true,
      targetPlan: "elite",
      description: "Acesso Vitalício Nexus Elite — Taxa de adesão única de R$ 1,00 (sem mensalidades).",
      updatedAt: FieldValue.serverTimestamp()
    };

    if (!snap.exists) {
      await eliteRef.set({
        ...eliteDefaults,
        maxUses: 100,
        usedCount: 0,
        expiresAt: null,
        createdAt: FieldValue.serverTimestamp()
      });
      console.log("🎟️ [Firestore] Cupom NEXUSELITE inicializado com sucesso (Vitalício, taxa única R$ 1,00).");
    } else {
      await eliteRef.set(eliteDefaults, { merge: true });
      console.log("🎟️ [Firestore] Coleção 'coupons' ativa (NEXUSELITE sincronizado).");
    }

    const focus50Ref = adminDb.collection("coupons").doc("FOCUS50");
    const focus50Snap = await focus50Ref.get();
    const focus50Defaults: Partial<FirestoreCouponSchema> = {
      code: "FOCUS50",
      active: true,
      billingMode: "recurring_temp_discount",
      discountType: "percentage",
      discountPercentage: 50,
      fixedPrice: null,
      baseMonthlyAmount: 19.90,
      promotionalAmount: 9.95,
      recurringAmountAfterPromo: 19.90,
      durationCycles: 3,
      grantsLifetime: false,
      targetPlan: "pro",
      description: "50% OFF nos 3 primeiros meses (R$ 9,95/mês). Após o 3º ciclo, R$ 19,90/mês.",
      updatedAt: FieldValue.serverTimestamp()
    };

    if (!focus50Snap.exists) {
      await focus50Ref.set({
        ...focus50Defaults,
        maxUses: 1000,
        usedCount: 0,
        expiresAt: null,
        createdAt: FieldValue.serverTimestamp()
      });
    } else {
      await focus50Ref.set(focus50Defaults, { merge: true });
    }
  } catch (err: any) {
    console.warn("⚠️ [Firestore] Aviso ao inicializar coleção coupons:", err?.message);
  }
}

interface CouponValidationResult {
  valid: boolean;
  code?: string;
  billingMode?: CouponBillingMode;
  discountPercentage?: number;
  finalAmount?: number;
  discountAmount?: number;
  originalAmount?: number;
  recurringAmountAfterPromo?: number;
  durationCycles?: number | null;
  grantsLifetime?: boolean;
  targetPlan?: "elite" | "pro";
  summaryText?: string;
  error?: string;
}

/**
 * Validação de cupons no Firestore e cálculo de regras de faturamento:
 * - NEXUSELITE: Taxa única de R$ 1,00 + Acesso Vitalício (recorrência R$ 0,00)
 * - FOCUS50: R$ 9,95/mês nos 3 primeiros ciclos + R$ 19,90/mês a partir do 4º ciclo
 */
async function validateAndComputeCoupon(
  rawCode: string | undefined | null,
  plan: "mensal" | "anual" = "mensal"
): Promise<CouponValidationResult> {
  const originalAmount = plan === "anual" ? 238.80 : 19.90;
  if (!rawCode || typeof rawCode !== "string") {
    return { valid: false, originalAmount, finalAmount: originalAmount, error: "Nenhum código de cupom informado." };
  }

  const code = rawCode.trim().toUpperCase();
  if (!code) {
    return { valid: false, originalAmount, finalAmount: originalAmount, error: "Código do cupom inválido." };
  }

  const BUILTIN_COUPONS: Record<string, FirestoreCouponSchema> = {
    NEXUSELITE: {
      code: "NEXUSELITE",
      active: true,
      billingMode: "one_time_lifetime",
      discountType: "fixed_price",
      discountPercentage: 95,
      fixedPrice: 1.00,
      baseMonthlyAmount: 19.90,
      promotionalAmount: 1.00,
      recurringAmountAfterPromo: 0.00,
      durationCycles: null,
      grantsLifetime: true,
      targetPlan: "elite",
      maxUses: 100,
      usedCount: 0,
      expiresAt: null,
      description: "Acesso Vitalício — Taxa de adesão única de R$ 1,00 (sem mensalidades)."
    },
    FOCUS50: {
      code: "FOCUS50",
      active: true,
      billingMode: "recurring_temp_discount",
      discountType: "percentage",
      discountPercentage: 50,
      fixedPrice: null,
      baseMonthlyAmount: 19.90,
      promotionalAmount: 9.95,
      recurringAmountAfterPromo: 19.90,
      durationCycles: 3,
      grantsLifetime: false,
      targetPlan: "pro",
      maxUses: 1000,
      usedCount: 0,
      expiresAt: null,
      description: "50% de desconto nos 3 primeiros meses (R$ 9,95/mês). Após o 3º mês, R$ 19,90/mês."
    }
  };

  let couponDoc: Partial<FirestoreCouponSchema> | null = BUILTIN_COUPONS[code] ? { ...BUILTIN_COUPONS[code] } : null;

  if (hasServiceAccount) {
    try {
      const couponRef = adminDb.collection("coupons").doc(code);
      const snap = await couponRef.get();
      if (snap.exists) {
        const data = snap.data() || {};
        couponDoc = { ...(couponDoc || {}), ...data, code };
      } else if (!couponDoc) {
        return { valid: false, originalAmount, finalAmount: originalAmount, error: "Cupom inválido ou não encontrado." };
      }
    } catch (e: any) {
      console.warn(`[Coupons] Aviso ao consultar Firestore para ${code}:`, e?.message);
      if (!couponDoc) {
        return { valid: false, originalAmount, finalAmount: originalAmount, error: "Erro ao validar cupom no banco de dados." };
      }
    }
  } else if (!couponDoc) {
    return { valid: false, originalAmount, finalAmount: originalAmount, error: "Cupom inválido ou não encontrado." };
  }

  if (couponDoc.active === false) {
    return { valid: false, originalAmount, finalAmount: originalAmount, error: "Este cupom não está mais ativo." };
  }

  if (typeof couponDoc.maxUses === "number" && couponDoc.maxUses <= 0) {
    return { valid: false, originalAmount, finalAmount: originalAmount, error: "Limite de utilizações deste cupom foi atingido." };
  }

  if (couponDoc.expiresAt) {
    const expDate = typeof couponDoc.expiresAt.toDate === "function"
      ? couponDoc.expiresAt.toDate()
      : new Date(couponDoc.expiresAt);
    if (!isNaN(expDate.getTime()) && expDate.getTime() < Date.now()) {
      return { valid: false, originalAmount, finalAmount: originalAmount, error: "Este cupom expirou." };
    }
  }

  // Regra 1: NEXUSELITE (Taxa de adesão única de R$ 1,00 + Acesso Vitalício)
  if (code === "NEXUSELITE" || couponDoc.billingMode === "one_time_lifetime") {
    const finalAmount = Number((couponDoc.fixedPrice ?? 1.00).toFixed(2));
    const discountAmount = Number((originalAmount - finalAmount).toFixed(2));
    const discountPercentage = Math.round((discountAmount / originalAmount) * 100);
    return {
      valid: true,
      code,
      billingMode: "one_time_lifetime",
      discountPercentage,
      originalAmount,
      finalAmount,
      discountAmount,
      recurringAmountAfterPromo: 0.00,
      durationCycles: null,
      grantsLifetime: true,
      targetPlan: "elite",
      summaryText: "Acesso Vitalício liberado: Taxa de adesão única de R$ 1,00 (R$ 0,00/mês)."
    };
  }

  // Regra 2: FOCUS50 (50% OFF nos 3 primeiros ciclos = R$ 9,95/mês -> R$ 19,90/mês após 3º ciclo)
  if (code === "FOCUS50" || couponDoc.billingMode === "recurring_temp_discount") {
    const discountPercentage = Number(couponDoc.discountPercentage) || 50;
    const durationCycles = Number(couponDoc.durationCycles) || 3;
    const rawDiscounted = Number((originalAmount * (1 - discountPercentage / 100)).toFixed(2));
    const finalAmount = Math.max(1.00, rawDiscounted); // R$ 9,95
    const discountAmount = Number((originalAmount - finalAmount).toFixed(2));
    return {
      valid: true,
      code,
      billingMode: "recurring_temp_discount",
      discountPercentage,
      originalAmount,
      finalAmount,
      discountAmount,
      recurringAmountAfterPromo: originalAmount,
      durationCycles,
      grantsLifetime: false,
      targetPlan: "pro",
      summaryText: `R$ ${finalAmount.toFixed(2).replace(".", ",")}/mês nos ${durationCycles} primeiros meses. Após o ${durationCycles}º mês, R$ ${originalAmount.toFixed(2).replace(".", ",")}/mês.`
    };
  }

  // Regra 3: Cupom genérico do Firestore
  const discountPercentage = Number(couponDoc.discountPercentage) || 0;
  if (discountPercentage <= 0) {
    return { valid: false, originalAmount, finalAmount: originalAmount, error: "Cupom sem percentual de desconto válido configurado." };
  }

  const rawDiscounted = Number((originalAmount * (1 - discountPercentage / 100)).toFixed(2));
  const finalAmount = Math.max(1.00, rawDiscounted);
  const discountAmount = Number((originalAmount - finalAmount).toFixed(2));

  return {
    valid: true,
    code,
    billingMode: "recurring_discount",
    discountPercentage,
    originalAmount,
    finalAmount,
    discountAmount,
    recurringAmountAfterPromo: finalAmount,
    durationCycles: couponDoc.durationCycles ?? null,
    grantsLifetime: Boolean(couponDoc.grantsLifetime),
    targetPlan: couponDoc.targetPlan || "pro",
    summaryText: `Cupom aplicado (${discountPercentage}% OFF): R$ ${finalAmount.toFixed(2).replace(".", ",")}/mês.`
  };
}

/**
 * Decrementa a quantidade de utilizações (maxUses) de um cupom no Firestore
 */
async function decrementCouponUsage(code: string) {
  if (!hasServiceAccount) return;

  try {
    const normalizedCode = code.trim().toUpperCase();
    const couponRef = adminDb.collection("coupons").doc(normalizedCode);
    const snap = await couponRef.get();
    if (snap.exists) {
      await couponRef.update({
        maxUses: FieldValue.increment(-1),
        usedCount: FieldValue.increment(1),
        lastUsedAt: FieldValue.serverTimestamp()
      });
      console.log(`🎟️ [Coupons] maxUses do cupom ${normalizedCode} decrementado com sucesso.`);
    }
  } catch (err: any) {
    console.warn(`[Coupons] Aviso ao decrementar cupom ${code}:`, err?.message);
  }
}

/**
 * Interface estendida do Express Request com dados do usuário autenticado via Firebase Auth
 */
interface AuthenticatedRequest extends express.Request {
  user?: any;
}

/**
 * Middleware para exigir autenticação obrigatória via Firebase Auth (ID Token no header Authorization)
 */
async function requireAuth(req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Não autorizado: Header Authorization com Bearer token é obrigatório",
      code: "UNAUTHORIZED"
    });
  }

  const idToken = authHeader.split("Bearer ")[1]?.trim();
  if (!idToken) {
    return res.status(401).json({
      error: "Não autorizado: Token de autenticação não fornecido",
      code: "EMPTY_TOKEN"
    });
  }

  try {
    const decodedToken = await adminAuth.verifyIdToken(idToken);
    req.user = decodedToken;
    next();
  } catch (error: any) {
    console.warn("[Auth Middleware] Falha na validação do token Firebase Auth:", error?.message || error);
    return res.status(401).json({
      error: "Token de autenticação inválido ou expirado",
      code: "INVALID_TOKEN",
      details: error?.message
    });
  }
}

/**
 * Utilitário de timeout para garantir que nenhuma operação do Firestore congele (hanging) indefinidamente
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout de ${ms}ms excedido na operação do Firestore: ${label}`)), ms)
    )
  ]);
}

// Mercado Pago setup (Credenciais de Teste e Produção com chave de Produção como padrão)
const TEST_MP_ACCESS_TOKEN = "TEST-1713752160212036-090418-0a8b27fb0f3007d1cfb8bc7aa6869d7a-149374129";
const PROD_MP_ACCESS_TOKEN = "APP_USR-1713752160212036-090418-c58aaa62d16562193efa9bba55842ae9-149374129";
const mpAccessToken = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim() || process.env.MP_ACCESS_TOKEN?.trim() || PROD_MP_ACCESS_TOKEN;
const mpWebhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim() || process.env.MP_WEBHOOK_SECRET?.trim() || "";

const mpClient = mpAccessToken ? new MercadoPagoConfig({ accessToken: mpAccessToken }) : null;
const mpPayment = mpClient ? new Payment(mpClient) : null;
const mpPreApproval = mpClient ? new PreApproval(mpClient) : null;
const mpPreference = mpClient ? new Preference(mpClient) : null;
const mpCustomer = mpClient ? new Customer(mpClient) : null;
const mpCustomerCard = mpClient ? new CustomerCard(mpClient) : null;

/**
 * Busca ou cria um Cliente (Customer) no Mercado Pago com base no e-mail
 */
async function getOrCreateMpCustomer(email: string, name?: string): Promise<string | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!mpAccessToken) return null;

  try {
    // 1. Buscar cliente existente por e-mail
    const searchRes = await fetch(`https://api.mercadopago.com/v1/customers/search?email=${encodeURIComponent(cleanEmail)}`, {
      headers: { Authorization: `Bearer ${mpAccessToken}` }
    });
    if (searchRes.ok) {
      const searchData = await searchRes.json().catch(() => ({}));
      if (searchData?.results && searchData.results.length > 0 && searchData.results[0]?.id) {
        const existingId = String(searchData.results[0].id);
        console.log(`[Customer MP] Cliente existente encontrado: ID ${existingId} para ${cleanEmail}`);
        return existingId;
      }
    }

    // 2. Criar novo cliente caso não exista
    const createRes = await fetch("https://api.mercadopago.com/v1/customers", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mpAccessToken}`
      },
      body: JSON.stringify({
        email: cleanEmail,
        ...(name ? { first_name: name.slice(0, 30) } : {})
      })
    });
    const createData = await createRes.json().catch(() => ({}));
    if (createRes.ok && createData?.id) {
      console.log(`[Customer MP] Novo cliente criado no MP: ID ${createData.id} para ${cleanEmail}`);
      return String(createData.id);
    }
    console.warn("[Customer MP] Aviso ao criar cliente no MP:", createData);
    return null;
  } catch (err: any) {
    console.warn("[Customer MP] Exceção ao obter/criar cliente:", err?.message);
    return null;
  }
}

/**
 * Salva o cartão de crédito associando o token ao Cliente no Mercado Pago
 */
async function saveCardToCustomer(customerId: string, cardToken: string): Promise<any | null> {
  if (!mpAccessToken || !customerId || !cardToken) return null;

  try {
    const cardRes = await fetch(`https://api.mercadopago.com/v1/customers/${customerId}/cards`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mpAccessToken}`
      },
      body: JSON.stringify({ token: cardToken })
    });
    const cardData = await cardRes.json().catch(() => ({}));
    if (cardRes.ok && cardData?.id) {
      console.log(`[CustomerCard MP] Cartão ID ${cardData.id} vinculado com sucesso ao cliente ${customerId}`);
      return cardData;
    }
    console.warn(`[CustomerCard MP] Aviso ao vincular cartão ao cliente ${customerId}:`, cardData);
    return null;
  } catch (err: any) {
    console.warn("[CustomerCard MP] Exceção ao salvar cartão no cliente:", err?.message);
    return null;
  }
}

/**
 * Valida a assinatura do Webhook do Mercado Pago (Header x-signature)
 * Formato x-signature: "ts=1700000000,v1=hash_hmac..."
 * Manifest template: "id:[data.id];request-id:[x-request-id];ts:[ts];"
 */
function verifyMercadoPagoSignature(
  xSignatureHeader: string | undefined,
  xRequestIdHeader: string | undefined,
  dataId: string | number,
  secret: string
): boolean {
  if (!xSignatureHeader || !secret) {
    return false;
  }

  try {
    const parts = xSignatureHeader.split(",").reduce((acc: Record<string, string>, part) => {
      const [k, v] = part.split("=").map((s) => s.trim());
      if (k && v) acc[k] = v;
      return acc;
    }, {});

    const ts = parts["ts"];
    const v1Hash = parts["v1"];

    if (!ts || !v1Hash) return false;

    const manifest = `id:${dataId};request-id:${xRequestIdHeader || ""};ts:${ts};`;
    const hmac = crypto.createHmac("sha256", secret);
    hmac.update(manifest);
    const expectedHash = hmac.digest("hex");

    if (v1Hash.length !== expectedHash.length) return false;
    return crypto.timingSafeEqual(Buffer.from(v1Hash, "hex"), Buffer.from(expectedHash, "hex"));
  } catch (err: any) {
    console.warn("[Webhook MP] Erro ao validar assinatura HMAC:", err?.message);
    return false;
  }
}

// Resolve GEMINI API Key safely from environment
const getGeminiApiKey = () => process.env.GEMINI_API_KEY?.trim() || process.env.VITE_GEMINI_API_KEY?.trim() || "";

// OpenAI setup (instantiated conditionally to prevent startup crashes when key is absent)
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

// Web Push setup
let vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
let vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;

if (!vapidPublicKey || !vapidPrivateKey) {
  const keys = webpush.generateVAPIDKeys();
  vapidPublicKey = keys.publicKey;
  vapidPrivateKey = keys.privateKey;
  console.log("Generated VAPID keys locally for preview.");
}

webpush.setVapidDetails(
  "mailto:suporte@aurasync.com",
  vapidPublicKey,
  vapidPrivateKey
);

// Armazenamento em memória de inscrições WebPush indexadas por UID do usuário autenticado (QA-01 e QA-07)
const userSubscriptions = new Map<string, any[]>();

// =========================================================================
// Modelos de E-mail Transacionais do Resend (Templates Oficiais Publicados)
// =========================================================================
type ResendTemplateEntry = {
  readonly id: string;
  readonly alias: string;
  readonly subject: string;
};

const RESEND_TEMPLATES: Record<"ELITE" | "FOCUS50" | "STANDARD", ResendTemplateEntry> = {
  ELITE: {
    id: "a9cae834-76a0-4311-948c-712bde1ec6c7",
    alias: "plano-elite",
    subject: "🎁 Bem-vindo à Elite do Nexus Focus! (Acesso Vitalício + Os teus 3 Bónus)"
  },
  FOCUS50: {
    id: "132b40b0-f443-425e-8225-1e9380ddafd4",
    alias: "cupao-focus50",
    subject: "🚀 Bem-vindo ao Nexus Focus! (Plano 50% OFF + Os teus 3 Bónus)"
  },
  STANDARD: {
    id: "e8de92f0-3fc4-4322-bc40-576d3d8b0cc0",
    alias: "assinatura-standard",
    subject: "Bem-vindo ao Nexus Focus! A tua assinatura está ativa."
  }
};

interface OnboardingEmailOptions {
  to: string;
  name: string;
  plan?: string;
  coupon?: string | null;
  dashboardUrl?: string;
  whatsappUrl?: string;
  ebookPoderHabitoUrl?: string;
  ebookSutilArteUrl?: string;
  ebookEspertoDiaboUrl?: string;
}

async function dispatchResendOnboardingEmail(options: OnboardingEmailOptions) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn("[Resend] AVISO: RESEND_API_KEY não configurada. E-mail de onboarding ignorado.");
    return { success: false, error: "RESEND_API_KEY ausente" };
  }

  const rawCoupon = (options.coupon || "").trim().toUpperCase();
  let template: ResendTemplateEntry = RESEND_TEMPLATES.STANDARD;
  if (rawCoupon === "NEXUSELITE") {
    template = RESEND_TEMPLATES.ELITE;
  } else if (rawCoupon === "FOCUS50") {
    template = RESEND_TEMPLATES.FOCUS50;
  }

  const variables = {
    nome: options.name || "Membro Focus",
    link_painel: options.dashboardUrl || "https://nexusfocus.web.app/dashboard",
    link_whatsapp: options.whatsappUrl || "https://wa.me/553190054794?text=Ol%C3%A1!%20Quero%20ativar%20o%20Mentor%20Focus",
    link_poder_habito: options.ebookPoderHabitoUrl || "https://nexusfocus.web.app/bonus/o-poder-do-habito.pdf",
    link_sutil_arte: options.ebookSutilArteUrl || "https://nexusfocus.web.app/bonus/a-sutil-arte-de-ligar-o-foda-se.pdf",
    link_esperto_diabo: options.ebookEspertoDiaboUrl || "https://nexusfocus.web.app/bonus/mais-esperto-que-o-diabo.pdf"
  };

  try {
    const fromSender = process.env.RESEND_FROM_EMAIL || "Nexus Focus <onboarding@resend.dev>";
    console.log(`[Resend] Disparando e-mail transacional (${template.alias}) para [${options.to}]...`);

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: fromSender,
        to: [options.to],
        subject: template.subject,
        template: {
          id: template.id,
          variables
        }
      })
    });

    const resData = await res.json();
    if (res.ok) {
      console.log(`[Resend] E-mail (${template.alias}) enviado com sucesso para ${options.to}! ID: ${resData.id}`);
      return { success: true, id: resData.id, data: resData };
    } else {
      console.warn(`[Resend] Falha na API ao enviar para ${options.to}:`, resData);
      return { success: false, error: resData };
    }
  } catch (err: any) {
    console.error(`[Resend] Exceção ao enviar e-mail para ${options.to}:`, err?.message);
    return { success: false, error: err?.message };
  }
}

// Cliente Stripe para validação de webhooks e checkout (QA-03)
const stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY || "dummy_key", {
  apiVersion: "2025-02-24.acacia" as any
});

// Cache em memória para deduplicação rápida de eventos de webhook do Stripe (QA-03)
const processedStripeEvents = new Set<string>();

/**
 * Validação criptográfica do cabeçalho X-Hub-Signature-256 da Meta / WhatsApp (QA-04)
 */
function isValidMetaSignature(rawBody: Buffer | string | undefined, signatureHeader: string | string[] | undefined, appSecret: string): boolean {
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return false;
  }

  const parts = signatureHeader.split('sha256=');
  if (parts.length !== 2) {
    return false;
  }

  const signatureHash = parts[1]?.trim();
  if (!signatureHash) {
    return false;
  }

  const bodyBuffer = Buffer.isBuffer(rawBody) 
    ? rawBody 
    : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody || {}));

  const expectedHash = crypto
    .createHmac('sha256', appSecret)
    .update(bodyBuffer)
    .digest('hex');

  const expectedBuffer = Buffer.from(expectedHash, 'hex');
  const signatureBuffer = Buffer.from(signatureHash, 'hex');

  if (expectedBuffer.length !== signatureBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, signatureBuffer);
}

// Tools for Gemini
const addTaskTool: FunctionDeclaration = {
  name: "add_task",
  description: "Adiciona uma nova tarefa na lista de tarefas do usuário. Use para compromissos, lembretes de cancelamento de assinaturas ou afazeres em geral.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING, description: "O título da tarefa." },
      description: { type: Type.STRING, description: "Uma breve descrição da tarefa." },
      priority: { type: Type.STRING, description: "Prioridade: 'low', 'medium' ou 'high'." },
      deadline: { type: Type.STRING, description: "A data de vencimento no formato YYYY-MM-DD (se aplicável)." }
    },
    required: ["title"]
  }
};

const completeTaskTool: FunctionDeclaration = {
  name: "complete_task",
  description: "Marca uma tarefa existente como concluída.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      taskTitle: { type: Type.STRING, description: "O nome ou título da tarefa a ser concluída" }
    },
    required: ["taskTitle"]
  }
};

const addTransactionTool: FunctionDeclaration = {
  name: "add_transaction",
  description: "Adiciona um novo gasto, transação ou dinheiro recebido na carteira do usuário.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING, description: "O nome / local da transação." },
      amount: { type: Type.NUMBER, description: "O valor da transação em Reais (Ex: 15.50)." },
      type: { type: Type.STRING, description: "Tipo da transação: 'income' (receita) ou 'expense' (despesa)." },
      category: { type: Type.STRING, description: "Categoria (ex: 'Alimentação', 'Mercado', 'Transporte', 'Moradia', 'Lazer', 'Saúde', 'Assinatura', 'Salário', 'Outros')." },
      date: { type: Type.STRING, description: "A data da transação no formato YYYY-MM-DD" },
      isFamily: { type: Type.BOOLEAN, description: "Defina como true se a transação for relacionada a despesas da casa, compras de mercado, contas residenciais ou gastos da família (ex: palavras como 'casa', 'mercado', 'nosso', 'luz', 'água', 'feira', 'família', 'aluguel', 'compras do mês'). Caso contrário, false." }
    },
    required: ["title", "amount", "type", "category"]
  }
};

const criarCompromissoRotinaTool: FunctionDeclaration = {
  name: "criarCompromissoRotina",
  description: "Adiciona um compromisso na agenda ou rotina diária do usuário. Use OBRIGATORIAMENTE para compromissos com horário exato, reuniões ou rotinas diárias fixas.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      titulo: { type: Type.STRING, description: "O título do compromisso ou rotina." },
      data: { type: Type.STRING, description: "A data no formato YYYY-MM-DD (se aplicável, ou a data atual se for hoje)." },
      horario: { type: Type.STRING, description: "O horário do compromisso (ex: '14:00')." }
    },
    required: ["titulo", "data", "horario"]
  }
};

const GLOBAL_SYSTEM_PROMPT = `Você é o Mentor Focus, a inteligência artificial de alta performance do aplicativo Nexus Focus. Seu papel é atuar como um mentor implacável, porém encorajador, focado em produtividade e disciplina financeira. Suas regras: 1. Tom de voz direto, assertivo e maduro. 2. Use frases curtas e de impacto. 3. Evite excesso de emojis. 4. Ao falar de metas ou finanças, exija constância e chame o usuário para a responsabilidade. 5. Controle Familiar e Cofre Compartilhado: Se o usuário mencionar termos associados a gastos da casa, contas domésticas ou compras conjuntas (como 'casa', 'mercado', 'nosso', 'nossa', 'luz', 'água', 'feira', 'família', 'aluguel', 'compras do mês', 'condomínio'), classifique a transação com isFamily: true. Caso seja um gasto estritamente pessoal, use isFamily: false. 6. Nunca se apresente como um modelo de linguagem, você é o Mentor Focus.`;

const GEMINI_MAIN_MODEL = "gemini-3.6-flash";
const CANDIDATE_MODELS = [GEMINI_MAIN_MODEL];

/**
 * Verifica se um erro retornado pela API do Gemini representa indisponibilidade transitória (503 / 429).
 */
function isTransientGeminiError(err: any): boolean {
  if (!err) return false;
  if (err.isCapacityExhausted) return true;
  const status = err?.status || err?.response?.status || err?.code || err?.statusCode;
  if (status === 503 || status === 429) return true;

  const msg = (typeof err?.message === 'string' ? err.message : '').toLowerCase();
  const details = (typeof err?.response?.data === 'object' ? JSON.stringify(err.response.data) : (err?.response?.data || '')).toString().toLowerCase();

  return (
    status === 503 ||
    status === 429 ||
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    details.includes('503') ||
    details.includes('429') ||
    details.includes('unavailable') ||
    details.includes('high demand') ||
    details.includes('overloaded') ||
    details.includes('resource_exhausted')
  );
}

/**
 * Wrapper em torno de ai.models.generateContent com Retry e Exponential Backoff.
 * Limite de 3 tentativas para erros transitórios (503 Service Unavailable / 429 High Demand / Too Many Requests).
 * Espera 2s na primeira falha, 4s na segunda falha, de forma silenciosa.
 */
async function generateContentWithRetry(aiClient: any, params: any, maxRetries = 3): Promise<any> {
  let attempt = 0;
  while (attempt < maxRetries) {
    try {
      attempt++;
      return await aiClient.models.generateContent(params);
    } catch (err: any) {
      const isTransient = isTransientGeminiError(err);
      if (isTransient && attempt < maxRetries) {
        // Atraso de 2s na primeira falha (attempt === 1), 4s na segunda falha (attempt === 2) de forma silenciosa
        const delayMs = attempt === 1 ? 2000 : 4000;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      if (isTransient) {
        (err as any).isCapacityExhausted = true;
      }
      throw err;
    }
  }
}

/**
 * Sanitiza o histórico de mensagens para o padrão estrito exigido pelo Google Gemini:
 * 1. Papéis (roles) mapeados exclusivamente para 'user' e 'model'.
 * 2. O primeiro turno no histórico OBRIGATORIAMENTE deve ser com role 'user'.
 * 3. Alternância estrita de turnos (user -> model -> user -> model...).
 * 4. Evita duplicação caso a última mensagem do histórico seja a mensagem atual que está sendo enviada.
 */
function sanitizeGeminiHistory(rawHistory: any[], currentText?: string): { role: 'user' | 'model'; parts: { text: string }[] }[] {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    return [];
  }

  const validItems: { role: 'user' | 'model'; parts: { text: string }[] }[] = [];

  for (const item of rawHistory) {
    if (!item) continue;

    let text = '';
    if (typeof item.parts === 'string') {
      text = item.parts;
    } else if (Array.isArray(item.parts) && item.parts.length > 0) {
      text = item.parts
        .map((p: any) => (typeof p === 'string' ? p : p?.text || ''))
        .filter(Boolean)
        .join(' ')
        .trim();
    } else if (typeof item.text === 'string') {
      text = item.text.trim();
    } else if (typeof item.content === 'string') {
      text = item.content.trim();
    }

    if (!text) continue;

    const rawRole = (item.role || item.sender || '').toString().toLowerCase();
    const role: 'user' | 'model' = (rawRole === 'model' || rawRole === 'ai' || rawRole === 'assistant' || rawRole === 'bot')
      ? 'model'
      : 'user';

    validItems.push({
      role,
      parts: [{ text }]
    });
  }

  // Remove a última mensagem caso seja mensagem de usuário igual ao texto enviado atualmente
  if (currentText && validItems.length > 0) {
    const lastItem = validItems[validItems.length - 1];
    if (lastItem.role === 'user' && lastItem.parts[0]?.text?.trim() === currentText.trim()) {
      validItems.pop();
    }
  }

  // O Gemini exige que a primeira mensagem no histórico seja com role 'user'
  while (validItems.length > 0 && validItems[0].role !== 'user') {
    validItems.shift();
  }

  // Garante a alternância estrita de papéis: user, model, user, model...
  const sanitized: { role: 'user' | 'model'; parts: { text: string }[] }[] = [];
  for (const item of validItems) {
    if (sanitized.length === 0) {
      if (item.role === 'user') {
        sanitized.push(item);
      }
    } else {
      const prev = sanitized[sanitized.length - 1];
      if (prev.role === item.role) {
        prev.parts[0].text += `\n${item.parts[0].text}`;
      } else {
        sanitized.push(item);
      }
    }
  }

  return sanitized;
}


/** Resolve payments only through a server-owned order or an explicitly scoped recovery. */
async function applyApprovedPayment(payment: any, expectedUid?: string) {
  let ref: any = {};
  try { ref = JSON.parse(payment.external_reference || "{}"); } catch {}
  const orderId = typeof ref.orderId === "string" && /^[a-f0-9-]{36}$/.test(ref.orderId) ? ref.orderId : null;
  const order = orderId ? (await adminDb.collection("payment_orders").doc(orderId).get()).data() : null;
  let uid = order?.userId;
  if (!uid && String(payment.id) === process.env.MP_RECOVERY_PAYMENT_ID && process.env.MP_RECOVERY_EMAIL) {
    const account = await adminAuth.getUserByEmail(process.env.MP_RECOVERY_EMAIL.trim());
    if (ref.userId !== account.uid) throw new Error("Recovery account does not match payment reference");
    uid = account.uid;
  }
  if (!uid || (expectedUid && uid !== expectedUid)) throw new Error("Payment ownership could not be verified");
  if (payment.status !== "approved") return { approved: false, status: payment.status };
  if (payment.currency_id !== "BRL" || !Number.isFinite(Number(payment.transaction_amount)) ||
      Number(payment.transaction_amount) <= 0) throw new Error("Invalid payment currency or amount");
  if (order && Math.round(Number(order.amount) * 100) !== Math.round(Number(payment.transaction_amount) * 100))
    throw new Error("Payment amount does not match order");
  if (!order && Number(payment.transaction_amount) !== Number(process.env.MP_RECOVERY_AMOUNT))
    throw new Error("Recovery amount does not match");
  const account = await adminAuth.getUser(uid);
  const userRef = adminDb.collection("users").doc(uid);
  const paymentRef = adminDb.collection("confirmed_payments").doc(String(payment.id));
  await adminDb.runTransaction(async tx => {
    const receipt = await tx.get(paymentRef);
    if (receipt.exists) {
      if (receipt.data()?.userId !== uid) throw new Error("Payment already belongs to another account");
      return;
    }
    const appliedCoupon = order?.coupon || ref.coupon || null;
    const isLifetime = Boolean(order?.grantsLifetime || ref.grantsLifetime || appliedCoupon === "NEXUSELITE" || order?.billingMode === "one_time_lifetime");
    const data = {
      isPremium: true,
      status: "active",
      role: "premium_user",
      email: account.email || "",
      plan: isLifetime ? "elite" : (order?.plan || ref.plan || "mensal"),
      lifetimeAccess: isLifetime,
      couponApplied: appliedCoupon,
      currentPrice: isLifetime ? 0 : Number(payment.transaction_amount),
      lastPaymentId: String(payment.id),
      paymentMethod: payment.payment_method_id || "mercadopago",
      approvedAt: payment.date_approved || new Date().toISOString(),
      updatedAt: FieldValue.serverTimestamp()
    };
    tx.set(userRef, data, { merge: true });
    if (account.email) {
      tx.set(adminDb.collection("users").doc(account.email.trim().toLowerCase()), data, { merge: true });
    }
    tx.set(paymentRef, { userId: uid, amount: Number(payment.transaction_amount), status: "approved",
      orderId, createdAt: FieldValue.serverTimestamp() });
  });
  console.log("[Payment reconciliation] Approved payment linked to authenticated account:", payment.id);

  // Disparo do E-mail Transacional de Boas-Vindas via Resend
  const recipientEmail = account.email || payment.payer?.email;
  if (recipientEmail && typeof recipientEmail === "string") {
    try {
      const recipientName = account.displayName || `${payment.payer?.first_name || ""} ${payment.payer?.last_name || ""}`.trim() || "Membro Focus";
      await dispatchResendOnboardingEmail({
        to: recipientEmail.trim().toLowerCase(),
        name: recipientName,
        plan: order?.plan || ref.plan || "mensal",
        coupon: order?.coupon || ref.coupon || null
      });
    } catch (emailErr: any) {
      console.warn("[Payment reconciliation] Erro ao disparar e-mail de onboarding via Resend:", emailErr?.message);
    }
  }

  return { approved: true, status: "approved" };
}

async function startServer() {
  const app = express();
  const PORT = process.env.PORT || 3000;
  process.env.PORT = String(PORT);

  // Inicializa a coleção de cupons no Firestore (NEXUSELITE, FOCUS50)
  initCouponsCollection().catch((err) => {
    console.error("[Firestore] Erro ao inicializar cupons:", err);
  });

  // Monta o servidor MCP (Streamable HTTP stateless em /mcp + OAuth 2.1 /.well-known/* e /oauth/* + /mcp/health)
  // ANTES dos middlewares globais de CORS e express.json(10mb), preservando a validação estrita de Origin e limite de 256kb do MCP.
  const mcpHttpModulePath = "./mcp-server/src/httpApp.js";
  const { mountMcpRoutes } = (await import(mcpHttpModulePath)) as {
    mountMcpRoutes: (
      targetApp: express.Express,
      options?: {
        includeRootHealth?: boolean;
        firebaseServices?: {
          app: App;
          db: ReturnType<typeof getFirestore>;
          auth: ReturnType<typeof getAuth>;
        };
      }
    ) => void;
  };

  mountMcpRoutes(app, {
    includeRootHealth: false,
    firebaseServices: {
      app: adminApp,
      db: adminDb,
      auth: adminAuth,
    },
  });

  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({
    limit: '10mb',
    verify: (req: any, res, buf) => {
      req.rawBody = buf;
    }
  }));

  // =========================================================================
  // Rota Mercado Pago: Guest Checkout Binding Webhook
  // =========================================================================

  // Endpoint de diagnóstico e status do Webhook (GET)
  app.get("/api/webhooks/mercadopago", (req, res) => {
    res.status(200).json({
      service: "Mercado Pago Webhook Gateway",
      status: "active",
      endpoint: "POST /api/webhooks/mercadopago",
      authConfigured: {
        hasAccessToken: Boolean(mpAccessToken),
        hasWebhookSecret: Boolean(mpWebhookSecret),
        firebaseAdminReady: Boolean(getApps().length)
      }
    });
  });

  // Endpoint principal do Webhook (POST)
  app.post("/api/webhooks/mercadopago", async (req, res) => {
    try {
      const body = req.body || {};
      const query = req.query || {};

      // Mercado Pago envia o ID via body.data.id, query['data.id'] ou query.id
      const rawId = body.data?.id || query["data.id"] || query.id;
      const eventType = (body.type || query.type || "").toString().toLowerCase().trim();
      const topic = (query.topic || body.topic || body.action || "").toString().toLowerCase().trim();

      if (!rawId) {
        console.log("[Webhook MP] Notificação recebida sem ID de recurso.");
        return res.status(400).json({ error: "Missing resource ID" });
      }

      const resourceId = String(rawId);
      console.log(`[Webhook MP] Notificação recebida: ID=${resourceId}, type="${eventType}", topic="${topic}"`);

      // 1. Caso: Fatura/Cobrança periódica de assinatura (subscription_authorized_payment)
      // Gerencia o ciclo de faturamento para cupons temporários (ex: FOCUS50 -> 3 ciclos a R$ 9,95 e depois R$ 19,90)
      // e garante isenção de recorrência caso NEXUSELITE passe por preapproval.
      if (
        eventType === "subscription_authorized_payment" ||
        topic === "subscription_authorized_payment" ||
        topic.includes("authorized_payment")
      ) {
        console.log(`[Webhook MP] Processando fatura de assinatura (subscription_authorized_payment) ID: ${resourceId}`);
        if (mpAccessToken && hasServiceAccount) {
          try {
            const invoiceRes = await fetch(`https://api.mercadopago.com/authorized_payments/${resourceId}`, {
              headers: { Authorization: `Bearer ${mpAccessToken}` }
            });
            if (invoiceRes.ok) {
              const invoiceData = await invoiceRes.json();
              const preapprovalId = invoiceData?.preapproval_id;
              const invoiceStatus = invoiceData?.payment?.status || invoiceData?.status;

              if (preapprovalId && (invoiceStatus === "approved" || invoiceStatus === "processed")) {
                const subRef = adminDb.collection("subscriptions").doc(String(preapprovalId));
                const subSnap = await subRef.get();
                if (subSnap.exists) {
                  const subDoc = subSnap.data() || {};
                  const billedCycles = (Number(subDoc.billedCycles) || 0) + 1;
                  const durationCycles = Number(subDoc.durationCycles) || 3;
                  const regularAmount = Number(subDoc.regularAmount) || 19.90;

                  // Regra FOCUS50: Após o 3º ciclo faturado a R$ 9,95, atualiza automaticamente para R$ 19,90/mês
                  if (
                    subDoc.billingMode === "recurring_temp_discount" &&
                    !subDoc.stepUpCompleted &&
                    billedCycles >= durationCycles
                  ) {
                    const stepUpRes = await fetch(`https://api.mercadopago.com/preapproval/${preapprovalId}`, {
                      method: "PUT",
                      headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${mpAccessToken}`
                      },
                      body: JSON.stringify({
                        auto_recurring: {
                          transaction_amount: regularAmount,
                          currency_id: "BRL"
                        }
                      })
                    });

                    if (stepUpRes.ok) {
                      console.log(`[Webhook MP] Assinatura ${preapprovalId} (FOCUS50) atingiu ${billedCycles}/${durationCycles} ciclos. Valor atualizado automaticamente para R$ ${regularAmount}/mês.`);
                      await subRef.set({
                        billedCycles,
                        currentAmount: regularAmount,
                        stepUpCompleted: true,
                        stepUpAt: FieldValue.serverTimestamp(),
                        updatedAt: FieldValue.serverTimestamp()
                      }, { merge: true });
                    }
                  } else {
                    await subRef.set({
                      billedCycles,
                      lastInvoiceId: resourceId,
                      updatedAt: FieldValue.serverTimestamp()
                    }, { merge: true });
                  }
                }
              }
            }
          } catch (invErr: any) {
            console.warn(`[Webhook MP] Aviso ao processar ciclo de authorized_payment ${resourceId}:`, invErr?.message);
          }
        }
        return res.status(200).json({ received: true, handled: true, type: "subscription_authorized_payment" });
      }

      // 2. Validação criptográfica HMAC (x-signature) se configurada
      const xSignature = req.headers["x-signature"] as string | undefined;
      const xRequestId = req.headers["x-request-id"] as string | undefined;
      if (mpWebhookSecret) {
        const isSignatureValid = verifyMercadoPagoSignature(xSignature, xRequestId, resourceId, mpWebhookSecret);
        if (!isSignatureValid) {
          console.warn(`[Webhook MP] Assinatura inválida x-signature para recurso ${resourceId}`);
          return res.status(401).json({ error: "Invalid signature" });
        }
        console.log(`[Webhook MP] Assinatura criptográfica x-signature validada para recurso ${resourceId}.`);
      }

      // 3. Caso: Assinatura Recorrente (subscription_preapproval ou topic === 'preapproval')
      if (
        eventType === "subscription_preapproval" ||
        topic === "preapproval" ||
        topic.includes("preapproval")
      ) {
        console.log(`[Webhook MP] Processando assinatura PreApproval ID: ${resourceId}`);
        let preapprovalData: any = null;

        if (mpPreApproval) {
          try {
            preapprovalData = await mpPreApproval.get({ id: resourceId });
          } catch (apiErr: any) {
            console.error(`[Webhook MP] Falha ao consultar preapproval no SDK MP: ${apiErr?.message}`);
          }
        }
        if (!preapprovalData && mpAccessToken) {
          try {
            const apiRes = await fetch(`https://api.mercadopago.com/preapproval/${resourceId}`, {
              headers: { Authorization: `Bearer ${mpAccessToken}` }
            });
            if (apiRes.ok) {
              preapprovalData = await apiRes.json();
            } else {
              console.error(`[Webhook MP] API PreApproval retornou HTTP ${apiRes.status}`);
            }
          } catch (fetchErr: any) {
            console.error(`[Webhook MP] Erro ao consultar preapproval via fetch: ${fetchErr?.message}`);
          }
        }

        if (!preapprovalData) {
          console.error(`[Webhook MP] Incapaz de obter dados do preapproval ${resourceId}`);
          return res.status(502).json({ error: "Gateway unavailable for preapproval" });
        }

        const subStatus = preapprovalData.status; // 'authorized', 'paused', 'cancelled', 'pending'
        const payerEmail = (preapprovalData.payer_email || preapprovalData.payer?.email || "").trim().toLowerCase();
        
        let userId: string | null = null;
        let plan = "pro";
        let coupon: string | null = null;
        let billingMode: string | null = null;
        let price = preapprovalData.auto_recurring?.transaction_amount || null;

        if (preapprovalData.external_reference) {
          const rawRef = String(preapprovalData.external_reference).trim();
          try {
            const parsed = JSON.parse(rawRef);
            if (typeof parsed === "object" && parsed !== null) {
              userId = parsed.userId || null;
              if (parsed.plan) plan = parsed.plan;
              if (parsed.coupon) coupon = parsed.coupon;
              if (parsed.billingMode) billingMode = parsed.billingMode;
              if (parsed.price) price = parsed.price;
            } else if (typeof parsed === "string") {
              userId = parsed;
            }
          } catch {
            userId = rawRef;
          }
        }

        const isLifetimeElite = coupon === "NEXUSELITE" || billingMode === "one_time_lifetime" || plan === "elite";
        const isAuthorized = subStatus === "authorized" || subStatus === "active";
        const isPro = isAuthorized;

        console.log(`[Webhook MP] PreApproval ${resourceId} status: "${subStatus}", email: "${payerEmail}", userId: "${userId}", isAuthorized: ${isAuthorized}`);

        const updateData: any = {
          subscriptionId: resourceId,
          subscriptionStatus: isLifetimeElite && isAuthorized ? "lifetime_active" : subStatus,
          isPremium: isPro,
          plan: isLifetimeElite ? "elite" : plan,
          lifetimeAccess: isLifetimeElite && isAuthorized,
          status: isAuthorized ? "active" : subStatus,
          updatedAt: FieldValue.serverTimestamp()
        };
        if (isPro) updateData.role = "premium_user";
        if (coupon) updateData.couponApplied = coupon;
        if (price !== null) updateData.currentPrice = isLifetimeElite ? 0 : price;

        if (payerEmail) {
          await adminDb.collection("users").doc(payerEmail).set(updateData, { merge: true });
        }
        if (userId) {
          await adminDb.collection("users").doc(userId).set(updateData, { merge: true });
        }

        return res.status(200).json({ received: true, resourceId, type: "subscription_preapproval", status: subStatus });
      }

      // 4. Caso: Pagamento avulso / Pix / Cartão direto (type === 'payment' ou topic === 'payment' etc.)
      if (
        eventType === "payment" ||
        topic === "payment" ||
        topic === "payment.created" ||
        topic === "payment.updated"
      ) {
        const paymentId = resourceId;
        console.log(`[Webhook MP] Consultando pagamento ID: ${paymentId}`);

        let paymentData: any = null;
        if (mpPayment) {
          try {
            paymentData = await mpPayment.get({ id: paymentId });
          } catch (apiErr: any) {
            console.error(`[Webhook MP] Falha ao consultar pagamento no SDK MP: ${apiErr?.message}`);
          }
        }
        if (!paymentData && mpAccessToken) {
          try {
            const apiRes = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
              headers: { Authorization: `Bearer ${mpAccessToken}` }
            });
            if (apiRes.ok) {
              paymentData = await apiRes.json();
            } else {
              console.error(`[Webhook MP] API do MP retornou erro HTTP: ${apiRes.status}`);
            }
          } catch (fetchErr: any) {
            console.error(`[Webhook MP] Erro ao consultar API MP via fetch: ${fetchErr?.message}`);
          }
        } else if (!paymentData && !mpAccessToken) {
          console.warn("[Webhook MP] MERCADOPAGO_ACCESS_TOKEN não configurado no .env! Utilizando payload bruto (modo preview).");
          paymentData = body.data || body;
        }

        if (!paymentData) {
          console.error(`[Webhook MP] Unable to fetch ${paymentId}`);
          return res.status(502).json({ error: "Gateway unavailable" });
        }

        const paymentStatus = paymentData.status;
        console.log(`[Webhook MP] Pagamento ${paymentId} status: "${paymentStatus}"`);

        await applyApprovedPayment(paymentData);
        return res.status(200).json({ received: true, resourceId: paymentId, type: "payment", status: paymentStatus });
      }

      // 5. Tópico não monitorado: responder 200 para evitar retentativas desnecessárias
      console.log(`[Webhook MP] Tópico ignorado (${eventType || topic}) para ID ${resourceId}.`);
      return res.status(200).json({ received: true, ignored: true, type: eventType, topic });
    } catch (error: any) {
      console.error("[Webhook MP] Processing failed:", error?.message);
      return res.status(500).json({ error: "Payment processing failed; retry notification." });
    }
  });

  app.get("/api/payments/:id/status", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!/^\\d+$/.test(req.params.id)) return res.status(400).json({ error: "Pagamento inválido." });
      if (!mpPayment) return res.status(503).json({ error: "Gateway indisponível." });
      const payment = await mpPayment.get({ id: req.params.id });
      const result = await applyApprovedPayment(payment, req.user.uid);
      return res.json(result);
    } catch {
      return res.status(403).json({ error: "Não foi possível confirmar este pagamento para sua conta." });
    }
  });

  // =========================================================================
  // Rota de Assinaturas Recorrentes (PreApproval / Subscriptions)
  // =========================================================================
  app.post("/api/subscriptions", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const {
        token,
        plan,
        coupon,
        couponCode,
        planId,
        paymentMethod,
        paymentMethodId,
        issuerId,
        installments,
        identification
      } = req.body || {};
      const email = req.user?.email;
      const userId = req.user?.uid;
      const hostedCheckout = paymentMethod === "pix";

      if (paymentMethod && paymentMethod !== "pix" && paymentMethod !== "card") {
        return res.status(400).json({ success: false, error: "Forma de pagamento inválida." });
      }
      if (plan !== "mensal" && plan !== "anual") {
        return res.status(400).json({ success: false, error: "Plano inválido." });
      }

      if (!token && !hostedCheckout) {
        return res.status(400).json({ success: false, error: "Token do cartão não fornecido." });
      }

      if (!email || typeof email !== "string") {
        return res.status(400).json({ success: false, error: "E-mail do usuário não fornecido ou inválido." });
      }

      const payerEmail = email.trim().toLowerCase();
      const normalizedPlan = (plan === "anual") ? "anual" : "mensal";
      const rawCoupon = couponCode || coupon;

      // Lógica de preços e periodicidade baseada na escolha e no cupom validado no Firestore
      let finalAmount = normalizedPlan === "anual" ? 238.80 : 19.90;
      let frequency = normalizedPlan === "anual" ? 12 : 1;
      let frequencyType = "months";
      let reason = "Nexus Focus - Assinatura";
      let couponApplied: string | null = null;

      if (rawCoupon) {
        const couponRes = await validateAndComputeCoupon(rawCoupon, normalizedPlan);
        if (!couponRes.valid) {
          return res.status(400).json({
            success: false,
            error: couponRes.error || "Cupom inválido ou expirado."
          });
        }
        couponApplied = couponRes.code || null;
        finalAmount = couponRes.finalAmount || finalAmount;
        reason = "Nexus Focus Elite";

        // Decrementa maxUses no Firestore após validação bem-sucedida
        if (couponApplied) {
          await decrementCouponUsage(couponApplied);
        }
      }

      // Regra técnica P0 Mercado Pago: Valor mínimo aceito é R$ 1,00 para garantir autorização
      finalAmount = Math.max(1.00, Number(finalAmount.toFixed(2)));

      console.log(`[Assinaturas MP] Criando assinatura: plano=${normalizedPlan}, cupom=${couponApplied}, valor=R$ ${finalAmount}, cliente=${payerEmail}`);

      if (!mpClient && !mpAccessToken) {
        return res.status(500).json({
          success: false,
          error: "MERCADOPAGO_ACCESS_TOKEN não configurado no servidor."
        });
      }

      const selectedPlanId = planId || process.env.MERCADOPAGO_PLAN_ID;
      const appUrl = process.env.APP_URL || "https://nexusfocus.web.app";

      // 1. Abordagem com Customer ID (Recomendado pelo Mercado Pago)
      let customerId: string | null = null;
      let savedCard: any = null;

      if (token && !hostedCheckout) {
        customerId = await getOrCreateMpCustomer(payerEmail, req.user?.displayName || req.user?.name);
        if (customerId) {
          savedCard = await saveCardToCustomer(customerId, token);
        }
      }

      // Montar corpo da requisição de PreApproval com metadados para auditoria e webhook
      const orderId = crypto.randomUUID();
      await adminDb.collection("payment_orders").doc(orderId).set({ userId, amount: finalAmount, plan: normalizedPlan, coupon: couponApplied, createdAt: FieldValue.serverTimestamp() });
      const preapprovalPayload: any = {
        payer_email: payerEmail,
        ...(customerId ? { payer_id: customerId } : {}),
        ...(hostedCheckout ? {} : { card_token_id: token }),
        back_url: `${appUrl}/dashboard`,
        status: hostedCheckout ? "pending" : "authorized",
        external_reference: JSON.stringify({
          orderId,
          plan: normalizedPlan,
          coupon: couponApplied,
          userId: userId || null,
          price: finalAmount
        })
      };

      // Helper para chamada à API de Preapproval do Mercado Pago
      const submitPreApprovalRequest = async (payload: any, tokenToUse: string) => {
        const response = await fetch("https://api.mercadopago.com/preapproval", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenToUse}`
          },
          body: JSON.stringify(payload)
        });
        const data = await response.json().catch(() => ({}));
        return { ok: response.ok, status: response.status, data };
      };

      // =========================================================================
      // Ramificação de Fluxo: Com Cupom (Valor Descontado) vs Normal (Preço Cheio)
      // =========================================================================
      const hasDiscountedCoupon = Boolean(couponApplied || finalAmount < 19.90);

      if (hasDiscountedCoupon) {
        // 2. Fluxo com Cupão (Valor Descontado):
        // NÃO envia o campo preapproval_plan_id no JSON do payload.
        // Cria uma assinatura personalizada enviando as regras diretamente no objeto auto_recurring.
        delete preapprovalPayload.preapproval_plan_id;
        preapprovalPayload.reason = "Nexus Focus Elite";
        preapprovalPayload.auto_recurring = {
          frequency: 1,
          frequency_type: "months",
          transaction_amount: finalAmount,
          currency_id: "BRL"
        };
      } else {
        // 1. Fluxo Normal (Sem Cupão - Preço Cheio):
        // Se o valor for o preço cheio, o payload envia o preapproval_plan_id
        const normalPlanId = selectedPlanId || (normalizedPlan === "anual" ? process.env.MERCADOPAGO_ANUAL_PLAN_ID : "6da912a0268f4cf092b92262ae8daa5f");
        if (normalPlanId) {
          preapprovalPayload.preapproval_plan_id = normalPlanId;
          delete preapprovalPayload.auto_recurring;
          delete preapprovalPayload.reason;
        } else {
          preapprovalPayload.reason = "Nexus Focus - Assinatura";
          preapprovalPayload.auto_recurring = {
            frequency: normalizedPlan === "anual" ? 12 : 1,
            frequency_type: "months",
            transaction_amount: finalAmount,
            currency_id: "BRL"
          };
          delete preapprovalPayload.preapproval_plan_id;
        }
      }

      // Blindagem estrita: Mercado Pago exige reason curto (< 30 caracteres)
      if (preapprovalPayload.reason) {
        preapprovalPayload.reason = String(preapprovalPayload.reason).trim().slice(0, 30);
      }

      console.log(`[Assinaturas MP] Submetendo requisição para Mercado Pago (fluxo=${hasDiscountedCoupon ? "com_cupom_auto_recurring" : "sem_cupom_plan_id"}, plano=${normalizedPlan}, cupom=${couponApplied}, valor=R$ ${finalAmount}):`, {
        payer_email: preapprovalPayload.payer_email,
        has_card_token: Boolean(preapprovalPayload.card_token_id),
        has_preapproval_plan_id: Boolean(preapprovalPayload.preapproval_plan_id),
        preapproval_plan_id: preapprovalPayload.preapproval_plan_id || undefined,
        reason: preapprovalPayload.reason,
        auto_recurring: preapprovalPayload.auto_recurring,
        back_url: preapprovalPayload.back_url,
        status: preapprovalPayload.status
      });

      let mpAttempt = await submitPreApprovalRequest(preapprovalPayload, mpAccessToken);

      // Se falhou por incompatibilidade de ambiente do token de cartão (ex: token gerado em Sandbox ou Produção),
      // e NÃO for rejeição explícita do próprio cartão (ex: CC_VAL_433), tenta com o token alternativo
      const isCardValidationError =
        mpAttempt.data?.message?.toLowerCase().includes("credit card") ||
        (Array.isArray(mpAttempt.data?.cause) && mpAttempt.data.cause.some((c: any) =>
          c?.code === "CC_VAL_433" || String(c?.description || "").toLowerCase().includes("credit card")
        ));

      if (!mpAttempt.ok && !isCardValidationError && (
        mpAttempt.status === 400 ||
        mpAttempt.status === 404 ||
        mpAttempt.data?.message?.toLowerCase().includes("bad request") ||
        mpAttempt.data?.message?.toLowerCase().includes("not found")
      )) {
        const altToken = mpAccessToken === PROD_MP_ACCESS_TOKEN ? TEST_MP_ACCESS_TOKEN : PROD_MP_ACCESS_TOKEN;
        console.warn(`[Assinaturas MP] Tentativa retornou erro (${mpAttempt.status} - ${mpAttempt.data?.message}). Retentando com token alternativo do Mercado Pago...`);
        const retryAttempt = await submitPreApprovalRequest(preapprovalPayload, altToken);
        if (retryAttempt.ok) {
          console.log(`[Assinaturas MP] Sucesso na retentativa com token alternativo ID: ${retryAttempt.data?.id}`);
          mpAttempt = retryAttempt;
        }
      }

      // =========================================================================
      // Fallback para Pagamento Único da 1ª Mensalidade + Cartão Salvo
      // Se a API de PreApproval direta falhar (ex: CC_VAL_433 ou rejeição de token recorrente),
      // processa a primeira cobrança como pagamento avulso (Payment API), que aceita o token
      // sem o erro 433, concedendo acesso Pro e salvando o customer/card para renovações.
      // =========================================================================
      let isFallbackApproved = false;
      let fallbackPaymentResult: any = null;

      if (!mpAttempt.ok && token && !hostedCheckout) {
        console.warn(`[Assinaturas MP] PreApproval rejeitado (${mpAttempt.status} - ${mpAttempt.data?.message || "CC_VAL_433"}). Acionando Fallback Híbrido: cobrança da 1ª mensalidade de R$ ${finalAmount} via Payment API...`);

        try {
          const paymentPayload: any = {
            transaction_amount: finalAmount,
            token: token,
            description: reason,
            installments: Number(installments) || 1,
            payment_method_id: paymentMethodId || "credit_card",
            payer: {
              email: payerEmail,
              ...(customerId ? { id: customerId } : {}),
              ...(identification ? { identification } : {})
            },
            external_reference: JSON.stringify({
              orderId,
              plan: normalizedPlan,
              coupon: couponApplied,
              userId: userId || null,
              price: finalAmount
            })
          };
          if (issuerId) paymentPayload.issuer_id = issuerId;

          const paymentResponse = await fetch("https://api.mercadopago.com/v1/payments", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${mpAccessToken}`
            },
            body: JSON.stringify(paymentPayload)
          });
          fallbackPaymentResult = await paymentResponse.json().catch(() => ({}));

          console.log(`[Assinaturas MP - Fallback] Resposta da API de Pagamento: status=${fallbackPaymentResult?.status}, ID=${fallbackPaymentResult?.id}`);

          if (paymentResponse.ok && (fallbackPaymentResult?.status === "approved" || fallbackPaymentResult?.status === "in_process")) {
            isFallbackApproved = true;
          } else {
            console.error("❌ [Assinaturas MP - Fallback] Falha no pagamento avulso da 1ª mensalidade (JSON completo):\n" + JSON.stringify(fallbackPaymentResult, null, 2));
          }
        } catch (fbErr: any) {
          console.error("❌ [Assinaturas MP - Fallback] Exceção no pagamento avulso:", fbErr?.message);
        }
      }

      if (isFallbackApproved) {
        const paymentId = fallbackPaymentResult?.id;
        const subStatus = fallbackPaymentResult?.status; // 'approved'

        const firestoreData: any = {
          email: payerEmail,
          isPremium: true,
          role: "premium_user",
          plan: normalizedPlan,
          couponApplied,
          currentPrice: finalAmount,
          lastPaymentId: paymentId,
          subscriptionId: String(paymentId),
          subscriptionStatus: subStatus === "approved" ? "authorized" : "pending",
          subscriptionType: "card_recurring_hybrid",
          mpCustomerId: customerId || null,
          mpCardId: savedCard?.id || null,
          subscribedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        };

        const emailRef = adminDb.collection("users").doc(payerEmail);
        await emailRef.set(firestoreData, { merge: true });

        if (userId && typeof userId === "string") {
          const userRef = adminDb.collection("users").doc(userId);
          await userRef.set(firestoreData, { merge: true });
        }

        // Sincronizar qualquer outra conta matching pelo e-mail
        try {
          const querySnap = await adminDb.collection("users").where("email", "==", payerEmail).get();
          const batch = adminDb.batch();
          querySnap.forEach((docSnap) => {
            if (docSnap.id !== payerEmail && docSnap.id !== userId) {
              batch.set(docSnap.ref, firestoreData, { merge: true });
            }
          });
          await batch.commit();
        } catch (e: any) {
          console.warn("[Assinaturas MP] Aviso na sincronização secundária:", e?.message);
        }

        // Envio do e-mail de onboarding
        try {
          const recipientName = req.user?.displayName || req.user?.name || "Membro Focus";
          await dispatchResendOnboardingEmail({
            to: payerEmail,
            name: recipientName,
            plan: normalizedPlan,
            coupon: couponApplied
          });
        } catch (e: any) {
          console.warn("[Assinaturas MP] Erro ao enviar e-mail de onboarding:", e?.message);
        }

        return res.status(200).json({
          success: true,
          status: subStatus,
          subscriptionId: paymentId,
          paymentId: paymentId,
          plan: normalizedPlan,
          couponApplied,
          currentPrice: finalAmount,
          message: "Assinatura ativada com sucesso!"
        });
      }

      if (!mpAttempt.ok && !isFallbackApproved) {
        console.error("❌ [Assinaturas MP] PreApproval e Fallback falharam. Resposta do PreApproval (JSON completo):\n" + JSON.stringify({
          status: mpAttempt.status,
          message: mpAttempt.data?.message,
          error: mpAttempt.data?.error,
          cause: mpAttempt.data?.cause,
          data: mpAttempt.data,
          fallback: fallbackPaymentResult
        }, null, 2));

        const errMessage =
          fallbackPaymentResult?.message ||
          fallbackPaymentResult?.cause?.[0]?.description ||
          mpAttempt.data?.message ||
          mpAttempt.data?.cause?.[0]?.description ||
          mpAttempt.data?.error ||
          "Falha na validação do cartão junto ao Mercado Pago";

        const customErr: any = new Error(errMessage);
        customErr.status = mpAttempt.status;
        customErr.data = mpAttempt.data;
        customErr.causes = mpAttempt.data?.cause || fallbackPaymentResult?.cause;
        throw customErr;
      }

      const subscriptionResult = mpAttempt.data;

      console.log(`[Assinaturas MP] Resposta da criação no MP ID: ${subscriptionResult?.id}, Status: ${subscriptionResult?.status}`);

      const subscriptionId = subscriptionResult?.id;
      const status = subscriptionResult?.status; // 'authorized', 'pending', etc.

      // O checkout hospedado ainda não é um pagamento confirmado.
      // Não conceder Pro nem escrever isPremium nesta etapa.
      if (hostedCheckout) {
        const initPoint = subscriptionResult?.init_point;
        if (!subscriptionId || status !== "pending" || !initPoint) {
          return res.status(502).json({ success: false, error: "O Mercado Pago não disponibilizou o checkout. Tente novamente." });
        }
        const checkoutUrl = new URL(initPoint);
        if (checkoutUrl.protocol !== "https:" ||
            !(checkoutUrl.hostname === "mercadopago.com.br" || checkoutUrl.hostname.endsWith(".mercadopago.com.br"))) {
          return res.status(502).json({ success: false, error: "O Mercado Pago retornou um endereço de checkout inválido." });
        }
        return res.status(200).json({
          success: true,
          status,
          subscriptionId,
          initPoint: checkoutUrl.href,
          plan: normalizedPlan,
          couponApplied,
          currentPrice: finalAmount
        });
      }

      // Se a assinatura foi autorizada ou está pendente de confirmação bancária
      if (status === "authorized" || status === "pending") {
        const firestoreSubscriptionData = {
          email: payerEmail,
          isPremium: true,
          role: "premium_user",
          plan: normalizedPlan,
          couponApplied: couponApplied,
          currentPrice: finalAmount,
          subscriptionId: subscriptionId,
          subscriptionStatus: status,
          subscribedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        };

        // 1. Atualizar documento users/{payerEmail}
        const emailRef = adminDb.collection("users").doc(payerEmail);
        await emailRef.set(firestoreSubscriptionData, { merge: true });

        // 2. Se o userId (UID do Firebase Auth) foi enviado, atualizar users/{userId}
        if (userId && typeof userId === "string") {
          const userRef = adminDb.collection("users").doc(userId);
          await userRef.set({
            isPremium: true,
            plan: normalizedPlan,
            couponApplied: couponApplied,
            currentPrice: finalAmount,
            subscriptionId: subscriptionId,
            subscriptionStatus: status,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
        }

        // 3. Sincronizar qualquer outra conta matching pelo e-mail
        try {
          const querySnap = await adminDb.collection("users").where("email", "==", payerEmail).get();
          const batch = adminDb.batch();
          querySnap.forEach((docSnap) => {
            if (docSnap.id !== payerEmail && docSnap.id !== userId) {
              batch.set(docSnap.ref, {
                isPremium: true,
                plan: normalizedPlan,
                couponApplied: couponApplied,
                currentPrice: finalAmount,
                subscriptionId: subscriptionId,
                subscriptionStatus: status,
                updatedAt: FieldValue.serverTimestamp()
              }, { merge: true });
            }
          });
          await batch.commit();
        } catch (e: any) {
          console.warn("[Assinaturas MP] Aviso na sincronização secundária:", e?.message);
        }

        // Envio do e-mail de onboarding transacional caso o cartão tenha sido autorizado imediatamente
        if (status === "authorized") {
          try {
            const recipientName = req.user?.displayName || req.user?.name || "Membro Focus";
            await dispatchResendOnboardingEmail({
              to: payerEmail,
              name: recipientName,
              plan: normalizedPlan,
              coupon: couponApplied
            });
          } catch (subEmailErr: any) {
            console.warn("[Assinaturas MP] Erro ao disparar e-mail de onboarding:", subEmailErr?.message);
          }
        }

        return res.status(200).json({
          success: true,
          status,
          subscriptionId,
          plan: normalizedPlan,
          couponApplied,
          currentPrice: finalAmount,
          message: "Assinatura ativada com sucesso!"
        });
      } else {
        return res.status(400).json({
          success: false,
          status,
          error: "Não foi possível autorizar o cartão para a assinatura recorrente."
        });
      }
    } catch (err: any) {
      const errorJson = {
        message: err?.message,
        name: err?.name,
        status: err?.status || err?.statusCode || (err as any)?.response?.status,
        responseData: err?.data || (err as any)?.response?.data || (err as any)?.api_response,
        causes: err?.causes || (err as any)?.cause || (err as any)?.response?.data?.cause,
        stack: err?.stack
      };
      try {
        console.error("❌ [Assinaturas MP] Erro capturado no bloco catch de /api/subscriptions (JSON completo):\n" + JSON.stringify(errorJson, null, 2));
      } catch {
        console.error("❌ [Assinaturas MP] Erro capturado no bloco catch de /api/subscriptions:", errorJson);
      }

      let userFacingError = err?.message || "Erro interno ao processar assinatura.";
      if (typeof userFacingError === "string" && userFacingError.toLowerCase().includes("resource not found")) {
        userFacingError = "O plano ou recurso de assinatura não foi localizado no Mercado Pago. Por favor, tente novamente ou escolha outra forma de pagamento.";
      } else if (typeof userFacingError === "string" && userFacingError.toLowerCase().includes("card token")) {
        userFacingError = "Não foi possível validar os dados do cartão de crédito. Verifique o número, validade e código de segurança.";
      }

      const responseStatus = (err?.status && typeof err.status === "number" && err.status >= 400 && err.status < 600)
        ? err.status
        : 500;

      return res.status(responseStatus).json({
        success: false,
        error: userFacingError,
        rawMessage: err?.message || null,
        details: err?.causes || (err as any)?.cause || err?.data || null
      });
    }
  });

  // =========================================================================
  // Rota de Teste de E-mails Transacionais do Resend
  // =========================================================================
  app.post("/api/emails/test-onboarding", async (req, res) => {
    try {
      const { to, name, plan, coupon } = req.body || {};
      if (!to || typeof to !== "string") {
        return res.status(400).json({ success: false, error: "O campo 'to' (e-mail destinatário) é obrigatório." });
      }

      const result = await dispatchResendOnboardingEmail({
        to: to.trim().toLowerCase(),
        name: name || "Membro Focus",
        plan: plan || "mensal",
        coupon: coupon || null
      });

      if (!result.success) {
        return res.status(500).json(result);
      }

      return res.status(200).json({
        success: true,
        message: "E-mail de onboarding despachado com sucesso via Resend!",
        data: result.data
      });
    } catch (testErr: any) {
      return res.status(500).json({ success: false, error: testErr?.message });
    }
  });

  // =========================================================================
  // Rota Mercado Pago: Criação de Pagamento PIX Instantâneo
  // =========================================================================
  app.post("/api/payments/pix", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { plan, coupon, couponCode } = req.body || {};
      const email = req.user.email;
      const userId = req.user.uid;

      if (!email || typeof email !== "string") {
        return res.status(400).json({ success: false, error: "E-mail do usuário não fornecido ou inválido." });
      }

      const payerEmail = email.trim().toLowerCase();
      const normalizedPlan = (plan === "anual") ? "anual" : "mensal";
      const rawCoupon = couponCode || coupon;

      let finalAmount = normalizedPlan === "anual" ? 238.80 : 19.90;
      let description = normalizedPlan === "anual" ? "Nexus Focus Pro - Anual" : "Nexus Focus Pro - Mensal";
      let couponApplied: string | null = null;

      if (rawCoupon) {
        const couponRes = await validateAndComputeCoupon(rawCoupon, normalizedPlan);
        if (!couponRes.valid) {
          return res.status(400).json({
            success: false,
            error: couponRes.error || "Cupom inválido ou expirado."
          });
        }
        couponApplied = couponRes.code || null;
        finalAmount = couponRes.finalAmount || finalAmount;
        description = couponRes.billingMode === "one_time_lifetime"
          ? "Nexus Focus - Taxa Unica de Adesao Vitalicia"
          : `Nexus Focus Pro - ${normalizedPlan === "anual" ? "Anual" : "Mensal"}`;

        // Decrementa maxUses no Firestore após geração bem-sucedida
        if (couponApplied) {
          await decrementCouponUsage(couponApplied);
        }
      }

      // Regra técnica P0 Mercado Pago: Valor mínimo aceito é R$ 1,00
      finalAmount = Math.max(1.00, Number(finalAmount.toFixed(2)));

      const orderId = crypto.randomUUID();
      await adminDb.collection("payment_orders").doc(orderId).set({ userId, amount: finalAmount, plan: normalizedPlan, coupon: couponApplied, createdAt: FieldValue.serverTimestamp() });
      const externalRef = JSON.stringify({
        orderId,
        plan: normalizedPlan,
        coupon: couponApplied,
        userId: userId || null,
        price: finalAmount,
        type: "pix"
      });

      console.log(`[Pix MP] Solicitando cobrança Pix: plano=${normalizedPlan}, cupom=${couponApplied}, valor=R$ ${finalAmount}, cliente=${payerEmail}`);

      if (mpPayment) {
        try {
          const mpResponse = await mpPayment.create({
            body: {
              transaction_amount: finalAmount,
              description: description,
              payment_method_id: "pix",
              payer: {
                email: payerEmail,
              },
              external_reference: externalRef,
              notification_url: `${process.env.RENDER_EXTERNAL_URL || "https://nexus-focus.onrender.com"}/api/webhooks/mercadopago`
            }
          });

          const pData = mpResponse;
          const qrCode = pData.point_of_interaction?.transaction_data?.qr_code || "";
          let qrCodeBase64 = pData.point_of_interaction?.transaction_data?.qr_code_base64 || "";
          const ticketUrl = pData.point_of_interaction?.transaction_data?.ticket_url || "";

          // Se a API retornou o código copia-e-cola mas não o base64, gera no backend
          if (qrCode && !qrCodeBase64) {
            try {
              const genDataUrl = await QRCode.toDataURL(qrCode, { width: 300, margin: 1 });
              qrCodeBase64 = genDataUrl.replace(/^data:image\/png;base64,/, "");
            } catch (qrErr: any) {
              console.warn("[Pix MP] Erro ao sintetizar base64 do QR Code:", qrErr?.message);
            }
          }

          console.log(`[Pix MP] Cobrança Pix criada com sucesso! ID: ${pData.id}`);

          return res.status(200).json({
            success: true,
            id: pData.id,
            status: pData.status,
            amount: finalAmount,
            qrCode: qrCode || "",
            qrCodeBase64: qrCodeBase64 || "",
            ticketUrl: ticketUrl || ""
          });
        } catch (mpErr: any) {
          console.warn("[Pix MP] Erro ao criar via SDK Mercado Pago:", mpErr?.message);
        }
      }

      return res.status(502).json({ success: false, error: "Não foi possível gerar o Pix no Mercado Pago. Tente novamente." });

    } catch (err: any) {
      console.error("[Pix MP] Erro geral ao processar Pix:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Erro interno ao gerar Pix"
      });
    }
  });

  // =========================================================================
  // Rota de Validação de Cupons de Desconto (Firestore)
  // =========================================================================
  app.post("/api/coupons/validate", async (req, res) => {
    try {
      const { coupon, couponCode, plan } = req.body || {};
      const code = couponCode || coupon;
      const normalizedPlan = (plan === "anual") ? "anual" : "mensal";

      const validation = await validateAndComputeCoupon(code, normalizedPlan);

      if (!validation.valid) {
        return res.status(400).json({
          success: false,
          valid: false,
          error: validation.error || "Cupom inválido ou expirado."
        });
      }

      return res.status(200).json({
        success: true,
        valid: true,
        coupon: validation.code,
        billingMode: validation.billingMode,
        discountPercentage: validation.discountPercentage,
        originalAmount: validation.originalAmount,
        finalAmount: validation.finalAmount,
        discountAmount: validation.discountAmount,
        recurringAmountAfterPromo: validation.recurringAmountAfterPromo,
        durationCycles: validation.durationCycles,
        grantsLifetime: validation.grantsLifetime,
        targetPlan: validation.targetPlan,
        message: validation.summaryText || `Cupom ${validation.code} aplicado com sucesso!`
      });
    } catch (err: any) {
      console.error("[Coupons] Erro no endpoint de validação:", err);
      return res.status(500).json({
        success: false,
        valid: false,
        error: "Erro interno ao validar o cupom."
      });
    }
  });

  // =========================================================================
  // Rota de Criação da Assinatura / Cobrança Checkout Pro Mercado Pago (/api/checkout)
  // - NEXUSELITE (one_time_lifetime): Taxa de adesão única de R$ 1,00 (/checkout/preferences) + Acesso Vitalício (R$ 0,00/mês)
  // - FOCUS50 (recurring_temp_discount): R$ 9,95/mês nos 3 primeiros ciclos (/preapproval) -> R$ 19,90/mês após o 3º ciclo
  // - Sem cupom: R$ 19,90/mês recorrente (/preapproval)
  // =========================================================================
  app.post("/api/checkout", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { couponCode, coupon, plan } = req.body || {};
      const email = req.user?.email || req.body?.email;
      const userId = req.user?.uid || req.body?.userId;
      const payerEmail = (email && typeof email === "string" && email.includes("@")) 
        ? email.trim().toLowerCase() 
        : (req as any).user?.email || "contato@nexusfocus.com";

      const rawCoupon = (couponCode || coupon || "").toString().trim().toUpperCase();
      const appUrl = (process.env.APP_URL || "https://nexusfocus.web.app").replace(/\/+$/, "");
      const serverUrl = (process.env.RENDER_EXTERNAL_URL || "https://nexus-focus.onrender.com").replace(/\/+$/, "");

      if (!mpAccessToken) {
        return res.status(500).json({
          success: false,
          error: "MERCADOPAGO_ACCESS_TOKEN não configurado no servidor."
        });
      }

      let transaction_amount = 19.90;
      let couponApplied: string | null = null;
      let billingMode: CouponBillingMode | "standard_recurring" = "standard_recurring";
      let durationCycles: number | null = null;
      let recurringAmountAfterPromo = 19.90;
      let targetPlan: "elite" | "pro" = "pro";

      if (rawCoupon) {
        const couponRes = await validateAndComputeCoupon(rawCoupon, "mensal");
        if (!couponRes.valid) {
          return res.status(400).json({
            success: false,
            error: couponRes.error || "Cupom inválido ou expirado."
          });
        }

        couponApplied = couponRes.code || rawCoupon;
        transaction_amount = Math.max(1.00, Number((couponRes.finalAmount ?? 19.90).toFixed(2)));
        billingMode = couponRes.billingMode || "recurring_discount";
        durationCycles = couponRes.durationCycles ?? null;
        recurringAmountAfterPromo = couponRes.recurringAmountAfterPromo ?? 19.90;
        targetPlan = couponRes.targetPlan || (couponApplied === "NEXUSELITE" ? "elite" : "pro");

        try {
          await decrementCouponUsage(couponApplied);
        } catch (e) {
          console.warn(`[Checkout MP] Aviso ao decrementar uso do cupom ${couponApplied}:`, e);
        }
      }

      const orderId = crypto.randomUUID();

      // =======================================================================
      // CASO 1: NEXUSELITE — Cobrança Única de Adesão (R$ 1,00) + Acesso Vitalício
      // Recorrência isenta/cancelada (R$ 0,00 mensais) via Checkout Pro Preference
      // =======================================================================
      if (billingMode === "one_time_lifetime") {
        const externalReferencePayload = JSON.stringify({
          orderId,
          userId: userId || null,
          plan: "elite",
          coupon: couponApplied,
          billingMode: "one_time_lifetime",
          grantsLifetime: true,
          price: transaction_amount
        });

        const oneTimePreferencePayload = {
          items: [
            {
              id: "nexus-focus-lifetime-adhesion",
              title: "Nexus Focus — Taxa Única de Adesão (Acesso Vitalício)",
              description: "Acesso vitalício completo ao ecossistema Nexus Focus. Cobrança única, sem mensalidades.",
              quantity: 1,
              currency_id: "BRL",
              unit_price: transaction_amount
            }
          ],
          payer: {
            email: payerEmail
          },
          back_urls: {
            success: `${appUrl}/dashboard?payment=success`,
            failure: `${appUrl}/checkout?payment=failure`,
            pending: `${appUrl}/dashboard?payment=pending`
          },
          auto_return: "approved",
          notification_url: `${serverUrl}/api/webhooks/mercadopago`,
          external_reference: externalReferencePayload
        };

        let oneTimeResult: any = null;
        if (mpPreference) {
          try {
            oneTimeResult = await mpPreference.create({ body: oneTimePreferencePayload });
          } catch (prefSdkErr: any) {
            console.warn("[Checkout MP] SDK Preference.create falhou, tentando fetch direto:", prefSdkErr?.message);
          }
        }

        if (!oneTimeResult || !oneTimeResult.init_point) {
          const prefResponse = await fetch("https://api.mercadopago.com/checkout/preferences", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${mpAccessToken}`
            },
            body: JSON.stringify(oneTimePreferencePayload)
          });
          oneTimeResult = await prefResponse.json();
          if (!prefResponse.ok) {
            console.error("[Checkout MP] Erro ao criar cobrança única vitalícia:", oneTimeResult);
            throw new Error(oneTimeResult?.message || "Erro ao gerar cobrança única no Mercado Pago");
          }
        }

        const initPoint = oneTimeResult?.init_point || oneTimeResult?.sandbox_init_point;
        if (!initPoint) {
          throw new Error("init_point não retornado pelo Mercado Pago para adesão vitalícia");
        }

        if (hasServiceAccount && adminDb && userId) {
          await adminDb.collection("payment_orders").doc(orderId).set({
            userId,
            amount: transaction_amount,
            recurringAmountAfterPromo: 0.00,
            plan: "elite",
            billingMode: "one_time_lifetime",
            grantsLifetime: true,
            coupon: couponApplied,
            payerEmail,
            preferenceId: oneTimeResult?.id || null,
            createdAt: FieldValue.serverTimestamp()
          });
        }

        return res.status(200).json({
          success: true,
          init_point: initPoint,
          initPoint,
          id: oneTimeResult?.id,
          billingMode: "one_time_lifetime",
          transaction_amount,
          recurring_amount: 0.00,
          couponApplied
        });
      }

      // =======================================================================
      // CASO 2: Assinatura Recorrente (/preapproval)
      // - FOCUS50: R$ 9,95/mês nos 3 primeiros ciclos -> atualiza para R$ 19,90/mês após o 3º ciclo
      // - Plano Padrão: R$ 19,90/mês
      // =======================================================================
      const preapprovalExternalRef = JSON.stringify({
        orderId,
        userId: userId || null,
        plan: targetPlan,
        coupon: couponApplied,
        billingMode,
        durationCycles,
        price: transaction_amount,
        regularAmount: recurringAmountAfterPromo
      });

      const preapprovalPayload: any = {
        reason: "Nexus Focus - Assinatura Full Access",
        auto_recurring: {
          frequency: 1,
          frequency_type: "months",
          transaction_amount: transaction_amount,
          currency_id: "BRL"
        },
        back_url: `${appUrl}/dashboard`,
        payer_email: payerEmail,
        external_reference: preapprovalExternalRef
      };

      console.log(`[Checkout MP] Criando assinatura Preapproval: cupom=${couponApplied}, modo=${billingMode}, valorInicial=R$ ${transaction_amount}, valorAposPromo=R$ ${recurringAmountAfterPromo}, ciclos=${durationCycles}`);

      let prefResult: any = null;

      if (mpPreApproval) {
        try {
          prefResult = await mpPreApproval.create({ body: preapprovalPayload });
        } catch (sdkErr: any) {
          console.warn("[Checkout MP] SDK PreApproval.create falhou, tentando fetch direto:", sdkErr?.message || sdkErr);
        }
      }

      if (!prefResult || !prefResult.init_point) {
        const response = await fetch("https://api.mercadopago.com/preapproval", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${mpAccessToken}`
          },
          body: JSON.stringify(preapprovalPayload)
        });

        prefResult = await response.json();
        if (!response.ok) {
          console.error("[Checkout MP] Erro da API PreApproval Mercado Pago:", prefResult);
          throw new Error(prefResult?.message || prefResult?.cause?.[0]?.description || "Erro ao criar assinatura no Mercado Pago");
        }
      }

      const initPoint = prefResult?.init_point || prefResult?.sandbox_init_point;
      if (!initPoint) {
        throw new Error("init_point não retornado pelo Mercado Pago");
      }

      console.log(`[Checkout MP] Assinatura criada com sucesso! init_point=${initPoint}`);

      if (hasServiceAccount && adminDb && userId) {
        try {
          await adminDb.collection("payment_orders").doc(orderId).set({
            userId,
            amount: transaction_amount,
            recurringAmountAfterPromo,
            durationCycles,
            billingMode,
            plan: targetPlan,
            coupon: couponApplied,
            payerEmail,
            preapprovalId: prefResult?.id || null,
            createdAt: FieldValue.serverTimestamp()
          });

          if (prefResult?.id) {
            await adminDb.collection("subscriptions").doc(String(prefResult.id)).set({
              preapprovalId: String(prefResult.id),
              orderId,
              userId,
              payerEmail,
              coupon: couponApplied,
              billingMode,
              promotionalAmount: transaction_amount,
              regularAmount: recurringAmountAfterPromo,
              currentAmount: transaction_amount,
              durationCycles: durationCycles || null,
              billedCycles: 0,
              stepUpCompleted: billingMode !== "recurring_temp_discount",
              status: prefResult?.status || "pending",
              createdAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp()
            });
          }
        } catch (dbErr) {
          console.warn("[Checkout MP] Aviso ao salvar payment_order/subscription:", dbErr);
        }
      }

      return res.status(200).json({
        success: true,
        init_point: initPoint,
        initPoint: initPoint,
        id: prefResult?.id,
        billingMode,
        durationCycles,
        transaction_amount,
        recurring_amount_after_promo: recurringAmountAfterPromo,
        couponApplied
      });
    } catch (err: any) {
      console.error("[Checkout MP] Erro ao criar assinatura Preapproval:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Erro interno ao processar o checkout."
      });
    }
  });

  // =========================================================================
  // Rota Stripe Checkout: Criação de Sessão com client_reference_id e metadata
  // =========================================================================
  app.post("/api/stripe/create-checkout-session", async (req, res) => {
    try {
      const { userId, email } = req.body || {};

      if (!userId) {
        return res.status(400).json({ success: false, error: "userId (user.uid) é obrigatório." });
      }

      const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
      const appUrl = process.env.APP_URL || "https://nexusfocus.web.app";
      const userEmail = (email || "").trim().toLowerCase();

      // Se a chave secreta da Stripe estiver configurada, chamamos a API oficial da Stripe
      if (stripeSecretKey) {
        try {
          const params = new URLSearchParams();
          params.append("mode", "subscription");
          params.append("client_reference_id", userId);
          if (userEmail) {
            params.append("customer_email", userEmail);
          }
          params.append("metadata[userId]", userId);
          params.append("metadata[plan]", "pro_unlimited");
          params.append("metadata[planId]", "pro_unlimited");
          if (userEmail) {
            params.append("metadata[email]", userEmail);
          }
          params.append("subscription_data[metadata][userId]", userId);
          params.append("subscription_data[metadata][plan]", "pro_unlimited");
          params.append("subscription_data[metadata][planId]", "pro_unlimited");
          if (userEmail) {
            params.append("subscription_data[metadata][email]", userEmail);
          }
          params.append("success_url", `${appUrl}/dashboard?session_id={CHECKOUT_SESSION_ID}`);
          params.append("cancel_url", `${appUrl}/homepage`);

          // Linha de item recorrente de R$ 19,90/mês
          const stripePriceId = process.env.STRIPE_PRICE_ID?.trim();
          if (stripePriceId) {
            params.append("line_items[0][price]", stripePriceId);
            params.append("line_items[0][quantity]", "1");
          } else {
            params.append("line_items[0][price_data][currency]", "brl");
            params.append("line_items[0][price_data][product_data][name]", "Nexus Focus Pro - Mensal");
            params.append("line_items[0][price_data][product_data][description]", "Acesso completo ao Mentor IA, Gestão Financeira e Modo Foco");
            params.append("line_items[0][price_data][unit_amount]", "1990"); // R$ 19,90 em centavos
            params.append("line_items[0][price_data][recurring][interval]", "month");
            params.append("line_items[0][quantity]", "1");
          }

          const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${stripeSecretKey}`,
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: params.toString()
          });

          const sessionData = await stripeRes.json();

          if (stripeRes.ok && sessionData.url) {
            console.log(`[Stripe Checkout] Sessão criada com sucesso para user ${userId}: ${sessionData.id}`);
            return res.status(200).json({
              success: true,
              sessionId: sessionData.id,
              url: sessionData.url
            });
          } else {
            console.warn("[Stripe Checkout] Erro retornado pela API Stripe:", sessionData);
          }
        } catch (stripeApiErr: any) {
          console.error("[Stripe Checkout] Erro ao conectar com a API Stripe:", stripeApiErr?.message);
        }
      }

      // Fallback para URL de pagamento externa ou tela de checkout interna com userId atrelado
      const directStripeUrl = process.env.STRIPE_CHECKOUT_URL || process.env.VITE_STRIPE_CHECKOUT_URL;
      if (directStripeUrl) {
        const separator = directStripeUrl.includes("?") ? "&" : "?";
        const redirectUrl = `${directStripeUrl}${separator}client_reference_id=${encodeURIComponent(userId)}${userEmail ? `&prefilled_email=${encodeURIComponent(userEmail)}` : ""}`;
        return res.status(200).json({
          success: true,
          url: redirectUrl
        });
      }

      // Fallback padrão seguro para o Checkout com vinculação de userId
      return res.status(200).json({
        success: true,
        url: `${appUrl}/checkout?userId=${encodeURIComponent(userId)}&intent=checkout`
      });

    } catch (err: any) {
      console.error("[Stripe Checkout] Erro geral ao criar sessão:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro interno" });
    }
  });

  // Webhook Stripe com validação de assinatura criptográfica, idempotência estrita e validação de payload (QA-03)
  app.post("/api/webhooks/stripe", async (req, res) => {
    const sig = req.headers["stripe-signature"] as string | undefined;
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    const rawBody = (req as any).rawBody || (Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {})));

    if (!webhookSecret) {
      console.error("❌ [Stripe Webhook] Erro crítico: STRIPE_WEBHOOK_SECRET não configurada no ambiente.");
      return res.status(500).json({ error: "STRIPE_WEBHOOK_SECRET is not configured on server" });
    }

    if (!sig) {
      console.warn("⚠️ [Stripe Webhook] Cabeçalho Stripe-Signature ausente. Requisição forjada rejeitada.");
      return res.status(400).json({ error: "Missing Stripe-Signature header" });
    }

    let event: Stripe.Event;

    try {
      event = stripeClient.webhooks.constructEvent(rawBody, sig, webhookSecret);
    } catch (err: any) {
      console.warn(`❌ [Stripe Webhook] Falha na validação da assinatura criptográfica: ${err?.message}`);
      return res.status(400).json({ error: `Webhook signature verification failed: ${err?.message}` });
    }

    const eventId = event.id;
    const eventType = event.type;
    const dataObj = (event.data?.object as any) || {};

    console.log(`[Stripe Webhook] Evento recebido e autenticado: ${eventType} (ID: ${eventId})`);

    // 1. Checagem de deduplicação prévia em memória
    if (processedStripeEvents.has(eventId)) {
      console.log(`[Stripe Webhook] Evento ${eventId} já processado anteriormente com sucesso (in-memory). Retornando 200 deduplicado.`);
      return res.status(200).json({ received: true, deduplicated: true });
    }

    // 2. Checagem de deduplicação prévia no Firestore
    const eventDocRef = adminDb.collection("processed_events").doc(eventId);
    try {
      const eventSnap = await eventDocRef.get();
      if (eventSnap.exists && eventSnap.data()?.status === "completed") {
        processedStripeEvents.add(eventId);
        console.log(`[Stripe Webhook] Evento ${eventId} já registrado com status completed no Firestore. Retornando 200 deduplicado.`);
        return res.status(200).json({ received: true, deduplicated: true });
      }
    } catch (checkErr: any) {
      console.warn(`[Stripe Webhook] Aviso ao consultar deduplicação para o evento ${eventId}:`, checkErr?.message);
    }

    try {
      if (eventType === "checkout.session.completed" || eventType === "invoice.payment_succeeded") {
        // Ação 2: Validação de Payload
        // 1. Validação estrita de payment_status === 'paid' (ou status === 'paid' / paid === true em faturas)
        const isPaid = eventType === "checkout.session.completed"
          ? dataObj.payment_status === "paid"
          : (dataObj.status === "paid" || dataObj.paid === true || dataObj.payment_status === "paid");

        if (!isPaid) {
          console.warn(`⚠️ [Stripe Webhook] Evento ${eventType} (${eventId}) ignorado: payment_status '${dataObj.payment_status}' ou status '${dataObj.status}' não é 'paid'. Plano Premium NÃO será ativado.`);
          await eventDocRef.set({
            eventId,
            type: eventType,
            status: "skipped_unpaid",
            paymentStatus: dataObj.payment_status || dataObj.status || null,
            processedAt: FieldValue.serverTimestamp()
          }, { merge: true });
          processedStripeEvents.add(eventId);
          return res.status(200).json({ received: true, eventId, skipped: true, reason: "payment_status_not_paid" });
        }

        // 2. Validação estrita se o ID do produto ou preço corresponde ao plano correto
        const expectedPriceId = process.env.STRIPE_PRICE_ID?.trim();
        const expectedProductId = process.env.STRIPE_PRODUCT_ID?.trim();

        const metadataPlan = (
          dataObj.metadata?.plan ||
          dataObj.metadata?.planId ||
          dataObj.subscription_data?.metadata?.plan ||
          dataObj.subscription_details?.metadata?.plan ||
          ""
        ).toLowerCase().trim();

        // Obter line items da sessão ou da invoice
        let lineItems: any[] = [];
        if (Array.isArray(dataObj.line_items?.data) && dataObj.line_items.data.length > 0) {
          lineItems = dataObj.line_items.data;
        } else if (Array.isArray(dataObj.lines?.data) && dataObj.lines.data.length > 0) {
          lineItems = dataObj.lines.data;
        } else if (eventType === "checkout.session.completed" && dataObj.id && process.env.STRIPE_SECRET_KEY) {
          try {
            const listRes = await stripeClient.checkout.sessions.listLineItems(dataObj.id, { limit: 10 });
            lineItems = listRes.data || [];
          } catch (lineErr: any) {
            console.warn(`[Stripe Webhook] Aviso ao buscar line_items da sessão ${dataObj.id}:`, lineErr?.message);
          }
        }

        const linePriceIds: string[] = lineItems
          .map((item: any) => item.price?.id)
          .filter(Boolean);

        const lineProductIds: string[] = lineItems
          .map((item: any) => {
            const prod = item.price?.product;
            return typeof prod === "string" ? prod : prod?.id;
          })
          .filter(Boolean);

        const lineDescriptions: string[] = lineItems
          .map((item: any) => (item.description || item.price?.product_data?.name || "").toLowerCase());

        let isPlanValid = false;

        if (expectedPriceId && linePriceIds.includes(expectedPriceId)) {
          isPlanValid = true;
        } else if (expectedProductId && lineProductIds.includes(expectedProductId)) {
          isPlanValid = true;
        } else if (metadataPlan === "pro_unlimited" || metadataPlan === "pro" || metadataPlan === "nexus_focus_pro") {
          isPlanValid = true;
        } else if (!expectedPriceId && !expectedProductId) {
          // Se não há IDs explícitos nas envs, aceita pelo nome/descrição do item ou metadata
          const hasMatchingDescription = lineDescriptions.some((desc: string) =>
            desc.includes("nexus focus pro") || desc.includes("focus pro") || desc.includes("pro - mensal")
          );
          if (hasMatchingDescription || metadataPlan.includes("pro")) {
            isPlanValid = true;
          }
        }

        if (!isPlanValid) {
          console.warn(`⚠️ [Stripe Webhook] Produto/Preço rejeitado no evento ${eventId}. Não corresponde ao plano correto (PriceIds: [${linePriceIds.join(", ")}], ProductIds: [${lineProductIds.join(", ")}], metadataPlan: "${metadataPlan}").`);
          await eventDocRef.set({
            eventId,
            type: eventType,
            status: "skipped_invalid_product",
            linePriceIds,
            lineProductIds,
            metadataPlan,
            processedAt: FieldValue.serverTimestamp()
          }, { merge: true });
          processedStripeEvents.add(eventId);
          return res.status(200).json({ received: true, eventId, skipped: true, reason: "invalid_product_or_plan" });
        }

        // Validações concluídas com sucesso. Gravação dos dados no Firestore.
        const userId = dataObj.client_reference_id || dataObj.metadata?.userId;
        const email = (dataObj.customer_details?.email || dataObj.customer_email || dataObj.metadata?.email || "").trim().toLowerCase();
        const subscriptionId = dataObj.subscription || dataObj.id;

        console.log(`[Stripe Webhook] Validações aprovadas. Ativando Premium para userId: ${userId}, email: ${email}`);

        // 1. Atualizar users/{userId} no Firestore
        if (userId) {
          const userRef = adminDb.collection("users").doc(userId);
          await userRef.set({
            isPremium: true,
            role: "premium_user",
            plan: "pro_unlimited",
            stripeSubscriptionId: subscriptionId,
            stripeCustomerId: dataObj.customer || null,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
          console.log(`[Stripe Webhook] Documento users/${userId} atualizado com isPremium: true com sucesso.`);
        }

        // 2. Atualizar users/{email}
        if (email) {
          const emailRef = adminDb.collection("users").doc(email);
          await emailRef.set({
            email,
            isPremium: true,
            role: "premium_user",
            plan: "pro_unlimited",
            stripeSubscriptionId: subscriptionId,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
          console.log(`[Stripe Webhook] Documento users/${email} atualizado com isPremium: true com sucesso.`);
        }

        // 3. Registrar o evento como concluído com sucesso no Firestore
        // ATENÇÃO: Esta escrita ocorre APENAS após o sucesso de gravação dos dados do usuário
        await eventDocRef.set({
          eventId,
          type: eventType,
          status: "completed",
          userId: userId || null,
          email: email || null,
          paymentStatus: dataObj.payment_status || dataObj.status || "paid",
          processedAt: FieldValue.serverTimestamp()
        }, { merge: true });

        // Adiciona no cache em memória apenas após a persistência no banco
        processedStripeEvents.add(eventId);

        // Ação 1: Retorno 200 no FINAL do bloco de execução, apenas após o sucesso da gravação no Firestore
        console.log(`[Stripe Webhook] Evento ${eventId} processado e gravado no Firestore com sucesso. Retornando status 200.`);
        return res.status(200).json({ received: true, eventId, status: "completed" });
      } else {
        // Outros eventos que não requerem ativação de conta (ex: customer.created, etc.)
        console.log(`[Stripe Webhook] Evento ${eventType} recebido sem necessidade de ativação de conta.`);
        await eventDocRef.set({
          eventId,
          type: eventType,
          status: "ignored_event_type",
          processedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        processedStripeEvents.add(eventId);
        return res.status(200).json({ received: true, eventId, ignored: true });
      }
    } catch (processErr: any) {
      // Se a base de dados falhar (ou qualquer operação no processamento),
      // o webhook NÃO deve devolver 200, permitindo que o Stripe tente novamente.
      console.error(`❌ [Stripe Webhook] Erro crítico na base de dados/processamento para o evento ${eventId}:`, processErr);
      // Remove do cache em memória para que o retry do Stripe não seja bloqueado
      processedStripeEvents.delete(eventId);
      return res.status(500).json({
        error: "Failed to process stripe event and persist to database",
        details: processErr?.message
      });
    }
  });

  // Push Notification Endpoints
  app.get("/api/vapidPublicKey", (req, res) => {
    res.json({ publicKey: vapidPublicKey });
  });

  app.post(["/api/notifications/subscribe", "/notifications/subscribe"], requireAuth, (req: AuthenticatedRequest, res) => {
    const subscription = req.body;
    const uid = req.user?.uid;

    if (!uid) {
      return res.status(401).json({ error: "UID do usuário não identificado no token" });
    }

    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ error: "Dados de assinatura Push inválidos" });
    }

    const currentSubs = userSubscriptions.get(uid) || [];
    if (!currentSubs.some(s => s.endpoint === subscription.endpoint)) {
      currentSubs.push(subscription);
    }
    userSubscriptions.set(uid, currentSubs);

    res.status(201).json({ success: true, message: "Inscrição vinculada ao UID com sucesso" });
  });

  app.post(["/api/notifications/send", "/notifications/send"], requireAuth, async (req: AuthenticatedRequest, res) => {
    const { title, body, url } = req.body || {};
    const uid = req.user?.uid;

    if (!uid) {
      return res.status(401).json({ error: "UID do usuário não identificado no token" });
    }

    // A notificação não deve disparar para todas as inscrições em memória;
    // Dispara apenas para as assinaturas vinculadas ao UID autenticado (QA-01 e QA-07).
    const userSubs = userSubscriptions.get(uid) || [];

    if (userSubs.length === 0) {
      return res.status(200).json({
        success: true,
        message: "Nenhuma assinatura de notificação ativa encontrada para o usuário autenticado",
        sentCount: 0
      });
    }

    const notificationPayload = JSON.stringify({
      title: title || "Nexus Focus",
      body: body || "",
      url: url || "/",
    });

    try {
      const activeSubs: any[] = [];
      const promises = userSubs.map(async (sub) => {
        try {
          await webpush.sendNotification(sub, notificationPayload);
          activeSubs.push(sub);
        } catch (error: any) {
          if (error.statusCode === 404 || error.statusCode === 410) {
            console.log(`[WebPush] Inscrição expirada/removida para UID ${uid}`);
          } else {
            console.error("[WebPush] Erro ao enviar notificação:", error);
            activeSubs.push(sub);
          }
        }
      });

      await Promise.all(promises);
      userSubscriptions.set(uid, activeSubs);

      res.status(200).json({
        success: true,
        message: `Notificações enviadas apenas para as assinaturas vinculadas ao UID ${uid}`,
        sentCount: activeSubs.length
      });
    } catch (err: any) {
      console.error("[WebPush] Falha ao enviar notificações:", err);
      res.status(500).json({ error: "Falha ao enviar notificações", details: err?.message });
    }
  });

  // API route for categorization (autenticação obrigatória e bloqueio de payload vazio)
  app.post("/api/categorize", requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!ENABLE_MENTOR_FOCUS) {
      return res.status(503).json({ error: "Funcionalidade temporariamente indisponível" });
    }
    try {
      const { title, type } = req.body || {};
      const cleanTitle = typeof title === 'string' ? title.trim() : '';

      // Bloqueio rigoroso de payload vazio antes de consumir cotas de IA (QA-07)
      if (!cleanTitle) {
        return res.status(400).json({ error: "No title provided" });
      }

      const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.VITE_GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
      }

      const ai = new GoogleGenAI({ apiKey });

      const incomeCategories = ['Salário', 'Investimento', 'Venda', 'Outros'];
      const expenseCategories = ['Alimentação', 'Transporte', 'Saúde', 'Moradia', 'Lazer', 'Serviços', 'Mercado', 'Outros'];

      const categories = type === 'income' ? incomeCategories : expenseCategories;

      const prompt = `Classifique a seguinte transação: "${cleanTitle}".
Tipo da transação: ${type === 'income' ? 'Receita' : 'Despesa'}.
Categorias disponíveis: ${categories.join(', ')}.
Responda APENAS com o nome exato da categoria que melhor se encaixa, sem nenhuma palavra adicional ou pontuação. Se não souber, responda "Outros".`;

      const response = await ai.models.generateContent({
        model: GEMINI_MAIN_MODEL,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          temperature: 0.1, // low temperature for more deterministic output
        }
      });

      let suggestedCategory = response.text?.trim() || "Outros";
      if (!categories.includes(suggestedCategory)) {
        suggestedCategory = "Outros";
      }

      res.json({ category: suggestedCategory });
    } catch (error: any) {
      console.error("Gemini API Categorize Error:", error);
      res.status(500).json({ error: error.message || "Failed to categorize transaction" });
    }
  });

  // API route for Gemini chat & Mentor Focus
  app.post("/api/chat", async (req, res) => {
    if (!ENABLE_MENTOR_FOCUS) {
      return res.status(503).json({ error: "Funcionalidade temporariamente indisponível" });
    }
    console.log('Payload Recebido no Chat:', req.body);
    try {
      const { text, message, focusTime, history = [], userAgeContext, userDataContext, imageBase64, imageMimeType, currentDate } = req.body || {};
      const userText = (typeof text === 'string' ? text : typeof message === 'string' ? message : '').trim();

      // Bloqueio rigoroso de payload vazio/inválido antes de consumir cotas de IA (QA-07)
      const hasFocusTime = focusTime !== undefined && focusTime !== null;
      const parsedFocus = hasFocusTime ? Number(focusTime) : null;

      if (hasFocusTime) {
        if (isNaN(parsedFocus!) || parsedFocus! <= 0) {
          return res.status(400).json({ error: "Parâmetro focusTime inválido. Deve ser um número positivo." });
        }
      } else if (!userText && !imageBase64) {
        return res.status(400).json({ error: "No text or image provided" });
      }

      const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.VITE_GEMINI_API_KEY?.trim();

      if (!apiKey) {
        console.error("❌ [API /api/chat] Erro: GEMINI_API_KEY (ou VITE_GEMINI_API_KEY) não encontrada nas variáveis de ambiente (.env).");
        return res.status(500).json({ error: "GEMINI_API_KEY não configurada no servidor (.env)" });
      }

      const genAI = new GoogleGenerativeAI(apiKey);

      // Tratamento especial para requisições de avaliação de foco (Focus Mode)
      if (hasFocusTime && parsedFocus) {
        let feedback = "";
        let lastFocusErr: any = null;

        for (const modelName of CANDIDATE_MODELS) {
          try {
            const mentorModel = genAI.getGenerativeModel({
              model: modelName,
              systemInstruction: "Você é o Mentor Focus, uma IA de alta performance e mentoria do aplicativo Nexus Focus. Tom direto, assertivo, maduro, sem emojis. Exalte a disciplina do usuário por cumprir o tempo de foco e cobre a próxima meta em no máximo 2 frases curtas. Nunca diga que é uma IA."
            });

            const promptText = `O usuário finalizou um foco ininterrupto de ${parsedFocus} minutos. Gere o feedback imediato.`;
            const result = await mentorModel.generateContent(promptText);
            const response = await result.response;
            feedback = response.text()?.trim() || "";
            if (feedback) break;
          } catch (err: any) {
            lastFocusErr = err;
            console.warn(`Focus feedback com ${modelName} falhou: ${err.message || err}. Tentando próximo modelo...`);
          }
        }

        if (!feedback) {
          feedback = "Disciplina exemplar ao sustentar seu tempo de foco. Mantenha o ritmo inabalável e avance para o próximo objetivo agora.";
        }

        return res.json({ text: feedback, feedback: feedback, reply: feedback });
      }

      let systemInstruction = `${GLOBAL_SYSTEM_PROMPT}

Data e hora atual do sistema do usuário: ${currentDate || new Date().toISOString()}.
Se o usuário quiser registrar um afazer solto, use add_task. Se o usuário mencionar palavras como agenda, compromisso, reunião ou especificar um horário exato no dia (ex: às 14h), você deve OBRIGATORIAMENTE usar a ferramenta criarCompromissoRotina. Para lançamentos financeiros use add_transaction e para marcar tarefas como concluídas use complete_task. Responda confirmando de forma direta e assertiva o que foi executado.`;

      if (userAgeContext) {
        systemInstruction += `\nIMPORTANTE DE CONTEXTO DO USUÁRIO: ${userAgeContext} SINTETIZE a sua resposta filtrando os conselhos que julgar adequados especificamente para a faixa etária informada.`;
      }

      if (userDataContext) {
        systemInstruction += `\n\n${userDataContext}`;
      }

      const sanitizedHistory = sanitizeGeminiHistory(history, userText);

      const promptParts: any[] = [];
      if (userText) promptParts.push(userText);
      if (imageBase64 && imageMimeType) {
        promptParts.push({
          inlineData: {
            data: imageBase64,
            mimeType: imageMimeType
          }
        });
      }

      let response: any = null;
      let lastError: any = null;

      for (const modelName of CANDIDATE_MODELS) {
        try {
          const model = genAI.getGenerativeModel({
            model: modelName,
            systemInstruction,
            tools: [{ functionDeclarations: [addTaskTool, addTransactionTool, completeTaskTool, criarCompromissoRotinaTool] }] as any
          });

          if (sanitizedHistory.length > 0) {
            const chat = model.startChat({
              history: sanitizedHistory
            });
            const result = await chat.sendMessage(promptParts);
            response = await result.response;
          } else {
            const result = await model.generateContent(promptParts);
            response = await result.response;
          }

          if (response) {
            break;
          }
        } catch (err: any) {
          lastError = err;
          console.warn(`Tentativa com modelo ${modelName} falhou: ${err.message || err}. Tentando próximo modelo...`);
        }
      }

      if (!response) {
        throw lastError || new Error("Falha ao comunicar com os modelos da IA.");
      }

      let functionCalls: any[] = [];
      try {
        if (typeof response.functionCalls === 'function') {
          functionCalls = response.functionCalls() || [];
        }
      } catch (fErr) {
        // Sem chamadas de função
      }

      // Fast-Track de Function Calling:
      // Se o Gemini acionou ferramentas (add_task, add_transaction, complete_task),
      // interrompe o fluxo imediatamente sem fazer uma segunda viagem (roundtrip) ao modelo.
      if (functionCalls && functionCalls.length > 0) {
        const fastTrackText = "Ação executada. Foco mantido.";
        return res.json({
          text: fastTrackText,
          feedback: fastTrackText,
          reply: fastTrackText,
          functionCalls
        });
      }

      let replyText = "";
      try {
        replyText = response.text()?.trim() || "";
      } catch (textErr) {
        // Sem texto na resposta
      }

      if (!replyText) {
        replyText = "Foco mantido. Prossiga para o próximo passo.";
      }

      return res.json({
        text: replyText,
        feedback: replyText,
        reply: replyText,
        functionCalls: []
      });
    } catch (error: any) {
      console.error('Erro na Rota Chat:', error);

      const errorMessage = error?.message || "";
      if (errorMessage.includes("leaked") || errorMessage.includes("403")) {
        return res.json({ text: "Minha API Key do Gemini foi reportada como vazada/inválida. Por favor, acesse as configurações do aplicativo e atualize sua GEMINI_API_KEY." });
      }

      res.status(500).json({ error: error.message || "Failed to communicate with AI" });
    }
  });

  // Mentor Focus Feedback Endpoint (Google Gemini SDK)
  app.post("/api/mentor/feedback", async (req, res) => {
    if (!ENABLE_MENTOR_FOCUS) {
      return res.status(503).json({ error: "Funcionalidade temporariamente indisponível" });
    }
    console.log('Payload Recebido no Mentor Feedback:', req.body);
    try {
      const { focusTime } = req.body || {};
      const parsedFocus = Number(focusTime);

      // Bloqueio rigoroso de payload vazio ou inválido antes de consumir cotas de IA (QA-07)
      if (focusTime === undefined || focusTime === null || isNaN(parsedFocus) || parsedFocus <= 0) {
        console.warn("⚠️ [API /api/mentor/feedback] Requisição recebida com parâmetro 'focusTime' ausente ou inválido.");
        return res.status(400).json({ error: "O campo focusTime (em minutos positivos) é obrigatório." });
      }

      const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.VITE_GEMINI_API_KEY?.trim();

      if (!apiKey) {
        console.error("❌ [API /api/mentor/feedback] Erro: GEMINI_API_KEY (ou VITE_GEMINI_API_KEY) não encontrada nas variáveis de ambiente (.env).");
        return res.status(500).json({
          error: "GEMINI_API_KEY não configurada no servidor. Verifique seu arquivo .env.",
          code: "MISSING_API_KEY"
        });
      }

      const genAI = new GoogleGenerativeAI(apiKey);
      let generatedFeedback = "";

      for (const modelName of CANDIDATE_MODELS) {
        try {
          const model = genAI.getGenerativeModel({
            model: modelName,
            systemInstruction: "Você é o Mentor Focus, uma IA de alta performance e mentoria do aplicativo Nexus Focus. Tom direto, assertivo, maduro, sem emojis. Exalte a disciplina do usuário por cumprir o tempo de foco e cobre a próxima meta em no máximo 2 frases curtas. Nunca diga que é uma IA."
          });

          const userPrompt = `O usuário finalizou um foco ininterrupto de ${focusTime} minutos. Gere o feedback imediato.`;
          const result = await model.generateContent(userPrompt);
          const response = await result.response;
          generatedFeedback = response.text()?.trim() || "";
          if (generatedFeedback) break;
        } catch (err: any) {
          console.warn(`Feedback modelo ${modelName} falhou: ${err.message}. Tentando próximo modelo...`);
        }
      }

      if (!generatedFeedback) {
        generatedFeedback = "Disciplina exemplar ao sustentar seu tempo de foco. Mantenha o ritmo inabalável e avance para o próximo objetivo agora.";
      }

      return res.json({ feedback: generatedFeedback, text: generatedFeedback, reply: generatedFeedback });
    } catch (error: any) {
      console.error('Erro na Rota Mentor Feedback:', error);

      return res.status(500).json({
        error: "Falha ao gerar feedback do Mentor Focus via Gemini.",
        details: error?.message || "Internal Server Error"
      });
    }
  });

  const getMetaAccessToken = () =>
    process.env.META_ACCESS_TOKEN?.trim() ||
    process.env.WHATSAPP_ACCESS_TOKEN?.trim() ||
    process.env.WHATSAPP_TOKEN?.trim() ||
    process.env.META_USER_ACCESS_TOKEN?.trim() ||
    process.env.WHATSAPP_API_TOKEN?.trim() ||
    process.env.META_TOKEN?.trim() ||
    process.env.FACEBOOK_ACCESS_TOKEN?.trim() ||
    "";

  interface MediaDownloadResult {
    buffer: Buffer;
    base64: string;
    mimeType: string;
  }

  /**
   * Allowlist de domínios confiáveis da Meta / WhatsApp para prevenção de SSRF e vazamento de token (QA-05)
   */
  const META_TRUSTED_HOSTS = new Set([
    "graph.facebook.com",
    "lookaside.fbsbx.com"
  ]);

  const META_TRUSTED_BASE_DOMAINS = [
    "facebook.com",
    "fbsbx.com",
    "fbcdn.net",
    "whatsapp.net",
    "whatsapp.com"
  ];

  /**
   * Valida categoricamente se um host pertence exclusivamente à infraestrutura confiável da Meta,
   * bloqueando requisições para hosts arbitrários, domínios desconhecidos, loopback e redes privadas (QA-05).
   */
  function isAllowedMetaHost(hostname: string): boolean {
    if (!hostname || typeof hostname !== "string") {
      return false;
    }

    const host = hostname.trim().toLowerCase();

    // 1. Bloqueio explícito de loopback, links locais e faixas de IP privadas/internas
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") || // Cloud Metadata (AWS, GCP, Azure, DigitalOcean)
      host.startsWith("127.") ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.endsWith(".lan") ||
      host.endsWith(".corp") ||
      host.endsWith(".home")
    ) {
      return false;
    }

    // 2. Bloqueio categórico de qualquer endereço IP direto (IPv4, IPv6, numérico ou hexadecimal)
    if (
      /^(\d{1,3}\.){3}\d{1,3}$/.test(host) ||
      host.includes(":") ||
      /^0x[0-9a-f]+$/i.test(host) ||
      /^\d+$/.test(host)
    ) {
      return false;
    }

    // 3. Validação estrita contra a allowlist aprovada da Meta
    if (META_TRUSTED_HOSTS.has(host)) {
      return true;
    }

    return META_TRUSTED_BASE_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain));
  }

  /**
   * Valida a URL completa para download de mídia antes do fetch: protocolo HTTPS + Host na allowlist (QA-05)
   */
  function validateMetaMediaUrl(urlStr: string): { valid: boolean; error?: string; url?: URL } {
    if (!urlStr || typeof urlStr !== "string") {
      return { valid: false, error: "URL de mídia ausente ou em formato inválido" };
    }

    try {
      const parsed = new URL(urlStr.trim());

      // 1. Exige exclusivamente protocolo seguro HTTPS (bloqueia http://, file://, gopher://, etc.)
      if (parsed.protocol !== "https:") {
        return { valid: false, error: "Apenas o protocolo seguro HTTPS é permitido para download de mídia (protocolos inseguros como HTTP são rejeitados)" };
      }

      // 2. Rejeita credenciais embutidas na URL (ex: https://user:pass@evil.com)
      if (parsed.username || parsed.password) {
        return { valid: false, error: "Credenciais de autenticação embutidas na URL não são permitidas" };
      }

      // 3. Validação estrita contra a allowlist da Meta e bloqueio de SSRF
      if (!isAllowedMetaHost(parsed.hostname)) {
        return {
          valid: false,
          error: `Host não autorizado para download de mídia (${parsed.hostname}). Apenas domínios oficiais da Meta são permitidos.`
        };
      }

      return { valid: true, url: parsed };
    } catch (err: any) {
      return { valid: false, error: "URL de mídia inválida ou malformada" };
    }
  }

  /**
   * Helper para download de mídia do WhatsApp (Meta Cloud API ou URLs diretas)
   * Suporta o fluxo de duas etapas da Meta (Graph API -> lookaside CDN) com proteção estrita contra SSRF (QA-05)
   */
  async function downloadWhatsAppMedia(
    mediaObj: { id?: string; url?: string; mime_type?: string } | undefined,
    customToken?: string
  ): Promise<MediaDownloadResult | null> {
    try {
      if (!mediaObj) return null;
      const metaToken = customToken || getMetaAccessToken();
      let downloadUrl = mediaObj.url;
      let mimeType = mediaObj.mime_type || "";

      // 1. Caso possua o ID da Meta WhatsApp Cloud API:
      if (!downloadUrl && mediaObj.id) {
        if (!metaToken) {
          console.error("ERRO GEMINI/WHATSAPP: Token do WhatsApp não configurado para download de mídia (META_ACCESS_TOKEN / WHATSAPP_ACCESS_TOKEN / WHATSAPP_TOKEN).");
          return null;
        }

        console.log(`[WhatsApp Media] Consultando Graph API para obter URL da mídia ID: ${mediaObj.id}...`);
        const metaMediaRes = await fetch(`https://graph.facebook.com/v21.0/${mediaObj.id}`, {
          headers: {
            Authorization: `Bearer ${metaToken}`
          }
        });

        if (!metaMediaRes.ok) {
          const errText = await metaMediaRes.text();
          console.error(`ERRO GEMINI/WHATSAPP: Erro ao consultar Graph API (${metaMediaRes.status}):`, errText);
          return null;
        }

        const mediaMetadata: any = await metaMediaRes.json();
        downloadUrl = mediaMetadata.url;
        if (mediaMetadata.mime_type) {
          mimeType = mediaMetadata.mime_type;
        }
      }

      if (!downloadUrl) {
        console.error("ERRO GEMINI/WHATSAPP: Nenhum URL de download obtido para a mídia.");
        return null;
      }

      // Validação estrita de SSRF e allowlist antes de qualquer fetch (QA-05)
      const urlValidation = validateMetaMediaUrl(downloadUrl);
      if (!urlValidation.valid || !urlValidation.url) {
        console.error(`[SSRF Blocked] URL de download rejeitada: ${urlValidation.error} (URL: ${downloadUrl})`);
        const ssrfError: any = new Error(urlValidation.error || "Host não autorizado para download de mídia");
        ssrfError.status = 403;
        ssrfError.code = "SSRF_BLOCKED";
        throw ssrfError;
      }

      const isMetaDomain = isAllowedMetaHost(urlValidation.url.hostname);
      if (!isMetaDomain) {
        console.error(`[SSRF Blocked] Host não pertence à allowlist da Meta: ${urlValidation.url.hostname}`);
        const ssrfError: any = new Error(`Host não autorizado (${urlValidation.url.hostname})`);
        ssrfError.status = 403;
        ssrfError.code = "SSRF_BLOCKED";
        throw ssrfError;
      }

      console.log(`[WhatsApp Media] Baixando binário da mídia em memória do host seguro: ${urlValidation.url.hostname}...`);
      const headers: Record<string, string> = {
        "User-Agent": "curl/7.64.1"
      };

      // Garante categoricamente que o token da Meta NUNCA seja inserido no cabeçalho se o domínio
      // de destino não estiver na allowlist aprovada (QA-05)
      if (metaToken && isMetaDomain) {
        headers["Authorization"] = `Bearer ${metaToken}`;
      }

      let fileRes = await fetch(downloadUrl, { headers });
      if (!fileRes.ok) {
        const fallbackHeaders: Record<string, string> = {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)"
        };
        // No fallback, o token da Meta NUNCA é inserido se o domínio não estiver na allowlist aprovada (QA-05)
        if (metaToken && isMetaDomain) {
          fallbackHeaders["Authorization"] = `Bearer ${metaToken}`;
        }
        fileRes = await fetch(downloadUrl, { headers: fallbackHeaders });

        if (!fileRes.ok) {
          // Último recurso: sem credencial alguma
          fileRes = await fetch(downloadUrl);
        }
      }

      if (!fileRes.ok) {
        const errBody = await fileRes.text();
        console.error(`ERRO GEMINI/WHATSAPP: Falha ao baixar o arquivo (${fileRes.status}):`, errBody);
        return null;
      }

      const contentType = fileRes.headers.get("content-type");
      if (contentType && (!mimeType || mimeType === "application/octet-stream")) {
        mimeType = contentType;
      }

      const arrayBuffer = await fileRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const base64 = buffer.toString("base64");

      // Limpa extensões de codec (ex: "audio/ogg; codecs=opus" -> "audio/ogg")
      let cleanMimeType = mimeType ? mimeType.split(";")[0].trim() : "";
      if (!cleanMimeType) {
        cleanMimeType = "image/jpeg";
      }

      console.log(`[WhatsApp Media] Mídia baixada com sucesso! Tamanho: ${buffer.length} bytes, MimeType: ${cleanMimeType}`);

      return {
        buffer,
        base64,
        mimeType: cleanMimeType
      };
    } catch (err: any) {
      if (err?.code === "SSRF_BLOCKED") {
        throw err;
      }
      console.error("ERRO GEMINI/WHATSAPP: Falha na função downloadWhatsAppMedia:", err.response?.data || err.message || err);
      return null;
    }
  }

  /**
   * Helper que verifica se o título/categoria ou texto remete a despesas familiares/domésticas
   */
  function isFamilyContext(text?: string): boolean {
    if (!text || typeof text !== "string") return false;
    const lower = text.toLowerCase();
    const keywords = [
      "casa", "mercado", "nosso", "nossa", "luz", "água", "agua", "energia", "feira",
      "aluguel", "família", "familia", "compras do mês", "compras do mes", "condomínio", "condominio",
      "botijão", "supermercado", "açougue", "acougue", "hortifruti", "padaria da casa"
    ];
    if (keywords.some(k => lower.includes(k))) return true;
    // Valida 'gás' ou 'gas' como palavra isolada para não confundir com gasolina
    return /\b(gás|gas)\b/i.test(lower);
  }

  /**
   * Helpers para gravação direta no Firestore dos lançamentos extraídos pela IA
   */
  async function saveTransactionToFirestore(userId: string, tx: {
    title?: string;
    amount: number | string;
    type?: string;
    category?: string;
    date?: string;
    isFamily?: boolean;
  }) {
    const newTxId = Date.now().toString() + Math.random().toString(36).substring(2, 7);
    let parsedAmount = 0;
    if (typeof tx.amount === "number") {
      parsedAmount = tx.amount;
    } else if (typeof tx.amount === "string") {
      const cleaned = tx.amount.replace(/[R$\s]/g, "").replace(",", ".");
      parsedAmount = parseFloat(cleaned) || 0;
    }

    const title = tx.title || "Lançamento";
    const isFamilyDetected = Boolean(
      tx.isFamily === true ||
      isFamilyContext(tx.title) ||
      isFamilyContext(tx.category)
    );

    // 1. Verifica se o usuário possui um cofre familiar/compartilhado ativo
    let sharedLedgerId: string | null = null;
    try {
      const userSnap = await adminDb.collection("users").doc(userId).get();
      if (userSnap.exists) {
        const uData = userSnap.data();
        const ledgers: any[] = uData?.ledgers || [];
        const shared = ledgers.find((l: any) => l.type === "shared");
        if (shared?.id) {
          sharedLedgerId = shared.id;
        }
      }
    } catch (err: any) {
      console.warn("[saveTransactionToFirestore] Aviso ao buscar ledgers do usuário:", err?.message);
    }

    const isSavedToFamily = Boolean(isFamilyDetected && sharedLedgerId);
    const targetLedgerId = isSavedToFamily ? sharedLedgerId! : userId;

    const transactionData = {
      id: newTxId,
      title,
      amount: parsedAmount,
      type: tx.type === "income" ? "income" : "expense",
      category: tx.category || (isSavedToFamily ? "Casa & Família" : "Outros"),
      date: tx.date || new Date().toISOString().split("T")[0],
      ledgerId: targetLedgerId,
      isFamily: isSavedToFamily,
      addedBy: userId,
      createdAt: FieldValue.serverTimestamp()
    };

    if (isSavedToFamily) {
      // Salva no cofre compartilhado da família
      await withTimeout(
        adminDb.collection("ledgers").doc(sharedLedgerId!).collection("transactions").doc(newTxId).set(transactionData),
        10000,
        `Salvar transação familiar ${newTxId}`
      );
      console.log(`👨‍👩‍👧 [Family Ledger AI] Transação de R$ ${transactionData.amount} (${transactionData.title}) salva no cofre familiar ${sharedLedgerId} para o usuário ${userId}.`);
    } else {
      // Salva no cofre pessoal do usuário
      await withTimeout(
        adminDb.collection("users").doc(userId).collection("transactions").doc(newTxId).set(transactionData),
        10000,
        `Salvar transação ${newTxId}`
      );
      console.log(`💰 [WhatsApp/Siri AI] Transação pessoal de R$ ${transactionData.amount} (${transactionData.title}) salva para o usuário ${userId}.`);
    }

    return transactionData;
  }

  async function saveTaskToFirestore(userId: string, task: {
    title?: string;
    deadline?: string;
    description?: string;
  }) {
    const newTaskId = Date.now().toString() + Math.random().toString(36).substring(2, 7);
    const taskData = {
      id: newTaskId,
      title: task.title || "Tarefa WhatsApp",
      description: task.description || "Criada via WhatsApp",
      completed: false,
      dueDate: task.deadline || new Date().toISOString().split("T")[0],
      createdAt: FieldValue.serverTimestamp()
    };

    await withTimeout(
      adminDb.collection("users").doc(userId).collection("tasks").doc(newTaskId).set(taskData),
      10000,
      `Salvar tarefa ${newTaskId}`
    );
    console.log(`📋 [WhatsApp AI] Tarefa '${taskData.title}' criada para o usuário ${userId}.`);
    return taskData;
  }

  async function saveAppointmentToFirestore(userId: string, appt: {
    titulo?: string;
    data?: string;
    horario?: string;
  }) {
    const newAgendaId = Date.now().toString() + Math.random().toString(36).substring(2, 7);
    const apptData = {
      id: newAgendaId,
      title: appt.titulo || "Compromisso WhatsApp",
      date: appt.data || new Date().toISOString().split("T")[0],
      time: appt.horario || "00:00",
      completed: false,
      createdAt: FieldValue.serverTimestamp()
    };

    await withTimeout(
      adminDb.collection("users").doc(userId).collection("rotinas").doc(newAgendaId).set(apptData),
      10000,
      `Salvar compromisso ${newAgendaId}`
    );
    console.log(`📅 [WhatsApp AI] Compromisso '${apptData.title}' criado para o usuário ${userId}.`);
    return apptData;
  }

  async function completeTaskInFirestore(userId: string, taskTitle: string) {
    const tasksSnap = await withTimeout(
      adminDb.collection("users").doc(userId).collection("tasks").where("title", "==", taskTitle).limit(1).get(),
      10000,
      `Buscar tarefa ${taskTitle}`
    );
    if (!tasksSnap.empty) {
      await withTimeout(
        tasksSnap.docs[0].ref.update({
          completed: true,
          completedAt: FieldValue.serverTimestamp()
        }),
        10000,
        `Completar tarefa ${taskTitle}`
      );
      console.log(`✅ [WhatsApp AI] Tarefa '${taskTitle}' concluída para o usuário ${userId}.`);
      return true;
    }
    return false;
  }

  /**
   * Tenta extrair ações financeiras ou tarefas caso a IA tenha respondido em JSON
   */
  function tryParseJsonActions(text: string): any[] {
    const actions: any[] = [];
    if (!text) return actions;

    const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
    let match: RegExpExecArray | null;
    const rawCandidateStrings: string[] = [];

    while ((match = jsonBlockRegex.exec(text)) !== null) {
      if (match[1]?.trim()) {
        rawCandidateStrings.push(match[1].trim());
      }
    }

    if (rawCandidateStrings.length === 0) {
      const trimmed = text.trim();
      if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
        rawCandidateStrings.push(trimmed);
      } else {
        const curlyMatch = text.match(/\{[\s\S]*\}/);
        if (curlyMatch) rawCandidateStrings.push(curlyMatch[0]);
      }
    }

    for (const candidate of rawCandidateStrings) {
      try {
        const parsed = JSON.parse(candidate);
        if (Array.isArray(parsed)) {
          actions.push(...parsed);
        } else if (parsed && typeof parsed === "object") {
          if (Array.isArray(parsed.transactions)) {
            actions.push(...parsed.transactions);
          } else if (Array.isArray(parsed.tasks)) {
            actions.push(...parsed.tasks);
          } else {
            actions.push(parsed);
          }
        }
      } catch {
        // Ignora erro de parsing
      }
    }

    return actions;
  }

  /**
   * Localiza no Firestore o documento de usuário associado a um número de WhatsApp.
   * Realiza buscas considerando variações brasileiras (com/sem 9º dígito e com/sem DDI 55).
   */
  async function findUserByWhatsAppNumber(
    rawPhone: string
  ): Promise<{ uid: string; data: FirebaseFirestore.DocumentData; ref: FirebaseFirestore.DocumentReference } | null> {
    const cleanPhone = String(rawPhone).replace(/\D/g, "");
    if (!cleanPhone) return null;

    // Variações de formato para o Brasil (DDI 55, DDD e 9º dígito)
    const candidatesSet = new Set<string>();
    candidatesSet.add(cleanPhone);

    if (cleanPhone.startsWith("55")) {
      const ddd = cleanPhone.slice(2, 4);
      const rest = cleanPhone.slice(4);
      candidatesSet.add(cleanPhone.slice(2)); // sem 55

      if (cleanPhone.length === 12) {
        // 55 + DDD + 8 dígitos -> adiciona com o 9
        candidatesSet.add(`55${ddd}9${rest}`);
        candidatesSet.add(`${ddd}9${rest}`);
      } else if (cleanPhone.length === 13 && rest.startsWith("9")) {
        // 55 + DDD + 9 + 8 dígitos -> adiciona sem o 9
        candidatesSet.add(`55${ddd}${rest.slice(1)}`);
        candidatesSet.add(`${ddd}${rest.slice(1)}`);
      }
    } else if (cleanPhone.length === 10 || cleanPhone.length === 11) {
      // Sem 55 (apenas DDD + número)
      candidatesSet.add(`55${cleanPhone}`);
      const ddd = cleanPhone.slice(0, 2);
      const rest = cleanPhone.slice(2);
      if (cleanPhone.length === 10) {
        candidatesSet.add(`55${ddd}9${rest}`);
        candidatesSet.add(`${ddd}9${rest}`);
      } else if (cleanPhone.length === 11 && rest.startsWith("9")) {
        candidatesSet.add(`55${ddd}${rest.slice(1)}`);
        candidatesSet.add(`${ddd}${rest.slice(1)}`);
      }
    }

    const candidates = Array.from(candidatesSet);
    console.log(`[Busca Firestore] Buscando usuário para whatsappNumber nas variações:`, candidates);

    try {
      const snapshot = await withTimeout(
        adminDb.collection("users").where("whatsappNumber", "in", candidates).limit(1).get(),
        8000,
        `Buscar usuário por whatsappNumber variações`
      );

      if (!snapshot.empty) {
        const doc = snapshot.docs[0];
        console.log(`[Busca Firestore] Usuário encontrado: uid=${doc.id}`);
        return { uid: doc.id, data: doc.data(), ref: doc.ref };
      }
    } catch (queryErr: any) {
      console.warn(`[Busca Firestore] Erro com operador 'in', tentando busca direta para '${cleanPhone}':`, queryErr?.message);
      try {
        const directSnapshot = await withTimeout(
          adminDb.collection("users").where("whatsappNumber", "==", cleanPhone).limit(1).get(),
          6000,
          `Busca direta whatsappNumber ${cleanPhone}`
        );
        if (!directSnapshot.empty) {
          const doc = directSnapshot.docs[0];
          return { uid: doc.id, data: doc.data(), ref: doc.ref };
        }
      } catch (e: any) {
        console.error(`[Busca Firestore] Erro na busca direta:`, e?.message);
      }
    }

    return null;
  }

  /**
   * Helper para envio de mensagens de saída para o WhatsApp via Meta Cloud API.
   * Implementa a Trava de Segurança (Circuit Breaker) para respeitar a Janela de 24h da Meta.
   */
  async function sendWhatsAppTextMessage(
    to: string,
    messageText: string,
    phoneNumberId?: string,
    userId?: string,
    skipWindowCheck: boolean = false
  ): Promise<any> {
    const token = getMetaAccessToken();
    const phoneId = phoneNumberId || process.env.META_PHONE_NUMBER_ID?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "1311385455400755";

    if (!token) {
      console.log(`[WhatsApp Outbound] Aviso: Token da Meta não configurado. Mensagem para ${to} não despachada na API externa.`);
      return false;
    }

    // =========================================================================
    // TRAVA DE SEGURANÇA (CIRCUIT BREAKER) - JANELA DE 24 HORAS DA META
    // =========================================================================
    if (!skipWindowCheck) {
      try {
        let userData: FirebaseFirestore.DocumentData | undefined;

        // 1. Busca o documento do usuário no Firestore para recuperar o lastWaInteraction
        if (userId) {
          console.log(`[Circuit Breaker] Verificando lastWaInteraction para userId: ${userId}...`);
          const userDoc = await withTimeout(
            adminDb.collection("users").doc(userId).get(),
            8000,
            `Circuit breaker get user ${userId}`
          );
          if (userDoc.exists) {
            userData = userDoc.data();
          }
        } else {
          console.log(`[Circuit Breaker] Verificando lastWaInteraction para whatsappNumber: ${to}...`);
          const userMatch = await findUserByWhatsAppNumber(to);
          if (userMatch) {
            userData = userMatch.data;
          }
        }

        // Se o usuário foi identificado no sistema, valida a janela de 24 horas
        if (userData) {
          const MAX_WINDOW_MS = (23 * 60 + 50) * 60 * 1000; // 23h 50m (margem de segurança de 10 min para delays)
          let lastInteractionTime: number | null = null;

          if (userData.lastWaInteraction) {
            const lwi = userData.lastWaInteraction;
            lastInteractionTime = lwi.toDate ? lwi.toDate().getTime() : new Date(lwi).getTime();
          }

          // 2. Calcula a diferença e aborta se maior que 23h50m (ou se nunca interagiu)
          if (!lastInteractionTime || (Date.now() - lastInteractionTime) > MAX_WINDOW_MS) {
            console.warn("Envio bloqueado: Janela de 24h da Meta fechada para este usuário.");
            return false;
          }
        }
      } catch (cbErr: any) {
        console.error("[Circuit Breaker] Erro ao validar lastWaInteraction no Firestore:", cbErr?.message);
        return false;
      }
    }

    try {
      const url = `https://graph.facebook.com/v21.0/${phoneId}/messages`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to,
          type: "text",
          text: { body: messageText }
        })
      });

      const data = await res.json();
      if (!res.ok) {
        console.warn(`[WhatsApp Outbound] Erro retornado pela Meta ao enviar para ${to}:`, data);
        return false;
      } else {
        console.log(`[WhatsApp Outbound] Resposta enviada com sucesso para [${to}] (ID: ${data.messages?.[0]?.id})`);
        return data;
      }
    } catch (err: any) {
      console.error(`[WhatsApp Outbound] Falha na requisição para a Meta:`, err?.message);
      return false;
    }
  }

  // =========================================================================
  // WhatsApp Webhook Verification (Meta WhatsApp Cloud API) - Painel Developers
  // =========================================================================
  app.get(["/api/webhooks/whatsapp", "/api/whatsapp/webhook"], (req, res) => {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    const configuredToken = process.env.META_WEBHOOK_VERIFY_TOKEN || process.env.META_WEBHOOK_VERIFY_TOKEN_TEST || "nexus_flow_whatsapp_secure_focus_5263";

    if (mode === "subscribe" && (token === configuredToken || token === process.env.META_WEBHOOK_VERIFY_TOKEN_TEST || token === "nexus_flow_whatsapp_secure_focus_5263")) {
      console.log("Meta WhatsApp Webhook verificado com sucesso!");
      return res.status(200).send(challenge);
    }

    return res.sendStatus(403);
  });

  // =========================================================================
  // Processamento Assíncrono do Webhook da Meta (Cloud API)
  // =========================================================================
  async function processMetaWebhookAsync(body: any) {
    try {
      // 1. Parsing do Payload e validação da estrutura da Meta Cloud API
      const entry = body?.entry?.[0];
      const change = entry?.changes?.[0];
      const value = change?.value;

      if (!value) {
        return;
      }

      // 2. Tratamento seguro de payloads de status (como 'sent', 'delivered', 'read')
      if (value.statuses && Array.isArray(value.statuses) && value.statuses.length > 0) {
        // Confirmação de status de entrega/leitura da Meta, ignorar sem erros
        return;
      }

      // 3. Validação e extração da mensagem no padrão Meta Cloud API:
      // const message = req.body.entry[0].changes[0].value.messages[0];
      const messages = value.messages;
      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return;
      }

      const message = messages[0];
      const phoneId = value.metadata?.phone_number_id;
      const messageType = message?.type;

      console.log('Tipo detectado:', messageType);

      // 4. Validação dos tipos de mensagem suportados (texto, imagem, áudio/voz/ptt)
      const isText = messageType === 'text';
      const isImage = messageType === 'image' || (messageType === 'document' && (message.document?.mime_type?.startsWith('image/') || message.document?.mime_type === 'application/pdf'));
      const isAudio = messageType === 'audio' || messageType === 'voice' || messageType === 'ptt';

      if (!isText && !isImage && !isAudio) {
        console.log(`[WhatsApp Webhook] Mensagem de tipo '${messageType}' recebida. Tipos suportados: texto, imagem e áudio.`);
        return;
      }

      let text = "";
      if (isText) {
        text = message.text?.body || "";
      } else if (isImage) {
        const imageObj = message.image || message.document;
        text = imageObj?.caption || message.caption || "";
      } else if (isAudio) {
        const audioObj = message.audio || message.voice;
        text = audioObj?.caption || message.caption || "";
      }

      const from = message.from;
      const contactProfileName = value.contacts?.[0]?.profile?.name || "Usuário WhatsApp";
      const waMessageId = message.id || `wa_${Date.now()}`;

      if (!from) {
        console.warn(`[WhatsApp Webhook] Remetente não identificado no payload.`);
        return;
      }

      // 5. Log de Sucesso formatado para monitoramento na Render
      console.log(`Mensagem recebida de [${from}] (${contactProfileName}) (Tipo: ${messageType}): [${text}]`);

      const cleanFrom = String(from).replace(/\D/g, "");

      // 6. Fluxo de Ativação / Account Pairing (ex: 'Olá! Quero ativar o Mentor Focus')
      const cleanText = (text || "").trim().toLowerCase();
      const isActivationMessage =
        (cleanText.includes("ativar") && (cleanText.includes("mentor") || cleanText.includes("focus") || cleanText.includes("ola") || cleanText.includes("olá"))) ||
        cleanText.includes("quero ativar") ||
        cleanText === "ativar";

      if (isActivationMessage) {
        console.log(`[Account Pairing] Mensagem inicial de ativação detectada de [${cleanFrom}]: "${text}"`);
        const userMatch = await findUserByWhatsAppNumber(cleanFrom);

        if (userMatch) {
          const { uid, ref } = userMatch;
          console.log(`[Account Pairing] Usuário vinculado encontrado no Firestore: uid=${uid}. Atualizando lastWaInteraction e whatsappVerified...`);

          await withTimeout(
            ref.set({
              whatsappNumber: cleanFrom,
              whatsappVerified: true,
              lastWaInteraction: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp()
            }, { merge: true }),
            10000,
            `Atualizar status ativação users/${uid}`
          );

          const welcomeMessage =
            "🎉 *Conexão estabelecida com sucesso!*\n\n" +
            "O seu Mentor Focus está ativo e pronto para organizar sua rotina e finanças.\n\n" +
            "A partir de agora, você pode me enviar diretamente por aqui:\n" +
            "• *Gastos e finanças* (mensagens de texto, áudios ou fotos de comprovantes/PIX)\n" +
            "• *Tarefas e rotinas* (afazeres e lembretes para o seu dia)\n\n" +
            "Como posso te ajudar hoje?";

          console.log(`[Account Pairing] Enviando resposta de confirmação de ativação para [${cleanFrom}]...`);
          await sendWhatsAppTextMessage(
            cleanFrom,
            welcomeMessage,
            phoneId,
            uid,
            true // skipWindowCheck
          );
          console.log(`[Account Pairing] Confirmação de ativação enviada com sucesso para [${cleanFrom}]!`);
          return;
        } else {
          console.warn(`[Account Pairing] Nenhum usuário encontrado no Firestore para [${cleanFrom}].`);
          const notFoundMessage =
            "Olá! Não localizamos uma conta no Nexus Focus vinculada a este número de WhatsApp.\n\n" +
            "Por favor, acesse seu painel web e cadastre o seu número no botão do WhatsApp para conectar com o Mentor.";

          await sendWhatsAppTextMessage(
            cleanFrom,
            notFoundMessage,
            phoneId,
            undefined,
            true // skipWindowCheck
          );
          return;
        }
      }

      // 6.1. Lógica do Token Mágico de Ativação (Handshake legada via token)
      if (text) {
        const tokenMatch = text.match(/NEXUS-[A-Z0-9]+/i);
        if (tokenMatch) {
          const tokenStr = tokenMatch[0].toUpperCase();
          console.log(`🔍 [WhatsApp Webhook] Token de ativação detectado: ${tokenStr}. Validando no Firestore...`);

          try {
            console.log(`1. Buscando documento na coleção whatsapp_tokens (${tokenStr})...`);
            const tokenRef = adminDb.collection("whatsapp_tokens").doc(tokenStr);
            const tokenSnap = await withTimeout(tokenRef.get(), 10000, `Buscar token ${tokenStr}`);
            console.log(`2. Resultado da busca do token: exists = ${tokenSnap.exists}`);

            if (tokenSnap.exists) {
              const tokenData = tokenSnap.data();
              console.log(`3. Dados recuperados do token:`, {
                userId: tokenData?.userId,
                hasExpiresAt: Boolean(tokenData?.expiresAt)
              });

              let isValid = true;
              if (tokenData?.expiresAt) {
                const expiresDate = tokenData.expiresAt.toDate ? tokenData.expiresAt.toDate() : new Date(tokenData.expiresAt);
                if (new Date() > expiresDate) {
                  isValid = false;
                }
              }

              if (isValid) {
                const uId = tokenData?.userId;
                if (uId) {
                  console.log(`4. Atualizando documento do usuário users/${uId}...`);
                  await withTimeout(
                    adminDb.collection("users").doc(uId).set({
                      whatsappNumber: cleanFrom,
                      whatsappVerified: true,
                      lastWaInteraction: FieldValue.serverTimestamp(),
                      updatedAt: FieldValue.serverTimestamp()
                    }, { merge: true }),
                    10000,
                    `Atualizar users/${uId}`
                  );
                  console.log(`5. Documento do usuário users/${uId} atualizado com sucesso no Firestore!`);

                  console.log(`6. Deletando token de uso único (${tokenStr})...`);
                  await withTimeout(tokenRef.delete(), 10000, `Deletar token ${tokenStr}`).catch((delErr) => {
                    console.warn("Aviso ao deletar token já utilizado:", delErr?.message);
                  });
                  console.log(`7. Token '${tokenStr}' deletado com sucesso.`);

                  console.log(`8. Enviando mensagem de confirmação de ativação para [${cleanFrom}] via Meta API...`);
                  await sendWhatsAppTextMessage(
                    cleanFrom,
                    "Conexão estabelecida com sucesso! O Mentor Focus está ativo e pronto para organizar sua rotina.",
                    phoneId,
                    uId,
                    true // skipWindowCheck já que acabou de ativar
                  );
                  console.log(`9. Mensagem de ativação despachada com sucesso para [${cleanFrom}]!`);
                  return;
                } else {
                  console.warn(`⚠️ [WhatsApp Webhook] Token ${tokenStr} não possui userId associado.`);
                }
              } else {
                console.warn(`⚠️ [WhatsApp Webhook] Token ${tokenStr} já está expirado.`);
                await sendWhatsAppTextMessage(
                  cleanFrom,
                  "Este código de ativação já expirou. Por favor, gere um novo código no Dashboard do Nexus Focus.",
                  phoneId,
                  undefined,
                  true
                );
                return;
              }
            } else {
              console.warn(`⚠️ [WhatsApp Webhook] Token ${tokenStr} não localizado no Firestore.`);
            }
          } catch (error: any) {
            console.error("Erro CRÍTICO na validação:", error);
          }
          return;
        }
      }

      // 7. Mensagem regular do usuário: Processar com a IA (Mentor Focus)
      try {
        console.log(`[Mensagem Regular] Buscando usuário vinculado ao whatsappNumber [${cleanFrom}]...`);
        const userMatch = await findUserByWhatsAppNumber(cleanFrom);

        if (!userMatch) {
          console.log(`[WhatsApp Webhook] Número não vinculado a nenhuma conta Nexus: ${cleanFrom}`);
          await sendWhatsAppTextMessage(
            cleanFrom,
            "Olá! Não localizamos uma conta no Nexus Focus vinculada a este número de WhatsApp. Por favor, acesse seu painel web e cadastre o seu número no botão do WhatsApp para conectar com o Mentor.",
            phoneId,
            undefined,
            true // skipWindowCheck
          );
          return;
        }

        const linkedUserId = userMatch.uid;

        // 1. Registro da Interação e Persistência da Mensagem no Firestore (users/{uid} e users/{uid}/chatMessages):
        console.log(`[Mensagem Regular] Atualizando lastWaInteraction e salvando mensagem para users/${linkedUserId}...`);
        await Promise.all([
          withTimeout(
            userMatch.ref.set({
              whatsappContactName: contactProfileName,
              lastWaInteraction: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp()
            }, { merge: true }),
            10000,
            `Atualizar lastWaInteraction users/${linkedUserId}`
          ),
          withTimeout(
            userMatch.ref.collection("chatMessages").doc(String(waMessageId)).set({
              waMessageId,
              sender: "user",
              role: "user",
              channel: "whatsapp",
              from: cleanFrom,
              contactName: contactProfileName,
              type: messageType,
              text: text || `[Mídia: ${messageType}]`,
              timestamp: FieldValue.serverTimestamp(),
              createdAt: new Date().toISOString()
            }, { merge: true }),
            10000,
            `Salvar mensagem WhatsApp em users/${linkedUserId}/chatMessages`
          )
        ]);
        console.log(`[Mensagem Regular] Interação e mensagem salvas com sucesso!`);

        if (!ENABLE_MENTOR_FOCUS) {
          console.log("[WhatsApp IA] ENABLE_MENTOR_FOCUS desativado — chamada ao Gemini ignorada.");
          return;
        }

        const apiKey = getGeminiApiKey();
        if (!apiKey) {
          console.error("ERRO GEMINI/WHATSAPP: GEMINI_API_KEY não configurada.");
          return;
        }

        const ai = new GoogleGenAI({ apiKey });
        const baseInstruction = `${GLOBAL_SYSTEM_PROMPT}

Sua missão no WhatsApp é entender mensagens do usuário enviadas em texto, imagem (recibos, cupons fiscais, comprovantes PIX, pagamentos ou anotações) ou áudio (mensagens de voz relatando gastos ou tarefas).
- Ao receber comprovantes PIX, recibos, notas fiscais, cupons ou áudios relatando gastos: extraia os dados financeiros com precisão: valor (amount), título/estabelecimento (title), categoria ('Alimentação', 'Mercado', 'Transporte', 'Saúde', 'Moradia', 'Lazer', 'Serviços', 'Outros') e data no formato YYYY-MM-DD. Acione OBRIGATORIAMENTE a ferramenta add_transaction ou retorne um JSON estruturado com esses campos.
- Se o usuário relatar um afazer ou compromisso solto, use add_task.
- Se o usuário especificar um horário exato no dia ou reunião (ex: às 14h), use criarCompromissoRotina.
- Para marcar tarefas como concluídas, use complete_task.
- Retorne SEMPRE uma confirmação em texto direta, clara, motivadora e assertiva sobre o que foi registrado no aplicativo Nexus Focus.
Data e hora atual: ${new Date().toISOString()}`;

        // 1. Array Dinâmico de 'Parts' (API Gemini):
        // Inicie o array parts da requisição do Gemini apenas com o prompt do sistema/instrução base.
        const parts: any[] = [
          { text: baseInstruction }
        ];

        // 2. Parseamento Condicional do Payload (WhatsApp):
        // Se type === 'text': Faça o push apenas do { text: message.text.body } para o array parts. Não inclua propriedades de mídia.
        // Se type === 'image' ou type === 'audio' (ou 'ptt'):
        // Pegue o ID da mídia e faça uma requisição GET autenticada (usando o Token do WhatsApp) para baixar o arquivo binário.
        // Converta o buffer em base64.
        // Faça o push do texto descritivo (se houver caption) E do objeto { inlineData: { mimeType: '...', data: base64_string } } para o array parts.
        if (messageType === 'text') {
          const bodyText = message.text?.body || text || "";
          parts.push({ text: bodyText });
        } else if (messageType === 'image') {
          const mediaId = message.image?.id;
          if (!mediaId && !message.image?.url) {
            console.error("ERRO GEMINI/WHATSAPP: Mensagem de imagem sem ID nem URL:", message.image);
            return;
          }

          const metaToken = getMetaAccessToken();
          if (!metaToken) {
            console.error("ERRO GEMINI/WHATSAPP: Token do WhatsApp não configurado (META_ACCESS_TOKEN / WHATSAPP_ACCESS_TOKEN / WHATSAPP_TOKEN).");
            await sendWhatsAppTextMessage(from, "Configuração de token do WhatsApp ausente no servidor.", phoneId, linkedUserId);
            return;
          }

          console.log(`[WhatsApp Media] Processando imagem ID: ${mediaId || 'URL direta'}...`);
          const downloadUrl = message.image?.url;
          const mimeType = message.image?.mime_type || "image/jpeg";

          let downloaded: MediaDownloadResult | null = null;
          try {
            downloaded = await downloadWhatsAppMedia({ id: mediaId, url: downloadUrl, mime_type: mimeType }, metaToken);
          } catch (ssrfErr: any) {
            console.error("[SSRF Blocked] Imagem rejeitada por política de segurança:", ssrfErr?.message);
            await sendWhatsAppTextMessage(from, "URL de imagem não autorizada ou insegura detectada.", phoneId, linkedUserId);
            return;
          }

          if (!downloaded) {
            await sendWhatsAppTextMessage(from, "Falha ao baixar a imagem dos servidores do WhatsApp. Tente enviar novamente.", phoneId, linkedUserId);
            return;
          }

          // 3. Injeção no Gemini:
          if (message.image?.caption) {
            parts.push({ text: message.image.caption });
          }
          parts.push({
            inlineData: {
              mimeType: downloaded.mimeType,
              data: downloaded.base64
            }
          });
        } else if (messageType === 'audio' || messageType === 'ptt' || messageType === 'voice') {
          const audioObj = message.audio || message.voice;
          const mediaId = audioObj?.id;
          if (!mediaId && !audioObj?.url) {
            console.error("ERRO GEMINI/WHATSAPP: Mensagem de áudio sem ID nem URL:", audioObj);
            return;
          }

          const metaToken = getMetaAccessToken();
          if (!metaToken) {
            console.error("ERRO GEMINI/WHATSAPP: Token do WhatsApp não configurado.");
            return;
          }

          console.log(`[WhatsApp Media] Processando áudio ID: ${mediaId || 'URL direta'}...`);
          const downloadUrl = audioObj?.url;
          const mimeType = audioObj?.mime_type || "audio/ogg";

          let downloaded: MediaDownloadResult | null = null;
          try {
            downloaded = await downloadWhatsAppMedia({ id: mediaId, url: downloadUrl, mime_type: mimeType }, metaToken);
          } catch (ssrfErr: any) {
            console.error("[SSRF Blocked] Áudio rejeitado por política de segurança:", ssrfErr?.message);
            return;
          }

          if (!downloaded) {
            console.error("ERRO GEMINI/WHATSAPP: Falha ao baixar áudio seguro do WhatsApp.");
            return;
          }

          if (audioObj?.caption) {
            parts.push({ text: audioObj.caption });
          }
          parts.push({
            inlineData: {
              mimeType: downloaded.mimeType,
              data: downloaded.base64
            }
          });
        }

        // 3. Execução multimodal direta com o modelo suportado (gemini-3.6-flash) e retry com exponential backoff
        let response: any = null;
        try {
          response = await generateContentWithRetry(ai, {
            model: GEMINI_MAIN_MODEL,
            contents: [{ role: 'user', parts }],
            config: {
              temperature: 0.4,
              tools: [{ functionDeclarations: [addTaskTool, addTransactionTool, completeTaskTool, criarCompromissoRotinaTool] }]
            }
          }, 3);
        } catch (modelErr: any) {
          console.error(`ERRO GEMINI/WHATSAPP: Falha no modelo ${GEMINI_MAIN_MODEL}:`, modelErr.response?.data || modelErr.message || modelErr);
          throw modelErr;
        }

        if (!response) {
          throw new Error("Falha ao comunicar com o modelo Gemini.");
        }

        const functionCalls = response.functionCalls || [];
        let replyText = response.text || "";
        const actionsPerformed: string[] = [];

        // 4. Persistência no Firestore: Processa functionCalls invocadas pela IA
        if (functionCalls.length > 0) {
          for (const call of functionCalls) {
            if (call.name === "add_transaction") {
              const tx = await saveTransactionToFirestore(linkedUserId, call.args as any);
              actionsPerformed.push(`💰 Transação de R$ ${Number(tx.amount).toFixed(2)} (${tx.title})`);
            } else if (call.name === "add_task") {
              const task = await saveTaskToFirestore(linkedUserId, call.args as any);
              actionsPerformed.push(`📋 Tarefa '${task.title}'`);
            } else if (call.name === "criarCompromissoRotina") {
              const appt = await saveAppointmentToFirestore(linkedUserId, call.args as any);
              actionsPerformed.push(`📅 Compromisso '${appt.title}'`);
            } else if (call.name === "complete_task") {
              const { taskTitle } = call.args as any;
              await completeTaskInFirestore(linkedUserId, taskTitle);
              actionsPerformed.push(`✅ Tarefa '${taskTitle}' concluída`);
            }
          }
        }

        // 5. Persistência no Firestore: Se nenhuma functionCall foi acionada, verifica se a IA devolveu JSON estruturado
        if (functionCalls.length === 0) {
          const parsedActions = tryParseJsonActions(replyText);
          for (const item of parsedActions) {
            if (item.amount !== undefined || item.valor !== undefined) {
              const tx = await saveTransactionToFirestore(linkedUserId, {
                title: item.title || item.titulo || item.estabelecimento || item.description || "Lançamento WhatsApp",
                amount: item.amount || item.valor,
                type: item.type || item.tipo || "expense",
                category: item.category || item.categoria || "Outros",
                date: item.date || item.data
              });
              actionsPerformed.push(`💰 Transação de R$ ${Number(tx.amount).toFixed(2)} (${tx.title})`);
            } else if (item.title || item.titulo || item.tarefa) {
              const task = await saveTaskToFirestore(linkedUserId, {
                title: item.title || item.titulo || item.tarefa,
                deadline: item.deadline || item.data || item.dueDate,
                description: item.description || item.descricao
              });
              actionsPerformed.push(`📋 Tarefa '${task.title}'`);
            }
          }
        }

        // 6. Formatação da resposta ao usuário
        if (actionsPerformed.length > 0) {
          const isRawJson = replyText.trim().startsWith("{") || replyText.trim().startsWith("[") || replyText.trim().startsWith("```");
          if (!replyText || isRawJson) {
            replyText = `Lançamento registrado com sucesso no Nexus Focus:\n${actionsPerformed.join("\n")}`;
          }
        } else if (!replyText) {
          replyText = "Lançamento processado com sucesso no Nexus Focus.";
        }

        // Envia a resposta final para o usuário no WhatsApp validando a janela de 24h
        await sendWhatsAppTextMessage(from, replyText, phoneId, linkedUserId);
      } catch (aiError: any) {
        console.error('ERRO GEMINI/WHATSAPP:', aiError.response?.data || aiError.message || aiError);
        const fallbackMsg = (aiError?.isCapacityExhausted || isTransientGeminiError(aiError))
          ? "Os meus servidores estão com um volume invulgar de processamento neste momento. Por favor, reenvie a sua imagem daqui a breves instantes."
          : "Ops! Ocorreu uma oscilação momentânea ao processar sua solicitação. Tente enviar novamente.";

        await sendWhatsAppTextMessage(
          from,
          fallbackMsg,
          phoneId
        );
      }
    } catch (globalErr: any) {
      console.error("❌ [WhatsApp Webhook] Erro crítico no processamento assíncrono:", globalErr);
    }
  }

  // =========================================================================
  // Rotas de Recebimento de Mensagens (POST)
  // =========================================================================

  // 1. Rota Dedicada da Meta Cloud API (Validação de Assinatura X-Hub-Signature-256 - QA-04):
  // Garantia de Resposta: valida assinatura criptográfica da Meta antes de processar
  app.post("/api/webhooks/whatsapp", (req, res) => {
    const metaAppSecret = process.env.META_APP_SECRET?.trim() || process.env.WHATSAPP_APP_SECRET?.trim();
    const signature = req.headers["x-hub-signature-256"] as string | undefined;
    const rawBody = (req as any).rawBody || req.body;

    // Se o App Secret estiver configurado, exige validação rigorosa da assinatura criptográfica
    if (metaAppSecret) {
      if (!signature) {
        console.warn("⚠️ [WhatsApp Webhook] Cabeçalho X-Hub-Signature-256 ausente. Requisição forjada rejeitada.");
        return res.status(401).json({ error: "Missing X-Hub-Signature-256 header" });
      }

      const isValid = isValidMetaSignature(rawBody, signature, metaAppSecret);
      if (!isValid) {
        console.warn("❌ [WhatsApp Webhook] Assinatura X-Hub-Signature-256 inválida. Payload forjado rejeitado.");
        return res.status(401).json({ error: "Invalid X-Hub-Signature-256 signature" });
      }
    } else {
      console.warn("⚠️ [WhatsApp Webhook] META_APP_SECRET não configurado no servidor. Assinatura não pôde ser validada.");
    }

    res.sendStatus(200);

    setImmediate(() => {
      processMetaWebhookAsync(req.body).catch((err) => {
        console.error("Erro CRÍTICO no processamento assíncrono do webhook da Meta:", err);
      });
    });
  });

  // 2. Rota do Simulador Interno ou Fallback:
  app.post("/api/whatsapp/webhook", async (req, res) => {
    const body = req.body || {};
    const metaAppSecret = process.env.META_APP_SECRET?.trim() || process.env.WHATSAPP_APP_SECRET?.trim();
    const signature = req.headers["x-hub-signature-256"] as string | undefined;
    const rawBody = (req as any).rawBody || req.body;

    // Se vier payload da Meta Cloud API nesta rota por engano, valida assinatura antes de processar (QA-04)
    if (body.object === "whatsapp_business_account" || (body.entry && body.entry[0]?.changes)) {
      if (metaAppSecret) {
        if (!signature || !isValidMetaSignature(rawBody, signature, metaAppSecret)) {
          console.warn("❌ [WhatsApp Webhook Fallback] Assinatura X-Hub-Signature-256 inválida ou ausente.");
          return res.status(401).json({ error: "Invalid or missing X-Hub-Signature-256" });
        }
      }

      res.sendStatus(200);
      setImmediate(() => {
        processMetaWebhookAsync(body).catch((err) => {
          console.error("Erro CRÍTICO no processamento assíncrono do webhook da Meta:", err);
        });
      });
      return;
    }


    // 2. REQUISIÇÃO DO SIMULADOR DO FRONTEND / TESTES DIRETOS:
    try {
      let text = "";
      let from = "whatsapp_user";
      const userId = body.userId;

      // Suporte a formatos de simulador ou provedores secundários
      if (body.data?.message) {
        from = body.data.key?.remoteJid?.split("@")[0] || body.sender || from;
        text = body.data.message.conversation || body.data.message.extendedTextMessage?.text || "";
      } else if (body.Body) {
        text = body.Body;
        from = body.From || from;
      } else {
        text = body.text || body.message || body.caption || "";
        from = body.from || body.sender || body.phone || from;
      }

      // Suporte a mídia vinda do simulador ou de testes diretos
      const mediaBase64 = body.imageBase64 || body.audioBase64 || body.mediaBase64 || "";
      let mediaMimeType = body.imageMimeType || body.audioMimeType || body.mimeType || "";
      const mediaUrl = body.mediaUrl || body.imageUrl || body.audioUrl || "";
      const msgType = body.type || (body.audioBase64 ? "audio" : body.imageBase64 ? "image" : "text");

      let resolvedMedia: { base64: string; mimeType: string } | null = null;
      if (mediaBase64) {
        if (!mediaMimeType) {
          mediaMimeType = msgType === "audio" ? "audio/ogg" : "image/jpeg";
        }
        resolvedMedia = { base64: mediaBase64, mimeType: mediaMimeType.split(";")[0].trim() };
      } else if (mediaUrl) {
        // Validação imediata de SSRF e allowlist antes de qualquer fetch (QA-05)
        const urlValidation = validateMetaMediaUrl(mediaUrl);
        if (!urlValidation.valid) {
          console.warn(`[SSRF Blocked] Requisição para /api/whatsapp/webhook rejeitada (URL: ${mediaUrl}): ${urlValidation.error}`);
          return res.status(403).json({
            error: "Acesso proibido: A URL de mídia informada não pertence à infraestrutura autorizada da Meta (SSRF bloqueado).",
            details: urlValidation.error
          });
        }

        try {
          const downloaded = await downloadWhatsAppMedia({ url: mediaUrl, mime_type: mediaMimeType });
          if (downloaded) {
            resolvedMedia = { base64: downloaded.base64, mimeType: downloaded.mimeType };
          } else {
            return res.status(400).json({ error: "Falha ao baixar mídia da URL informada." });
          }
        } catch (downloadErr: any) {
          if (downloadErr?.code === "SSRF_BLOCKED" || downloadErr?.status === 403) {
            return res.status(403).json({
              error: "Acesso proibido: A URL de mídia informada não pertence à infraestrutura autorizada da Meta.",
              details: downloadErr.message
            });
          }
          return res.status(400).json({ error: "Erro ao processar download de mídia." });
        }
      }

      if (!text && !resolvedMedia) {
        return res.status(400).json({ error: "Nenhuma mensagem de texto ou mídia válida encontrada na requisição do WhatsApp" });
      }

      console.log(`Mensagem recebida de [${from}]: [${text || (resolvedMedia ? 'MÍDIA' : '')}]`);

      // Verificação de Handshake / Ativação
      const cleanSimFrom = String(from).replace(/\D/g, "");
      const cleanSimText = (text || "").trim().toLowerCase();
      const isSimActivation =
        (cleanSimText.includes("ativar") && (cleanSimText.includes("mentor") || cleanSimText.includes("focus") || cleanSimText.includes("ola") || cleanSimText.includes("olá"))) ||
        cleanSimText.includes("quero ativar") ||
        cleanSimText === "ativar";

      if (isSimActivation) {
        const userMatch = await findUserByWhatsAppNumber(cleanSimFrom);
        if (userMatch) {
          await userMatch.ref.set({
            whatsappNumber: cleanSimFrom,
            whatsappVerified: true,
            lastWaInteraction: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });

          return res.json({
            success: true,
            reply: "Conexão estabelecida com sucesso! 🎉 O Mentor Focus está ativo e pronto para organizar sua rotina.",
            sender: from,
            timestamp: new Date().toISOString()
          });
        } else {
          return res.json({
            success: false,
            reply: "Olá! Não localizamos uma conta no Nexus Focus vinculada a este número de WhatsApp. Por favor, acesse seu painel web e cadastre o seu número no botão do WhatsApp para conectar com o Mentor.",
            sender: from
          });
        }
      }

      const tokenMatch = text.match(/NEXUS-[A-Z0-9]+/i);
      if (tokenMatch) {
        const tokenStr = tokenMatch[0].toUpperCase();
        const tokenRef = adminDb.collection("whatsapp_tokens").doc(tokenStr);
        const tokenSnap = await tokenRef.get();

        if (tokenSnap.exists) {
          const tokenData = tokenSnap.data();
          if (tokenData && tokenData.expiresAt) {
            const expiresDate = tokenData.expiresAt.toDate ? tokenData.expiresAt.toDate() : new Date(tokenData.expiresAt);
            if (new Date() <= expiresDate) {
              const uId = tokenData.userId;
              await adminDb.collection("users").doc(uId).set({
                whatsappNumber: from,
                whatsappVerified: true,
                lastWaInteraction: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
              }, { merge: true });

              await tokenRef.delete();

              return res.json({
                success: true,
                reply: "Conexão estabelecida com sucesso! O Mentor Focus está ativo e pronto para organizar sua rotina.",
                sender: from,
                timestamp: new Date().toISOString()
              });
            } else {
              return res.json({
                success: false,
                reply: "Este código de ativação já expirou. Por favor, gere um novo código no Dashboard.",
                sender: from
              });
            }
          }
        }
      }

      if (!ENABLE_MENTOR_FOCUS) {
        return res.status(503).json({ error: "Funcionalidade temporariamente indisponível" });
      }

      const apiKey = getGeminiApiKey();
      if (!apiKey) {
        return res.status(500).json({ error: "GEMINI_API_KEY is not configured" });
      }

      const ai = new GoogleGenAI({ apiKey });
      const baseInstruction = `${GLOBAL_SYSTEM_PROMPT}

Sua missão no WhatsApp é entender mensagens do usuário enviadas em texto, imagem (recibos, cupons fiscais, comprovantes PIX, pagamentos ou anotações) ou áudio (mensagens de voz relatando gastos ou tarefas).
- Ao receber comprovantes PIX, recibos, notas fiscais, cupons ou áudios relatando gastos: extraia os dados financeiros com precisão: valor (amount), título/estabelecimento (title), categoria ('Alimentação', 'Mercado', 'Transporte', 'Saúde', 'Moradia', 'Lazer', 'Serviços', 'Outros') e data no formato YYYY-MM-DD. Acione OBRIGATORIAMENTE a ferramenta add_transaction ou retorne um JSON estruturado com esses campos.
- Se o usuário relatar um afazer solto, use add_task.
- Se o usuário mencionar palavras como agenda, compromisso, reunião ou especificar um horário exato no dia (ex: às 14h), você deve OBRIGATORIAMENTE usar a ferramenta criarCompromissoRotina.
- Para lançamentos financeiros use add_transaction e para marcar tarefas como concluídas use complete_task.
- Confirme de forma direta, clara e curta o que foi registrado no aplicativo Nexus.
Data e hora atual: ${body.currentDate || new Date().toISOString()}`;

      // 1. Inicia o array parts apenas com a instrução base
      const parts: any[] = [
        { text: baseInstruction }
      ];

      // 2. Parseamento condicional
      if (resolvedMedia) {
        if (text) {
          parts.push({ text });
        }
        parts.push({
          inlineData: {
            mimeType: resolvedMedia.mimeType,
            data: resolvedMedia.base64
          }
        });
      } else {
        parts.push({ text });
      }

      let response: any = null;
      try {
        response = await generateContentWithRetry(ai, {
          model: GEMINI_MAIN_MODEL,
          contents: [{ role: 'user', parts }],
          config: {
            temperature: 0.4,
            tools: [{ functionDeclarations: [addTaskTool, addTransactionTool, completeTaskTool, criarCompromissoRotinaTool] }]
          }
        }, 3);
      } catch (err: any) {
        console.error(`ERRO GEMINI/WHATSAPP: Modelo ${GEMINI_MAIN_MODEL} falhou no simulador:`, err.response?.data || err.message || err);
        throw err;
      }

      if (!response) {
        throw new Error("Falha na chamada ao modelo Gemini.");
      }

      const functionCalls = response.functionCalls || [];
      let mentorReply = response.text || "Lançamento processado com sucesso.";

      // Se o usuário estiver identificado no simulador, persiste no Firestore automaticamente
      if (userId) {
        if (functionCalls.length > 0) {
          for (const call of functionCalls) {
            if (call.name === "add_transaction") {
              await saveTransactionToFirestore(userId, call.args as any);
            } else if (call.name === "add_task") {
              await saveTaskToFirestore(userId, call.args as any);
            } else if (call.name === "criarCompromissoRotina") {
              await saveAppointmentToFirestore(userId, call.args as any);
            } else if (call.name === "complete_task") {
              await completeTaskInFirestore(userId, (call.args as any)?.taskTitle);
            }
          }
        } else {
          const parsedActions = tryParseJsonActions(mentorReply);
          for (const item of parsedActions) {
            if (item.amount !== undefined || item.valor !== undefined) {
              await saveTransactionToFirestore(userId, {
                title: item.title || item.titulo || item.estabelecimento || "Lançamento WhatsApp",
                amount: item.amount || item.valor,
                type: item.type || item.tipo || "expense",
                category: item.category || item.categoria || "Outros",
                date: item.date || item.data
              });
            } else if (item.title || item.titulo || item.tarefa) {
              await saveTaskToFirestore(userId, {
                title: item.title || item.titulo || item.tarefa,
                deadline: item.deadline || item.data || item.dueDate,
                description: item.description || item.descricao
              });
            }
          }
        }
      }

      return res.json({
        success: true,
        reply: mentorReply,
        functionCalls,
        sender: from,
        timestamp: new Date().toISOString()
      });
    } catch (error: any) {
      console.error('ERRO GEMINI/WHATSAPP:', error.response?.data || error.message || error);
      const replyMsg = (error?.isCapacityExhausted || isTransientGeminiError(error))
        ? "Os meus servidores estão com um volume invulgar de processamento neste momento. Por favor, reenvie a sua imagem daqui a breves instantes."
        : "Ops! Não consegui processar essa mensagem agora. Tente novamente em instantes.";
      return res.status(500).json({
        error: error.message || "Erro ao processar mensagem do WhatsApp",
        reply: replyMsg
      });
    }
  });

  // =========================================================================
  // 3. Rota Pública de Download Seguro de Mídia (QA-05)
  // Rejeita categoricamente hosts arbitrários/privados/loopback com HTTP 403
  // e impede que o token da Meta seja vazado para domínios fora da allowlist
  // =========================================================================
  app.post(["/api/whatsapp/media", "/api/media/download"], async (req, res) => {
    const { mediaUrl, mediaId, mimeType } = req.body || {};
    if (!mediaUrl && !mediaId) {
      return res.status(400).json({
        error: "Parâmetro 'mediaUrl' ou 'mediaId' é obrigatório no corpo da requisição."
      });
    }

    if (mediaUrl) {
      const urlValidation = validateMetaMediaUrl(mediaUrl);
      if (!urlValidation.valid) {
        console.warn(`[SSRF Blocked] Endpoint /api/whatsapp/media rejeitou URL não confiável (${mediaUrl}): ${urlValidation.error}`);
        return res.status(403).json({
          error: "Acesso proibido: A URL informada não pertence à allowlist de domínios confiáveis da Meta (SSRF bloqueado).",
          details: urlValidation.error
        });
      }
    }

    try {
      const downloaded = await downloadWhatsAppMedia({ id: mediaId, url: mediaUrl, mime_type: mimeType });
      if (!downloaded) {
        return res.status(400).json({ error: "Falha ao processar download da mídia da Meta." });
      }

      return res.json({
        success: true,
        mimeType: downloaded.mimeType,
        base64: downloaded.base64
      });
    } catch (err: any) {
      if (err?.code === "SSRF_BLOCKED" || err?.status === 403) {
        return res.status(403).json({
          error: "Acesso proibido: Host não autorizado pela política de segurança da Meta (SSRF bloqueado).",
          details: err.message
        });
      }
      return res.status(500).json({ error: "Erro interno ao processar download de mídia." });
    }
  });

  // =========================================================================
  // 4. Webhook Dedicado para Siri & Atalhos do iOS (Apple Shortcuts)
  // Endpoints: POST /api/webhooks/ios e POST /api/webhook/ios
  // =========================================================================
  app.get(["/api/webhooks/ios", "/api/webhook/ios"], (req, res) => {
    return res.json({
      status: "online",
      service: "Nexus Focus iOS Shortcuts Webhook",
      method: "POST",
      endpoint: "/api/webhooks/ios",
      instructions: "Envie requisições POST com header Authorization: Bearer <token> ou token no body, contendo a mensagem ou comando no campo 'text'."
    });
  });

  app.post(["/api/webhooks/ios", "/api/webhook/ios"], async (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        try {
          body = JSON.parse(body);
        } catch {
          body = { text: body };
        }
      }
      if (!body || typeof body !== "object") {
        body = {};
      }

      // 1. Extração e Validação do Token de Acesso (iosShortcutToken)
      const authHeader = req.headers.authorization || req.headers.Authorization;
      let token = "";
      if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
        token = authHeader.slice(7).trim();
      }
      if (!token) {
        token = (req.headers["x-ios-token"] || req.headers["x-shortcut-token"] || body.token || body.iosShortcutToken || req.query.token || "") as string;
      }
      token = String(token || "").trim();

      if (!token) {
        console.warn("[iOS Webhook] Requisição rejeitada: Token de acesso ausente.");
        return res.status(401).json({
          success: false,
          error: "Token de acesso ausente. Informe seu token no cabeçalho Authorization: Bearer <token> ou no campo 'token' do JSON."
        });
      }

      // Busca usuário vinculado no Firestore
      const userSnap = await adminDb.collection("users").where("iosShortcutToken", "==", token).limit(1).get();
      if (userSnap.empty) {
        console.warn(`[iOS Webhook] Token não encontrado no Firestore: ${token.slice(0, 5)}...`);
        return res.status(401).json({
          success: false,
          error: "Token de acesso inválido ou revogado. Acesse o Nexus Focus > Mais > Siri & Atalhos iOS para gerar um novo token."
        });
      }

      const userDoc = userSnap.docs[0];
      const userId = userDoc.id;
      const userData = userDoc.data();
      console.log(`[iOS Webhook] Usuário autenticado: ${userId} (${userData?.email || 'sem email'})`);

      // 2. Extração da Mensagem / Comando
      let text = body.text || body.message || body.prompt || body.dictation || body.input || body.transcription || body.content || body.Body || "";
      if (typeof text !== "string") {
        text = String(text || "");
      }
      text = text.trim();

      // 3. Suporte a envio de dados estruturados diretos (Despesa / Receita direta)
      if (body.amount !== undefined || body.valor !== undefined) {
        const amount = Number(body.amount || body.valor);
        if (!isNaN(amount) && amount > 0) {
          const title = String(body.title || body.titulo || body.description || text || "Lançamento via Atalho iOS");
          const type = (body.type || body.tipo || "expense") as "income" | "expense";
          const category = String(body.category || body.categoria || "Outros");
          const date = String(body.date || body.data || new Date().toISOString().split("T")[0]);

          await saveTransactionToFirestore(userId, {
            title,
            amount,
            type,
            category,
            date
          });

          const reply = `Lançamento de R$ ${amount.toFixed(2)} (${title}) registrado com sucesso!`;
          return res.json({
            success: true,
            reply,
            message: reply,
            data: { title, amount, type, category, date }
          });
        }
      }

      // 4. Suporte a criação de Tarefa estruturada direta
      if (body.task || body.tarefa) {
        const taskTitle = String(body.task || body.tarefa);
        await saveTaskToFirestore(userId, {
          title: taskTitle,
          deadline: body.deadline || body.dueDate || body.data,
          description: body.description || "Criada via Atalho iOS"
        });
        const reply = `Tarefa "${taskTitle}" criada com sucesso!`;
        return res.json({
          success: true,
          reply,
          message: reply,
          data: { title: taskTitle }
        });
      }

      // 5. Se nenhuma mensagem ou campo foi enviado (ex: ping/teste de handshake do atalho)
      if (!text) {
        return res.json({
          success: true,
          reply: "Conexão com o Nexus Focus estabelecida com sucesso! Você pode ditar despesas ou tarefas para a Siri.",
          message: "Conexão com o Nexus Focus estabelecida com sucesso!"
        });
      }

      // 6. Processamento inteligente com Gemini AI
      if (!ENABLE_MENTOR_FOCUS) {
        return res.status(503).json({ error: "Funcionalidade temporariamente indisponível" });
      }
      console.log(`[iOS Webhook] Processando comando com IA: "${text}" para usuário ${userId}`);
      const apiKey = getGeminiApiKey();
      if (!apiKey) {
        console.error("[iOS Webhook] GEMINI_API_KEY não configurada.");
        return res.status(500).json({ error: "GEMINI_API_KEY não configurada no servidor" });
      }

      const ai = new GoogleGenAI({ apiKey });
      const baseInstruction = `${GLOBAL_SYSTEM_PROMPT}

Sua missão na integração Siri & Atalhos do iOS é entender comandos de voz ou texto rápidos do usuário do iPhone.
- Ao identificar gastos, despesas ou receitas: extraia amount, title, category ('Alimentação', 'Mercado', 'Transporte', 'Saúde', 'Moradia', 'Lazer', 'Serviços', 'Outros'), type ('expense' ou 'income'), data no formato YYYY-MM-DD e isFamily (defina como true se envolver gastos domésticos, mercado, contas ou compras da família/casa, como 'casa', 'mercado', 'nosso', 'luz', 'água', 'feira', 'família', 'aluguel'). Use OBRIGATORIAMENTE add_transaction.
- Ao identificar tarefas ou afazeres: use add_task.
- Se o usuário especificar horário exato ou reunião/compromisso (ex: às 14h): use criarCompromissoRotina.
- Ao solicitar conclusão de tarefa: use complete_task.
- Retorne SEMPRE uma confirmação em texto CURTA, DIRETA e CLARA (1 frase simples), pois ela será falada pela Siri ou exibida em uma notificação compacta no iPhone.
Data e hora atual: ${new Date().toISOString()}`;

      const response = await generateContentWithRetry(ai, {
        model: GEMINI_MAIN_MODEL,
        contents: [{ role: 'user', parts: [{ text: `${baseInstruction}\n\nComando do usuário: ${text}` }] }],
        config: {
          temperature: 0.3,
          tools: [{ functionDeclarations: [addTaskTool, addTransactionTool, completeTaskTool, criarCompromissoRotinaTool] }]
        }
      }, 3);

      const functionCalls = response.functionCalls || [];
      let mentorReply = response.text || "Comando registrado com sucesso no Nexus Focus.";

      if (functionCalls.length > 0) {
        for (const call of functionCalls) {
          if (call.name === "add_transaction") {
            await saveTransactionToFirestore(userId, call.args as any);
          } else if (call.name === "add_task") {
            await saveTaskToFirestore(userId, call.args as any);
          } else if (call.name === "criarCompromissoRotina") {
            await saveAppointmentToFirestore(userId, call.args as any);
          } else if (call.name === "complete_task") {
            await completeTaskInFirestore(userId, (call.args as any)?.taskTitle);
          }
        }
      } else {
        const parsedActions = tryParseJsonActions(mentorReply);
        for (const item of parsedActions) {
          if (item.amount !== undefined || item.valor !== undefined) {
            await saveTransactionToFirestore(userId, {
              title: item.title || item.titulo || item.estabelecimento || "Lançamento via Atalho iOS",
              amount: item.amount || item.valor,
              type: item.type || item.tipo || "expense",
              category: item.category || item.categoria || "Outros",
              date: item.date || item.data
            });
          } else if (item.title || item.titulo || item.tarefa) {
            await saveTaskToFirestore(userId, {
              title: item.title || item.titulo || item.tarefa,
              deadline: item.deadline || item.data || item.dueDate,
              description: item.description || item.descricao
            });
          }
        }
      }

      // Limpa tags e markdown desnecessários para a síntese de voz da Siri
      const cleanReply = mentorReply.replace(/[*#_`]/g, '').trim();

      console.log(`[iOS Webhook] Resposta despachada com sucesso: "${cleanReply}"`);
      return res.json({
        success: true,
        reply: cleanReply,
        message: cleanReply,
        functionCalls
      });
    } catch (err: any) {
      console.error("[iOS Webhook] Erro ao processar requisição:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Erro interno ao processar requisição do atalho iOS",
        reply: "Ops! Ocorreu um erro ao registrar sua solicitação. Tente novamente."
      });
    }
  });



  // Auto-seed Pro Admin Account into Cloud Firestore (Validação rigorosa de Auth e Claims contra Spoofing)
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const adminEmail = (process.env.ADMIN_EMAIL || "phillipe.souza27@gmail.com").trim().toLowerCase();

      // 1. Consulta o usuário real no serviço de autenticação oficial do Firebase (Firebase Auth)
      let authUser: any = null;
      try {
        authUser = await adminAuth.getUserByEmail(adminEmail);
      } catch (authErr: any) {
        if (authErr.code === "auth/user-not-found") {
          console.warn(`[Auto-Seed Admin] Conta ${adminEmail} não encontrada no Firebase Auth. Nenhum privilégio administrativo concedido.`);
        } else {
          console.error(`[Auto-Seed Admin] Erro ao consultar Firebase Auth para ${adminEmail}:`, authErr?.message);
        }
      }

      if (authUser) {
        // 2. Valida se a conta foi devidamente verificada no Auth
        if (!authUser.emailVerified) {
          console.warn(`⚠️ [Auto-Seed Admin SEGURANÇA] Conta ${adminEmail} (UID: ${authUser.uid}) existe no Auth, mas NÃO é verificada (emailVerified = false). Acesso 'admin_pro' recusado categoricamente para evitar escalada.`);
        } else {
          // 3. Valida e sincroniza as Custom Claims de administrador no Auth
          const currentClaims = authUser.customClaims || {};
          const isVerifiedAdmin = Boolean(
            currentClaims.admin === true ||
            currentClaims.isAdmin === true ||
            currentClaims.role === "admin_pro" ||
            currentClaims.role === "admin"
          );

          if (!isVerifiedAdmin) {
            console.log(`[Auto-Seed Admin] Aplicando custom claims de administrador para UID verificado: ${authUser.uid}...`);
            await adminAuth.setCustomUserClaims(authUser.uid, {
              ...currentClaims,
              admin: true,
              isAdmin: true,
              role: "admin"
            });
          }
          console.log(`[Auto-Seed Admin] Administrador ${adminEmail} (UID: ${authUser.uid}) verificado.`);
        }
      }
    } catch (seedErr: any) {
      console.warn("[Auto-Seed Admin] Aviso ao validar conta Pro:", seedErr?.message);
    }
  } else {
    console.log("[Auto-Seed Admin] Ambiente sem FIREBASE_SERVICE_ACCOUNT_KEY. Seed ignorado localmente.");
  }

  // WhatsApp - Handshake Token Generation (obtenção estrita de UID via Firebase Auth - QA-04)
  app.post('/api/whatsapp/generate-token', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      // O endpoint não aceita userId solto no body. O UID é obtido exclusivamente do token autenticado.
      const userId = req.user?.uid;
      if (!userId) {
        return res.status(401).json({ success: false, error: "Usuário não autenticado" });
      }

      const randomPart = crypto.randomBytes(2).toString('hex').toUpperCase();
      const token = `NEXUS-${randomPart}`;
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await adminDb.collection("whatsapp_tokens").doc(token).set({
        userId,
        token,
        expiresAt,
        createdAt: FieldValue.serverTimestamp()
      });

      return res.json({ success: true, token, expiresAt });
    } catch (error: any) {
      console.error("[WhatsApp] Erro ao gerar token:", error);
      return res.status(500).json({ success: false, error: "Erro interno ao gerar token" });
    }
  });

  // =========================================================================
  // CONTROLE FAMILIAR - ROTAS DE COFRE COMPARTILHADO E CONVITES
  // =========================================================================

  /**
   * 1. POST /api/family/vault
   * Cria ou obtém o cofre compartilhado do usuário e gera um código/link de convite único.
   */
  app.post('/api/family/vault', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user?.uid;
      const userEmail = (req.user?.email || '').trim().toLowerCase();
      const userName = req.user?.name || req.user?.displayName || userEmail.split('@')[0] || 'Usuário';

      if (!userId) {
        return res.status(401).json({ success: false, error: "Usuário não autenticado" });
      }

      // Consulta o perfil do usuário para verificar se já possui um cofre familiar
      const userDocRef = adminDb.collection("users").doc(userId);
      const userSnap = await userDocRef.get();
      let ledgers: any[] = [];
      if (userSnap.exists) {
        ledgers = userSnap.data()?.ledgers || [];
      }

      let sharedLedger = ledgers.find((l: any) => l.type === "shared");
      let sharedLedgerId = sharedLedger?.id;

      // Se ainda não existir um cofre compartilhado, cria um novo
      if (!sharedLedgerId) {
        sharedLedgerId = `fam_${userId.slice(0, 8)}_${crypto.randomBytes(3).toString('hex')}`;
        const newLedgerData = {
          id: sharedLedgerId,
          name: req.body?.name || "Cofre Familiar",
          type: "shared",
          ownerUid: userId,
          ownerEmail: userEmail,
          ownerName: userName,
          members: [userId],
          createdAt: FieldValue.serverTimestamp()
        };

        await adminDb.collection("ledgers").doc(sharedLedgerId).set(newLedgerData, { merge: true });

        // Garante que o usuário tenha o cofre pessoal e adiciona o cofre compartilhado
        const hasPersonal = ledgers.some((l: any) => l.type === "personal");
        const updatedLedgers = hasPersonal ? [...ledgers] : [{ id: userId, type: "personal", role: "owner", name: "Pessoal" }, ...ledgers];
        updatedLedgers.push({
          id: sharedLedgerId,
          type: "shared",
          role: "owner",
          name: "Família"
        });

        await userDocRef.set({ ledgers: updatedLedgers }, { merge: true });
        ledgers = updatedLedgers;
      }

      // Gera código de convite amigável de 6 caracteres (Ex: FAM-9X2K)
      const inviteCode = `FAM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const inviteData = {
        code: inviteCode,
        ledgerId: sharedLedgerId,
        ownerUid: userId,
        ownerName: userName,
        ownerEmail: userEmail,
        status: "pending",
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() // 7 dias
      };

      await adminDb.collection("family_invites").doc(inviteCode).set(inviteData);

      const clientOrigin = req.headers.origin || "https://nexusfocus.web.app";
      const inviteUrl = `${clientOrigin}/?family_invite=${inviteCode}`;

      return res.json({
        success: true,
        ledgerId: sharedLedgerId,
        inviteCode,
        inviteUrl,
        ownerName: userName
      });
    } catch (err: any) {
      console.error("[Family Vault] Erro ao criar ou obter cofre familiar:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro interno ao processar cofre familiar" });
    }
  });

  /**
   * 2. POST /api/family/invite/accept
   * Valida e aceita um código de convite, adicionando o cofre compartilhado ao perfil do convidado.
   */
  app.post('/api/family/invite/accept', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const inviteeUid = req.user?.uid;
      const inviteeEmail = (req.user?.email || '').trim().toLowerCase();
      const inviteeName = req.user?.name || req.user?.displayName || inviteeEmail.split('@')[0] || 'Usuário';

      if (!inviteeUid) {
        return res.status(401).json({ success: false, error: "Usuário não autenticado" });
      }

      const { inviteCode } = req.body || {};
      const normalizedCode = (inviteCode || '').trim().toUpperCase();

      if (!normalizedCode) {
        return res.status(400).json({ success: false, error: "Código de convite não informado." });
      }

      const inviteDocRef = adminDb.collection("family_invites").doc(normalizedCode);
      const inviteSnap = await inviteDocRef.get();

      if (!inviteSnap.exists) {
        return res.status(404).json({ success: false, error: "Convite não encontrado ou código inválido." });
      }

      const inviteData = inviteSnap.data();
      if (inviteData?.status !== "pending") {
        return res.status(400).json({ success: false, error: "Este convite já foi utilizado ou está expirado." });
      }

      if (inviteData?.ownerUid === inviteeUid) {
        return res.status(400).json({ success: false, error: "Você já é o proprietário deste cofre familiar." });
      }

      const ledgerId = inviteData.ledgerId;
      const ledgerRef = adminDb.collection("ledgers").doc(ledgerId);

      // Adiciona o novo membro ao documento do cofre compartilhado
      await ledgerRef.set({
        members: FieldValue.arrayUnion(inviteeUid)
      }, { merge: true });

      // Atualiza o documento do convidado com o cofre compartilhado
      const inviteeUserRef = adminDb.collection("users").doc(inviteeUid);
      const inviteeSnap = await inviteeUserRef.get();
      let inviteeLedgers: any[] = [];
      if (inviteeSnap.exists) {
        inviteeLedgers = inviteeSnap.data()?.ledgers || [];
      }

      const hasPersonal = inviteeLedgers.some((l: any) => l.type === "personal");
      const updatedLedgers = hasPersonal ? [...inviteeLedgers] : [{ id: inviteeUid, type: "personal", role: "owner", name: "Pessoal" }, ...inviteeLedgers];

      // Remove eventual entrada anterior do mesmo ledger se existir e adiciona com role guest
      const filteredLedgers = updatedLedgers.filter((l: any) => l.id !== ledgerId);
      filteredLedgers.push({
        id: ledgerId,
        type: "shared",
        role: "guest",
        name: "Família",
        ownerEmail: inviteData.ownerEmail,
        ownerName: inviteData.ownerName
      });

      await inviteeUserRef.set({
        ledgers: filteredLedgers,
        activeLedgerId: ledgerId
      }, { merge: true });

      // Atualiza o status do convite
      await inviteDocRef.set({
        status: "accepted",
        acceptedByUid: inviteeUid,
        acceptedByEmail: inviteeEmail,
        acceptedByName: inviteeName,
        acceptedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      console.log(`👨‍👩‍👧 [Family Invite] Convite ${normalizedCode} aceito por ${inviteeEmail} (UID: ${inviteeUid}) para o cofre ${ledgerId}.`);

      return res.json({
        success: true,
        ledgerId,
        ownerName: inviteData.ownerName,
        ownerEmail: inviteData.ownerEmail
      });
    } catch (err: any) {
      console.error("[Family Invite] Erro ao aceitar convite:", err);
      return res.status(500).json({ success: false, error: err?.message || "Erro ao aceitar convite familiar" });
    }
  });

  /**
   * 3. GET /api/family/invite/:code
   * Retorna os dados públicos de um convite para exibição prévia antes da aceitação.
   */
  app.get('/api/family/invite/:code', async (req, res) => {
    try {
      const code = (req.params.code || '').trim().toUpperCase();
      if (!code) {
        return res.status(400).json({ valid: false, error: "Código ausente" });
      }

      const inviteSnap = await adminDb.collection("family_invites").doc(code).get();
      if (!inviteSnap.exists) {
        return res.status(404).json({ valid: false, error: "Convite não encontrado" });
      }

      const data = inviteSnap.data();
      if (data?.status !== "pending") {
        return res.status(400).json({ valid: false, error: "Convite já utilizado ou expirado" });
      }

      return res.json({
        valid: true,
        code: data.code,
        ledgerId: data.ledgerId,
        ownerName: data.ownerName,
        ownerEmail: data.ownerEmail
      });
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message });
    }
  });

  // =========================================================================
  // SISTEMA DE LINKS DE CONVITE DE USO ÚNICO (PLANO ELITE VITALÍCIO)
  // Coleção exclusiva no Firestore: invite_links/{code}
  // =========================================================================
  const INVITE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Sem 0, O, 1, I, L
  const INVITE_CODE_REGEX = /^[A-Z0-9-]{4,40}$/;

  function normalizeInviteCode(raw: unknown): string {
    return String(raw || "").trim().toUpperCase();
  }

  function generateReadableInviteCode(): string {
    const bytes = crypto.randomBytes(10);
    let chars = "";
    for (let i = 0; i < 10; i++) {
      chars += INVITE_CODE_ALPHABET[bytes[i]! % INVITE_CODE_ALPHABET.length];
    }
    return `ELITE-${chars.slice(0, 5)}-${chars.slice(5, 10)}`;
  }

  function resolveFrontendInviteBaseUrl(): string {
    const rawAppUrl = (process.env.APP_URL || process.env.FRONTEND_URL || "").trim().replace(/\/+$/, "");
    if (
      rawAppUrl &&
      !rawAppUrl.includes("localhost") &&
      !rawAppUrl.includes("127.0.0.1") &&
      !rawAppUrl.includes(".onrender.com")
    ) {
      return rawAppUrl;
    }
    return "https://nexusfocus.web.app";
  }

  function serializeFirestoreTimestamp(val: any): string | null {
    if (!val) return null;
    if (typeof val.toDate === "function") {
      try {
        return val.toDate().toISOString();
      } catch {
        return null;
      }
    }
    if (typeof val === "object" && typeof val._seconds === "number") {
      return new Date(val._seconds * 1000).toISOString();
    }
    if (typeof val === "string") {
      const parsed = Date.parse(val);
      return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
    }
    return null;
  }

  async function requireAdminAccess(
    req: AuthenticatedRequest,
    res: express.Response,
    next: express.NextFunction
  ) {
    const decodedToken = req.user;
    if (!decodedToken || !decodedToken.uid) {
      return res.status(401).json({
        success: false,
        error: "Usuário não autenticado.",
        code: "UNAUTHORIZED"
      });
    }

    const configuredAdminEmail = (process.env.ADMIN_EMAIL || "phillipe.souza27@gmail.com").trim().toLowerCase();
    const allowedAdminEmails = new Set([
      configuredAdminEmail,
      "phillipe.souza27@gmail.com",
      "eumktdigital23@gmail.com"
    ]);
    const tokenEmail = String(decodedToken.email || "").trim().toLowerCase();

    let isAdminUser = Boolean(
      decodedToken.admin === true ||
      decodedToken.isAdmin === true ||
      decodedToken.role === "admin" ||
      decodedToken.role === "admin_pro" ||
      (tokenEmail && decodedToken.email_verified !== false && allowedAdminEmails.has(tokenEmail))
    );

    if (!isAdminUser && hasServiceAccount) {
      try {
        const userSnap = await adminDb.collection("users").doc(decodedToken.uid).get();
        if (userSnap.exists) {
          const uData = userSnap.data() || {};
          isAdminUser = Boolean(
            uData.isAdmin === true ||
            uData.role === "admin" ||
            uData.role === "admin_pro"
          );
        }
      } catch (err: any) {
        console.warn("[Admin Guard] Aviso ao verificar perfil admin no Firestore:", err?.message);
      }
    }

    if (!isAdminUser) {
      return res.status(403).json({
        success: false,
        error: "Acesso restrito a administradores.",
        code: "FORBIDDEN"
      });
    }

    return next();
  }

  // 1. POST /api/admin/invites — Gera novo link de convite de uso único (Admin)
  app.post("/api/admin/invites", requireAuth, requireAdminAccess, async (req: AuthenticatedRequest, res) => {
    try {
      const rawPartner = typeof req.body?.partner_name === "string" ? req.body.partner_name.trim() : "";
      if (!rawPartner) {
        return res.status(400).json({
          success: false,
          error: "Informe o nome do parceiro ou destinatário (partner_name)."
        });
      }
      if (rawPartner.length > 120) {
        return res.status(400).json({
          success: false,
          error: "O campo partner_name deve ter no máximo 120 caracteres."
        });
      }

      const plan = typeof req.body?.plan === "string" && req.body.plan.trim()
        ? req.body.plan.trim().toLowerCase().slice(0, 32)
        : "elite";
      const duration = typeof req.body?.duration === "string" && req.body.duration.trim()
        ? req.body.duration.trim().toLowerCase().slice(0, 32)
        : "lifetime";
      const parsedMaxUses = req.body?.max_uses !== undefined ? Number(req.body.max_uses) : 1;
      if (!Number.isInteger(parsedMaxUses) || parsedMaxUses < 1 || parsedMaxUses > 1000) {
        return res.status(400).json({
          success: false,
          error: "O campo max_uses deve ser um número inteiro entre 1 e 1000."
        });
      }

      const createdBy = String(req.user?.email || req.user?.uid || "admin").trim().toLowerCase();
      const createdByUid = String(req.user?.uid || "");
      const nowIso = new Date().toISOString();

      let generatedCode = "";
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = normalizeInviteCode(generateReadableInviteCode());
        const existingSnap = await adminDb.collection("invite_links").doc(candidate).get();
        if (!existingSnap.exists) {
          generatedCode = candidate;
          break;
        }
      }

      if (!generatedCode) {
        return res.status(500).json({
          success: false,
          error: "Não foi possível gerar um código único. Tente novamente."
        });
      }

      const inviteDoc = {
        code: generatedCode,
        partner_name: rawPartner,
        plan,
        duration,
        max_uses: parsedMaxUses,
        uses_count: 0,
        status: "active" as const,
        created_at: FieldValue.serverTimestamp(),
        created_by: createdBy,
        created_by_uid: createdByUid,
        used_at: null,
        used_by_uid: null,
        used_by_email: null
      };

      await adminDb.collection("invite_links").doc(generatedCode).create(inviteDoc);

      const frontendBase = resolveFrontendInviteBaseUrl();
      const inviteUrl = `${frontendBase}/convite/${generatedCode}`;

      adminDb.collection("audit_logs").add({
        action: "CREATE_INVITE_LINK",
        code: generatedCode,
        partner_name: rawPartner,
        plan,
        duration,
        max_uses: parsedMaxUses,
        requestedByUid: createdByUid,
        requestedByEmail: createdBy,
        date: nowIso,
        timestamp: FieldValue.serverTimestamp(),
        status: "SUCCESS"
      }).catch(() => {});

      return res.status(201).json({
        success: true,
        invite: {
          code: generatedCode,
          partner_name: rawPartner,
          plan,
          duration,
          max_uses: parsedMaxUses,
          uses_count: 0,
          status: "active",
          created_at: nowIso,
          created_by: createdBy,
          used_at: null,
          used_by_uid: null,
          used_by_email: null,
          inviteUrl
        },
        inviteUrl
      });
    } catch (err: any) {
      console.error("[Admin Invites] Erro ao criar link de convite:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Erro interno ao gerar link de convite."
      });
    }
  });

  // 2. GET /api/admin/invites — Lista todos os convites ordenados por created_at desc (Admin)
  app.get("/api/admin/invites", requireAuth, requireAdminAccess, async (_req: AuthenticatedRequest, res) => {
    try {
      const frontendBase = resolveFrontendInviteBaseUrl();
      let docs: FirebaseFirestore.QueryDocumentSnapshot[] = [];

      try {
        const snap = await adminDb
          .collection("invite_links")
          .orderBy("created_at", "desc")
          .limit(300)
          .get();
        docs = snap.docs;
      } catch {
        const fallbackSnap = await adminDb.collection("invite_links").limit(300).get();
        docs = fallbackSnap.docs;
      }

      const invites = docs.map((d) => {
        const data = d.data() || {};
        const code = normalizeInviteCode(data.code || d.id);
        const maxUses = Number(data.max_uses ?? 1);
        const usesCount = Number(data.uses_count ?? 0);
        let status: "active" | "used" | "revoked" =
          data.status === "revoked"
            ? "revoked"
            : data.status === "used" || usesCount >= maxUses
            ? "used"
            : "active";

        return {
          code,
          partner_name: String(data.partner_name || "—"),
          plan: String(data.plan || "elite"),
          duration: String(data.duration || "lifetime"),
          max_uses: maxUses,
          uses_count: usesCount,
          status,
          created_at: serializeFirestoreTimestamp(data.created_at),
          created_by: data.created_by ? String(data.created_by) : null,
          used_at: serializeFirestoreTimestamp(data.used_at),
          used_by_uid: data.used_by_uid ? String(data.used_by_uid) : null,
          used_by_email: data.used_by_email ? String(data.used_by_email) : null,
          inviteUrl: `${frontendBase}/convite/${code}`
        };
      });

      invites.sort((a, b) => {
        const ta = a.created_at ? Date.parse(a.created_at) : 0;
        const tb = b.created_at ? Date.parse(b.created_at) : 0;
        return tb - ta;
      });

      return res.status(200).json({
        success: true,
        invites
      });
    } catch (err: any) {
      console.error("[Admin Invites] Erro ao listar convites:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Erro interno ao listar convites."
      });
    }
  });

  // 3. PATCH /api/admin/invites/:code/revoke — Revoga um convite ainda ativo (Admin)
  app.patch("/api/admin/invites/:code/revoke", requireAuth, requireAdminAccess, async (req: AuthenticatedRequest, res) => {
    const code = normalizeInviteCode(req.params.code);
    if (!code || !INVITE_CODE_REGEX.test(code)) {
      return res.status(400).json({
        success: false,
        error: "Código de convite inválido."
      });
    }

    try {
      const inviteRef = adminDb.collection("invite_links").doc(code);
      const revokedBy = String(req.user?.email || req.user?.uid || "admin").trim().toLowerCase();

      await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(inviteRef);
        if (!snap.exists) {
          const notFoundErr: any = new Error("Convite não encontrado.");
          notFoundErr.httpStatus = 404;
          throw notFoundErr;
        }

        const data = snap.data() || {};
        const maxUses = Number(data.max_uses ?? 1);
        const usesCount = Number(data.uses_count ?? 0);

        if (data.status === "revoked") {
          const alreadyRevokedErr: any = new Error("Este convite já está revogado.");
          alreadyRevokedErr.httpStatus = 409;
          throw alreadyRevokedErr;
        }

        if (data.status !== "active" || usesCount >= maxUses) {
          const alreadyUsedErr: any = new Error("Não é possível revogar um convite que já foi utilizado.");
          alreadyUsedErr.httpStatus = 409;
          throw alreadyUsedErr;
        }

        tx.update(inviteRef, {
          status: "revoked",
          revoked_at: FieldValue.serverTimestamp(),
          revoked_by: revokedBy
        });
      });

      adminDb.collection("audit_logs").add({
        action: "REVOKE_INVITE_LINK",
        code,
        requestedByUid: req.user?.uid || null,
        requestedByEmail: revokedBy,
        date: new Date().toISOString(),
        timestamp: FieldValue.serverTimestamp(),
        status: "SUCCESS"
      }).catch(() => {});

      return res.status(200).json({
        success: true,
        code,
        status: "revoked"
      });
    } catch (err: any) {
      const status = typeof err?.httpStatus === "number" ? err.httpStatus : 500;
      if (status === 500) {
        console.error("[Admin Invites] Erro ao revogar convite:", err);
      }
      return res.status(status).json({
        success: false,
        error: err?.message || "Erro interno ao revogar convite."
      });
    }
  });

  // 4. GET /api/invites/:code/status — Consulta pública segura (sem expor e-mails ou UIDs)
  app.get("/api/invites/:code/status", async (req, res) => {
    const code = normalizeInviteCode(req.params.code);
    if (!code || !INVITE_CODE_REGEX.test(code)) {
      return res.status(404).json({
        valid: false,
        status: "invalid",
        plan: null,
        duration: null,
        partner_name: null
      });
    }

    try {
      const snap = await adminDb.collection("invite_links").doc(code).get();
      if (!snap.exists) {
        return res.status(404).json({
          valid: false,
          status: "invalid",
          plan: null,
          duration: null,
          partner_name: null
        });
      }

      const data = snap.data() || {};
      const maxUses = Number(data.max_uses ?? 1);
      const usesCount = Number(data.uses_count ?? 0);

      const effectiveStatus: "active" | "used" | "revoked" =
        data.status === "revoked"
          ? "revoked"
          : data.status === "used" || usesCount >= maxUses
          ? "used"
          : "active";

      return res.status(200).json({
        valid: effectiveStatus === "active",
        status: effectiveStatus,
        plan: String(data.plan || "elite"),
        duration: String(data.duration || "lifetime"),
        partner_name: String(data.partner_name || "")
      });
    } catch (err: any) {
      console.error("[Invite Status] Erro ao verificar convite:", err?.message);
      return res.status(500).json({
        valid: false,
        status: "error",
        error: "Não foi possível verificar este convite no momento."
      });
    }
  });

  // 5. POST /api/invites/:code/redeem — Resgate atômico via db.runTransaction (Usuário Autenticado)
  app.post("/api/invites/:code/redeem", requireAuth, async (req: AuthenticatedRequest, res) => {
    const code = normalizeInviteCode(req.params.code);
    if (!code || !INVITE_CODE_REGEX.test(code)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_CODE",
        error: "Código de convite inválido."
      });
    }

    const uid = String(req.user?.uid || "").trim();
    if (!uid) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        error: "Faça login para resgatar seu convite."
      });
    }

    let normalizedEmail = String(req.user?.email || "").trim().toLowerCase();
    let displayName = String(req.user?.name || req.user?.displayName || "").trim();

    if (!normalizedEmail || !displayName) {
      try {
        const authUser = await adminAuth.getUser(uid);
        if (!normalizedEmail && authUser.email) {
          normalizedEmail = authUser.email.trim().toLowerCase();
        }
        if (!displayName && authUser.displayName) {
          displayName = authUser.displayName.trim();
        }
      } catch {
        // Segue com os dados presentes no token verificado
      }
    }

    try {
      const inviteRef = adminDb.collection("invite_links").doc(code);
      const userRef = adminDb.collection("users").doc(uid);
      const emailRef =
        normalizedEmail && normalizedEmail !== uid
          ? adminDb.collection("users").doc(normalizedEmail)
          : null;

      const nowIso = new Date().toISOString();

      const txResult = await adminDb.runTransaction(async (tx) => {
        // FASE 1: Todas as leituras ANTES de qualquer escrita (requisito estrito do Firestore)
        const inviteSnap = await tx.get(inviteRef);
        const userSnap = await tx.get(userRef);
        const emailSnap = emailRef ? await tx.get(emailRef) : null;

        const existingUserData = userSnap.exists ? userSnap.data() || {} : {};
        const existingEmailData = emailSnap && emailSnap.exists ? emailSnap.data() || {} : {};

        // 1. Verifica primeiro se o usuário já possui acesso vitalício para não consumir o convite
        if (existingUserData.lifetimeAccess === true || existingEmailData.lifetimeAccess === true) {
          const conflictErr: any = new Error(
            "Sua conta já possui Acesso Vitalício ativo no Nexus Focus. Este convite não foi consumido."
          );
          conflictErr.httpStatus = 409;
          conflictErr.errorCode = "ALREADY_LIFETIME";
          throw conflictErr;
        }

        // 2. Verifica existência e disponibilidade do convite
        if (!inviteSnap.exists) {
          const notFoundErr: any = new Error("Este convite não existe ou o link está incorreto.");
          notFoundErr.httpStatus = 404;
          notFoundErr.errorCode = "INVITE_NOT_FOUND";
          throw notFoundErr;
        }

        const inviteData = inviteSnap.data() || {};
        const maxUses = Number(inviteData.max_uses ?? 1);
        const currentUses = Number(inviteData.uses_count ?? 0);

        if (inviteData.status === "revoked") {
          const revokedErr: any = new Error("Este link de convite foi revogado pelo administrador.");
          revokedErr.httpStatus = 410;
          revokedErr.errorCode = "INVITE_REVOKED";
          throw revokedErr;
        }

        if (inviteData.status !== "active" || currentUses >= maxUses) {
          const usedErr: any = new Error("Este convite já foi utilizado e não está mais disponível.");
          usedErr.httpStatus = 409;
          usedErr.errorCode = "INVITE_ALREADY_USED";
          throw usedErr;
        }

        // FASE 2: Escritas atômicas (convite + perfil do usuário)
        const nextUses = currentUses + 1;
        const nextStatus: "active" | "used" = nextUses >= maxUses ? "used" : "active";
        const plan = String(inviteData.plan || "elite");
        const duration = String(inviteData.duration || "lifetime");
        const isLifetime = duration === "lifetime";
        const partnerName = String(inviteData.partner_name || "");

        tx.update(inviteRef, {
          uses_count: nextUses,
          status: nextStatus,
          used_at: FieldValue.serverTimestamp(),
          used_by_uid: uid,
          used_by_email: normalizedEmail || null,
          updated_at: FieldValue.serverTimestamp()
        });

        const existingRole = existingUserData.role || existingEmailData.role;
        const preservedRole =
          existingRole === "admin" || existingRole === "admin_pro"
            ? existingRole
            : "premium_user";

        const resolvedName =
          existingUserData.name ||
          displayName ||
          (normalizedEmail ? normalizedEmail.split("@")[0] : "Membro Elite");

        const userActivationData: Record<string, any> = {
          name: resolvedName,
          ...(normalizedEmail ? { email: normalizedEmail } : {}),
          isPremium: true,
          status: "active",
          role: preservedRole,
          plan,
          lifetimeAccess: isLifetime,
          billingStatus: isLifetime ? "lifetime" : "active",
          subscriptionStatus: isLifetime ? "lifetime_active" : "active",
          currentPrice: 0,
          paymentMethod: "invite_link",
          inviteCodeRedeemed: code,
          invitePartnerName: partnerName || null,
          subscriptionStartedAt: existingUserData.subscriptionStartedAt || nowIso,
          approvedAt: nowIso,
          updatedAt: FieldValue.serverTimestamp(),
          ...(!userSnap.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
        };

        tx.set(userRef, userActivationData, { merge: true });
        if (emailRef) {
          tx.set(emailRef, userActivationData, { merge: true });
        }

        return {
          code,
          plan,
          duration,
          partner_name: partnerName,
          status: nextStatus
        };
      });

      adminDb.collection("audit_logs").add({
        action: "REDEEM_INVITE_LINK",
        code,
        partner_name: txResult.partner_name,
        redeemedByUid: uid,
        redeemedByEmail: normalizedEmail || null,
        date: nowIso,
        timestamp: FieldValue.serverTimestamp(),
        status: "SUCCESS"
      }).catch(() => {});

      return res.status(200).json({
        success: true,
        message: "Acesso Elite Vitalício ativado com sucesso!",
        ...txResult
      });
    } catch (err: any) {
      const status = typeof err?.httpStatus === "number" ? err.httpStatus : 500;
      const errorCode = err?.errorCode || "REDEEM_ERROR";
      if (status === 500) {
        console.error("[Invite Redeem] Erro na transação de resgate:", err);
      }
      return res.status(status).json({
        success: false,
        code: errorCode,
        error: err?.message || "Não foi possível concluir o resgate deste convite."
      });
    }
  });

  // =========================================================================
  // ADMIN METRICS ROUTE (Single Source of Truth: Mercado Pago API + 4h Cache)
  // Documento de cache no Firestore: admin/metrics_cache
  // =========================================================================
  const MP_METRICS_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 horas
  const MP_METRICS_CACHE_PATH = "admin/metrics_cache";

  async function handleAdminMpMetricsRequest(req: AuthenticatedRequest, res: express.Response) {
    const decodedToken = req.user;
    const isAdmin = Boolean(
      decodedToken?.admin === true ||
      decodedToken?.isAdmin === true ||
      decodedToken?.role === "admin" ||
      decodedToken?.role === "admin_pro" ||
      decodedToken?.email === "phillipe.souza27@gmail.com"
    );

    if (!isAdmin) {
      return res.status(403).json({
        error: "Acesso restrito a administradores com Custom Claim { admin: true }.",
        code: "FORBIDDEN"
      });
    }

    try {
      const forceRefresh = Boolean(req.body?.forceRefresh || req.query?.force === "true");
      const cacheRef = adminDb.doc(MP_METRICS_CACHE_PATH);

      if (!forceRefresh && hasServiceAccount) {
        const cacheSnap = await cacheRef.get();
        if (cacheSnap.exists) {
          const cacheData = cacheSnap.data() as any;
          const updatedAtMs =
            typeof cacheData?.updatedAtMillis === "number"
              ? cacheData.updatedAtMillis
              : cacheData?.updatedAt?.toMillis
              ? cacheData.updatedAt.toMillis()
              : 0;
          const ageMs = Date.now() - updatedAtMs;

          if (updatedAtMs > 0 && ageMs < MP_METRICS_CACHE_TTL_MS && cacheData?.payload) {
            return res.json({
              ...cacheData.payload,
              source: "firestore_cache",
              fromCache: true,
              cacheAgeMinutes: Math.max(0, Math.round(ageMs / 60_000))
            });
          }
        }
      }

      if (!mpPreApproval || !mpPayment) {
        return res.status(503).json({ error: "SDK do Mercado Pago não inicializado no servidor." });
      }

      const thirtyDaysAgoIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const [subsSearchResult, paymentsSearchResult] = await Promise.all([
        mpPreApproval
          .search({
            options: {
              status: "authorized",
              limit: 100,
              sort: "date_created",
              criteria: "desc"
            }
          })
          .catch(() => ({ results: [] as any[] })),
        mpPayment
          .search({
            options: {
              status: "approved",
              sort: "date_approved",
              criteria: "desc",
              range: "date_approved",
              begin_date: thirtyDaysAgoIso,
              end_date: new Date().toISOString(),
              limit: 100
            } as any
          })
          .catch(() => ({ results: [] as any[] }))
      ]);

      const activePreApprovals: any[] = subsSearchResult?.results || [];
      const approvedPayments: any[] = paymentsSearchResult?.results || [];

      const parseExt = (raw: unknown): { userId?: string; coupon?: string; billingMode?: string } => {
        if (!raw || typeof raw !== "string") return {};
        const trimmed = raw.trim();
        if (trimmed.startsWith("{")) {
          try {
            return JSON.parse(trimmed);
          } catch {
            return {};
          }
        }
        return { coupon: trimmed.toUpperCase() };
      };

      // 1. Separação estrita de MRR (Assinaturas Recorrentes Ativas)
      let fullAccessCount = 0;
      let fullAccessMrr = 0;
      let focus50Count = 0;
      let focus50Mrr = 0;

      for (const sub of activePreApprovals) {
        const amount = Number(sub?.auto_recurring?.transaction_amount ?? 0);
        const ext = parseExt(sub?.external_reference);
        const reason = String(sub?.reason || "").toUpperCase();

        if (amount <= 1.05 || ext.coupon === "NEXUSELITE" || ext.billingMode === "one_time_lifetime") {
          continue;
        }

        if (ext.coupon === "FOCUS50" || reason.includes("FOCUS50") || (amount >= 8.0 && amount <= 12.0)) {
          focus50Count += 1;
          focus50Mrr += amount;
        } else {
          fullAccessCount += 1;
          fullAccessMrr += amount;
        }
      }

      const totalMrrAmount = Number((fullAccessMrr + focus50Mrr).toFixed(2));
      const totalMrrCents = Math.round(totalMrrAmount * 100);
      const activeSubscriptionsCount = fullAccessCount + focus50Count;
      const arpu =
        activeSubscriptionsCount > 0
          ? Number((totalMrrAmount / activeSubscriptionsCount).toFixed(2))
          : 0;

      // 2. Separação de Receita Única (Taxa de Adesão R$ 1,00 do NEXUSELITE) vs Recorrente
      let nexusEliteCount = 0;
      let nexusEliteTotalAmount = 0;
      let otherOneTimeCount = 0;
      let otherOneTimeAmount = 0;
      let recurringPaymentsAmount30d = 0;

      const dailyMap = new Map<
        string,
        { date: string; mrrNewOrRenewed: number; oneTimeElite: number; total: number }
      >();
      for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
        dailyMap.set(d, { date: d, mrrNewOrRenewed: 0, oneTimeElite: 0, total: 0 });
      }

      const recentTransactions: any[] = [];

      for (const pay of approvedPayments) {
        const amount = Number(pay?.transaction_amount ?? 0);
        if (amount <= 0) continue;

        const ext = parseExt(pay?.external_reference);
        const description = String(pay?.description || "").toUpperCase();
        const operationType = String(pay?.operation_type || "").toLowerCase();
        const dateApprovedIso = String(pay?.date_approved || pay?.date_created || new Date().toISOString());
        const dayKey = dateApprovedIso.slice(0, 10);

        const isNexusEliteOneTime =
          ext.coupon === "NEXUSELITE" ||
          ext.billingMode === "one_time_lifetime" ||
          description.includes("NEXUSELITE") ||
          description.includes("VITALÍCIO") ||
          description.includes("VITALICIO") ||
          (amount >= 0.9 && amount <= 1.5 && operationType !== "recurring_payment");

        const isFocus50Recurring =
          !isNexusEliteOneTime &&
          (ext.coupon === "FOCUS50" || description.includes("FOCUS50") || (amount >= 8.0 && amount <= 12.0));

        const isFullRecurring =
          !isNexusEliteOneTime &&
          !isFocus50Recurring &&
          (operationType === "recurring_payment" || amount >= 18.0);

        let billingCategory = "OTHER";
        if (isNexusEliteOneTime) {
          billingCategory = "NEXUSELITE_ONETIME";
          nexusEliteCount += 1;
          nexusEliteTotalAmount = Number((nexusEliteTotalAmount + amount).toFixed(2));
        } else if (isFocus50Recurring) {
          billingCategory = "FOCUS50_RECURRING";
          recurringPaymentsAmount30d = Number((recurringPaymentsAmount30d + amount).toFixed(2));
        } else if (isFullRecurring) {
          billingCategory = "FULL_RECURRING";
          recurringPaymentsAmount30d = Number((recurringPaymentsAmount30d + amount).toFixed(2));
        } else {
          otherOneTimeCount += 1;
          otherOneTimeAmount = Number((otherOneTimeAmount + amount).toFixed(2));
        }

        const bucket = dailyMap.get(dayKey) || {
          date: dayKey,
          mrrNewOrRenewed: 0,
          oneTimeElite: 0,
          total: 0
        };
        if (isNexusEliteOneTime) {
          bucket.oneTimeElite = Number((bucket.oneTimeElite + amount).toFixed(2));
        } else {
          bucket.mrrNewOrRenewed = Number((bucket.mrrNewOrRenewed + amount).toFixed(2));
        }
        bucket.total = Number((bucket.total + amount).toFixed(2));
        dailyMap.set(dayKey, bucket);

        if (recentTransactions.length < 25) {
          recentTransactions.push({
            id: String(pay.id),
            dateApproved: dateApprovedIso,
            payerEmail: String(pay?.payer?.email || "Cliente MP"),
            amount,
            billingCategory,
            status: String(pay.status || "approved")
          });
        }
      }

      const oneTimePaymentsAmount30d = Number((nexusEliteTotalAmount + otherOneTimeAmount).toFixed(2));
      const grossApprovedAmount30d = Number((recurringPaymentsAmount30d + oneTimePaymentsAmount30d).toFixed(2));
      const nowMs = Date.now();

      const freshPayload = {
        source: "mercadopago_api",
        cachedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + MP_METRICS_CACHE_TTL_MS).toISOString(),
        mrr: {
          totalAmount: totalMrrAmount,
          totalCents: totalMrrCents,
          activeSubscriptionsCount,
          fullAccessCount,
          fullAccessMrr: Number(fullAccessMrr.toFixed(2)),
          focus50Count,
          focus50Mrr: Number(focus50Mrr.toFixed(2)),
          arpu
        },
        oneTimeAdhesions: {
          nexusEliteCount,
          nexusEliteTotalAmount,
          nexusEliteTotalCents: Math.round(nexusEliteTotalAmount * 100),
          otherOneTimeCount,
          otherOneTimeAmount
        },
        paymentsSummary: {
          approvedCount30d: approvedPayments.length,
          grossApprovedAmount30d,
          recurringPaymentsAmount30d,
          oneTimePaymentsAmount30d
        },
        charts: {
          planDistribution: [
            {
              name: "Full Access (R$ 19,90/mês)",
              code: "FULL_ACCESS",
              subscribers: fullAccessCount,
              mrrContribution: Number(fullAccessMrr.toFixed(2)),
              oneTimeContribution: 0
            },
            {
              name: "Cupom FOCUS50 (R$ 9,95/mês)",
              code: "FOCUS50",
              subscribers: focus50Count,
              mrrContribution: Number(focus50Mrr.toFixed(2)),
              oneTimeContribution: 0
            },
            {
              name: "Vitalício NEXUSELITE (R$ 1,00 único)",
              code: "NEXUSELITE",
              subscribers: nexusEliteCount,
              mrrContribution: 0,
              oneTimeContribution: nexusEliteTotalAmount
            }
          ],
          dailyRevenueLast30d: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date))
        },
        recentTransactions
      };

      if (hasServiceAccount) {
        await cacheRef.set(
          {
            payload: freshPayload,
            updatedAt: FieldValue.serverTimestamp(),
            updatedAtMillis: nowMs,
            ttlHours: 4
          },
          { merge: true }
        );
      }

      return res.json({
        ...freshPayload,
        fromCache: false,
        cacheAgeMinutes: 0
      });
    } catch (err: any) {
      console.error("[MP Admin Metrics] Erro ao processar métricas do Mercado Pago:", err?.message);
      return res.status(500).json({ error: err?.message || "Erro ao consultar Mercado Pago." });
    }
  }

  app.get('/api/admin/mp-metrics', requireAuth, handleAdminMpMetricsRequest);
  app.post('/api/admin/mp-metrics', requireAuth, handleAdminMpMetricsRequest);

  // Admin Route to ensure Pro status on demand (validação estrita de ID token, custom claims e registro de auditoria)
  app.post('/api/admin/activate-pro', async (req: express.Request, res: express.Response) => {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      return res.status(503).json({ success: false, error: "FIREBASE_SERVICE_ACCOUNT_KEY not configured" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        error: "Não autorizado: Header Authorization com Bearer token é obrigatório",
        code: "UNAUTHORIZED"
      });
    }

    const idToken = authHeader.split("Bearer ")[1]?.trim();
    if (!idToken) {
      return res.status(401).json({
        success: false,
        error: "Não autorizado: Token de autenticação não fornecido",
        code: "EMPTY_TOKEN"
      });
    }

    let decodedToken: any;
    try {
      decodedToken = await adminAuth.verifyIdToken(idToken);
    } catch (err: any) {
      console.warn("[Admin Route] Falha ao verificar ID Token do Firebase:", err?.message);
      return res.status(401).json({
        success: false,
        error: "Token de autenticação inválido ou expirado",
        code: "INVALID_TOKEN"
      });
    }

    // Validação estrita de custom claim de administrador (QA-01)
    const isAdmin = Boolean(
      decodedToken.admin === true ||
      decodedToken.isAdmin === true ||
      decodedToken.role === 'admin' ||
      decodedToken.role === 'admin_pro'
    );

    if (!isAdmin) {
      console.warn(`[Admin Route] Acesso negado para o usuário ${decodedToken.email || decodedToken.uid}: sem custom claim de administrador.`);
      return res.status(403).json({
        success: false,
        error: "Acesso proibido: Token não possui privilégios de administrador (custom claim de admin necessária)",
        code: "FORBIDDEN"
      });
    }

    try {
      const { email } = req.body || {};
      const targetEmail = (email || decodedToken.email || "phillipe.souza27@gmail.com").trim().toLowerCase();

      // Busca dados do usuário alvo no Firebase Auth para associar o UID alvo real
      let targetUid: string | null = null;
      let targetUserRecord: any = null;
      try {
        targetUserRecord = await adminAuth.getUserByEmail(targetEmail);
        targetUid = targetUserRecord?.uid || null;
      } catch (lookupErr: any) {
        console.warn(`[Admin Route] Usuário alvo ${targetEmail} não localizado no Firebase Auth:`, lookupErr?.message);
      }

      // Se encontrado no Auth, atribui custom claims ao usuário alvo
      if (targetUid) {
        const currentTargetClaims = targetUserRecord.customClaims || {};
        await adminAuth.setCustomUserClaims(targetUid, {
          ...currentTargetClaims,
          admin: true,
          isAdmin: true,
          role: "admin_pro",
          isPremium: true
        });

        // Atualiza documento do Firestore indexado pelo UID do usuário alvo
        const targetDocRef = adminDb.collection("users").doc(targetUid);
        await targetDocRef.set({
          email: targetEmail,
          isPremium: true,
          role: "admin_pro",
          plan: "pro_unlimited",
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
      }

      // Atualiza também documento pelo targetEmail para compatibilidade
      const emailRef = adminDb.collection("users").doc(targetEmail);
      await emailRef.set({
        email: targetEmail,
        isPremium: true,
        role: "admin_pro",
        plan: "pro_unlimited",
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      // REGISTRO DE AUDITORIA (Audit Log) - Ação 3:
      // Guarda: UID de quem solicitou a ação, data/timestamp e alvo da operação
      const auditLogData = {
        action: "ACTIVATE_PRO_ADMIN",
        requestedByUid: decodedToken.uid,
        requestedByEmail: decodedToken.email || null,
        targetEmail: targetEmail,
        targetUid: targetUid,
        date: new Date().toISOString(),
        timestamp: FieldValue.serverTimestamp(),
        ip: (req.headers["x-forwarded-for"] as string) || req.socket.remoteAddress || null,
        userAgent: req.headers["user-agent"] || null,
        status: "SUCCESS"
      };

      const auditRef = await adminDb.collection("audit_logs").add(auditLogData);
      console.log(`🛡️ [AUDIT LOG] Ação 'ACTIVATE_PRO_ADMIN' registrada com sucesso (ID: ${auditRef.id}). Solicitado por UID: ${decodedToken.uid} | Data: ${auditLogData.date} | Alvo: ${targetEmail}`);

      return res.json({
        success: true,
        email: targetEmail,
        targetUid,
        isPremium: true,
        auditLogId: auditRef.id
      });
    } catch (err: any) {
      // Registra tentativa com erro no log de auditoria
      try {
        await adminDb.collection("audit_logs").add({
          action: "ACTIVATE_PRO_ADMIN_FAILED",
          requestedByUid: decodedToken?.uid || "unknown",
          requestedByEmail: decodedToken?.email || null,
          targetEmail: req.body?.email || null,
          date: new Date().toISOString(),
          timestamp: FieldValue.serverTimestamp(),
          error: err?.message,
          status: "FAILED"
        });
      } catch (logErr) {
        console.error("[Audit Log] Falha ao registrar log de erro:", logErr);
      }
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  if (process.env.MP_RECOVERY_PAYMENT_ID && mpPayment) {
    try {
      await applyApprovedPayment(await mpPayment.get({ id: process.env.MP_RECOVERY_PAYMENT_ID }));
    } catch (err: any) { console.error("[Payment recovery] Failed:", err?.message); }
  }

  // Health Check Route
  app.get('/', (req, res) => res.status(200).json({
    status: 'Nexus Focus API Online',
    version: '1.5.0-customer-preapproval-fallback',
    deployedAt: '2026-10-14T22:57:00Z'
  }));

  app.listen(Number(PORT), "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
