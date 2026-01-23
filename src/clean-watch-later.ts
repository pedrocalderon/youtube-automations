import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { homedir } from "os";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

interface Config {
  keep: number;
  dryRun: boolean;
  login: boolean;
  dataDir: string;
}

interface VideoInfo {
  index: number;
  title: string;
}

const STATE_FILE = "auth-state.json";

function parseArgs(): Config {
  const args = process.argv.slice(2);
  let keep: number | null = null;
  let dryRun = false;
  let login = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--keep" || arg === "-k") {
      const value = args[++i];
      if (!value || isNaN(parseInt(value))) {
        console.error("Error: --keep requires a numeric value");
        process.exit(1);
      }
      keep = parseInt(value);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--login") {
      login = true;
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
  }

  if (!login && keep === null) {
    console.error("Error: --keep is required (unless using --login)");
    printUsage();
    process.exit(1);
  }

  if (keep !== null && keep < 0) {
    console.error("Error: --keep must be a positive number");
    process.exit(1);
  }

  const dataDir = process.env.YT_DATA_DIR || join(homedir(), ".youtube-automations");

  return { keep: keep ?? 0, dryRun, login, dataDir };
}

function printUsage(): void {
  console.log(`
Usage: bun run src/clean-watch-later.ts --keep <number> [--dry-run]
       bun run src/clean-watch-later.ts --login

Arguments:
  --keep, -k <number>  Number of videos to keep (required for cleanup)
  --dry-run            Show what would be removed without removing
  --login              Open browser to log in to YouTube (run this first)
  --help, -h           Show this help message

Environment variables:
  YT_DATA_DIR          Directory for storing auth state (default: ~/.youtube-automations)

First time setup:
  1. Run with --login to authenticate with YouTube
  2. Log in to your Google account in the browser window
  3. Close the browser when done
  4. Run with --keep to clean your Watch Later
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
  log("Login complete! You can now run the script with --keep to clean your Watch Later.");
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

async function getVideoCount(page: Page): Promise<number> {
  // Scroll to load all videos first
  await scrollToLoadAllVideos(page);

  const videos = await page.$$("ytd-playlist-video-renderer");
  return videos.length;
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

async function getVideoList(page: Page): Promise<VideoInfo[]> {
  const videos = await page.$$eval("ytd-playlist-video-renderer", (elements) =>
    elements.map((el, index) => ({
      index: index + 1,
      title:
        el.querySelector("#video-title")?.textContent?.trim() ||
        "Unknown title",
    }))
  );
  return videos;
}

async function removeVideo(page: Page, videoIndex: number): Promise<string> {
  // Get all video elements
  const videos = await page.$$("ytd-playlist-video-renderer");

  if (videoIndex < 0 || videoIndex >= videos.length) {
    throw new Error(`Invalid video index: ${videoIndex}`);
  }

  const video = videos[videoIndex];
  const initialCount = videos.length;

  // Get video title before removal
  const title = await video.$eval(
    "#video-title",
    (el) => el.textContent?.trim() || "Unknown title"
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

  return title;
}

async function cleanWatchLater(config: Config): Promise<void> {
  log("=".repeat(50));
  log("YouTube Watch Later Cleaner");
  log("=".repeat(50));
  log(`Keep: ${config.keep} videos`);
  log(`Dry run: ${config.dryRun}`);
  log("=".repeat(50));

  const { browser, context } = await setupBrowser(config);

  try {
    const page = await context.newPage();

    await navigateToWatchLater(page);

    const totalVideos = await getVideoCount(page);
    log(`Total videos in Watch Later: ${totalVideos}`);

    if (totalVideos <= config.keep) {
      log(
        `Nothing to remove. You have ${totalVideos} videos and want to keep ${config.keep}.`
      );
      return;
    }

    const videosToRemove = totalVideos - config.keep;
    log(`Videos to remove: ${videosToRemove}`);

    const videoList = await getVideoList(page);

    // Videos to be removed (from the end of the list)
    const videosForRemoval = videoList.slice(config.keep);

    log("\n--- Videos that will be removed ---");
    for (const video of videosForRemoval) {
      log(`  ${video.index}. ${video.title}`);
    }
    log("-----------------------------------\n");

    if (config.dryRun) {
      log("Dry run mode - no videos were removed");
      return;
    }

    log("Starting removal process...");

    // Remove videos from the end (starting from the last one)
    // We always remove at index config.keep because as we remove videos,
    // the list shrinks and the next target video moves to that position
    for (let i = 0; i < videosToRemove; i++) {
      try {
        const title = await removeVideo(page, config.keep);
        log(`Removed (${i + 1}/${videosToRemove}): ${title}`);

        // Wait between removals
        await page.waitForTimeout(1500);
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        log(`Error removing video: ${errorMessage}`);
        throw error;
      }
    }

    log("=".repeat(50));
    log(`Successfully removed ${videosToRemove} videos`);
    log(`${config.keep} videos remaining in Watch Later`);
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
      await cleanWatchLater(config);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log(`Fatal error: ${errorMessage}`);
    process.exit(1);
  }
}

main();
