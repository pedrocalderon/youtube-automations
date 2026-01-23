import { chromium, type Browser, type BrowserContext, type Page, type ElementHandle } from "playwright";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";

export const STATE_FILE = "auth-state.json";

export function getDataDir(): string {
  return process.env.YT_DATA_DIR || join(homedir(), ".youtube-automations");
}

export function log(message: string): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${message}`);
}

export async function setupBrowser(dataDir: string): Promise<{ browser: Browser; context: BrowserContext }> {
  const statePath = join(dataDir, STATE_FILE);

  if (!existsSync(statePath)) {
    throw new Error(
      `No saved session found. Run with --login first to authenticate.\n` +
      `Expected state file at: ${statePath}`
    );
  }

  log(`Loading saved session from: ${statePath}`);

  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"],
  });

  const context = await browser.newContext({
    storageState: statePath,
  });

  return { browser, context };
}

export async function loginFlowWithSave(dataDir: string, successMessage: string): Promise<void> {
  log("Starting login flow...");
  log("A browser window will open. Please log in to YouTube.");

  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
  }

  const browser = await chromium.launch({
    headless: false,
    args: ["--disable-blink-features=AutomationControlled"],
  });

  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto("https://www.youtube.com");

  log("");
  log("=".repeat(50));
  log("Please log in to YouTube in the browser window.");
  log("After logging in successfully, press Enter here to save session.");
  log("=".repeat(50));
  log("");

  // Wait for user to press Enter
  await new Promise<void>((resolve) => {
    process.stdin.once("data", () => resolve());
  });

  // Save the storage state
  const statePath = join(dataDir, STATE_FILE);
  await context.storageState({ path: statePath });
  log(`Session saved to: ${statePath}`);

  await browser.close();
  log(successMessage);
}

export async function navigateToWatchLater(page: Page): Promise<void> {
  log("Navigating to Watch Later playlist...");
  await page.goto("https://www.youtube.com/playlist?list=WL", {
    waitUntil: "networkidle",
  });

  // Check if we're logged in by looking for the avatar or sign-in button
  const signInButton = await page.$('a[href*="accounts.google.com"]');
  if (signInButton) {
    throw new Error(
      "Not logged in to YouTube. Session may have expired.\n" +
      "Run with --login to re-authenticate."
    );
  }

  // Wait for the playlist to load
  await page.waitForSelector("ytd-playlist-video-renderer", { timeout: 30000 });
  log("Watch Later playlist loaded");
}

export async function scrollToLoadAllVideos(page: Page): Promise<void> {
  log("Scrolling to load all videos...");

  let previousCount = 0;
  let currentCount = 0;
  let stableIterations = 0;

  while (stableIterations < 3) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1000);

    currentCount = await page.$$eval(
      "ytd-playlist-video-renderer",
      (els) => els.length
    );

    if (currentCount === previousCount) {
      stableIterations++;
    } else {
      stableIterations = 0;
    }
    previousCount = currentCount;
  }

  // Scroll back to top
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);

  log(`Loaded ${currentCount} videos total`);
}

export async function removeVideoFromPlaylist(
  page: Page,
  video: ElementHandle<SVGElement | HTMLElement>
): Promise<void> {
  const initialCount = await page.$$eval(
    "ytd-playlist-video-renderer",
    (els) => els.length
  );

  // Scroll video into view
  await video.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);

  // Hover over the video to reveal the menu button
  await video.hover();
  await page.waitForTimeout(300);

  // Click the three-dot menu button
  const menuButton = await video.$(
    'button[aria-label="Action menu"], #button.ytd-menu-renderer'
  );
  if (!menuButton) {
    throw new Error("Could not find menu button for video");
  }

  await menuButton.click();
  await page.waitForTimeout(500);

  // Click "Remove from Watch Later" option
  const menuItems = await page.$$("ytd-menu-service-item-renderer");
  let clicked = false;
  for (const item of menuItems) {
    const text = await item.textContent();
    if (text?.toLowerCase().includes("remove from")) {
      await item.click();
      clicked = true;
      break;
    }
  }

  if (!clicked) {
    throw new Error("Could not find 'Remove from Watch Later' option");
  }

  // Wait for the video to be removed from the DOM
  await page.waitForFunction(
    (expectedCount) => {
      const currentVideos = document.querySelectorAll("ytd-playlist-video-renderer");
      return currentVideos.length < expectedCount;
    },
    initialCount,
    { timeout: 5000 }
  );
}
