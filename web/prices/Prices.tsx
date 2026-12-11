import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { convert, shortName, type Rates } from "./convert";

// Public price comparison (no sign-in), laid out like a shopping comparison site:
// /prices (search, products with their lowest price, latest changes), /prices/product/:id, /prices/changes.
type Offer = {
  source: string; itemId: string; url: string | null; productName: string; price: string; currency: string | null;
  availability: string; seller: string | null; condition: string | null; checkedAt: string;
};
type Product = { id: string; name: string; brand: string; offers: Offer[] };
type PricePoint = { source: string; itemId: string; seller: string | null; price: string; currency: string | null; checkedAt: string };
type Change = {
  productId: string; productName: string; source: string; url: string | null; seller: string | null;
  price: string; previousPrice: string; currency: string | null; availability: string; changedAt: string;
};

const CURRENCIES = ["GBP", "USD", "EUR", "SGD"];
const STALE_MS = 12 * 60 * 60 * 1000;

function ChangeBadge({ pct }: { pct: number }) {
  const down = pct < 0;
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${down ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>
      {down ? "▼" : "▲"} {Math.abs(pct).toFixed(1)}%
    </span>
  );
}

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

// Cheapest first in the chosen currency; out-of-stock offers and unconvertible prices go last.
function byPrice(offers: Offer[], to: string, rates: Rates | null) {
  const rank = (offer: Offer) => (offer.availability === "out_of_stock" ? 1 : 0);
  return [...offers].sort((a, b) => rank(a) - rank(b)
    || (convert(a, to, rates) ?? Infinity) - (convert(b, to, rates) ?? Infinity));
}
function lowestOffer(offers: Offer[], to: string, rates: Rates | null) {
  return byPrice(offers, to, rates).find((offer) => offer.availability !== "out_of_stock" && convert(offer, to, rates) !== null);
}

function useCurrency() {
  const [currency, setCurrency] = useState(() => {
    try { return localStorage.getItem("riven-prices-currency") ?? "GBP"; } catch { return "GBP"; }
  });
  return [currency, (next: string) => {
    setCurrency(next);
    try { localStorage.setItem("riven-prices-currency", next); } catch { /* per-visitor convenience only */ }
  }] as const;
}

function useJson<T>(url: string) {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; notFound: boolean } | { status: "ready"; data: T }>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    fetch(url).then(async (response) => {
      if (cancelled) return;
      if (!response.ok) return setState({ status: "error", notFound: response.status === 404 });
      setState({ status: "ready", data: await response.json() as T });
    }, () => { if (!cancelled) setState({ status: "error", notFound: false }); });
    return () => { cancelled = true; };
  }, [url]);
  return state;
}

function Layout({ children, currency, onCurrency }: { children: ReactNode; currency: string; onCurrency: (c: string) => void }) {
  return (
    <div className="riven-landing min-h-screen bg-white text-[var(--riven-black)]">
      <header className="border-b border-neutral-200">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 md:px-9">
          <a href="/prices" className="flex items-center gap-2.5 text-[22px] font-semibold leading-none tracking-[-0.04em]">
            <img src="/icon.png" alt="" className="size-7 rounded-md" />
            Riven <span className="font-mono text-xs font-normal uppercase tracking-[0.12em] text-[var(--riven-blue-deep)]">Prices</span>
          </a>
          <nav className="flex items-center gap-4 text-sm md:gap-6">
            <a href="/prices/changes" className="hidden sm:inline">Price changes</a>
            <a href="/" className="hidden sm:inline">For shops</a>
            <label htmlFor="price-currency" className="sr-only">Currency</label>
            <select id="price-currency" value={currency} onChange={(e) => onCurrency(e.target.value)}
              className="h-9 rounded-md border border-neutral-300 bg-white px-2 text-sm">
              {CURRENCIES.map((code) => <option key={code}>{code}</option>)}
            </select>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 pb-20 md:px-9">{children}</main>
      <footer className="mx-auto max-w-6xl px-5 pb-10 text-xs leading-relaxed text-neutral-500 md:px-9">
        Prices are what each marketplace showed when Riven last checked and can change. Other currencies are converted
        with European Central Bank daily rates and marked ≈. Shops: <a href="/" className="underline">track your competitors with Riven</a>.
      </footer>
    </div>
  );
}

function SearchBox({ initial = "" }: { initial?: string }) {
  const [query, setQuery] = useState(initial);
  function submit(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    window.location.href = q ? `/prices?q=${encodeURIComponent(q)}` : "/prices";
  }
  return (
    <form onSubmit={submit} role="search" className="flex flex-col gap-3 sm:flex-row">
      <label htmlFor="price-search" className="sr-only">Product</label>
      <input id="price-search" value={query} maxLength={120} onChange={(e) => setQuery(e.target.value)}
        placeholder="Search a product, e.g. Sony WH-1000XM6"
        className="h-12 w-full rounded-lg border border-neutral-300 px-4 text-base outline-none focus:border-[var(--riven-blue-deep)] focus:ring-2 focus:ring-[var(--riven-blue-faded)] sm:flex-1" />
      <button type="submit" className="h-12 rounded-lg bg-[var(--riven-blue-deep)] px-6 font-semibold text-white">Search</button>
    </form>
  );
}

function Stock({ value }: { value: string }) {
  if (value === "in_stock") return <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">In stock</span>;
  if (value === "out_of_stock") return <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-xs font-semibold text-neutral-700">Not in stock</span>;
  return <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600">Stock unknown</span>;
}

function Platform({ source }: { source: string }) {
  return <span className="rounded-full bg-[var(--riven-blue-deep)] px-2 py-0.5 text-xs font-semibold text-white">{source}</span>;
}

function Converted({ price, currency, to, rates }: { price: string; currency: string | null; to: string; rates: Rates | null }) {
  const value = convert({ price, currency }, to, rates);
  return currency !== to && value !== null ? <span className="text-sm tabular-nums text-neutral-500">≈ {money(value, to)}</span> : null;
}

function ChangeList({ changes, to, rates, showProduct }: { changes: Change[]; to: string; rates: Rates | null; showProduct: boolean }) {
  if (changes.length === 0) return <p className="mt-3 text-sm text-neutral-500">No price changes recorded yet.</p>;
  return (
    <ul className="mt-3 divide-y divide-neutral-200 border-y border-neutral-200">
      {changes.map((change) => {
        const pct = ((Number(change.price) - Number(change.previousPrice)) / Number(change.previousPrice)) * 100;
        return (
          <li key={`${change.source}|${change.url}|${change.changedAt}`} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              {showProduct && <a href={`/prices/product/${change.productId}`} className="font-semibold hover:underline">{shortName(change.productName)}</a>}
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
                <Platform source={change.source} />
                {change.seller && <span>{change.seller}</span>}
                <Stock value={change.availability} />
                <span>{ago(change.changedAt)}</span>
              </div>
            </div>
            <div className="flex items-baseline gap-3 tabular-nums sm:justify-end">
              <span className="text-lg font-semibold">{money(change.price, change.currency)}</span>
              <span className="text-sm text-neutral-400 line-through">{money(change.previousPrice, change.currency)}</span>
              <ChangeBadge pct={pct} />
              {showProduct && <a href={`/prices/product/${change.productId}`} className="text-sm text-[var(--riven-blue-deep)] hover:underline">Compare all offers →</a>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Status({ state, empty }: { state: { status: string; notFound?: boolean }; empty?: string }) {
  if (state.status === "loading") return <p className="mt-10 text-neutral-500" role="status">Loading prices…</p>;
  if (state.status === "error") return <p className="mt-10 text-red-700" role="alert">{state.notFound ? empty ?? "Not found." : "Prices could not be loaded. Try again."}</p>;
  return null;
}

function Home({ currency }: { currency: string }) {
  const q = new URLSearchParams(window.location.search).get("q") ?? "";
  const products = useJson<{ products: Product[]; rates: Rates | null }>(`/api/v1/public/products?q=${encodeURIComponent(q)}`);
  const changes = useJson<{ changes: Change[]; rates: Rates | null }>("/api/v1/public/price-changes");
  // Newest change per product, as a % badge on its card.
  const latestChange = new Map<string, number>();
  if (changes.status === "ready") {
    for (const change of changes.data.changes) {
      if (!latestChange.has(change.productId)) {
        latestChange.set(change.productId, ((Number(change.price) - Number(change.previousPrice)) / Number(change.previousPrice)) * 100);
      }
    }
  }
  return (
    <>
      <section className="pt-10 md:pt-14">
        <p className="font-mono text-xs uppercase tracking-[0.12em] text-[var(--riven-blue-deep)]">Compare prices · Amazon and eBay</p>
        <h1 className="font-display mt-3 text-[clamp(44px,7vw,4.75rem)] leading-[0.95]">Find the lowest price.</h1>
        <p className="mt-3 max-w-[38rem] text-[17px] leading-relaxed text-neutral-600">
          Every price shows the marketplace, the seller and when Riven last checked it.
        </p>
        <div className="mt-6 max-w-3xl"><SearchBox initial={q} /></div>
      </section>

      <section aria-label="Products" className="mt-10">
        <h2 className="text-lg font-semibold">{q ? `Results for “${q}”` : "Products"}</h2>
        <Status state={products} />
        {products.status === "ready" && (products.data.products.length === 0
          ? <p className="mt-3 text-sm text-neutral-500">{q ? `No products match “${q}” yet.` : "No products yet."}</p>
          : (
            <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {products.data.products.map((product) => {
                const lowest = lowestOffer(product.offers, currency, products.data.rates);
                const platforms = [...new Set(product.offers.map((offer) => offer.source))];
                const prices = product.offers.flatMap((offer) => { const v = offer.availability === "out_of_stock" ? null : convert(offer, currency, products.data.rates); return v === null ? [] : [v]; });
                const range = prices.length ? [Math.min(...prices), Math.max(...prices)] : null;
                const inStock = product.offers.filter((offer) => offer.availability === "in_stock").length;
                const change = latestChange.get(product.id);
                return (
                  <li key={product.id}>
                    <a href={`/prices/product/${product.id}`} className="flex h-full flex-col rounded-xl border border-neutral-200 p-4 transition hover:border-[var(--riven-blue-deep)] hover:shadow-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          {product.brand && <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-neutral-500">{product.brand}</p>}
                          <p className="mt-1 line-clamp-2 text-lg font-semibold leading-snug">{shortName(product.name)}</p>
                        </div>
                        {change !== undefined && <ChangeBadge pct={change} />}
                      </div>
                      <div className="mt-auto pt-4">
                        <p className="text-xs text-neutral-500">{range && product.offers.length > 1 ? `Price range across ${product.offers.length} offers` : "Price"}</p>
                        <p className="text-2xl font-semibold tabular-nums">
                          {lowest ? money(convert(lowest, currency, products.data.rates)!, currency) : "—"}
                          {range && range[0] !== range[1] && <span className="text-base font-normal text-neutral-500"> – {money(range[1], currency)}</span>}
                        </p>
                        <p className={`mt-1 text-sm ${inStock ? "text-emerald-800" : "text-neutral-500"}`}>In stock at {inStock} of {product.offers.length}</p>
                        <p className="mt-2 text-xs text-neutral-500">{platforms.join(" · ")}</p>
                      </div>
                    </a>
                  </li>
                );
              })}
            </ul>
          ))}
      </section>

      <section aria-label="Latest price changes" className="mt-12">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">Latest price changes</h2>
          <a href="/prices/changes" className="text-sm text-[var(--riven-blue-deep)] hover:underline">All changes</a>
        </div>
        <Status state={changes} />
        {changes.status === "ready" && <ChangeList changes={changes.data.changes.slice(0, 6)} to={currency} rates={changes.data.rates} showProduct />}
      </section>
    </>
  );
}

const LINE_COLOURS = ["#095fdf", "#0c0c0c", "#0b9f6e", "#c2410c", "#7c3aed", "#0891b2", "#b91c1c", "#64748b"];
const listingKey = (o: { source: string; itemId: string }) => `${o.source}|${o.itemId}`;

// Change since this offer's previous different price, in its own currency.
function lastChange(offer: Offer, history: PricePoint[]) {
  const points = history.filter((p) => listingKey(p) === listingKey(offer) && p.currency === offer.currency);
  const current = Number(offer.price);
  for (let i = points.length - 1; i >= 0; i--) {
    const previous = Number(points[i].price);
    if (previous !== current) return { amount: current - previous, pct: ((current - previous) / previous) * 100 };
  }
  return null;
}

function Insight({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-xl border border-neutral-200 p-4">
      <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-neutral-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      {detail && <p className="mt-0.5 text-sm text-neutral-600">{detail}</p>}
    </div>
  );
}

function HistoryChart({ offers, history, to, rates }: { offers: Offer[]; history: PricePoint[]; to: string; rates: Rates | null }) {
  const series = offers.map((offer, i) => ({ key: listingKey(offer), name: `${offer.seller ?? "Seller"} · ${offer.source}`, colour: LINE_COLOURS[i % LINE_COLOURS.length] }));
  const rows = history.flatMap((point) => {
    const value = convert(point, to, rates);
    return value === null || !series.some((s) => s.key === listingKey(point)) ? [] : [{ t: Date.parse(point.checkedAt), [listingKey(point)]: Math.round(value * 100) / 100 }];
  });
  if (rows.length < 2) return <p className="mt-3 text-sm text-neutral-500">Not enough checks yet to draw a history.</p>;
  return (
    <div className="mt-4 h-80 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
          <CartesianGrid stroke="#e5e7eb" vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} minTickGap={48}
            tickFormatter={(t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" })} fontSize={12} />
          <YAxis tickFormatter={(v: number) => money(v, to)} width={84} fontSize={12} domain={["auto", "auto"]} />
          <Tooltip labelFormatter={(t) => new Date(Number(t)).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            formatter={(v) => money(Number(v), to)} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {series.map((s) => <Line key={s.key} dataKey={s.key} name={s.name} stroke={s.colour} type="stepAfter" dot={{ r: 2 }} connectNulls isAnimationActive={false} />)}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function OfferRow({ offer, lowest, history, to, rates }: { offer: Offer; lowest: boolean; history: PricePoint[]; to: string; rates: Rates | null }) {
  const stale = Date.now() - Date.parse(offer.checkedAt) > STALE_MS;
  const change = lastChange(offer, history);
  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{offer.seller ?? "Seller unknown"}</span>
          <Platform source={offer.source} />
          {lowest && <span className="rounded-full bg-[var(--riven-blue-faded)] px-2 py-0.5 text-xs font-semibold">Lowest price</span>}
        </div>
        <p className="mt-1 text-sm text-neutral-600">{offer.productName}</p>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-neutral-500">
          <Stock value={offer.availability} />
          {offer.condition && <span>{offer.condition}</span>}
          <span className={stale ? "text-amber-700" : undefined}>Checked {ago(offer.checkedAt)}{stale ? " (may have changed)" : ""}</span>
        </div>
      </div>
      <div className="flex items-center justify-between gap-5 sm:justify-end">
        <div className="text-right">
          <p className="text-xl font-semibold tabular-nums">{money(offer.price, offer.currency)}</p>
          {change && (
            <p className={`text-sm font-semibold tabular-nums ${change.amount < 0 ? "text-emerald-700" : "text-red-700"}`}>
              {change.amount < 0 ? "▼" : "▲"} {money(Math.abs(change.amount), offer.currency)} · {Math.abs(change.pct).toFixed(1)}%
            </p>
          )}
          <Converted price={offer.price} currency={offer.currency} to={to} rates={rates} />
        </div>
        {offer.url && (
          <a href={offer.url} target="_blank" rel="noopener noreferrer"
            className="whitespace-nowrap rounded-lg bg-[var(--riven-blue-deep)] px-4 py-2 text-sm font-semibold text-white">Go to shop →</a>
        )}
      </div>
    </li>
  );
}

function ProductPage({ id, currency }: { id: string; currency: string }) {
  const state = useJson<{ product: Product; changes: Change[]; history: PricePoint[]; rates: Rates | null }>(`/api/v1/public/products/${encodeURIComponent(id)}`);
  const [showAll, setShowAll] = useState(false);
  if (state.status !== "ready") return <Status state={state} empty="This product is not in the price list." />;
  const { product, changes, history, rates } = state.data;
  const offers = byPrice(product.offers, currency, rates);
  const inStock = offers.filter((offer) => offer.availability !== "out_of_stock");
  const outOfStock = offers.filter((offer) => offer.availability === "out_of_stock");
  const lowest = lowestOffer(product.offers, currency, rates);
  const values = inStock.flatMap((offer) => { const v = convert(offer, currency, rates); return v === null ? [] : [v]; });
  const highest = values.length ? Math.max(...values) : null;
  const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const lowestEver = history.reduce<{ value: number; point: PricePoint } | null>((best, point) => {
    const v = convert(point, currency, rates);
    return v !== null && (!best || v < best.value) ? { value: v, point } : best;
  }, null);
  const lastChecked = offers.reduce((latest, offer) => (offer.checkedAt > latest ? offer.checkedAt : latest), "");
  const inStockCount = offers.filter((offer) => offer.availability === "in_stock").length;
  return (
    <>
      <p className="pt-6 text-sm"><a href="/prices" className="text-[var(--riven-blue-deep)] hover:underline">← All products</a></p>
      <section className="mt-4 grid gap-6 lg:grid-cols-[1fr_auto] lg:items-end">
        <div>
          {product.brand && <p className="font-mono text-xs uppercase tracking-[0.12em] text-neutral-500">{product.brand}</p>}
          <h1 className="font-display mt-1 text-[clamp(36px,5vw,3.5rem)] leading-[1]">{shortName(product.name)}</h1>
        </div>
        <div className="rounded-xl bg-[var(--riven-blue-mist)] px-5 py-4">
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--riven-blue-deep)]">Lowest of {offers.length} offer{offers.length === 1 ? "" : "s"}</p>
          {lowest ? (
            <p className="mt-1 text-3xl font-semibold tabular-nums">
              {money(convert(lowest, currency, rates)!, currency)}
              {highest !== null && values.length > 1 && <span className="ml-2 text-base font-normal text-neutral-600">up to {money(highest, currency)}</span>}
            </p>
          ) : <p className="mt-1 text-sm text-neutral-700">No offer in stock right now</p>}
          <p className="mt-1 text-sm text-emerald-800">In stock at {inStockCount} of {offers.length}</p>
        </div>
      </section>

      <section aria-label="Compare prices" className="mt-10">
        <h2 className="text-lg font-semibold">Compare prices</h2>
        <p className="text-sm text-neutral-500">{offers.length} offers · in stock first, cheapest first</p>
        <ul className="mt-3 divide-y divide-neutral-200 border-y border-neutral-200">
          {[...inStock, ...(showAll ? outOfStock : [])].map((offer) => (
            <OfferRow key={listingKey(offer)} offer={offer} lowest={lowest === offer} history={history} to={currency} rates={rates} />
          ))}
        </ul>
        {outOfStock.length > 0 && !showAll && (
          <button type="button" onClick={() => setShowAll(true)} className="mt-3 text-sm font-semibold text-[var(--riven-blue-deep)] hover:underline">
            Show {outOfStock.length} more out of stock
          </button>
        )}
      </section>

      <section aria-label="Price insights" className="mt-12">
        <h2 className="text-lg font-semibold">Price insights</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Insight label="Lowest today" value={lowest ? money(convert(lowest, currency, rates)!, currency) : "—"} detail={lowest ? `${lowest.seller ?? "Seller"} · ${lowest.source}` : undefined} />
          <Insight label="Lowest in 90 days" value={lowestEver ? money(lowestEver.value, currency) : "—"}
            detail={lowestEver ? `${lowestEver.point.seller ?? "Seller"} · ${new Date(lowestEver.point.checkedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : undefined} />
          <Insight label="Average across offers" value={average !== null ? money(average, currency) : "—"} detail={`${values.length} in-stock offer${values.length === 1 ? "" : "s"}`} />
          <Insight label="Last checked" value={lastChecked ? ago(lastChecked) : "—"} detail={lastChecked ? new Date(lastChecked).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : undefined} />
        </div>
      </section>

      <section aria-label="Price history" className="mt-12">
        <h2 className="text-lg font-semibold">Price history</h2>
        <p className="text-sm text-neutral-500">Each offer’s checked prices over the last 90 days, in {currency}.</p>
        <HistoryChart offers={offers} history={history} to={currency} rates={rates} />
      </section>

      <section aria-label="Price changes for this product" className="mt-12">
        <h2 className="text-lg font-semibold">Price changes</h2>
        <ChangeList changes={changes} to={currency} rates={rates} showProduct={false} />
      </section>
    </>
  );
}

function ChangesPage({ currency }: { currency: string }) {
  const state = useJson<{ changes: Change[]; rates: Rates | null }>("/api/v1/public/price-changes");
  return (
    <>
      <section className="pt-10">
        <p className="font-mono text-xs uppercase tracking-[0.12em] text-[var(--riven-blue-deep)]">Amazon and eBay</p>
        <h1 className="font-display mt-2 text-[clamp(40px,6vw,4rem)] leading-[0.95]">Price changes</h1>
        <p className="mt-3 text-neutral-600">The newest price changes Riven has seen, with the previous price and the change.</p>
      </section>
      <Status state={state} />
      {state.status === "ready" && <section className="mt-6"><ChangeList changes={state.data.changes} to={currency} rates={state.data.rates} showProduct /></section>}
    </>
  );
}

export function Prices() {
  const [currency, setCurrency] = useCurrency();
  const path = window.location.pathname.replace(/\/+$/, "");
  const product = /^\/prices\/product\/([^/]+)$/.exec(path)?.[1];
  return (
    <Layout currency={currency} onCurrency={setCurrency}>
      {product ? <ProductPage id={decodeURIComponent(product)} currency={currency} />
        : path === "/prices/changes" ? <ChangesPage currency={currency} />
        : <Home currency={currency} />}
    </Layout>
  );
}
