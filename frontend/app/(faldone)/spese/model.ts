import { useResource, useWorkspace } from "../workspace";

export type ClaimState =
  "submitted" | "approved" | "rejected" | "cancelled" | "reimbursed";
export type ExpenseState = "draft" | ClaimState;

export const stateLabels: Record<ExpenseState, string> = {
  draft: "Bozza",
  submitted: "Da approvare",
  approved: "Approvata",
  rejected: "Rifiutata",
  cancelled: "Annullata",
  reimbursed: "Rimborsata",
};
/** The same states for a group of expenses. */
export const groupLabels: Record<ExpenseState, string> = {
  draft: "Bozze",
  submitted: "Da approvare",
  approved: "Approvate",
  rejected: "Rifiutate",
  cancelled: "Annullate",
  reimbursed: "Rimborsate",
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
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    // Intl accepts decimal strings, which keeps large amounts exact.
    amount as unknown as number,
  );
export const fractionDigits = (currency: string) =>
  new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits ?? 2;

/** A saved amount the way people type it, for example 148,50. */
export function typedAmount(amount: string, currency: string) {
  const [whole, fraction = ""] = amount.split(".");
  const text = fraction.padEnd(fractionDigits(currency), "0");
  return text ? whole + "," + text : whole;
}

/** API path of the expenses in the open workspace. */
export const useExpensePath = () =>
  `workspaces/${useWorkspace().id}/finance/expenses`;

export function useClaimOptions() {
  const path = useExpensePath();
  return useResource<ClaimOptions>(
    path + "/claim-options",
    useWorkspace().revision,
  );
}
export function useCategories() {
  const path = useExpensePath();
  return useResource<Categories>(path + "/categories", useWorkspace().revision);
}
