import { useDroppable } from "@dnd-kit/react";
import { SlidersHorizontal } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SectionKind } from "@/lib/api";
import { canMove, kindOf } from "@/lib/board";
import { cn } from "@/lib/utils";

/**
 * One droppable column. Its own component so useDroppable runs once per column,
 * below DragDropProvider. The header lives here because the WIP state it shows
 * (count, limit, warning) is a property of the column itself.
 *
 * WIP limits are a soft visual warning: dropping a card into a full or
 * over-limit column is never refused here or by the backend.
 */
export function BoardColumn({
  id,
  kind,
  title,
  count,
  wipLimit,
  onSetWipLimit,
  children,
}: {
  id: string;
  kind: SectionKind | null;
  title: string;
  count: number;
  wipLimit: number | null;
  /** Persists the limit through PUT /section/:sectionId. `null` clears it. */
  onSetWipLimit: (sectionId: string, wipLimit: number | null) => Promise<unknown>;
  children: ReactNode;
}) {
  const { ref, isDropTarget } = useDroppable({
    id,
    accept: (source) => canMove(kindOf(source.type), kind),
  });

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const atLimit = wipLimit !== null && count === wipLimit;
  const overLimit = wipLimit !== null && count > wipLimit;

  function openEditor() {
    setDraft(wipLimit === null ? "" : String(wipLimit));
    setError(null);
    setEditing(true);
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = Number(draft);
    if (!draft.trim() || !Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      setError("Enter a whole number from 1 to 100");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSetWipLimit(id, parsed);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save WIP limit");
    } finally {
      setSaving(false);
    }
  }

  async function clearLimit() {
    setSaving(true);
    setError(null);
    try {
      await onSetWipLimit(id, null);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear WIP limit");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      ref={ref}
      className={cn(
        "bg-surface-subtle relative flex min-w-40 flex-1 basis-0 flex-col rounded-xl border border-transparent p-2 shadow-[var(--shadow-e100)] transition-colors",
        atLimit && "border-warning/50",
        overLimit && "border-warning bg-warning-subtle",
        isDropTarget && "ring-brand ring-2",
      )}
    >
      <div className="relative flex items-center gap-2 px-2 py-1.5">
        <h2 className="text-text-strong text-sm font-semibold">{title}</h2>
        <span
          className={cn(
            "text-xs tabular-nums",
            overLimit ? "text-warning-text font-semibold" : "text-text-subtlest",
          )}
          title={wipLimit !== null ? `${count} of ${wipLimit} WIP limit` : undefined}
        >
          {wipLimit !== null ? `${count} / ${wipLimit}` : count}
        </span>
        {overLimit && (
          <span
            title={`Over WIP limit: ${count} cards in a column limited to ${wipLimit}`}
            className="bg-warning text-white rounded-sm px-1.5 py-0.5 text-[10px] font-semibold"
          >
            Over WIP
          </span>
        )}
        {!overLimit && atLimit && (
          <span
            title={`At WIP limit: ${count} of ${wipLimit}`}
            className="text-warning-text rounded-sm px-1.5 py-0.5 text-[10px] font-semibold"
          >
            At limit
          </span>
        )}

        <button
          type="button"
          onClick={() => (editing ? setEditing(false) : openEditor())}
          aria-label={`Set WIP limit for ${title}`}
          aria-expanded={editing}
          title="Set WIP limit"
          className="text-text-subtlest hover:text-text-strong hover:bg-surface-hover focus-visible:ring-ring/50 ml-auto flex size-6 shrink-0 items-center justify-center rounded outline-none transition-colors focus-visible:ring-[3px]"
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
        </button>

        {editing && (
          <form
            onSubmit={save}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
            }}
            className="border-border-subtle bg-surface absolute top-full right-1 z-20 mt-1 flex w-56 flex-col gap-2 rounded-md border p-2 shadow-[var(--shadow-e200)]"
          >
            <label
              htmlFor={`wip-limit-${id}`}
              className="text-text-subtlest text-[11px] font-semibold tracking-wide uppercase"
            >
              WIP limit (1–100)
            </label>
            <Input
              id={`wip-limit-${id}`}
              autoFocus
              type="number"
              min={1}
              max={100}
              step={1}
              inputMode="numeric"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="No limit"
              aria-label={`WIP limit for ${title}`}
              className="bg-surface-sunken h-8 text-sm"
            />
            {error && <p className="text-destructive text-[11px]">{error}</p>}
            <div className="flex items-center gap-1.5">
              <Button
                type="submit"
                size="sm"
                disabled={saving}
                className="bg-brand hover:bg-brand-hover h-7 flex-1 text-xs font-semibold text-white"
              >
                {saving ? "Saving…" : "Save"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving || wipLimit === null}
                onClick={clearLimit}
                className="text-text-subtle h-7 px-2 text-xs"
              >
                Clear
              </Button>
            </div>
          </form>
        )}
      </div>

      {children}
    </section>
  );
}
