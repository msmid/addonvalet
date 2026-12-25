import { constants } from "node:os";

/**
 * Ctrl-C and termination signals wait while addon folders are being swapped:
 * the swap takes milliseconds, and stopping half-way would leave an addon with
 * some folders old and some new until the next run repairs it. A second Ctrl-C
 * stops at once anyway.
 */

let active = 0;
let pending: NodeJS.Signals | undefined;
let installed = false;

function exitFor(signal: NodeJS.Signals): never {
  process.exit(128 + (constants.signals[signal] ?? 0));
}

/** Install the handlers; the CLI calls this once at startup. */
export function deferSignalsDuringSwaps(): void {
  if (installed) return;
  installed = true;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (active === 0 || pending) exitFor(signal);
      pending = signal;
      process.stderr.write("\nfinishing the change to the AddOns folder… (Ctrl-C again to stop now; the next run repairs it)\n");
    });
  }
}

/** Run `fn` with signals deferred until it settles. Without the handlers installed it just runs `fn`. */
export async function uninterruptible<T>(fn: () => Promise<T>): Promise<T> {
  active++;
  try {
    return await fn();
  } finally {
    active--;
    if (active === 0 && pending) exitFor(pending);
  }
}
