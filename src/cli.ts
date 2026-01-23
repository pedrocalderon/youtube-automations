#!/usr/bin/env bun

import { getDataDir, loginFlowWithSave } from "./lib/youtube-utils";
import * as wl from "./commands/wl";

function printHelp(): void {
  console.log(`
Usage: youtube <command> [options]

Commands:
  login   Authenticate with YouTube
  wl      Watch Later management commands

Run 'youtube <command> --help' for more information on a command.

Examples:
  youtube login              Log in to YouTube
  youtube wl clear -t 80     Remove videos 80%+ watched
  youtube wl prune -k 10     Keep first 10 videos
`);
}

async function login(): Promise<void> {
  const dataDir = getDataDir();
  await loginFlowWithSave(
    dataDir,
    "Login complete! You can now use 'youtube wl' commands."
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [group, ...rest] = args;

  if (!group || group === "--help" || group === "-h") {
    printHelp();
    return;
  }

  try {
    switch (group) {
      case "login":
        await login();
        break;
      case "wl":
        await wl.run(rest);
        break;
      default:
        console.error(`Unknown command: ${group}`);
        printHelp();
        process.exit(1);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${errorMessage}`);
    process.exit(1);
  }
}

main();
