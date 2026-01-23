import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { homedir } from "os";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

interface Config {
  threshold: number;
  dryRun: boolean;
  login: boolean;
  dataDir: string;
}

interface VideoInfo {
  title: string;
  watchPercentage: number;
}

const STATE_FILE = "auth-state.json";

function parseArgs(): Config {
  const args = process.argv.slice(2);
  let threshold: number | null = null;
  let dryRun = false;
  let login = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--threshold" || arg === "-t") {
      const value = args[++i];
      if (!value || isNaN(parseInt(value))) {
        console.error("Error: --threshold requires a numeric value");
        process.exit(1);
      }
      threshold = parseInt(value);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--login") {
      login = true;
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
  }

  if (!login && threshold === null) {
    console.error("Error: --threshold is required (unless using --login)");
    printUsage();
    process.exit(1);
  }

  if (threshold !== null && (threshold < 0 || threshold > 100)) {
    console.error("Error: --threshold must be between 0 and 100");
    process.exit(1);
  }

  const dataDir = process.env.YT_DATA_DIR || join(homedir(), ".youtube-automations");

  return { threshold: threshold ?? 0, dryRun, login, dataDir };
}

function printUsage(): void {
  console.log(`
Usage: bun run src/remove-watched.ts --threshold <percent> [--dry-run]
       bun run src/remove-watched.ts --login

Arguments:
  --threshold, -t <percent>  Minimum watch percentage for removal (0-100)
  --dry-run                  Show what would be removed without removing
  --login                    Open browser to log in to YouTube (run this first)
  --help, -h                 Show this help message

Environment variables:
  YT_DATA_DIR                Directory for storing auth state (default: ~/.youtube-automations)

Examples:
  # Remove videos with 80% or more watched
  bun run src/remove-watched.ts --threshold 80

  # Dry-run: list videos with 50%+ watched
  bun run src/remove-watched.ts -t 50 --dry-run

First time setup:
  1. Run with --login to authenticate with YouTube
  2. Log in to your Google account in the browser window
  3. Close the browser when done
  4. Run with --threshold to remove watched videos
`);
}

function log(message: string): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${message}`);
}

async function loginFlowWithSave(config: Config): Promise<void> {
  log("Starting login flow...");
  log("A browser window will open. Please log in to YouTube.");

  if (!existsSync(config.dataDir)) {
    mkdirSync(config.dataDir, { recursive: true });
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
  const statePath = join(config.dataDir, STATE_FILE);
  await context.storageState({ path: statePath });
  log(`Session saved to: ${statePath}`);

  await browser.close();
  log("Login complete! You can now run the script with --threshold to remove watched videos.");
}

async function setupBrowser(config: Config): Promise<{ browser: Browser; context: BrowserContext }> {
  const statePath = join(config.dataDir, STATE_FILE);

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

async function navigateToWatchLater(page: Page): Promise<void> {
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

async function scrollToLoadAllVideos(page: Page): Promise<void> {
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

async function getVideoListWithProgress(page: Page): Promise<VideoInfo[]> {
  const videos = await page.$$eval("ytd-playlist-video-renderer", (elements) =>
    elements.map((el) => {
      const title = el.querySelector("#video-title")?.textContent?.trim() || "Unknown title";

      // Check for progress overlay
      const progressOverlay = el.querySelector("ytd-thumbnail-overlay-resume-playback-renderer");
      let watchPercentage = 0;

      if (progressOverlay) {
        const progressBar = progressOverlay.querySelector("div.style-scope");
        const style = progressBar?.getAttribute("style") || "";
        const match = style.match(/width:\s*(\d+(?:\.\d+)?)%/);
        watchPercentage = match ? parseFloat(match[1]) : 0;
      }

      return { title, watchPercentage };
    })
  );
  return videos;
}

async function removeVideoByTitle(page: Page, targetTitle: string): Promise<boolean> {
  // Re-fetch all video elements (indices change after each removal)
  const videos = await page.$$("ytd-playlist-video-renderer");

  for (const video of videos) {
    const title = await video.$eval(
      "#video-title",
      (el) => el.textContent?.trim() || "Unknown title"
    );

    if (title === targetTitle) {
      const initialCount = videos.length;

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
        throw new Error(`Could not find menu button for video: ${title}`);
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
        throw new Error(`Could not find 'Remove from Watch Later' option`);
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

      return true;
    }
  }

  return false;
}

async function removeWatchedVideos(config: Config): Promise<void> {
  log("=".repeat(50));
  log("YouTube Watch Later - Remove Watched Videos");
  log("=".repeat(50));
  log(`Threshold: ${config.threshold}% watched`);
  log(`Dry run: ${config.dryRun}`);
  log("=".repeat(50));

  const { browser, context } = await setupBrowser(config);

  try {
    const page = await context.newPage();

    await navigateToWatchLater(page);
    await scrollToLoadAllVideos(page);

    const videoList = await getVideoListWithProgress(page);
    log(`Total videos in Watch Later: ${videoList.length}`);

    // Filter videos that meet the threshold
    const videosToRemove = videoList.filter(v => v.watchPercentage >= config.threshold);

    if (videosToRemove.length === 0) {
      log(`No videos found with ${config.threshold}%+ watched.`);
      return;
    }

    log(`\nVideos to remove: ${videosToRemove.length}`);
    log("\n--- Videos that will be removed ---");
    for (const video of videosToRemove) {
      log(`  [${video.watchPercentage.toFixed(0)}%] ${video.title}`);
    }
    log("-----------------------------------\n");

    if (config.dryRun) {
      log("Dry run mode - no videos were removed");
      return;
    }

    log("Starting removal process...");

    let removedCount = 0;
    for (const targetVideo of videosToRemove) {
      try {
        const removed = await removeVideoByTitle(page, targetVideo.title);
        if (removed) {
          removedCount++;
          log(`Removed (${removedCount}/${videosToRemove.length}): [${targetVideo.watchPercentage.toFixed(0)}%] ${targetVideo.title}`);
        } else {
          log(`Warning: Could not find video to remove: ${targetVideo.title}`);
        }

        // Wait between removals
        await page.waitForTimeout(1500);
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        log(`Error removing video "${targetVideo.title}": ${errorMessage}`);
        // Continue with next video instead of failing completely
      }
    }

    log("=".repeat(50));
    log(`Successfully removed ${removedCount} videos`);
    log(`${videoList.length - removedCount} videos remaining in Watch Later`);
    log("=".repeat(50));
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const config = parseArgs();

  try {
    if (config.login) {
      await loginFlowWithSave(config);
    } else {
      await removeWatchedVideos(config);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log(`Fatal error: ${errorMessage}`);
    process.exit(1);
  }
}

main();
