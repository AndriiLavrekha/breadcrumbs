import { fork } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { enqueueWrite, writeTextAtomic } from "../src/fs-util.js";
import { withWriteLock } from "../src/write-lock.js";
import { listProjectTrackingStates, setProjectTrackingState } from "../src/project-state.js";
import { readProjectIndex } from "../src/mcp/index.js";

function worker(home: string, name: string) {
  return fork("tests/fixtures/write-worker.mjs", [home, name], { execArgv: [] });
}

describe("independent local writers", () => {
  it("keeps all opt-outs and index entries across 100 paired writes and preserves existing state", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-race-"));
    await setProjectTrackingState("existing", "opted-out", { homeDir });
    const children = [worker(homeDir, "left"), worker(homeDir, "right")];
    try {
      for (let round = 0; round < 100; round++) {
        await Promise.all(children.map((child) => {
          const done = new Promise<void>((resolve, reject) => {
            const exited = () => reject(new Error("Writer exited before finishing"));
            child.once("exit", exited);
            child.once("message", () => {
              child.off("exit", exited);
              resolve();
            });
          });
          child.send({ round });
          return done;
        }));
      }
      const entries = await listProjectTrackingStates({ homeDir });
      expect(entries.filter((entry) => entry.state === "opted-out")).toHaveLength(201);
      expect((await readProjectIndex({ homeDir })).projects).toHaveLength(200);
    } finally {
      for (const child of children) child.kill();
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }, 30000);

  it.each(["direct", "linked", "linked with pending parent"])("waits for a live owner through a %s path and recovers after it is killed", async kind => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "pp-kill-"));
    const actual = path.join(home, "actual");
    const alias = path.join(home, "alias");
    await fs.mkdir(actual);
    if (kind !== "direct") await fs.symlink(actual, alias, process.platform === "win32" ? "junction" : "dir");
    const relative = kind === "linked with pending parent" ? "pending/state.json" : "state.json";
    const file = path.join(actual, relative);
    const waiterPath = path.join(kind === "direct" ? actual : alias, relative);
    const holder = worker(home, "owner");
    try {
      holder.send({ action: "hold", file });
      await once(holder, "message");
      let entered = false;
      const waiter = enqueueWrite(waiterPath, async () => { entered = true; });
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(entered).toBe(false);
      const exited = once(holder, "exit");
      holder.kill();
      await exited;
      await waiter;
      expect(entered).toBe(true);
    } finally {
      if (!holder.killed) holder.kill();
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("preserves private file modes across atomic replacements", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-mode-"));
    const file = path.join(dir, "config");
    await fs.writeFile(file, "first", { mode: 0o600 });
    await writeTextAtomic(file, "next");
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it("retries transient EBUSY rename errors on Windows", async () => {
    if (process.platform !== "win32") return;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-ebusy-"));
    const file = path.join(dir, "target.txt");
    const rename = fs.rename.bind(fs);
    let attempts = 0;
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to) === file && attempts++ === 0) {
        const error = new Error("busy") as NodeJS.ErrnoException;
        error.code = "EBUSY";
        throw error;
      }
      return rename(from, to);
    });
    try {
      await writeTextAtomic(file, "recovered");
      expect(await fs.readFile(file, "utf-8")).toBe("recovered");
      expect(attempts).toBe(2);
    } finally {
      spy.mockRestore();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("does not fail a completed write when releasing the lock hits transient EBUSY", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pp-lock-ebusy-"));
    const key = path.join(dir, "item.json");
    const rmdir = fs.rmdir.bind(fs);
    let attempts = 0;
    const spy = vi.spyOn(fs, "rmdir").mockImplementation(async (target) => {
      if (attempts++ < 2) {
        const error = new Error("busy") as NodeJS.ErrnoException;
        error.code = "EBUSY";
        throw error;
      }
      return rmdir(target);
    });
    try {
      const result = await withWriteLock(key, async () => "ok");
      expect(result).toBe("ok");
      expect(attempts).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
