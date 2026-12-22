import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getFirebaseServices } from "../config/firebase.js";
import { sanitizeUserText } from "../security/contentGuard.js";
import { normalizeTaskDoc, type NormalizedTask } from "./tasksService.js";

export type ProjectCategory = "Geral" | "Pessoal" | "Trabalho" | "Estudos";

export interface NormalizedProject {
  id: string;
  name: string;
  description: string;
  category: ProjectCategory;
  deadline: string;
  tags: string[];
  stats: {
    totalTasks: number;
    doneTasks: number;
    doingTasks: number;
    todoTasks: number;
    progressPercent: number;
  };
}

export interface NormalizedProjectTaskItem {
  id: string;
  projectId: string;
  title: string;
  status: "todo" | "doing" | "done";
  priority: "low" | "medium" | "high";
  deadline: string;
  source: "project_tasks" | "tasks";
}

function normalizeCategory(raw: unknown): ProjectCategory {
  const val = String(raw || "Geral");
  if (val === "Pessoal" || val === "Trabalho" || val === "Estudos") return val;
  return "Geral";
}

export async function listProjectsForUser(
  uid: string,
  filters?: { category?: ProjectCategory; search?: string }
): Promise<NormalizedProject[]> {
  const { db } = getFirebaseServices();
  const userRef = db.collection("users").doc(uid);

  const [projSnap, projTasksSnap, generalTasksSnap] = await Promise.all([
    userRef.collection("projects").get(),
    userRef.collection("project_tasks").get(),
    userRef.collection("tasks").get(),
  ]);

  const tasksByProj = new Map<string, { done: number; doing: number; todo: number }>();
  const ensureBucket = (pid: string) => {
    let b = tasksByProj.get(pid);
    if (!b) {
      b = { done: 0, doing: 0, todo: 0 };
      tasksByProj.set(pid, b);
    }
    return b;
  };

  const seenIds = new Set<string>();
  projTasksSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    const pid = String(d.projectId || "");
    if (!pid) return;
    seenIds.add(docSnap.id);
    const b = ensureBucket(pid);
    if (d.status === "done") b.done += 1;
    else if (d.status === "doing") b.doing += 1;
    else b.todo += 1;
  });

  generalTasksSnap.forEach((docSnap) => {
    if (seenIds.has(docSnap.id)) return;
    const d = docSnap.data() || {};
    const pid = String(d.projectId || "");
    if (!pid || pid === "nexus-focus") return;
    const b = ensureBucket(pid);
    if (d.completed) b.done += 1;
    else b.todo += 1;
  });

  const searchLower = filters?.search ? filters.search.trim().toLowerCase() : "";
  const projects: NormalizedProject[] = [];

  projSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    const category = normalizeCategory(d.category);
    const name = sanitizeUserText(d.name || "Projeto sem nome", 200);
    const description = sanitizeUserText(d.description || "", 1500);

    if (filters?.category && category !== filters.category) return;
    if (
      searchLower &&
      !name.toLowerCase().includes(searchLower) &&
      !description.toLowerCase().includes(searchLower)
    ) {
      return;
    }

    const counts = tasksByProj.get(docSnap.id) || { done: 0, doing: 0, todo: 0 };
    const totalTasks = counts.done + counts.doing + counts.todo;
    const progressPercent = totalTasks > 0 ? Math.round((counts.done / totalTasks) * 100) : 0;

    projects.push({
      id: docSnap.id,
      name,
      description,
      category,
      deadline: sanitizeUserText(d.deadline || "", 20),
      tags: Array.isArray(d.tags)
        ? d.tags.slice(0, 10).map((t: unknown) => sanitizeUserText(t, 40)).filter(Boolean)
        : [],
      stats: {
        totalTasks,
        doneTasks: counts.done,
        doingTasks: counts.doing,
        todoTasks: counts.todo,
        progressPercent,
      },
    });
  });

  projects.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  return projects;
}

export async function createProjectForUser(
  uid: string,
  input: {
    name: string;
    description?: string;
    category?: ProjectCategory;
    deadline?: string;
    tags?: string[];
  }
): Promise<NormalizedProject> {
  const { db } = getFirebaseServices();
  const id = `proj-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const category = normalizeCategory(input.category);
  const name = sanitizeUserText(input.name, 200);
  const description = sanitizeUserText(input.description || "Sem descrição definida", 1500);
  const deadline = sanitizeUserText(input.deadline || "", 20);
  const tags =
    input.tags && input.tags.length > 0
      ? input.tags.slice(0, 10).map((t) => sanitizeUserText(t, 40)).filter(Boolean)
      : ["Geral", category];

  const docData = {
    id,
    name,
    description,
    category,
    deadline,
    tags,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await db.collection("users").doc(uid).collection("projects").doc(id).set(docData);

  return {
    id,
    name,
    description,
    category,
    deadline,
    tags,
    stats: {
      totalTasks: 0,
      doneTasks: 0,
      doingTasks: 0,
      todoTasks: 0,
      progressPercent: 0,
    },
  };
}

export async function updateProjectForUser(
  uid: string,
  projectId: string,
  updates: {
    name?: string;
    description?: string;
    category?: ProjectCategory;
    deadline?: string;
    tags?: string[];
  }
): Promise<NormalizedProject> {
  const { db } = getFirebaseServices();
  const ref = db.collection("users").doc(uid).collection("projects").doc(projectId);
  const snap = await ref.get();

  if (!snap.exists) {
    throw new Error(`Projeto '${projectId}' não encontrado.`);
  }

  const patch: Record<string, any> = {
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (updates.name !== undefined) patch.name = sanitizeUserText(updates.name, 200);
  if (updates.description !== undefined) patch.description = sanitizeUserText(updates.description, 1500);
  if (updates.category !== undefined) patch.category = normalizeCategory(updates.category);
  if (updates.deadline !== undefined) patch.deadline = sanitizeUserText(updates.deadline, 20);
  if (updates.tags !== undefined) {
    patch.tags = updates.tags.slice(0, 10).map((t) => sanitizeUserText(t, 40)).filter(Boolean);
  }

  await ref.set(patch, { merge: true });
  const all = await listProjectsForUser(uid);
  const updated = all.find((p) => p.id === projectId);
  if (updated) return updated;

  const merged = { ...(snap.data() || {}), ...patch };
  return {
    id: projectId,
    name: sanitizeUserText(merged.name, 200),
    description: sanitizeUserText(merged.description, 1500),
    category: normalizeCategory(merged.category),
    deadline: sanitizeUserText(merged.deadline, 20),
    tags: Array.isArray(merged.tags) ? merged.tags : [],
    stats: { totalTasks: 0, doneTasks: 0, doingTasks: 0, todoTasks: 0, progressPercent: 0 },
  };
}

export async function getProjectTasksForUser(
  uid: string,
  projectId: string,
  statusFilter: "all" | "todo" | "doing" | "done" = "all"
): Promise<{
  project: NormalizedProject;
  tasks: NormalizedProjectTaskItem[];
  linkedTasks: NormalizedTask[];
}> {
  const projects = await listProjectsForUser(uid);
  const project = projects.find((p) => p.id === projectId);
  if (!project) {
    throw new Error(`Projeto '${projectId}' não encontrado.`);
  }

  const { db } = getFirebaseServices();
  const userRef = db.collection("users").doc(uid);
  const [projTasksSnap, generalTasksSnap] = await Promise.all([
    userRef.collection("project_tasks").get(),
    userRef.collection("tasks").get(),
  ]);

  const items: NormalizedProjectTaskItem[] = [];
  const seenIds = new Set<string>();

  projTasksSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (String(d.projectId || "") !== projectId) return;
    const status: "todo" | "doing" | "done" =
      d.status === "done" || d.status === "doing" ? d.status : "todo";
    if (statusFilter !== "all" && status !== statusFilter) return;

    seenIds.add(docSnap.id);
    items.push({
      id: docSnap.id,
      projectId,
      title: sanitizeUserText(d.title || "Sem título", 300),
      status,
      priority: d.priority === "high" || d.priority === "low" ? d.priority : "medium",
      deadline: sanitizeUserText(d.date || d.deadline || "", 20),
      source: "project_tasks",
    });
  });

  const linkedTasks: NormalizedTask[] = [];
  generalTasksSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (String(d.projectId || "") !== projectId) return;
    const normalized = normalizeTaskDoc(docSnap.id, d);
    linkedTasks.push(normalized);

    if (!seenIds.has(docSnap.id)) {
      const status: "todo" | "doing" | "done" = normalized.completed ? "done" : "todo";
      if (statusFilter === "all" || status === statusFilter) {
        items.push({
          id: normalized.id,
          projectId,
          title: normalized.title,
          status,
          priority: normalized.priority,
          deadline: normalized.deadline,
          source: "tasks",
        });
      }
    }
  });

  return { project, tasks: items, linkedTasks };
}
