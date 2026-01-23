import { chromium, type Browser, type Page } from "playwright";
import { homedir } from "os";
import { existsSync } from "fs";

interface Config {
  keep: number;
  dryRun: boolean;
  chromeProfilePath: string;
}

interface VideoInfo {
  index: number;
  title: string;
}

function parseArgs(): Config {
  const args = process.argv.slice(2);
  let keep: number | null = null;
  let dryRun = false;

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
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
  }

  if (keep === null) {
    console.error("Error: --keep is required");
    printUsage();
    process.exit(1);
  }

  if (keep < 0) {
    console.error("Error: --keep must be a positive number");
    process.exit(1);
  }

  const defaultProfilePath = `${homedir()}/.config/google-chrome/Default`;
  const chromeProfilePath =
    process.env.CHROME_PROFILE_PATH || defaultProfilePath;

  return { keep, dryRun, chromeProfilePath };
}

function printUsage(): void {
  console.log(`
Usage: bun run src/clean-watch-later.ts --keep <number> [--dry-run]

Arguments:
  --keep, -k <number>  Number of videos to keep (required)
  --dry-run            Show what would be removed without removing
  --help, -h           Show this help message

Environment variables:
  CHROME_PROFILE_PATH  Path to Chrome profile (default: ~/.config/google-chrome/Default)
`);
}

function log(message: string): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${message}`);
}

async function setupBrowser(profilePath: string): Promise<Browser> {
  if (!existsSync(profilePath)) {
    throw new Error(`Chrome profile not found at: ${profilePath}`);
  }

  log(`Using Chrome profile: ${profilePath}`);

  const browser = await chromium.launchPersistentContext(profilePath, {
    headless: true,
    channel: "chrome",
    args: ["--disable-blink-features=AutomationControlled"],
  });

  return browser as unknown as Browser;
}

async function navigateToWatchLater(page: Page): Promise<void> {
  log("Navigating to Watch Later playlist...");
  await page.goto("https://www.youtube.com/playlist?list=WL", {
    waitUntil: "networkidle",
  });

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
  const removeOption = await page.$(
    'ytd-menu-service-item-renderer:has-text("Remove from"), tp-yt-paper-listbox ytd-menu-service-item-renderer'
  );

  if (!removeOption) {
    // Try alternative selector
    const menuItems = await page.$$("ytd-menu-service-item-renderer");
    for (const item of menuItems) {
      const text = await item.textContent();
      if (text?.toLowerCase().includes("remove from")) {
        await item.click();
        await page.waitForTimeout(500);
        return title;
      }
    }
    throw new Error(`Could not find 'Remove from Watch Later' option`);
  }

  await removeOption.click();
  await page.waitForTimeout(500);

  return title;
}

async function main(): Promise<void> {
  const config = parseArgs();

  log("=".repeat(50));
  log("YouTube Watch Later Cleaner");
  log("=".repeat(50));
  log(`Keep: ${config.keep} videos`);
  log(`Dry run: ${config.dryRun}`);
  log(`Chrome profile: ${config.chromeProfilePath}`);
  log("=".repeat(50));

  let browser: Browser | null = null;

  try {
    browser = await setupBrowser(config.chromeProfilePath);
    const pages = (browser as any).pages();
    const page: Page = pages.length > 0 ? pages[0] : await (browser as any).newPage();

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
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log(`Fatal error: ${errorMessage}`);
    process.exit(1);
  } finally {
    if (browser) {
      await (browser as any).close();
    }
  }
}

main();
