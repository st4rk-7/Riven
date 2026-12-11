import { useState } from "react";

import { Button } from "@coss/ui/components/button";
import { Card, CardDescription, CardTitle } from "@coss/ui/components/card";
import { Field, FieldLabel } from "@coss/ui/components/field";
import { Input } from "@coss/ui/components/input";

const authInputClassName = "rounded-xl border-muted-foreground/80 bg-white text-base shadow-none motion-reduce:transition-none sm:text-base [&>input]:h-11";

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
    <main className="grid min-h-svh place-items-center bg-[var(--riven-blue-mist)] px-4 py-6 font-sans">
      <Card className="w-full max-w-md gap-6 rounded-3xl border-black/10 bg-white p-6 shadow-sm/5 sm:p-8">
        <header>
          <div className="mb-6 flex items-center gap-2.5 text-xl font-semibold tracking-tight">
            <img src="/icon.png" alt="" width={32} height={32} className="size-8 shrink-0 rounded-md" />
            Riven
          </div>
          <CardTitle
            render={<h1 />}
            className="text-balance text-4xl font-normal leading-none [font-family:'Instrument_Serif',Georgia,serif] sm:text-5xl"
          >
            {registering ? "Create your workspace" : "Sign in to Riven"}
          </CardTitle>
          <CardDescription className="mt-2 leading-relaxed">
            {registering ? "Start tracking offers in your own workspace." : "Sign in to see your competitor offers."}
          </CardDescription>
        </header>
        <div>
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
              <Input type="text" className={authInputClassName}
                autoComplete="organization" required value={retailerName} maxLength={200}
                onChange={(e) => setRetailerName(e.target.value)} />
            </Field>}
            <Field>
              <FieldLabel>Email</FieldLabel>
              <Input
                type="email"
                autoFocus={focusEmail && !registering}
                className={authInputClassName}
                autoComplete="username"
                required value={email}
                onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel>Password</FieldLabel>
              <Input
                type="password"
                className={authInputClassName}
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
              className="h-auto min-h-11 w-full rounded-xl py-2 font-semibold shadow-none transition-colors motion-reduce:transition-none sm:h-auto"
              disabled={busy}
            >
              {busy ? (registering ? "Creating account…" : "Signing in…") : (registering ? "Create account" : "Sign in")}
            </Button>
          </form>}
        </div>
        <footer className="border-t border-black/10 pt-2">
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-11 max-w-full whitespace-normal px-0 py-2 text-left text-sm font-normal text-muted-foreground hover:no-underline motion-reduce:transition-none sm:h-auto"
            onClick={() => { setRegistering(!registering); setConfirmation(false); setError(null); setPassword(""); }}
          >
            <span>
              {registering ? "Already have an account?" : "New to Riven?"}{" "}
              <span className="font-semibold text-[var(--riven-blue-deep)] underline">
                {registering ? "Sign in" : "Create an account"}
              </span>
            </span>
          </Button>
        </footer>
      </Card>
    </main>
  );
}
