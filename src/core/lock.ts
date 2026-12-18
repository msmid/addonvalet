import { mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

/** Another process holds the lock on this AddOns folder. */
export class LockedError extends Error {
  override name = "LockedError";
}

/** True if a process with this ID is running. EPERM means it runs as another user. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockPath(stateDir: string): string {
  return join(stateDir, "lock");
}

async function acquire(stateDir: string): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const path = lockPath(stateDir);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(path, "wx");
      await file.writeFile(`${process.pid}\n`);
      await file.close();
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const pid = Number.parseInt(await readFile(path, "utf8").catch(() => ""), 10);
    if (isProcessAlive(pid) && pid !== process.pid) {
      throw new LockedError(
        `another adv (process ${pid}) is changing these addons; wait for it to finish, or delete ${path} if it isn't running`,
      );
    }
    if (pid === process.pid) {
      throw new LockedError(`this adv already holds ${path}; changes to one AddOns folder run one at a time`);
    }
    // Left by a process that has ended: take it over.
    await rm(path, { force: true });
  }
  throw new LockedError(`couldn't take ${path}`);
}

/**
 * Run `fn` holding the lock on one AddOns folder's state folder, so that two
 * adv processes (the interactive screen and a command, say) never change the
 * same folders at once.
 */
export async function withLock<T>(stateDir: string, fn: () => Promise<T>): Promise<T> {
  await acquire(stateDir);
  try {
    return await fn();
  } finally {
    await rm(lockPath(stateDir), { force: true });
  }
}
