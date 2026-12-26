import type { MembershipStatus } from "../../model";
import { msg } from "../../text";
import { useResource, useWorkspace } from "../workspace";

export interface Member {
  id: string;
  name: string;
  status: MembershipStatus;
  role: "user" | "admin";
  revision: number;
  canChangeStatus: boolean;
  canOffboard?: true;
  canResetCredentials?: true;
}
export interface MemberPage {
  counts: Record<"registered" | MembershipStatus, number>;
  teams: { id: string; name: string }[];
  members: Member[];
  next: string | null;
}
export const roleLabels = { user: msg("Member"), admin: msg("Admin") };

/** The identity that sorts just before this one. */
export function previousId(id: string) {
  const digits = id.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(digits) || /^0+$/.test(digits)) return null;
  return (BigInt("0x" + digits) - BigInt(1))
    .toString(16)
    .padStart(32, "0")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/**
 * Reads one member. The directory has no single read, but it is sorted by
 * identity, so the page after the previous identity starts with this member.
 */
export function useMember(id: string) {
  const { id: workspace, revision } = useWorkspace();
  const after = previousId(id);
  const page = useResource<MemberPage>(
    after && `workspaces/${workspace}/admin/members?after=${after}`,
    revision,
  );
  const member = page.data?.members.find((other) => other.id === id);
  return {
    member,
    error: !after || (page.data && !member) ? 404 : page.error,
    retry: page.retry,
  };
}
