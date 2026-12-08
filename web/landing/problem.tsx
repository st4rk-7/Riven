import { useRef } from "react";
import { useReveal } from "./use-reveal";

// Problem statement on a mist-blue sheet that slides over the hero: a two-line serif headline, then three pains,
// each under a plate cut from the hero's etching (Cantarini, Mercury and Argus) that carries the story on.
const lines = ["Checking prices by hand", "doesn’t scale."];
const pains = [
  { title: "Tabs everywhere", text: "Twenty competitor pages open, copied into a spreadsheet that’s outdated by tomorrow.", plate: "mercury", caption: "Mercury plays a lullaby" },
  { title: "Changes you miss", text: "A rival drops their price on Friday night. You find out on Monday, after the sales are gone.", plate: "argus", caption: "Argus looks away" },
  { title: "Guesswork pricing", text: "Without history you can’t see patterns, so every price change is a gamble.", plate: "io", caption: "Io wanders off" },
];

export function Problem() {
  const root = useRef<HTMLElement>(null);
  useReveal(root);

  return (
    <section
      ref={root}
      id="problem"
      data-enter
      className="enter-sheet relative overflow-hidden bg-[var(--riven-blue-mist)] px-5 py-32 text-[var(--riven-blue-deep)] md:px-9 md:py-44"
    >
      <div className="mx-auto max-w-[1232px]">
        {/* Settles from 130% to 100% over ~1.3 screens of scroll; data-zoom sits on the unscaled wrapper */}
        <div data-zoom>
          <h2
            data-observe
            className="zoom-settle font-display text-center text-[clamp(48px,7.5vw,6rem)] leading-[0.98]"
            aria-label={lines.join(" ")}
          >
            {lines.map((line, i) => (
              <span key={line} className="tl-mask block" aria-hidden>
                <span className={`tl-line block [text-wrap:balance] ${i ? "text-[var(--riven-blue)]" : ""}`} style={{ "--i": i } as React.CSSProperties}>
                  {line}
                </span>
              </span>
            ))}
          </h2>
        </div>

        <ul className="mt-20 grid gap-14 sm:grid-cols-3 sm:gap-6 md:mt-28 lg:gap-10">
          {pains.map((p, i) => (
            <li key={p.title} data-observe className="hiw-rise" style={{ transitionDelay: `${i * 120}ms` }}>
              <figure>
                <div className="plate overflow-hidden rounded-xl">
                  <img src={`/plate-${p.plate}.webp`} alt="" loading="lazy" width={800} height={1000} className="aspect-[4/5] w-full object-cover" />
                </div>
                <figcaption className="mt-3 font-mono text-[11px] text-[var(--riven-blue-deep)]">
                  Fig. {i + 1} · {p.caption}
                </figcaption>
              </figure>
              <h3 className="mt-8 border-t border-[var(--riven-blue-deep)]/25 pt-6 text-[24px] font-semibold leading-[1.25] tracking-[-0.03em]">
                {p.title}
              </h3>
              <p className="mt-3 max-w-[340px] text-[16px] leading-[1.5]">{p.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
