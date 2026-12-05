import fs from 'node:fs';
import path from 'node:path';
import { TMP_DIR, ensureDir, getConfig } from '../src/config.mjs';
import { generateCaptionPackage } from '../src/captions.mjs';
import { checkDriveFolder, downloadDriveFile } from '../src/drive.mjs';
import {
  checkInstagramAccount,
  findInstagramAccounts,
  publishInstagramReel,
} from '../src/instagram.mjs';
import { checkFfmpegAvailable, prepareVideoIfNeeded } from '../src/media.mjs';
import {
  POSTED_LOG_PATH,
  SKIPPED_LOG_PATH,
  appendLog,
  readHandledIds,
  readQueue,
  readState,
  writeState,
} from '../src/store.mjs';
import { checkYouTubeChannel, uploadYouTubeShort } from '../src/youtube.mjs';

function parseArgs(argv) {
  const flags = new Set();
  const values = {};
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      values[arg.slice(2, idx)] = arg.slice(idx + 1);
    } else if (arg.startsWith('--')) {
      flags.add(arg.slice(2));
    }
  }
  return { flags, values };
}

function cleanTmpDir() {
  if (fs.existsSync(TMP_DIR)) {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

function sanitizeExt(fileName) {
  const ext = path.extname(fileName || '').toLowerCase();
  if (/^\.[a-z0-9]{2,5}$/.test(ext)) return ext;
  return '.mp4';
}

async function handleStatus() {
  const state = readState();
  const queue = readQueue();
  const remaining = Math.max(0, queue.length - state.cursor);

  console.log('=== Mizah Autoposter Durumu ===');
  console.log(`İndekslenmiş kuyruk : ${queue.length.toLocaleString('tr-TR')}`);
  console.log(`Mevcut sıra (cursor): ${state.cursor.toLocaleString('tr-TR')}`);
  console.log(`Kalan video         : ${remaining.toLocaleString('tr-TR')}`);
  console.log(`Toplam paylaşılan   : ${state.totalPosted.toLocaleString('tr-TR')}`);
  console.log(`Toplam atlanan      : ${state.totalSkipped.toLocaleString('tr-TR')}`);
  console.log(`Son indeksleme      : ${state.indexedAt || 'Henüz yapılmadı'}`);
  if (state.lastPost) {
    console.log(`Son paylaşım        : ${state.lastPost.postedAt} (${state.lastPost.fileName})`);
  }
}

async function handleFindIg(config) {
  const accounts = await findInstagramAccounts(config);
  if (accounts.length === 0) {
    console.log('Bağlı Facebook Sayfası / Instagram Profesyonel hesabı bulunamadı.');
    return;
  }
  for (const acc of accounts) {
    const igInfo = acc.igId ? `${acc.igId} (@${acc.igUsername || ''})` : 'Bağlı IG hesabı yok';
    console.log(`Sayfa: ${acc.pageName} (${acc.pageId}) -> IG_USER_ID: ${igInfo}`);
  }
}

async function handleCheck(config, targetPlatforms) {
  console.log('=== Bağlantı ve Sistem Kontrolü ===');
  const hasFfmpeg = await checkFfmpegAvailable();
  console.log(`FFmpeg / FFprobe : ${hasFfmpeg ? 'OK (hazır)' : 'YOK (opsiyonel ama önerilir)'}`);

  let hasError = false;

  try {
    const folder = await checkDriveFolder(config.gdriveFolderId, config);
    console.log(`Google Drive     : OK -> "${folder.name}" (${folder.id})`);
  } catch (err) {
    hasError = true;
    console.error(`Google Drive     : HATA -> ${err.message}`);
  }

  if (targetPlatforms.includes('instagram')) {
    try {
      const ig = await checkInstagramAccount(config);
      console.log(`Instagram        : OK -> @${ig.username} (ID: ${ig.id}, gönderi: ${ig.media_count})`);
    } catch (err) {
      hasError = true;
      console.error(`Instagram        : HATA -> ${err.message}`);
    }
  }

  if (targetPlatforms.includes('youtube')) {
    try {
      const yt = await checkYouTubeChannel(config);
      console.log(`YouTube          : OK -> "${yt.title}" (ID: ${yt.id}, abone: ${yt.subscribers})`);
    } catch (err) {
      hasError = true;
      console.error(`YouTube          : HATA -> ${err.message}`);
    }
  }

  if (hasError) process.exit(1);
}

function resolvePlatforms(raw) {
  const mode = String(raw || 'both').toLowerCase().trim();
  if (mode === 'instagram' || mode === 'ig') return ['instagram'];
  if (mode === 'youtube' || mode === 'yt') return ['youtube'];
  return ['instagram', 'youtube'];
}

async function main() {
  const { flags, values } = parseArgs(process.argv.slice(2));
  const config = getConfig();
  const targetPlatforms = resolvePlatforms(values.platforms || config.platforms);

  if (flags.has('status')) {
    await handleStatus();
    return;
  }

  if (flags.has('find-ig')) {
    await handleFindIg(config);
    return;
  }

  if (flags.has('check')) {
    await handleCheck(config, targetPlatforms);
    return;
  }

  const isDryRun = flags.has('dry-run');
  const queue = readQueue();
  if (queue.length === 0) {
    console.error('Kuyruk boş! Önce "npm run index" (veya GitHub Actions -> Index Drive) çalıştırın.');
    process.exit(1);
  }

  const state = readState();
  const handledIds = readHandledIds();

  if (isDryRun) {
    let idx = state.cursor;
    while (idx < queue.length && handledIds.has(queue[idx].id)) idx++;
    if (idx >= queue.length) {
      console.log('Kuyrukta paylaşılacak yeni video kalmadı.');
      return;
    }
    const nextVideo = queue[idx];
    const captions = generateCaptionPackage(state.recentCaptionIndexes);
    console.log('=== DRY RUN (Paylaşım yapılmadı) ===');
    console.log('Hedef platformlar :', targetPlatforms.join(', '));
    console.log('Sıradaki video    :', nextVideo);
    console.log('\n--- Instagram Caption ---\n' + captions.instagramCaption);
    console.log('\n--- YouTube Başlık ---\n' + captions.youtubeTitle);
    console.log('\n--- YouTube Açıklama ---\n' + captions.youtubeDescription);
    return;
  }

  ensureDir(TMP_DIR);

  try {
    let attempts = 0;

    while (attempts < config.maxVideoAttempts) {
      while (state.cursor < queue.length && handledIds.has(queue[state.cursor].id)) {
        state.cursor++;
      }

      if (state.cursor >= queue.length) {
        writeState(state);
        console.log('Kuyruktaki tüm videolar tamamlandı! Yeni videolar için tekrar indeksleyin.');
        return;
      }

      const item = queue[state.cursor];
      state.cursor++;
      attempts++;

      console.log(`\n[${attempts}/${config.maxVideoAttempts}] Seçilen video: ${item.name} (${item.id})`);

      const rawPath = path.join(TMP_DIR, `video_${attempts}${sanitizeExt(item.name)}`);
      try {
        console.log('Drive üzerinden indiriliyor...');
        await downloadDriveFile(item.id, rawPath, config);
      } catch (err) {
        console.warn(`İndirme hatası, atlanıyor: ${err.message}`);
        appendLog(SKIPPED_LOG_PATH, {
          fileId: item.id,
          fileName: item.name,
          skippedAt: new Date().toISOString(),
          reason: `download_error: ${err.message}`,
        });
        state.totalSkipped++;
        writeState(state);
        cleanTmpDir();
        ensureDir(TMP_DIR);
        continue;
      }

      const prepared = await prepareVideoIfNeeded(rawPath, config);
      if (!prepared.ok) {
        console.warn(`Video uygun değil, atlanıyor: ${prepared.reason}`);
        appendLog(SKIPPED_LOG_PATH, {
          fileId: item.id,
          fileName: item.name,
          skippedAt: new Date().toISOString(),
          reason: prepared.reason,
        });
        state.totalSkipped++;
        writeState(state);
        cleanTmpDir();
        ensureDir(TMP_DIR);
        continue;
      }

      const sizeMb = (prepared.info.sizeBytes / (1024 * 1024)).toFixed(2);
      const durText = prepared.info.duration ? `${prepared.info.duration.toFixed(1)}s` : 'bilinmiyor';
      console.log(
        `Video hazır: ${sizeMb} MB, süre: ${durText}, dönüştürme: ${prepared.converted ? 'evet (uyumluluk)' : 'hayır (olduğu gibi)'}`
      );

      const captions = generateCaptionPackage(state.recentCaptionIndexes);
      const result = {
        fileId: item.id,
        fileName: item.name,
        postedAt: new Date().toISOString(),
        platforms: targetPlatforms,
        instagram: null,
        youtube: null,
      };

      let anySuccess = false;
      let anyError = false;

      if (targetPlatforms.includes('instagram')) {
        try {
          console.log('Instagram Reels yükleniyor...');
          const igRes = await publishInstagramReel({
            filePath: prepared.filePath,
            caption: captions.instagramCaption,
            config,
          });
          result.instagram = { ok: true, ...igRes };
          anySuccess = true;
          console.log(`Instagram OK! Media ID: ${igRes.mediaId}`);
        } catch (err) {
          anyError = true;
          result.instagram = { ok: false, error: err.message };
          console.error(`Instagram HATA: ${err.message}`);
        }
      }

      if (targetPlatforms.includes('youtube')) {
        try {
          console.log('YouTube Shorts yükleniyor...');
          const ytRes = await uploadYouTubeShort({
            filePath: prepared.filePath,
            title: captions.youtubeTitle,
            description: captions.youtubeDescription,
            tags: captions.youtubeTags,
            config,
          });
          result.youtube = { ok: true, ...ytRes };
          anySuccess = true;
          console.log(`YouTube OK! ${ytRes.url} (${ytRes.privacyStatus})`);
        } catch (err) {
          anyError = true;
          result.youtube = { ok: false, error: err.message };
          console.error(`YouTube HATA: ${err.message}`);
        }
      }

      if (anySuccess) {
        appendLog(POSTED_LOG_PATH, result);
        state.totalPosted++;
        state.recentCaptionIndexes = captions.updatedRecent;
        state.lastPost = result;
        writeState(state);

        if (anyError) {
          console.warn('Uyarı: Platformlardan biri başarılı oldu, diğeri hata verdi. Detaylar loglara yazıldı.');
        }
        return;
      }

      // Tum hedef platformlar basarisiz olduysa videoyu skipped olarak kaydetme, hata ile cik
      // (token suresi dolmus veya API kotasi dolmus olabilir; state.cursor geri alinir)
      state.cursor--;
      writeState(state);
      throw new Error('Hiçbir platforma yükleme yapılamadı. Kimlik bilgilerini ve API kotalarını kontrol edin.');
    }

    throw new Error(`${config.maxVideoAttempts} denemede uygun video bulunamadı.`);
  } finally {
    cleanTmpDir();
  }
}

main().catch((err) => {
  console.error('Çalıştırma hatası:', err.message);
  process.exit(1);
});
