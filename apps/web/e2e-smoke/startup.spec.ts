import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "股票模拟游戏 · 启动选择" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "本地", exact: true })).toBeChecked();
  await expect(page.locator(".app-root")).toHaveCount(0);
});

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map(error => error.message), "页面出现未捕获异常").toEqual([]);
});

async function startLocal(page: Page) {
  expect(await page.evaluate("crossOriginIsolated && typeof SharedArrayBuffer === 'function'")).toBe(true);
  await page.getByRole("button", { name: "启动游戏" }).click();
  const game = page.locator(".app-root");
  await expect(game).toHaveAttribute("data-engine-ready", "true");
  await expect(page.locator(".app-error")).toHaveCount(0);
  return game;
}

test("桌面从首页启动本地游戏，推进行情、暂停并查看交易面板", async ({ page }) => {
  const game = await startLocal(page);
  const controls = game.locator(".controls");
  const resume = controls.getByRole("button", { name: "继续", exact: true });
  await expect(game).toHaveAttribute("data-game-tick", /^[1-9]\d*$/);
  await controls.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(resume).toBeEnabled();
  await game.getByRole("navigation", { name: "桌面主导航" }).getByRole("button", { name: "交易", exact: true }).click();
  await expect(game.locator('.trade-ticket[data-side="Buy"]').getByLabel("数量（手）")).toBeVisible();
});

test.describe("手机触屏", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("从行情进入个股并返回列表", async ({ page }) => {
    const game = await startLocal(page);
    const first = game.locator(".mobile-market-row").first();
    await first.tap();
    const detail = game.locator(".mobile-detail-page");
    await expect(detail.getByLabel("五档盘口，数量单位为手")).toBeVisible();
    await detail.getByRole("button", { name: "返回股票列表" }).tap();
    await expect(first).toBeVisible();
    expect(await game.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  });
});

test("远程地址非法时留在启动选择，允许改选本地", async ({ page }) => {
  await page.getByRole("radio", { name: "远程 Server" }).check();
  await page.getByRole("textbox", { name: "Server HTTP(S) 地址" }).fill("not-a-url");
  await page.getByRole("button", { name: "启动游戏" }).click();
  await expect(page.getByRole("alert")).toContainText("Server 地址必须是完整 HTTP(S) 基地址");
  await expect(page.locator(".app-root")).toHaveCount(0);
  await page.getByRole("radio", { name: "本地", exact: true }).check();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await startLocal(page);
});
