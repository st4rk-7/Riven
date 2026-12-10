import { useState } from "react";

import { Field, FieldLabel } from "@coss/ui/components/field";
import { Input } from "@coss/ui/components/input";

import { Badge } from "../calui/Badge";
import { Button } from "../calui/Button";
import { averagePrice, formatPrice, formatTime, lowestPrice, pricePosition, type Product } from "../data";
import type { ProductEditInput } from "../riven-api";
import { FreshnessBadges, MatchBadge, StockBadge } from "../status";
import { RemoveButton } from "../RemoveButton";

// Same list structure as Cal.diy's Event Types / Bookings lists.
export function Competitors({
  product,
  onOpenOffer,
  onDiscover,
  isDiscovering,
  onRemove,
  onEdit,
  onRemoveOffer,
  onFetchOffer,
}: {
  product: Product;
  onOpenOffer: (offerId: string) => void;
  onDiscover?: () => void;
  isDiscovering?: boolean;
  onRemove?: () => Promise<void>;
  // Resolves to an error message, or null once saved.
  onEdit?: (input: ProductEditInput) => Promise<string | null>;
  onRemoveOffer?: (offerId: string) => Promise<void>;
  // Resolves to a message for the retailer, or null when a price was saved.
  onFetchOffer?: (url: string) => Promise<string | null>;
}) {
  const inStock = product.offers.filter((o) => o.availability === "in_stock" && !o.freshness?.isStale).length;
  const [editing, setEditing] = useState(false);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [fetchNotice, setFetchNotice] = useState<string | null>(null);

  async function fetchOffer(offerId: string, url: string) {
    if (!onFetchOffer) return;
    setFetchingId(offerId);
    setFetchNotice(null);
    const message = await onFetchOffer(url);
    setFetchingId(null);
    setFetchNotice(message ?? "Offer checked.");
  }

  const stats = [
    { label: "Your price", value: product.ownPrice ? formatPrice(product.ownPrice, product.ownCurrency) : "Not set",
      note: pricePosition(product) },
    { label: "Lowest confirmed offer", value: lowestPrice(product.offers, product.ownCurrency, product.rates) },
    { label: "Average (confirmed)", value: averagePrice(product.offers, product.ownCurrency, product.rates) },
    { label: "In stock", value: `${inStock} of ${product.offers.length}` },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-[20px] border border-black/10 bg-white px-5 py-5">
            <p className="text-subtle text-sm">{s.label}</p>
            <p className="text-emphasis mt-1 text-xl font-semibold tabular-nums">{s.value}</p>
            {"note" in s && <p role="status" className="mt-1 text-sm font-medium text-[var(--riven-blue-deep)]">{s.note}</p>}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-emphasis">Competitor offers</h2>
          <p className="text-sm text-subtle">Offers matched via extension or automated discovery.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onEdit && !editing && (
            <Button color="secondary" onClick={() => setEditing(true)}>
              Edit product
            </Button>
          )}
          {onDiscover && (
            <Button
              color="primary"
              disabled={isDiscovering}
              onClick={onDiscover}
            >
              {isDiscovering ? "Searching Amazon and eBay..." : "Discover competitors"}
            </Button>
          )}
        </div>
      </div>

      {onEdit && editing && (
        <EditProductForm product={product} onSave={onEdit} onClose={() => setEditing(false)} />
      )}

      {fetchNotice && (
        <p role="status" className="text-sm text-subtle">
          {fetchNotice}
        </p>
      )}

      <div className="flex flex-col overflow-hidden rounded-[20px] border border-black/10 bg-white">
        <ul className="w-full divide-y divide-subtle">
          {product.offers.length === 0 && (
            <li className="px-5 py-12 text-center" role="status">
              <p className="text-sm font-semibold text-emphasis">No competitor offers yet</p>
              <p className="mt-2 text-sm text-subtle">
                Click "Discover competitors" to automatically find matching listings, or send a page with the browser extension.
              </p>
              {onDiscover && (
                <div className="mt-4 flex justify-center">
                  <Button
                    color="primary"
                    disabled={isDiscovering}
                    onClick={onDiscover}
                  >
                    {isDiscovering ? "Searching Amazon and eBay..." : "Discover competitors"}
                  </Button>
                </div>
              )}
            </li>
          )}
          {product.offers.map((o) => (
            <li key={o.id}>
              <div className="flex w-full items-center justify-between transition hover:bg-[var(--riven-blue-mist)] motion-reduce:transition-none">
                <button
                  type="button"
                  onClick={() => onOpenOffer(o.id)}
                  className="group flex w-full max-w-full items-center justify-between overflow-hidden px-4 py-4 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--riven-blue-deep)] sm:px-6">
                  <div className="relative flex-1 overflow-hidden pr-4 text-sm">
                    <span className="break-words font-semibold text-default ltr:mr-1 rtl:ml-1">{o.seller}</span>
                    <small className="font-normal text-subtle leading-4">/{o.source}</small>
                    <p className="mt-1 line-clamp-2 break-words text-subtle">{o.productName}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Badge variant="gray" startIcon="tag">
                        {formatPrice(o.price, o.currency)}
                      </Badge>
                      <StockBadge value={o.availability} />
                      <MatchBadge value={o.matchStatus} />
                      <Badge variant="gray" startIcon="clock">
                        Price collected: {formatTime(o.observedAt)}
                      </Badge>
                      <Badge variant={o.collectedVia === "crawler" ? "blue" : "gray"}>
                        {o.collectedVia === "crawler" ? "Scheduled" : "Extension"}
                      </Badge>
                      <FreshnessBadges value={o.freshness} />
                    </div>
                    <p className="mt-1 text-xs text-subtle">
                      Last checked: {o.freshness?.lastCheckedAt ? formatTime(o.freshness.lastCheckedAt) : "Unknown"}
                    </p>
                  </div>
                </button>
                {o.url && onFetchOffer && (
                  <div className="mr-2 shrink-0 sm:mr-3">
                    <Button
                      color="secondary"
                      loading={fetchingId === o.id}
                      disabled={fetchingId !== null}
                      onClick={() => fetchOffer(o.id, o.url!)}
                      aria-label={`Fetch the current price from ${o.seller}'s listing`}
                    >
                      Fetch
                    </Button>
                  </div>
                )}
                {o.url && (
                  <div className="mr-2 shrink-0 sm:mr-3">
                    <Button
                      color="secondary"
                      variant="icon"
                      StartIcon="external-link"
                      href={o.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${o.seller}'s listing on ${o.source}`}
                    />
                  </div>
                )}
                {onRemoveOffer && (
                  <div className="mr-2 shrink-0 sm:mr-3">
                    <RemoveButton
                      label="Remove"
                      warning={`Remove ${o.seller}'s offer and its history?`}
                      onRemove={() => onRemoveOffer(o.id)}
                    />
                  </div>
                )}
                <div className="mr-4 hidden shrink-0 sm:flex sm:mr-6">
                  <Button
                    color="secondary"
                    variant="icon"
                    StartIcon="arrow-right"
                    onClick={() => onOpenOffer(o.id)}
                    aria-label={`View ${o.seller} offer details`}
                  />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-subtle text-sm">
        Only confirmed offers with fresh prices are used for the lowest-price and average comparisons. Prices in other currencies are converted with daily European Central Bank rates (≈).{" "}
        {product.ownPrice ? "Your price is the one you entered under Edit product." : "Set your own price under Edit product."}
      </p>

      {onRemove && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-6">
          <p className="text-sm text-subtle">Deleting this product also deletes all {product.offers.length} of its competitor offers.</p>
          <RemoveButton
            label="Delete product"
            warning={`Delete this product and all ${product.offers.length} offers? This cannot be undone.`}
            onRemove={onRemove}
          />
        </div>
      )}
    </div>
  );
}

function EditProductForm({
  product,
  onSave,
  onClose,
}: {
  product: Product;
  onSave: (input: ProductEditInput) => Promise<string | null>;
  onClose: () => void;
}) {
  const [name, setName] = useState(product.name);
  const [brand, setBrand] = useState(product.brand);
  const [ownPrice, setOwnPrice] = useState(product.ownPrice ?? "");
  // Default to the currency competitors are shown in, so the numbers are comparable.
  const [ownCurrency, setOwnCurrency] = useState(
    product.ownCurrency ?? product.offers.find((o) => o.currency)?.currency ?? "GBP");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      aria-label="Edit product"
      className="flex flex-col gap-4 rounded-[20px] border border-black/10 bg-white px-5 py-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const message = await onSave({ name: name.trim(), brand: brand.trim(), ownPrice: ownPrice.trim(), ownCurrency: ownCurrency.trim() });
        setBusy(false);
        if (message) setError(message);
        else onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel>Product name</FieldLabel>
          <Input id="edit-product-name" value={name} required maxLength={500} autoFocus onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel>Brand (optional)</FieldLabel>
          <Input id="edit-product-brand" value={brand} maxLength={200} onChange={(e) => setBrand(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel>Your price (optional)</FieldLabel>
          <Input id="edit-product-own-price" value={ownPrice} inputMode="decimal" placeholder="1049.00" maxLength={20} onChange={(e) => setOwnPrice(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel>Currency</FieldLabel>
          <Input id="edit-product-own-currency" value={ownCurrency} maxLength={3} placeholder="GBP" onChange={(e) => setOwnCurrency(e.target.value.toUpperCase())} />
        </Field>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy}>
          Save
        </Button>
        <Button color="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
