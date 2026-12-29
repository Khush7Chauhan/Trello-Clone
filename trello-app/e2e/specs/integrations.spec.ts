import type { Page } from "@playwright/test";
import { createHmac } from "node:crypto";

import { API_URL } from "../env";
import { test, expect, type ApiClient } from "../fixtures";

/**
 * The E2E stack leaves GitHub App credentials empty, so repository binding
 * never calls GitHub. These tests cover the unavailable-write state, settings,
 * repository validation, mirror toggling, and signed incoming webhooks.
 */
type IntegrationStatus = {
  provider: "GITHUB";
  connected: boolean;
  enabled: boolean;
  label: string | null;
  externalId: string | null;
  mirrorIssues: boolean;
  canWrite: boolean;
  lastEventAt: string | null;
  lastError: string | null;
};

const githubCard = (page: Page) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "GitHub", level: 2 }) });

async function readIntegrations(
  api: ApiClient,
  boardId: string,
): Promise<IntegrationStatus[]> {
  const { request, headers } = api.raw();
  const res = await request.get(`${API_URL}/board/${boardId}/integrations`, {
    headers,
  });
  if (!res.ok())
    throw new Error(
      `reading integrations failed: ${res.status()} ${await res.text()}`,
    );
  return (await res.json()) as IntegrationStatus[];
}

function githubStatus(list: IntegrationStatus[]): IntegrationStatus {
  const status = list.find((integration) => integration.provider === "GITHUB");
  if (!status)
    throw new Error(`no GitHub integration in ${JSON.stringify(list)}`);
  return status;
}

test("the integrations panel shows GitHub disconnected", async ({
  page,
  api,
  board,
}) => {
  await page.goto(`/boards/${board.id}/settings`);
  await expect(
    page.getByRole("heading", { name: "Zepto Board settings", level: 1 }),
  ).toBeVisible();

  const github = githubCard(page);
  await expect(github.getByRole("img", { name: "GitHub" })).toBeVisible();
  await expect(github.getByText("Not connected")).toBeVisible();
  await expect(
    github.getByRole("checkbox", {
      name: "Also create a GitHub issue when a card is added here",
    }),
  ).toBeChecked();
  await expect(
    github.getByRole("button", { name: "Connect repository" }),
  ).toBeDisabled();
  await expect(github.getByRole("button", { name: "Disconnect" })).toHaveCount(
    0,
  );

  const list = await readIntegrations(api, board.id);
  expect(list.map((integration) => integration.provider)).toEqual(["GITHUB"]);
  expect(githubStatus(list)).toMatchObject({
    connected: false,
    enabled: false,
    externalId: null,
    canWrite: false,
  });
});

test("binding a repository warns that the App cannot write to it", async ({
  page,
  api,
  board,
}) => {
  const typed = `E2E-${board.id}/Zepto-API`;
  const stored = typed.toLowerCase();

  await page.goto(`/boards/${board.id}/settings`);
  const github = githubCard(page);
  await github.getByLabel("Repository").fill(typed);

  const bound = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" && r.url().endsWith("/integration/github"),
  );
  await github.getByRole("button", { name: "Connect repository" }).click();
  const payload = (await (await bound).json()) as {
    warning: string | null;
    integrations: IntegrationStatus[];
  };

  expect(payload.warning).toBe(
    "GITHUB_APP_ID / GITHUB_PRIVATE_KEY are not set, so cards cannot be pushed to GitHub.",
  );
  expect(githubStatus(payload.integrations)).toMatchObject({
    connected: true,
    enabled: true,
    canWrite: false,
    mirrorIssues: true,
    externalId: stored,
  });

  await expect(
    github.getByText(
      "GITHUB_APP_ID / GITHUB_PRIVATE_KEY are not set, so cards cannot be pushed to GitHub.",
    ),
  ).toBeVisible();
  await expect(
    github.getByText(
      "The app can read events from this repository but cannot write to it",
    ),
  ).toBeVisible();
  await expect(github.getByRole("link", { name: stored })).toBeVisible();
  await expect(
    github.getByText("On — new cards open a GitHub issue"),
  ).toBeVisible();
  await expect(github.getByText("Connected", { exact: true })).toBeVisible();
});

test("toggling the mirror does not re-run repository binding", async ({
  page,
  api,
  board,
}) => {
  const repository = `e2e-${board.id}/mirror-check`;
  const { request, headers } = api.raw();
  const bound = await request.put(
    `${API_URL}/board/${board.id}/integration/github`,
    {
      headers,
      data: { repository, mirrorIssues: true },
    },
  );
  expect(bound.ok()).toBe(true);
  const paused = await request.patch(
    `${API_URL}/board/${board.id}/integration/GITHUB`,
    {
      headers,
      data: { enabled: false },
    },
  );
  expect(paused.ok()).toBe(true);

  await page.goto(`/boards/${board.id}/settings`);
  const github = githubCard(page);
  await expect(github.getByText("Paused", { exact: true })).toBeVisible();
  await expect(
    github.getByText("On — new cards open a GitHub issue"),
  ).toBeVisible();

  const writes: string[] = [];
  page.on("request", (req) => {
    const method = req.method();
    if (method !== "OPTIONS" && req.url().includes("/integration/github"))
      writes.push(`${method} ${req.url()}`);
  });

  await github.getByRole("button", { name: "Stop mirroring cards" }).click();
  await expect(github.getByText("Off — GitHub → board only")).toBeVisible();
  await expect(github.getByText("Paused", { exact: true })).toBeVisible();
  await expect(github.getByRole("link", { name: repository })).toBeVisible();

  expect(writes).toContain(
    `PATCH ${API_URL}/board/${board.id}/integration/github/mirror`,
  );
  expect(writes.filter((write) => write.startsWith("PUT"))).toEqual([]);
  expect(githubStatus(await readIntegrations(api, board.id))).toMatchObject({
    mirrorIssues: false,
    enabled: false,
    externalId: repository,
    canWrite: false,
  });
});

test("a repository that is not owner/repo is refused, not stored", async ({
  page,
  api,
  board,
}) => {
  await page.goto(`/boards/${board.id}/settings`);
  const github = githubCard(page);
  await github.getByLabel("Repository").fill("owner/repo/extra");
  await github.getByRole("button", { name: "Connect repository" }).click();
  await expect(github.getByRole("status")).toHaveText(
    'Invalid request body: Must be "owner/repo" or a github.com repository URL',
  );
  await expect(github.getByText("Not connected")).toBeVisible();

  const { request, headers } = api.raw();
  const connect = (repository: string) =>
    request.put(`${API_URL}/board/${board.id}/integration/github`, {
      headers,
      data: { repository },
    });

  for (const [repository, why] of [
    ["just-a-name", "no owner"],
    ["owner/repo/extra", "an extra path segment"],
    ["https://gitlab.com/owner/repo", "a URL on another host"],
    ["owner /repo", "a space in the owner"],
    ["owner/", "no repository name"],
    ["", "empty"],
  ] as const) {
    const res = await connect(repository);
    expect(res.status(), why).toBe(400);
    const body = (await res.json()) as {
      error: string;
      details: { fieldErrors: Record<string, string[]> };
    };
    expect(body.error, why).toBe("Invalid request body");
    expect(body.details.fieldErrors.repository?.[0], why).toBe(
      'Must be "owner/repo" or a github.com repository URL',
    );
  }

  expect(githubStatus(await readIntegrations(api, board.id)).connected).toBe(
    false,
  );
  expect((await connect(`e2e-${board.id}/pattern-check`)).ok()).toBe(true);
  expect(githubStatus(await readIntegrations(api, board.id))).toMatchObject({
    connected: true,
    externalId: `e2e-${board.id}/pattern-check`,
    canWrite: false,
  });
  expect(
    (await connect(`https://github.com/E2E-${board.id}/Pasted/tree/main`)).ok(),
  ).toBe(true);
  expect(githubStatus(await readIntegrations(api, board.id))).toMatchObject({
    connected: true,
    externalId: `e2e-${board.id}/pasted`,
    canWrite: false,
  });
});

const signed = (body: string) =>
  "sha256=" +
  createHmac("sha256", "e2e-github-webhook-secret").update(body).digest("hex");

test("deleting a card the App cannot write to leaves its GitHub issue, and says so first", async ({
  page,
  api,
  board,
}) => {
  const repository = `e2e-${board.id}/delete-check`;
  const { request, headers } = api.raw();
  expect(
    (
      await request.put(`${API_URL}/board/${board.id}/integration/github`, {
        headers,
        data: { repository },
      })
    ).ok(),
  ).toBe(true);

  const title = "Courier app crashes on launch";
  const body = JSON.stringify({
    action: "opened",
    issue: {
      number: 41,
      title,
      body: "Filed on GitHub.",
      html_url: `https://github.com/${repository}/issues/41`,
      state: "open",
      user: { login: "e2e-reporter" },
    },
    repository: { full_name: repository },
    sender: { login: "e2e-reporter", type: "User" },
  });
  const delivered = await request.post(`${API_URL}/webhooks/github`, {
    headers: {
      "content-type": "application/json",
      "x-github-event": "issues",
      "x-github-delivery": `e2e-${board.id}-41`,
      "x-hub-signature-256": signed(body),
    },
    data: body,
  });
  expect(delivered.status()).toBe(202);

  const findCard = async () =>
    (await api.getSections(board.id)).sections
      .flatMap((section) => section.issues)
      .find((issue) => issue.title === title);
  await expect.poll(async () => Boolean(await findCard())).toBe(true);
  const card = (await findCard())!;

  await page.goto(`/boards/${board.id}/issues/${card.id}`);
  await page.getByRole("button", { name: "Delete this issue" }).click();
  await expect(
    page.getByText(
      `GitHub issue #41 stays: the GitHub App cannot write to ${repository}.`,
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Yes, delete" }).click();
  await expect(
    page.getByText(
      `${card.key} was deleted. GitHub issue #41 was left as it is (GITHUB_APP_ID / GITHUB_PRIVATE_KEY are not set).`,
    ),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/issues/${card.id}$`));
  await page.getByRole("button", { name: "Back to board" }).click();
  await expect(page).toHaveURL(new RegExp(`/boards/${board.id}$`));
  expect(
    (await api.getSections(board.id)).sections.flatMap(
      (section) => section.issues,
    ),
  ).toEqual([]);
});
