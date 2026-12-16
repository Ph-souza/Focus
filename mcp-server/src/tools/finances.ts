import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedPrincipal } from "../types/auth.js";
import { buildSafeToolResponse } from "../security/contentGuard.js";
import { recordWriteAuditLog } from "../security/auditLogger.js";
import {
  createTransactionForUser,
  deleteTransactionForUser,
  getFinancialSummaryForUser,
  listTransactionsForUser,
  updateTransactionForUser,
} from "../services/financesService.js";
import {
  formatToolError,
  guardToolExecution,
  ISO_DATE_SCHEMA,
  withSafeOutputSchema,
} from "./helpers.js";

const ledgerChoiceSchema = z.enum(["personal", "family"]);
const transactionTypeSchema = z.enum(["income", "expense"]);

const transactionOutputSchema = z.object({
  id: z.string(),
  title: z.string(),
  amount: z.number(),
  type: transactionTypeSchema,
  category: z.string(),
  date: z.string(),
  description: z.string(),
  ledger: ledgerChoiceSchema,
  isFamily: z.boolean(),
});

export function registerFinanceTools(server: McpServer, principal: AuthenticatedPrincipal): void {
  // 1. list_transactions
  server.registerTool(
    "list_transactions",
    {
      title: "List Financial Transactions",
      description:
        "Lists income and expense transactions in BRL for a given period, category, or ledger ('personal' or verified 'family' shared vault).",
      inputSchema: {
        startDate: ISO_DATE_SCHEMA.optional().describe("Start date filter (YYYY-MM-DD)."),
        endDate: ISO_DATE_SCHEMA.optional().describe("End date filter (YYYY-MM-DD)."),
        type: transactionTypeSchema.optional().describe("Filter by 'income' or 'expense'."),
        category: z.string().max(80).optional().describe("Exact category name (e.g. 'Alimentação')."),
        ledger: ledgerChoiceSchema
          .optional()
          .describe("Vault to query: 'personal' (default) or 'family'."),
        search: z.string().max(120).optional().describe("Keyword search in title or description."),
        limit: z.number().int().min(1).max(250).optional().describe("Max rows (1-250, default 100)."),
      },
      outputSchema: withSafeOutputSchema({
        count: z.number(),
        currency: z.literal("BRL"),
        transactions: z.array(transactionOutputSchema),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        guardToolExecution(principal, "mcp:read");
        const transactions = await listTransactionsForUser(principal.uid, args);
        return buildSafeToolResponse(`Found ${transactions.length} transaction(s).`, {
          count: transactions.length,
          currency: "BRL" as const,
          transactions,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 2. create_transaction
  server.registerTool(
    "create_transaction",
    {
      title: "Create Financial Transaction",
      description:
        "Records a new income or expense transaction (in BRL) in the user's personal or verified family ledger.",
      inputSchema: {
        title: z.string().min(1).max(250).describe("Merchant or transaction title."),
        amount: z.number().positive().max(100_000_000).describe("Positive amount in BRL (e.g. 49.90)."),
        type: transactionTypeSchema.describe("'income' for revenue or 'expense' for spending."),
        category: z
          .string()
          .min(1)
          .max(80)
          .describe("Category (e.g. 'Alimentação', 'Mercado', 'Transporte', 'Salário', 'Outros')."),
        date: ISO_DATE_SCHEMA.describe("Transaction date in YYYY-MM-DD format."),
        description: z.string().max(1000).optional().describe("Optional notes."),
        ledger: ledgerChoiceSchema
          .optional()
          .describe("Target vault: 'personal' (default) or 'family'."),
      },
      outputSchema: withSafeOutputSchema({
        transaction: transactionOutputSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        guardToolExecution(principal, "mcp:write");
        const transaction = await createTransactionForUser(principal.uid, args);
        await recordWriteAuditLog({
          principal,
          toolName: "create_transaction",
          action: "create",
          targetCollection: "transactions",
          targetIds: [transaction.id],
          ledgerType: transaction.ledger,
        });
        return buildSafeToolResponse(`Transaction recorded with ID ${transaction.id}.`, {
          transaction,
        });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. update_transaction
  server.registerTool(
    "update_transaction",
    {
      title: "Update Financial Transaction",
      description: "Edits an existing financial transaction's title, amount, type, category, or date.",
      inputSchema: {
        transactionId: z.string().min(1).max(128).describe("Exact transaction ID."),
        ledger: ledgerChoiceSchema
          .optional()
          .describe("Vault where the transaction lives ('personal' default or 'family')."),
        title: z.string().min(1).max(250).optional().describe("Updated title."),
        amount: z.number().positive().max(100_000_000).optional().describe("Updated BRL amount."),
        type: transactionTypeSchema.optional().describe("Updated type ('income' or 'expense')."),
        category: z.string().min(1).max(80).optional().describe("Updated category."),
        date: ISO_DATE_SCHEMA.optional().describe("Updated date (YYYY-MM-DD)."),
        description: z.string().max(1000).optional().describe("Updated description."),
      },
      outputSchema: withSafeOutputSchema({
        transaction: transactionOutputSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ transactionId, ...updates }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        const transaction = await updateTransactionForUser(principal.uid, transactionId, updates);
        await recordWriteAuditLog({
          principal,
          toolName: "update_transaction",
          action: "update",
          targetCollection: "transactions",
          targetIds: [transaction.id],
          ledgerType: transaction.ledger,
        });
        return buildSafeToolResponse(`Transaction ${transaction.id} updated.`, { transaction });
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. delete_transaction
  server.registerTool(
    "delete_transaction",
    {
      title: "Delete Financial Transaction",
      description:
        "Deletes a financial transaction by ID. Requires explicit user confirmation via confirm=true.",
      inputSchema: {
        transactionId: z.string().min(1).max(128).describe("Exact transaction ID to delete."),
        ledger: ledgerChoiceSchema
          .optional()
          .describe("Vault ('personal' default or 'family')."),
        confirm: z
          .boolean()
          .describe("MUST be true only after explicit user confirmation to delete the transaction."),
      },
      outputSchema: withSafeOutputSchema({
        deletedId: z.string(),
        ledger: ledgerChoiceSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ transactionId, ledger, confirm }) => {
      try {
        guardToolExecution(principal, "mcp:write");
        if (confirm !== true) {
          throw new Error(
            "Explicit confirmation required: ask the user first and pass confirm=true to delete_transaction."
          );
        }
        const out = await deleteTransactionForUser(principal.uid, transactionId, ledger || "personal");
        await recordWriteAuditLog({
          principal,
          toolName: "delete_transaction",
          action: "delete",
          targetCollection: "transactions",
          targetIds: [transactionId],
          ledgerType: out.ledger,
        });
        return buildSafeToolResponse(`Transaction ${transactionId} deleted.`, out);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 5. get_financial_summary
  server.registerTool(
    "get_financial_summary",
    {
      title: "Get Financial Period Summary",
      description:
        "Calculates total income, total expenses, net balance, category breakdown, and savings goals progress for a date range.",
      inputSchema: {
        startDate: ISO_DATE_SCHEMA.describe("Period start date (YYYY-MM-DD)."),
        endDate: ISO_DATE_SCHEMA.describe("Period end date (YYYY-MM-DD)."),
        ledger: ledgerChoiceSchema
          .optional()
          .describe("Vault to summarize: 'personal' (default) or 'family'."),
      },
      outputSchema: withSafeOutputSchema({
        period: z.object({ startDate: z.string(), endDate: z.string() }),
        ledger: ledgerChoiceSchema,
        currency: z.literal("BRL"),
        totalIncome: z.number(),
        totalExpense: z.number(),
        netBalance: z.number(),
        transactionCount: z.number(),
        expensesByCategory: z.array(
          z.object({
            category: z.string(),
            amount: z.number(),
            count: z.number(),
            sharePercent: z.number(),
          })
        ),
        incomesByCategory: z.array(
          z.object({
            category: z.string(),
            amount: z.number(),
            count: z.number(),
            sharePercent: z.number(),
          })
        ),
        goals: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            currentAmount: z.number(),
            targetAmount: z.number(),
            progressPercent: z.number(),
          })
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        guardToolExecution(principal, "mcp:read");
        const summary = await getFinancialSummaryForUser(principal.uid, args);
        return buildSafeToolResponse(
          `Financial summary (${args.startDate} to ${args.endDate}): Income BRL ${summary.totalIncome.toFixed(2)}, Expense BRL ${summary.totalExpense.toFixed(2)}, Net BRL ${summary.netBalance.toFixed(2)}.`,
          summary
        );
      } catch (err) {
        return formatToolError(err);
      }
    }
  );
}
