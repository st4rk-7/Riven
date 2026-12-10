import { useState } from "react";

import { Button } from "@coss/ui/components/button";
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from "@coss/ui/components/card";
import { Field, FieldLabel } from "@coss/ui/components/field";
import { Input } from "@coss/ui/components/input";

// onSignIn resolves to an error message, or null when signed in.
export function SignIn({ onSignIn, onSignUp, notice, focusEmail = false }: {
  onSignIn: (email: string, password: string) => Promise<string | null>;
  onSignUp: (retailerName: string, email: string, password: string) => Promise<string | null>;
  notice?: string | null;
  focusEmail?: boolean;
}) {
  const [registering, setRegistering] = useState(() =>
    !focusEmail && new URLSearchParams(window.location.search).get("signup") === "1",
  );
  const [retailerName, setRetailerName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState(false);

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-[var(--riven-blue-mist)] px-4">
      <div className="flex items-center gap-2 font-sans font-semibold text-xl tracking-[-0.05em]">
        <span className="flex size-8 items-center justify-center rounded-xl bg-[var(--riven-blue)] text-white">R</span>
        Riven
      </div>

      <Card className="w-full max-w-md rounded-[24px] border border-black/10 bg-white shadow-none">
        <CardHeader>
          <CardTitle>{registering ? "Create your workspace" : "Welcome back"}</CardTitle>
          <CardDescription>{registering ? "Start tracking offers in your own workspace." : "Sign in to see your competitor offers."}</CardDescription>
        </CardHeader>
        <CardPanel>
          {confirmation ? <p role="status" className="text-sm">Check your inbox to finish creating your account.</p> : <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              const message = registering
                ? await onSignUp(retailerName.trim(), email.trim(), password)
                : await onSignIn(email.trim(), password);
              if (message) {
                setError(message);
                setBusy(false);
              } else if (registering) {
                setError(null);
                setPassword("");
                setConfirmation(true);
                setBusy(false);
              }
            }}
          >
            {registering && <Field>
              <FieldLabel>Store name</FieldLabel>
              <Input type="text" size="lg" className="rounded-xl border-black/10 bg-white shadow-none"
                autoComplete="organization" required value={retailerName} maxLength={200}
                onChange={(e) => setRetailerName(e.target.value)} />
            </Field>}
            <Field>
              <FieldLabel>Email</FieldLabel>
              <Input 
                type="email" 
                autoFocus={focusEmail && !registering}
                size="lg" 
                className="rounded-xl border-black/10 bg-white shadow-none" 
                autoComplete="username" 
                required value={email} 
                onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel>Password</FieldLabel>
              <Input
                type="password"
                size="lg"
                className="rounded-xl border-black/10 bg-white shadow-none"
                autoComplete={registering ? "new-password" : "current-password"}
                required
                minLength={registering ? 12 : undefined}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {(error || notice) && (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error || notice}
              </p>
            )}
            <Button
              type="submit"
              className="h-11 w-full rounded-xl font-semibold tracking-[-0.03em] shadow-none transition-colors"
              disabled={busy}
            >
              {busy ? (registering ? "Creating account…" : "Signing in…") : (registering ? "Create account" : "Sign in")}
            </Button>
          </form>}
        </CardPanel>
      </Card>

      <button type="button" className="text-sm font-medium text-[var(--riven-blue-deep)] underline"
        onClick={() => { setRegistering(!registering); setConfirmation(false); setError(null); setPassword(""); }}>
        {registering ? "Already have an account? Sign in" : "New to Riven? Create an account"}
      </button>
    </div>
  );
}
