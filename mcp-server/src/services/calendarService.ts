import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getFirebaseServices } from "../config/firebase.js";
import { sanitizeUserText } from "../security/contentGuard.js";

export type CalendarCategory = "Trabalho" | "Pessoal" | "Estudos";

export interface NormalizedCalendarEvent {
  id: string;
  title: string;
  subtitle: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  durationMinutes: number;
  category: CalendarCategory;
  completed: boolean;
  source: "rotinas" | "appointments_legacy";
}

function normalizeCalendarCategory(raw: unknown): CalendarCategory {
  if (raw === "Pessoal" || raw === "Estudos") return raw;
  return "Trabalho";
}

function parseTimeToMinutes(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatMinutesToTime(totalMin: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMin));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export async function listEventsForUser(
  uid: string,
  params: {
    startDate: string;
    endDate: string;
    includeCompleted?: boolean;
    category?: CalendarCategory;
  }
): Promise<NormalizedCalendarEvent[]> {
  const { db } = getFirebaseServices();
  const userRef = db.collection("users").doc(uid);

  const [rotinasSnap, legacySnap] = await Promise.all([
    userRef.collection("rotinas").get(),
    userRef.collection("appointments").get(),
  ]);

  const includeCompleted = params.includeCompleted ?? true;
  const events: NormalizedCalendarEvent[] = [];

  rotinasSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    const date = sanitizeUserText(d.date || "", 10);
    if (!date || date < params.startDate || date > params.endDate) return;

    const completed = Boolean(d.completed);
    if (!includeCompleted && completed) return;

    const category = normalizeCalendarCategory(d.category);
    if (params.category && category !== params.category) return;

    events.push({
      id: docSnap.id,
      title: sanitizeUserText(d.title || "Compromisso", 250),
      subtitle: sanitizeUserText(d.subtitle || "", 500),
      date,
      time: sanitizeUserText(d.time || "09:00", 5),
      durationMinutes: Math.min(Math.max(Number(d.durationMinutes) || 60, 15), 720),
      category,
      completed,
      source: "rotinas",
    });
  });

  legacySnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    let date = sanitizeUserText(d.date || "", 10);
    if (!date && typeof d.day === "number" && params.startDate.length === 10) {
      const ym = params.startDate.slice(0, 7);
      date = `${ym}-${String(d.day).padStart(2, "0")}`;
    }
    if (!date || date < params.startDate || date > params.endDate) return;

    events.push({
      id: docSnap.id,
      title: sanitizeUserText(d.title || "Compromisso", 250),
      subtitle: sanitizeUserText(d.type || "", 200),
      date,
      time: sanitizeUserText(d.time || "12:00", 5),
      durationMinutes: 60,
      category: "Pessoal",
      completed: Boolean(d.completed),
      source: "appointments_legacy",
    });
  });

  events.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.time.localeCompare(b.time);
  });

  return events;
}

export async function createEventForUser(
  uid: string,
  input: {
    title: string;
    subtitle?: string;
    date: string;
    time: string;
    durationMinutes?: number;
    category?: CalendarCategory;
  }
): Promise<NormalizedCalendarEvent> {
  const { db } = getFirebaseServices();
  const id = `rot_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const title = sanitizeUserText(input.title, 250);
  const subtitle = sanitizeUserText(input.subtitle || "", 500);
  const category = normalizeCalendarCategory(input.category);
  const durationMinutes = Math.min(Math.max(input.durationMinutes ?? 60, 15), 720);

  const docData = {
    id,
    title,
    subtitle,
    date: input.date,
    time: input.time,
    durationMinutes,
    category,
    completed: false,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await db.collection("users").doc(uid).collection("rotinas").doc(id).set(docData);

  return {
    id,
    title,
    subtitle,
    date: input.date,
    time: input.time,
    durationMinutes,
    category,
    completed: false,
    source: "rotinas",
  };
}

export async function updateEventForUser(
  uid: string,
  eventId: string,
  updates: {
    title?: string;
    subtitle?: string;
    date?: string;
    time?: string;
    durationMinutes?: number;
    category?: CalendarCategory;
    completed?: boolean;
  }
): Promise<NormalizedCalendarEvent> {
  const { db } = getFirebaseServices();
  const ref = db.collection("users").doc(uid).collection("rotinas").doc(eventId);
  const snap = await ref.get();

  if (!snap.exists) {
    throw new Error(`Evento '${eventId}' não encontrado na agenda.`);
  }

  const patch: Record<string, any> = {
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (updates.title !== undefined) patch.title = sanitizeUserText(updates.title, 250);
  if (updates.subtitle !== undefined) patch.subtitle = sanitizeUserText(updates.subtitle, 500);
  if (updates.date !== undefined) patch.date = updates.date;
  if (updates.time !== undefined) patch.time = updates.time;
  if (updates.durationMinutes !== undefined) {
    patch.durationMinutes = Math.min(Math.max(updates.durationMinutes, 15), 720);
  }
  if (updates.category !== undefined) patch.category = normalizeCalendarCategory(updates.category);
  if (updates.completed !== undefined) patch.completed = updates.completed;

  await ref.set(patch, { merge: true });
  const merged = { ...(snap.data() || {}), ...patch };

  return {
    id: eventId,
    title: sanitizeUserText(merged.title, 250),
    subtitle: sanitizeUserText(merged.subtitle || "", 500),
    date: String(merged.date || ""),
    time: String(merged.time || "09:00"),
    durationMinutes: Number(merged.durationMinutes) || 60,
    category: normalizeCalendarCategory(merged.category),
    completed: Boolean(merged.completed),
    source: "rotinas",
  };
}

export async function deleteEventForUser(
  uid: string,
  eventId: string
): Promise<{ deletedId: string; collection: "rotinas" | "appointments" }> {
  const { db } = getFirebaseServices();
  const userRef = db.collection("users").doc(uid);

  const rotinaRef = userRef.collection("rotinas").doc(eventId);
  const rotinaSnap = await rotinaRef.get();
  if (rotinaSnap.exists) {
    await rotinaRef.delete();
    return { deletedId: eventId, collection: "rotinas" };
  }

  const legacyRef = userRef.collection("appointments").doc(eventId);
  const legacySnap = await legacyRef.get();
  if (legacySnap.exists) {
    await legacyRef.delete();
    return { deletedId: eventId, collection: "appointments" };
  }

  throw new Error(`Evento '${eventId}' não encontrado.`);
}

export interface FreeSlotWindow {
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

function enumerateDatesInclusive(startDate: string, endDate: string, maxDays = 14): string[] {
  const dates: string[] = [];
  const cur = new Date(`${startDate}T12:00:00Z`);
  const end = new Date(`${endDate}T12:00:00Z`);
  if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime()) || cur > end) {
    return [startDate];
  }

  while (cur <= end && dates.length < maxDays) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

export async function findFreeSlotsForUser(
  uid: string,
  params: {
    startDate: string;
    endDate: string;
    workdayStart?: string;
    workdayEnd?: string;
    minSlotMinutes?: number;
  }
): Promise<FreeSlotWindow[]> {
  const dayStartMin = parseTimeToMinutes(params.workdayStart || "08:00") ?? 8 * 60;
  const dayEndMin = parseTimeToMinutes(params.workdayEnd || "20:00") ?? 20 * 60;
  const minSlot = Math.max(15, params.minSlotMinutes ?? 30);

  if (dayEndMin <= dayStartMin) {
    throw new Error("workdayEnd deve ser posterior a workdayStart.");
  }

  const dates = enumerateDatesInclusive(params.startDate, params.endDate, 14);
  const effectiveEnd = dates[dates.length - 1] || params.startDate;
  const events = await listEventsForUser(uid, {
    startDate: params.startDate,
    endDate: effectiveEnd,
    includeCompleted: true,
  });

  const freeSlots: FreeSlotWindow[] = [];

  for (const date of dates) {
    const dayEvents = events
      .filter((e) => e.date === date && !e.completed)
      .map((e) => {
        const start = parseTimeToMinutes(e.time);
        if (start === null) return null;
        return { start, end: start + (e.durationMinutes || 60) };
      })
      .filter((x): x is { start: number; end: number } => x !== null)
      .sort((a, b) => a.start - b.start);

    // Mescla intervalos ocupados sobrepostos
    const busy: { start: number; end: number }[] = [];
    for (const interval of dayEvents) {
      const clampedStart = Math.max(dayStartMin, interval.start);
      const clampedEnd = Math.min(dayEndMin, interval.end);
      if (clampedEnd <= clampedStart) continue;

      const last = busy[busy.length - 1];
      if (last && clampedStart <= last.end) {
        last.end = Math.max(last.end, clampedEnd);
      } else {
        busy.push({ start: clampedStart, end: clampedEnd });
      }
    }

    let cursor = dayStartMin;
    for (const block of busy) {
      if (block.start - cursor >= minSlot) {
        freeSlots.push({
          date,
          startTime: formatMinutesToTime(cursor),
          endTime: formatMinutesToTime(block.start),
          durationMinutes: block.start - cursor,
        });
      }
      cursor = Math.max(cursor, block.end);
    }

    if (dayEndMin - cursor >= minSlot) {
      freeSlots.push({
        date,
        startTime: formatMinutesToTime(cursor),
        endTime: formatMinutesToTime(dayEndMin),
        durationMinutes: dayEndMin - cursor,
      });
    }
  }

  return freeSlots;
}
