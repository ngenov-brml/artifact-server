import {expect, test} from "@playwright/test";

import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

function workspace(link: string): string {
  const url = new URL(link);
  url.searchParams.delete("view");
  return url.href;
}

function transferredFrameAssets() {
  return performance.getEntriesByType("resource")
    .filter((entry) => entry instanceof PerformanceResourceTiming && entry.transferSize > 0
      && /\/assets\/review-frame-[^/]+\.(?:js|css)$/u.test(entry.name))
    .map((entry) => entry.name.endsWith(".js") ? "script" : "stylesheet");
}

test("PRV-001-B MDV-004-B: a native image skips the viewer and the first document transfers each frame asset once", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const guide = await publishFiles(fixture, [
      htmlFile("index.html", "Inlet"),
      {
        bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>'),
        mediaType: "image/svg+xml", path: "map.svg",
      },
    ]);
    const image = new URL(workspace(guide.links.review));
    image.searchParams.set("path", "map.svg");
    await page.goto(image.href);
    await expect(page.getByRole("img", {name: /map.svg/u})).toBeVisible();
    await expect(page.locator(".as-artifact-frame")).toHaveCount(0);
    expect(await page.evaluate(transferredFrameAssets)).toEqual([]);
    await page.getByRole("tab", {name: "Files"}).click();
    await page.getByRole("list", {name: "Version files"}).getByRole("button", {name: /index.html/u}).click();
    const viewer = page.frameLocator(".as-artifact-frame");
    await expect(viewer.frameLocator("iframe").getByRole("heading")).toHaveText("Inlet");
    // A cache hit in the child may still emit a Playwright request event.
    // Count network transfers from the two documents instead.
    const parent = await page.evaluate(transferredFrameAssets);
    const child = await viewer.locator("body").evaluate(transferredFrameAssets);
    expect([...parent, ...child].toSorted()).toEqual(["script", "stylesheet"]);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B CMT-016-B: Focus loads pins but waits for the discussion before reading sends or presence", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    await localLogin(fixture);
    const guide = await publishFiles(fixture, [htmlFile("index.html", "Inlet")]);
    await createThreadOverApi(fixture, {
      artifactId: guide.artifact.id, versionId: guide.version.id, body: "Check the tide",
      idempotencyKey: "focus-only-discussion",
    });
    const extra: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/v1/agents") extra.push("agents");
      if (url.searchParams.get("dispatched") === "only") extra.push("sent");
    });
    await page.goto(guide.links.review);
    const heading = page.frameLocator(".as-artifact-frame").frameLocator("iframe").getByRole("heading");
    await expect(heading).toHaveText("Inlet");
    await page.getByRole("button", {name: "Show viewer controls"}).click();
    const comments = page.getByRole("button", {name: "Comments 1 open"});
    await expect(comments).toHaveAttribute("aria-expanded", "false");
    expect(extra).toEqual([]);
    await comments.click();
    await expect(page.getByRole("article").filter({hasText: "Check the tide"})).toBeVisible();
    await expect.poll(() => extra.toSorted()).toEqual(["agents", "sent"]);
    await page.getByRole("button", {name: "Close comments"}).click();
    await expect(comments).toHaveAttribute("aria-expanded", "false");
    await expect(heading).toHaveText("Inlet");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-016-B CMT-015-B: a signed-in link reads its target during startup and history can fail independently", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const projects = Promise.withResolvers<void>();
  try {
    await localLogin(fixture);
    const guide = await publishFiles(fixture, [htmlFile("index.html", "Survey")]);
    const target = `/api/v1/artifacts/${guide.artifact.id}`;
    const requests: string[] = [];
    page.on("request", (request) => requests.push(new URL(request.url()).pathname));
    await page.route("**/api/v1/projects", async (route) => {
      await projects.promise;
      await route.continue();
    });
    const details = page.waitForResponse((response) => new URL(response.url()).pathname === target);
    await page.goto(workspace(guide.links.review));
    expect((await details).status()).toBe(200);
    await expect(page.getByRole("heading", {name: "Opening Review"})).toBeVisible();
    expect(requests.some((path) => path.endsWith("/file"))).toBe(false);
    projects.resolve();
    const content = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const heading = content.getByRole("heading", {name: "Survey"});
    await expect(heading).toBeVisible();
    expect(requests.filter((path) => path === target)).toHaveLength(1);
    expect(requests.filter((path) => path === target + "/versions")).toHaveLength(0);
    expect(requests.filter((path) => path.endsWith("/preview-leases"))).toHaveLength(0);

    await page.route("**/versions?*", (route) => route.fulfill({status: 503}), {times: 1});
    await page.getByRole("tab", {name: "History"}).click();
    await expect(page.getByText("History unavailable")).toBeVisible();
    await expect(heading).toBeVisible();
    await page.getByRole("button", {name: "Retry history"}).click();
    await expect(page.getByRole("button", {name: /^Version 1/u})).toBeVisible();
    await page.getByRole("tab", {name: "Comments"}).click();
    await page.getByRole("tab", {name: "History"}).click();
    await expect(page.getByRole("button", {name: /^Version 1/u})).toBeVisible();
    expect(requests.filter((path) => path === target + "/versions")).toHaveLength(2);
    expect(requests.filter((path) => path.endsWith("/file"))).toHaveLength(1);
  } finally {
    projects.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("CMT-016-F: late unauthorized startup reads cannot expire a new local session", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const release = Promise.withResolvers<void>();
  try {
    const guide = await publishFiles(fixture, [htmlFile("index.html", "After sign-in")]);
    const target = `**/api/v1/artifacts/${guide.artifact.id}?*`;
    let sessions = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/session") sessions += 1;
    });
    await page.route(target, async (route) => {
      await release.promise;
      await route.fulfill({status: 401});
    }, {times: 1});
    await page.goto(workspace(guide.links.review));
    const heading = page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("heading", {name: "After sign-in"});
    await expect(heading).toBeVisible();
    const expired = page.waitForResponse((response) => response.url().includes(guide.artifact.id) && response.status() === 401);
    release.resolve();
    await (await expired).finished();
    await page.getByRole("tab", {name: "History"}).click();
    await expect(page.getByRole("button", {name: /^Version 1/u})).toBeVisible();
    await expect(heading).toBeVisible();
    expect(sessions).toBe(2);
  } finally {
    release.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("CMT-016-B MDV-003-B DRF-001-B: switches reuse one viewer, with separate sandboxes, drafts and leases", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const release = Promise.withResolvers<void>();
  const releaseOther = Promise.withResolvers<void>();
  try {
    await localLogin(fixture);
    const early = await publishFiles(fixture, [htmlFile("index.html", "Early")]);
    const latest = await publishFiles(fixture, [
      htmlFile("index.html", "Current"),
      {
        bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>'),
        mediaType: "image/svg+xml", path: "map.svg",
      },
      {bytes: new TextEncoder().encode("# Survey notes"), mediaType: "text/markdown", path: "notes.md"},
    ], {previous: early});
    const other = await publishFiles(fixture, [
      {bytes: new TextEncoder().encode("# Another survey"), mediaType: "text/markdown", path: "notes.md"},
    ], {entry: "notes.md", name: "Other"});
    const requests: string[] = [];
    page.on("request", (request) => requests.push(new URL(request.url()).pathname));
    // Interception disables Chromium's network cache. Repeated reads here
    // would therefore reach the real file handler and object store.
    await page.route(`**/versions/${early.version.id}?*`, async (route) => {
      await release.promise;
      await route.continue();
    });
    await page.route(`**/artifacts/${other.artifact.id}?*`, async (route) => {
      await releaseOther.promise;
      await route.continue();
    });
    await page.goto(workspace(latest.links.review));
    const viewer = page.frameLocator(".as-artifact-frame");
    const document = viewer.frameLocator("iframe");
    const heading = document.getByRole("heading");
    await expect(heading).toHaveText("Current");
    await heading.evaluate((node) => { node.setAttribute("data-original", "true"); });
    await heading.click();
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    await field.fill("Current version draft");
    await field.press("Escape");

    await page.getByRole("tab", {name: "Files"}).click();
    const files = page.getByRole("list", {name: "Version files"});
    await files.getByRole("button", {name: /notes.md/u}).click();
    await expect(heading).toHaveText("Survey notes");
    await files.getByRole("button", {name: /map.svg/u}).click();
    await expect(page.getByRole("img", {name: /map.svg/u})).toBeVisible();
    await expect(viewer.locator("iframe")).toHaveCount(0);
    await files.getByRole("button", {name: /index.html/u}).click();
    await expect(heading).toHaveText("Current");
    await expect(heading).not.toHaveAttribute("data-original");
    expect(requests.filter((path) => path.endsWith("/preview-leases"))).toHaveLength(1);
    expect(requests.filter((path) => path.endsWith("/file"))).toHaveLength(2);

    await page.getByRole("tab", {name: "History"}).click();
    const earlyFile = page.waitForResponse(`**/versions/${early.version.id}/file?*`);
    await page.getByRole("button", {name: /^Version 1/u}).click();
    expect((await earlyFile).status()).toBe(200);
    await expect(viewer.locator("iframe")).toHaveCount(0);
    await expect(page.locator(".as-artifact-frame")).toBeHidden();
    release.resolve();
    await expect(heading).toHaveText("Early");
    await heading.click();
    await expect(field).toHaveValue("");
    await field.press("Escape");
    await page.getByRole("tab", {name: "History"}).click();
    await page.getByRole("button", {name: /^Version 2/u}).click();
    await expect(heading).toHaveText("Current");
    await heading.click();
    await expect(field).toHaveValue("Current version draft");
    await field.press("Escape");

    const otherFile = page.waitForResponse(`**/versions/${other.version.id}/file?*`);
    await page.getByRole("button", {name: /^Other ·/u}).click();
    expect((await otherFile).status()).toBe(200);
    await expect(viewer.locator("iframe")).toHaveCount(0);
    releaseOther.resolve();
    await expect(heading).toHaveText("Another survey");
    expect(new URL(page.url()).searchParams.get("version")).toBe(other.version.id);
    await expect(field).toHaveCount(0);
    expect(requests.filter((path) => path === "/review-frame")).toHaveLength(1);
    expect(requests.filter((path) => path.endsWith("/preview-leases"))).toHaveLength(1);
    expect(requests.filter((path) => path.endsWith("/file"))).toHaveLength(4);
  } finally {
    release.resolve();
    releaseOther.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("VIS-002-F PRV-001-B MDV-001-F: a file cannot outrun a denied target, and selection skips media and oversized Markdown", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const deny = Promise.withResolvers<void>();
  try {
    await localLogin(fixture);
    const first = await publishFiles(fixture, [htmlFile("index.html", "Initial")]);
    const other = await publishFiles(fixture, [htmlFile("index.html", "Never render this")], {name: "Unavailable"});
    await publishFiles(fixture, [{
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>'),
      mediaType: "image/svg+xml", path: "photo.html",
    }], {entry: "photo.html", name: "Photo"});
    await publishFiles(fixture, [{
      bytes: new Uint8Array(1_048_577), mediaType: "text/markdown", path: "large.md",
    }], {entry: "large.md", name: "Large"});
    const files: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/file")) files.push(url.pathname);
    });
    await page.route(`**/artifacts/${other.artifact.id}?*`, async (route) => {
      await deny.promise;
      await route.fulfill({status: 404, json: {error: {code: "ARTIFACT_NOT_FOUND", message: "Unavailable"}}});
    });
    await page.goto(workspace(first.links.review));
    const viewer = page.frameLocator(".as-artifact-frame");
    await expect(viewer.frameLocator("iframe").getByRole("heading")).toHaveText("Initial");
    const file = page.waitForResponse(`**/versions/${other.version.id}/file?*`);
    await page.getByRole("button", {name: /^Unavailable ·/u}).click();
    expect((await file).status()).toBe(200);
    await expect(viewer.locator("iframe")).toHaveCount(0);
    deny.resolve();
    await expect(page.getByText("Review target unavailable")).toBeVisible();
    await expect(page.locator(".as-artifact-frame")).toHaveCount(0);
    await page.getByRole("button", {name: /^Photo ·/u}).click();
    await expect(page.getByRole("img", {name: /photo.html/u})).toBeVisible();
    await page.getByRole("button", {name: /^Large ·/u}).click();
    await expect(page.getByText(/Markdown preview supports files up to 1 MiB/u)).toBeVisible();
    expect(files).toHaveLength(2);
  } finally {
    deny.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("MDV-003-F CMT-003-F: expired leases renew and queued messages from a previous file are ignored", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    await localLogin(fixture);
    const guide = await publishFiles(fixture, [
      htmlFile("index.html", "First page"), htmlFile("second.html", "Next page"),
    ]);
    let leases = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith("/preview-leases")) leases += 1;
    });
    await page.goto(workspace(guide.links.review));
    const viewer = page.frameLocator(".as-artifact-frame");
    const heading = viewer.frameLocator("iframe").getByRole("heading");
    await expect(heading).toHaveText("First page");
    await page.evaluate(() => {
      window.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (event.origin === location.origin && event.data === "replay-complete") {
          document.body.dataset["replayComplete"] = "true";
        }
      });
      window.addEventListener("message", (event: MessageEvent<{type?: string}>) => {
        if (event.origin !== location.origin || event.data?.type !== "as-review-selection") return;
        document.body.dataset["priorSelection"] ??= JSON.stringify(event.data);
      });
    });
    await heading.click();
    await page.getByRole("textbox", {name: "Comment on selection"}).press("Escape");
    const previous = await page.locator("body").getAttribute("data-prior-selection");
    if (previous === null) throw new Error("The first document did not emit a selection.");
    await page.clock.setFixedTime(new Date(Date.now() + 20 * 60_000));
    await page.getByRole("tab", {name: "Files"}).click();
    await page.getByRole("list", {name: "Version files"}).getByRole("button", {name: /second.html/u}).click();
    await expect(heading).toHaveText("Next page");
    expect(leases).toBe(2);
    // Replay the real event from the same trusted WindowProxy. Origin and
    // source checks alone would accept it after a document switch.
    await viewer.locator("body").evaluate((_body, selection) => {
      window.parent.postMessage(JSON.parse(selection), location.origin);
      window.parent.postMessage("replay-complete", location.origin);
    }, previous);
    await expect(page.locator("body")).toHaveAttribute("data-replay-complete", "true");
    await expect(page.getByRole("tab", {name: "Files"})).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("textbox", {name: "Comment on selection"})).toHaveCount(0);
    await heading.click();
    await expect(page.getByRole("textbox", {name: "Comment on selection"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});
