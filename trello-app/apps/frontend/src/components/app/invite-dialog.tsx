/**
 * Invite someone by email, the way GitHub asks for a collaborator.
 *
 * Membership is organization scoped, not board scoped, so this grants access to
 * every board in the workspace. The copy says so rather than implying the
 * invite is limited to the board it was opened from.
 *
 * Invitations are delivered as links so this flow has no email-provider
 * dependency.
 */
import { useMutation } from "@tanstack/react-query";
import { Check, Copy, Link2, UserPlus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { inviteMember, type InviteResult } from "@/lib/api";

export function InviteDialog({ orgId, orgName }: { orgId: string; orgName: string }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const invite = useMutation<InviteResult, Error, { orgId: string; email: string }>({
    mutationFn: inviteMember,
  });

  function reset() {
    setEmail("");
    setCopied(false);
    setCopyError(null);
    invite.reset();
  }

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setCopyError(null);
    } catch (error) {
      setCopied(false);
      setCopyError(error instanceof Error ? error.message : "Clipboard access failed");
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger
        aria-label="Invite someone"
        title="Invite someone"
        className="border-surface bg-surface-subtle text-text-subtle hover:bg-surface-hover focus-visible:ring-ring/50 flex size-7 items-center justify-center rounded-full border-2 outline-none transition-colors focus-visible:ring-[3px]"
      >
        <UserPlus className="size-3.5" />
      </DialogTrigger>

      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite to {orgName}</DialogTitle>
          <DialogDescription>
            They will be able to see every board in this workspace. The invitation expires in 7 days.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = email.trim();
            if (trimmed) invite.mutate({ orgId, email: trimmed });
          }}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="invite-email" className="text-text-subtle text-xs font-semibold">
              Email address
            </Label>
            <Input
              id="invite-email"
              type="email"
              required
              autoFocus
              placeholder="name@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-10"
            />
          </div>

          <Button type="submit" disabled={invite.isPending || !email.trim()} className="h-10 w-full">
            <Link2 className="size-4" />
            {invite.isPending ? "Creating link…" : "Create invite link"}
          </Button>
        </form>

        {invite.isError && <p className="text-destructive mt-3 text-sm">{invite.error.message}</p>}

        {invite.isSuccess && (
          <div className="border-border-subtle mt-3 flex flex-col gap-2 rounded-md border p-3">
            <p className="text-text-subtle flex items-center gap-2 text-sm">
              <Link2 className="size-4 shrink-0" />
              Share this invitation link with {invite.data.email}.
            </p>
            <div className="flex items-center gap-2">
              <Input aria-label="Invite link" readOnly value={invite.data.link} className="min-w-0 flex-1 font-mono text-xs" />
              <Button
                type="button"
                variant="outline"
                onClick={() => copyLink(invite.data.link)}
                className="h-8 shrink-0"
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copied ? "Copied" : "Copy invite link"}
              </Button>
            </div>
            {copyError && <p role="alert" className="text-destructive text-xs">Could not copy the link: {copyError}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
