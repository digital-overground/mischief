import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { AppSettings } from "../../shared/app-settings.js";
import { isAppSettings } from "../../shared/app-settings.js";
import {
  todoExtensionEnabled,
  setTodoExtensionEnabled,
} from "../../vscode-extension/src/setup.js";

export class HostAppSettings {
  private readonly file: string;
  private saved: AppSettings;
  private readonly readError?: unknown;

  constructor(profile: string) {
    this.file = path.join(profile, "app-settings.json");
    try {
      const value: unknown = JSON.parse(readFileSync(this.file, "utf-8"));
      if (!isAppSettings(value)) {
        throw new TypeError("Invalid Mischief settings file");
      }
      this.saved = {
        ...(value.defaultAgent === undefined
          ? {}
          : { defaultAgent: value.defaultAgent }),
        ...(value.projectColors === undefined
          ? {}
          : { projectColors: value.projectColors }),
      };
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "ENOENT"
      ) {
        this.readError = error;
      }
      this.saved = {};
    }
  }

  snapshot(): AppSettings {
    const todo = todoExtensionEnabled();
    return {
      ...this.saved,
      ...(todo === undefined ? {} : { todoExtensionEnabled: todo }),
    };
  }

  set(key: unknown, value: unknown, onlyIfUnset = false): AppSettings {
    if (key === "todoExtensionEnabled" && typeof value === "boolean") {
      setTodoExtensionEnabled(value);
      return this.snapshot();
    }
    if (key !== "defaultAgent" && key !== "projectColors") {
      throw new TypeError("Unknown Mischief setting");
    }
    if (this.readError !== undefined) {
      throw new Error("Cannot overwrite unreadable Mischief settings", {
        cause: this.readError,
      });
    }
    if (onlyIfUnset && this.saved[key] !== undefined) {
      return this.snapshot();
    }
    const next = { ...this.saved, [key]: value };
    if (value === undefined || !isAppSettings(next)) {
      throw new TypeError("Invalid Mischief setting value");
    }
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(next)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temporary, this.file);
    } finally {
      rmSync(temporary, { force: true });
    }
    this.saved = next;
    return this.snapshot();
  }
}
