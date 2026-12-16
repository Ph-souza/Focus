import { FieldValue } from "firebase-admin/firestore";
import { getFirebaseServices } from "../config/firebase.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";

export interface WriteAuditEvent {
  principal: AuthenticatedPrincipal;
  toolName: string;
  action: "create" | "update" | "complete" | "delete" | "bulk_update";
  targetCollection: string;
  targetIds: string[];
  ledgerType?: "personal" | "family";
}

/**
 * Registra auditoria de toda operação de escrita (quem, o quê, quando).
 * NUNCA grava títulos, descrições, valores monetários, e-mails ou tokens em log.
 */
export async function recordWriteAuditLog(event: WriteAuditEvent): Promise<void> {
  const timestampIso = new Date().toISOString();
  const safeIds = event.targetIds.slice(0, 30).map((id) => String(id).slice(0, 64));

  const structuredLog = {
    level: "info",
    event: "mcp_write_audit",
    timestamp: timestampIso,
    uid: event.principal.uid,
    authMethod: event.principal.authMethod,
    actorRef: event.principal.tokenId || event.principal.clientId || "session",
    tool: event.toolName,
    action: event.action,
    collection: event.targetCollection,
    targetIds: safeIds,
    targetCount: event.targetIds.length,
    ...(event.ledgerType ? { ledgerType: event.ledgerType } : {}),
  };

  // Em modo stdio, logs SEMPRE vão para stderr para não corromper o canal JSON-RPC no stdout
  console.error(JSON.stringify(structuredLog));

  try {
    const { db } = getFirebaseServices();
    const logRef = db
      .collection("users")
      .doc(event.principal.uid)
      .collection("mcp_audit_logs")
      .doc();

    await logRef.set({
      timestampIso,
      createdAt: FieldValue.serverTimestamp(),
      uid: event.principal.uid,
      authMethod: event.principal.authMethod,
      actorRef: structuredLog.actorRef,
      tool: event.toolName,
      action: event.action,
      collection: event.targetCollection,
      targetIds: safeIds,
      targetCount: event.targetIds.length,
      ...(event.ledgerType ? { ledgerType: event.ledgerType } : {}),
    });
  } catch (err: any) {
    console.error(
      JSON.stringify({
        level: "warn",
        event: "mcp_write_audit_persist_failed",
        timestamp: timestampIso,
        uid: event.principal.uid,
        tool: event.toolName,
        reason: err?.code || "firestore_error",
      })
    );
  }
}
