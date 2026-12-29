import { getInvite } from "@/lib/api";

/** Where /accept-invite parks a token for a visitor who is not signed in yet. */
export const PENDING_INVITE_KEY = "pendingInvite";

/**
 * The parked invitation to resume after signing in or up, or null.
 *
 * Consumed on read, so one parked token cannot capture every later sign-in.
 * It leads back to the accept page only when it was issued to the account
 * that just signed in: for anyone else it is simply dropped, so an
 * invitation meant for a colleague never stands between a person and their
 * boards. The accept page parks it again if they choose to switch accounts.
 */
export async function resumableInvite(signedInEmail: string): Promise<string | null> {
  const token = localStorage.getItem(PENDING_INVITE_KEY);
  if (!token) return null;
  localStorage.removeItem(PENDING_INVITE_KEY);
  try {
    const invite = await getInvite(token);
    return invite.email.toLowerCase() === signedInEmail.toLowerCase() ? token : null;
  } catch {
    return null; // unknown or expired: nothing to resume
  }
}
