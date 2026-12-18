import { useState, useEffect, useCallback } from 'react';
import {
  collection,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  limit,
  Timestamp,
} from 'firebase/firestore';
import { db } from '../lib/firebase';

export interface AdminUserDoc {
  id?: string;
  email?: string | null;
  isPremium?: boolean;
  status?: string | null;
  billingStatus?: string | null;
  subscriptionStatus?: string | null;
  lifetimeAccess?: boolean;
  paymentMethod?: string | null;
  currentPrice?: number | string | null;
  monthlyCents?: number | null;
  couponApplied?: string | null;
  coupon?: string | null;
  plan?: string | null;
  role?: string | null;
  isAdmin?: boolean;
  inviteCodeRedeemed?: string | null;
  invitePartnerName?: string | null;
}

export interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  registeredAt: string; // YYYY-MM-DD
  lastActiveAt: string | null; // YYYY-MM-DD
  subscriptionStartedAt: string | null;
  subscriptionEndedAt: string | null;
  paidThrough: string | null;
  nextRenewalAt: string | null;
  billingStatus: 'active' | 'overdue' | 'canceled' | 'none' | 'lifetime';
  subscriptionStatus: string | null;
  status: string;
  isPremium: boolean;
  paymentMethod: string | null;
  currentPrice: number | null; // Preserva 0 explícito; null apenas quando ausente no documento
  couponApplied: 'NEXUSELITE' | 'FOCUS50' | string | null;
  lifetimeAccess: boolean;
  isInviteLink: boolean;
  isComplimentaryOrLifetime: boolean;
  isPayingRecurring: boolean;
  inviteCodeRedeemed: string | null;
  invitePartnerName: string | null;
  monthlyCents: number; // 0 para vitalícios/convites/cortesia, 995 para FOCUS50 em ciclo promocional, 1990 padrão
  discountUntil: string | null;
  plan: string;
  role: string;
}

export interface AdminPaymentRecord {
  id: string;
  userId: string;
  payerEmail: string;
  amountCents: number;
  paidAt: string; // YYYY-MM-DD
  status: 'paid' | 'pending' | 'overdue';
  coupon: string | null;
  type: 'one_time' | 'subscription';
}

export interface AdminMetrics {
  loading: boolean;
  error: string | null;
  users: AdminUserRecord[];
  payments: AdminPaymentRecord[];
  totalUsers: number;
  activeUsersInWindow: (days: number) => number;
  subscriptions: {
    totalActive: number; // Todos com acesso ativo (pagantes recorrentes + vitalícios/convites)
    payingRecurringCount: number; // Somente pagantes recorrentes reais (isPayingRecurring)
    complimentaryOrLifetimeCount: number; // Todos vitalícios / convites / cortesia / admin
    inviteLinkCount: number; // Somente contas resgatadas via link de convite (paymentMethod === 'invite_link')
    nexusElitePaidCount: number; // Somente vitalícios pagos NEXUSELITE (taxa única R$ 1,00, fora convites/admin)
    otherComplimentaryCount: number; // Admins e demais cortesias/vitalícios não oriundos de checkout pago
    nexusEliteCount: number; // Alias mantido para vitalícios pagos NEXUSELITE (sem inflar com invite_link)
    focus50Count: number; // 50% OFF (R$ 9,95/mês nos 3 primeiros ciclos)
    fullPriceCount: number; // Plano cheio (R$ 19,90/mês)
    overdueCount: number; // Somente recorrentes em atraso
    canceledRecurringCount: number; // Somente recorrentes cancelados
  };
  commercial: {
    eligibleUsersCount: number; // Base elegível para checkout (exclui isComplimentaryOrLifetime)
    payingRecurringCount: number; // Pagantes recorrentes ativos (numerador da conversão)
    conversionRate: number; // payingRecurringCount / eligibleUsersCount (0..1)
    canceledRecurringCount: number; // Cancelados recorrentes (numerador do churn)
    recurringChurnBaseCount: number; // payingRecurringCount + canceledRecurringCount
    churnRate: number; // canceledRecurringCount / recurringChurnBaseCount (0..1)
  };
  revenue: {
    mrrCents: number; // MRR recorrente real em centavos (somente isPayingRecurring)
    mrrFormatted: string; // Ex: "R$ 29,85"
    receivedMonthCents: number; // Pagamentos confirmados no mês atual
    receivedTotalCents: number; // Total histórico recebido
    focus50MrrCents: number;
    fullPriceMrrCents: number;
    nexusEliteOneTimeCents: number; // Apenas adesões pagas NEXUSELITE (nunca soma invite_link ou admin)
    arpuCents: number; // MRR ÷ payingRecurringCount
    discountSavingsCents: number;
  };
  refresh: () => Promise<void>;
}

const BASE_PLAN_CENTS = 1990; // R$ 19,90
const FOCUS50_PROMO_CENTS = 995; // R$ 9,95
const NEXUSELITE_ONETIME_CENTS = 100; // R$ 1,00

const ADMIN_MASTER_EMAILS = new Set([
  'phillipe.souza27@gmail.com',
  'eumktdigital23@gmail.com',
]);

function parseExplicitPrice(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isAdminAccount(user: AdminUserDoc): boolean {
  const email = String(user.email ?? '').trim().toLowerCase();
  const role = String(user.role ?? '').trim().toLowerCase();
  return (
    role === 'admin' ||
    role === 'admin_pro' ||
    user.isAdmin === true ||
    (email !== '' && ADMIN_MASTER_EMAILS.has(email))
  );
}

export function isInviteLinkUser(user: AdminUserDoc): boolean {
  const paymentMethod = String(user.paymentMethod ?? '').trim().toLowerCase();
  return (
    paymentMethod === 'invite_link' ||
    Boolean(user.inviteCodeRedeemed && String(user.inviteCodeRedeemed).trim() !== '')
  );
}

/**
 * Predicado único que identifica contas vitalícias, de convite (`invite_link`),
 * administrativas ou cortesia (`currentPrice <= 0` com acesso ativo).
 * Nunca devem entrar em MRR, ARPU, conversão comercial de checkout, churn recorrente
 * ou reconciliação de assinaturas do Mercado Pago.
 */
export function isComplimentaryOrLifetime(user: AdminUserDoc): boolean {
  const billingStatus = String(user.billingStatus ?? '').trim().toLowerCase();
  const subscriptionStatus = String(user.subscriptionStatus ?? '').trim().toLowerCase();
  const status = String(user.status ?? '').trim().toLowerCase();
  const coupon = String(user.couponApplied ?? user.coupon ?? '').trim().toUpperCase();
  const plan = String(user.plan ?? '').trim().toLowerCase();
  const explicitPrice = parseExplicitPrice(user.currentPrice);

  const hasZeroOrNegativeActivePrice =
    explicitPrice !== null &&
    explicitPrice <= 0 &&
    (user.isPremium === true ||
      status === 'active' ||
      billingStatus === 'active' ||
      subscriptionStatus === 'active' ||
      subscriptionStatus === 'authorized');

  return (
    user.lifetimeAccess === true ||
    isInviteLinkUser(user) ||
    billingStatus === 'lifetime' ||
    subscriptionStatus === 'lifetime_active' ||
    coupon === 'NEXUSELITE' ||
    plan === 'lifetime' ||
    plan === 'pro_unlimited' ||
    isAdminAccount(user) ||
    hasZeroOrNegativeActivePrice
  );
}

/**
 * Predicado único para assinantes pagantes recorrentes reais.
 * Usa `??` (nunca `||` sobre 0) e exige exclusão prévia de `isComplimentaryOrLifetime`.
 */
export function isPayingRecurring(user: AdminUserDoc): boolean {
  if (isComplimentaryOrLifetime(user)) return false;

  const billingStatus = String(user.billingStatus ?? '').trim().toLowerCase();
  const status = String(user.status ?? '').trim().toLowerCase();
  const subscriptionStatus = String(user.subscriptionStatus ?? '').trim().toLowerCase();

  const isCanceledOrOverdue =
    billingStatus === 'canceled' ||
    billingStatus === 'overdue' ||
    status === 'canceled' ||
    status === 'cancelled' ||
    status === 'overdue' ||
    subscriptionStatus === 'canceled' ||
    subscriptionStatus === 'cancelled' ||
    subscriptionStatus === 'overdue';

  if (isCanceledOrOverdue) return false;

  const isActive =
    billingStatus === 'active' ||
    (user.isPremium === true &&
      (status === 'active' ||
        subscriptionStatus === 'active' ||
        subscriptionStatus === 'authorized'));

  if (!isActive) return false;

  const explicitPrice = parseExplicitPrice(user.currentPrice);
  if (explicitPrice !== null && explicitPrice <= 0) return false;

  if (user.monthlyCents !== undefined && user.monthlyCents !== null) {
    return Number(user.monthlyCents) > 0;
  }

  return Number(explicitPrice ?? 0) > 0;
}

function stripUndefinedFields(data: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      clean[key] = value;
    }
  }
  return clean;
}

function mergeMirroredUserData(
  primaryData: Record<string, any>,
  secondaryData: Record<string, any>
): Record<string, any> {
  const cleanSecondary = stripUndefinedFields(secondaryData);
  const cleanPrimary = stripUndefinedFields(primaryData);
  const merged: Record<string, any> = { ...cleanSecondary, ...cleanPrimary };

  // Preserva sinais de acesso vitalício/convite caso existam em qualquer um dos espelhos
  if (cleanPrimary.lifetimeAccess === true || cleanSecondary.lifetimeAccess === true) {
    merged.lifetimeAccess = true;
  }
  if (
    String(cleanPrimary.paymentMethod ?? '').trim().toLowerCase() === 'invite_link' ||
    String(cleanSecondary.paymentMethod ?? '').trim().toLowerCase() === 'invite_link'
  ) {
    merged.paymentMethod = 'invite_link';
  }
  if (
    String(cleanPrimary.billingStatus ?? '').trim().toLowerCase() === 'lifetime' ||
    String(cleanSecondary.billingStatus ?? '').trim().toLowerCase() === 'lifetime'
  ) {
    merged.billingStatus = 'lifetime';
  }
  if (
    String(cleanPrimary.subscriptionStatus ?? '').trim().toLowerCase() === 'lifetime_active' ||
    String(cleanSecondary.subscriptionStatus ?? '').trim().toLowerCase() === 'lifetime_active'
  ) {
    merged.subscriptionStatus = 'lifetime_active';
  }

  const primaryPrice = parseExplicitPrice(cleanPrimary.currentPrice);
  const secondaryPrice = parseExplicitPrice(cleanSecondary.currentPrice);
  if (primaryPrice !== null) {
    merged.currentPrice = primaryPrice;
  } else if (secondaryPrice !== null) {
    merged.currentPrice = secondaryPrice;
  }

  if (merged.lifetimeAccess === true || merged.paymentMethod === 'invite_link') {
    if (primaryPrice === 0 || secondaryPrice === 0) {
      merged.currentPrice = 0;
    }
  }

  return merged;
}

/**
 * Deduplica documentos da coleção `users` eliminando duplicidade causada pelo
 * espelhamento `users/{uid}` + `users/{email}`. Sempre prioriza o documento por UID
 * e mescla os metadados de ambos sem perder `currentPrice: 0` ou flags de convite.
 */
export function dedupeUserDocs(
  usersDocs: Array<{ id: string; data: Record<string, any> }>
): Array<{ id: string; data: Record<string, any> }> {
  const uidDocsById = new Map<string, { id: string; data: Record<string, any> }>();
  const uidByEmail = new Map<string, string>();
  const emailMirrorDocs: Array<{ id: string; data: Record<string, any> }> = [];

  for (const docItem of usersDocs) {
    if (docItem.id.includes('@')) {
      emailMirrorDocs.push(docItem);
      continue;
    }

    const emailRaw = String(docItem.data.email ?? '').trim().toLowerCase();
    const existingUidForEmail = emailRaw ? uidByEmail.get(emailRaw) : undefined;

    if (existingUidForEmail && uidDocsById.has(existingUidForEmail)) {
      const existing = uidDocsById.get(existingUidForEmail)!;
      uidDocsById.set(existingUidForEmail, {
        id: existing.id,
        data: mergeMirroredUserData(existing.data, docItem.data),
      });
    } else {
      uidDocsById.set(docItem.id, { id: docItem.id, data: stripUndefinedFields(docItem.data) });
      if (emailRaw) {
        uidByEmail.set(emailRaw, docItem.id);
      }
    }
  }

  const standaloneEmailDocs = new Map<string, { id: string; data: Record<string, any> }>();

  for (const mirrorDoc of emailMirrorDocs) {
    const emailKey = String(mirrorDoc.data.email ?? mirrorDoc.id).trim().toLowerCase();
    const linkedUid = String(mirrorDoc.data.uid ?? mirrorDoc.data.userId ?? '').trim();

    const targetUid =
      (linkedUid && uidDocsById.has(linkedUid) ? linkedUid : undefined) ||
      (emailKey ? uidByEmail.get(emailKey) : undefined);

    if (targetUid) {
      const existingUidDoc = uidDocsById.get(targetUid)!;
      const mergedData = mergeMirroredUserData(existingUidDoc.data, mirrorDoc.data);
      if (!mergedData.email && emailKey) {
        mergedData.email = emailKey;
      }
      uidDocsById.set(targetUid, { id: targetUid, data: mergedData });
      if (emailKey) {
        uidByEmail.set(emailKey, targetUid);
      }
    } else if (emailKey) {
      const existingEmailDoc = standaloneEmailDocs.get(emailKey);
      if (!existingEmailDoc) {
        standaloneEmailDocs.set(emailKey, {
          id: mirrorDoc.id,
          data: { ...stripUndefinedFields(mirrorDoc.data), email: emailKey },
        });
      } else {
        standaloneEmailDocs.set(emailKey, {
          id: existingEmailDoc.id,
          data: mergeMirroredUserData(existingEmailDoc.data, mirrorDoc.data),
        });
      }
    }
  }

  return [...Array.from(uidDocsById.values()), ...Array.from(standaloneEmailDocs.values())];
}

function toIsoDate(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Timestamp) {
    return val.toDate().toISOString().slice(0, 10);
  }
  if (typeof val === 'object' && val !== null && 'seconds' in val) {
    const sec = (val as { seconds: number }).seconds;
    return new Date(sec * 1000).toISOString().slice(0, 10);
  }
  if (typeof val === 'number') {
    return new Date(val).toISOString().slice(0, 10);
  }
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString().slice(0, 10);
    }
  }
  return null;
}

function addDaysIso(isoDate: string, days: number): string {
  const ms = Date.parse(isoDate + 'T12:00:00Z');
  if (Number.isNaN(ms)) return new Date().toISOString().slice(0, 10);
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

export function normalizeAdminUsers(
  usersDocs: Array<{ id: string; data: Record<string, any> }>,
  subsDocs: Array<{ id: string; data: Record<string, any> }>,
  todayIso: string = new Date().toISOString().slice(0, 10)
): AdminUserRecord[] {
  // Indexa assinaturas da coleção 'subscriptions' por userId e por payerEmail
  const subByUser = new Map<string, Record<string, any>>();
  const subByEmail = new Map<string, Record<string, any>>();

  for (const s of subsDocs) {
    const d = s.data;
    if (d.userId) subByUser.set(String(d.userId), { id: s.id, ...d });
    if (d.payerEmail) subByEmail.set(String(d.payerEmail).toLowerCase(), { id: s.id, ...d });
  }

  // Deduplica documentos de 'users' (elimina duplicidade do espelho users/{uid} + users/{email})
  const finalUserDocs = dedupeUserDocs(usersDocs);

  return finalUserDocs.map(({ id, data }) => {
    const email = String(data.email ?? (id.includes('@') ? id : '')).trim().toLowerCase();
    const linkedSub = subByUser.get(id) || (email ? subByEmail.get(email) : undefined);

    const rawName =
      data.displayName ||
      data.name ||
      (email ? email.split('@')[0].replace(/[._-]/g, ' ') : `Usuário ${id.slice(0, 6)}`);
    const formattedName = String(rawName)
      .split(' ')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');

    const registeredAt =
      toIsoDate(data.createdAt) ||
      toIsoDate(data.registeredAt) ||
      toIsoDate(data.updatedAt) ||
      todayIso;

    const lastActiveAt =
      toIsoDate(data.lastActiveAt) ||
      toIsoDate(data.lastLoginAt) ||
      toIsoDate(data.lastWaInteraction) ||
      toIsoDate(data.updatedAt) ||
      registeredAt;

    const rawCoupon = String(
      data.couponApplied ??
        data.coupon ??
        linkedSub?.coupon ??
        linkedSub?.couponCode ??
        ''
    )
      .trim()
      .toUpperCase();

    const paymentMethod = data.paymentMethod
      ? String(data.paymentMethod).trim().toLowerCase()
      : null;

    const inviteCodeRedeemed = data.inviteCodeRedeemed
      ? String(data.inviteCodeRedeemed).trim()
      : null;
    const invitePartnerName = data.invitePartnerName
      ? String(data.invitePartnerName).trim()
      : null;

    const explicitPrice = parseExplicitPrice(data.currentPrice);
    const rawStatus = String(data.status ?? '').trim().toLowerCase();
    const rawBillingStatus = String(data.billingStatus ?? '').trim().toLowerCase();
    const rawSubscriptionStatus = data.subscriptionStatus
      ? String(data.subscriptionStatus).trim().toLowerCase()
      : linkedSub?.status
      ? String(linkedSub.status).trim().toLowerCase()
      : null;

    const docForClassification: AdminUserDoc = {
      id,
      email,
      isPremium: Boolean(data.isPremium),
      status: rawStatus || null,
      billingStatus: rawBillingStatus || null,
      subscriptionStatus: rawSubscriptionStatus,
      lifetimeAccess: data.lifetimeAccess === true,
      paymentMethod,
      currentPrice: explicitPrice,
      couponApplied: rawCoupon || null,
      plan: data.plan ? String(data.plan) : null,
      role: data.role ? String(data.role) : null,
      isAdmin: data.isAdmin === true,
      inviteCodeRedeemed,
      invitePartnerName,
    };

    const isAdminMaster = isAdminAccount(docForClassification);
    const inviteLink = isInviteLinkUser(docForClassification);
    const complimentary = isComplimentaryOrLifetime(docForClassification);

    const lifetimeAccess =
      data.lifetimeAccess === true ||
      rawBillingStatus === 'lifetime' ||
      rawSubscriptionStatus === 'lifetime_active' ||
      rawCoupon === 'NEXUSELITE' ||
      String(data.plan ?? '').trim().toLowerCase() === 'lifetime' ||
      String(data.plan ?? '').trim().toLowerCase() === 'pro_unlimited' ||
      isAdminMaster;

    const isOverdueSub =
      !complimentary &&
      (rawStatus === 'overdue' ||
        rawBillingStatus === 'overdue' ||
        rawSubscriptionStatus === 'overdue');

    const isCanceledSub =
      !complimentary &&
      (rawStatus === 'canceled' ||
        rawStatus === 'cancelled' ||
        rawBillingStatus === 'canceled' ||
        rawBillingStatus === 'cancelled' ||
        rawSubscriptionStatus === 'canceled' ||
        rawSubscriptionStatus === 'cancelled');

    const isActiveSub =
      complimentary ||
      (!isCanceledSub &&
        !isOverdueSub &&
        (Boolean(data.isPremium) ||
          rawStatus === 'active' ||
          rawBillingStatus === 'active' ||
          rawSubscriptionStatus === 'authorized' ||
          rawSubscriptionStatus === 'active'));

    // Mantém couponApplied fiel; não mascara contas de convite ou admin como NEXUSELITE pago
    const couponApplied = rawCoupon
      ? rawCoupon
      : lifetimeAccess && !inviteLink && !isAdminMaster
      ? 'NEXUSELITE'
      : null;

    const subStartedAt =
      toIsoDate(data.subscriptionStartedAt) ||
      toIsoDate(data.upgradedAt) ||
      toIsoDate(linkedSub?.createdAt) ||
      (isActiveSub ? registeredAt : null);

    const discountUntil =
      !complimentary && couponApplied === 'FOCUS50' && subStartedAt
        ? toIsoDate(linkedSub?.promoEndsAt) || addDaysIso(subStartedAt, 90)
        : null;

    const isFocus50InPromo =
      !complimentary &&
      couponApplied === 'FOCUS50' &&
      (!discountUntil || discountUntil >= todayIso) &&
      Number(linkedSub?.cyclesCompleted ?? 0) < 3;

    // Cálculo de monthlyCents: barra contas vitalícias/cortesia/convite ANTES de qualquer soma
    // e NUNCA aplica fallback `||` sobre currentPrice === 0
    let monthlyCents = 0;
    if (isActiveSub && !complimentary) {
      if (explicitPrice !== null) {
        monthlyCents = explicitPrice > 0 ? Math.round(explicitPrice * 100) : 0;
      } else if (isFocus50InPromo) {
        // FOCUS50 nos 3 primeiros ciclos: R$ 9,95/mês
        monthlyCents = FOCUS50_PROMO_CENTS;
      } else {
        monthlyCents = BASE_PLAN_CENTS;
      }
    }

    const nextRenewalAt =
      !isActiveSub || complimentary
        ? null
        : toIsoDate(data.nextRenewalAt) ||
          toIsoDate(linkedSub?.nextPaymentDate) ||
          addDaysIso(subStartedAt || todayIso, 30);

    const paidThrough = !isActiveSub
      ? null
      : complimentary
      ? lifetimeAccess
        ? '2099-12-31'
        : null
      : nextRenewalAt || addDaysIso(todayIso, 30);

    let billingStatus: AdminUserRecord['billingStatus'] = 'none';
    if (complimentary) {
      billingStatus = lifetimeAccess ? 'lifetime' : 'active';
    } else if (isActiveSub) {
      billingStatus = 'active';
    } else if (isOverdueSub) {
      billingStatus = 'overdue';
    } else if (isCanceledSub) {
      billingStatus = 'canceled';
    }

    const normalizedRecord: AdminUserRecord = {
      id,
      name: formattedName,
      email: email || 'Sem e-mail',
      registeredAt,
      lastActiveAt,
      subscriptionStartedAt: subStartedAt,
      subscriptionEndedAt: toIsoDate(data.subscriptionEndedAt) || null,
      paidThrough,
      nextRenewalAt,
      billingStatus,
      subscriptionStatus: rawSubscriptionStatus,
      status: rawStatus || (isActiveSub ? 'active' : 'free'),
      isPremium: Boolean(data.isPremium) || complimentary,
      paymentMethod,
      currentPrice: explicitPrice,
      couponApplied,
      lifetimeAccess,
      isInviteLink: inviteLink,
      isComplimentaryOrLifetime: complimentary,
      isPayingRecurring: false,
      inviteCodeRedeemed,
      invitePartnerName,
      monthlyCents,
      discountUntil,
      plan: String(data.plan ?? (lifetimeAccess ? 'elite' : isActiveSub ? 'pro' : 'free')),
      role: String(data.role ?? (isAdminMaster ? 'admin' : 'user')),
    };

    normalizedRecord.isPayingRecurring = isPayingRecurring(normalizedRecord);
    if (!normalizedRecord.isPayingRecurring) {
      normalizedRecord.monthlyCents = 0;
    }

    return normalizedRecord;
  });
}

export function computeAdminMetricsSummary(
  users: AdminUserRecord[],
  payments: AdminPaymentRecord[],
  currentMonthPrefix: string = new Date().toISOString().slice(0, 7)
): Pick<AdminMetrics, 'totalUsers' | 'subscriptions' | 'commercial' | 'revenue'> {
  // Partição estrita via predicados únicos (sem duplicidade nem vazamento de cortesia)
  const payingRecurringUsers = users.filter(isPayingRecurring);
  const complimentaryUsers = users.filter(isComplimentaryOrLifetime);

  const inviteLinkUsers = complimentaryUsers.filter(isInviteLinkUser);
  const nexusElitePaidUsers = complimentaryUsers.filter(
    (u) => !isInviteLinkUser(u) && !isAdminAccount(u) && u.couponApplied === 'NEXUSELITE'
  );
  const otherComplimentaryUsers = complimentaryUsers.filter(
    (u) =>
      !isInviteLinkUser(u) &&
      !(!isAdminAccount(u) && u.couponApplied === 'NEXUSELITE')
  );

  const focus50Users = payingRecurringUsers.filter(
    (u) => u.couponApplied === 'FOCUS50' && u.monthlyCents === FOCUS50_PROMO_CENTS
  );
  const fullPriceUsers = payingRecurringUsers.filter(
    (u) => !(u.couponApplied === 'FOCUS50' && u.monthlyCents === FOCUS50_PROMO_CENTS)
  );

  // Inadimplentes e cancelados restritos à base recorrente (nunca cortesia/vitalícios)
  const overdueUsers = users.filter(
    (u) => !isComplimentaryOrLifetime(u) && u.billingStatus === 'overdue'
  );
  const canceledRecurringUsers = users.filter(
    (u) => !isComplimentaryOrLifetime(u) && u.billingStatus === 'canceled'
  );

  // MRR: soma monthlyCents exclusivamente de `isPayingRecurring(user)`
  const focus50MrrCents = focus50Users.reduce((acc, u) => acc + u.monthlyCents, 0);
  const fullPriceMrrCents = fullPriceUsers.reduce((acc, u) => acc + u.monthlyCents, 0);
  const mrrCents = payingRecurringUsers.reduce((acc, u) => acc + u.monthlyCents, 0);

  // ARPU: divide MRR exclusivamente pela contagem de `isPayingRecurring`
  const payingRecurringCount = payingRecurringUsers.length;
  const arpuCents =
    payingRecurringCount > 0 ? Math.round(mrrCents / payingRecurringCount) : 0;

  // Conversão comercial (Free → Pago): exclui isComplimentaryOrLifetime do numerador e denominador
  const eligibleCommercialUsers = users.filter((u) => !isComplimentaryOrLifetime(u));
  const eligibleUsersCount = eligibleCommercialUsers.length;
  const conversionRate =
    eligibleUsersCount > 0 ? payingRecurringCount / eligibleUsersCount : 0;

  // Churn recorrente: cancelados / base recorrente (somente assinantes recorrentes)
  const canceledRecurringCount = canceledRecurringUsers.length;
  const recurringChurnBaseCount = payingRecurringCount + canceledRecurringCount;
  const churnRate =
    recurringChurnBaseCount > 0 ? canceledRecurringCount / recurringChurnBaseCount : 0;

  const receivedMonthCents = payments
    .filter((p) => p.status === 'paid' && p.paidAt.startsWith(currentMonthPrefix))
    .reduce((acc, p) => acc + p.amountCents, 0);

  const receivedTotalCents = payments
    .filter((p) => p.status === 'paid')
    .reduce((acc, p) => acc + p.amountCents, 0);

  const discountSavingsCents = focus50Users.length * (BASE_PLAN_CENTS - FOCUS50_PROMO_CENTS);
  const nexusEliteOneTimeCents = nexusElitePaidUsers.length * NEXUSELITE_ONETIME_CENTS;

  const mrrFormatted = new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(mrrCents / 100);

  return {
    totalUsers: users.length,
    subscriptions: {
      totalActive: payingRecurringCount + complimentaryUsers.length,
      payingRecurringCount,
      complimentaryOrLifetimeCount: complimentaryUsers.length,
      inviteLinkCount: inviteLinkUsers.length,
      nexusElitePaidCount: nexusElitePaidUsers.length,
      otherComplimentaryCount: otherComplimentaryUsers.length,
      nexusEliteCount: nexusElitePaidUsers.length,
      focus50Count: focus50Users.length,
      fullPriceCount: fullPriceUsers.length,
      overdueCount: overdueUsers.length,
      canceledRecurringCount,
    },
    commercial: {
      eligibleUsersCount,
      payingRecurringCount,
      conversionRate,
      canceledRecurringCount,
      recurringChurnBaseCount,
      churnRate,
    },
    revenue: {
      mrrCents,
      mrrFormatted,
      receivedMonthCents,
      receivedTotalCents,
      focus50MrrCents,
      fullPriceMrrCents,
      nexusEliteOneTimeCents,
      arpuCents,
      discountSavingsCents,
    },
  };
}

export function useAdminMetrics(): AdminMetrics {
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [payments, setPayments] = useState<AdminPaymentRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const processSnapshots = useCallback(
    (
      usersDocs: Array<{ id: string; data: Record<string, any> }>,
      subsDocs: Array<{ id: string; data: Record<string, any> }>,
      paymentsDocs: Array<{ id: string; data: Record<string, any> }>
    ) => {
      const todayIso = new Date().toISOString().slice(0, 10);
      const normalizedUsers = normalizeAdminUsers(usersDocs, subsDocs, todayIso);

      const normalizedPayments: AdminPaymentRecord[] = paymentsDocs.map(({ id, data }) => {
        const rawAmount = Number(
          data.transactionAmount ?? data.amount ?? data.finalAmount ?? 0
        );
        const amountCents =
          rawAmount > 0 && rawAmount < 100
            ? Math.round(rawAmount * 100)
            : Math.round(rawAmount);

        return {
          id,
          userId: String(data.userId ?? ''),
          payerEmail: String(data.payerEmail ?? data.email ?? ''),
          amountCents,
          paidAt: toIsoDate(data.processedAt || data.createdAt || data.paidAt) || todayIso,
          status: 'paid',
          coupon: data.coupon ? String(data.coupon).toUpperCase() : null,
          type: data.billingMode === 'one_time_lifetime' ? 'one_time' : 'subscription',
        };
      });

      setUsers(normalizedUsers);
      setPayments(normalizedPayments);
      setLoading(false);
      setError(null);
    },
    []
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [usersSnap, subsSnap, paymentsSnap] = await Promise.all([
        getDocs(collection(db, 'users')),
        getDocs(collection(db, 'subscriptions')).catch(() => null),
        getDocs(query(collection(db, 'confirmed_payments'), orderBy('processedAt', 'desc'), limit(200))).catch(
          () => getDocs(collection(db, 'confirmed_payments')).catch(() => null)
        ),
      ]);

      const usersDocs = usersSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
      const subsDocs = subsSnap ? subsSnap.docs.map((d) => ({ id: d.id, data: d.data() })) : [];
      const paymentsDocs = paymentsSnap
        ? paymentsSnap.docs.map((d) => ({ id: d.id, data: d.data() }))
        : [];

      processSnapshots(usersDocs, subsDocs, paymentsDocs);
    } catch (err: any) {
      console.error('[useAdminMetrics] Erro ao consultar Firestore:', err);
      setError(err?.message || 'Erro ao carregar métricas reais do Firestore.');
      setLoading(false);
    }
  }, [processSnapshots]);

  useEffect(() => {
    let usersCache: Array<{ id: string; data: Record<string, any> }> = [];
    let subsCache: Array<{ id: string; data: Record<string, any> }> = [];
    let paymentsCache: Array<{ id: string; data: Record<string, any> }> = [];

    const unsubUsers = onSnapshot(
      collection(db, 'users'),
      (snap) => {
        usersCache = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
        processSnapshots(usersCache, subsCache, paymentsCache);
      },
      (err) => {
        console.error('[useAdminMetrics] Listener users error:', err);
        setError(err.message);
        setLoading(false);
      }
    );

    const unsubSubs = onSnapshot(
      collection(db, 'subscriptions'),
      (snap) => {
        subsCache = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
        if (usersCache.length > 0) {
          processSnapshots(usersCache, subsCache, paymentsCache);
        }
      },
      () => {
        // Ignora silenciosamente se a coleção ainda estiver vazia
      }
    );

    const unsubPayments = onSnapshot(
      collection(db, 'confirmed_payments'),
      (snap) => {
        paymentsCache = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
        if (usersCache.length > 0) {
          processSnapshots(usersCache, subsCache, paymentsCache);
        }
      },
      () => {
        // Ignora silenciosamente se a coleção ainda estiver vazia
      }
    );

    return () => {
      unsubUsers();
      unsubSubs();
      unsubPayments();
    };
  }, [processSnapshots]);

  const activeUsersInWindow = useCallback(
    (days: number): number => {
      const nowMs = Date.now();
      const windowMs = days * 86_400_000;
      return users.filter((u) => {
        if (!u.lastActiveAt) return false;
        const lastMs = Date.parse(u.lastActiveAt + 'T15:00:00Z');
        return !Number.isNaN(lastMs) && nowMs - lastMs <= windowMs;
      }).length;
    },
    [users]
  );

  const summary = computeAdminMetricsSummary(users, payments);

  return {
    loading,
    error,
    users,
    payments,
    totalUsers: summary.totalUsers,
    activeUsersInWindow,
    subscriptions: summary.subscriptions,
    commercial: summary.commercial,
    revenue: summary.revenue,
    refresh,
  };
}

