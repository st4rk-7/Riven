import { useEffect, useMemo, useState, type FormEvent } from "react";

import { convert, type Rates } from "./convert";

// Public price search at /prices: anyone can find the lowest price Riven has checked for a product,
// with the marketplace, seller and time of each price. No sign-in, no shop data.
type PublicOffer = {
  source: string; itemId: string; url: string | null; productName: string; price: string; currency: string | null;
  availability: string; seller: string | null; condition: string | null; checkedAt: string;
};
type Result = { offers: PublicOffer[]; rates: Rates | null };

const CURRENCIES = ["GBP", "USD", "EUR", "SGD"];
const STALE_MS = 12 * 60 * 60 * 1000;

function money(amount: number | string, currency: string | null) {
  const value = typeof amount === "number" ? amount.toFixed(2) : amount;
  return currency === "GBP" ? `£${value}` : currency === "USD" ? `US $${value}` : `${value} ${currency ?? ""}`.trim();
}

function ago(iso: string) {
  const minutes = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function Price({ offer, to, rates }: { offer: PublicOffer; to: string; rates: Rates | null }) {
  const converted = convert(offer, to, rates);
  return (
    <div className="text-right">
      <p className="text-xl font-semibold tabular-nums text-[var(--riven-black)]">{money(offer.price, offer.currency)}</p>
      {offer.currency !== to && converted !== null && (
        <p className="text-sm tabular-nums text-neutral-500">≈ {money(converted, to)}</p>
      )}
    </div>
  );
}

export function Prices() {
  const initial = new URLSearchParams(window.location.search).get("q") ?? "";
  const [query, setQuery] = useState(initial);
  const [searched, setSearched] = useState(initial);
  const [currency, setCurrency] = useState("GBP");
  const [state, setState] = useState<{ status: "loading" } | { status: "error" } | ({ status: "ready" } & Result)>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    fetch(`/api/v1/public/prices?q=${encodeURIComponent(searched)}`)
      .then((response) => (response.ok ? response.json() as Promise<Result> : Promise.reject(new Error(String(response.status)))))
      .then((result) => { if (!cancelled) setState({ status: "ready", ...result }); },
        () => { if (!cancelled) setState({ status: "error" }); });
    return () => { cancelled = true; };
  }, [searched]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    window.history.replaceState(null, "", q ? `/prices?q=${encodeURIComponent(q)}` : "/prices");
    setSearched(q);
  }

  // Cheapest first, in the chosen currency; out-of-stock offers and prices that cannot be converted go last.
  const sorted = useMemo(() => {
    if (state.status !== "ready") return [];
    const rank = (offer: PublicOffer) => (offer.availability === "out_of_stock" ? 1 : 0);
    return [...state.offers].sort((a, b) => rank(a) - rank(b)
      || (convert(a, currency, state.rates) ?? Infinity) - (convert(b, currency, state.rates) ?? Infinity));
  }, [state, currency]);
  const rates = state.status === "ready" ? state.rates : null;
  const available = sorted.filter((offer) => offer.availability !== "out_of_stock" && convert(offer, currency, rates) !== null);
  const lowest = [
    { label: "Lowest price", offer: available[0] },
    { label: "Lowest on Amazon", offer: available.find((offer) => offer.source.startsWith("Amazon")) },
    { label: "Lowest on eBay", offer: available.find((offer) => offer.source.startsWith("eBay")) },
  ];

  return (
    <div className="riven-landing min-h-screen bg-white text-[var(--riven-black)]">
      <header className="flex items-center justify-between gap-6 px-5 py-5 md:px-9">
        <a href="/" className="flex items-center gap-2.5 text-[22px] font-semibold leading-none tracking-[-0.04em]">
          <img src="/icon.png" alt="" className="size-7 rounded-md" />
          Riven
        </a>
        <nav className="flex items-center gap-6 text-sm">
          <a href="/prices" aria-current="page" className="text-[var(--riven-blue-deep)]">Prices</a>
          <a href="/">For shops</a>
          <a href="/app">Sign in</a>
        </nav>
      </header>

      <main className="mx-auto max-w-5xl px-5 pb-20 md:px-9">
        <section className="pt-10 md:pt-16">
          <p className="font-mono text-xs uppercase tracking-[0.12em] text-[var(--riven-blue-deep)]">Price search · Amazon and eBay</p>
          <h1 className="font-display mt-3 text-[clamp(44px,7vw,5rem)] leading-[0.95]">Find the lowest price.</h1>
          <p className="mt-4 max-w-[38rem] text-[17px] leading-relaxed text-neutral-600">
            Prices Riven has checked on Amazon and eBay, with the marketplace, seller and time of every price.
          </p>
          <form onSubmit={submit} role="search" className="mt-8 flex flex-col gap-3 sm:flex-row">
            <label htmlFor="price-search" className="sr-only">Product</label>
            <input
              id="price-search"
              value={query}
              maxLength={120}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search a product, e.g. Sony WH-1000XM6"
              className="h-12 w-full rounded-lg border sm:flex-1 border-neutral-300 px-4 text-base outline-none focus:border-[var(--riven-blue-deep)] focus:ring-2 focus:ring-[var(--riven-blue-faded)]"
            />
            <div className="flex gap-3">
              <label htmlFor="price-currency" className="sr-only">Currency</label>
              <select
                id="price-currency"
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
                className="h-12 rounded-lg border border-neutral-300 bg-white px-3 text-base"
              >
                {CURRENCIES.map((code) => <option key={code}>{code}</option>)}
              </select>
              <button type="submit" className="h-12 flex-1 rounded-lg bg-[var(--riven-blue-deep)] px-6 font-semibold text-white sm:flex-none">
                Search
              </button>
            </div>
          </form>
        </section>

        {state.status === "loading" && <p className="mt-10 text-neutral-500" role="status">Loading prices…</p>}
        {state.status === "error" && <p className="mt-10 text-red-700" role="alert">Prices could not be loaded. Try again.</p>}
        {state.status === "ready" && (
          <>
            {/* "Lowest" only means something within one search; the unsearched list mixes products. */}
            {searched && available.length > 0 && (
              <section aria-label="Lowest prices" className="mt-10 grid gap-3 sm:grid-cols-3">
                {lowest.map(({ label, offer }) => (
                  <div key={label} className="rounded-xl bg-[var(--riven-blue-mist)] p-4">
                    <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--riven-blue-deep)]">{label}</p>
                    {offer ? (
                      <>
                        <p className="mt-2 text-2xl font-semibold tabular-nums">{money(convert(offer, currency, rates)!, currency)}</p>
                        <p className="mt-1 truncate text-sm text-neutral-600">{offer.source}{offer.seller ? ` · ${offer.seller}` : ""}</p>
                      </>
                    ) : (
                      <p className="mt-2 text-sm text-neutral-600">No price yet</p>
                    )}
                  </div>
                ))}
              </section>
            )}

            <section aria-label="Offers" className="mt-8">
              <p className="text-sm text-neutral-500">
                {sorted.length === 0
                  ? searched ? `No checked prices match “${searched}” yet.` : "No checked prices yet."
                  : `${sorted.length} offer${sorted.length === 1 ? "" : "s"}${searched ? ` for “${searched}”` : ", most recently checked"}, cheapest first`}
              </p>
              <ul className="mt-3 divide-y divide-neutral-200 border-y border-neutral-200">
                {sorted.map((offer, index) => {
                  const stale = Date.now() - Date.parse(offer.checkedAt) > STALE_MS;
                  return (
                    <li key={`${offer.source}|${offer.itemId}`} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-full bg-[var(--riven-blue-deep)] px-2 py-0.5 font-semibold text-white">{offer.source}</span>
                          {index === 0 && available[0] === offer && <span className="rounded-full bg-[var(--riven-blue-faded)] px-2 py-0.5 font-semibold">Lowest</span>}
                          {offer.availability === "out_of_stock" && <span className="rounded-full bg-neutral-200 px-2 py-0.5">Out of stock</span>}
                        </div>
                        <p className="mt-2 font-medium leading-snug">{offer.productName}</p>
                        <p className="mt-1 text-sm text-neutral-500">
                          {[offer.seller, offer.condition, offer.availability === "in_stock" ? "In stock" : null].filter(Boolean).join(" · ")}
                          {offer.seller || offer.condition || offer.availability === "in_stock" ? " · " : ""}
                          <span className={stale ? "text-amber-700" : undefined}>Checked {ago(offer.checkedAt)}{stale ? " (may have changed)" : ""}</span>
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-6 sm:justify-end">
                        <Price offer={offer} to={currency} rates={rates} />
                        {offer.url && (
                          <a href={offer.url} target="_blank" rel="noopener noreferrer"
                            className="whitespace-nowrap rounded-lg border border-neutral-300 px-3 py-2 text-sm font-semibold hover:border-[var(--riven-blue-deep)]">
                            View on {offer.source}
                          </a>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-6 text-xs leading-relaxed text-neutral-500">
                Prices are what each marketplace showed when Riven last checked and can change since. Other currencies are
                converted with European Central Bank daily rates{rates ? ` (${rates.date})` : ""} and marked ≈.
              </p>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
