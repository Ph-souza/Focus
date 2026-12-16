import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getFirebaseServices } from "../config/firebase.js";
import { sanitizeUserText } from "../security/contentGuard.js";

export type LedgerScopeChoice = "personal" | "family";
export type TransactionKind = "income" | "expense";

export interface NormalizedTransaction {
  id: string;
  title: string;
  amount: number;
  type: TransactionKind;
  category: string;
  date: string;
  description: string;
  ledger: LedgerScopeChoice;
  isFamily: boolean;
}

export interface UserLedgerInfo {
  type: LedgerScopeChoice;
  id: string;
  name: string;
  role: "owner" | "guest";
}

function normalizeTransactionType(raw: unknown): TransactionKind {
  const val = String(raw || "").toLowerCase();
  if (val === "income" || val === "receita") return "income";
  return "expense";
}

/**
 * Resolve de forma segura o caminho do cofre e valida no servidor se o usuário
 * autenticado realmente faz parte de `ledgers/{sharedLedgerId}.members` antes de ler/gravar.
 */
async function resolveVerifiedLedgerTarget(
  uid: string,
  requested: LedgerScopeChoice = "personal"
): Promise<{ ledger: LedgerScopeChoice; ledgerId: string; collectionPath: FirebaseFirestore.CollectionReference }> {
  const { db } = getFirebaseServices();
  if (requested === "personal") {
    return {
      ledger: "personal",
      ledgerId: uid,
      collectionPath: db.collection("users").doc(uid).collection("transactions"),
    };
  }

  const userSnap = await db.collection("users").doc(uid).get();
  const ledgers: any[] = userSnap.exists ? userSnap.data()?.ledgers || [] : [];
  const shared = ledgers.find((l) => l && l.type === "shared" && typeof l.id === "string");

  if (!shared?.id) {
    throw new Error("Você não possui um Cofre Familiar compartilhado ativo na sua conta.");
  }

  const ledgerRef = db.collection("ledgers").doc(shared.id);
  const ledgerSnap = await ledgerRef.get();
  if (!ledgerSnap.exists) {
    throw new Error("Cofre Familiar não encontrado.");
  }

  const ledgerData = ledgerSnap.data() || {};
  const members: string[] = Array.isArray(ledgerData.members) ? ledgerData.members : [];
  if (ledgerData.ownerUid !== uid && !members.includes(uid)) {
    throw new Error("Acesso negado ao Cofre Familiar: usuário não é membro verificado.");
  }

  return {
    ledger: "family",
    ledgerId: shared.id,
    collectionPath: ledgerRef.collection("transactions"),
  };
}

export async function listAvailableLedgersForUser(uid: string): Promise<UserLedgerInfo[]> {
  const { db } = getFirebaseServices();
  const result: UserLedgerInfo[] = [
    { type: "personal", id: "personal", name: "Cofre Pessoal", role: "owner" },
  ];

  const userSnap = await db.collection("users").doc(uid).get();
  const ledgers: any[] = userSnap.exists ? userSnap.data()?.ledgers || [] : [];
  const shared = ledgers.find((l) => l && l.type === "shared" && typeof l.id === "string");

  if (shared?.id) {
    const ledgerSnap = await db.collection("ledgers").doc(shared.id).get();
    if (ledgerSnap.exists) {
      const ld = ledgerSnap.data() || {};
      const members: string[] = Array.isArray(ld.members) ? ld.members : [];
      if (ld.ownerUid === uid || members.includes(uid)) {
        result.push({
          type: "family",
          id: "family",
          name: sanitizeUserText(ld.name || shared.name || "Cofre Familiar", 80),
          role: ld.ownerUid === uid ? "owner" : "guest",
        });
      }
    }
  }

  return result;
}

export function normalizeTransactionDoc(
  docId: string,
  raw: Record<string, any>,
  ledger: LedgerScopeChoice
): NormalizedTransaction {
  const amount = Math.abs(Number(raw.amount) || 0);
  return {
    id: docId,
    title: sanitizeUserText(raw.title || raw.description || "Lançamento", 250),
    amount: Number(amount.toFixed(2)),
    type: normalizeTransactionType(raw.type),
    category: sanitizeUserText(raw.category || "Outros", 80),
    date: sanitizeUserText(raw.date || "", 10),
    description: sanitizeUserText(raw.description || "", 1000),
    ledger,
    isFamily: ledger === "family" || Boolean(raw.isFamily),
  };
}

export async function listTransactionsForUser(
  uid: string,
  filters: {
    startDate?: string;
    endDate?: string;
    type?: TransactionKind;
    category?: string;
    ledger?: LedgerScopeChoice;
    search?: string;
    limit?: number;
  }
): Promise<NormalizedTransaction[]> {
  const ledgerChoice = filters.ledger || "personal";
  const { collectionPath } = await resolveVerifiedLedgerTarget(uid, ledgerChoice);
  const snap = await collectionPath.get();

  const categoryLower = filters.category ? filters.category.trim().toLowerCase() : "";
  const searchLower = filters.search ? filters.search.trim().toLowerCase() : "";
  const maxItems = Math.min(Math.max(filters.limit ?? 100, 1), 250);

  const items: NormalizedTransaction[] = [];
  snap.forEach((docSnap) => {
    const tx = normalizeTransactionDoc(docSnap.id, docSnap.data() || {}, ledgerChoice);

    if (filters.startDate && (!tx.date || tx.date < filters.startDate)) return;
    if (filters.endDate && (!tx.date || tx.date > filters.endDate)) return;
    if (filters.type && tx.type !== filters.type) return;
    if (categoryLower && tx.category.toLowerCase() !== categoryLower) return;
    if (
      searchLower &&
      !tx.title.toLowerCase().includes(searchLower) &&
      !tx.description.toLowerCase().includes(searchLower) &&
      !tx.category.toLowerCase().includes(searchLower)
    ) {
      return;
    }

    items.push(tx);
  });

  items.sort((a, b) => b.date.localeCompare(a.date));
  return items.slice(0, maxItems);
}

export async function createTransactionForUser(
  uid: string,
  input: {
    title: string;
    amount: number;
    type: TransactionKind;
    category: string;
    date: string;
    description?: string;
    ledger?: LedgerScopeChoice;
  }
): Promise<NormalizedTransaction> {
  const ledgerChoice = input.ledger || "personal";
  const { ledgerId, collectionPath } = await resolveVerifiedLedgerTarget(uid, ledgerChoice);

  const id = `tx_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const cleanAmount = Number(Math.abs(input.amount).toFixed(2));
  const title = sanitizeUserText(input.title, 250);
  const category = sanitizeUserText(input.category || "Outros", 80);
  const description = sanitizeUserText(input.description || "", 1000);

  const payload = {
    id,
    title,
    amount: cleanAmount,
    type: input.type,
    category,
    date: input.date,
    description,
    ledgerId,
    isFamily: ledgerChoice === "family",
    addedBy: uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await collectionPath.doc(id).set(payload);
  return normalizeTransactionDoc(id, payload, ledgerChoice);
}

export async function updateTransactionForUser(
  uid: string,
  transactionId: string,
  updates: {
    title?: string;
    amount?: number;
    type?: TransactionKind;
    category?: string;
    date?: string;
    description?: string;
    ledger?: LedgerScopeChoice;
  }
): Promise<NormalizedTransaction> {
  const ledgerChoice = updates.ledger || "personal";
  const { collectionPath } = await resolveVerifiedLedgerTarget(uid, ledgerChoice);
  const ref = collectionPath.doc(transactionId);
  const snap = await ref.get();

  if (!snap.exists) {
    throw new Error(`Transação '${transactionId}' não encontrada no cofre '${ledgerChoice}'.`);
  }

  const patch: Record<string, any> = {
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (updates.title !== undefined) patch.title = sanitizeUserText(updates.title, 250);
  if (updates.amount !== undefined) patch.amount = Number(Math.abs(updates.amount).toFixed(2));
  if (updates.type !== undefined) patch.type = updates.type;
  if (updates.category !== undefined) patch.category = sanitizeUserText(updates.category, 80);
  if (updates.date !== undefined) patch.date = updates.date;
  if (updates.description !== undefined) patch.description = sanitizeUserText(updates.description, 1000);

  await ref.set(patch, { merge: true });
  const merged = { ...(snap.data() || {}), ...patch };
  return normalizeTransactionDoc(transactionId, merged, ledgerChoice);
}

export async function deleteTransactionForUser(
  uid: string,
  transactionId: string,
  ledger: LedgerScopeChoice = "personal"
): Promise<{ deletedId: string; ledger: LedgerScopeChoice }> {
  const { collectionPath } = await resolveVerifiedLedgerTarget(uid, ledger);
  const ref = collectionPath.doc(transactionId);
  const snap = await ref.get();

  if (!snap.exists) {
    throw new Error(`Transação '${transactionId}' não encontrada no cofre '${ledger}'.`);
  }

  await ref.delete();
  return { deletedId: transactionId, ledger };
}

export async function getFinancialSummaryForUser(
  uid: string,
  params: {
    startDate: string;
    endDate: string;
    ledger?: LedgerScopeChoice;
  }
) {
  const ledgerChoice = params.ledger || "personal";
  const { db } = getFirebaseServices();
  const txs = await listTransactionsForUser(uid, {
    startDate: params.startDate,
    endDate: params.endDate,
    ledger: ledgerChoice,
    limit: 250,
  });

  let totalIncome = 0;
  let totalExpense = 0;
  const expenseByCategory = new Map<string, { amount: number; count: number }>();
  const incomeByCategory = new Map<string, { amount: number; count: number }>();

  for (const tx of txs) {
    if (tx.type === "income") {
      totalIncome += tx.amount;
      const cur = incomeByCategory.get(tx.category) || { amount: 0, count: 0 };
      cur.amount += tx.amount;
      cur.count += 1;
      incomeByCategory.set(tx.category, cur);
    } else {
      totalExpense += tx.amount;
      const cur = expenseByCategory.get(tx.category) || { amount: 0, count: 0 };
      cur.amount += tx.amount;
      cur.count += 1;
      expenseByCategory.set(tx.category, cur);
    }
  }

  // Metas / Caixinhas do respectivo cofre
  let goalsSnap: FirebaseFirestore.QuerySnapshot;
  if (ledgerChoice === "family") {
    const resolved = await resolveVerifiedLedgerTarget(uid, "family");
    goalsSnap = await db.collection("ledgers").doc(resolved.ledgerId).collection("goals").get();
  } else {
    goalsSnap = await db.collection("users").doc(uid).collection("goals").get();
  }

  const goals = goalsSnap.docs.map((g) => {
    const d = g.data() || {};
    const currentAmount = Number(d.currentAmount ?? d.valorAcumulado ?? 0);
    const targetAmount = Number(d.targetAmount ?? 0);
    return {
      id: g.id,
      title: sanitizeUserText(d.title || "Meta", 120),
      currentAmount: Number(currentAmount.toFixed(2)),
      targetAmount: Number(targetAmount.toFixed(2)),
      progressPercent: targetAmount > 0 ? Math.min(100, Math.round((currentAmount / targetAmount) * 100)) : 0,
    };
  });

  const formatBreakdown = (m: Map<string, { amount: number; count: number }>, baseTotal: number) =>
    Array.from(m.entries())
      .map(([category, info]) => ({
        category,
        amount: Number(info.amount.toFixed(2)),
        count: info.count,
        sharePercent: baseTotal > 0 ? Math.round((info.amount / baseTotal) * 100) : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

  return {
    period: { startDate: params.startDate, endDate: params.endDate },
    ledger: ledgerChoice,
    currency: "BRL",
    totalIncome: Number(totalIncome.toFixed(2)),
    totalExpense: Number(totalExpense.toFixed(2)),
    netBalance: Number((totalIncome - totalExpense).toFixed(2)),
    transactionCount: txs.length,
    expensesByCategory: formatBreakdown(expenseByCategory, totalExpense),
    incomesByCategory: formatBreakdown(incomeByCategory, totalIncome),
    goals,
  };
}
