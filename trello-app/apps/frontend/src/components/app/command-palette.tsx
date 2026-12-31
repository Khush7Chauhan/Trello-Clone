import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import {
  ArrowRight,
  LayoutGrid,
  ListTodo,
  Moon,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useTheme } from "@/components/theme-provider";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PRIORITY_MARK } from "@/lib/issue-style";
import { searchWorkspace } from "@/lib/api";

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedValue, setSelectedValue] = useState("action-workspaces");
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, toggleTheme } = useTheme();
  const boardId = location.pathname.match(/^\/boards\/([^/]+)/)?.[1];

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebouncedQuery("");
    }
  }, [open]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && open) {
        event.preventDefault();
        onOpenChange(false);
        return;
      }

      const hasModifier = event.metaKey || event.ctrlKey;
      if (hasModifier && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(true);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenChange, open]);

  const search = useQuery({
    queryKey: ["workspace-search", debouncedQuery],
    queryFn: () => searchWorkspace(debouncedQuery),
    enabled: open && debouncedQuery.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const issues =
    debouncedQuery && !search.isError ? (search.data?.issues ?? []) : [];
  const boards =
    debouncedQuery && !search.isError ? (search.data?.boards ?? []) : [];
  const isSearching = query.trim() !== debouncedQuery || search.isFetching;
  const firstIssueId = issues[0]?.id;
  const firstBoardId = boards[0]?.id;

  useEffect(() => {
    if (firstIssueId) setSelectedValue(`issue:${firstIssueId}`);
    else if (firstBoardId) setSelectedValue(`board:${firstBoardId}`);
    else setSelectedValue("action-workspaces");
  }, [debouncedQuery, firstBoardId, firstIssueId]);

  function openIssue(issueId: string, targetBoardId: string) {
    onOpenChange(false);
    navigate({
      to: "/boards/$boardId/issues/$issueId",
      params: { boardId: targetBoardId, issueId },
    });
  }

  function openBoard(targetBoardId: string) {
    onOpenChange(false);
    navigate({ to: "/boards/$boardId", params: { boardId: targetBoardId } });
  }

  function goToWorkspaces() {
    onOpenChange(false);
    navigate({ to: "/boards" });
  }

  function goToMyIssues() {
    onOpenChange(false);
    navigate({ to: "/my-issues" });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl overflow-hidden p-0">
        <DialogHeader className="sr-only mb-0">
          <DialogTitle>Command Palette</DialogTitle>
          <DialogDescription>
            Search issues and boards or choose a quick action.
          </DialogDescription>
        </DialogHeader>

        <Command
          aria-label="Search issues and boards"
          value={selectedValue}
          onValueChange={setSelectedValue}
          shouldFilter={false}
          vimBindings={false}
          className="bg-surface text-text-strong overflow-hidden rounded-lg"
        >
          <div className="border-border-subtle flex items-center gap-3 border-b px-4 pr-14">
            <Search
              aria-hidden="true"
              className="text-text-subtlest size-4 shrink-0"
            />
            <Command.Input
              autoFocus
              maxLength={100}
              value={query}
              onValueChange={setQuery}
              placeholder="Search issues and boards..."
              aria-label="Search issues and boards"
              className="text-text-strong placeholder:text-text-subtlest h-14 min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
            <kbd className="border-border-subtle text-text-subtlest rounded border px-1.5 py-0.5 text-[10px]">
              ESC
            </kbd>
          </div>

          <Command.List
            label="Search results and quick actions"
            className="max-h-[min(65vh,32rem)] overflow-y-auto p-2 outline-none"
          >
            {isSearching && debouncedQuery.length > 0 && (
              <Command.Loading
                progress={50}
                className="text-text-subtlest px-3 py-2 text-xs"
                aria-label="Searching"
              >
                Searching…
              </Command.Loading>
            )}

            {search.isError && (
              <p role="alert" className="text-destructive px-3 py-2 text-sm">
                {search.error.message}
              </p>
            )}

            {debouncedQuery &&
              !search.isFetching &&
              !search.isError &&
              issues.length === 0 &&
              boards.length === 0 && (
                <p className="text-text-subtlest px-3 py-3 text-center text-sm">
                  No matching issues or boards.
                </p>
              )}

            {!query.trim() && (
              <p className="text-text-subtlest px-3 py-3 text-center text-sm">
                Search by issue key, title, description, or board name.
              </p>
            )}

            {issues.length > 0 && (
              <Command.Group
                heading="Issues"
                className="[&_[cmdk-group-heading]]:text-text-subtlest [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide"
              >
                {issues.map((issue) => {
                  const priority = issue.priority
                    ? PRIORITY_MARK[issue.priority]
                    : null;
                  return (
                    <Command.Item
                      key={issue.id}
                      value={`issue:${issue.id}`}
                      onSelect={() => openIssue(issue.id, issue.boardId)}
                      className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
                    >
                      <span className="bg-surface-subtle text-text-subtle w-16 shrink-0 rounded px-1.5 py-1 text-center font-mono text-[11px] font-semibold">
                        {issue.key}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="text-text-strong block truncate">
                          {issue.title}
                        </span>
                        <span className="text-text-subtlest block truncate text-xs">
                          {issue.boardTitle} · {issue.sectionTitle}
                        </span>
                      </span>
                      {priority && (
                        <span
                          aria-label={`${priority.label} priority`}
                          title={`${priority.label} priority`}
                          className={`shrink-0 text-xs font-bold ${priority.className}`}
                        >
                          {priority.glyph}
                        </span>
                      )}
                      <ArrowRight
                        aria-hidden="true"
                        className="text-text-subtlest size-3.5 shrink-0"
                      />
                    </Command.Item>
                  );
                })}
              </Command.Group>
            )}

            {boards.length > 0 && (
              <Command.Group
                heading="Boards"
                className="[&_[cmdk-group-heading]]:text-text-subtlest [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide"
              >
                {boards.map((board) => (
                  <Command.Item
                    key={board.id}
                    value={`board:${board.id}`}
                    onSelect={() => openBoard(board.id)}
                    className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
                  >
                    <LayoutGrid
                      aria-hidden="true"
                      className="text-text-subtlest size-4 shrink-0"
                    />
                    <span className="bg-surface-subtle text-text-subtle shrink-0 rounded px-1.5 py-1 font-mono text-[11px] font-semibold">
                      {board.keyPrefix}
                    </span>
                    <span className="text-text-strong min-w-0 flex-1 truncate">
                      {board.title}
                    </span>
                    <ArrowRight
                      aria-hidden="true"
                      className="text-text-subtlest size-3.5 shrink-0"
                    />
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            <Command.Separator
              alwaysRender
              className="bg-border-subtle mx-2 my-2 h-px"
            />

            <Command.Group
              heading="Quick Actions"
              className="[&_[cmdk-group-heading]]:text-text-subtlest [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide"
            >
              <Command.Item
                value="action-workspaces"
                onSelect={goToWorkspaces}
                className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
              >
                <LayoutGrid
                  aria-hidden="true"
                  className="text-text-subtlest size-4"
                />
                Go to Workspaces
                <kbd className="text-text-subtlest ml-auto font-mono text-xs">
                  /boards
                </kbd>
              </Command.Item>
              <Command.Item
                value="action-my-issues"
                onSelect={goToMyIssues}
                className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
              >
                <ListTodo
                  aria-hidden="true"
                  className="text-text-subtlest size-4"
                />
                Go to My Issues
                <kbd className="text-text-subtlest ml-auto font-mono text-xs">
                  /my-issues
                </kbd>
              </Command.Item>
              <Command.Item
                value="action-theme"
                onSelect={() => {
                  toggleTheme();
                  onOpenChange(false);
                }}
                className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
              >
                {theme === "dark" ? (
                  <Sun
                    aria-hidden="true"
                    className="text-text-subtlest size-4"
                  />
                ) : (
                  <Moon
                    aria-hidden="true"
                    className="text-text-subtlest size-4"
                  />
                )}
                Toggle Dark/Light Theme
                <kbd className="text-text-subtlest ml-auto text-xs">
                  {theme === "dark" ? "Light" : "Dark"}
                </kbd>
              </Command.Item>
              {boardId && (
                <>
                  <Command.Item
                    value="action-settings"
                    onSelect={() => {
                      onOpenChange(false);
                      navigate({
                        to: "/boards/$boardId/settings",
                        params: { boardId },
                      });
                    }}
                    className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
                  >
                    <Settings
                      aria-hidden="true"
                      className="text-text-subtlest size-4"
                    />
                    Board Settings
                  </Command.Item>
                  <Command.Item
                    value="action-issues"
                    onSelect={() => {
                      onOpenChange(false);
                      navigate({
                        to: "/boards/$boardId/issues",
                        params: { boardId },
                      });
                    }}
                    className="text-text-subtle data-[selected=true]:bg-surface-hover data-[selected=true]:text-text-strong flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm outline-none"
                  >
                    <ListTodo
                      aria-hidden="true"
                      className="text-text-subtlest size-4"
                    />
                    Issues List
                  </Command.Item>
                </>
              )}
            </Command.Group>
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
