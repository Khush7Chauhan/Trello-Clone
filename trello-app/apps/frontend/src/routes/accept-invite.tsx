/** src/routes/accept-invite.tsx -> "/accept-invite"
 *
 * Where the copied invitation link lands. The backend mints
 * APP_URL/accept-invite?token=… and, once asked, says what the link is
 * about: the workspace, the address it was issued to, and whether that
 * address already has an account.
 *
 * Signed out, that answer picks exactly one door — create an account for the
 * address, or sign in to the one it has — with the address carried along and
 * the token parked, so the accept happens here afterwards in one place.
 * Signed in, it redeems immediately. The invite is bound server-side to the
 * invited address, so redeeming under the wrong account is refused; that case
 * offers to switch, or to leave, which drops the parked token.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { WorkspaceMark } from "@/components/app/workspace-mark";
import { useLightOnly } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { acceptInvite, getInvite } from "@/lib/api";
import { PENDING_INVITE_KEY } from "@/lib/invite";

export const Route = createFileRoute("/accept-invite")({
  component: AcceptInvite,
  validateSearch: (search: Record<string, unknown>): { token?: string } => ({
    token: typeof search.token === "string" && search.token.length > 0 ? search.token : undefined,
  }),
});

function AcceptInvite() {
  useLightOnly();
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  // State, not a plain read: switching accounts signs out on this very page,
  // and the page must re-render into its signed-out shape when that happens.
  const [signedIn, setSignedIn] = useState(() => Boolean(localStorage.getItem("token")));

  const details = useQuery({
    queryKey: ["invite", token],
    queryFn: () => getInvite(token!),
    enabled: Boolean(token),
    retry: false,
  });
  const invite = details.data;

  const accept = useMutation({
    mutationFn: acceptInvite,
    onSuccess: () => {
      localStorage.removeItem(PENDING_INVITE_KEY);
      navigate({ to: "/boards" });
    },
  });

  // Redeem once on arrival when signed in. The ref, not mutation state, guards
  // the effect against StrictMode's double-invoke firing two accepts.
  const fired = useRef(false);
  useEffect(() => {
    if (!token || !signedIn || fired.current) return;
    fired.current = true;
    accept.mutate(token);
  }, [token, signedIn, accept]);

  useEffect(() => {
    if (token && !signedIn) localStorage.setItem(PENDING_INVITE_KEY, token);
  }, [token, signedIn]);

  function switchAccount() {
    // Park the token first — the effect above parks it only for a visitor who
    // arrived signed out — then sign out and stay: the signed-out shape below
    // offers the one door that fits the invited address.
    if (token) localStorage.setItem(PENDING_INVITE_KEY, token);
    localStorage.removeItem("token");
    setSignedIn(false);
  }

  const wrongAccount = accept.isError && accept.error.message.includes("different email");
  const usable = invite && !invite.accepted && !invite.expired;

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#FAFBFC] px-4">
      <Card className="w-full max-w-100 rounded-lg border-0 py-10 shadow-[0_2px_10px_rgba(9,30,66,0.08)]">
        <CardContent className="flex flex-col items-center gap-5 px-10 text-center">
          <div className="flex items-center gap-2">
            <WorkspaceMark className="size-9" />
            <span className="text-[26px] font-bold tracking-tight text-[#172B4D]">Workspace</span>
          </div>

          {!token && (
            <>
              <p className="text-sm text-[#44546F]">
                This invitation link is missing its token. Ask for a new invitation link.
              </p>
              <Link to="/boards" className="text-sm text-[#0C66E4] underline">
                Go to your boards
              </Link>
            </>
          )}

          {token && !signedIn && details.isPending && <p className="text-sm text-[#44546F]">Loading the invitation…</p>}

          {token && !signedIn && details.isError && (
            <>
              <p className="text-sm text-destructive">This invitation link is not valid.</p>
              <Link to="/signin" className="text-sm text-[#0C66E4] underline">
                Sign in
              </Link>
            </>
          )}

          {token && !signedIn && invite && !usable && (
            <>
              <p className="text-sm text-[#44546F]">
                {invite.accepted ? "This invitation has already been used." : "This invitation has expired. Ask for a new one."}
              </p>
              <Link to="/signin" className="text-sm text-[#0C66E4] underline">
                Sign in
              </Link>
            </>
          )}

          {token && !signedIn && invite && usable && (
            <>
              <h1 className="text-base font-semibold text-[#172B4D]">
                You've been invited to join <span className="text-[#0C66E4]">{invite.orgName}</span>
              </h1>
              <p className="text-sm text-[#44546F]">
                This invitation is for <strong className="text-[#172B4D]">{invite.email}</strong>.
                {invite.hasAccount
                  ? " Sign in to that account and it will be accepted automatically."
                  : " Create an account with that address and it will be accepted automatically."}
              </p>
              <Button
                onClick={() =>
                  navigate({ to: invite.hasAccount ? "/signin" : "/signup", search: { email: invite.email } })
                }
                className="h-10 w-full bg-[#0C66E4] font-semibold text-white hover:bg-[#0055CC]"
              >
                {invite.hasAccount ? "Sign in" : "Create an account"}
              </Button>
            </>
          )}

          {token && signedIn && accept.isPending && <p className="text-sm text-[#44546F]">Accepting the invitation…</p>}

          {token && signedIn && accept.isError && (
            <>
              <p className="text-sm text-destructive">{accept.error.message}</p>
              {wrongAccount && invite && (
                <p className="text-sm text-[#44546F]">
                  It was sent to <strong className="text-[#172B4D]">{invite.email}</strong> for {invite.orgName}.
                </p>
              )}
              {wrongAccount && (
                <Button variant="outline" onClick={switchAccount} className="h-10 w-full">
                  Use the invited address instead
                </Button>
              )}
              {/* Always a way out. Leaving drops the parked invitation, so it
                  cannot capture the next sign-in; the shared link still
                  works whenever the right person opens it. */}
              <Link
                to="/boards"
                onClick={() => localStorage.removeItem(PENDING_INVITE_KEY)}
                className="text-sm text-[#0C66E4] underline"
              >
                Go to your boards
              </Link>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
