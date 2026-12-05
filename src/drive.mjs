import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getGoogleAccessToken } from './google-auth.mjs';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function driveFetch(url, config, { maxRetries = 5 } = {}) {
  let attempt = 0;
  while (true) {
    attempt++;
    const token = await getGoogleAccessToken(config, { service: 'drive', forceRefresh: attempt > 1 });
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (res.ok) return res;

    const retryable = res.status === 429 || (res.status >= 500 && res.status <= 599) || res.status === 401;
    if (retryable && attempt < maxRetries) {
      const delayMs = Math.min(30_000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 500);
      console.warn(`Drive API HTTP ${res.status}, ${delayMs}ms sonra tekrar deneniyor (${attempt}/${maxRetries})...`);
      await sleep(delayMs);
      continue;
    }

    const text = await res.text().catch(() => '');
    throw new Error(`Google Drive API hatası (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
}

export async function checkDriveFolder(folderId, config) {
  if (!folderId) throw new Error('GDRIVE_FOLDER_ID tanımlı değil.');
  const url = new URL(`${DRIVE_API}/files/${encodeURIComponent(folderId)}`);
  url.searchParams.set('fields', 'id,name,mimeType');
  url.searchParams.set('supportsAllDrives', 'true');

  const res = await driveFetch(url, config);
  return res.json();
}

/**
 * Ana klasor ve tum alt klasorlerdeki video dosyalarini tarar.
 * 100.000+ dosya icin sayfalama ve rate-limit korumasi icerir.
 */
export async function listAllVideosInFolder(rootFolderId, config) {
  if (!rootFolderId) throw new Error('GDRIVE_FOLDER_ID tanımlı değil.');

  const pendingFolders = [rootFolderId];
  const visitedFolders = new Set([rootFolderId]);
  const videos = [];
  let lastLoggedCount = 0;

  while (pendingFolders.length > 0) {
    const currentFolderId = pendingFolders.shift();
    let pageToken = '';

    do {
      const q = `'${currentFolderId.replace(/'/g, "\\'")}' in parents and trashed = false and (mimeType = '${FOLDER_MIME}' or mimeType contains 'video/')`;
      const url = new URL(`${DRIVE_API}/files`);
      url.searchParams.set('q', q);
      url.searchParams.set('pageSize', '1000');
      url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size)');
      url.searchParams.set('supportsAllDrives', 'true');
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await driveFetch(url, config);
      const data = await res.json();
      const files = Array.isArray(data.files) ? data.files : [];

      for (const f of files) {
        if (f.mimeType === FOLDER_MIME) {
          if (!visitedFolders.has(f.id)) {
            visitedFolders.add(f.id);
            pendingFolders.push(f.id);
          }
        } else if (f.mimeType && f.mimeType.startsWith('video/')) {
          videos.push({
            id: f.id,
            name: f.name || `${f.id}.mp4`,
            size: Number(f.size || 0),
          });
        }
      }

      if (videos.length - lastLoggedCount >= 5000) {
        lastLoggedCount = videos.length;
        console.log(`Taranan video sayısı: ${videos.length.toLocaleString('tr-TR')} (kalan alt klasör: ${pendingFolders.length})`);
      }

      pageToken = data.nextPageToken || '';
    } while (pageToken);
  }

  return videos;
}

export async function downloadDriveFile(fileId, destPath, config) {
  const url = new URL(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`);
  url.searchParams.set('alt', 'media');
  url.searchParams.set('supportsAllDrives', 'true');

  const res = await driveFetch(url, config);
  if (!res.body) {
    throw new Error('Drive indirme yanıtında içerik gövdesi yok.');
  }

  const writeStream = fs.createWriteStream(destPath);
  await pipeline(Readable.fromWeb(res.body), writeStream);
  return destPath;
}
