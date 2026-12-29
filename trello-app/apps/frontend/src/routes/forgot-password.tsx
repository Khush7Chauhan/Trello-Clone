/** src/routes/forgot-password.tsx -> "/forgot-password"
 *
 * Asks for an address and always answers the same way. The server sends a
 * reset link only if the address has an account, and tells this page nothing
 * either way — so the page cannot be used to learn who has an account.
 */
import { useMutation } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { TrelloMark } from "@/components/app/trello-mark";
import { useLightOnly } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { forgotPassword } from "@/lib/api";

export const Route = createFileRoute("/forgot-password")({
  component: ForgotPassword,
});

function ForgotPassword() {
  useLightOnly();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const request = useMutation({
    mutationFn: forgotPassword,
    onSuccess: (_result, email) => setSentTo(email),
  });

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    request.mutate(String(new FormData(e.currentTarget).get("email")));
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#FAFBFC] px-4 py-12">
      <Card className="w-full max-w-100 rounded-lg border-0 py-10 shadow-[0_2px_10px_rgba(9,30,66,0.08)]">
        <CardContent className="flex flex-col gap-6 px-10">
          <div className="flex items-center justify-center gap-2">
            <TrelloMark />
            <span className="text-[26px] font-bold tracking-tight text-[#172B4D]">Trello</span>
          </div>

          {sentTo ? (
            <>
              <h1 className="text-center text-base font-semibold text-[#172B4D]">Check your email</h1>
              <p className="text-center text-sm text-[#44546F]" role="status">
                If {sentTo} has an account, a link to choose a new password is on its way. It expires in an hour.
              </p>
            </>
          ) : (
            <>
              <h1 className="text-center text-base font-semibold text-[#172B4D]">Forgot your password?</h1>
              <p className="text-center text-sm text-[#44546F]">
                Enter the address you signed up with and we will email you a link to choose a new one.
              </p>
              <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="email" className="text-xs font-semibold text-[#44546F]">
                    Email <span className="text-destructive">*</span>
                  </Label>
                  <Input id="email" name="email" type="email" required placeholder="Enter your email" className="h-10" />
                </div>
                <Button
                  type="submit"
                  disabled={request.isPending}
                  className="h-10 w-full bg-[#0C66E4] font-semibold text-white hover:bg-[#0055CC]"
                >
                  {request.isPending ? "Sending…" : "Send reset link"}
                </Button>
                {request.isError && <p className="text-center text-sm text-destructive">{request.error.message}</p>}
              </form>
            </>
          )}

          <div className="border-t pt-5">
            <p className="text-center text-xs text-muted-foreground">
              <Link to="/signin" className="hover:underline">
                Back to sign in
              </Link>
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
