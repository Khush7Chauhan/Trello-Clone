/** src/routes/reset-password.tsx -> "/reset-password"
 *
 * Where the reset link from the email lands. The token in the URL is the
 * whole credential: the server swaps the password only for a link that is
 * unused and less than an hour old, and signs the person in on success.
 */
import { useMutation } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { TrelloMark } from "@/components/app/trello-mark";
import { useLightOnly } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resetPassword } from "@/lib/api";

export const Route = createFileRoute("/reset-password")({
  component: ResetPassword,
  validateSearch: (search: Record<string, unknown>): { token?: string } => ({
    token: typeof search.token === "string" && search.token.length > 0 ? search.token : undefined,
  }),
});

function ResetPassword() {
  useLightOnly();
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  const [mismatch, setMismatch] = useState(false);

  const reset = useMutation({
    mutationFn: resetPassword,
    onSuccess: ({ token: session }) => {
      localStorage.setItem("token", session);
      navigate({ to: "/boards" });
    },
  });

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!token) return;
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password"));
    if (password !== String(form.get("confirm"))) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    reset.mutate({ token, password });
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#FAFBFC] px-4 py-12">
      <Card className="w-full max-w-100 rounded-lg border-0 py-10 shadow-[0_2px_10px_rgba(9,30,66,0.08)]">
        <CardContent className="flex flex-col gap-6 px-10">
          <div className="flex items-center justify-center gap-2">
            <TrelloMark />
            <span className="text-[26px] font-bold tracking-tight text-[#172B4D]">Trello</span>
          </div>

          {!token ? (
            <p className="text-center text-sm text-[#44546F]">
              This link is missing its token. Ask for a new one from{" "}
              <Link to="/forgot-password" className="text-[#0C66E4] hover:underline">
                Forgot password
              </Link>
              .
            </p>
          ) : (
            <>
              <h1 className="text-center text-base font-semibold text-[#172B4D]">Choose a new password</h1>
              <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="password" className="text-xs font-semibold text-[#44546F]">
                    New password <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="password"
                    name="password"
                    type="password"
                    required
                    minLength={8}
                    placeholder="At least 8 characters"
                    className="h-10"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="confirm" className="text-xs font-semibold text-[#44546F]">
                    Confirm new password <span className="text-destructive">*</span>
                  </Label>
                  <Input id="confirm" name="confirm" type="password" required placeholder="Type it again" className="h-10" />
                </div>
                <Button
                  type="submit"
                  disabled={reset.isPending}
                  className="h-10 w-full bg-[#0C66E4] font-semibold text-white hover:bg-[#0055CC]"
                >
                  {reset.isPending ? "Saving…" : "Set new password"}
                </Button>
                {mismatch && <p className="text-center text-sm text-destructive">The two passwords do not match.</p>}
                {reset.isError && (
                  <p className="text-center text-sm text-destructive">
                    {reset.error.message}.{" "}
                    <Link to="/forgot-password" className="underline">
                      Ask for a new link
                    </Link>
                  </p>
                )}
              </form>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
