import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, Search, Settings, User } from "lucide-react";
import { useState } from "react";

import { CommandPalette } from "@/components/app/command-palette";
import { WorkspaceMark } from "@/components/app/workspace-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserAvatar } from "@/components/app/user-avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { me } from "@/lib/api";

export function AppNavbar() {
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Shared cache key with the sidebar: both read the same single request.
  const { data: user } = useQuery({ queryKey: ["me"], queryFn: me, retry: false });

  function handleLogout() {
    localStorage.removeItem("token");
    navigate({ to: "/signin" });
  }

  return (
    <header className="border-border-subtle bg-surface sticky top-0 z-40 flex h-14 shrink-0 items-center gap-4 border-b px-4">
      <Link to="/boards" className="flex shrink-0 items-center gap-1.5">
        <WorkspaceMark className="size-7" />
        <span className="text-text-strong text-sm font-semibold tracking-tight">Workspace</span>
      </Link>

      <button
        type="button"
        aria-label="Search issues and boards"
        title="Search issues and boards"
        onClick={() => setPaletteOpen(true)}
        className="bg-surface-sunken text-text-subtlest hover:bg-surface-hover focus-visible:bg-surface focus-visible:ring-ring/50 mx-auto flex h-9 w-full max-w-xl min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-left text-sm outline-none transition-colors focus-visible:ring-[3px]"
      >
        <Search aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Search issues &amp; boards...</span>
        <kbd className="border-border-subtle text-text-subtlest hidden shrink-0 rounded border px-1.5 py-0.5 text-[10px] sm:inline-flex">
          ⌘K / Ctrl K
        </kbd>
      </button>

      <ThemeToggle />

      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Account menu"
          className="focus-visible:ring-ring/50 flex size-8 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-[3px]"
        >
          {user?.email ? (
            <UserAvatar email={user.email} px={32} title="Account menu" />
          ) : (
            // Before /me resolves there is no email to derive anything from.
            <span className="bg-surface-subtle text-text-subtlest flex size-8 items-center justify-center rounded-full">
              <User className="size-4" />
            </span>
          )}
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel className="text-muted-foreground truncate text-xs font-normal">
            {user?.email ?? "Signed in"}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled>
            <Settings />
            Settings
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleLogout}>
            <LogOut />
            Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </header>
  );
}
