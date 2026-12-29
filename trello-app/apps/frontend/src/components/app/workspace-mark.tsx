import { LayoutGrid } from "lucide-react";

import { cn } from "@/lib/utils";

export function WorkspaceMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-primary text-primary-foreground flex items-center justify-center rounded-md",
        className,
      )}
    >
      <LayoutGrid className="size-1/2" />
    </span>
  );
}
