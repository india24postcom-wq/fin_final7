import fs from 'fs';
import path from 'path';
import type { AppDb } from '../db/app_db';
import { config } from '../config';
import { pruneOrphanedTempWorkDirs } from './mb_script_cleanup';

export interface MediaRetentionConfig {
  enabled: boolean;
  retentionDays: number;
  cleanGenerated: boolean;
  cleanCarousels: boolean;
  cleanAudio: boolean;
  cleanExports: boolean;
  cleanPreviews: boolean;
  cleanTemporary: boolean;
  lastRunAt: string | null;
  lastDeletedFiles: number;
  lastFreedBytes: number;
}

export interface FolderUsageStat {
  key: 'generated' | 'carousels' | 'audio' | 'exports' | 'previews' | 'temporary';
  label: string;
  enabledForCleanup: boolean;
  fileCount: number;
  totalBytes: number;
  eligibleFileCount: number;
  eligibleBytes: number;
}

export interface MediaStorageUsageSummary {
  storageMode: 'local_only';
  retentionDays: number;
  totalFiles: number;
  totalBytes: number;
  eligibleFiles: number;
  eligibleBytes: number;
  folders: FolderUsageStat[];
}

export interface MediaCleanupResult {
  dryRun: boolean;
  retentionDays: number;
  cutoffIso: string;
  deletedFiles: number;
  freedBytes: number;
  skippedFiles: number;
  foldersScanned: number;
  executedAt: string;
}

const DEFAULT_RETENTION_DAYS = (() => {
  const n = Number(process.env.MEDIA_RETENTION_DAYS);
  if (Number.isInteger(n) && n >= 1 && n <= 365) return n;
  return 3;
})();

export const DEFAULT_MEDIA_RETENTION_CONFIG: MediaRetentionConfig = {
  enabled: false,
  retentionDays: DEFAULT_RETENTION_DAYS,
  cleanGenerated: true,
  cleanCarousels: true,
  cleanAudio: true,
  cleanExports: true,
  cleanPreviews: true,
  cleanTemporary: true,
  lastRunAt: null,
  lastDeletedFiles: 0,
  lastFreedBytes: 0,
};

const SETTINGS_KEY = 'mediaRetention';

async function getDbSetting<T>(db: AppDb, key: string, fallback: T): Promise<T> {
  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', key);
  if (!row) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(row.value) as Partial<T>) };
  } catch {
    return fallback;
  }
}

async function saveDbSetting(db: AppDb, key: string, value: unknown): Promise<void> {
  await db.run(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    key,
    JSON.stringify(value)
  );
}

export async function getMediaRetentionConfig(db: AppDb): Promise<MediaRetentionConfig> {
  const raw = await getDbSetting<MediaRetentionConfig>(db, SETTINGS_KEY, DEFAULT_MEDIA_RETENTION_CONFIG);
  const days = Math.min(365, Math.max(1, Math.round(Number(raw.retentionDays) || DEFAULT_RETENTION_DAYS)));
  return {
    enabled: Boolean(raw.enabled),
    retentionDays: days,
    cleanGenerated: raw.cleanGenerated !== false,
    cleanCarousels: raw.cleanCarousels !== false,
    cleanAudio: raw.cleanAudio !== false,
    cleanExports: raw.cleanExports !== false,
    cleanPreviews: raw.cleanPreviews !== false,
    cleanTemporary: raw.cleanTemporary !== false,
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null,
    lastDeletedFiles: Number.isFinite(Number(raw.lastDeletedFiles)) ? Math.max(0, Number(raw.lastDeletedFiles)) : 0,
    lastFreedBytes: Number.isFinite(Number(raw.lastFreedBytes)) ? Math.max(0, Number(raw.lastFreedBytes)) : 0,
  };
}

export async function saveMediaRetentionConfig(
  db: AppDb,
  patch: Partial<
    Pick<
      MediaRetentionConfig,
      | 'enabled'
      | 'retentionDays'
      | 'cleanGenerated'
      | 'cleanCarousels'
      | 'cleanAudio'
      | 'cleanExports'
      | 'cleanPreviews'
      | 'cleanTemporary'
    >
  >
): Promise<MediaRetentionConfig> {
  const current = await getMediaRetentionConfig(db);
  const nextDays =
    patch.retentionDays !== undefined
      ? Math.min(365, Math.max(1, Math.round(Number(patch.retentionDays))))
      : current.retentionDays;
  const next: MediaRetentionConfig = {
    ...current,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    retentionDays: Number.isFinite(nextDays) ? nextDays : current.retentionDays,
    cleanGenerated: patch.cleanGenerated !== undefined ? Boolean(patch.cleanGenerated) : current.cleanGenerated,
    cleanCarousels: patch.cleanCarousels !== undefined ? Boolean(patch.cleanCarousels) : current.cleanCarousels,
    cleanAudio: patch.cleanAudio !== undefined ? Boolean(patch.cleanAudio) : current.cleanAudio,
    cleanExports: patch.cleanExports !== undefined ? Boolean(patch.cleanExports) : current.cleanExports,
    cleanPreviews: patch.cleanPreviews !== undefined ? Boolean(patch.cleanPreviews) : current.cleanPreviews,
    cleanTemporary: patch.cleanTemporary !== undefined ? Boolean(patch.cleanTemporary) : current.cleanTemporary,
  };
  await saveDbSetting(db, SETTINGS_KEY, next);
  return next;
}

interface FolderDescriptor {
  key: FolderUsageStat['key'];
  label: string;
  dir: string;
  enabled: boolean;
  /** Skip nested subfolder when scanning generated/ so carousels are not double-counted */
  excludeSubdir?: string;
}

function getManagedFolders(cfg: MediaRetentionConfig): FolderDescriptor[] {
  return [
    {
      key: 'generated',
      label: 'Generated Videos & Images',
      dir: config.generatedDir,
      enabled: cfg.cleanGenerated,
      excludeSubdir: path.resolve(config.carouselsDir),
    },
    {
      key: 'carousels',
      label: 'Carousel Decks',
      dir: config.carouselsDir,
      enabled: cfg.cleanCarousels,
    },
    {
      key: 'audio',
      label: 'Voiceovers & Audio',
      dir: config.audioDir,
      enabled: cfg.cleanAudio,
    },
    {
      key: 'exports',
      label: 'Export ZIPs',
      dir: config.exportsDir,
      enabled: cfg.cleanExports,
    },
    {
      key: 'previews',
      label: 'Preview Frames',
      dir: config.previewsDir,
      enabled: cfg.cleanPreviews,
    },
    {
      key: 'temporary',
      label: 'Temporary Render Files',
      dir: config.temporaryDir,
      enabled: cfg.cleanTemporary,
    },
  ];
}

function isStrictlyInsideStorage(targetPath: string): boolean {
  const baseStorage = path.resolve(config.storageDir);
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseStorage + path.sep);
}

function isProtectedPath(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  const protectedDirs = [
    path.resolve(config.backupsDir),
    path.resolve(config.brandingDir),
    path.resolve(config.ephemerisDir),
    path.resolve(config.storageDir, 'pgdata'),
  ];
  if (protectedDirs.some((d) => resolved === d || resolved.startsWith(d + path.sep))) {
    return true;
  }
  return false;
}

function collectFilesRecursively(
  dir: string,
  excludeSubdir?: string
): Array<{ filePath: string; size: number; mtimeMs: number }> {
  const out: Array<{ filePath: string; size: number; mtimeMs: number }> = [];
  if (!isStrictlyInsideStorage(dir) || isProtectedPath(dir)) return out;
  if (!fs.existsSync(dir)) return out;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (!isStrictlyInsideStorage(fullPath) || isProtectedPath(fullPath)) continue;
    if (excludeSubdir && path.resolve(fullPath) === excludeSubdir) continue;

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;

    if (stat.isDirectory()) {
      out.push(...collectFilesRecursively(fullPath, excludeSubdir));
    } else if (stat.isFile()) {
      out.push({ filePath: fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }

  return out;
}

function removeEmptySubdirectories(dir: string, rootDir: string, excludeSubdir?: string): void {
  if (!isStrictlyInsideStorage(dir) || isProtectedPath(dir)) return;
  if (!fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sub = path.join(dir, entry.name);
    if (excludeSubdir && path.resolve(sub) === excludeSubdir) continue;
    removeEmptySubdirectories(sub, rootDir, excludeSubdir);
  }
  if (path.resolve(dir) !== path.resolve(rootDir)) {
    try {
      const remaining = fs.readdirSync(dir);
      if (remaining.length === 0) {
        fs.rmdirSync(dir);
      }
    } catch {
      // ignore busy or non-empty dir
    }
  }
}

export async function getMediaStorageUsageSummary(
  db: AppDb,
  overrideDays?: number
): Promise<MediaStorageUsageSummary> {
  const cfg = await getMediaRetentionConfig(db);
  const days =
    overrideDays !== undefined && Number.isFinite(overrideDays)
      ? Math.min(365, Math.max(1, Math.round(overrideDays)))
      : cfg.retentionDays;
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;

  let totalFiles = 0;
  let totalBytes = 0;
  let eligibleFiles = 0;
  let eligibleBytes = 0;

  const folders: FolderUsageStat[] = getManagedFolders(cfg).map((folder) => {
    const files = collectFilesRecursively(folder.dir, folder.excludeSubdir);
    let fBytes = 0;
    let eFiles = 0;
    let eBytes = 0;
    for (const file of files) {
      fBytes += file.size;
      if (folder.enabled && file.mtimeMs < cutoffMs) {
        eFiles++;
        eBytes += file.size;
      }
    }
    totalFiles += files.length;
    totalBytes += fBytes;
    eligibleFiles += eFiles;
    eligibleBytes += eBytes;
    return {
      key: folder.key,
      label: folder.label,
      enabledForCleanup: folder.enabled,
      fileCount: files.length,
      totalBytes: fBytes,
      eligibleFileCount: eFiles,
      eligibleBytes: eBytes,
    };
  });

  return {
    storageMode: 'local_only',
    retentionDays: days,
    totalFiles,
    totalBytes,
    eligibleFiles,
    eligibleBytes,
    folders,
  };
}

async function collectProtectedMediaRefs(db: AppDb): Promise<{
  ok: boolean;
  activeJobIds: Set<string>;
  protectedJobIds: Set<string>;
  protectedBasenames: Set<string>;
  protectedAbsPaths: Set<string>;
}> {
  const activeJobIds = new Set<string>();
  const protectedJobIds = new Set<string>();
  const protectedBasenames = new Set<string>();
  const protectedAbsPaths = new Set<string>();

  const registerRef = (raw: unknown) => {
    const s = String(raw || '').trim();
    if (!s) return;
    protectedBasenames.add(path.basename(s));
    const abs = path.isAbsolute(s) ? path.resolve(s) : path.resolve(process.cwd(), s);
    protectedAbsPaths.add(abs);
  };

  try {
    const renderRows = await db.all<{
      job_id?: string | null;
      output_path?: string | null;
    }>(
      `SELECT job_id, output_path
       FROM render_jobs
       WHERE status IN ('PENDING', 'QUEUED', 'RUNNING')`
    );
    for (const rr of renderRows) {
      if (rr.job_id) {
        const jid = String(rr.job_id).trim();
        activeJobIds.add(jid);
        protectedJobIds.add(jid);
      }
      registerRef(rr.output_path);
    }

    const pubRows = await db.all<{
      job_id?: string | null;
      media_path?: string | null;
      media_paths_json?: unknown;
    }>(
      `SELECT job_id, media_path, media_paths_json
       FROM social_publish_queue
       WHERE status IN ('SCHEDULED', 'UPLOADING')`
    );
    for (const pr of pubRows) {
      if (pr.job_id) protectedJobIds.add(String(pr.job_id).trim());
      registerRef(pr.media_path);
      if (Array.isArray(pr.media_paths_json)) {
        for (const item of pr.media_paths_json) registerRef(item);
      } else if (typeof pr.media_paths_json === 'string' && pr.media_paths_json.trim()) {
        try {
          const parsed = JSON.parse(pr.media_paths_json);
          if (Array.isArray(parsed)) {
            for (const item of parsed) registerRef(item);
          }
        } catch {
          // ignore malformed json
        }
      }
    }
    return { ok: true, activeJobIds, protectedJobIds, protectedBasenames, protectedAbsPaths };
  } catch (err) {
    console.warn(
      '[media_retention_service] Could not query active render/publish references; skipping media deletions for safety:',
      err instanceof Error ? err.message : String(err)
    );
    return { ok: false, activeJobIds, protectedJobIds, protectedBasenames, protectedAbsPaths };
  }
}

function isProtectedByActiveJob(
  filePath: string,
  refs: {
    protectedJobIds: Set<string>;
    protectedBasenames: Set<string>;
    protectedAbsPaths: Set<string>;
  }
): boolean {
  const abs = path.resolve(filePath);
  if (refs.protectedAbsPaths.has(abs)) return true;
  const base = path.basename(abs);
  if (refs.protectedBasenames.has(base)) return true;
  for (const jid of refs.protectedJobIds) {
    if (jid && base.startsWith(jid)) return true;
  }
  return false;
}

export async function runMediaRetentionCleanup(
  db: AppDb,
  options?: { dryRun?: boolean; overrideDays?: number; force?: boolean }
): Promise<MediaCleanupResult> {
  const cfg = await getMediaRetentionConfig(db);
  const dryRun = Boolean(options?.dryRun);
  const days =
    options?.overrideDays !== undefined && Number.isFinite(options.overrideDays)
      ? Math.min(365, Math.max(1, Math.round(options.overrideDays)))
      : cfg.retentionDays;
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const executedAt = new Date().toISOString();

  if (!dryRun && !options?.force && !cfg.enabled) {
    return {
      dryRun,
      retentionDays: days,
      cutoffIso: new Date(cutoffMs).toISOString(),
      deletedFiles: 0,
      freedBytes: 0,
      skippedFiles: 0,
      foldersScanned: 0,
      executedAt,
    };
  }

  const protectedRefs = await collectProtectedMediaRefs(db);
  if (!protectedRefs.ok && !dryRun) {
    return {
      dryRun,
      retentionDays: days,
      cutoffIso: new Date(cutoffMs).toISOString(),
      deletedFiles: 0,
      freedBytes: 0,
      skippedFiles: 0,
      foldersScanned: 0,
      executedAt,
    };
  }

  let deletedFiles = 0;
  let freedBytes = 0;
  let skippedFiles = 0;
  let foldersScanned = 0;

  for (const folder of getManagedFolders(cfg)) {
    if (!folder.enabled) continue;
    foldersScanned++;
    if (folder.key === 'temporary' && !dryRun) {
      const pruned = pruneOrphanedTempWorkDirs(folder.dir, {
        maxAgeMs: days * 24 * 60 * 60 * 1000,
        activeJobIds: protectedRefs.activeJobIds,
      });
      deletedFiles += pruned.removedDirs;
      freedBytes += pruned.freedBytes;
    }
    const files = collectFilesRecursively(folder.dir, folder.excludeSubdir);
    for (const file of files) {
      if (file.mtimeMs >= cutoffMs) continue;
      if (
        isProtectedByActiveJob(file.filePath, protectedRefs) ||
        (folder.key === 'temporary' &&
          Array.from(protectedRefs.activeJobIds).some((jid) =>
            file.filePath.includes(`${path.sep}${jid}${path.sep}`)
          ))
      ) {
        skippedFiles++;
        continue;
      }
      if (dryRun) {
        deletedFiles++;
        freedBytes += file.size;
        continue;
      }
      try {
        if (!isStrictlyInsideStorage(file.filePath) || isProtectedPath(file.filePath)) {
          skippedFiles++;
          continue;
        }
        fs.unlinkSync(file.filePath);
        deletedFiles++;
        freedBytes += file.size;
      } catch (err) {
        skippedFiles++;
        console.warn(
          `[media_retention_service] Failed to delete ${path.basename(file.filePath)}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
    if (!dryRun) {
      removeEmptySubdirectories(folder.dir, folder.dir, folder.excludeSubdir);
    }
  }

  if (!dryRun) {
    const updated: MediaRetentionConfig = {
      ...cfg,
      lastRunAt: executedAt,
      lastDeletedFiles: deletedFiles,
      lastFreedBytes: freedBytes,
    };
    await saveDbSetting(db, SETTINGS_KEY, updated);
  }

  return {
    dryRun,
    retentionDays: days,
    cutoffIso: new Date(cutoffMs).toISOString(),
    deletedFiles,
    freedBytes,
    skippedFiles,
    foldersScanned,
    executedAt,
  };
}
