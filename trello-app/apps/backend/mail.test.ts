import { describe, expect, test } from "bun:test";

import { APP_NAME, hashResetToken, inviteEmail, passwordResetEmail } from "./mail";

describe("invitation mail", () => {
  const mail = inviteEmail({
    orgName: "Zepto <Ops> & Co",
    invitedBy: "owner@example.test",
    link: "https://boards.example/accept-invite?token=abc",
    expiresInDays: 7,
  });

  test("names the inviter and the workspace in the subject", () => {
    expect(mail.subject).toBe("owner@example.test invited you to Zepto <Ops> & Co");
  });

  test("carries a plain-text part with the link, not only HTML", () => {
    expect(mail.text).toContain("https://boards.example/accept-invite?token=abc");
    expect(mail.text).toContain('"Zepto <Ops> & Co"');
    expect(mail.text).toContain("7 days");
  });

  test("escapes the workspace name in the HTML part", () => {
    expect(mail.html).toContain("Zepto &lt;Ops&gt; &amp; Co");
    expect(mail.html).not.toContain("<Ops>");
  });

  test("does not present itself as somebody else's product", () => {
    expect(APP_NAME).not.toMatch(/trello/i);
    expect(mail.subject + mail.text + mail.html).not.toMatch(/trello/i);
  });
});

describe("password reset mail", () => {
  const mail = passwordResetEmail({ link: "https://boards.example/reset-password?token=xyz", expiresInMinutes: 60 });

  test("has text and HTML parts that both carry the link and the expiry", () => {
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("https://boards.example/reset-password?token=xyz");
      expect(part).toContain("60 minutes");
    }
  });

  test("tells an uninvolved recipient that nothing changes", () => {
    expect(mail.text).toContain("If this was not you");
  });
});

describe("reset token hashing", () => {
  test("is deterministic, hex, and not the token itself", () => {
    const token = "a".repeat(64);
    expect(hashResetToken(token)).toBe(hashResetToken(token));
    expect(hashResetToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashResetToken(token)).not.toBe(token);
  });
});
