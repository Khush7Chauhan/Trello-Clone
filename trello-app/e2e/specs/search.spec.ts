import { randomUUID } from "node:crypto";

import { API_URL } from "../env";
import { ApiClient, expect, signUp, test } from "../fixtures";

type SearchResults = {
  boards: {
    id: string;
    title: string;
    keyPrefix: string;
    organizationId: string;
  }[];
  issues: {
    id: string;
    boardId: string;
    key: string;
    title: string;
    priority: string | null;
    sectionTitle: string;
    boardTitle: string;
  }[];
};

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

test("search finds board text and partial issue keys without exposing other workspaces", async ({
  anon,
  api,
  board,
  org,
  user,
}) => {
  const todo = board.section("TODO");
  const issues = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      api.createIssue(todo.id, `Search card ${index + 1}`),
    ),
  );

  const keyResults = await anon.get(`${API_URL}/search?q=ZEP-1`, {
    headers: authHeaders(user.token),
  });
  expect(keyResults.status()).toBe(200);
  const matchingKeys = ((await keyResults.json()) as SearchResults).issues
    .map((issue) => issue.key)
    .sort();
  expect(matchingKeys).toEqual(["ZEP-1", "ZEP-10", "ZEP-11", "ZEP-12"]);

  const describedIssue = issues.find((issue) => issue.number === 2)!;
  const descriptionQuery = `description-${randomUUID()}`;
  await api.updateIssue(describedIssue.id, { description: descriptionQuery });
  const descriptionResults = await anon.get(
    `${API_URL}/search?${new URLSearchParams({ q: descriptionQuery })}`,
    { headers: authHeaders(user.token) },
  );
  expect(
    ((await descriptionResults.json()) as SearchResults).issues.map(
      (issue) => issue.id,
    ),
  ).toEqual([describedIssue.id]);

  const boardResults = await anon.get(
    `${API_URL}/search?${new URLSearchParams({ q: board.title, orgId: org.id })}`,
    { headers: authHeaders(user.token) },
  );
  expect(
    ((await boardResults.json()) as SearchResults).boards.map(
      (result) => result.id,
    ),
  ).toEqual([board.id]);

  const stranger = await signUp(anon);
  const strangerApi = new ApiClient(anon, stranger.token);
  const privateOrg = await strangerApi.createOrganization(
    `Private ${randomUUID()}`,
  );
  const privateBoard = await strangerApi.createBoard(
    privateOrg.id,
    `Private board ${randomUUID()}`,
  );
  const privateSections = await strangerApi.getSections(privateBoard.id);
  const privateTitle = `Secret ${randomUUID()}`;
  await strangerApi.createIssue(privateSections.sections[0]!.id, privateTitle);

  const inaccessible = await anon.get(
    `${API_URL}/search?${new URLSearchParams({ q: privateTitle })}`,
    { headers: authHeaders(user.token) },
  );
  expect(inaccessible.status()).toBe(200);
  expect(await inaccessible.json()).toEqual({ boards: [], issues: [] });

  const inaccessibleOrg = await anon.get(
    `${API_URL}/search?${new URLSearchParams({ q: privateTitle, orgId: privateOrg.id })}`,
    { headers: authHeaders(user.token) },
  );
  expect(inaccessibleOrg.status()).toBe(404);
  expect((await anon.get(`${API_URL}/search?q=ZEP-1`)).status()).toBe(401);
});

test("Ctrl+K opens the palette and Enter navigates to the selected issue", async ({
  api,
  board,
  page,
}) => {
  const issue = await api.createIssue(
    board.section("TODO").id,
    `Palette result ${randomUUID()}`,
  );
  await api.updateIssue(issue.id, { priority: "HIGH" });

  await page.goto("/boards");
  await page.keyboard.press("Control+k");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole("combobox", {
    name: "Search issues and boards",
  });
  await input.fill(issue.key);

  await expect(dialog.getByText(issue.title)).toBeVisible();
  await expect(dialog.getByLabel("High priority")).toBeVisible();
  await input.press("Enter");

  await expect(page).toHaveURL(
    new RegExp(`/boards/${board.id}/issues/${issue.id}$`),
  );
  await expect(page.getByRole("heading", { name: issue.title })).toBeVisible();
});
