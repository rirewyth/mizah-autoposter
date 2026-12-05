import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DATA_DIR, ensureDir } from './config.mjs';

export const QUEUE_PATH = path.join(DATA_DIR, 'video-queue.txt.gz');
export const STATE_PATH = path.join(DATA_DIR, 'state.json');
export const POSTED_LOG_PATH = path.join(DATA_DIR, 'posted.log');
export const SKIPPED_LOG_PATH = path.join(DATA_DIR, 'skipped.log');

const DEFAULT_STATE = {
  cursor: 0,
  totalIndexed: 0,
  indexedAt: null,
  totalPosted: 0,
  totalSkipped: 0,
  recentCaptionIndexes: [],
  lastPost: null,
};

export function readState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { ...DEFAULT_STATE };
  }
  const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  return { ...DEFAULT_STATE, ...parsed };
}

export function writeState(state) {
  ensureDir(DATA_DIR);
  fs.writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export function readQueue() {
  if (!fs.existsSync(QUEUE_PATH)) return [];
  const raw = zlib.gunzipSync(fs.readFileSync(QUEUE_PATH)).toString('utf8');
  const lines = raw.split('\n');
  const items = [];
  for (const line of lines) {
    if (!line) continue;
    const tabIdx = line.indexOf('\t');
    if (tabIdx === -1) {
      items.push({ id: line.trim(), name: `${line.trim()}.mp4` });
    } else {
      items.push({
        id: line.slice(0, tabIdx).trim(),
        name: line.slice(tabIdx + 1).trim() || `${line.slice(0, tabIdx).trim()}.mp4`,
      });
    }
  }
  return items;
}

export function writeQueue(items) {
  ensureDir(DATA_DIR);
  const content = items
    .map((item) => {
      const cleanName = String(item.name || `${item.id}.mp4`).replace(/[\r\n\t]+/g, ' ');
      return `${item.id}\t${cleanName}`;
    })
    .join('\n');
  const gz = zlib.gzipSync(Buffer.from(content, 'utf8'), { level: 9 });
  fs.writeFileSync(QUEUE_PATH, gz);
}

export function readLoggedIds(logPath) {
  const ids = new Set();
  if (!fs.existsSync(logPath)) return ids;
  const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry.fileId) ids.add(entry.fileId);
    } catch {
      const firstToken = trimmed.split('\t')[0]?.trim();
      if (firstToken) ids.add(firstToken);
    }
  }
  return ids;
}

export function readHandledIds() {
  const posted = readLoggedIds(POSTED_LOG_PATH);
  const skipped = readLoggedIds(SKIPPED_LOG_PATH);
  return new Set([...posted, ...skipped]);
}

export function appendLog(logPath, record) {
  ensureDir(DATA_DIR);
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8');
}
