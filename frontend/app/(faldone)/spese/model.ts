import { decimalMark, type Message, msg, numberFormat } from "../../text";
import { useKept, useWorkspace } from "../workspace";

export type ClaimState =
  "submitted" | "approved" | "rejected" | "cancelled" | "reimbursed";
export type ExpenseState = "draft" | ClaimState;

export const stateLabels: Record<ExpenseState, Message> = {
  draft: msg("Draft::noun"),
  submitted: msg("To approve"),
  approved: msg("Approved"),
  rejected: msg("Refused"),
  cancelled: msg("Cancelled::expense"),
  reimbursed: msg("Reimbursed"),
};
/** The same states for a group of expenses. */
export const groupLabels: Record<ExpenseState, Message> = {
  draft: msg("Drafts"),
  submitted: msg("To approve"),
  approved: msg("Approved::many"),
  rejected: msg("Refused::many"),
  cancelled: msg("Cancelled::many"),
  reimbursed: msg("Reimbursed::many"),
};

export interface Expense {
  id: string;
  revision: number;
  spent_on: string;
  amount: string;
  currency: string;
  category: string;
  description: string;
  project?: { id: string; name: string };
  claim?: { status: ClaimState; revision: number };
}
export interface ClaimOptions {
  enabled: boolean;
  receipt_policy: "none" | "optional" | "required" | null;
  receipts_available?: boolean;
  cost_center_required: boolean;
  can_review: boolean;
  approvers: { id: string; name: string }[];
  cost_centers: { code: string; name: string }[];
  limits: { currency: string; max_amount: string | null }[];
}
export interface Categories {
  revision: number;
  categories: string[];
  can_manage: boolean;
}

export const currencies = Intl.supportedValuesOf("currency");

export const formatAmount = (amount: string, currency: string) =>
  numberFormat({ style: "currency", currency }).format(
    // Intl accepts decimal strings, which keeps large amounts exact.
    amount as unknown as number,
  );
export const fractionDigits = (currency: string) =>
  numberFormat({ style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits ?? 2;

/** A saved amount the way people type it, for example 148.50. */
export function typedAmount(amount: string, currency: string) {
  const [whole, fraction = ""] = amount.split(".");
  const text = fraction.padEnd(fractionDigits(currency), "0");
  return text ? whole + decimalMark() + text : whole;
}

export function shiftMonth(month: string, count: number) {
  const first = new Date(month + "-01T00:00:00Z");
  first.setUTCMonth(first.getUTCMonth() + count);
  return first.toISOString().slice(0, 7);
}
/** First and last day of a month such as 2026-12. */
export const monthDays = (month: string) => ({
  from: month + "-01",
  to: new Date(Date.parse(shiftMonth(month, 1) + "-01") - 86400000)
    .toISOString()
    .slice(0, 10),
});

/** API path of the expenses in the open workspace. */
export const useExpensePath = () =>
  `workspaces/${useWorkspace().id}/finance/expenses`;

export function useClaimOptions() {
  const path = useExpensePath();
  return useKept<ClaimOptions>(
    path + "/claim-options",
    useWorkspace().revision,
  );
}
export function useCategories() {
  const path = useExpensePath();
  return useKept<Categories>(path + "/categories", useWorkspace().revision);
}
