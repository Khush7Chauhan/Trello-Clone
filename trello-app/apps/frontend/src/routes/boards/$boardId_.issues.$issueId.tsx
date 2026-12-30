/** src/routes/boards/$boardId_.issues.$issueId.tsx -> "/boards/$boardId/issues/$issueId" */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRightLeft,
  CirclePlus,
  Copy,
  ExternalLink,
  Flag,
  GitBranch,
  Plus,
  RefreshCw,
  Tag,
  Trash2,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { AppNavbar } from "@/components/app/app-navbar";
import { AppSidebar } from "@/components/app/app-sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MarkdownContent } from "@/components/ui/markdown-content";
import { Textarea } from "@/components/ui/textarea";
import {
  PRIORITIES,
  addAssignee,
  addComment,
  addLabel,
  createIssue,
  createLabel,
  deleteIssue,
  deleteLabel,
  getIssue,
  getIntegrations,
  getLabels,
  getMembers,
  getSections,
  removeAssignee,
  removeLabel,
  startWorkOnIssue,
  updateIssue,
  type GitHubDeletion,
  type IssueActivity,
  type IssueActivityType,
  type IssueDetail,
  type Priority,
  type Section as BoardSection,
} from "@/lib/api";
import { formatCheckoutCommand, formatIssueBranchName } from "@/lib/git-branch";
import { PRIORITY_MARK, avatarTint, initials, labelClass } from "@/lib/issue-style";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/boards/$boardId_/issues/$issueId")({
  component: IssuePage,
});

function IssuePage() {
  const { boardId, issueId } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const key = ["issue", issueId] as const;

  const { data: issue, isPending, isError, error } = useQuery({
    queryKey: key,
    queryFn: () => getIssue(issueId),
    // The board prefetches this while the pointer is still over the card;
    // five seconds keeps that fetch from being repeated the moment the page
    // mounts on top of it.
    staleTime: 5_000,
  });
  const { data: boardData } = useQuery({
    queryKey: ["sections", boardId],
    queryFn: () => getSections(boardId),
  });
  const roomTokenRef = useRef<string | null>(null);
  if (boardData?.roomToken) roomTokenRef.current = boardData.roomToken;
  const hasRoomToken = Boolean(boardData?.roomToken);
  // The panels below need these too, and they depend on the board alone, so
  // they start now rather than after the issue has arrived.
  useQuery({ queryKey: ["labels", boardId], queryFn: () => getLabels(boardId) });
  // Refresh the board behind this page, so a change here shows there on return.
  const refreshBoard = () => queryClient.invalidateQueries({ queryKey: ["sections", boardId] });
  const setIssue = (next: IssueDetail) => queryClient.setQueryData(key, next);
  /** Field mutations return the card, not the detail: merge rather than replace. */
  const mergeIssue = (patch: Partial<IssueDetail>) => {
    const current = queryClient.getQueryData<IssueDetail>(key);
    if (current) setIssue({ ...current, ...patch });
    void refreshBoard();
    void queryClient.invalidateQueries({ queryKey: key });
  };

  useEffect(() => {
    if (!hasRoomToken) return;
    let cancelled = false;
    let attempt = 0;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function connect() {
      if (cancelled) return;
      ws = new WebSocket(process.env.BUN_PUBLIC_WS_URL);
      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: "join", boardId, token: roomTokenRef.current }));
        if (attempt > 0) void queryClient.invalidateQueries({ queryKey: ["sections", boardId] });
        attempt = 0;
      };
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data) as {
          type: string;
          issue?: { id: string };
          issueId?: string;
        };
        const issueChanged =
          (["issue_added", "issue_moved", "issue_updated"].includes(message.type) &&
            message.issue?.id === issueId) ||
          (message.type === "issue_deleted" && message.issueId === issueId);
        if (issueChanged) void queryClient.invalidateQueries({ queryKey: ["issue", issueId] });
      };
      ws.onclose = (event) => {
        if (cancelled) return;
        if (event.code === 4001) void queryClient.invalidateQueries({ queryKey: ["sections", boardId] });
        timer = setTimeout(connect, Math.min(15_000, 1_000 * 2 ** attempt));
        attempt += 1;
      };
    }

    connect();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [boardId, hasRoomToken, issueId, queryClient]);

  return (
    <div className="bg-surface-sunken flex min-h-dvh flex-col">
      <AppNavbar />

      <div className="flex min-h-0 flex-1">
        <AppSidebar />

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="border-border-subtle bg-surface flex shrink-0 items-center gap-3 border-b px-6 py-3">
            <Link
              to="/boards/$boardId"
              params={{ boardId }}
              className="text-text-subtle hover:bg-surface-hover flex size-8 items-center justify-center rounded-md transition-colors"
              aria-label="Back to board"
            >
              <ArrowLeft className="size-4" />
            </Link>
            <div className="min-w-0">
              {/* The title is what a person came here for; the key is how they
                  would cite it. Headline the former, keep the latter one line down. */}
              {issue?.parent && (
                <Link
                  to="/boards/$boardId/issues/$issueId"
                  params={{ boardId, issueId: issue.parent.id }}
                  className="text-text-subtle hover:bg-surface-hover mb-1 inline-flex max-w-full items-center gap-1.5 self-start rounded-full px-2 py-1 text-xs transition-colors"
                >
                  <span className="text-text-subtlest">Parent</span>
                  <span className="font-medium">{issue.parent.key}</span>
                  <span className="truncate">{issue.parent.title}</span>
                </Link>
              )}
              <h1 className="text-text-strong truncate text-lg font-semibold">{issue?.title ?? "Issue"}</h1>
              <p className="text-text-subtlest truncate text-xs">
                {issue ? `${issue.key} · ${issue.boardTitle} · ${issue.section.title}` : ""}
              </p>
            </div>
            <Link
              to="/boards/$boardId/issues"
              params={{ boardId }}
              className="text-text-subtle hover:bg-surface-hover ml-auto rounded-md px-2 py-1.5 text-sm font-medium transition-colors"
            >
              All issues
            </Link>
          </header>

          {isPending && <p className="text-text-subtlest p-6 text-sm">Loading…</p>}
          {isError && <p className="text-destructive p-6 text-sm">{error.message}</p>}

          {issue && (
            <div className="mx-auto grid w-full max-w-5xl gap-6 px-6 py-8 lg:grid-cols-[1fr_18rem]">
              <div className="flex min-w-0 flex-col gap-6">
                <TitleAndDescription issue={issue} onSaved={mergeIssue} />
                {!issue.parent && (
                  <SubIssues issue={issue} boardId={boardId} sections={boardData?.sections ?? []} />
                )}
                <ActivityFeed issue={issue} onAdded={(c) => setIssue({ ...issue, comments: [...issue.comments, c] })} />
              </div>

              <aside className="flex flex-col gap-5">
                <PrioritySelect issue={issue} onSaved={mergeIssue} />
                <Assignees issue={issue} onSaved={mergeIssue} />
                <Labels issue={issue} boardId={boardId} onSaved={mergeIssue} />
                <GitBranchActions issue={issue} boardId={boardId} />
                <Links issue={issue} boardId={boardId} />
                <DangerZone
                  issue={issue}
                  boardId={boardId}
                  onDeleted={() => {
                    void refreshBoard();
                    void navigate({ to: "/boards/$boardId", params: { boardId } });
                  }}
                />
              </aside>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-text-subtlest text-xs font-bold tracking-wide uppercase">{title}</h2>
      {children}
    </section>
  );
}

function SubIssues({
  issue,
  boardId,
  sections,
}: {
  issue: IssueDetail;
  boardId: string;
  sections: BoardSection[];
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const todo = sections.find((section) => section.kind === "TODO");
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["issue", issue.id] }),
      queryClient.invalidateQueries({ queryKey: ["sections", boardId] }),
    ]);
  const add = useMutation({
    mutationFn: () => {
      if (!todo) throw new Error("The board has no To Do column");
      return createIssue({ sectionId: todo.id, title: title.trim(), parentId: issue.id });
    },
    onSuccess: async () => {
      setTitle("");
      await refresh();
    },
  });
  const unlink = useMutation({
    mutationFn: (subIssueId: string) => updateIssue(subIssueId, { parentId: null }),
    onSuccess: () => refresh(),
  });
  const complete = issue.subIssues.filter((subIssue) => subIssue.isDone).length;
  const total = issue.subIssues.length;

  return (
    <Section title="Sub-Issues">
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <div
            className="bg-surface-subtle h-1.5 min-w-0 flex-1 overflow-hidden rounded-full"
            role="progressbar"
            aria-label="Sub-issue progress"
            aria-valuenow={complete}
            aria-valuemin={0}
            aria-valuemax={Math.max(total, 1)}
          >
            <div
              className="bg-success-text h-full rounded-full transition-[width]"
              style={{ width: `${total ? (complete / total) * 100 : 0}%` }}
            />
          </div>
          <span className="text-text-subtlest shrink-0 text-xs">
            {complete} / {total} done
          </span>
        </div>

        {issue.subIssues.length > 0 && (
          <ul className="border-border-subtle divide-border-subtle divide-y overflow-hidden rounded-md border">
            {issue.subIssues.map((subIssue) => (
              <li key={subIssue.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                <Link
                  to="/boards/$boardId/issues/$issueId"
                  params={{ boardId, issueId: subIssue.id }}
                  className="hover:bg-surface-hover flex min-w-0 flex-1 items-center gap-2 rounded-sm text-sm"
                >
                  <span className="text-text-subtle shrink-0 text-[11px] font-medium">{subIssue.key}</span>
                  <span className="text-text-strong min-w-0 flex-1 truncate">{subIssue.title}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
                      subIssue.isDone ? "bg-success-subtle text-success-text" : "bg-surface-subtle text-text-subtle",
                    )}
                  >
                    {subIssue.sectionTitle}
                  </span>
                  {subIssue.priority && (
                    <span
                      className={cn("shrink-0 text-[11px] font-bold", PRIORITY_MARK[subIssue.priority].className)}
                      title={`${PRIORITY_MARK[subIssue.priority].label} priority`}
                    >
                      {PRIORITY_MARK[subIssue.priority].glyph}
                    </span>
                  )}
                </Link>
                <button
                  type="button"
                  aria-label={`Unlink ${subIssue.key}`}
                  title="Unlink sub-issue"
                  disabled={unlink.isPending}
                  onClick={() => unlink.mutate(subIssue.id)}
                  className="text-text-subtlest hover:bg-surface-hover hover:text-text-strong rounded p-1 text-sm"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (todo && title.trim() && !add.isPending) add.mutate();
          }}
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Add sub-issue"
            aria-label="Add sub-issue"
            className="h-8 text-sm"
            disabled={!todo || add.isPending}
          />
          <Button type="submit" size="sm" variant="outline" disabled={!todo || !title.trim() || add.isPending}>
            Add
          </Button>
        </form>
        {!todo && <p className="text-destructive text-xs">The board has no To Do column.</p>}
        {add.error && <p className="text-destructive text-xs">{add.error.message}</p>}
        {unlink.error && <p className="text-destructive text-xs">{unlink.error.message}</p>}
      </div>
    </Section>
  );
}

type EditorMode = "write" | "preview";

function WritePreviewToggle({ mode, onChange }: { mode: EditorMode; onChange: (mode: EditorMode) => void }) {
  return (
    <div className="bg-surface-subtle flex rounded-md p-0.5" aria-label="Markdown editor mode">
      {(["write", "preview"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={mode === option}
          onClick={() => onChange(option)}
          className={cn(
            "rounded px-2 py-1 text-[11px] font-medium capitalize transition-colors",
            mode === option ? "bg-surface text-text-strong shadow-sm" : "text-text-subtlest hover:text-text-strong",
          )}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

function TitleAndDescription({ issue, onSaved }: { issue: IssueDetail; onSaved: (patch: Partial<IssueDetail>) => void }) {
  const [title, setTitle] = useState(issue.title);
  const [description, setDescription] = useState(issue.description ?? "");
  const [descriptionMode, setDescriptionMode] = useState<EditorMode>("write");
  // A change from GitHub or a teammate arrives through the query; adopt it
  // unless this user is mid-edit.
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (dirty) return;
    setTitle(issue.title);
    setDescription(issue.description ?? "");
  }, [issue.title, issue.description, dirty]);

  const save = useMutation({
    mutationFn: () => updateIssue(issue.id, { title: title.trim(), description: description.trim() || null }),
    onSuccess: (next) => {
      onSaved({ title: next.title, description: next.description });
      setDirty(false);
    },
  });

  return (
    <div className="bg-surface border-border-subtle flex flex-col gap-4 rounded-lg border p-5 shadow-[var(--shadow-e100)]">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="issue-title" className="text-text-subtlest text-xs font-bold tracking-wide uppercase">
          Title
        </label>
        <Input
          id="issue-title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setDirty(true);
          }}
          className="bg-surface h-10 text-base font-semibold"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="issue-description" className="text-text-subtlest text-xs font-bold tracking-wide uppercase">
            Description
          </label>
          <WritePreviewToggle mode={descriptionMode} onChange={setDescriptionMode} />
        </div>
        {descriptionMode === "write" ? (
          <Textarea
            id="issue-description"
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setDirty(true);
            }}
            rows={8}
            placeholder="What needs to happen, and how will we know it is done?"
            className="bg-surface text-sm"
          />
        ) : (
          <div className="bg-surface border-border-subtle min-h-48 rounded-md border p-3">
            <MarkdownContent content={description || "Nothing to preview."} />
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button
          size="sm"
          disabled={!dirty || !title.trim() || save.isPending}
          onClick={() => save.mutate()}
          className="bg-brand hover:bg-brand-hover h-8 text-xs font-semibold text-white"
        >
          {save.isPending ? "Saving…" : "Save changes"}
        </Button>
        {dirty && <span className="text-text-subtlest text-xs">Unsaved changes</span>}
        {save.isError && <span className="text-destructive text-xs">{save.error.message}</span>}
      </div>
    </div>
  );
}

function PrioritySelect({ issue, onSaved }: { issue: IssueDetail; onSaved: (patch: Partial<IssueDetail>) => void }) {
  const save = useMutation({
    mutationFn: (priority: Priority | null) => updateIssue(issue.id, { priority }),
    onSuccess: (next) => onSaved({ priority: next.priority }),
  });

  return (
    <Section title="Priority">
      <div className="flex flex-wrap gap-1.5">
        {PRIORITIES.map((p) => (
          <button
            key={p}
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate(issue.priority === p ? null : p)}
            className={cn(
              "rounded-md px-2 py-1 text-xs font-medium transition-colors",
              issue.priority === p
                ? "bg-brand-subtle text-brand"
                : "bg-surface-subtle text-text-subtle hover:bg-surface-hover",
            )}
          >
            <span className={cn("mr-1 font-bold", PRIORITY_MARK[p].className)}>{PRIORITY_MARK[p].glyph}</span>
            {PRIORITY_MARK[p].label}
          </button>
        ))}
      </div>
    </Section>
  );
}

function Assignees({ issue, onSaved }: { issue: IssueDetail; onSaved: (patch: Partial<IssueDetail>) => void }) {
  const [picking, setPicking] = useState(false);
  // The member list is only needed once the picker is open, so it is not on
  // the page's critical path.
  const { data: members } = useQuery({
    queryKey: ["members", issue.organizationId],
    queryFn: () => getMembers(issue.organizationId),
    enabled: picking,
  });

  const add = useMutation({
    mutationFn: (userId: string) => addAssignee(issue.id, userId),
    onSuccess: (next) => {
      onSaved({ assignees: next.assignees });
      setPicking(false);
    },
  });
  const remove = useMutation({
    mutationFn: (userId: string) => removeAssignee(issue.id, userId),
    onSuccess: (next) => onSaved({ assignees: next.assignees }),
  });

  const unassigned = (members ?? []).filter((m) => !issue.assignees.some((a) => a.id === m.id));

  return (
    <Section title="Assignees">
      <div className="flex flex-col gap-1.5">
        {issue.assignees.map((user) => (
          <span key={user.id} className="bg-surface-subtle flex items-center gap-2 rounded-md px-2 py-1.5">
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white",
                avatarTint(user.id),
              )}
            >
              {initials(user.email)}
            </span>
            <span className="text-text-strong truncate text-xs">{user.email}</span>
            <button
              type="button"
              onClick={() => remove.mutate(user.id)}
              aria-label={`Unassign ${user.email}`}
              className="text-text-subtlest hover:text-destructive ml-auto"
            >
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        {issue.assignees.length === 0 && <p className="text-text-subtlest text-xs">Nobody yet.</p>}

        {picking ? (
          <div className="border-border-subtle flex max-h-48 flex-col overflow-y-auto rounded-md border">
            {unassigned.length === 0 && <p className="text-text-subtlest p-2 text-xs">Everyone is already assigned.</p>}
            {unassigned.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => add.mutate(m.id)}
                className="hover:bg-surface-hover px-2 py-1.5 text-left text-xs"
              >
                {m.email}
              </button>
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="text-text-subtle hover:bg-surface-hover flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium"
          >
            <Plus className="size-3.5" /> Assign someone
          </button>
        )}
        {(add.isError || remove.isError) && (
          <p className="text-destructive text-xs">{(add.error ?? remove.error)?.message}</p>
        )}
      </div>
    </Section>
  );
}

function Labels({
  issue,
  boardId,
  onSaved,
}: {
  issue: IssueDetail;
  boardId: string;
  onSaved: (patch: Partial<IssueDetail>) => void;
}) {
  const queryClient = useQueryClient();
  const labelsKey = ["labels", boardId] as const;
  const { data: labels } = useQuery({ queryKey: labelsKey, queryFn: () => getLabels(boardId) });
  const [name, setName] = useState("");
  // Deleting is board-wide, so it is a two-step gate: the trash icon only
  // asks; this id records which label is being asked about.
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const attach = useMutation({
    mutationFn: (labelId: string) => addLabel(issue.id, labelId),
    onSuccess: (next, labelId) => {
      onSaved({ labels: next.labels });
      // A label just attached is no longer offered, so a delete being asked
      // about it has nothing to point at.
      setDeletingId((current) => (current === labelId ? null : current));
    },
  });
  const detach = useMutation({
    mutationFn: (labelId: string) => removeLabel(issue.id, labelId),
    onSuccess: (next) => onSaved({ labels: next.labels }),
  });
  const create = useMutation({
    mutationFn: () => createLabel(boardId, { name: name.trim() }),
    onSuccess: async (label) => {
      await queryClient.invalidateQueries({ queryKey: labelsKey });
      setName("");
      attach.mutate(label.id);
    },
  });
  const destroy = useMutation({
    mutationFn: (labelId: string) => deleteLabel(labelId),
    onSuccess: () => setDeletingId(null),
    // On every outcome, not only success: a 404 means someone else deleted it
    // first, and the refetch is what takes the ghost out of the offer list.
    // The label was on every card on the board, so the board and this issue
    // refetch too.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: labelsKey }),
        queryClient.invalidateQueries({ queryKey: ["sections", boardId] }),
        queryClient.invalidateQueries({ queryKey: ["issue", issue.id] }),
      ]),
  });

  const available = (labels ?? []).filter((l) => !issue.labels.some((x) => x.id === l.id));
  const deleting = available.find((l) => l.id === deletingId) ?? null;

  return (
    <Section title="Labels">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1">
          {issue.labels.map((label) => (
            <span
              key={label.id}
              className={cn("flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] font-semibold", labelClass(label.color))}
            >
              {label.name}
              <button type="button" onClick={() => detach.mutate(label.id)} aria-label={`Remove ${label.name}`}>
                <X className="size-3" />
              </button>
            </span>
          ))}
          {issue.labels.length === 0 && <p className="text-text-subtlest text-xs">No labels.</p>}
        </div>

        {/* Removing a label from this card returns it here, because the board
            still has it. Without the caption that reads as "it did not go away";
            the trash icon is how it actually goes away, from every card. */}
        {available.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-text-subtlest text-[11px]">Other labels on this board. Click to add, or delete from every card.</p>
            <div className="flex flex-wrap gap-1">
              {available.map((label) => (
                <span
                  key={label.id}
                  className={cn(
                    "flex items-center rounded-sm text-[10px] font-semibold opacity-60 hover:opacity-100 focus-within:opacity-100",
                    labelClass(label.color),
                  )}
                >
                  {/* Inert while a delete is in flight: attaching a label that is
                      being removed would race the cascade and surface as a 500. */}
                  <button
                    type="button"
                    disabled={destroy.isPending}
                    onClick={() => attach.mutate(label.id)}
                    className="px-1.5 py-0.5 disabled:cursor-default"
                  >
                    + {label.name}
                  </button>
                  <button
                    type="button"
                    disabled={destroy.isPending}
                    onClick={() => setDeletingId(label.id)}
                    aria-label={`Delete ${label.name} from this board`}
                    title="Delete from this board"
                    className="pr-1.5 hover:text-destructive disabled:cursor-default"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </span>
              ))}
            </div>
            {deleting && (
              <div className="flex flex-col gap-1.5">
                <p className="text-text-subtle text-xs">
                  Delete “{deleting.name}” from this board? Every card carrying it loses it.
                </p>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={destroy.isPending}
                    onClick={() => destroy.mutate(deleting.id)}
                    className="text-destructive h-7 text-xs"
                  >
                    {destroy.isPending ? "Deleting…" : "Delete label"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeletingId(null)} className="h-7 text-xs">
                    Keep it
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        {(attach.isError || detach.isError || destroy.isError) && (
          <p className="text-destructive text-xs">{(attach.error ?? detach.error ?? destroy.error)?.message}</p>
        )}

        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="New label"
            className="bg-surface h-7 text-xs"
          />
          <Button type="submit" size="sm" variant="outline" disabled={!name.trim() || create.isPending} className="h-7 text-xs">
            Add
          </Button>
        </form>
      </div>
    </Section>
  );
}

function Links({ issue, boardId }: { issue: IssueDetail; boardId: string }) {
  return (
    <Section title="Elsewhere">
      <div className="flex flex-col gap-1.5 text-xs">
        {issue.githubUrl ? (
          <a
            href={issue.githubUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-text-subtle hover:bg-surface-hover flex items-center gap-1.5 rounded-md px-2 py-1.5"
          >
            <ExternalLink className="size-3.5" />
            GitHub issue #{issue.githubNumber}
          </a>
        ) : (
          <p className="text-text-subtlest px-2">
            {issue.repository ? "Not mirrored to GitHub." : "No repository linked to this board."}
          </p>
        )}

        <Link
          to="/boards/$boardId/settings"
          params={{ boardId }}
          className="text-text-subtle hover:bg-surface-hover rounded-md px-2 py-1.5 underline"
        >
          Board integrations
        </Link>
      </div>
    </Section>
  );
}

function GitBranchActions({ issue, boardId }: { issue: IssueDetail; boardId: string }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  const branchName = formatIssueBranchName(issue.key, issue.title);
  const startWork = useMutation({
    mutationFn: () => startWorkOnIssue(issue.id),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["issue", issue.id] }),
        queryClient.invalidateQueries({ queryKey: ["sections", boardId] }),
      ]);
    },
  });

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copied.`);
    } catch (error) {
      setNotice(
        `Could not copy ${label.toLowerCase()}: ${error instanceof Error ? error.message : "clipboard access failed"}`,
      );
    }
  };

  const start = async () => {
    setNotice("");
    try {
      const result = await startWork.mutateAsync();
      await copy(branchName, "Branch name");
      if (result.moved || result.assigned) {
        setNotice(
          (current) =>
            `${result.assigned ? "Assigned to you. " : ""}${result.moved ? "Moved to In Progress. " : ""}${current}`,
        );
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not start work.");
    }
  };

  return (
    <Section title="Git Branch">
      <div className="bg-surface border-border-subtle flex flex-col gap-2 rounded-md border p-3">
        <p className="text-text-strong break-all font-mono text-xs">{branchName}</p>
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={() => void copy(branchName, "Branch name")}>
            <Copy aria-hidden />
            Copy branch
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void copy(formatCheckoutCommand(branchName), "Checkout command")}
          >
            Copy command
          </Button>
        </div>
        <Button type="button" size="sm" onClick={() => void start()} disabled={startWork.isPending}>
          <GitBranch aria-hidden />
          {startWork.isPending ? "Starting…" : "Start Work"}
        </Button>
        {notice && (
          <p className="text-text-subtlest text-xs" role="status" aria-live="polite">
            {notice}
          </p>
        )}
      </div>
    </Section>
  );
}

type TimelineItem =
  | { kind: "comment"; id: string; createdAt: string; comment: IssueDetail["comments"][number] }
  | { kind: "activity"; id: string; createdAt: string; activity: IssueActivity };

type ActivityFilter = "all" | "comments" | "activity";

function relativeTime(createdAt: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

function activityDescription(activity: IssueActivity): string {
  const actor = activity.actor?.email ?? "GitHub";
  const { metadata } = activity;
  switch (activity.type) {
    case "CREATED":
      return metadata.source === "github"
        ? `GitHub opened issue #${metadata.githubNumber ?? "?"}`
        : `${actor} created this issue`;
    case "MOVED":
      return `${actor} moved this from ${metadata.fromSection ?? "another section"} to ${metadata.toSection ?? "a section"}`;
    case "PRIORITY_CHANGED":
      return `${actor} changed priority from ${metadata.from ?? "None"} to ${metadata.to ?? "None"}`;
    case "ASSIGNEE_ADDED":
      return `${actor} assigned ${metadata.targetEmail ?? "a teammate"}`;
    case "ASSIGNEE_REMOVED":
      return `${actor} unassigned ${metadata.targetEmail ?? "a teammate"}`;
    case "LABEL_ADDED":
      return `${actor} added label ${metadata.labelName ?? "a label"}`;
    case "LABEL_REMOVED":
      return `${actor} removed label ${metadata.labelName ?? "a label"}`;
    case "GITHUB_SYNCED":
      return `GitHub synced ${metadata.githubType === "pull_request" ? "PR" : "issue"} #${metadata.githubNumber ?? "?"}`;
  }
}

function ActivityIcon({ type }: { type: IssueActivityType }) {
  const className = "text-text-subtlest size-3.5 shrink-0";
  switch (type) {
    case "CREATED":
      return <CirclePlus className={className} aria-hidden />;
    case "MOVED":
      return <ArrowRightLeft className={className} aria-hidden />;
    case "PRIORITY_CHANGED":
      return <Flag className={className} aria-hidden />;
    case "ASSIGNEE_ADDED":
      return <UserPlus className={className} aria-hidden />;
    case "ASSIGNEE_REMOVED":
      return <UserMinus className={className} aria-hidden />;
    case "LABEL_ADDED":
    case "LABEL_REMOVED":
      return <Tag className={className} aria-hidden />;
    case "GITHUB_SYNCED":
      return <RefreshCw className={className} aria-hidden />;
  }
}

function ActivityFeed({
  issue,
  onAdded,
}: {
  issue: IssueDetail;
  onAdded: (comment: IssueDetail["comments"][number]) => void;
}) {
  const [content, setContent] = useState("");
  const [commentMode, setCommentMode] = useState<EditorMode>("write");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const post = useMutation({
    mutationFn: () => addComment(issue.id, content.trim()),
    onSuccess: (comment) => {
      onAdded(comment);
      setContent("");
      setCommentMode("write");
    },
  });
  const timeline: TimelineItem[] = [
    ...issue.comments.map((comment) => ({
      kind: "comment" as const,
      id: comment.id,
      createdAt: comment.createdAt,
      comment,
    })),
    ...issue.activities.map((activity) => ({
      kind: "activity" as const,
      id: activity.id,
      createdAt: activity.createdAt,
      activity,
    })),
  ].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const visibleItems = timeline.filter(
    (item) => filter === "all" || (filter === "comments" ? item.kind === "comment" : item.kind === "activity"),
  );

  return (
    <div className="bg-surface border-border-subtle flex flex-col gap-3 rounded-lg border p-5 shadow-[var(--shadow-e100)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-text-subtlest text-xs font-bold tracking-wide uppercase">
          Activity {timeline.length > 0 && `(${timeline.length})`}
        </h2>
        <div className="bg-surface-subtle flex rounded-md p-0.5" aria-label="Filter activity">
          {(["all", "comments", "activity"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={filter === option}
              onClick={() => setFilter(option)}
              className={cn(
                "rounded px-2 py-1 text-[11px] font-medium capitalize transition-colors",
                filter === option
                  ? "bg-surface text-text-strong shadow-sm"
                  : "text-text-subtlest hover:text-text-strong",
              )}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {visibleItems.map((item) =>
          item.kind === "activity" ? (
            <div key={`activity-${item.id}`} className="text-text-subtle flex min-w-0 items-center gap-2 text-xs">
              <ActivityIcon type={item.activity.type} />
              <p className="min-w-0 flex-1 truncate">{activityDescription(item.activity)}</p>
              <span aria-hidden>·</span>
              <time className="text-text-subtlest shrink-0" dateTime={item.createdAt}>
                {relativeTime(item.createdAt)}
              </time>
            </div>
          ) : (
            <article key={`comment-${item.id}`} className="flex gap-2.5">
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white",
                  avatarTint(item.comment.user.id),
                )}
              >
                {initials(item.comment.user.email)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-text-subtlest text-xs">
                  {item.comment.user.email} ·{" "}
                  <time dateTime={item.createdAt}>{relativeTime(item.createdAt)}</time>
                </p>
                <MarkdownContent content={item.comment.content} className="mt-1" />
              </div>
            </article>
          ),
        )}
        {visibleItems.length === 0 && (
          <p className="text-text-subtlest text-sm">
            {filter === "comments" ? "No comments yet." : "No activity yet."}
          </p>
        )}
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (content.trim()) post.mutate();
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <label className="text-text-subtlest text-xs font-bold tracking-wide uppercase">New comment</label>
          <WritePreviewToggle mode={commentMode} onChange={setCommentMode} />
        </div>
        {commentMode === "write" ? (
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={3}
            placeholder="Add a comment"
            className="bg-surface text-sm"
          />
        ) : (
          <div className="bg-surface border-border-subtle min-h-20 rounded-md border p-3">
            <MarkdownContent content={content || "Nothing to preview."} />
          </div>
        )}
        <Button
          type="submit"
          size="sm"
          disabled={!content.trim() || post.isPending}
          className="bg-brand hover:bg-brand-hover h-8 self-start text-xs font-semibold text-white"
        >
          {post.isPending ? "Posting…" : "Comment"}
        </Button>
        {post.isError && <p className="text-destructive text-xs">{post.error.message}</p>}
      </form>
    </div>
  );
}

function DangerZone({ issue, boardId, onDeleted }: { issue: IssueDetail; boardId: string; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  // Whether GitHub will be touched is said before the click, not after: the
  // same integration status the Elsewhere panel reads (one query, shared).
  const { data: integrations } = useQuery({ queryKey: ["integrations", boardId], queryFn: () => getIntegrations(boardId) });
  const github = integrations?.find((i) => i.provider === "GITHUB");
  const linked = issue.githubNumber !== null;
  const reachesGitHub = linked && Boolean(github?.connected && github.enabled && github.canWrite);

  // Set only when the card went but GitHub did not do what was promised. The
  // board has nowhere to say that, so it is said here, before leaving.
  const [outcome, setOutcome] = useState<GitHubDeletion | null>(null);
  const remove = useMutation({
    mutationFn: () => deleteIssue(issue.id),
    onSuccess: ({ github: result }) => {
      if (result === null || result.outcome === "deleted") onDeleted();
      else setOutcome(result);
    },
  });

  if (outcome) {
    return (
      <Section title="Danger zone">
        <div className="flex flex-col gap-2">
          <p className="text-text-subtle text-xs" role="status">
            {issue.key} was deleted. GitHub issue #{outcome.number}{" "}
            {outcome.outcome === "closed"
              ? "was closed, not deleted — GitHub only lets the repository owner or an admin delete issues"
              : "was left as it is"}
            {outcome.detail ? ` (${outcome.detail}).` : "."}
          </p>
          <Button size="sm" variant="outline" onClick={onDeleted} className="h-7 w-fit text-xs">
            Back to board
          </Button>
        </div>
      </Section>
    );
  }

  return (
    <Section title="Danger zone">
      {confirming ? (
        <div className="flex flex-col gap-2">
          <p className="text-text-subtle text-xs">
            Delete {issue.key} permanently?
            {linked &&
              (reachesGitHub
                ? ` GitHub issue #${issue.githubNumber} in ${issue.repository} will be deleted too.`
                : ` GitHub issue #${issue.githubNumber} stays: the GitHub App cannot write to ${issue.repository ?? "the repository"}.`)}
          </p>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
              className="text-destructive h-7 text-xs"
            >
              {remove.isPending ? "Deleting…" : "Yes, delete"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} className="h-7 text-xs">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="text-text-subtle hover:text-destructive flex items-center gap-1.5 px-2 py-1 text-xs"
        >
          <Trash2 className="size-3.5" /> Delete this issue
        </button>
      )}
      {remove.isError && <p className="text-destructive text-xs">{remove.error.message}</p>}
    </Section>
  );
}
