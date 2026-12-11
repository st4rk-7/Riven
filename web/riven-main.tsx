import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import Shell, { type SignOutSessionStatus } from "./calui/Shell";
import { Button } from "./calui/Button";
import { api, ApiError, type NewProductInput, type ProductEditInput, type Session } from "./riven-api";
import { applyFreshnessDeadlines, buildCatalog, UNLINKED_ID, type Product } from "./data";
import { fetchWithExtension, searchEbayWithExtension } from "./extension-bridge";
import { SignIn } from "./screens/SignIn";
import { Search } from "./screens/Search";
import { Competitors } from "./screens/Competitors";
import { AddProduct } from "./screens/AddProduct";
import "./index.css";

// Recharts is only fetched after a user actually opens a product detail.
const Detail = lazy(() =>
  import("./screens/Detail").then((mod) => ({ default: mod.Detail })),
);

type Page =
  | { name: "search" }
  | { name: "add" }
  | { name: "competitors"; productId: string }
  | { name: "detail"; productId: string; offerId: string; fromOfferList?: boolean };

const DEFAULT_PAGE: Page = { name: "search" };
const MAX_TIMEOUT_MS = 2_147_483_647;
const SIGN_OUT_TIMEOUT_MS = 10_000;
const SESSION_CHECK_TIMEOUT_MS = 5_000;
const shellActionClass = "min-h-11 min-w-11 motion-reduce:transition-none";

function readHistoryPage(state: unknown): Page | null {
  if (!state || typeof state !== "object") return null;

  const value = (state as { rivenPage?: unknown }).rivenPage;
  if (!value || typeof value !== "object") return null;

  const page = value as Record<string, unknown>;

  if (page.name === "search" || page.name === "add") {
    return { name: page.name };
  }

  if (
    page.name === "competitors" &&
    typeof page.productId === "string"
  ) {
    return {
      name: "competitors",
      productId: page.productId,
    };
  }

  if (
    page.name === "detail" &&
    typeof page.productId === "string" &&
    typeof page.offerId === "string"
  ) {
    return {
      name: "detail",
      productId: page.productId,
      offerId: page.offerId,
      fromOfferList: page.fromOfferList === true,
    };
  }

  return null;
}

type CatalogState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; items: Product[] };

function RivenApp() {
  const [session, setSession] = useState<Session | null | "checking">(
    "checking",
  );
  const [focusAfterSignOut, setFocusAfterSignOut] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(DEFAULT_PAGE);
  const [catalog, setCatalog] = useState<CatalogState>({
    status: "loading",
  });
  const [loadKey, setLoadKey] = useState(0);
  const [freshnessClock, setFreshnessClock] = useState(Date.now);
  const [isDiscovering, setIsDiscovering] = useState(false);

  useEffect(() => {
    const savedPage = readHistoryPage(window.history.state);

    if (savedPage) {
      setPage(savedPage);
    } else {
      const currentState =
        window.history.state &&
        typeof window.history.state === "object"
          ? window.history.state
          : {};

      window.history.replaceState(
        {
          ...currentState,
          rivenPage: DEFAULT_PAGE,
        },
        "",
        window.location.href,
      );
    }

    function handlePopState(event: PopStateEvent) {
      setPage(readHistoryPage(event.state) ?? DEFAULT_PAGE);
    }

    window.addEventListener("popstate", handlePopState);

    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  function navigate(
    nextPage: Page,
    mode: "push" | "replace" = "push",
  ) {
    const currentState =
      window.history.state &&
      typeof window.history.state === "object"
        ? window.history.state
        : {};

    const nextState = {
      ...currentState,
      rivenPage: nextPage,
    };

    if (mode === "replace") {
      window.history.replaceState(
        nextState,
        "",
        window.location.href,
      );
    } else {
      window.history.pushState(
        nextState,
        "",
        window.location.href,
      );
    }

    setPage(nextPage);
  }

  // Amazon is searched by Riven's server; eBay by the extension in this browser. One failing does not stop the other.
  async function handleDiscover(product: { id: string; name: string; brand: string }) {
    setIsDiscovering(true);

    try {
      const query = product.brand ? `${product.brand} ${product.name}` : product.name;
      await Promise.allSettled([
        api.discoverCompetitors(product.id),
        searchEbayWithExtension(query).then((cards) => cards.length ? api.addEbayCandidates(product.id, cards) : undefined),
      ]);
      setLoadKey((key) => key + 1);
    } finally {
      setIsDiscovering(false);
    }
  }

  // Returns an error message, or null once the product is added and competitor discovery has started.
  async function handleAddProduct(
    input: NewProductInput,
  ): Promise<string | null> {
    try {
      const created = await api.createProduct(input);
      const [products, observations, rates] = await Promise.all([
        api.products(),
        api.observations(),
        api.rates(),
      ]);

      setCatalog({
        status: "ready",
        items: buildCatalog(products, observations, rates),
      });
      navigate({
        name: "competitors",
        productId: created.id,
      });
      void handleDiscover(created).catch(() => undefined);

      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setSession(null);
      }

      return error instanceof ApiError && error.status === 400
        ? error.message
        : "Could not add the product. Try again.";
    }
  }

  // Returns an error message, or null once the new name is saved.
  async function handleEditProduct(productId: string, input: ProductEditInput): Promise<string | null> {
    try {
      await api.updateProduct(productId, input);
      setLoadKey((key) => key + 1);
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setSession(null);
      return error instanceof ApiError && error.status === 400 ? error.message : "Could not save the product. Try again.";
    }
  }

  async function handleRemoveProduct(productId: string) {
    await api.removeProduct(productId);
    navigate(DEFAULT_PAGE, "replace");
    setLoadKey((key) => key + 1);
  }

  async function handleRemoveListing(
    productId: string,
    observationId: string,
  ) {
    await api.removeListing(observationId);
    navigate(
      {
        name: "competitors",
        productId,
      },
      "replace",
    );
    setLoadKey((key) => key + 1);
  }

  async function handleFetchOffer(url: string): Promise<string | null> {
    const { message, refresh } = await fetchWithExtension(url);
    if (refresh) setLoadKey((key) => key + 1);
    return message;
  }

  async function handleMatchDecision(
    observationId: string,
    decision: "confirmed" | "mismatch",
  ) {
    await api.updateMatchStatus(observationId, decision);
    setLoadKey((key) => key + 1);
  }

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("verify");
    if (token) {
      // Keep the bearer token out of subsequent navigation and copied URLs.
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      api.verifySignUp(token).then(setSession, () => {
        setVerificationError("This verification link is invalid or expired. Request a new one.");
        setSession(null);
      });
      return;
    }
    api.me().then(setSession, () => setSession(null));
  }, []);

  useEffect(() => {
    if (session === null || session === "checking") return;

    let cancelled = false;
    setCatalog({ status: "loading" });

    Promise.all([api.products(), api.observations(), api.rates()]).then(
      ([products, observations, rates]) => {
        if (!cancelled) {
          setCatalog({
            status: "ready",
            items: buildCatalog(products, observations, rates),
          });
        }
      },
      (error) => {
        if (cancelled) return;

        if (error instanceof ApiError && error.status === 401) {
          setSession(null);
        } else {
          setCatalog({ status: "error" });
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [session, loadKey]);

  const { items: availableProducts, nextStaleAt } = useMemo(
    () => catalog.status === "ready"
      ? applyFreshnessDeadlines(catalog.items, freshnessClock)
      : { items: [], nextStaleAt: null },
    [catalog, freshnessClock],
  );

  useEffect(() => {
    if (nextStaleAt === null) return;

    // Only wake at the next offer deadline. The server supplies each deadline with the observed price.
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, nextStaleAt - Date.now()));
    const timer = window.setTimeout(() => setFreshnessClock(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [freshnessClock, nextStaleAt]);

  const product =
    "productId" in page
      ? availableProducts.find(
          (availableProduct) =>
            availableProduct.id === page.productId,
        )
      : undefined;

  const offer =
    page.name === "detail"
      ? product?.offers.find(
          (availableOffer) =>
            availableOffer.observationIds.includes(page.offerId),
        )
      : undefined;

  function goToProducts() {
    navigate(DEFAULT_PAGE);
  }

  function finishSignOut() {
    setFocusAfterSignOut(true);
    setSession(null);
  }

  async function checkSignOutSession(): Promise<SignOutSessionStatus> {
    try {
      await api.me(AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS));
      return "active";
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        finishSignOut();
        return "ended";
      }
      return "unknown";
    }
  }

  if (session === "checking") {
    return (
      <div
        role="status"
        className="flex min-h-svh items-center justify-center text-sm text-subtle"
      >
        Checking your session…
      </div>
    );
  }

  if (session === null) {
    return (
      <SignIn
        focusEmail={focusAfterSignOut}
        notice={verificationError}
        onSignUp={async (retailerName, email, password) => {
          try {
            await api.signUp(retailerName, email, password);
            return null;
          } catch (error) {
            if (error instanceof ApiError && error.status === 429) return "Too many attempts. Wait a minute and try again.";
            if (error instanceof ApiError && error.status === 400) return error.message;
            return "Could not request sign-up. Try again.";
          }
        }}
        onSignIn={async (email, password) => {
          try {
            setSession(await api.signIn(email, password));
            setFocusAfterSignOut(false);
            navigate(DEFAULT_PAGE, "replace");
            return null;
          } catch (error) {
            if (
              error instanceof ApiError &&
              error.status === 429
            ) {
              return "Too many attempts. Wait a minute and try again.";
            }

            if (
              error instanceof ApiError &&
              error.status === 401
            ) {
              return "Email or password is incorrect.";
            }

            return "Could not reach Riven. Check that the server is running and try again.";
          }
        }}
      />
    );
  }

  const heading =
    page.name === "search"
      ? "Products"
      : page.name === "add"
        ? "Add product"
        : page.name === "competitors"
          ? product?.name ?? "Product unavailable"
          : offer
            ? `${offer.seller} · ${offer.source}`
            : "Offer unavailable";

  const subtitle =
    page.name === "search"
      ? "Search products and view competitor offers"
      : page.name === "add"
        ? "Add a product you sell to start tracking competitors"
        : page.name === "detail"
          ? product?.name
          : undefined;

  return (
    <Shell
      workspaceName={session.retailer.name}
      heading={heading}
      subtitle={subtitle}
      nav={[
        {
          name: "Products",
          icon: "package",
          href: "/app",
          current: page.name === "search",
          onClick: goToProducts,
        },
      ]}
      bottomNav={[]}
      onSignOut={async () => {
        await api.signOut(AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS));
        finishSignOut();
      }}
      onCheckSignOutSession={checkSignOutSession}
      CTA={
        <div className="flex flex-wrap items-center gap-2">
          {page.name === "search" && (
            <Button
              StartIcon="plus"
              className={shellActionClass}
              onClick={() => navigate({ name: "add" })}
            >
              Add product
            </Button>
          )}

          {(page.name === "competitors" ||
            page.name === "add") && (
            <Button
              color="secondary"
              StartIcon="arrow-left"
              className={shellActionClass}
              onClick={goToProducts}
            >
              Back to products
            </Button>
          )}

          {page.name === "detail" && product && (
            <Button
              color="secondary"
              StartIcon="arrow-left"
              className={shellActionClass}
              onClick={() => {
                if (page.fromOfferList && window.history.length > 1) {
                  window.history.back();
                  return;
                }
                navigate({ name: "competitors", productId: page.productId }, "replace");
              }}
            >
              Back to offers
            </Button>
          )}
        </div>
      }
    >
      {page.name === "search" ? (
        catalog.status === "loading" ? (
          <div
            role="status"
            className="rounded-md border border-subtle bg-default p-8 text-center text-sm text-subtle"
          >
            Loading products...
          </div>
        ) : catalog.status === "error" ? (
          <div
            role="alert"
            className="rounded-md border border-subtle bg-default p-8 text-center"
          >
            <p className="text-sm font-semibold text-emphasis">
              Could not load products
            </p>
            <p className="mt-2 text-sm text-subtle">
              Check that the Riven server is running, then try
              again.
            </p>
            <Button
              className="mt-4"
              onClick={() => {
                setCatalog({ status: "loading" });
                setLoadKey((key) => key + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : (
          <Search
            items={catalog.items}
            onOpen={(productId) =>
              navigate({
                name: "competitors",
                productId,
              })
            }
          />
        )
      ) : page.name === "add" ? (
        <AddProduct onAdd={handleAddProduct} />
      ) : page.name === "competitors" && product ? (
        <Competitors
          product={product}
          onOpenOffer={(offerId) =>
            navigate({
              name: "detail",
              productId: product.id,
              offerId,
              fromOfferList: true,
            })
          }
          onDiscover={() => handleDiscover(product)}
          isDiscovering={isDiscovering}
          onRemove={product.id === UNLINKED_ID ? undefined : () => handleRemoveProduct(product.id)}
          onEdit={product.id === UNLINKED_ID ? undefined : (input) => handleEditProduct(product.id, input)}
          onRemoveOffer={(offerId) => handleRemoveListing(product.id, offerId)}
          onFetchOffer={handleFetchOffer}
        />
      ) : page.name === "detail" && product && offer ? (
        <Suspense
          fallback={
            <div
              role="status"
              className="rounded-md border border-subtle p-8 text-sm text-subtle"
            >
              Loading price history...
            </div>
          }
        >
          <Detail
            product={product}
            offerId={offer.id}
            onMatchDecision={(decision) =>
              handleMatchDecision(offer.id, decision)
            }
            onRemove={() =>
              handleRemoveListing(product.id, offer.id)
            }
          />
        </Suspense>
      ) : (
        <div
          role="alert"
          className="rounded-md border border-subtle p-6"
        >
          <p className="text-sm text-default">
            The selected product or offer could not be found.
          </p>
          <Button
            color="secondary"
            className={`mt-4 ${shellActionClass}`}
            onClick={goToProducts}
          >
            Back to products
          </Button>
        </div>
      )}
    </Shell>
  );
}

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element missing");
}

createRoot(root).render(<RivenApp />);
