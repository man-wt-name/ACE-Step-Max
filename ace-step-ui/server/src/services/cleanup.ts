import { pool } from '../db/pool.js';
import { config } from '../config/index.js';
import { readdirSync, statSync, unlinkSync } from 'fs';
import path from 'path';

export interface CleanupResult {
  deletedSongs: number;
  deletedAudioFiles: number;
  errors: number;
}

export async function runCleanupJob(): Promise<CleanupResult> {
  const result: CleanupResult = { deletedSongs: 0, deletedAudioFiles: 0, errors: 0 };

  // 1. Remove orphaned audio files from disk that are no longer referenced in the DB
  try {
    const audioDir = config.storage.audioDir;
    if (!audioDir) {
      console.log('[Cleanup] No audio directory configured');
      return result;
    }

    // Collect all audio_url values from songs + reference_tracks tables
    const referencedUrls = new Set<string>();

    try {
      const songsResult = await pool.query('SELECT audio_url FROM songs WHERE audio_url IS NOT NULL');
      for (const row of songsResult.rows) {
        if (row.audio_url && typeof row.audio_url === 'string') {
          referencedUrls.add(row.audio_url);
        }
      }
    } catch { /* table may not exist yet */ }

    try {
      const refResult = await pool.query('SELECT storage_key FROM reference_tracks WHERE storage_key IS NOT NULL');
      for (const row of refResult.rows) {
        if (row.storage_key && typeof row.storage_key === 'string') {
          referencedUrls.add('/' + row.storage_key);
          referencedUrls.add(row.storage_key);
        }
      }
    } catch { /* table may not exist yet */ }

    // Also include files from generation_jobs (recent ones)
    try {
      const jobsResult = await pool.query(
        `SELECT result FROM generation_jobs WHERE status = 'succeeded' AND created_at > datetime('now', '-30 days')`
      );
      for (const row of jobsResult.rows) {
        if (row.result) {
          try {
            const parsed = typeof row.result === 'string' ? JSON.parse(row.result) : row.result;
            if (Array.isArray(parsed.audioUrls)) {
              for (const url of parsed.audioUrls) {
                if (typeof url === 'string') referencedUrls.add(url);
              }
            }
          } catch { /* skip */ }
        }
      }
    } catch { /* table may not exist yet */ }

    // Scan audio directory for orphan files
    try {
      const entries = readdirSync(audioDir);
      for (const filename of entries) {
        const filePath = path.join(audioDir, filename);
        try {
          const stat = statSync(filePath);
          if (!stat.isFile()) continue;

          const relativeUrl = `/audio/${filename}`;
          const isReferenced = referencedUrls.has(relativeUrl) ||
                               referencedUrls.has(filename) ||
                               referencedUrls.has(filePath);

          if (!isReferenced) {
            // Only delete files older than 7 days to avoid deleting in-progress generation
            const ageMs = Date.now() - stat.mtimeMs;
            if (ageMs > 7 * 24 * 60 * 60 * 1000) {
              unlinkSync(filePath);
              result.deletedAudioFiles++;
            }
          }
        } catch { /* skip individual file errors */ }
      }
    } catch (dirErr) {
      console.warn('[Cleanup] Could not scan audio directory:', (dirErr as Error).message);
    }

  } catch (error) {
    console.error('[Cleanup] Audio cleanup error:', error);
    result.errors++;
  }

  // 2. Clean up old generation jobs (keep last 30 days)
  try {
    const oldJobs = await pool.query(
      `DELETE FROM generation_jobs
       WHERE created_at < datetime('now', '-30 days')
         AND status IN ('succeeded', 'failed')
       RETURNING id`
    );
    if (oldJobs.rowCount > 0) {
      console.log(`[Cleanup] Removed ${oldJobs.rowCount} old generation jobs`);
    }
  } catch { /* table may not exist */ }

  console.log(`[Cleanup] Done: ${result.deletedAudioFiles} orphan files deleted, ${result.errors} errors`);
  return result;
}

export async function cleanupDeletedSongs(): Promise<number> {
  try {
    const result = await pool.query(
      `DELETE FROM songs
       WHERE audio_url IS NULL
         AND created_at < datetime('now', '-7 days')
       RETURNING id`
    );

    const count = result.rowCount || 0;
    if (count > 0) {
      console.log(`[Cleanup] Removed ${count} orphaned song records`);
    }
    return count;
  } catch {
    return 0;
  }
}
