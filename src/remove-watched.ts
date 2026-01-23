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

export interface ClearConfig {
  threshold: number;
  dryRun: boolean;
}

interface Config extends ClearConfig {
  login: boolean;
  dataDir: string;
}

interface VideoInfo {
  title: string;
  watchPercentage: number;
}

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

  const dataDir = getDataDir();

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
      await removeVideoFromPlaylist(page, video);
      return true;
    }
  }

  return false;
}

export async function runClear(config: ClearConfig): Promise<void> {
  const dataDir = getDataDir();
  return removeWatchedVideos({ ...config, login: false, dataDir });
}

async function removeWatchedVideos(config: Config): Promise<void> {
  log("=".repeat(50));
  log("YouTube Watch Later - Remove Watched Videos");
  log("=".repeat(50));
  log(`Threshold: ${config.threshold}% watched`);
  log(`Dry run: ${config.dryRun}`);
  log("=".repeat(50));

  const { browser, context } = await setupBrowser(config.dataDir);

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
      await loginFlowWithSave(
        config.dataDir,
        "Login complete! You can now run the script with --threshold to remove watched videos."
      );
    } else {
      await removeWatchedVideos(config);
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
