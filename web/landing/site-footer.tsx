import { useRef } from "react";
import { useReveal } from "./use-reveal";

// Bookend to the hero: the same etching under deep blue, the sign-up call, a serif wordmark, one row of small print.
const ctaLines = ["Stop guessing what", "your competitors charge."];
// shortcut: placeholder contact address — confirm a real mailbox exists before relying on it.
const CONTACT_EMAIL = "hello@riven.sbs";
// Only links that go somewhere real; no about/team/terms/privacy pages exist yet.
const links = [
  { label: "How it works", href: "#how-it-works" },
  { label: "Sign in", href: "/app" },
  { label: "Create account", href: "/app?signup=1" },
  { label: CONTACT_EMAIL, href: `mailto:${CONTACT_EMAIL}` },
];

export function SiteFooter() {
  const root = useRef<HTMLElement>(null);
  useReveal(root, 0.2);

  return (
    <footer ref={root} id="contact" className="relative overflow-hidden bg-[var(--riven-blue-deep)] text-white">
      <img
        src="/argus-etching-1000.webp"
        srcSet="/argus-etching-1000.webp 1000w, /argus-etching.webp 2000w"
        sizes="100vw"
        alt=""
        loading="lazy"
        className="absolute inset-0 h-full w-full object-cover object-[30%_25%] opacity-35"
      />
      <div className="footer-scrim absolute inset-0" aria-hidden />

      <div className="relative px-5 pt-36 pb-20 md:px-9 md:pt-44">
        <div className="mx-auto max-w-[1232px]">
          <h2 data-observe className="font-display text-[clamp(48px,7vw,6rem)] leading-[0.98]" aria-label={ctaLines.join(" ")}>
            {ctaLines.map((line, i) => (
              <span key={line} className="tl-mask block" aria-hidden>
                <span
                  className={`tl-line block [text-wrap:balance] ${i ? "text-[var(--riven-blue-faded)]" : ""}`}
                  style={{ "--i": i } as React.CSSProperties}
                >
                  {line}
                </span>
              </span>
            ))}
          </h2>
          <div data-observe className="hiw-rise mt-10 flex flex-wrap gap-3">
            <a href="/app?signup=1" className="hero-button hero-button-solid inline-flex">Create account</a>
            <a href="#how-it-works" className="hero-button hero-button-line inline-flex">See how it works</a>
          </div>
        </div>
      </div>

      {/* Serif wordmark rising into place */}
      <div data-observe className="relative overflow-hidden px-5 md:px-9" aria-hidden>
        <p className="footer-mark font-display mx-auto max-w-[1232px] text-[clamp(120px,26vw,420px)] leading-[0.8] text-[var(--riven-blue-faded)]">
          Riven
        </p>
      </div>

      <div data-observe className="hiw-rise relative px-5 pt-10 pb-10 md:px-9">
        <div className="mx-auto flex max-w-[1232px] flex-col gap-4 border-t border-white/25 pt-6 text-sm md:flex-row md:items-center md:justify-between">
          <span className="font-mono text-xs text-[var(--riven-blue-mist)]">
            © {new Date().getFullYear()} Riven · Etching: Simone Cantarini, The Met, public domain
          </span>
          <nav aria-label="Footer">
            <ul className="flex flex-wrap gap-x-7 gap-y-2">
              {links.map((l) => (
                <li key={l.label}>
                  <a href={l.href} className="hero-link">
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </div>
    </footer>
  );
}
