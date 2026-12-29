/** Per-board GitHub repository integration state and lookup helpers. */
import { prisma } from "db/client";

import { githubAppConfigured } from "./github-app";

export type IntegrationStatus = {
  provider: "GITHUB";
  connected: boolean;
  enabled: boolean;
  label: string | null;
  externalId: string | null;
  /** GitHub: also create a GitHub issue when a card is created here. */
  mirrorIssues: boolean;
  /** GitHub: false when the App credentials are missing, so writes are impossible. */
  canWrite: boolean;
  lastEventAt: string | null;
  lastError: string | null;
};

export const emptyStatus = (): IntegrationStatus => ({
  provider: "GITHUB",
  connected: false,
  enabled: false,
  label: null,
  externalId: null,
  mirrorIssues: false,
  canWrite: githubAppConfigured,
  lastEventAt: null,
  lastError: null,
});

export async function listIntegrations(boardId: string): Promise<IntegrationStatus[]> {
  const row = await prisma.boardIntegration.findUnique({
    where: { boardId_provider: { boardId, provider: "GITHUB" } },
  });
  if (!row) return [emptyStatus()];
  return [{
    provider: "GITHUB",
    connected: true,
    enabled: row.enabled,
    label: row.label,
    externalId: row.externalId,
    mirrorIssues: row.mirrorIssues,
    canWrite: githubAppConfigured && row.installationId !== null,
    lastEventAt: row.lastEventAt?.toISOString() ?? null,
    lastError: row.lastError,
  }];
}

/** "owner/repo" — GitHub's own constraint, checked before we try to bind it. */
export const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * People paste what the browser gives them, which is the repository URL, not
 * the "owner/repo" the API wants. Accept both: a bare owner/repo, or any
 * github.com URL — with or without the scheme, a trailing slash, ".git", or a
 * deeper path like /tree/main. Returns null for anything else, including URLs
 * on other hosts, which would silently never receive webhooks.
 */
export function parseRepoInput(raw: string): string | null {
  const input = raw.trim();
  if (REPO_PATTERN.test(input)) return input;

  let path: string;
  const withScheme = /^[a-z]+:\/\//i.test(input) ? input : `https://${input}`;
  try {
    const url = new URL(withScheme);
    if (url.hostname.toLowerCase() !== "github.com" && url.hostname.toLowerCase() !== "www.github.com") return null;
    path = url.pathname;
  } catch {
    return null;
  }
  const [owner, repo] = path.split("/").filter(Boolean);
  if (!owner || !repo) return null;
  const candidate = `${owner}/${repo.replace(/\.git$/i, "")}`;
  return REPO_PATTERN.test(candidate) ? candidate : null;
}

/**
 * GitHub resolves repository names case-insensitively, so "Acme/API" and
 * "acme/api" are one repository. Storing and looking up a single casing is what
 * makes "one repository, one board" an invariant instead of a convention.
 */
export const canonicalRepo = (fullName: string) => fullName.toLowerCase();

export async function connectGitHub(
  boardId: string,
  fullName: string,
  installationId: number | null,
  mirrorIssues: boolean,
) {
  const externalId = canonicalRepo(fullName);
  const existing = await prisma.boardIntegration.findUnique({
    where: { boardId_provider: { boardId, provider: "GITHUB" } },
    select: { externalId: true },
  });
  const repoChanged = existing !== null && existing.externalId !== externalId;

  await prisma.$transaction(async (tx) => {
    await tx.boardIntegration.upsert({
      where: { boardId_provider: { boardId, provider: "GITHUB" } },
      create: { boardId, provider: "GITHUB", externalId, installationId, mirrorIssues, label: externalId },
      update: {
        externalId,
        mirrorIssues,
        label: externalId,
        enabled: true,
        lastError: null,
        // A failed lookup must not erase an installation we already had: only
        // overwrite when we learned one, or when the repository itself changed.
        ...(installationId !== null || repoChanged ? { installationId } : {}),
      },
    });
    // Card ↔ issue links belong to the OLD repository. Left in place, issue #12
    // in the new repository would edit — or delete — an unrelated card.
    if (repoChanged) {
      await tx.issue.updateMany({ where: { boardId }, data: { githubNumber: null } });
    }
  });
}

/** The mirror flag on its own, so toggling it never re-runs repository binding. */
export async function setMirrorIssues(boardId: string, mirrorIssues: boolean) {
  await prisma.boardIntegration.updateMany({
    where: { boardId, provider: "GITHUB" },
    data: { mirrorIssues },
  });
}

export type RepoLink = { boardId: string; fullName: string; installationId: number | null; mirrorIssues: boolean; enabled: boolean };

/** The board a repository is bound to. Webhooks act only within this board. */
export async function boardForRepo(fullName: string): Promise<RepoLink | null> {
  const row = await prisma.boardIntegration.findUnique({
    where: { provider_externalId: { provider: "GITHUB", externalId: canonicalRepo(fullName) } },
  });
  if (!row) return null;
  return {
    boardId: row.boardId,
    fullName: row.externalId ?? canonicalRepo(fullName),
    installationId: row.installationId,
    mirrorIssues: row.mirrorIssues,
    enabled: row.enabled,
  };
}

/** The board's repository link, for outbound writes. */
export async function repoForBoard(boardId: string): Promise<RepoLink | null> {
  const row = await prisma.boardIntegration.findUnique({
    where: { boardId_provider: { boardId, provider: "GITHUB" } },
  });
  if (!row?.externalId) return null;
  return {
    boardId,
    fullName: row.externalId,
    installationId: row.installationId,
    mirrorIssues: row.mirrorIssues,
    enabled: row.enabled,
  };
}

/** Records the outcome of a GitHub interaction on the board's integration row. */
export async function recordGitHub(boardId: string, error: string | null): Promise<void> {
  await prisma.boardIntegration.updateMany({
    where: { boardId, provider: "GITHUB" },
    data: error ? { lastError: error } : { lastEventAt: new Date(), lastError: null },
  });
}

export async function disconnect(boardId: string, provider: IntegrationStatus["provider"]) {
  await prisma.$transaction(async (tx) => {
    await tx.boardIntegration.deleteMany({ where: { boardId, provider } });
    // Same reason as a re-bind: a number that outlives its repository would
    // later be matched against whatever repository is bound next.
    if (provider === "GITHUB") {
      await tx.issue.updateMany({ where: { boardId }, data: { githubNumber: null } });
    }
  });
}

export async function setEnabled(boardId: string, provider: IntegrationStatus["provider"], enabled: boolean) {
  await prisma.boardIntegration.updateMany({ where: { boardId, provider }, data: { enabled, lastError: null } });
}
