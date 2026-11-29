// REGRESSION: opening a long take crashed the browser tab on a phone.
// Original bug: opening any take read the whole recording into memory, made a second
// full copy of it, and decoded all of its audio to look for pauses. A 6:44 take on an
// iPhone went past the browser's memory limit and the tab was killed ("Can't open this
// page"), so the take could not be played, edited or saved.
// A real out-of-memory kill cannot be staged in a test browser, so these tests pin down
// the behaviour that prevents it: big takes are never decoded unasked, an unfinished
// analysis is not retried, and the recording can always be saved without the editor.
import { test, expect } from "@playwright/test";
import { seedFirstRun, openPhoneApp, seedTake, openTakeEditor } from "./helpers.js";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

// Counts every time the page decodes audio or reads a whole blob into memory.
async function watchMemoryUse(page) {
  await page.addInitScript(() => {
    window.__decodes = 0; window.__bigReads = 0;
    const AC = window.AudioContext || window.webkitAudioContext;
    const dec = AC.prototype.decodeAudioData;
    AC.prototype.decodeAudioData = function (...a) { window.__decodes++; return dec.apply(this, a); };
    const ab = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function (...a) { if (this.size > 20000) window.__bigReads++; return ab.apply(this, a); };
  });
}
const counts = (app) => app.evaluate(() => ({ decodes: window.__decodes, bigReads: window.__bigReads }));

test("a take over the memory limit opens without being decoded, and still plays", async ({ page }) => {
  await watchMemoryUse(page);
  // Limit set tiny so the 3 second test take counts as "too big for this device".
  await seedFirstRun(page, { "pd.analysisLimitMB": "0.001" });
  let app = await openPhoneApp(page);
  await seedTake(app);
  await page.reload();
  app = page.mainFrame();
  await openTakeEditor(app);

  expect(await counts(app), "nothing read the recording into memory").toEqual({ decodes: 0, bigReads: 0 });
  await app.getByTestId("ct-tab-Clean").click();
  const note = app.getByTestId("ct-analysis-note");
  await expect(note).toBeVisible();
  await expect(note).toHaveAttribute("data-reason", "large");
  await expect(note).toContainText("Pause cleanup is off for this take");

  // The take plays, and the tools that do not need pause data work.
  const video = app.getByTestId("ct-preview").locator("video");
  await expect.poll(() => video.evaluate((v) => v.readyState), { message: "preview loads" }).toBeGreaterThanOrEqual(2);
  await app.getByTestId("ct-panel").getByText("Social pace", { exact: true }).click();
  await expect(app.getByText("Playing at 1.25x")).toBeVisible();
  await expect(app.getByTestId("ct-save-status")).toHaveAttribute("data-state", "saved");
  expect((await counts(app)).decodes, "editing did not trigger a decode either").toBe(0);

  // Coming back later does not quietly try again.
  await page.reload();
  app = page.mainFrame();
  await openTakeEditor(app);
  expect((await counts(app)).decodes).toBe(0);
});

test("the user can still ask for pause finding on a skipped take", async ({ page }) => {
  await seedFirstRun(page, { "pd.analysisLimitMB": "0.001" });
  let app = await openPhoneApp(page);
  await seedTake(app);
  await page.reload();
  app = page.mainFrame();
  await openTakeEditor(app);
  await app.getByTestId("ct-tab-Clean").click();
  await app.getByTestId("ct-analysis-run").click();
  await expect(app.getByTestId("ct-analysis-note"), "note goes once pauses are found").toHaveCount(0);
  await expect(app.getByText(/1 pause suggested/)).toBeVisible();
  expect(await app.evaluate(() => localStorage.getItem("pd.analysing")), "no leftover in-progress marker").toBeNull();
});

test("if pause finding never finished last time, it is not retried on open", async ({ page }) => {
  await watchMemoryUse(page);
  await seedFirstRun(page);
  let app = await openPhoneApp(page);
  await seedTake(app);
  // What a killed tab leaves behind: the marker for an analysis that never finished.
  await app.evaluate(async () => { localStorage.setItem("pd.analysing", String((await PDsvc.takes())[0].id)); });
  await page.reload();
  app = page.mainFrame();
  await openTakeEditor(app);
  expect((await counts(app)).decodes, "no second attempt").toBe(0);
  await app.getByTestId("ct-tab-Clean").click();
  await expect(app.getByTestId("ct-analysis-note")).toHaveAttribute("data-reason", "crashed");

  // And it stays off on every later visit, not only the next one.
  await page.reload();
  app = page.mainFrame();
  await openTakeEditor(app);
  expect((await counts(app)).decodes).toBe(0);
  await app.getByTestId("ct-tab-Clean").click();
  await expect(app.getByTestId("ct-analysis-note")).toHaveAttribute("data-reason", "crashed");
});

test("a normal short take is still analysed on open, reading the file once with no extra copy", async ({ page }) => {
  await watchMemoryUse(page);
  await page.addInitScript(() => { window.__slices = 0; const sl = ArrayBuffer.prototype.slice; ArrayBuffer.prototype.slice = function (...a) { if (this.byteLength > 20000) window.__slices++; return sl.apply(this, a); }; });
  await seedFirstRun(page);
  let app = await openPhoneApp(page);
  await seedTake(app);
  await page.reload();
  app = page.mainFrame();
  await openTakeEditor(app);
  await expect(app.getByText(/1 pause suggested/)).toBeVisible();
  expect(await counts(app)).toEqual({ decodes: 1, bigReads: 1 });
  expect(await app.evaluate(() => window.__slices), "no second in-memory copy of the recording").toBe(0);
  await app.getByTestId("ct-tab-Clean").click();
  await expect(app.getByTestId("ct-analysis-note")).toHaveCount(0);
});

test.describe("on an iPhone", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1" });
  test("a recording can be saved from the library through the share sheet, without opening the editor", async ({ page }) => {
  await watchMemoryUse(page);
  // Stand-in for the phone's share sheet: record what the app hands over.
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = async (d) => { const f = d.files[0]; window.__shared = { name: f.name, size: f.size, type: f.type }; };
  });
  await seedFirstRun(page);
  let app = await openPhoneApp(page);
  await seedTake(app, "Video 5");
  await page.reload();
  app = page.mainFrame();
  const size = await app.evaluate(async () => (await PDsvc.takes())[0].size);
  await app.getByRole("button", { name: "Takes", exact: true }).click();
  const save = app.getByTestId("take-save");
  await expect(save).toHaveAccessibleName(/Save Video 5/);
  const b = await save.boundingBox();
  expect(Math.round(Math.min(b.width, b.height)), "save button is big enough to tap").toBeGreaterThanOrEqual(44);

  await save.click();
  await expect.poll(() => app.evaluate(() => window.__shared || null)).not.toBeNull();
  const shared = await app.evaluate(() => window.__shared);
  expect(shared.size, "the share sheet gets the whole original recording").toBe(size);
  expect(shared.name).toMatch(/^video-5\.(webm|mp4)$/);
  await expect(app.getByTestId("ct-tabs"), "the editor was not opened").toHaveCount(0);
  expect(await counts(app), "saving did not read the recording into memory").toEqual({ decodes: 0, bigReads: 0 });
});
});

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
  test("a recording downloads from the library without opening the editor", async ({ page }) => {
    await seedFirstRun(page);
    let app = await openPhoneApp(page);
    await seedTake(app, "Video 5");
    await page.reload();
    app = page.mainFrame();
    const size = await app.evaluate(async () => (await PDsvc.takes())[0].size);
    await app.getByRole("button", { name: "Takes", exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), app.getByTestId("take-save").click()]);
    const { statSync } = await import("node:fs");
    expect(statSync(await download.path()).size, "the downloaded file is the whole original recording").toBe(size);
    expect(download.suggestedFilename()).toMatch(/^video-5\.(webm|mp4)$/);
    await expect(app.getByTestId("ct-tabs"), "the editor was not opened").toHaveCount(0);
  });
});

test.describe("limits by device", () => {
  const fakeTake = (mb) => ({ id: "t1", blob: { size: mb * 1048576 } });

  test("phone: a 500 MB take is skipped, a 60 MB take is analysed", async ({ browser }) => {
    const ctx = await browser.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1", viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto("/m/index.html");
    await page.waitForFunction(() => typeof ctAnalysisPlan === "function");
    expect(await page.evaluate((t) => ctAnalysisPlan(t), fakeTake(500))).toMatchObject({ run: false, reason: "large" });
    expect(await page.evaluate((t) => ctAnalysisPlan(t), fakeTake(60))).toMatchObject({ run: true });
    expect(await page.evaluate((t) => ctAnalysisPlan(t, true), fakeTake(500)), "asking for it overrides the limit").toMatchObject({ run: true });
    await ctx.close();
  });

  test("computer: a 500 MB take is analysed, a 1.5 GB take is skipped", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto("/m/index.html");
    await page.waitForFunction(() => typeof ctAnalysisPlan === "function");
    expect(await page.evaluate((t) => ctAnalysisPlan(t), fakeTake(500))).toMatchObject({ run: true });
    expect(await page.evaluate((t) => ctAnalysisPlan(t), fakeTake(1500))).toMatchObject({ run: false, reason: "large" });
    await ctx.close();
  });
});
