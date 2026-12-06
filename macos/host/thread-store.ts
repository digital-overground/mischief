import { chmodSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

import { parseThreadRecord } from "../../shared/threads/record.js";
import type { HostThreadRecord } from "./threads.js";

const threads = sqliteTable("threads", {
  id: text("id").primaryKey(),
  record: text("record").notNull(),
});

/** Stores Host Thread records. The Host's profile lock protects the sole writer. */
export class HostThreadStore {
  private readonly sqlite: DatabaseSync;
  private readonly db: ReturnType<typeof drizzle>;

  private constructor(sqlite: DatabaseSync) {
    this.sqlite = sqlite;
    this.db = drizzle({ client: sqlite });
  }

  static async open(profilePath: string): Promise<HostThreadStore> {
    await mkdir(profilePath, { mode: 0o700, recursive: true });
    const filename = path.join(profilePath, "threads.sqlite");
    const sqlite = new DatabaseSync(filename);
    try {
      chmodSync(filename, 0o600);
      sqlite.exec(
        "CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, record TEXT NOT NULL)"
      );
      return new HostThreadStore(sqlite);
    } catch (error) {
      sqlite.close();
      throw error;
    }
  }

  all(): HostThreadRecord[] {
    return this.db
      .select()
      .from(threads)
      .all()
      .map(({ id, record }) => {
        if (Buffer.byteLength(record) > 8 * 1024 * 1024) {
          throw new Error("Invalid Host Thread record");
        }
        const parsed = parseThreadRecord(record);
        if (parsed.id !== id) {
          throw new Error("Invalid Host Thread record");
        }
        return parsed;
      });
  }

  save(record: HostThreadRecord): void {
    const source = JSON.stringify(record);
    this.db
      .insert(threads)
      .values({ id: record.id, record: source })
      .onConflictDoUpdate({ set: { record: source }, target: threads.id })
      .run();
  }

  remove(id: string): void {
    this.db.delete(threads).where(eq(threads.id, id)).run();
  }

  close(): void {
    this.sqlite.close();
  }
}
