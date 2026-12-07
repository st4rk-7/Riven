import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Button } from "../calui/Button";
import { chartHistory, chartSeries, formatPrice, formatTime, type Product } from "../data";
import { FreshnessBadges, MatchBadge, StockBadge } from "../status";
import { RemoveButton } from "../RemoveButton";

export function Detail({
  product,
  offerId,
  onMatchDecision,
  onRemove,
}: {
  product: Product;
  offerId: string;
  onMatchDecision?: (decision: "confirmed" | "mismatch") => void;
  onRemove?: () => Promise<void>;
}) {
  const offer = product.offers.find((o) => o.id === offerId);

  if (!offer) {
    return (
      <div role="alert" className="rounded-md border border-subtle p-6 text-sm text-default">
        Offer unavailable. Return to the competitor list and choose another offer.
      </div>
    );
  }

  const chartData = chartHistory(offer);
  const series = chartSeries(chartData);
  const checkStatus = offer.freshness?.checkStatus;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-[20px] border border-black/10 bg-white px-4 py-3">
          <p className="text-subtle text-sm">{offer.freshness?.isStale ? "Last recorded price" : "Latest price"}</p>
          <p className="text-emphasis mt-1 break-words text-base font-semibold tabular-nums sm:text-xl">{formatPrice(offer.price, offer.currency)}</p>
          <p className="text-muted mt-1 text-xs">{offer.source} · {formatTime(offer.observedAt)}</p>
        </div>
        <div className="rounded-[20px] border border-black/10 bg-white px-4 py-3">
          <p className="text-subtle text-sm">Stock</p>
          <div className="mt-2">
            <StockBadge value={offer.availability} />
          </div>
        </div>
        <div className="rounded-[20px] border border-black/10 bg-white px-4 py-3">
          <p className="text-subtle text-sm">Match</p>
          <div className="mt-2">
            <MatchBadge value={offer.matchStatus} />
          </div>
        </div>
        <div className="rounded-[20px] border border-black/10 bg-white px-4 py-3">
          <p className="text-subtle text-sm">Currency</p>
          <p className="text-emphasis mt-1 text-xl font-semibold">{offer.currency ?? "Unknown"}</p>
        </div>
      </div>

      <div className="rounded-[20px] border border-black/10 bg-white px-4 py-3 text-sm sm:px-6">
        <p className="text-emphasis font-semibold">Offer details</p>
        <dl className="mt-2 grid gap-2 sm:grid-cols-2">
          <div>
            <dt>Last checked</dt>
            <dd>{offer.freshness?.lastCheckedAt ? formatTime(offer.freshness.lastCheckedAt) : "Unknown"}</dd>
          </div>
          <div>
            <dt>Last successful check</dt>
            <dd>{offer.freshness?.lastSuccessfulAt ? formatTime(offer.freshness.lastSuccessfulAt) : "No successful check recorded"}</dd>
          </div>
          <div><dt className="text-subtle">Shipping</dt><dd>{offer.shippingCost === null ? "Shipping cost unknown" : formatPrice(offer.shippingCost, offer.shippingCurrency)}</dd>
            {offer.shippingCost !== null && <p className="text-muted text-xs">{offer.source} · As of {formatTime(offer.observedAt)}</p>}</div>
          <div><dt className="text-subtle">Condition</dt><dd>{offer.condition ?? "Condition unknown"}</dd></div>
        </dl>
        {(offer.freshness?.isStale || checkStatus === "retrying" || checkStatus === "failing") && (
          <div className="mt-2 flex flex-wrap gap-2"><FreshnessBadges value={offer.freshness} /></div>
        )}
      </div>

      <div className="rounded-[20px] border border-black/10 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/10 px-4 py-3 sm:px-6">
          <p className="text-emphasis text-sm font-semibold">Price history for this listing</p>
          <span className="text-xs text-subtle">{chartData.length} {chartData.length === 1 ? "observation" : "observations"} · {offer.source}</span>
        </div>
        <div className="px-4 py-4 sm:px-6">
          {series.length === 0 ? (
            <p role="status" className="py-12 text-center text-sm text-subtle">
              {offer.freshness?.isStale ? "No earlier price history to display." : "No price yet. Fetch this offer, or send its page with the extension, to add the first point."}
            </p>
          ) : series.map(({ currency, points }) => (
            <section key={currency} aria-label={`${currency} price history`} className="mb-4 last:mb-0">
              <p className="mb-2 text-xs font-semibold text-subtle">{currency}</p>
              <div className="h-72" role="img" aria-label={`${currency} line chart for ${offer.seller}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 4" vertical={false} stroke="var(--cal-border-subtle)" />
                    <XAxis dataKey="observedAt" tickFormatter={formatTime} tickLine={false} axisLine={false} fontSize={12} stroke="var(--cal-text-subtle)" />
                    <YAxis
                      orientation="right"
                      domain={["dataMin - 0.5", "dataMax + 0.5"]}
                      tickFormatter={(value: number) => formatPrice(value.toFixed(2), currency)}
                      tickLine={false}
                      axisLine={false}
                      fontSize={12}
                      width={96}
                      stroke="var(--cal-text-subtle)"
                    />
                    <Tooltip labelFormatter={(time) => formatTime(String(time))}
                      formatter={(value) => formatPrice(value == null ? null : Number(value).toFixed(2), currency)} />
                    <Line type="monotone" dataKey="price" name="Price" stroke="var(--riven-accent)" strokeWidth={2}
                      dot={{ r: 3, fill: "var(--riven-accent)" }} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          ))}
          <p className="text-muted mt-3 text-xs">{offer.freshness?.isStale ? "Latest stale reading hidden. " : ""}Gaps mean the price was unavailable.</p>
        </div>
      </div>

      {offer.matchStatus === "unverified" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-subtle bg-default px-4 py-3 sm:px-6">
          <div className="min-w-0 text-sm">
            <p className="text-default">Is this the same product as yours?</p>
            <p className="mt-1 break-words text-subtle">{offer.productName}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {offer.url && (
              <Button color="secondary" EndIcon="external-link" href={offer.url} target="_blank" rel="noopener noreferrer">
                View on {offer.source}
              </Button>
            )}
            <Button
              color="secondary"
              disabled={!onMatchDecision}
              onClick={() => onMatchDecision?.("mismatch")}
            >
              Not the same
            </Button>
            <Button
              color="primary"
              disabled={!onMatchDecision}
              onClick={() => onMatchDecision?.("confirmed")}
            >
              Confirm match
            </Button>
          </div>
        </div>
      )}
      {onRemove && (
        <div className="flex justify-end">
          <RemoveButton label="Remove offer" warning="Remove this offer and its price history?" onRemove={onRemove} />
        </div>
      )}
      {offer.matchStatus === "unverified" && !onMatchDecision && (
        <p className="text-xs text-subtle">Review controls require the Riven application API.</p>
      )}
    </div>
  );
}
