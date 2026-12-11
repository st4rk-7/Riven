import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { test, type Retailer } from "./retailer-fixtures";

const shellWidths = [320, 360, 375, 390, 430, 544, 630, 639, 640, 641, 767, 768, 769, 1023, 1024, 1025, 1280, 1440, 1920];
const longWorkspaceName = "Synthetic North Coast Independent Retailers Workspace for Product Monitoring and Competitor Research";
const longProductName = "Synthetic Wireless Keyboard with a Long Product Name for Responsive Workspace Layout Checks";
const longOfferSeller = "Synthetic Regional Offer Supplier with a Long Storefront Name for Narrow Screen Layout Checks";

// Sign out lives in the account menu: open the menu, then choose Sign out.
async function openSignOut(page: Page) {
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
}

async function submitSignIn(page: Page, origin: string, email: string, password: string) {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto("/app");
  await expect(page.getByLabel("Email", { exact: true })).not.toBeFocused();
  await page.getByLabel("Email", { exact: true }).fill(email);
  try {
    await page.getByLabel("Password", { exact: true }).fill(password);
  } catch {
    throw new Error("Could not fill the synthetic password field.");
  }

  const [response] = await Promise.all([
    page.waitForResponse((res) =>
      res.request().method() === "POST" && new URL(res.url()).pathname === "/api/v1/auth/sign-in"),
    page.getByRole("button", { name: "Sign in", exact: true }).click(),
  ]);
  return response;
}

function productOnScreen(page: Page, retailer: Retailer) {
  return page.getByText(retailer.productName, { exact: true });
}

test("the landing page opens the public sign-up form", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Create account" }).first().click();
  await expect(page).toHaveURL(/\/app\?signup=1$/);
  await expect(page.getByText("Create your workspace", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Store name")).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).not.toBeFocused();
});

test("sign-up request shows the same inbox message without signing in", async ({ page }) => {
  await page.route("**/api/v1/auth/sign-up", (route) => route.fulfill({
    status: 202, contentType: "application/json",
    body: JSON.stringify({ message: "Check your inbox to finish creating your account." }),
  }));
  await page.goto("/app?signup=1");
  await page.getByLabel("Store name").fill("Example Store");
  await page.getByLabel("Email", { exact: true }).fill("new@example.test");
  await page.getByLabel("Password", { exact: true }).fill("Synthetic-only-password-123");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Check your inbox to finish creating your account.");
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(401);
});

test("AT-001 valid sign-in persists across a page refresh", async ({ page, baseURL, createRetailer }, info) => {
  test.setTimeout(55_000);
  const retailer = await createRetailer("Alpha", {
    withOffer: true,
    workspaceName: longWorkspaceName,
    productName: longProductName,
    offerSeller: longOfferSeller,
  });
  const response = await submitSignIn(page, baseURL!, retailer.email, retailer.password);
  expect(response.status()).toBe(200);
  const cookies = await response.headerValues("set-cookie");
  expect(cookies.some((cookie) => /;\s*HttpOnly(?:;|$)/i.test(cookie))).toBe(true);
  await expect(productOnScreen(page, retailer)).toBeVisible();

  await page.reload();
  await expect(productOnScreen(page, retailer)).toBeVisible();
  const identity = await page.request.get("/api/v1/auth/me");
  expect(identity.status()).toBe(200);
  expect((await identity.json()).retailer.id).toBe(retailer.retailerId);
  await page.screenshot({ path: info.outputPath("signed-in.png") });

  await test.step("Back to offers uses the known list entry and falls back for older detail history", async () => {
    const { offer } = retailer;
    if (!offer) throw new Error("The retailer fixture must include an offer.");
    const offerList = page.getByRole("heading", { name: "Competitor offers", exact: true });
    const offerHeading = { name: `${offer.seller} · Amazon UK`, level: 1, exact: true };
    await productOnScreen(page, retailer).click();
    await expect(offerList).toBeVisible();
    const productHeading = page.getByRole("heading", { name: retailer.productName, level: 1, exact: true });
    await expect(productHeading.locator("..").getByText(retailer.productName, { exact: true })).toHaveCount(1);
    await page.getByRole("button", { name: new RegExp(`^${offer.seller}`) }).click();
    await expect(page.getByRole("heading", offerHeading)).toBeVisible();
    const loadTime = await page.evaluate(() => performance.timeOrigin);
    for (const width of shellWidths) {
      await page.setViewportSize({ width, height: width < 431 ? 568 : 900 });
      const heading = page.getByRole("heading", offerHeading);
      const back = page.getByRole("button", { name: "Back to offers", exact: true });
      await expect(heading).toBeVisible();
      await expect(back).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `Offer detail overflow at ${width}px`).toBe(width);
      if (width <= 430) {
        const titleBox = (await heading.boundingBox())!;
        const backBox = (await back.boundingBox())!;
        expect(backBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
      }
      if (width === 320) await page.screenshot({ path: info.outputPath("offer-heading-mobile.png") });
    }
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(loadTime);
    await page.setViewportSize({ width: 1440, height: 900 });
    const offerUrl = page.url();
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await skip.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    await expect(page).toHaveURL(offerUrl);
    await expect(page.getByRole("heading", offerHeading)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", offerHeading)).toBeVisible();
    await page.getByRole("button", { name: "Back to offers", exact: true }).click();
    await expect(offerList).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", offerHeading)).toBeVisible();
    await page.goBack();
    await expect(offerList).toBeVisible();

    const freshTab = await page.context().newPage();
    try {
      const productsHeading = freshTab.getByRole("heading", { name: "Products", level: 1, exact: true });
      await freshTab.goto(page.url());
      await expect(productsHeading).toBeVisible();
      await expect(productOnScreen(freshTab, retailer)).toBeVisible();
      // This entry predates origin tracking, and the preceding screen is Products.
      await freshTab.evaluate(({ productId, offerId }) => {
        history.pushState({ ...history.state, rivenPage: { name: "detail", productId, offerId } }, "");
      }, { productId: retailer.productId, offerId: offer.id });
      await freshTab.reload();
      await expect(freshTab.getByRole("heading", offerHeading)).toBeVisible();
      await freshTab.getByRole("button", { name: "Back to offers", exact: true }).click();
      await expect(freshTab.getByRole("heading", { name: "Competitor offers", exact: true })).toBeVisible();
      await expect(freshTab.getByRole("heading", { name: retailer.productName, level: 1 })).toBeVisible();
      await freshTab.goBack();
      await expect(productsHeading).toBeVisible();
    } finally {
      await freshTab.close();
    }
  });

  await test.step("a lost sign-out response is reconciled with the server's current session", async () => {
    let serverSignOutStatus: number | undefined;
    await page.route("**/api/v1/auth/sign-out", async (route) => {
      const response = await route.fetch();
      serverSignOutStatus = response.status();
      // The real endpoint completed, but its response never reached the page.
      await route.abort("failed");
    });

    await openSignOut(page);
    const dialog = page.getByRole("alertdialog", { name: "Sign out of Riven?" });
    const [sessionCheck] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/auth/me"),
      dialog.getByRole("button", { name: "Yes, sign out", exact: true }).click(),
    ]);
    expect(serverSignOutStatus).toBe(204);
    expect(sessionCheck.status()).toBe(401);
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel("Email", { exact: true })).toBeFocused();
    expect((await page.request.get("/api/v1/products")).status()).toBe(401);
  });
});

test("AT-002 wrong credentials leave the browser signed out", async ({ page, baseURL, createRetailer }) => {
  const retailer = await createRetailer("Alpha");
  const response = await submitSignIn(page, baseURL!, retailer.email, randomUUID());
  expect(response.status()).toBe(401);
  await expect(page.getByRole("alert")).toHaveText("Email or password is incorrect.");
  expect((await page.request.get("/api/v1/products")).status()).toBe(401);
});

test("AT-003 each retailer sees only their own products", async ({ page, browser, baseURL, createRetailer }) => {
  const alpha = await createRetailer("Alpha");
  const beta = await createRetailer("Beta");
  const betaContext = await browser.newContext({ baseURL, serviceWorkers: "block" });

  try {
    const betaPage = await betaContext.newPage();
    for (const [retailerPage, own, other] of [
      [page, alpha, beta],
      [betaPage, beta, alpha],
    ] as const) {
      const response = await submitSignIn(retailerPage, baseURL!, own.email, own.password);
      expect(response.status()).toBe(200);
      await expect(productOnScreen(retailerPage, own)).toBeVisible();
      await expect(productOnScreen(retailerPage, other)).toHaveCount(0);
      const products = await retailerPage.request.get("/api/v1/products");
      expect(products.status()).toBe(200);
      expect((await products.json()).products.map((product: { id: string }) => product.id))
        .toEqual([own.productId]);
    }
  } finally {
    await betaContext.close();
  }
});

test("AT-004 signed-out and logged-out browsers cannot access products", async ({ page, baseURL, createRetailer }, info) => {
  test.setTimeout(65_000);
  const retailer = await createRetailer("Alpha", { workspaceName: longWorkspaceName, productName: longProductName });
  expect((await page.request.get("/api/v1/products")).status()).toBe(401);
  const response = await submitSignIn(page, baseURL!, retailer.email, retailer.password);
  expect(response.status()).toBe(200);
  await expect(productOnScreen(page, retailer)).toBeVisible();
  expect((await page.request.get("/api/v1/products")).status()).toBe(200);
  const expectedRetailer = { id: retailer.retailerId, name: retailer.workspaceName };
  expect((await response.json()).retailer).toEqual(expectedRetailer);

  await test.step("dialog focus returns to the same trigger across the desktop breakpoint", async () => {
    const signOut = page.getByRole("button", { name: "Account menu", exact: true });
    const dialog = page.getByRole("alertdialog", { name: "Sign out of Riven?" });
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });

    for (const [from, to] of [[1023, 1024], [1024, 1023]]) {
      await page.setViewportSize({ width: from, height: 500 });
      const original = await signOut.elementHandle();
      await signOut.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Sign out", exact: true }).press("Enter");
      await expect(cancel).toBeFocused();
      await page.setViewportSize({ width: to, height: 500 });
      await expect(dialog).toBeVisible();
      await expect(cancel).toBeFocused();
      const panel = (await dialog.boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(to);
      expect(panel.y + panel.height).toBeLessThanOrEqual(500);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(signOut).toBeFocused();
      expect(await signOut.evaluate((button, previous) => button === previous, original)).toBe(true);
      await original.dispose();
    }
    expect((await page.request.get("/api/v1/products")).status()).toBe(200);
  });

  await test.step("one primary Products control is usable at phone, tablet, and desktop widths", async () => {
    const nav = page.getByRole("navigation", { name: "Workspace navigation" });
    const products = nav.getByRole("link", { name: "Products", exact: true });
    const banner = page.getByRole("banner", { name: "Riven workspace" });
    const signOut = nav.getByRole("button", { name: "Account menu", exact: true });
    const workspaceName = page.getByText(retailer.workspaceName, { exact: true });
    // The brand is in the top bar on small screens and at the top of the sidebar on desktop.
    const brand = page.getByText("Riven", { exact: true }).locator("visible=true");
    const logo = page.locator('img[src="/icon.png"]').locator("visible=true");
    await expect(logo).toHaveAttribute("src", "/icon.png");
    const loadTime = await page.evaluate(() => performance.timeOrigin);
    await page.emulateMedia({ reducedMotion: "reduce" });

    for (const width of shellWidths) {
      await page.setViewportSize({ width, height: width < 431 ? 568 : 900 });
      await expect(nav).toHaveCount(1);
      await expect(products, `Products navigation at ${width} CSS pixels`).toHaveCount(1);
      await expect(page.getByRole("button", { name: "Account menu", exact: true })).toHaveCount(1);
      await expect(products.locator("svg")).toBeVisible();
      await expect(products).toHaveAttribute("href", "/app");
      await expect(workspaceName).toHaveCount(0);
      const accountAction = (await signOut.boundingBox())!;
      const brandBox = (await brand.boundingBox())!;
      const logoBox = (await logo.boundingBox())!;
      const productsBox = (await products.boundingBox())!;
      const navBox = (await nav.boundingBox())!;
      expect(logoBox.x + logoBox.width).toBeLessThan(brandBox.x);
      expect(brandBox.x).toBeLessThan(width / 2);
      if (width >= 1024) {
        // Desktop: no top bar; the brand heads the sidebar.
        await expect(banner).toBeHidden();
        expect(logoBox.y + logoBox.height).toBeLessThanOrEqual(productsBox.y);
        expect(logoBox.x).toBeGreaterThanOrEqual(navBox.x);
      } else {
        const headerBox = (await banner.boundingBox())!;
        expect(headerBox.height).toBe(64);
        for (const box of [brandBox, logoBox]) {
          expect(Math.abs(box.y + box.height / 2 - (headerBox.y + headerBox.height / 2))).toBeLessThanOrEqual(1);
        }
      }
      if (width >= 1024) {
        // Desktop: the account menu sits beside the logo at the top of the sidebar.
        expect(accountAction.x).toBeGreaterThan(brandBox.x + brandBox.width);
        expect(accountAction.y + accountAction.height).toBeLessThanOrEqual(productsBox.y);
        expect(accountAction.x + accountAction.width).toBeLessThanOrEqual(navBox.x + navBox.width);
      } else {
        // Small screens: the account menu sits on the right of the navigation bar, level with Products.
        expect(accountAction.x).toBeGreaterThan(productsBox.x + productsBox.width);
        expect(accountAction.x + accountAction.width).toBeGreaterThan(width / 2);
        expect(Math.abs(accountAction.y + accountAction.height / 2 - (productsBox.y + productsBox.height / 2))).toBeLessThanOrEqual(1);
      }
      await expect(products).toHaveAttribute("aria-current", "page");
      await expect(products).toHaveCSS("font-weight", "600");
      await expect(products).toHaveCSS("transition-duration", "0s");
      for (const control of [products, signOut]) {
        const size = await control.boundingBox();
        expect(size?.width).toBeGreaterThanOrEqual(44);
        expect(size?.height).toBeGreaterThanOrEqual(44);
      }

      await page.getByRole("link", { name: "Skip to main content" }).focus();
      for (const control of [products, signOut]) {
        await page.keyboard.press("Tab");
        await expect(control).toBeFocused();
      }

      expect(await page.evaluate(() => document.documentElement.scrollWidth), `Products overflow at ${width}px`).toBe(width);
      if (width >= 1024) {
        const navBox = (await nav.boundingBox())!;
        const productLink = (await products.boundingBox())!;
        const mainBox = (await page.getByRole("main").boundingBox())!;
        const titleRow = page.getByRole("heading", { name: "Products", exact: true, level: 1 }).locator("../..");
        const titleRowBox = (await titleRow.boundingBox())!;
        expect(navBox.width).toBe(224);
        expect(productLink.x).toBeGreaterThan(navBox.x);
        expect(productLink.x + productLink.width).toBeLessThan(navBox.x + navBox.width);
        expect(mainBox.x).toBe(navBox.x + navBox.width);
        const leftGutter = titleRowBox.x - mainBox.x;
        const rightGutter = mainBox.x + mainBox.width - (titleRowBox.x + titleRowBox.width);
        expect(leftGutter).toBeGreaterThanOrEqual(24);
        expect(Math.abs(leftGutter - rightGutter)).toBeLessThanOrEqual(1);
        if (width >= 1440) expect(titleRowBox.width).toBe(1104);
      }
      if ([320, 768, 1440].includes(width)) {
        await page.screenshot({ path: info.outputPath(`workspace-${width}.png`) });
      }
      await page.getByRole("button", { name: "Add product", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Add product", level: 1, exact: true })).toBeVisible();
      const backToProducts = page.getByRole("button", { name: "Back to products", exact: true });
      await expect(backToProducts).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await expect(products).not.toHaveAttribute("aria-current", "page");
      if (width === 320) {
        await backToProducts.click();
        await expect(productOnScreen(page, retailer)).toBeVisible();
        await page.goBack();
        await expect(page.getByRole("heading", { name: "Add product", exact: true, level: 1 })).toBeVisible();
      }
      await products.focus();
      await page.keyboard.press("Enter");
      await expect(productOnScreen(page, retailer)).toBeVisible();
    }
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(loadTime);
    const session = await page.request.get("/api/v1/auth/me");
    expect(session.status()).toBe(200);
    expect((await session.json()).retailer).toEqual(expectedRetailer);
  });

  await test.step("the account menu names the workspace and offers Sign out", async () => {
    const account = page.getByRole("button", { name: "Account menu", exact: true });
    await account.click();
    const menu = page.getByRole("menu");
    await expect(menu.getByText(retailer.workspaceName, { exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Sign out", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(account).toBeFocused();
    await expect(page.getByRole("alertdialog", { name: "Sign out of Riven?" })).toBeHidden();
  });

  let signOutRequests = 0;
  let sessionChecks = 0;
  await page.route("**/api/v1/auth/me", async (route) => {
    sessionChecks++;
    if (sessionChecks === 2) {
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  const releaseTimedOutRequest = Promise.withResolvers<void>();
  const releaseSuccessfulRequest = Promise.withResolvers<void>();
  await page.route("**/api/v1/auth/sign-out", async (route) => {
    const attempt = ++signOutRequests;
    if (attempt === 2) {
      // Hold this attempt in the browser until fetch times out. The server never receives it.
      await releaseTimedOutRequest.promise;
    }
    if (attempt === 3) {
      await releaseSuccessfulRequest.promise;
      await route.continue();
    } else {
      await route.abort("failed");
    }
  });

  const signOutButton = page.getByRole("button", { name: "Account menu", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "Sign out of Riven?" });
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const confirm = dialog.getByRole("button", { name: "Yes, sign out", exact: true });
  try {
    await test.step("Cancel and Escape restore focus without sending a sign-out request", async () => {
      await page.setViewportSize({ width: 390, height: 900 });
      await openSignOut(page);
      await expect(dialog).toHaveAccessibleDescription("Are you sure you want to sign out?");
      await expect(cancel).toBeFocused();
      await cancel.click();
      await expect(dialog).toBeHidden();
      await expect(signOutButton).toBeFocused();

      await page.setViewportSize({ width: 1440, height: 900 });
      for (let tab = 0; tab < 8; tab++) {
        await page.keyboard.press("Tab");
        if (await signOutButton.evaluate((button) => button === document.activeElement)) break;
      }
      await expect(signOutButton).toBeFocused();
      await expect(signOutButton).toHaveCSS("outline-style", "solid");
      await expect(signOutButton).toHaveCSS("outline-width", "2px");
      await page.screenshot({ path: info.outputPath("sign-out-focus.png") });

      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Sign out", exact: true }).press("Enter");
      await expect(cancel).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(confirm).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(cancel).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(confirm).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(signOutButton).toBeFocused();
      expect(signOutRequests).toBe(0);
      expect((await page.request.get("/api/v1/products")).status()).toBe(200);
    });

    await test.step("a failed and a timed-out request both leave the workspace available for retry", async () => {
      await openSignOut(page);
      await expect(cancel).toBeFocused();
      await page.screenshot({ path: info.outputPath("sign-out-confirmation.png") });
      await confirm.click();
      await expect(dialog.getByRole("alert")).toContainText("We couldn't confirm that you were signed out.");
      await expect(confirm).toBeEnabled();
      expect(signOutRequests).toBe(1);
      expect(sessionChecks).toBe(1);
      expect((await page.request.get("/api/v1/products")).status()).toBe(200);

      await confirm.click();
      await expect(dialog.getByRole("status")).toHaveText("Signing out…");
      await expect(dialog.getByRole("alert")).toContainText("The sign-out request timed out.", { timeout: 15_000 });
      releaseTimedOutRequest.resolve();
      await expect(dialog.getByRole("alert")).toContainText("We couldn't verify your session.");
      await expect(confirm).toBeEnabled();
      await dialog.getByRole("button", { name: "Check session again", exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("We couldn't confirm that you were signed out.");
      expect(signOutRequests).toBe(2);
      expect(sessionChecks).toBe(3);
      expect((await page.request.get("/api/v1/products")).status()).toBe(200);
    });

    await test.step("only one retry is sent and the dialog stays open while it is pending", async () => {
      await confirm.click();
      const pending = dialog.getByRole("button", { name: "Signing out…", exact: true });
      await expect(pending).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
      await expect(dialog.getByRole("status")).toHaveText("Signing out…");
      await expect(pending).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect.poll(() => signOutRequests).toBe(3);
      expect((await page.request.get("/api/v1/products")).status()).toBe(200);

      const response = page.waitForResponse((res) =>
        res.request().method() === "POST" && new URL(res.url()).pathname === "/api/v1/auth/sign-out");
      releaseSuccessfulRequest.resolve();
      expect((await response).status()).toBe(204);
    });
  } finally {
    releaseTimedOutRequest.resolve();
    releaseSuccessfulRequest.resolve();
  }

  await expect(dialog).toBeHidden();
  await expect(page.getByLabel("Email", { exact: true })).toBeFocused();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect(signOutRequests).toBe(3);
  expect((await page.request.get("/api/v1/products")).status()).toBe(401);
  await page.reload();
  await expect(page.getByLabel("Email", { exact: true })).not.toBeFocused();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(productOnScreen(page, retailer)).toHaveCount(0);
});
