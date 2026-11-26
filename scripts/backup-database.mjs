import Database from "better-sqlite3";
import dotenv from "dotenv";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

dotenv.config();

const projectRoot = process.cwd();
const databasePath = path.resolve(process.env.DATABASE_PATH ?? path.join(projectRoot, "campus_pulse.db"));
const backupDirectory = path.resolve(process.env.BACKUP_DIR ?? path.join(projectRoot, "backups"));
const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS ?? 7);

if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
  throw new Error("BACKUP_RETENTION_DAYS must be an integer between 1 and 365.");
}

await mkdir(backupDirectory, { recursive: true });

const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
const backupPath = path.join(backupDirectory, `campus-pulse-${timestamp}.db`);
const database = new Database(databasePath, { fileMustExist: true });

try {
  await database.backup(backupPath);
} finally {
  database.close();
}

const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
const backupPattern = /^campus-pulse-\d{4}-\d{2}-\d{2}T[\d-]+Z\.db$/;

for (const fileName of await readdir(backupDirectory)) {
  if (!backupPattern.test(fileName) || fileName === path.basename(backupPath)) {
    continue;
  }

  const filePath = path.join(backupDirectory, fileName);
  const fileInfo = await stat(filePath);
  if (fileInfo.isFile() && fileInfo.mtimeMs < cutoff) {
    await rm(filePath);
  }
}

console.log(`SQLite backup created: ${backupPath}`);
