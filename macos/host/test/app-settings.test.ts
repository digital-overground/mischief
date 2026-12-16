import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HostAppSettings } from "../app-settings.js";

const todoSource = "npm:@juicesharp/rpiv-todo";

describe("shared app settings", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "mischief-app-settings-"));
    const pi = path.join(root, "pi");
    await mkdir(pi);
    vi.stubEnv("PI_CODING_AGENT_DIR", pi);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { force: true, recursive: true });
  });

  it("persists a default Agent and Project colors without overriding explicit choices during migration", () => {
    const settings = new HostAppSettings(root);
    expect(settings.snapshot()).toStrictEqual({});
    settings.set("defaultAgent", "codex-acp", true);
    settings.set("defaultAgent", null);
    settings.set("defaultAgent", "magpi-acp", true);
    settings.set("projectColors", false);
    settings.set("projectColors", true, true);
    expect(new HostAppSettings(root).snapshot()).toStrictEqual({
      defaultAgent: null,
      projectColors: false,
    });
  });

  it("uses the existing shared Pi Todo preference", async () => {
    const filename = path.join(root, "pi/settings.json");
    await writeFile(filename, JSON.stringify({ packages: [todoSource] }));
    const settings = new HostAppSettings(root);
    expect(settings.snapshot().todoExtensionEnabled).toBeTruthy();
    expect(
      settings.set("todoExtensionEnabled", false).todoExtensionEnabled
    ).toBeFalsy();
    expect(
      new HostAppSettings(root).snapshot().todoExtensionEnabled
    ).toBeFalsy();
  });

  it("rejects invalid values without replacing an unreadable settings file", async () => {
    expect(() =>
      new HostAppSettings(root).set("defaultAgent", "unknown")
    ).toThrow("Invalid Mischief setting value");
    const file = path.join(root, "app-settings.json");
    await writeFile(file, "unreadable");
    expect(() => new HostAppSettings(root).set("projectColors", true)).toThrow(
      "Cannot overwrite unreadable Mischief settings"
    );
    await expect(readFile(file, "utf-8")).resolves.toBe("unreadable");
  });
});
