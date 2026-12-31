import express from "express";
import type { NextFunction, Request, Response } from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma, type Prisma } from "db/client";
import {
  RecentDeliveries,
  issuesEvent,
  planForIssue,
  planMoveForPullRequest,
  pullRequestEvent,
  verifyGitHubSignature,
  type CardMove,
  type IssuePlan,
} from "./github-webhook";
import {
  DEFAULT_SECTIONS,
  LABEL_COLORS,
  PRIORITIES,
  SECTION_KINDS,
  canMove,
  issueKey,
  keyPrefixFor,
  parseIssueKey,
  type IssueDto,
  type LabelDto,
  type UserRef,
} from "./board-rules";
import { mintRoomToken, publish } from "./realtime";
import {
  parseRepoInput,
  boardForRepo,
  canonicalRepo,
  connectGitHub,
  disconnect,
  listIntegrations,
  recordGitHub,
  repoForBoard,
  setEnabled,
  setMirrorIssues,
} from "./integrations";
import {
  createGitHubIssue,
  deleteGitHubIssue,
  findInstallationForRepo,
  githubAppConfigured,
  listOpenPullRequests,
  setGitHubIssueState,
} from "./github-app";

/** Fail at boot, not on the first request that needs the value. */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set. Add it to apps/backend/.env before starting.`);
    process.exit(1);
  }
  return value;
}

const JWT_SECRET = requireEnv("JWT_SECRET");
const PORT = Number(process.env.PORT ?? 3001);
const APP_URL = process.env.APP_URL ?? "http://localhost:5173";
const TOKEN_TTL = "7d";
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET;
if (!GITHUB_WEBHOOK_SECRET) {
  console.warn("GITHUB_WEBHOOK_SECRET not set — POST /webhooks/github answers 503 until it is.");
}

const POSITION_GAP = 1000;

type Role = "ADMIN" | "MEMBER";

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

declare module "http" {
  interface IncomingMessage {
    rawBody?: Buffer;
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Validate untrusted input at the boundary. Anything malformed fails as a 400. */
function parse<T extends z.ZodType>(schema: T, data: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(400, `Invalid request ${what}`, z.flattenError(result.error));
  }
  return result.data;
}

function auth(req: Request): string {
  if (!req.userId) throw new HttpError(401, "Authentication required");
  return req.userId;
}

function signToken(userId: string): string {
  return jwt.sign({ userId }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw new HttpError(401, "Missing Bearer token");

  let payload: unknown;
  try {
    payload = jwt.verify(header.slice("Bearer ".length), JWT_SECRET);
  } catch {
    throw new HttpError(401, "Invalid or expired token");
  }

  if (typeof payload !== "object" || payload === null || !("userId" in payload)) {
    throw new HttpError(401, "Malformed token payload");
  }
  const { userId } = payload;
  if (typeof userId !== "string") throw new HttpError(401, "Malformed token payload");

  req.userId = userId;
  next();
}

// ---------------------------------------------------------------------------
// Authorization
//
// Every route below answers "is this user a member of the org that owns this
// row?", not merely "is someone logged in". Without that check any signed-in
// user could read another organization's boards by guessing a uuid.
// ---------------------------------------------------------------------------

/**
 * A non-member gets 404, never 403 — a 403 would confirm that the id exists
 * and leak the shape of other organizations.
 */
async function requireMember(
  userId: string,
  orgId: string,
  opts: { admin?: boolean } = {},
): Promise<{ id: string; role: Role }> {
  const member = await prisma.member.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { id: true, role: true },
  });
  if (!member) throw new HttpError(404, "Not found");
  if (opts.admin && member.role !== "ADMIN") throw new HttpError(403, "Admin role required");
  return member;
}

/**
 * Membership resolved through the board in one statement, for the reads a
 * page fires on every open. requireMember() needs the organization id first,
 * which is a second trip to the database — and from another region every
 * trip is a fifth of a second the person waits. Answers 404 like requireMember.
 */
async function requireBoardMember(userId: string, boardId: string): Promise<{ id: string; role: Role; email: string }> {
  const member = await prisma.member.findFirst({
    where: { userId, org: { boards: { some: { id: boardId } } } },
    select: { id: true, role: true, user: { select: { email: true } } },
  });
  if (!member) throw new HttpError(404, "Not found");
  return { id: member.id, role: member.role, email: member.user.email };
}

async function orgOfBoard(boardId: string): Promise<string> {
  const board = await prisma.board.findUnique({
    where: { id: boardId },
    select: { organizationId: true },
  });
  if (!board) throw new HttpError(404, "Not found");
  return board.organizationId;
}

async function orgOfSection(sectionId: string): Promise<string> {
  const section = await prisma.section.findUnique({
    where: { id: sectionId },
    select: { board: { select: { organizationId: true } } },
  });
  if (!section) throw new HttpError(404, "Not found");
  return section.board.organizationId;
}

async function orgOfIssue(issueId: string): Promise<string> {
  const issue = await prisma.issue.findUnique({
    relationLoadStrategy: "join",
    where: { id: issueId },
    select: { section: { select: { board: { select: { organizationId: true } } } } },
  });
  if (!issue) throw new HttpError(404, "Not found");
  return issue.section.board.organizationId;
}

/** Append position: one past the last row, or the first gap if the list is empty. */
async function nextSectionPosition(boardId: string): Promise<number> {
  const last = await prisma.section.findFirst({
    where: { boardId },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  return (last?.position ?? 0) + POSITION_GAP;
}

async function nextIssuePosition(sectionId: string): Promise<number> {
  const last = await prisma.issue.findFirst({
    where: { sectionId },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  return (last?.position ?? 0) + POSITION_GAP;
}

const issueSelect = {
  id: true,
  number: true,
  title: true,
  description: true,
  position: true,
  sectionId: true,
  boardId: true,
  parentId: true,
  version: true,
  githubNumber: true,
  priority: true,
  _count: { select: { subIssues: true } },
  subIssues: {
    where: { section: { kind: "DONE" } },
    select: { section: { select: { kind: true } } },
  },
  board: { select: { keyPrefix: true } },
  assignees: { select: { user: { select: { id: true, email: true } } } },
  labels: { select: { label: { select: { id: true, name: true, color: true } } } },
} as const;

type IssueRow = Omit<IssueDto, "key" | "assignees" | "labels" | "subIssueCount" | "completedSubIssueCount"> & {
  _count: { subIssues: number };
  subIssues: { section: { kind: string | null } }[];
  board: { keyPrefix: string };
  assignees: { user: UserRef }[];
  labels: { label: LabelDto }[];
};

/** Flattens the join rows so clients get plain arrays, not `{ user: … }` wrappers. */
function toIssueDto({ board, assignees, labels, _count, subIssues, ...issue }: IssueRow): IssueDto {
  return {
    ...issue,
    key: issueKey(board.keyPrefix, issue.number),
    assignees: assignees.map((a) => a.user),
    labels: labels.map((l) => l.label),
    subIssueCount: _count.subIssues,
    completedSubIssueCount: subIssues.filter((child) => child.section.kind === "DONE").length,
  };
}

type IssueActivityType =
  | "CREATED"
  | "MOVED"
  | "PRIORITY_CHANGED"
  | "ASSIGNEE_ADDED"
  | "ASSIGNEE_REMOVED"
  | "LABEL_ADDED"
  | "LABEL_REMOVED"
  | "GITHUB_SYNCED";

async function recordActivity(
  txOrDb: Pick<typeof prisma, "issueActivity">,
  input: {
    issueId: string;
    actorId: string | null;
    type: IssueActivityType;
    metadata: Prisma.InputJsonObject;
  },
): Promise<void> {
  await txOrDb.issueActivity.create({ data: input });
}

/** Boards created before columns had kinds get the five defaults on first read. */
async function ensureDefaultSections(boardId: string): Promise<void> {
  const kinded = await prisma.section.count({ where: { boardId, kind: { not: null } } });
  if (kinded > 0) return;
  // Appended after any existing custom columns so positions never collide.
  const start = await nextSectionPosition(boardId);
  await prisma.section.createMany({
    data: DEFAULT_SECTIONS.map((s, i) => ({ boardId, title: s.title, kind: s.kind, position: start + i * POSITION_GAP })),
    skipDuplicates: true,
  });
}

/** ZEP, then ZEP2, ZEP3… so two boards in one organization never share card keys. */
async function uniqueKeyPrefix(orgId: string, title: string): Promise<string> {
  const base = keyPrefixFor(title);
  const boards = await prisma.board.findMany({ where: { organizationId: orgId }, select: { keyPrefix: true } });
  const taken = new Set(boards.map((b) => b.keyPrefix));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    if (!taken.has(`${base}${n}`)) return `${base}${n}`;
  }
}

/**
 * The one place a card is created, whether a person added it or a GitHub issue
 * arrived. One UPDATE hands out the next number, and its row lock serializes
 * creates per board so the position read cannot tie.
 */
async function createCard(input: {
  boardId: string;
  sectionId: string;
  title: string;
  description: string | null;
  parentId?: string | null;
  githubNumber?: number;
  actorId: string | null;
  source: "user" | "github";
}): Promise<IssueDto> {
  // The counter update takes the board's row lock, so creates on one board
  // serialize. A same-section position tie is ordered by issue number.
  type Row = {
    id: string;
    number: number;
    title: string;
    description: string | null;
    position: number;
    sectionId: string;
    boardId: string;
    parentId: string | null;
    version: number;
    githubNumber: number | null;
    priority: IssueDto["priority"];
    keyPrefix: string;
  };
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Board" WHERE id = ${input.boardId} FOR UPDATE`;
    if (input.parentId) await validateSubIssueParent(tx, input.parentId, input.boardId);
    const [row] = await tx.$queryRaw<Row[]>`
      WITH counter AS (
        UPDATE "Board" SET "issueCounter" = "issueCounter" + 1
        WHERE id = ${input.boardId}
        RETURNING "issueCounter", "keyPrefix"
      ), last AS (
        SELECT COALESCE(MAX(position), 0) AS position FROM "Issue" WHERE "sectionId" = ${input.sectionId}
      ), inserted AS (
        INSERT INTO "Issue" (id, "sectionId", "boardId", "parentId", number, title, description, "githubNumber", position, version)
        SELECT gen_random_uuid()::text, ${input.sectionId}::text, ${input.boardId}::text,
               ${input.parentId ?? null}::text, counter."issueCounter", ${input.title}::text, ${input.description}::text, ${input.githubNumber ?? null}::int,
               last.position + ${POSITION_GAP}::double precision, 0
        FROM counter, last
        RETURNING id, "sectionId", "boardId", "parentId", number, title, description, "githubNumber", position, version, priority
      )
      SELECT inserted.*, counter."keyPrefix" FROM inserted, counter
    `;
    if (!row) throw new HttpError(404, "Not found"); // the board is gone
    const { keyPrefix, ...issue } = row;
    const created = {
      ...issue,
      key: issueKey(keyPrefix, issue.number),
      assignees: [],
      labels: [],
      subIssueCount: 0,
      completedSubIssueCount: 0,
    };
    await recordActivity(tx, {
      issueId: created.id,
      actorId: input.actorId,
      type: "CREATED",
      metadata: { source: input.source, githubNumber: input.githubNumber ?? null },
    });
    if (input.source === "github") {
      await recordActivity(tx, {
        issueId: created.id,
        actorId: null,
        type: "GITHUB_SYNCED",
        metadata: { githubAction: "opened", githubNumber: input.githubNumber ?? created.number, githubType: "issue" },
      });
    }
    return created;
  });
}

async function validateSubIssueParent(
  tx: Prisma.TransactionClient,
  parentId: string,
  boardId: string,
  issueId?: string,
): Promise<void> {
  if (parentId === issueId) throw new HttpError(400, "An issue cannot be its own parent");
  const parent = await tx.issue.findUnique({
    where: { id: parentId },
    select: { boardId: true, parentId: true },
  });
  if (!parent) throw new HttpError(400, "Parent issue does not exist");
  if (parent.boardId !== boardId) throw new HttpError(400, "Parent issue must belong to the same board");
  if (parent.parentId !== null) throw new HttpError(400, "Sub-issues cannot have their own sub-issues");
}

/**
 * The one place an issue changes column. Users go through the transition table;
 * automation (GitHub) may jump straight to Review or Done.
 */
async function moveIssueTo(
  issueId: string,
  sectionId: string,
  opts: {
    position?: number;
    enforceRules: boolean;
    actorId?: string | null;
    githubSync?: { githubAction: string; githubNumber: number; githubType: "issue" | "pull_request" };
    /**
     * The GitHub issue number whose event caused this move. Only that issue's
     * own state is left alone; a move caused by a *pull request* still closes
     * the linked issue, which is the whole point of merging.
     */
    echoOfIssue?: number;
  },
): Promise<IssueDto> {
  const [issue, target] = await Promise.all([
    prisma.issue.findUnique({
      relationLoadStrategy: "join",
      where: { id: issueId },
      select: { ...issueSelect, section: { select: { kind: true, title: true } } },
    }),
    prisma.section.findUnique({ where: { id: sectionId }, select: { boardId: true, kind: true, title: true } }),
  ]);
  if (!issue || !target) throw new HttpError(404, "Not found");
  if (issue.boardId !== target.boardId) throw new HttpError(400, "Cannot move an issue to another board");
  if (opts.enforceRules && !canMove(issue.section.kind, target.kind)) {
    throw new HttpError(409, `Cannot move a card from ${issue.section.title} to ${target.title}`);
  }

  const position = opts.position ?? (await nextIssuePosition(sectionId));
  // Guarded write: it only lands if the card is still where the check saw it,
  // so two racing moves cannot combine into a transition the table forbids.
  const updated = await prisma.$transaction(async (tx) => {
    const { count } = await tx.issue.updateMany({
      where: { id: issueId, sectionId: issue.sectionId },
      data: { sectionId, position, version: { increment: 1 } },
    });
    if (count === 0) throw new HttpError(409, "The card was moved by someone else — reload and try again");

    if (issue.sectionId !== sectionId) {
      await recordActivity(tx, {
        issueId,
        actorId: opts.actorId ?? null,
        type: "MOVED",
        metadata: {
          fromSection: issue.section.title,
          toSection: target.title,
          fromSectionId: issue.sectionId,
          toSectionId: sectionId,
        },
      });
    }
    if (opts.githubSync) {
      await recordActivity(tx, {
        issueId,
        actorId: null,
        type: "GITHUB_SYNCED",
        metadata: opts.githubSync,
      });
    }

    return toIssueDto(
      await tx.issue.findUniqueOrThrow({
        relationLoadStrategy: "join",
        where: { id: issueId },
        select: issueSelect,
      }),
    );
  });
  publish(updated.boardId, { type: "issue_moved", issue: updated });
  await publishParentProgress(issue.parentId);
  if (issue.sectionId !== sectionId) {
    // Dragging a mirrored card into Done closes its GitHub issue (and out of
    // Done, back into a workflow column, reopens it). Two guards: the event
    // that came from this very issue is not echoed back, and a move into a
    // custom column says nothing about whether the work is done.
    const crossesDone = target.kind === "DONE" || (issue.section.kind === "DONE" && target.kind !== null);
    if (updated.githubNumber !== null && updated.githubNumber !== opts.echoOfIssue && crossesDone) {
      void syncGitHubIssueState(updated, target.kind === "DONE" ? "closed" : "open");
    }
  }
  return updated;
}

/** Mirrors a card's Done/not-Done state onto its GitHub issue. */
async function syncGitHubIssueState(issue: IssueDto, state: "open" | "closed"): Promise<void> {
  if (issue.githubNumber === null) return;
  try {
    const link = await repoForBoard(issue.boardId);
    if (!link?.enabled || !link.mirrorIssues || link.installationId === null) return;
    await setGitHubIssueState(link.installationId, link.fullName, issue.githubNumber, state);
    await recordGitHub(issue.boardId, null);
    console.log(`[github] ${issue.key} → issue #${issue.githubNumber} ${state}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordGitHub(issue.boardId, `Updating GitHub issue #${issue.githubNumber} failed: ${message}`).catch(() => {});
    console.error(`[github] ${issue.key}: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const credentials = z.object({
  email: z.email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

const roleSchema = z.enum(["ADMIN", "MEMBER"]);
const title = z.string().min(1).max(200);

const orgIdParam = z.object({ orgId: z.uuid() });
const boardIdParam = z.object({ boardId: z.uuid() });
const sectionIdParam = z.object({ sectionId: z.uuid() });
const issueIdParam = z.object({ issueId: z.uuid() });
const commentIdParam = z.object({ commentId: z.uuid() });

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = express();
app.use(cors({ origin: APP_URL }));
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// --- Auth -------------------------------------------------------------------

app.post("/signup", async (req, res) => {
  const { email, password } = parse(credentials, req.body, "body");

  const user = await prisma.user.create({
    // Bun.password.hash is argon2id by default — no bcrypt dependency needed.
    data: { email, passwordHash: await Bun.password.hash(password) },
    select: { id: true, email: true },
  });

  res.status(201).json({ token: signToken(user.id), user });
});

app.post("/signin", async (req, res) => {
  const { email, password } = parse(credentials, req.body, "body");

  const user = await prisma.user.findUnique({ where: { email } });
  // One message for both failure modes, so this endpoint cannot be used to
  // enumerate which email addresses have accounts.
  if (!user || !(await Bun.password.verify(password, user.passwordHash))) {
    throw new HttpError(401, "Invalid email or password");
  }

  res.json({ token: signToken(user.id), user: { id: user.id, email: user.email } });
});

app.get("/me", requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: auth(req) },
    select: {
      id: true,
      email: true,
      memberships: {
        select: { role: true, org: { select: { id: true, name: true, description: true } } },
      },
    },
  });
  if (!user) throw new HttpError(404, "Not found");

  res.json({
    id: user.id,
    email: user.email,
    organizations: user.memberships.map((m) => ({ ...m.org, role: m.role })),
  });
});

// --- Organizations ----------------------------------------------------------

app.post("/organization", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { name, description } = parse(
    z.object({ name: title, description: z.string().max(2000).optional() }),
    req.body,
    "body",
  );

  // Nested create: the org and its creator's ADMIN membership land in one
  // transaction, so an org can never exist with nobody able to administer it.
  const org = await prisma.organization.create({
    data: { name, description, members: { create: { userId, role: "ADMIN" } } },
    select: { id: true, name: true, description: true },
  });

  res.status(201).json({ ...org, role: "ADMIN" satisfies Role });
});

app.get("/organization", requireAuth, async (req, res) => {
  const rows = await prisma.member.findMany({
    where: { userId: auth(req) },
    select: { role: true, org: { select: { id: true, name: true, description: true } } },
  });
  res.json(rows.map((r) => ({ ...r.org, role: r.role })));
});

app.get("/organization/:orgId/members", requireAuth, async (req, res) => {
  const { orgId } = parse(orgIdParam, req.params, "URL parameters");
  // Side by side, not in sequence; a refused membership discards the list.
  const [, members] = await Promise.all([
    requireMember(auth(req), orgId),
    prisma.member.findMany({
      where: { orgId },
      select: { id: true, role: true, user: { select: { id: true, email: true } } },
    }),
  ]);
  res.json(members);
});

app.delete("/organization/:orgId", requireAuth, async (req, res) => {
  const { orgId } = parse(orgIdParam, req.params, "URL parameters");
  await requireMember(auth(req), orgId, { admin: true });

  // Cascades through members, boards, sections, issues and comments.
  await prisma.organization.delete({ where: { id: orgId } });
  res.status(204).end();
});

// --- Invitations and membership --------------------------------------------

app.post("/invite", requireAuth, async (req, res) => {
  const { email, orgId, role } = parse(
    z.object({ email: z.email(), orgId: z.uuid(), role: roleSchema.default("MEMBER") }),
    req.body,
    "body",
  );
  await requireMember(auth(req), orgId, { admin: true });

  const invitee = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (invitee) {
    const existing = await prisma.member.findUnique({
      where: { userId_orgId: { userId: invitee.id, orgId } },
      select: { id: true },
    });
    if (existing) throw new HttpError(409, "That user is already a member of this organization");
  }

  const invite = await prisma.invite.create({
    // 32 random bytes: the token is the only secret protecting /accept.
    data: {
      email,
      orgId,
      role,
      token: randomBytes(32).toString("hex"),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    },
    select: { id: true, email: true, role: true, expiresAt: true, token: true },
  });

  const link = `${APP_URL}/accept-invite?token=${invite.token}`;

  res.status(201).json({
    id: invite.id,
    email: invite.email,
    role: invite.role,
    expiresAt: invite.expiresAt,
    link,
    token: invite.token,
  });
});

/**
 * What an invitation link is about, so the page it lands on can name the
 * workspace and offer exactly one door: create an account for that address,
 * or sign in to the one it already has. Public — the token is the credential,
 * as it is for /accept — and it changes nothing.
 */
app.get("/invite/:token", async (req, res) => {
  const { token } = parse(z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) }), req.params, "URL parameters");
  const invite = await prisma.invite.findUnique({
    where: { token },
    select: { email: true, expiresAt: true, acceptedAt: true, org: { select: { name: true } } },
  });
  if (!invite) throw new HttpError(404, "Invitation not found");
  const account = await prisma.user.findFirst({
    where: { email: { equals: invite.email, mode: "insensitive" } },
    select: { id: true },
  });
  res.json({
    email: invite.email,
    orgName: invite.org.name,
    hasAccount: account !== null,
    accepted: invite.acceptedAt !== null,
    expired: invite.expiresAt < new Date(),
  });
});

app.post("/accept", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { token } = parse(z.object({ token: z.string().min(1) }), req.body, "body");

  const invite = await prisma.invite.findUnique({ where: { token } });
  if (!invite) throw new HttpError(404, "Invitation not found");
  if (invite.acceptedAt) throw new HttpError(409, "That invitation has already been used");
  if (invite.expiresAt < new Date()) throw new HttpError(410, "That invitation has expired");

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) throw new HttpError(404, "Not found");

  // The invite is bound to the address it was issued to: forwarding the link
  // to someone else does not let them redeem it.
  if (user.email.toLowerCase() !== invite.email.toLowerCase()) {
    throw new HttpError(403, "This invitation was issued to a different email address");
  }

  const member = await prisma.$transaction(async (tx) => {
    // Guarded write: claim the invite by updating only rows still unaccepted
    // and checking the row count. Two concurrent accepts, one winner.
    const claimed = await tx.invite.updateMany({
      where: { id: invite.id, acceptedAt: null },
      data: { acceptedAt: new Date() },
    });
    if (claimed.count === 0) throw new HttpError(409, "That invitation has already been used");

    return tx.member.create({
      data: { userId, orgId: invite.orgId, role: invite.role },
      select: { id: true, role: true, orgId: true },
    });
  });

  res.status(201).json(member);
});

app.delete("/membership", requireAuth, async (req, res) => {
  const callerId = auth(req);
  const { userId, orgId } = parse(
    z.object({ userId: z.uuid(), orgId: z.uuid() }),
    req.body,
    "body",
  );

  const caller = await requireMember(callerId, orgId);
  // Anyone may remove themselves; removing someone else requires ADMIN.
  if (userId !== callerId && caller.role !== "ADMIN") {
    throw new HttpError(403, "Admin role required");
  }

  const target = await prisma.member.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { id: true, role: true },
  });
  if (!target) throw new HttpError(404, "Not found");

  if (target.role === "ADMIN") {
    const admins = await prisma.member.count({ where: { orgId, role: "ADMIN" } });
    // Refuse to strand an organization with nobody able to administer it.
    if (admins <= 1) throw new HttpError(409, "Cannot remove the last admin of an organization");
  }

  await prisma.member.delete({ where: { id: target.id } });
  res.status(204).end();
});

// --- Boards -----------------------------------------------------------------

app.get("/search", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { q, orgId } = parse(
    z.object({ q: z.string().trim().min(1).max(100), orgId: z.uuid().optional() }),
    req.query,
    "query",
  );

  if (orgId) await requireMember(userId, orgId);

  const accessibleBoardWhere = {
    ...(orgId ? { organizationId: orgId } : {}),
    organization: { members: { some: { userId } } },
  };
  const keyMatch = /^([A-Z][A-Z0-9]*)(?:-(\d*))?$/i.exec(q);
  const keyBoardWhere = keyMatch
    ? {
        ...accessibleBoardWhere,
        keyPrefix:
          keyMatch[2] === undefined
            ? { startsWith: keyMatch[1]!, mode: "insensitive" as const }
            : { equals: keyMatch[1]!, mode: "insensitive" as const },
      }
    : null;
  const numberPrefix = keyMatch?.[2];
  const numberKeyMatches =
    keyBoardWhere && numberPrefix && !numberPrefix.startsWith("0") && numberPrefix.length <= 10
      ? Array.from({ length: 11 - numberPrefix.length }, (_, digits) => {
          const scale = 10 ** digits;
          const minimum = Number(numberPrefix) * scale;
          return { gte: minimum, lte: Math.min(minimum + scale - 1, 2_147_483_647) };
        })
          .filter(({ gte }) => gte <= 2_147_483_647)
          .map((number) => ({ number, board: keyBoardWhere }))
      : [];
  const issueMatches = [
    { title: { contains: q, mode: "insensitive" as const } },
    { description: { contains: q, mode: "insensitive" as const } },
    ...(keyBoardWhere
      ? numberPrefix === undefined || numberPrefix === ""
        ? [{ board: keyBoardWhere }]
        : numberKeyMatches
      : []),
  ];

  const [boards, issueRows] = await Promise.all([
    prisma.board.findMany({
      where: {
        ...accessibleBoardWhere,
        OR: [
          { title: { contains: q, mode: "insensitive" } },
          { keyPrefix: { contains: q, mode: "insensitive" } },
        ],
      },
      orderBy: [{ title: "asc" }, { id: "asc" }],
      take: 10,
      select: { id: true, title: true, keyPrefix: true, organizationId: true },
    }),
    prisma.issue.findMany({
      where: { board: accessibleBoardWhere, OR: issueMatches },
      orderBy: [{ number: "desc" }, { id: "asc" }],
      take: 20,
      select: {
        id: true,
        boardId: true,
        number: true,
        title: true,
        priority: true,
        section: { select: { title: true } },
        board: { select: { keyPrefix: true, title: true } },
      },
    }),
  ]);

  res.json({
    boards,
    issues: issueRows.map(({ number, section, board, ...issue }) => ({
      ...issue,
      key: issueKey(board.keyPrefix, number),
      sectionTitle: section.title,
      boardTitle: board.title,
    })),
  });
});

// --- My issues --------------------------------------------------------------

app.get("/my-issues", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { priority, kind, boardId } = parse(
    z.object({
      priority: z.enum(PRIORITIES).optional(),
      kind: z.enum(SECTION_KINDS).optional(),
      boardId: z.uuid().optional(),
    }),
    req.query,
    "query",
  );

  const issues = await prisma.issue.findMany({
    relationLoadStrategy: "join",
    where: {
      assignees: { some: { userId } },
      // Membership is workspace-scoped and checked live: losing the
      // organization closes every board in it, and its cards here too.
      board: {
        organization: { members: { some: { userId } } },
        ...(boardId ? { id: boardId } : {}),
      },
      ...(priority ? { priority } : {}),
      ...(kind ? { section: { kind } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      number: true,
      title: true,
      priority: true,
      createdAt: true,
      parentId: true,
      _count: { select: { subIssues: true } },
      subIssues: {
        where: { section: { kind: "DONE" } },
        select: { section: { select: { kind: true } } },
      },
      board: {
        select: {
          id: true,
          title: true,
          keyPrefix: true,
          organization: { select: { id: true, name: true } },
        },
      },
      section: { select: { id: true, title: true, kind: true } },
      labels: { select: { label: { select: { id: true, name: true, color: true } } } },
    },
  });

  res.json(
    issues.map(({ number, board, labels, _count, subIssues, ...issue }) => ({
      ...issue,
      key: issueKey(board.keyPrefix, number),
      board: { id: board.id, title: board.title, keyPrefix: board.keyPrefix },
      organization: board.organization,
      labels: labels.map((l) => l.label),
      subIssueCount: _count.subIssues,
      completedSubIssueCount: subIssues.filter((child) => child.section.kind === "DONE").length,
    })),
  );
});

app.get("/boards", requireAuth, async (req, res) => {
  const { orgId } = parse(orgIdParam, req.query, "query");
  await requireMember(auth(req), orgId);

  const boards = await prisma.board.findMany({
    where: { organizationId: orgId },
    select: { id: true, title: true, organizationId: true },
  });
  res.json(boards);
});

app.post("/boards", requireAuth, async (req, res) => {
  const body = parse(z.object({ orgId: z.uuid(), title }), req.body, "body");
  await requireMember(auth(req), body.orgId);

  // (organizationId, keyPrefix) is unique in the database; when two same-title
  // boards are created at once the loser re-reads and takes the next suffix.
  let board;
  for (let attempt = 0; ; attempt++) {
    try {
      board = await prisma.board.create({
        data: {
          title: body.title,
          organizationId: body.orgId,
          keyPrefix: await uniqueKeyPrefix(body.orgId, body.title),
          sections: {
            create: DEFAULT_SECTIONS.map((s, i) => ({ title: s.title, kind: s.kind, position: (i + 1) * POSITION_GAP })),
          },
        },
        select: { id: true, title: true, organizationId: true, keyPrefix: true },
      });
      break;
    } catch (err) {
      if (!isPrismaError(err, "P2002") || attempt >= 3) throw err;
    }
  }
  res.status(201).json(board);
});

app.put("/board/:boardId", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  const body = parse(z.object({ title }), req.body, "body");
  await requireMember(auth(req), await orgOfBoard(boardId));

  const board = await prisma.board.update({
    where: { id: boardId },
    data: { title: body.title },
    select: { id: true, title: true, organizationId: true },
  });
  res.json(board);
});

app.delete("/board/:boardId", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  await requireMember(auth(req), await orgOfBoard(boardId), { admin: true });

  await prisma.board.delete({ where: { id: boardId } });
  res.status(204).end();
});

// --- Sections ---------------------------------------------------------------

/** Columns returned by the section write routes and echoed over the socket relay. */
const sectionSelect = {
  id: true,
  title: true,
  kind: true,
  boardId: true,
  position: true,
  wipLimit: true,
} as const;

/** Soft warning only: 1–100 whole cards, or null to clear the limit. */
const wipLimitSchema = z.number().int().min(1).max(100).nullable();

/** The whole board as one statement: columns, their cards, and each card's relations, joined. */
const loadSections = (boardId: string) =>
  prisma.section.findMany({
    relationLoadStrategy: "join",
    where: { boardId },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: {
      id: true,
      title: true,
      kind: true,
      position: true,
      wipLimit: true,
      issues: { orderBy: [{ position: "asc" }, { number: "asc" }], select: issueSelect },
    },
  });

app.get("/sections", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { boardId } = parse(boardIdParam, req.query, "query");

  // Membership and the board load side by side — nothing is sent until the
  // membership check has passed, and a refusal discards the load. The member
  // row carries the email the roomToken needs, so that is not a third trip.
  const [me, loaded] = await Promise.all([requireBoardMember(userId, boardId), loadSections(boardId)]);
  // A board from before the default columns existed grows them on first open;
  // every other board skips the check entirely.
  let sections = loaded;
  if (!sections.some((s) => s.kind !== null)) {
    await ensureDefaultSections(boardId);
    sections = await loadSections(boardId);
  }
  // The token carries the caller's identity so board presence shows real
  // users (the "random id" placeholder in the old socket server is gone).
  res.json({
    roomToken: mintRoomToken(boardId, { id: userId, email: me.email }),
    sections: sections.map((s) => ({ ...s, issues: s.issues.map(toIssueDto) })),
  });
});

app.post("/section", requireAuth, async (req, res) => {
  const body = parse(
    z.object({ boardId: z.uuid(), title, wipLimit: wipLimitSchema.optional() }),
    req.body,
    "body",
  );
  await requireMember(auth(req), await orgOfBoard(body.boardId));

  const section = await prisma.section.create({
    data: {
      boardId: body.boardId,
      title: body.title,
      position: await nextSectionPosition(body.boardId),
      wipLimit: body.wipLimit ?? null,
    },
    select: sectionSelect,
  });
  publish(section.boardId, { type: "section_added", section });
  res.status(201).json(section);
});

app.put("/section/:sectionId", requireAuth, async (req, res) => {
  const { sectionId } = parse(sectionIdParam, req.params, "URL parameters");
  const body = parse(
    z
      .object({
        title: title.optional(),
        position: z.number().optional(),
        wipLimit: wipLimitSchema.optional(),
      })
      .refine((v) => v.title !== undefined || v.position !== undefined || v.wipLimit !== undefined, {
        message: "Provide at least one of title, position or wipLimit",
      }),
    req.body,
    "body",
  );
  await requireMember(auth(req), await orgOfSection(sectionId));

  const section = await prisma.section.update({
    where: { id: sectionId },
    data: { title: body.title, position: body.position, wipLimit: body.wipLimit },
    select: sectionSelect,
  });
  publish(section.boardId, { type: "section_updated", section });
  res.json(section);
});

app.delete("/section/:sectionId", requireAuth, async (req, res) => {
  const { sectionId } = parse(sectionIdParam, req.params, "URL parameters");
  await requireMember(auth(req), await orgOfSection(sectionId));

  const section = await prisma.section.findUnique({ where: { id: sectionId }, select: { kind: true, boardId: true } });
  if (!section) throw new HttpError(404, "Not found");
  // The five workflow columns are the contract the automation depends on.
  if (section.kind !== null) throw new HttpError(409, "Default columns cannot be deleted");

  const removedIssues = await prisma.issue.findMany({
    where: { sectionId },
    select: { id: true, parentId: true },
  });
  const parentIds = [...new Set(removedIssues.flatMap((issue) => (issue.parentId ? [issue.parentId] : [])))];
  const deletedParentIds = removedIssues.filter((issue) => issue.parentId === null).map((issue) => issue.id);
  const detachedChildren = deletedParentIds.length
    ? await prisma.issue.findMany({
        where: { parentId: { in: deletedParentIds }, sectionId: { not: sectionId } },
        select: { id: true },
      })
    : [];

  // Cascades to the issues in the column.
  await prisma.section.delete({ where: { id: sectionId } });
  publish(section.boardId, { type: "section_deleted", sectionId });
  await Promise.all(parentIds.map(publishParentProgress));
  await Promise.all(detachedChildren.map((child) => publishIssue(child.id)));
  res.status(204).end();
});


app.get("/issues", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { sectionId, boardId } = parse(
    z
      .object({ sectionId: z.uuid().optional(), boardId: z.uuid().optional() })
      .refine((q) => Boolean(q.sectionId) !== Boolean(q.boardId), {
        message: "Provide exactly one of sectionId or boardId",
      }),
    req.query,
    "query",
  );

  if (sectionId !== undefined) {
    await requireMember(userId, await orgOfSection(sectionId));
    const rows = await prisma.issue.findMany({
      relationLoadStrategy: "join",
      where: { sectionId },
      orderBy: [{ position: "asc" }, { number: "asc" }],
      select: issueSelect,
    });
    res.json(rows.map(toIssueDto));
    return;
  }

  if (boardId !== undefined) {
    await requireMember(userId, await orgOfBoard(boardId));
    const rows = await prisma.issue.findMany({
      relationLoadStrategy: "join",
      where: { boardId },
      orderBy: [{ section: { position: "asc" } }, { position: "asc" }, { number: "asc" }],
      select: issueSelect,
    });
    res.json(rows.map(toIssueDto));
    return;
  }

  throw new HttpError(400, "Provide exactly one of sectionId or boardId");
});

app.post("/issue", requireAuth, async (req, res) => {
  const userId = auth(req);
  const body = parse(
    z.object({
      sectionId: z.uuid(),
      title,
      description: z.string().max(10_000).optional(),
      parentId: z.uuid().nullable().optional(),
    }),
    req.body,
    "body",
  );
  // One statement: the section, and that the caller belongs to its workspace.
  // Answers 404 for a non-member, as requireMember does.
  const section = await prisma.section.findFirst({
    where: { id: body.sectionId, board: { organization: { members: { some: { userId } } } } },
    select: { boardId: true },
  });
  if (!section) throw new HttpError(404, "Not found");

  const issue = await createCard({
    boardId: section.boardId,
    sectionId: body.sectionId,
    title: body.title,
    description: body.description ?? null,
    parentId: body.parentId,
    actorId: userId,
    source: "user",
  });
  publish(issue.boardId, { type: "issue_added", issue });
  await publishParentProgress(issue.parentId);
  // If the board mirrors to GitHub, the issue is created there too. Off the
  // response path: the card already exists, and GitHub must not delay it.
  void mirrorCardToGitHub(issue);
  res.status(201).json(issue);
});

/**
 * Creates the GitHub issue for a new card when the board is bound to a
 * repository with mirroring on. The resulting `issues.opened` webhook finds the
 * card already carrying this number and updates it instead of duplicating it.
 */
async function mirrorCardToGitHub(issue: IssueDto): Promise<void> {
  try {
    const link = await repoForBoard(issue.boardId);
    if (!link?.enabled || !link.mirrorIssues || link.installationId === null) return;

    const created = await createGitHubIssue(link.installationId, link.fullName, {
      title: issue.title,
      body: `${issue.description ?? ""}\n\n---\nTracked as **${issue.key}** on ${APP_URL}/boards/${issue.boardId}`.trim(),
    });
    // GitHub may deliver issues.opened before this write lands. Claiming the
    // number only while the card is still unlinked makes the two orders agree.
    const { count } = await prisma.$transaction(async (tx) => {
      const result = await tx.issue.updateMany({
        where: { id: issue.id, githubNumber: null },
        data: { githubNumber: created.number, version: { increment: 1 } },
      });
      if (result.count > 0) {
        await recordActivity(tx, {
          issueId: issue.id,
          actorId: null,
          type: "GITHUB_SYNCED",
          metadata: { githubAction: "created", githubNumber: created.number, githubType: "issue" },
        });
      }
      return result;
    });
    if (count === 0) {
      console.log(`[github] ${issue.key} was already linked while creating issue #${created.number} — left as is`);
      return;
    }
    await publishIssue(issue.id); // publishes the linked card to open boards
    await recordGitHub(issue.boardId, null);
    console.log(`[github] ${issue.key} → created issue #${created.number} in ${link.fullName}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordGitHub(issue.boardId, `Creating the GitHub issue failed: ${message}`).catch(() => {});
    console.error(`[github] mirroring ${issue.key} failed:`, message);
  }
}

app.put("/issue/move", requireAuth, async (req, res) => {
  const userId = auth(req);
  const body = parse(
    z.object({ issueId: z.uuid(), sectionId: z.uuid(), position: z.number().optional() }),
    req.body,
    "body",
  );

  await requireMember(userId, await orgOfIssue(body.issueId));
  res.json(
    await moveIssueTo(body.issueId, body.sectionId, {
      position: body.position,
      enforceRules: true,
      actorId: userId,
    }),
  );
});

app.post("/issue/:issueId/start-work", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const userId = auth(req);

  const result = await prisma.$transaction(async (tx) => {
    const issue = await tx.issue.findFirst({
      where: { id: issueId, board: { organization: { members: { some: { userId } } } } },
      select: {
        boardId: true,
        parentId: true,
        sectionId: true,
        section: { select: { kind: true, title: true } },
        assignees: { where: { userId }, select: { id: true } },
      },
    });
    if (!issue) throw new HttpError(404, "Not found");

    const assigned = issue.assignees.length === 0;
    if (assigned) {
      await tx.issueMapping.upsert({
        where: { userId_issueId: { userId, issueId } },
        create: { userId, issueId },
        update: {},
      });
      const actor = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
      await recordActivity(tx, {
        issueId,
        actorId: userId,
        type: "ASSIGNEE_ADDED",
        metadata: { targetEmail: actor.email, targetId: userId },
      });
    }

    const inProgress = await tx.section.findFirst({
      where: { boardId: issue.boardId, kind: "INPROGRESS" },
      select: { id: true, kind: true, title: true },
    });
    let moved = false;
    if (inProgress && issue.sectionId !== inProgress.id && canMove(issue.section.kind, inProgress.kind)) {
      const last = await tx.issue.findFirst({
        where: { sectionId: inProgress.id },
        orderBy: { position: "desc" },
        select: { position: true },
      });
      const update = await tx.issue.updateMany({
        where: { id: issueId, sectionId: issue.sectionId },
        data: {
          sectionId: inProgress.id,
          position: (last?.position ?? 0) + POSITION_GAP,
          version: { increment: 1 },
        },
      });
      if (update.count === 0) throw new HttpError(409, "The card was moved by someone else — reload and try again");
      await recordActivity(tx, {
        issueId,
        actorId: userId,
        type: "MOVED",
        metadata: {
          fromSection: issue.section.title,
          toSection: inProgress.title,
          fromSectionId: issue.sectionId,
          toSectionId: inProgress.id,
        },
      });
      moved = true;
    }

    const updated = toIssueDto(
      await tx.issue.findUniqueOrThrow({
        relationLoadStrategy: "join",
        where: { id: issueId },
        select: issueSelect,
      }),
    );
    return { issue: updated, moved, assigned };
  });

  publish(result.issue.boardId, {
    type: result.moved ? "issue_moved" : "issue_updated",
    issue: result.issue,
  });
  await publishParentProgress(result.issue.parentId);
  res.json(result);
});

/**
 * Everything the issue detail page shows, in one request and one statement.
 * Membership is a condition on the row rather than a query before it, the
 * repository link rides along as a relation, and the relations come back as
 * a join instead of one statement each. This route runs on every card click,
 * and each trip to the database is paid in full by the person waiting.
 */
app.get("/issue/:issueId", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");

  const issue = await prisma.issue.findFirst({
    relationLoadStrategy: "join",
    where: { id: issueId, board: { organization: { members: { some: { userId: auth(req) } } } } },
    select: {
      ...issueSelect,
      section: { select: { id: true, title: true, kind: true } },
      parent: {
        select: {
          id: true,
          number: true,
          title: true,
          board: { select: { keyPrefix: true } },
          section: { select: { title: true } },
        },
      },
      subIssues: {
        orderBy: [{ number: "asc" }],
        select: {
          id: true,
          number: true,
          title: true,
          priority: true,
          sectionId: true,
          section: { select: { title: true, kind: true } },
          board: { select: { keyPrefix: true } },
        },
      },
      board: {
        select: {
          keyPrefix: true,
          organizationId: true,
          title: true,
          integrations: { where: { provider: "GITHUB" }, select: { externalId: true } },
        },
      },
      comments: {
        orderBy: { createdAt: "asc" },
        select: { id: true, content: true, createdAt: true, user: { select: { id: true, email: true } } },
      },
      activities: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          type: true,
          metadata: true,
          createdAt: true,
          actor: { select: { id: true, email: true } },
        },
      },
    },
  });
  // Missing and not-a-member are one answer, as everywhere else.
  if (!issue) throw new HttpError(404, "Not found");

  const { comments, activities, section, board, parent, subIssues, ...row } = issue;
  const repository = board.integrations[0]?.externalId ?? null;
  res.json({
    ...toIssueDto({
      ...row,
      board,
      subIssues: subIssues.map(({ section: childSection }) => ({ section: childSection })),
    }),
    section,
    parent: parent
      ? {
          id: parent.id,
          number: parent.number,
          key: issueKey(parent.board.keyPrefix, parent.number),
          title: parent.title,
          sectionTitle: parent.section.title,
        }
      : null,
    subIssues: subIssues.map((child) => ({
      id: child.id,
      number: child.number,
      key: issueKey(child.board.keyPrefix, child.number),
      title: child.title,
      priority: child.priority,
      sectionId: child.sectionId,
      sectionTitle: child.section.title,
      isDone: child.section.kind === "DONE",
    })),
    comments,
    activities,
    // The page needs the workspace to offer its members as assignees.
    organizationId: board.organizationId,
    boardTitle: board.title,
    // Where this card lives outside the board, so the page can link out.
    repository,
    githubUrl: repository && row.githubNumber !== null ? `https://github.com/${repository}/issues/${row.githubNumber}` : null,
  });
});

// --- Assignees, labels and priority ------------------------------------------

/** Publishes the card so every open board reflects the change immediately. */
async function publishIssue(issueId: string): Promise<IssueDto> {
  const issue = toIssueDto(await prisma.issue.findUniqueOrThrow({ relationLoadStrategy: "join", where: { id: issueId }, select: issueSelect }));
  publish(issue.boardId, { type: "issue_updated", issue });
  await publishParentProgress(issue.parentId);
  return issue;
}

async function publishParentProgress(parentId: string | null | undefined): Promise<void> {
  if (!parentId) return;
  const { count } = await prisma.issue.updateMany({
    where: { id: parentId },
    data: { version: { increment: 1 } },
  });
  if (count === 0) return;
  const row = await prisma.issue.findUnique({
    relationLoadStrategy: "join",
    where: { id: parentId },
    select: issueSelect,
  });
  if (!row) return;
  const parent = toIssueDto(row);
  publish(parent.boardId, { type: "issue_updated", issue: parent });
}

app.post("/issue/:issueId/assignee", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const actorId = auth(req);
  const body = parse(z.object({ userId: z.uuid() }), req.body, "body");
  const orgId = await orgOfIssue(issueId);
  await requireMember(actorId, orgId);
  // Only someone already in the organization can be assigned its work.
  await requireMember(body.userId, orgId).catch(() => {
    throw new HttpError(400, "That user is not a member of this workspace");
  });
  const target = await prisma.user.findUniqueOrThrow({ where: { id: body.userId }, select: { email: true } });

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.issueMapping.createMany({
      data: { userId: body.userId, issueId },
      skipDuplicates: true,
    });
    if (count > 0) {
      await recordActivity(tx, {
        issueId,
        actorId,
        type: "ASSIGNEE_ADDED",
        metadata: { targetEmail: target.email, targetId: body.userId },
      });
    }
  });
  res.json(await publishIssue(issueId));
});

app.delete("/issue/:issueId/assignee/:userId", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const { userId: targetId } = parse(z.object({ userId: z.uuid() }), req.params, "URL parameters");
  const actorId = auth(req);
  await requireMember(actorId, await orgOfIssue(issueId));

  await prisma.$transaction(async (tx) => {
    const mapping = await tx.issueMapping.findUnique({
      where: { userId_issueId: { userId: targetId, issueId } },
      select: { user: { select: { email: true } } },
    });
    if (!mapping) return;
    await tx.issueMapping.delete({ where: { userId_issueId: { userId: targetId, issueId } } });
    await recordActivity(tx, {
      issueId,
      actorId,
      type: "ASSIGNEE_REMOVED",
      metadata: { targetEmail: mapping.user.email, targetId },
    });
  });
  res.json(await publishIssue(issueId));
});

app.get("/board/:boardId/labels", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  // Side by side, not in sequence; a refused membership discards the list.
  const [, labels] = await Promise.all([
    requireBoardMember(auth(req), boardId),
    prisma.label.findMany({ where: { boardId }, orderBy: { name: "asc" } }),
  ]);
  res.json(labels);
});

app.post("/board/:boardId/label", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  const body = parse(
    z.object({ name: z.string().min(1).max(40), color: z.enum(LABEL_COLORS).optional() }),
    req.body,
    "body",
  );
  await requireMember(auth(req), await orgOfBoard(boardId));

  const label = await prisma.label.upsert({
    where: { boardId_name: { boardId, name: body.name } },
    create: { boardId, name: body.name, color: body.color ?? "grey" },
    update: { color: body.color ?? undefined },
  });
  res.status(201).json(label);
});

app.delete("/label/:labelId", requireAuth, async (req, res) => {
  const { labelId } = parse(z.object({ labelId: z.uuid() }), req.params, "URL parameters");
  const label = await prisma.label.findUnique({ where: { id: labelId }, select: { boardId: true, name: true } });
  if (!label) throw new HttpError(404, "Not found");
  const actorId = auth(req);
  await requireMember(actorId, await orgOfBoard(label.boardId));

  const carriers = await prisma.$transaction(async (tx) => {
    const issueLabels = await tx.issueLabel.findMany({ where: { labelId }, select: { issueId: true } });
    await tx.label.delete({ where: { id: labelId } });
    for (const carrier of issueLabels) {
      await recordActivity(tx, {
        issueId: carrier.issueId,
        actorId,
        type: "LABEL_REMOVED",
        metadata: { labelName: label.name, labelId },
      });
    }
    return issueLabels;
  });
  // Deleting a label is a first-class action on the issue page, so every open
  // board hears it: one issue_updated per card the label was on. A card that
  // vanished meanwhile is not a failure of this delete.
  await Promise.all(
    carriers.map((c) =>
      publishIssue(c.issueId).catch((err) => console.warn(`[labels] could not publish ${c.issueId}:`, err)),
    ),
  );
  res.status(204).end();
});

app.post("/issue/:issueId/label", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const actorId = auth(req);
  const body = parse(z.object({ labelId: z.uuid() }), req.body, "body");
  await requireMember(actorId, await orgOfIssue(issueId));

  const [issue, boardLabel] = await Promise.all([
    prisma.issue.findUnique({ relationLoadStrategy: "join", where: { id: issueId }, select: { boardId: true } }),
    prisma.label.findUnique({ where: { id: body.labelId }, select: { boardId: true } }),
  ]);
  if (!issue || !boardLabel) throw new HttpError(404, "Not found");
  // A label belongs to one board; it must not travel to another's cards.
  if (issue.boardId !== boardLabel.boardId) throw new HttpError(400, "That label belongs to another board");

  const label = await prisma.label.findUniqueOrThrow({ where: { id: body.labelId }, select: { name: true } });
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.issueLabel.createMany({
      data: { issueId, labelId: body.labelId },
      skipDuplicates: true,
    });
    if (count > 0) {
      await recordActivity(tx, {
        issueId,
        actorId,
        type: "LABEL_ADDED",
        metadata: { labelName: label.name, labelId: body.labelId },
      });
    }
  });
  res.json(await publishIssue(issueId));
});

app.delete("/issue/:issueId/label/:labelId", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const { labelId } = parse(z.object({ labelId: z.uuid() }), req.params, "URL parameters");
  const actorId = auth(req);
  await requireMember(actorId, await orgOfIssue(issueId));

  await prisma.$transaction(async (tx) => {
    const issueLabel = await tx.issueLabel.findUnique({
      where: { issueId_labelId: { issueId, labelId } },
      select: { label: { select: { name: true } } },
    });
    if (!issueLabel) return;
    await tx.issueLabel.delete({ where: { issueId_labelId: { issueId, labelId } } });
    await recordActivity(tx, {
      issueId,
      actorId,
      type: "LABEL_REMOVED",
      metadata: { labelName: issueLabel.label.name, labelId },
    });
  });
  res.json(await publishIssue(issueId));
});

app.put("/issue/:issueId", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const actorId = auth(req);
  const body = parse(
    z
      .object({
        title: title.optional(),
        description: z.string().max(10_000).nullable().optional(),
        priority: z.enum(PRIORITIES).nullable().optional(),
        parentId: z.uuid().nullable().optional(),
      })
      .refine(
        (v) =>
          v.title !== undefined ||
          v.description !== undefined ||
          v.priority !== undefined ||
          v.parentId !== undefined,
        { message: "Provide at least one of title, description, priority or parentId" },
      ),
    req.body,
    "body",
  );
  await requireMember(actorId, await orgOfIssue(issueId));

  const { issue, previousParentId } = await prisma.$transaction(async (tx) => {
    const existing = await tx.issue.findUnique({
      where: { id: issueId },
      select: { boardId: true, parentId: true, priority: true },
    });
    if (!existing) throw new HttpError(404, "Not found");
    let previousParentId = existing.parentId;
    let previousPriority = existing.priority;
    if (body.parentId !== undefined) {
      await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Board" WHERE id = ${existing.boardId} FOR UPDATE`;
      const current = await tx.issue.findUnique({
        where: { id: issueId },
        select: { boardId: true, parentId: true, priority: true },
      });
      if (!current) throw new HttpError(404, "Not found");
      if (body.parentId) {
        await validateSubIssueParent(tx, body.parentId, current.boardId, issueId);
      }
      if (body.parentId && (await tx.issue.count({ where: { parentId: issueId } })) > 0) {
        throw new HttpError(400, "An issue with sub-issues cannot become a sub-issue");
      }
      previousParentId = current.parentId;
      previousPriority = current.priority;
    }
    const updated = toIssueDto(
      await tx.issue.update({
        relationLoadStrategy: "join",
        where: { id: issueId },
        data: {
          title: body.title,
          description: body.description,
          priority: body.priority,
          parentId: body.parentId,
          version: { increment: 1 },
        },
        select: issueSelect,
      }),
    );
    if (body.priority !== undefined && previousPriority !== body.priority) {
      await recordActivity(tx, {
        issueId,
        actorId,
        type: "PRIORITY_CHANGED",
        metadata: { from: previousPriority, to: updated.priority },
      });
    }
    return { issue: updated, previousParentId };
  });
  publish(issue.boardId, { type: "issue_updated", issue });
  await publishParentProgress(issue.parentId);
  if (previousParentId !== issue.parentId) await publishParentProgress(previousParentId);
  res.json(issue);
});

/** What became of a deleted card's GitHub issue, so the page can say it plainly. */
type GitHubDeletion = { number: number; outcome: "deleted" | "closed" | "left"; detail: string | null };

/**
 * Removes the GitHub issue behind a card that is being deleted. GitHub grants
 * deletion to the repository owner or its admins only, so a refusal is a
 * normal outcome, not a fault: the issue is closed instead and the refusal is
 * reported back. This runs BEFORE the card row goes — if GitHub can be neither
 * deleted nor closed, the card stays and nothing is half done. The other
 * order is safe too: should the row delete fail after GitHub succeeded,
 * GitHub's own issues.deleted webhook removes the card.
 */
async function removeGitHubIssueFor(boardId: string, number: number): Promise<GitHubDeletion> {
  const link = await repoForBoard(boardId);
  const left = (detail: string): GitHubDeletion => ({ number, outcome: "left", detail });
  if (!githubAppConfigured) return left("GITHUB_APP_ID / GITHUB_PRIVATE_KEY are not set");
  if (!link || link.installationId === null) return left("the GitHub App is not installed on that repository");
  if (!link.enabled) return left("the GitHub integration is paused");

  try {
    await deleteGitHubIssue(link.installationId, link.fullName, number);
    await recordGitHub(boardId, null);
    console.log(`[github] deleted issue #${number} in ${link.fullName}`);
    return { number, outcome: "deleted", detail: null };
  } catch (err) {
    const refusal = err instanceof Error ? err.message : String(err);
    try {
      await setGitHubIssueState(link.installationId, link.fullName, number, "closed");
    } catch (closeErr) {
      const message = closeErr instanceof Error ? closeErr.message : String(closeErr);
      await recordGitHub(boardId, `Deleting GitHub issue #${number} failed: ${refusal}`).catch(() => {});
      throw new HttpError(
        502,
        `GitHub issue #${number} could not be deleted (${refusal}) or closed (${message}), so the card was kept`,
      );
    }
    await recordGitHub(boardId, `GitHub issue #${number} was closed, not deleted: ${refusal}`).catch(() => {});
    console.warn(`[github] issue #${number} in ${link.fullName}: delete refused (${refusal}) — closed instead`);
    return { number, outcome: "closed", detail: refusal };
  }
}

app.delete("/issue/:issueId", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  // The card, and that the caller belongs to its workspace, in one statement;
  // 404 for a non-member, as requireMember answers.
  const existing = await prisma.issue.findFirst({
    relationLoadStrategy: "join",
    where: { id: issueId, board: { organization: { members: { some: { userId: auth(req) } } } } },
    select: { boardId: true, githubNumber: true, parentId: true },
  });
  if (!existing) throw new HttpError(404, "Not found");
  // GitHub first: a refusal there keeps the card, rather than orphaning the issue.
  const github = existing.githubNumber === null ? null : await removeGitHubIssueFor(existing.boardId, existing.githubNumber);
  const detachedChildren = await prisma.issue.findMany({
    where: { parentId: issueId },
    select: { id: true },
  });
  // deleteMany, not delete: GitHub's issues.deleted echo can arrive through
  // the webhook and remove the row before this line runs. That is success,
  // not a 404.
  await prisma.issue.deleteMany({ where: { id: issueId } });
  publish(existing.boardId, { type: "issue_deleted", issueId });
  await publishParentProgress(existing.parentId);
  await Promise.all(detachedChildren.map((child) => publishIssue(child.id)));
  res.json({ github });
});

// --- Comments ---------------------------------------------------------------

app.post("/comment", requireAuth, async (req, res) => {
  const userId = auth(req);
  const body = parse(
    z.object({ issueId: z.uuid(), content: z.string().min(1).max(10_000) }),
    req.body,
    "body",
  );
  await requireMember(userId, await orgOfIssue(body.issueId));

  const comment = await prisma.comment.create({
    data: { issueId: body.issueId, userId, content: body.content },
    select: {
      id: true,
      content: true,
      createdAt: true,
      issueId: true,
      user: { select: { id: true, email: true } },
    },
  });
  await publishIssue(body.issueId);
  res.status(201).json(comment);
});

app.put("/comment/:commentId", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { commentId } = parse(commentIdParam, req.params, "URL parameters");
  const body = parse(z.object({ content: z.string().min(1).max(10_000) }), req.body, "body");

  const existing = await prisma.comment.findUnique({
    where: { id: commentId },
    select: { userId: true, issueId: true },
  });
  if (!existing) throw new HttpError(404, "Not found");
  await requireMember(userId, await orgOfIssue(existing.issueId));
  // Editing someone else's words is never allowed, admin or not.
  if (existing.userId !== userId) throw new HttpError(403, "You can only edit your own comments");

  const comment = await prisma.comment.update({
    where: { id: commentId },
    data: { content: body.content },
    select: {
      id: true,
      content: true,
      createdAt: true,
      issueId: true,
      user: { select: { id: true, email: true } },
    },
  });
  await publishIssue(existing.issueId);
  res.json(comment);
});

app.delete("/comment/:commentId", requireAuth, async (req, res) => {
  const userId = auth(req);
  const { commentId } = parse(commentIdParam, req.params, "URL parameters");

  const existing = await prisma.comment.findUnique({
    where: { id: commentId },
    select: { userId: true, issueId: true },
  });
  if (!existing) throw new HttpError(404, "Not found");

  const caller = await requireMember(userId, await orgOfIssue(existing.issueId));
  // Authors delete their own; admins moderate anyone's.
  if (existing.userId !== userId && caller.role !== "ADMIN") {
    throw new HttpError(403, "You can only delete your own comments");
  }

  await prisma.comment.delete({ where: { id: commentId } });
  await publishIssue(existing.issueId);
  res.status(204).end();
});

// --- Integrations -----------------------------------------------------------
/** Only organization admins may change a board integration. */
async function requireBoardAdmin(req: Request, boardId: string) {
  await requireMember(auth(req), await orgOfBoard(boardId), { admin: true });
}

app.get("/board/:boardId/integrations", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  // Side by side, not in sequence; a refused membership discards the list.
  const [, integrations] = await Promise.all([requireBoardMember(auth(req), boardId), listIntegrations(boardId)]);
  res.json(integrations);
});

const githubConnect = z.object({
  repository: z
    .string()
    .transform((raw, ctx) => {
      const parsed = parseRepoInput(raw);
      if (parsed === null) {
        ctx.addIssue({ code: "custom", message: 'Must be "owner/repo" or a github.com repository URL' });
        return z.NEVER;
      }
      return parsed;
    }),
  mirrorIssues: z.boolean().optional(),
});

app.put("/board/:boardId/integration/github", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  const body = parse(githubConnect, req.body, "body");
  await requireBoardAdmin(req, boardId);

  // Bound elsewhere already? Refuse rather than silently stealing the link:
  // one repository feeding two boards would double every card. Compared in
  // GitHub's own case-insensitive terms, so "Acme/API" cannot slip past.
  const repository = canonicalRepo(body.repository);
  const existing = await boardForRepo(repository);
  if (existing && existing.boardId !== boardId) {
    throw new HttpError(409, "That repository is already linked to another board");
  }

  // Knowing the installation is what makes writes possible; without the App
  // credentials the link still works for incoming webhooks.
  let installationId: number | null = null;
  let warning: string | null = null;
  if (githubAppConfigured) {
    try {
      installationId = await findInstallationForRepo(repository);
      if (installationId === null) warning = "The GitHub App is not installed on that repository yet.";
    } catch (err) {
      // Leaves installationId null, which connectGitHub reads as "unknown" and
      // does not write over a good value it already had.
      warning = `Could not reach GitHub: ${err instanceof Error ? err.message : String(err)}`;
    }
  } else {
    warning = "GITHUB_APP_ID / GITHUB_PRIVATE_KEY are not set, so cards cannot be pushed to GitHub.";
  }

  await connectGitHub(boardId, repository, installationId, body.mirrorIssues ?? false);
  res.json({ integrations: await listIntegrations(boardId), warning });
});

app.get("/board/:boardId/github/pulls", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  await requireMember(auth(req), await orgOfBoard(boardId));

  const link = await repoForBoard(boardId);
  if (!link || link.installationId === null) {
    res.json({ repository: link?.fullName ?? null, pulls: [] });
    return;
  }
  try {
    res.json({ repository: link.fullName, pulls: await listOpenPullRequests(link.installationId, link.fullName) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordGitHub(boardId, `Listing pull requests failed: ${message}`);
    throw new HttpError(502, `GitHub: ${message}`);
  }
});

/** Pushes an existing card to GitHub as an issue, so the repo side can see it. */
app.post("/issue/:issueId/github", requireAuth, async (req, res) => {
  const { issueId } = parse(issueIdParam, req.params, "URL parameters");
  const actorId = auth(req);
  await requireMember(actorId, await orgOfIssue(issueId));

  const card = toIssueDto(await prisma.issue.findUniqueOrThrow({ relationLoadStrategy: "join", where: { id: issueId }, select: issueSelect }));
  if (card.githubNumber !== null) throw new HttpError(409, "That card is already linked to a GitHub issue");

  const link = await repoForBoard(card.boardId);
  if (!link) throw new HttpError(409, "This board has no linked repository");
  if (link.installationId === null) throw new HttpError(409, "The GitHub App is not installed on that repository");

  try {
    const created = await createGitHubIssue(link.installationId, link.fullName, {
      title: card.title,
      body: `${card.description ?? ""}\n\n---\nTracked as **${card.key}** on ${APP_URL}/boards/${card.boardId}`.trim(),
    });
    const updated = await prisma.$transaction(async (tx) => {
      const issue = toIssueDto(
        await tx.issue.update({
          relationLoadStrategy: "join",
          where: { id: issueId },
          data: { githubNumber: created.number, version: { increment: 1 } },
          select: issueSelect,
        }),
      );
      await recordActivity(tx, {
        issueId,
        actorId,
        type: "GITHUB_SYNCED",
        metadata: { githubAction: "pushed", githubNumber: created.number, githubType: "issue" },
      });
      return issue;
    });
    publish(updated.boardId, { type: "issue_updated", issue: updated });
    await publishParentProgress(updated.parentId);
    await recordGitHub(card.boardId, null);
    res.status(201).json({ issue: updated, url: created.htmlUrl });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordGitHub(card.boardId, `Creating the GitHub issue failed: ${message}`);
    throw new HttpError(502, `GitHub: ${message}`);
  }
});

/** The mirror flag alone — toggling it must not re-run repository binding. */
app.patch("/board/:boardId/integration/github/mirror", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  const body = parse(z.object({ mirrorIssues: z.boolean() }), req.body, "body");
  await requireBoardAdmin(req, boardId);

  const link = await repoForBoard(boardId);
  if (!link) throw new HttpError(409, "This board has no linked repository");
  await setMirrorIssues(boardId, body.mirrorIssues);
  res.json(await listIntegrations(boardId));
});

app.patch("/board/:boardId/integration/:provider", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  const { provider } = parse(z.object({ provider: z.enum(["GITHUB"]) }), req.params, "URL parameters");
  const body = parse(z.object({ enabled: z.boolean() }), req.body, "body");
  await requireBoardAdmin(req, boardId);

  await setEnabled(boardId, provider, body.enabled);
  res.json(await listIntegrations(boardId));
});

app.delete("/board/:boardId/integration/:provider", requireAuth, async (req, res) => {
  const { boardId } = parse(boardIdParam, req.params, "URL parameters");
  const { provider } = parse(z.object({ provider: z.enum(["GITHUB"]) }), req.params, "URL parameters");
  await requireBoardAdmin(req, boardId);

  await disconnect(boardId, provider);
  res.json(await listIntegrations(boardId));
});

// --- GitHub webhooks --------------------------------------------------------
// GitHub POSTs here for every event the App subscribes to. The order is the
// whole design: verify the signature over the raw bytes, drop redeliveries,
// answer inside the 10-second window GitHub allows, and only then do the work.

const recentDeliveries = new RecentDeliveries();

app.post("/webhooks/github", async (req, res) => {
  const delivery = req.header("x-github-delivery") ?? "";
  const event = req.header("x-github-event") ?? "";
  const action = typeof req.body?.action === "string" ? req.body.action : "";

  if (!GITHUB_WEBHOOK_SECRET) throw new HttpError(503, "GitHub webhook secret is not configured");

  const signature = req.header("x-hub-signature-256");
  if (!req.rawBody || !verifyGitHubSignature(GITHUB_WEBHOOK_SECRET, req.rawBody, signature)) {
    console.warn(
      `[github] REJECTED delivery=${delivery || "(none)"}: signature does not match GITHUB_WEBHOOK_SECRET — ` +
        "the secret on the GitHub App page and the one in apps/backend/.env differ",
    );
    throw new HttpError(401, "Invalid webhook signature");
  }
  // Only signed (therefore GitHub-authored) requests reach the log.
  console.log(`[github] received ${event}${action ? "." + action : ""} delivery=${delivery || "(none)"}`);

  if (delivery && !recentDeliveries.add(delivery)) {
    console.log(`[github] duplicate delivery=${delivery} ignored`);
    res.status(202).json({ ok: true, duplicate: true });
    return;
  }
  res.status(202).json({ ok: true });

  // The response is gone; from here a failure can only be logged.
  try {
    await handleGitHubEvent(event, req.body);
  } catch (err) {
    console.error(`[github] ${event} ${delivery} failed:`, err);
  }
});

/**
 * Every event is scoped to the board its repository is bound to. A repository
 * nobody linked is ignored — without that, a card key like ZEP-7 would be
 * matched across every organization on the server.
 */
async function handleGitHubEvent(event: string, payload: unknown): Promise<void> {
  if (event === "ping") {
    console.log("[github] ping received — webhook URL and secret are working");
    return;
  }
  if (event !== "pull_request" && event !== "issues") return;

  const repoName = (payload as { repository?: { full_name?: unknown } })?.repository?.full_name;
  if (typeof repoName !== "string") return;
  const link = await boardForRepo(repoName);
  if (!link) {
    console.log(`[github] ${repoName} is not linked to a board — ignored`);
    return;
  }
  if (!link.enabled) {
    console.log(`[github] ${repoName} is linked but paused — ignored`);
    return;
  }

  if (event === "pull_request") {
    const parsed = pullRequestEvent.safeParse(payload);
    if (!parsed.success) {
      console.warn("[github] pull_request payload missing expected fields:", parsed.error.issues);
      return;
    }
    const move = planMoveForPullRequest(parsed.data);
    if (!move) {
      console.log(`[github] pull_request ${parsed.data.action} #${parsed.data.pull_request.number}: nothing to move`);
      return;
    }
    await serializedByKey(`${link.boardId}:${move.key}`, () => moveCardOnBoard(link.boardId, move));
    return;
  }

  const parsed = issuesEvent.safeParse(payload);
  if (!parsed.success) {
    console.warn("[github] issues payload missing expected fields:", parsed.error.issues);
    return;
  }
  const plan = planForIssue(parsed.data);
  if (!plan) {
    console.log(`[github] issues.${parsed.data.action} #${parsed.data.issue.number}: nothing to mirror`);
    return;
  }
  await serializedByKey(`${link.boardId}:gh#${plan.number}`, () => applyIssuePlan(link.boardId, plan));
}

// Events for the same card run one after another, so "opened" then "merged"
// arriving together cannot finish in the wrong order.
const inFlightByKey = new Map<string, Promise<void>>();
function serializedByKey(key: string, task: () => Promise<void>): Promise<void> {
  const run = (inFlightByKey.get(key) ?? Promise.resolve()).then(task, task);
  inFlightByKey.set(key, run);
  return run.finally(() => {
    if (inFlightByKey.get(key) === run) inFlightByKey.delete(key);
  });
}

/** Finds the card by key WITHIN the bound board and moves it to that column kind. */
async function moveCardOnBoard(boardId: string, move: CardMove): Promise<void> {
  const parsed = parseIssueKey(move.key);
  if (!parsed) return;
  const board = await prisma.board.findUnique({ where: { id: boardId }, select: { keyPrefix: true } });
  if (board?.keyPrefix !== parsed.prefix) {
    console.log(`[github] ${move.key}: not a key of the linked board (${board?.keyPrefix}) — ignored`);
    return;
  }
  const match = await prisma.issue.findUnique({
    relationLoadStrategy: "join",
    where: { boardId_number: { boardId, number: parsed.number } },
    select: { id: true },
  });
  if (!match) {
    console.warn(`[github] ${move.key}: no such card on the linked board`);
    return;
  }
  const target = await prisma.section.findFirst({ where: { boardId, kind: move.kind }, select: { id: true } });
  if (!target) {
    console.warn(`[github] ${move.key}: the board has no ${move.kind} column`);
    return;
  }
  // No echoOfIssue: a merged pull request SHOULD close the card's linked issue.
  await moveIssueTo(match.id, target.id, {
    enforceRules: false,
    githubSync: {
      githubAction: move.githubAction,
      githubNumber: move.githubNumber,
      githubType: "pull_request",
    },
  });
  await recordGitHub(boardId, null);
  console.log(`[github] ${move.key} → ${move.kind} (${move.reason})`);
}

/** Applies a GitHub issue event to the board's cards. Idempotent, so our own echoes are harmless. */
async function applyIssuePlan(boardId: string, plan: IssuePlan): Promise<void> {
  const existing = await prisma.issue.findUnique({
    relationLoadStrategy: "join",
    where: { boardId_githubNumber: { boardId, githubNumber: plan.number } },
    select: { ...issueSelect, section: { select: { kind: true } } },
  });

  if (plan.type === "create") {
    // Already linked? This is the echo of an issue THIS board created. The
    // board is the source of truth for its own card, and the body we posted
    // carries a tracking footer — writing it back would put that footer into
    // the user's description. So: acknowledge and change nothing.
    if (existing) return;
    // A fresh issue is actionable work, so it lands in To Do; Backlog is the
    // fallback for boards where that column has been deleted.
    const target =
      (await prisma.section.findFirst({ where: { boardId, kind: "TODO" }, select: { id: true } })) ??
      (await prisma.section.findFirst({ where: { boardId, kind: "BACKLOG" }, select: { id: true } }));
    if (!target) {
      console.warn(`[github] issue #${plan.number}: the board has no To Do or Backlog column`);
      return;
    }
    const card = await createCard({
      boardId,
      sectionId: target.id,
      title: plan.title,
      description: plan.body,
      githubNumber: plan.number,
      actorId: null,
      source: "github",
    });
    publish(boardId, { type: "issue_added", issue: card });
    await recordGitHub(boardId, null);
    console.log(`[github] issue #${plan.number} → new card ${card.key}`);
    return;
  }

  if (!existing) {
    console.log(`[github] issue #${plan.number}: no card mirrors it — ignored`);
    return;
  }

  if (plan.type === "delete") {
    // deleteMany: the board may have deleted this card itself a moment ago,
    // and this echo arriving second is not an error.
    const detachedChildren = await prisma.issue.findMany({
      where: { parentId: existing.id },
      select: { id: true },
    });
    await prisma.issue.deleteMany({ where: { id: existing.id } });
    publish(boardId, { type: "issue_deleted", issueId: existing.id });
    await publishParentProgress(existing.parentId);
    await Promise.all(detachedChildren.map((child) => publishIssue(child.id)));
    await recordGitHub(boardId, null);
    return;
  }

  if (plan.type === "edit") {
    // Write only what GitHub reports as changed. Editing an issue's body must
    // not revert a title someone renamed on the board.
    const data: { title?: string; description?: string | null } = {};
    if (plan.changedTitle) data.title = plan.title;
    if (plan.changedBody) data.description = plan.body;
    if (Object.keys(data).length === 0) return;

    const updated = await prisma.$transaction(async (tx) => {
      const issue = toIssueDto(
        await tx.issue.update({
          relationLoadStrategy: "join",
          where: { id: existing.id },
          data: { ...data, version: { increment: 1 } },
          select: issueSelect,
        }),
      );
      await recordActivity(tx, {
        issueId: existing.id,
        actorId: null,
        type: "GITHUB_SYNCED",
        metadata: { githubAction: plan.githubAction, githubNumber: plan.number, githubType: "issue" },
      });
      return issue;
    });
    publish(boardId, { type: "issue_updated", issue: updated });
    await publishParentProgress(updated.parentId);
    await recordGitHub(boardId, null);
    return;
  }

  // plan.type === "state": closed → Done, reopened → back to To Do.
  if (existing.section.kind === plan.kind) return; // already there; nothing to say
  // Reopening returns a card from Done. A card parked anywhere else — in
  // progress, or in a custom column — is where someone deliberately put it.
  if (plan.kind === "TODO" && existing.section.kind !== "DONE") return;
  const target = await prisma.section.findFirst({ where: { boardId, kind: plan.kind }, select: { id: true } });
  if (!target) {
    console.warn(`[github] issue #${plan.number}: the board has no ${plan.kind} column`);
    return;
  }
  await moveIssueTo(existing.id, target.id, {
    enforceRules: false,
    echoOfIssue: plan.number,
    githubSync: {
      githubAction: plan.githubAction,
      githubNumber: plan.number,
      githubType: "issue",
    },
  });
  await recordGitHub(boardId, null);
}

// ---------------------------------------------------------------------------
// Fallbacks
// ---------------------------------------------------------------------------

app.use((_req, _res, next: NextFunction) => {
  next(new HttpError(404, "No such route"));
});

function isPrismaError(err: unknown, code: string): boolean {
  return (
    typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === code
  );
}

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.details === undefined ? {} : { details: err.details }),
    });
    return;
  }
  // P2002 unique violation, P2025 record not found — the database enforcing a
  // constraint the request violated, not a server fault.
  if (isPrismaError(err, "P2002")) {
    res.status(409).json({ error: "That record already exists" });
    return;
  }
  if (isPrismaError(err, "P2025")) {
    res.status(404).json({ error: "Not found" });
    return;
  }

  console.error("[unhandled]", err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`backend listening on http://localhost:${PORT}`);
});
