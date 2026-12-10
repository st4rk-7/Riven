import { HowItWorks } from "./how-it-works";
import { Problem } from "./problem";
import { SectionMotion } from "./section-motion";
import { SiteFooter } from "./site-footer";

// Public landing page at "/". The app (sign-in and dashboard) lives at /app.
// Argus, the hundred-eyed watchman, was lulled to sleep; Riven keeps checking.
const lines = ["Argus fell asleep.", "Riven doesn’t."];

export function Landing() {
  return (
    <main className="riven-landing">
      {/* Hero stays pinned; everything after it slides over it */}
      <section className="sticky top-0 h-[100svh] min-h-[620px] overflow-hidden bg-[var(--riven-blue-deep)] text-white">
        <div data-leave className="hero-leave absolute inset-0">
          <img
            src="/argus-etching.webp"
            srcSet="/argus-etching-1000.webp 1000w, /argus-etching.webp 2000w"
            sizes="100vw"
            alt=""
            fetchPriority="high"
            className="intro-bg absolute inset-0 h-full w-full object-cover object-[75%_88%]"
          />
          <div className="hero-scrim absolute inset-0" aria-hidden />

          <header className="intro-chrome absolute inset-x-0 top-0 flex items-center justify-between gap-6 px-5 py-5 md:px-9">
            <a href="/" className="flex items-center gap-2.5 text-[22px] font-semibold leading-none tracking-[-0.04em]">
              <img src="/icon.png" alt="" className="size-7 rounded-md" />
              Riven
            </a>
            <div className="flex items-center gap-7 text-sm">
              <a href="/prices" className="hero-link">Compare prices</a>
              <a href="#how-it-works" className="hero-link hidden md:inline">How it works</a>
              <a href="/app" className="hero-link">Sign in</a>
              <a href="/app?signup=1" className="hero-button hero-button-solid hidden sm:inline-flex">Create account</a>
            </div>
          </header>

          <div className="absolute inset-x-0 bottom-0 px-5 pb-10 md:px-9 md:pb-16">
            <h1 className="font-display text-[clamp(52px,8vw,6rem)] leading-[0.95]">
              {lines.map((line, i) => (
                <span key={line} className="block overflow-hidden pb-[0.08em]">
                  <span
                    className={`intro-line block ${i ? "text-[var(--riven-blue-faded)]" : ""}`}
                    style={{ animationDelay: `calc(var(--pre) + ${i * 0.12}s)` }}
                  >
                    {line}
                  </span>
                </span>
              ))}
            </h1>
            <p className="intro-chrome mt-6 max-w-[34rem] text-[17px] leading-relaxed text-[var(--riven-blue-mist)] md:text-lg">
              The hundred-eyed watchman still missed a moment. Riven checks your competitors’ prices and stock on Amazon
              and eBay on a schedule, and shows where and when every value was collected.
            </p>
            <div className="intro-chrome mt-8 flex flex-wrap gap-3">
              <a href="/app?signup=1" className="hero-button hero-button-solid inline-flex">Create account</a>
              <a href="#how-it-works" className="hero-button hero-button-line inline-flex">See how it works</a>
            </div>
          </div>

          <p className="intro-chrome absolute right-5 bottom-4 hidden font-mono text-[11px] text-[var(--riven-blue-faded)] md:right-9 lg:block">
            Simone Cantarini, Mercury and Argus, c. 1630–48 · The Met, public domain
          </p>
        </div>
      </section>

      {/* relative + z-10 so the content paints over the pinned hero */}
      <div className="relative z-10">
        <Problem />
        <HowItWorks />
        <SiteFooter />
      </div>
      <SectionMotion />

      {/* Preloader: blue screen with the brand typed in, split into halves that slide apart.
          Each half holds a full-height copy of the brand, offset so the word is cut along the seam. */}
      {(["top", "bottom"] as const).map((half) => (
        <div
          key={half}
          data-half={half}
          aria-hidden
          className={`pre-half fixed inset-x-0 z-50 h-1/2 overflow-hidden bg-[var(--riven-blue)] text-white ${half === "top" ? "top-0" : "bottom-0"}`}
        >
          <div className={`absolute inset-x-0 flex h-screen items-center justify-center ${half === "top" ? "top-0" : "bottom-0"}`}>
            <span className="flex items-center text-[clamp(56px,12vw,180px)] font-bold tracking-[-0.06em]">
              {[..."Riven"].map((c, i) => (
                <span key={i} className="pre-char" style={{ animationDelay: `${0.05 + i * 0.07}s` }}>
                  {c}
                </span>
              ))}
              <span className="pre-caret" />
            </span>
          </div>
        </div>
      ))}
    </main>
  );
}
