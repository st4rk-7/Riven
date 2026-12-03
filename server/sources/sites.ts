// Each site Riven reads is described as data: an ordered list of rules per field (SDD 3.2, NFR-10).
// Adding a site means adding an entry here and its fixtures, with no change to the extractor.

// A JSON-LD rule reads a path in the page's schema.org Product, e.g. "offers.price".
// A CSS rule reads the first matching element with text, or its attribute when `attr` is set.
export type Rule = { jsonld: string } | { css: string; attr?: string };

// A price rule also says where the currency is; a CSS price carries its symbol in the text.
export type PriceRule = { jsonld: string; currency: string } | { css: string };

export type Site = {
  name: string;
  hosts: string[];
  itemId: Rule[];
  variantQueryParam?: string;
  productName: Rule[];
  price: PriceRule[];
  availability: Rule[];
  seller: Rule[];
  shipping?: Rule[];
  condition?: Rule[];
  ended?: Rule[];
  auction?: Rule[];
  // What the extension sends: these sections plus the page's Product JSON-LD, never the header or account area (NFR-12).
  capture: string[];
  // Parts inside those sections that can name the viewer or their address; removed before sending.
  strip: string[];
  // Text that means the site showed a challenge instead of the product page.
  blocked: RegExp;
};

export const AMAZON: Site = {
  name: "Amazon",
  hosts: ["www.amazon.co.uk", "amazon.co.uk", "www.amazon.sg", "amazon.sg", "www.amazon.com", "amazon.com"],
  itemId: [{ css: "input[name=ASIN]", attr: "value" }],
  productName: [{ css: "#productTitle" }],
  // Only the buy box price counts; other prices on the page belong to other products.
  // Amazon marks it with either class depending on the page layout.
  price: [{ css: "#buybox .priceToPay .a-offscreen, #buybox .apex-pricetopay-value .a-offscreen" }],
  availability: [{ css: "#availability" }],
  seller: [{ css: "#merchantInfoFeature_feature_div .offer-display-feature-text-message" }],
  capture: ["#centerCol", "#rightCol"],
  strip: ["#contextualIngressPt", "#glow-ingress-block", "#mir-layout-DELIVERY_BLOCK"],
  blocked: /validateCaptcha|Type the characters you see|Robot Check/i,
};

export const EBAY: Site = {
  name: "eBay",
  hosts: ["www.ebay.com", "ebay.com", "www.ebay.co.uk", "ebay.co.uk"],
  itemId: [{ css: ".ux-layout-section--itemId .ux-textspans--BOLD" }],
  variantQueryParam: "var",
  productName: [{ jsonld: "name" }, { css: ".x-item-title__mainTitle" }],
  // The product offer carries the seller's currency; other prices may be recommendations or conversions.
  price: [{ jsonld: "offers.price", currency: "offers.priceCurrency" }],
  availability: [{ jsonld: "offers.availability" }],
  seller: [{ css: ".x-sellercard-atf__about-seller-item--seller-name .ux-textspans" }],
  shipping: [{ css: ".ux-labels-values--shipping .ux-labels-values__values-content .ux-textspans--BOLD" }],
  condition: [{ css: ".x-item-condition-text .ux-textspans" }],
  // The notice takes precedence over stale Product JSON-LD on an ended listing.
  ended: [{ css: '[data-testid="x-item-notice"]' }],
  // An active bid is not a fixed Buy It Now offer, even if Product JSON-LD lists that bid as a price.
  auction: [{ css: "#bidBtn_btn" }],
  capture: [".x-evo-atf-right-river", ".ux-labels-values--shipping", ".x-item-condition", ".ux-layout-section--itemId", '[data-testid="x-item-notice"]'],
  strip: [],
  blocked: /pardon our interruption|robot check|verify you are human|access denied/i,
};

export const SITES: Site[] = [AMAZON, EBAY];

export function siteForHost(hostname: string): Site | null {
  return SITES.find((site) => site.hosts.includes(hostname)) ?? null;
}
