import { runClear, type ClearConfig } from "../remove-watched";
import { runPrune, type PruneConfig } from "../clean-watch-later";

function printHelp(): void {
  console.log(`
Usage: youtube wl <command> [options]

Commands:
  clear   Remove videos by watch percentage
  prune   Keep only the first N videos

Run 'youtube wl <command> --help' for more information on a command.
`);
}

function printClearHelp(): void {
  console.log(`
Usage: youtube wl clear --threshold <percent> [--dry-run]

Remove videos from Watch Later based on watch percentage.

Options:
  -t, --threshold <percent>  Minimum watch percentage for removal (0-100)
  --dry-run                  Show what would be removed without removing
  -h, --help                 Show this help message

Examples:
  youtube wl clear -t 80           Remove videos 80%+ watched
  youtube wl clear -t 50 --dry-run Preview videos 50%+ watched
`);
}

function printPruneHelp(): void {
  console.log(`
Usage: youtube wl prune --keep <number> [--dry-run]

Keep only the first N videos in Watch Later, removing the rest.

Options:
  -k, --keep <number>  Number of videos to keep
  --dry-run            Show what would be removed without removing
  -h, --help           Show this help message

Examples:
  youtube wl prune -k 10           Keep first 10 videos
  youtube wl prune -k 5 --dry-run  Preview keeping first 5 videos
`);
}

function parseClearArgs(args: string[]): ClearConfig | null {
  let threshold: number | null = null;
  let dryRun = false;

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
    } else if (arg === "--help" || arg === "-h") {
      printClearHelp();
      process.exit(0);
    }
  }

  if (threshold === null) {
    console.error("Error: --threshold is required");
    printClearHelp();
    process.exit(1);
  }

  if (threshold < 0 || threshold > 100) {
    console.error("Error: --threshold must be between 0 and 100");
    process.exit(1);
  }

  return { threshold, dryRun };
}

function parsePruneArgs(args: string[]): PruneConfig | null {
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
      printPruneHelp();
      process.exit(0);
    }
  }

  if (keep === null) {
    console.error("Error: --keep is required");
    printPruneHelp();
    process.exit(1);
  }

  if (keep < 0) {
    console.error("Error: --keep must be a positive number");
    process.exit(1);
  }

  return { keep, dryRun };
}

export async function clear(args: string[]): Promise<void> {
  const config = parseClearArgs(args);
  if (config) {
    await runClear(config);
  }
}

export async function prune(args: string[]): Promise<void> {
  const config = parsePruneArgs(args);
  if (config) {
    await runPrune(config);
  }
}

export async function run(args: string[]): Promise<void> {
  const [command, ...rest] = args;

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  switch (command) {
    case "clear":
      await clear(rest);
      break;
    case "prune":
      await prune(rest);
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}
