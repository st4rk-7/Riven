// Adapted from Cal.diy's shell, sidebar, and navigation for the Riven workspace.
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu } from "@base-ui/react/menu";
import { LogOutIcon } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";

import classNames from "./classNames";
import { Icon, type IconName } from "./Icon";

export type NavItem = { name: string; icon: IconName; href: string; current?: boolean; onClick?: () => void };
export type SignOutSessionStatus = "active" | "ended" | "unknown";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--riven-blue-deep)]";
const navigationTarget = "min-h-11 min-w-11";
const activeNav = "aria-[current=page]:bg-emphasis aria-[current=page]:font-semibold aria-[current=page]:text-emphasis";
const secondaryControl = classNames(
  navigationTarget, focusRing,
  "rounded-md border border-subtle px-3 py-2 text-sm text-default hover:bg-emphasis",
);

function NavigationItem({ item }: { item: NavItem }) {
  return (
    <a
      href={item.href}
      onClick={(event) => {
        if (item.onClick && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          item.onClick();
        }
      }}
      aria-label={item.name}
      aria-current={item.current ? "page" : undefined}
      className={classNames(
        navigationTarget, focusRing, activeNav,
        "flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-default hover:bg-subtle hover:text-emphasis motion-safe:transition-colors",
      )}>
      <Icon
        name={item.icon}
        className="size-4 shrink-0"
        aria-hidden="true"
      />
      <span>{item.name}</span>
    </a>
  );
}

// The Sign out menu item opens the confirmation dialog rendered by SignOutDialog.
const OpenSignOut = createContext<() => void>(() => {});

// Account menu, as in the Cal.com shell: an avatar with the workspace name and Sign out.
function AccountMenu({ workspaceName, triggerRef }: { workspaceName: string; triggerRef: RefObject<HTMLButtonElement | null> }) {
  const openSignOut = useContext(OpenSignOut);
  return (
    <Menu.Root>
      <Menu.Trigger
        ref={triggerRef}
        aria-label="Account menu"
        className={classNames(navigationTarget, focusRing, "grid place-items-center rounded-full hover:bg-subtle")}
      >
        <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-[var(--riven-blue-deep)] text-sm font-semibold text-white">
          {workspaceName.trim().charAt(0).toUpperCase() || "R"}
        </span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="start" className="z-50">
          <Menu.Popup className="min-w-56 rounded-xl border border-subtle bg-default p-1 text-sm text-default shadow-lg outline-none">
            <p className="truncate px-3 pb-2 pt-1.5 text-xs text-subtle">{workspaceName}</p>
            <div className="mb-1 border-t border-subtle" />
            <Menu.Item
              onClick={openSignOut}
              className="flex min-h-11 cursor-default items-center gap-2 rounded-md px-3 text-red-600 outline-none data-[highlighted]:bg-subtle"
            >
              <LogOutIcon className="size-4" aria-hidden="true" />
              Sign out
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function SignOutDialog({
  children,
  onSignOut,
  onCheckSignOutSession,
  returnFocus,
}: Pick<ShellProps, "children" | "onSignOut" | "onCheckSignOutSession"> & { returnFocus: RefObject<HTMLButtonElement | null> }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const inFlight = useRef(false);
  const [pending, setPending] = useState<"sign-out" | "check-session" | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; canCheck: boolean } | null>(null);
  const status = pending === "sign-out" ? "Signing out…" : pending === "check-session" ? "Checking session…" : "";

  async function submit(action: NonNullable<typeof pending>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(action);

    try {
      let timedOut = false;
      if (action === "sign-out") {
        try {
          await onSignOut();
          return;
        } catch (error) {
          timedOut = error instanceof DOMException && error.name === "TimeoutError";
        }
      }

      setPending("check-session");
      const session = await onCheckSignOutSession();
      if (session === "ended") return;

      const prefix = timedOut ? "The sign-out request timed out. " : "";
      setFeedback({
        message: prefix + (session === "unknown"
          ? "We couldn't verify your session. Check again or retry signing out."
          : "We couldn't confirm that you were signed out. Try again."),
        canCheck: session === "unknown",
      });
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next, details) => {
        // Dismissing after submission cannot undo the server request.
        if (!next && inFlight.current) {
          details.cancel();
          return;
        }
        if (next) setFeedback(null);
        setOpen(next);
      }}
    >
      <OpenSignOut.Provider value={() => setOpen(true)}>{children}</OpenSignOut.Provider>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <AlertDialog.Viewport className="fixed inset-0 z-50 grid place-items-center overflow-y-auto p-4">
          <AlertDialog.Popup initialFocus={cancelRef} finalFocus={returnFocus} className="w-full max-w-md rounded-xl border border-subtle bg-default p-5 text-default shadow-lg sm:p-6">
            <AlertDialog.Title className="text-lg font-semibold text-emphasis">Sign out of Riven?</AlertDialog.Title>
            <AlertDialog.Description className="mt-2 text-sm">Are you sure you want to sign out?</AlertDialog.Description>
            {!pending && feedback && <p role="alert" className="mt-3 text-sm text-error">{feedback.message}</p>}
            <p role="status" className={pending === "check-session" ? "mt-3 text-sm" : "sr-only"}>{status}</p>
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <AlertDialog.Close
                ref={cancelRef}
                disabled={pending !== null}
                className={classNames(secondaryControl, "disabled:opacity-50")}
              >
                {feedback ? "Close" : "Cancel"}
              </AlertDialog.Close>
              {feedback?.canCheck && (
                <button
                  type="button"
                  aria-disabled={pending !== null}
                  onClick={() => void submit("check-session")}
                  className={secondaryControl}
                >
                  Check session again
                </button>
              )}
              <button
                type="button"
                aria-disabled={pending !== null}
                onClick={() => void submit("sign-out")}
                className={classNames(
                  navigationTarget, focusRing,
                  "rounded-md bg-brand-default px-3 py-2 text-sm font-semibold text-brand enabled:hover:bg-brand-emphasis aria-disabled:cursor-wait",
                )}
              >
                {pending === "sign-out" ? status : "Yes, sign out"}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function WorkspaceNavigation({
  nav,
  bottomNav,
  workspaceName,
  accountRef,
}: {
  nav: NavItem[];
  bottomNav: NavItem[];
  workspaceName: string;
  accountRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <nav
      aria-label="Workspace navigation"
      className="flex shrink-0 flex-wrap justify-between gap-2 border-b border-subtle bg-cal-muted px-4 py-2 lg:sticky lg:top-0 lg:h-dvh lg:w-56 lg:flex-col lg:flex-nowrap lg:justify-start lg:overflow-y-auto lg:border-b-0 lg:bg-transparent lg:px-3 lg:py-4"
    >
      {/* Desktop: the sidebar carries the brand, like the Cal.com shell; phones use the top bar instead. */}
      <div className="hidden min-h-11 items-center gap-2 px-2 lg:mb-2 lg:flex">
        <img src="/icon.png" alt="" width={28} height={28} className="size-7 shrink-0 rounded-md" />
        <span className="text-base font-semibold text-emphasis">Riven</span>
      </div>
      <div className="flex flex-wrap gap-2 lg:flex-col">
        {nav.map((item) => <NavigationItem key={item.name} item={item} />)}
      </div>
      {bottomNav.length > 0 && (
        <div className="flex flex-wrap gap-2 lg:flex-col">
          {bottomNav.map((item) => <NavigationItem key={item.name} item={item} />)}
        </div>
      )}
      {/* One account control: right of the nav bar on small screens, beside the logo on desktop. */}
      <div className="flex lg:absolute lg:right-3 lg:top-4">
        <AccountMenu workspaceName={workspaceName} triggerRef={accountRef} />
      </div>
    </nav>
  );
}

export type ShellProps = {
  heading?: ReactNode;
  subtitle?: ReactNode;
  CTA?: ReactNode;
  children: ReactNode;
  nav: NavItem[];
  bottomNav: NavItem[];
  workspaceName: string;
  onSignOut: () => Promise<void>;
  onCheckSignOutSession: () => Promise<SignOutSessionStatus>;
};

function ShellMain(props: ShellProps) {
  return (
    <>
      {props.heading && (
        <div className="mb-4 bg-default md:mb-6 lg:sticky lg:top-0 lg:z-10 lg:mb-8">
          <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-[1_1_var(--container-sm)]">
              {/* Same display face as the landing page headlines */}
              <h1 className="font-['Instrument_Serif',Georgia,serif] break-words text-3xl font-normal leading-tight tracking-[-0.01em] text-[var(--riven-blue-deep)] md:text-4xl">
                {props.heading}
              </h1>
              {props.subtitle && <p className="text-default mt-1 text-sm">{props.subtitle}</p>}
            </div>
            {props.CTA && <div className="max-w-full shrink-0">{props.CTA}</div>}
          </header>
        </div>
      )}
      <div>{props.children}</div>
    </>
  );
}

export default function Shell(props: ShellProps) {
  const mainContent = useRef<HTMLElement>(null);
  const accountRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        onClick={(event) => {
          if (!mainContent.current) return;
          event.preventDefault();
          mainContent.current.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-2 focus:z-50 focus:rounded focus:bg-default focus:p-2 focus:text-default"
      >
        Skip to main content
      </a>
      <SignOutDialog onSignOut={props.onSignOut} onCheckSignOutSession={props.onCheckSignOutSession} returnFocus={accountRef}>
        <header
          aria-label="Riven workspace"
          className="sticky top-0 z-20 flex h-16 shrink-0 items-center gap-3 border-b border-subtle bg-[var(--riven-blue-mist)] px-4 lg:hidden"
        >
          <div className="flex min-w-0 items-center gap-2">
            <img src="/icon.png" alt="" width={32} height={32} className="size-8 shrink-0 rounded-md" />
            <span className="text-sm font-semibold text-emphasis">Riven</span>
          </div>
        </header>
        <div className="flex flex-1 flex-col lg:flex-row lg:bg-[var(--riven-blue-mist)]" data-testid="dashboard-shell">
          <WorkspaceNavigation nav={props.nav} bottomNav={props.bottomNav} workspaceName={props.workspaceName} accountRef={accountRef} />
          {/* Desktop: content sits in a rounded panel beside the sidebar. */}
          <main ref={mainContent} id="main-content" tabIndex={-1} className="relative z-0 min-w-0 flex-1 bg-default focus:outline-none lg:my-2 lg:mr-2 lg:rounded-xl lg:border lg:border-subtle">
            <div className="mx-auto w-full max-w-6xl p-4 lg:p-6">
              <ShellMain {...props} />
            </div>
          </main>
        </div>
      </SignOutDialog>
    </div>
  );
}
