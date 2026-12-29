/**
 * The emails the app sends, as pure functions: subject, plain text and HTML
 * from a few named inputs. No provider, no network — index.ts hands the
 * result to Resend, and the tests read it directly.
 *
 * Every mail carries a plain-text part beside the HTML, names the person or
 * workspace it is about, and links to one place. That is deliverability, not
 * decoration: a bare link in an HTML-only body from a young domain is the
 * shape spam filters are trained on.
 */
import { createHash } from "node:crypto";

export type Mail = { subject: string; text: string; html: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The name people see the app under in mail. Not "Trello": that is somebody else's brand, and filters know it. */
export const APP_NAME = "Boards";

export function inviteEmail(input: { orgName: string; invitedBy: string; link: string; expiresInDays: number }): Mail {
  const { orgName, invitedBy, link, expiresInDays } = input;
  return {
    subject: `${invitedBy} invited you to ${orgName}`,
    text: [
      `${invitedBy} has invited you to join the workspace "${orgName}" on ${APP_NAME}.`,
      ``,
      `Accept the invitation:`,
      link,
      ``,
      `The link expires in ${expiresInDays} days. If you were not expecting this, you can ignore this email.`,
    ].join("\n"),
    html:
      `<p>${escapeHtml(invitedBy)} has invited you to join the workspace <strong>${escapeHtml(orgName)}</strong> on ${APP_NAME}.</p>` +
      `<p><a href="${escapeHtml(link)}">Accept the invitation</a></p>` +
      `<p>The link expires in ${expiresInDays} days. If you were not expecting this, you can ignore this email.</p>`,
  };
}

export function passwordResetEmail(input: { link: string; expiresInMinutes: number }): Mail {
  const { link, expiresInMinutes } = input;
  return {
    subject: `Reset your ${APP_NAME} password`,
    text: [
      `Someone asked to reset the password for this ${APP_NAME} account.`,
      ``,
      `Choose a new password:`,
      link,
      ``,
      `The link expires in ${expiresInMinutes} minutes. If this was not you, ignore this email; your password stays as it is.`,
    ].join("\n"),
    html:
      `<p>Someone asked to reset the password for this ${APP_NAME} account.</p>` +
      `<p><a href="${escapeHtml(link)}">Choose a new password</a></p>` +
      `<p>The link expires in ${expiresInMinutes} minutes. If this was not you, ignore this email; your password stays as it is.</p>`,
  };
}

/**
 * Only the hash of a reset token is stored. A copy of the database then
 * cannot be turned into a set of working reset links — the same reason
 * passwords are hashed — while the token in the mail still resolves to its row.
 */
export const hashResetToken = (token: string) => createHash("sha256").update(token).digest("hex");
