/** src/routes/my-issues.tsx -> "/my-issues" — every issue assigned to the caller, across workspaces. */
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { GitBranchPlus, ListChecks, Search } from "lucide-react";
import { useMemo, useState } from "react";

import { AppNavbar } from "@/components/app/app-navbar";
import { AppSidebar } from "@/components/app/app-sidebar";
import { Input } from "@/components/ui/input";
import { PRIORITIES, getMyIssues, type MyIssue, type Priority } from "@/lib/api";
import { PRIORITY_MARK, labelClass } from "@/lib/issue-style";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/my-issues")({
  component: MyIssuesPage,
});

type GroupBy = "status" | "board";

type IssueGroup = { key: string; title: string; subtitle?: string; issues: MyIssue[] };

const KIND_ORDER: Record<string, number> = { BACKLOG: 0, TODO: 1, INPROGRESS: 2, REVIEW: 3, DONE: 4 };

function MyIssuesPage() {
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState<Priority | "ALL">("ALL");
  const [board, setBoard] = useState<string>("ALL");
  const [groupBy, setGroupBy] = useState<GroupBy>("status");

  const { data, isPending, isError, error } = useQuery({
    queryKey: ["my-issues"],
    queryFn: () => getMyIssues(),
  });
  const allIssues = data ?? [];

  // Board filter options come from the assigned issues themselves, so every
  // choice can actually narrow the list.
  const boards = useMemo(() => {
    const map = new Map<string, { id: string; title: string }>();
    for (const issue of allIssues) map.set(issue.board.id, issue.board);
    return [...map.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [allIssues]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allIssues.filter(
      (issue) =>
        (priority === "ALL" || issue.priority === priority) &&
        (board === "ALL" || issue.board.id === board) &&
        (needle === "" ||
          issue.title.toLowerCase().includes(needle) ||
          issue.key.toLowerCase().includes(needle)),
    );
  }, [allIssues, board, priority, query]);

  const groups = useMemo<IssueGroup[]>(() => {
    const byKey = new Map<string, IssueGroup>();
    for (const issue of filtered) {
      const key =
        groupBy === "status" ? (issue.section.kind ?? `custom:${issue.section.title}`) : issue.board.id;
      let group = byKey.get(key);
      if (!group) {
        group =
          groupBy === "status"
            ? { key, title: issue.section.title, issues: [] }
            : { key, title: issue.board.title, subtitle: issue.organization.name, issues: [] };
        byKey.set(key, group);
      }
      group.issues.push(issue);
    }
    const list = [...byKey.values()];
    if (groupBy === "status") {
      list.sort((a, b) => (KIND_ORDER[a.key] ?? 99) - (KIND_ORDER[b.key] ?? 99) || a.title.localeCompare(b.title));
    } else {
      list.sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [filtered, groupBy]);

  return (
    <div className="bg-surface-sunken flex min-h-dvh flex-col">
      <AppNavbar />

      <div className="flex min-h-0 flex-1">
        <AppSidebar />

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="border-border-subtle bg-surface flex shrink-0 flex-wrap items-center gap-3 border-b px-6 py-3">
            <div className="min-w-0">
              <h1 className="text-text-strong truncate text-lg font-semibold">My Issues</h1>
              <p className="text-text-subtlest truncate text-xs">
                {data ? `${filtered.length} of ${allIssues.length} assigned` : "Assigned to you across workspaces"}
              </p>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="text-text-subtlest pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
                />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by title or key"
                  aria-label="Filter my issues"
                  className="bg-surface-sunken h-9 w-64 pl-8 text-sm"
                />
              </div>

              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as Priority | "ALL")}
                aria-label="Filter by priority"
                className="border-border-subtle bg-surface text-text-subtle h-9 rounded-md border px-2 text-sm"
              >
                <option value="ALL">All priorities</option>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_MARK[p].label}
                  </option>
                ))}
              </select>

              <select
                value={board}
                onChange={(e) => setBoard(e.target.value)}
                aria-label="Filter by board"
                className="border-border-subtle bg-surface text-text-subtle h-9 rounded-md border px-2 text-sm"
              >
                <option value="ALL">All boards</option>
                {boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-2">
                <span className="text-text-subtlest hidden text-xs sm:inline">Group by</span>
                <div
                  role="group"
                  aria-label="Group by"
                  className="bg-surface-subtle flex items-center rounded-md p-0.5"
                >
                  {(
                    [
                      ["status", "Status"],
                      ["board", "Board"],
                    ] as const
                  ).map(([option, label]) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={groupBy === option}
                      onClick={() => setGroupBy(option)}
                      className={cn(
                        "rounded px-2 py-1 text-[11px] font-medium transition-colors",
                        groupBy === option
                          ? "bg-surface text-text-strong shadow-sm"
                          : "text-text-subtlest hover:text-text-strong",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </header>

          {isPending && <p className="text-text-subtlest p-6 text-sm">Loading…</p>}
          {isError && (
            <p className="text-destructive p-6 text-sm">
              {error.message} —{" "}
              <Link to="/signin" className="underline">
                sign in again
              </Link>
            </p>
          )}

          {data && (
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-6">
              {groups.length === 0 ? (
                <div className="border-border-subtle bg-surface flex flex-col items-center gap-1 rounded-lg border px-6 py-12 text-center shadow-[var(--shadow-e100)]">
                  {allIssues.length === 0 ? (
                    <>
                      <ListChecks aria-hidden="true" className="text-text-subtlest mb-2 size-8" />
                      <p className="text-text-strong text-sm font-semibold">No issues assigned to you yet</p>
                      <p className="text-text-subtlest text-sm">
                        Assign a card to yourself and it will show up here, across every workspace.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-text-strong text-sm font-semibold">No issues match these filters</p>
                      <p className="text-text-subtlest text-sm">Try a different search or clear a filter.</p>
                    </>
                  )}
                </div>
              ) : (
                groups.map((group) => (
                  <section key={group.key}>
                    <div className="flex items-baseline gap-2 pb-2">
                      <h2 className="text-text-strong text-sm font-semibold">{group.title}</h2>
                      {group.subtitle && <span className="text-text-subtlest text-xs">{group.subtitle}</span>}
                      <span className="text-text-subtlest text-xs">{group.issues.length}</span>
                    </div>

                    <ul className="border-border-subtle bg-surface divide-border-subtle divide-y overflow-hidden rounded-lg border shadow-[var(--shadow-e100)]">
                      {group.issues.map((issue) => (
                        <li key={issue.id}>
                          <Link
                            to="/boards/$boardId/issues/$issueId"
                            params={{ boardId: issue.board.id, issueId: issue.id }}
                            className="hover:bg-surface-hover flex items-center gap-3 px-4 py-2.5 transition-colors"
                          >
                            <span className="text-text-subtle w-20 shrink-0 font-mono text-xs font-medium">
                              {issue.key}
                            </span>
                            {issue.parentId && (
                              <span className="text-text-subtlest" title="Sub-issue" aria-label="Sub-issue">
                                <GitBranchPlus className="size-3" aria-hidden />
                              </span>
                            )}
                            {issue.priority && (
                              <span
                                className={cn(
                                  "w-5 shrink-0 text-xs font-bold",
                                  PRIORITY_MARK[issue.priority].className,
                                )}
                                title={`${PRIORITY_MARK[issue.priority].label} priority`}
                              >
                                {PRIORITY_MARK[issue.priority].glyph}
                              </span>
                            )}

                            <span className="text-text-strong min-w-0 flex-1 truncate text-sm">{issue.title}</span>

                            {issue.subIssueCount > 0 && (
                              <span
                                className={cn(
                                  "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium",
                                  issue.completedSubIssueCount === issue.subIssueCount
                                    ? "bg-success-subtle text-success-text"
                                    : "text-text-subtlest",
                                )}
                                title={`${issue.completedSubIssueCount} of ${issue.subIssueCount} sub-issues done`}
                              >
                                <ListChecks className="size-3" aria-hidden />
                                {issue.completedSubIssueCount}/{issue.subIssueCount}
                              </span>
                            )}

                            <span className="hidden shrink-0 gap-1 md:flex">
                              {issue.labels.slice(0, 2).map((label) => (
                                <span
                                  key={label.id}
                                  className={cn(
                                    "rounded-sm px-1.5 py-0.5 text-[10px] font-semibold",
                                    labelClass(label.color),
                                  )}
                                >
                                  {label.name}
                                </span>
                              ))}
                            </span>

                            <span
                              className="bg-surface-subtle text-text-subtle hidden shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] font-medium sm:inline-flex"
                              title={`${issue.organization.name} · ${issue.board.title}`}
                            >
                              {issue.board.title}
                            </span>

                            <span className="bg-surface-subtle text-text-subtle hidden w-28 shrink-0 truncate rounded-full px-2 py-0.5 text-center text-[11px] font-medium sm:inline-block">
                              {issue.section.title}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
