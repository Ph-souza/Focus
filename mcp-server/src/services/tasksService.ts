import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getFirebaseServices } from "../config/firebase.js";
import { sanitizeUserText } from "../security/contentGuard.js";

export type TaskPriority = "low" | "medium" | "high";

export interface NormalizedTask {
  id: string;
  title: string;
  description: string;
  completed: boolean;
  priority: TaskPriority;
  deadline: string;
  projectId: string;
  category: string;
  completedPomodoros: number;
  totalFocusMinutes: number;
}

function generateDocId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

export function normalizeTaskDoc(docId: string, raw: Record<string, any>): NormalizedTask {
  const priorityRaw = String(raw.priority || "medium").toLowerCase();
  const priority: TaskPriority =
    priorityRaw === "high" || priorityRaw === "low" ? priorityRaw : "medium";
  const deadline = sanitizeUserText(raw.deadline || raw.dueDate || raw.date || "", 20);

  return {
    id: docId,
    title: sanitizeUserText(raw.title || "Sem título", 300),
    description: sanitizeUserText(raw.description || "", 2000),
    completed: Boolean(raw.completed),
    priority,
    deadline,
    projectId: sanitizeUserText(raw.projectId || "nexus-focus", 100),
    category: sanitizeUserText(raw.category || "Geral", 80),
    completedPomodoros: Number(raw.completedPomodoros) || 0,
    totalFocusMinutes: Number(raw.totalFocusMinutes) || 0,
  };
}

export async function listTasksForUser(
  uid: string,
  filters: {
    status?: "pending" | "completed" | "all";
    priority?: TaskPriority;
    projectId?: string;
    dueFrom?: string;
    dueTo?: string;
    search?: string;
    limit?: number;
  }
): Promise<NormalizedTask[]> {
  const { db } = getFirebaseServices();
  const snap = await db.collection("users").doc(uid).collection("tasks").get();

  const statusFilter = filters.status || "pending";
  const searchLower = filters.search ? filters.search.trim().toLowerCase() : "";
  const maxItems = Math.min(Math.max(filters.limit ?? 50, 1), 100);

  const items: NormalizedTask[] = [];
  snap.forEach((docSnap) => {
    const t = normalizeTaskDoc(docSnap.id, docSnap.data() || {});

    if (statusFilter === "pending" && t.completed) return;
    if (statusFilter === "completed" && !t.completed) return;
    if (filters.priority && t.priority !== filters.priority) return;
    if (filters.projectId && t.projectId !== filters.projectId) return;
    if (filters.dueFrom && (!t.deadline || t.deadline < filters.dueFrom)) return;
    if (filters.dueTo && (!t.deadline || t.deadline > filters.dueTo)) return;
    if (
      searchLower &&
      !t.title.toLowerCase().includes(searchLower) &&
      !t.description.toLowerCase().includes(searchLower)
    ) {
      return;
    }

    items.push(t);
  });

  const priorityRank: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 };
  items.sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    const da = a.deadline || "9999-99-99";
    const dbDate = b.deadline || "9999-99-99";
    if (da !== dbDate) return da.localeCompare(dbDate);
    return priorityRank[a.priority] - priorityRank[b.priority];
  });

  return items.slice(0, maxItems);
}

export async function createTaskForUser(
  uid: string,
  input: {
    title: string;
    description?: string;
    priority?: TaskPriority;
    deadline?: string;
    projectId?: string;
    category?: string;
  }
): Promise<NormalizedTask> {
  const { db } = getFirebaseServices();
  const id = generateDocId("task");
  const title = sanitizeUserText(input.title, 300);
  const description = sanitizeUserText(input.description || "", 2000);
  const priority: TaskPriority = input.priority || "medium";
  const deadline = sanitizeUserText(input.deadline || "", 20);
  const projectId = sanitizeUserText(input.projectId || "nexus-focus", 100);
  const category = sanitizeUserText(input.category || "Geral", 80);

  // Grava deadline e dueDate sincronizados para compatibilidade total entre Web e WhatsApp
  const payload = {
    id,
    title,
    description,
    completed: false,
    priority,
    deadline,
    dueDate: deadline,
    projectId,
    category,
    completedPomodoros: 0,
    totalFocusMinutes: 0,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await db.collection("users").doc(uid).collection("tasks").doc(id).set(payload);
  return normalizeTaskDoc(id, payload);
}

export async function updateTaskForUser(
  uid: string,
  taskId: string,
  updates: {
    title?: string;
    description?: string;
    priority?: TaskPriority;
    deadline?: string;
    projectId?: string;
    category?: string;
    completed?: boolean;
  }
): Promise<NormalizedTask> {
  const { db } = getFirebaseServices();
  const ref = db.collection("users").doc(uid).collection("tasks").doc(taskId);
  const existing = await ref.get();

  if (!existing.exists) {
    throw new Error(`Tarefa '${taskId}' não encontrada.`);
  }

  const patch: Record<string, any> = {
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (updates.title !== undefined) patch.title = sanitizeUserText(updates.title, 300);
  if (updates.description !== undefined) patch.description = sanitizeUserText(updates.description, 2000);
  if (updates.priority !== undefined) patch.priority = updates.priority;
  if (updates.deadline !== undefined) {
    const cleanDeadline = sanitizeUserText(updates.deadline, 20);
    patch.deadline = cleanDeadline;
    patch.dueDate = cleanDeadline;
  }
  if (updates.projectId !== undefined) patch.projectId = sanitizeUserText(updates.projectId, 100);
  if (updates.category !== undefined) patch.category = sanitizeUserText(updates.category, 80);
  if (updates.completed !== undefined) {
    patch.completed = updates.completed;
    patch.completedAt = updates.completed ? FieldValue.serverTimestamp() : null;
  }

  await ref.set(patch, { merge: true });
  const merged = { ...(existing.data() || {}), ...patch };
  return normalizeTaskDoc(taskId, merged);
}

export async function completeTaskForUser(
  uid: string,
  input: { taskId?: string; titleMatch?: string }
): Promise<
  | { status: "completed"; task: NormalizedTask }
  | { status: "ambiguous"; candidates: NormalizedTask[] }
  | { status: "not_found" }
> {
  const { db } = getFirebaseServices();
  const col = db.collection("users").doc(uid).collection("tasks");

  if (input.taskId) {
    const ref = col.doc(input.taskId);
    const snap = await ref.get();
    if (!snap.exists) return { status: "not_found" };
    await ref.set(
      {
        completed: true,
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return {
      status: "completed",
      task: normalizeTaskDoc(snap.id, { ...(snap.data() || {}), completed: true }),
    };
  }

  const needle = (input.titleMatch || "").trim().toLowerCase();
  if (!needle) return { status: "not_found" };

  const allSnap = await col.get();
  const matches: { id: string; data: Record<string, any>; exact: boolean }[] = [];

  allSnap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    if (data.completed) return;
    const titleLower = String(data.title || "").trim().toLowerCase();
    if (titleLower === needle) {
      matches.push({ id: docSnap.id, data, exact: true });
    } else if (titleLower.includes(needle)) {
      matches.push({ id: docSnap.id, data, exact: false });
    }
  });

  if (matches.length === 0) return { status: "not_found" };

  const exactMatches = matches.filter((m) => m.exact);
  const chosenPool = exactMatches.length === 1 ? exactMatches : matches;

  if (chosenPool.length > 1) {
    return {
      status: "ambiguous",
      candidates: chosenPool.slice(0, 10).map((m) => normalizeTaskDoc(m.id, m.data)),
    };
  }

  const target = chosenPool[0]!;
  await col.doc(target.id).set(
    {
      completed: true,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return {
    status: "completed",
    task: normalizeTaskDoc(target.id, { ...target.data, completed: true }),
  };
}

export async function deleteTaskForUser(uid: string, taskId: string): Promise<{ deletedId: string }> {
  const { db } = getFirebaseServices();
  const ref = db.collection("users").doc(uid).collection("tasks").doc(taskId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new Error(`Tarefa '${taskId}' não encontrada.`);
  }
  await ref.delete();
  return { deletedId: taskId };
}

export async function bulkUpdateTasksForUser(
  uid: string,
  params: {
    taskIds: string[];
    operation: "complete" | "reschedule" | "delete";
    newDeadline?: string;
  }
): Promise<{ affectedIds: string[]; skippedIds: string[] }> {
  const { db } = getFirebaseServices();
  const col = db.collection("users").doc(uid).collection("tasks");
  const affectedIds: string[] = [];
  const skippedIds: string[] = [];

  for (const id of params.taskIds) {
    const ref = col.doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      skippedIds.push(id);
      continue;
    }

    if (params.operation === "delete") {
      await ref.delete();
    } else if (params.operation === "complete") {
      await ref.set(
        {
          completed: true,
          completedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    } else if (params.operation === "reschedule") {
      const cleanDate = sanitizeUserText(params.newDeadline || "", 20);
      await ref.set(
        {
          deadline: cleanDate,
          dueDate: cleanDate,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    affectedIds.push(id);
  }

  return { affectedIds, skippedIds };
}
