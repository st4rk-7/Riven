import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../calui/Badge";
import { Button } from "../calui/Button";
import { lowestPrice, type Product } from "../data";

// Same structure as Cal.diy's Event Types list (event-types-listing-view.tsx).
export function Search({ onOpen, items }: { onOpen: (productId: string) => void; items: Product[] }) {
  const [query, setQuery] = useState("");
  const shown = items.filter((p) => `${p.brand} ${p.name}`.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4">
        <label className="flex h-11 w-full max-w-md flex-1 items-center gap-3 rounded-2xl border border-black/10 bg-white px-4 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--riven-blue-deep)]">
          <SearchIcon className="h-4 w-4 text-subtle" />
          <span className="sr-only">Search products</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="text-default placeholder:text-muted w-full bg-transparent outline-none"
          />
        </label>
      </div>

      <div className="flex flex-col overflow-hidden rounded-[20px] border border-black/10 bg-white">
        <ul className="w-full divide-y divide-subtle">
          {shown.length === 0 && (
            <li className="px-5 py-12 text-center" role="status">
              <p className="text-sm font-semibold text-emphasis">
                {query.trim() ? "No matching products found" : "No products available"}
              </p>
              <p className="mt-2 text-sm text-subtle">
                {query.trim()
                  ? "Try searching for another product name or brand."
                  : "Use Add product to add the first product you sell."}
              </p>
            </li>
          )}
          {shown.map((p) => {
            const unverified = p.offers.filter((o) => o.matchStatus === "unverified").length;
            return (
              <li key={p.id}>
                <div className="flex w-full items-center justify-between transition-colors duration-150 hover:bg-[var(--riven-blue-mist)] motion-reduce:transition-none">
                  <button
                    type="button"
                    onClick={() => onOpen(p.id)}
                    className="group flex w-full max-w-full items-center justify-between overflow-hidden px-5 py-5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--riven-blue-deep)] sm:px-6">
                    <div className="relative flex-1 overflow-hidden pr-4 text-sm">
                      <span className="break-words font-semibold text-default ltr:mr-1 rtl:ml-1">{p.name}</span>
                      {p.brand && <small className="hidden font-normal text-subtle leading-4 sm:inline">/{p.brand.toLowerCase()}</small>}
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Badge variant="gray" startIcon="store">
                          {p.offers.length} {p.offers.length === 1 ? "offer" : "offers"}
                        </Badge>
                        <Badge variant="gray" startIcon="tag">
                          Lowest confirmed {lowestPrice(p.offers, p.ownCurrency, p.rates)}
                        </Badge>
                        {p.offers.length === 0 ? (
                          <Badge variant="gray">No offers yet</Badge>
                        ) : unverified > 0 ? (
                          <Badge variant="orange">{unverified} need review</Badge>
                        ) : (
                          <Badge variant="green">All matched</Badge>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="mr-4 hidden shrink-0 sm:flex sm:mr-6">
                    <Button color="secondary" variant="icon" StartIcon="arrow-right" onClick={() => onOpen(p.id)} aria-label={`Open ${p.name} offers`} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
