import {expect, test} from "@playwright/test";

import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

function workspace(link: string): string {
  const url = new URL(link);
  url.searchParams.delete("view");
  return url.href;
}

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
