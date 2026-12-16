import { getFirebaseServices } from "../config/firebase.js";
import { listEventsForUser } from "./calendarService.js";
import { getFinancialSummaryForUser } from "./financesService.js";
import { listTasksForUser } from "./tasksService.js";

function addDaysIso(baseIsoDate: string, days: number): string {
  const d = new Date(`${baseIsoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function getOverviewSummaryForUser(
  uid: string,
  params: {
    period?: "day" | "week";
    referenceDate?: string;
  }
) {
  const period = params.period || "day";
  const refDate = params.referenceDate || new Date().toISOString().slice(0, 10);
  const endDate = period === "week" ? addDaysIso(refDate, 6) : refDate;

  const monthStart = `${refDate.slice(0, 7)}-01`;
  const monthEndDate = new Date(Date.UTC(Number(refDate.slice(0, 4)), Number(refDate.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);

  const { db } = getFirebaseServices();

  const [events, allPendingTasks, monthFinance, focusSnap] = await Promise.all([
    listEventsForUser(uid, { startDate: refDate, endDate, includeCompleted: true }),
    listTasksForUser(uid, { status: "pending", limit: 100 }),
    getFinancialSummaryForUser(uid, { startDate: monthStart, endDate: monthEndDate, ledger: "personal" }),
    db.collection("users").doc(uid).collection("focus_sessions").get(),
  ]);

  const overdueTasks = allPendingTasks.filter((t) => t.deadline && t.deadline < refDate);
  const dueInPeriodTasks = allPendingTasks.filter(
    (t) => t.deadline && t.deadline >= refDate && t.deadline <= endDate
  );
  const highPriorityUnscheduled = allPendingTasks.filter(
    (t) => !t.deadline && t.priority === "high"
  );

  let focusMinutesInPeriod = 0;
  let completedPomodorosInPeriod = 0;

  focusSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    const dateKey = String(d.dateKey || d.startedAtIso || "").slice(0, 10);
    if (dateKey >= refDate && dateKey <= endDate && d.status === "completed") {
      focusMinutesInPeriod += Math.round((Number(d.durationSeconds) || Number(d.focusMinutes) * 60 || 0) / 60);
      completedPomodorosInPeriod += 1;
    }
  });

  return {
    period,
    startDate: refDate,
    endDate,
    agenda: {
      totalEvents: events.length,
      upcomingEvents: events.filter((e) => !e.completed),
      completedEventsCount: events.filter((e) => e.completed).length,
    },
    tasks: {
      totalPending: allPendingTasks.length,
      overdueCount: overdueTasks.length,
      overdue: overdueTasks.slice(0, 15),
      dueInPeriodCount: dueInPeriodTasks.length,
      dueInPeriod: dueInPeriodTasks.slice(0, 20),
      highPriorityBacklog: highPriorityUnscheduled.slice(0, 10),
    },
    focusStats: {
      completedSessions: completedPomodorosInPeriod,
      totalFocusMinutes: focusMinutesInPeriod,
    },
    monthFinancialSnapshot: {
      month: refDate.slice(0, 7),
      currency: "BRL",
      totalIncome: monthFinance.totalIncome,
      totalExpense: monthFinance.totalExpense,
      netBalance: monthFinance.netBalance,
      topExpenseCategories: monthFinance.expensesByCategory.slice(0, 5),
    },
  };
}
