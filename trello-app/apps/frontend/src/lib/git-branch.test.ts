import { describe, expect, test } from "bun:test";

import { formatCheckoutCommand, formatIssueBranchName } from "./git-branch";

describe("git branch helpers", () => {
  test("formats issue keys and titles as readable ASCII branch names", () => {
    expect(
      formatIssueBranchName("ENG-14", "Fix WebSocket reconnect loop!"),
    ).toBe("feat/eng-14-fix-websocket-reconnect-loop");
  });

  test("normalizes punctuation, accents, and truncates the title slug", () => {
    expect(
      formatIssueBranchName(
        "éNg / 14!!",
        "Crème brûlée--- reconnect " + "x".repeat(60),
      ),
    ).toBe(`feat/eng-14-creme-brulee-reconnect-${"x".repeat(25)}`);
  });

  test("formats a checkout command", () => {
    expect(formatCheckoutCommand("feat/eng-14-fix-loop")).toBe(
      "git switch -c feat/eng-14-fix-loop",
    );
  });
});
