import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const TMP_DIR = path.join(ROOT_DIR, 'tmp');

export function loadEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnv();

function envStr(key, fallback = '') {
  return (process.env[key] ?? fallback).trim();
}

function envNum(key, fallback) {
  const raw = envStr(key);
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(key, fallback) {
  const raw = envStr(key).toLowerCase();
  if (!raw) return fallback;
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function getConfig() {
  return {
    googleClientId: envStr('GOOGLE_CLIENT_ID'),
    googleClientSecret: envStr('GOOGLE_CLIENT_SECRET'),
    googleRefreshToken: envStr('GOOGLE_REFRESH_TOKEN'),
    googleDriveRefreshToken: envStr('GOOGLE_DRIVE_REFRESH_TOKEN') || envStr('GOOGLE_REFRESH_TOKEN'),
    youtubeRefreshToken: envStr('YOUTUBE_REFRESH_TOKEN') || envStr('GOOGLE_REFRESH_TOKEN'),
    gdriveFolderId: envStr('GDRIVE_FOLDER_ID'),

    igUserId: envStr('IG_USER_ID'),
    igAccessToken: envStr('IG_ACCESS_TOKEN'),
    graphApiVersion: envStr('GRAPH_API_VERSION', 'v21.0'),
    igShareToFeed: envBool('IG_SHARE_TO_FEED', true),

    ytPrivacyStatus: envStr('YT_PRIVACY_STATUS', 'public'),

    platforms: envStr('PLATFORMS', 'both').toLowerCase(),
    igPostsPerRun: envNum('IG_POSTS_PER_RUN', 12),
    ytPostsPerRun: envNum('YT_POSTS_PER_RUN', 1),
    minDurationSec: envNum('MIN_DURATION_SEC', 3),
    maxDurationSec: envNum('MAX_DURATION_SEC', 90),
    maxFileSizeMb: envNum('MAX_FILE_SIZE_MB', 100),
    maxVideoAttempts: envNum('MAX_VIDEO_ATTEMPTS', 8),
  };
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}
