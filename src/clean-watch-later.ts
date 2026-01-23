import type { Page } from "playwright";
import {
  log,
  getDataDir,
  setupBrowser,
  loginFlowWithSave,
  navigateToWatchLater,
  scrollToLoadAllVideos,
  removeVideoFromPlaylist,
} from "./lib/youtube-utils";

export interface PruneConfig {
  keep: number;
  dryRun: boolean;
}

interface Config extends PruneConfig {
  login: boolean;
  dataDir: string;
}

interface VideoInfo {
  index: number;
  title: string;
}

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

  const dataDir = getDataDir();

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

async function getVideoCount(page: Page): Promise<number> {
  await scrollToLoadAllVideos(page);
  const videos = await page.$$("ytd-playlist-video-renderer");
  return videos.length;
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

  await removeVideoFromPlaylist(page, video);

  return title;
}

export async function runPrune(config: PruneConfig): Promise<void> {
  const dataDir = getDataDir();
  return cleanWatchLater({ ...config, login: false, dataDir });
}

async function cleanWatchLater(config: Config): Promise<void> {
  log("=".repeat(50));
  log("YouTube Watch Later Cleaner");
  log("=".repeat(50));
  log(`Keep: ${config.keep} videos`);
  log(`Dry run: ${config.dryRun}`);
  log("=".repeat(50));

  const { browser, context } = await setupBrowser(config.dataDir);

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
      await loginFlowWithSave(
        config.dataDir,
        "Login complete! You can now run the script with --keep to clean your Watch Later."
      );
    } else {
      await cleanWatchLater(config);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log(`Fatal error: ${errorMessage}`);
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
