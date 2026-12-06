import fs from 'node:fs';
import path from 'node:path';
import { TMP_DIR, ensureDir, getConfig } from '../src/config.mjs';
import { generateCaptionPackage } from '../src/captions.mjs';
import { checkDriveFolder, downloadDriveFile } from '../src/drive.mjs';
import {
  checkInstagramAccount,
  findInstagramAccounts,
  getInstagramQuota,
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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
      const quota = await getInstagramQuota(config);
      console.log(
        `Instagram        : OK -> @${ig.username} (ID: ${ig.id}, gönderi: ${ig.media_count}, 24s kota: ${quota.used}/${quota.total})`
      );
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

async function fetchNextValidVideo(queue, state, handledIds, config, slotLabel) {
  let attempts = 0;

  while (attempts < config.maxVideoAttempts) {
    while (state.cursor < queue.length && handledIds.has(queue[state.cursor].id)) {
      state.cursor++;
    }

    if (state.cursor >= queue.length) {
      writeState(state);
      return { exhausted: true };
    }

    const item = queue[state.cursor];
    state.cursor++;
    attempts++;

    console.log(`\n${slotLabel} [deneme ${attempts}/${config.maxVideoAttempts}] Seçilen video: ${item.name} (${item.id})`);

    cleanTmpDir();
    ensureDir(TMP_DIR);
    const rawPath = path.join(TMP_DIR, `video_${Date.now()}${sanitizeExt(item.name)}`);

    try {
      await downloadDriveFile(item.id, rawPath, config);
    } catch (err) {
      console.warn(`İndirme hatası, atlanıyor: ${err.message}`);
      appendLog(SKIPPED_LOG_PATH, {
        fileId: item.id,
        fileName: item.name,
        skippedAt: new Date().toISOString(),
        reason: `download_error: ${err.message}`,
      });
      handledIds.add(item.id);
      state.totalSkipped++;
      writeState(state);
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
      handledIds.add(item.id);
      state.totalSkipped++;
      writeState(state);
      continue;
    }

    const sizeMb = (prepared.info.sizeBytes / (1024 * 1024)).toFixed(2);
    const durText = prepared.info.duration ? `${prepared.info.duration.toFixed(1)}s` : 'bilinmiyor';
    console.log(
      `Video hazır: ${sizeMb} MB, süre: ${durText}, dönüştürme: ${prepared.converted ? 'evet (uyumluluk)' : 'hayır (olduğu gibi)'}`
    );

    return { exhausted: false, item, prepared };
  }

  throw new Error(`${config.maxVideoAttempts} denemede uygun video bulunamadı.`);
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

  let igBudget = targetPlatforms.includes('instagram')
    ? Number(values['ig-count'] ?? values.count ?? config.igPostsPerRun)
    : 0;
  let ytBudget = targetPlatforms.includes('youtube')
    ? Number(values['yt-count'] ?? (values.count ? Math.min(Number(values.count), config.ytPostsPerRun) : config.ytPostsPerRun))
    : 0;

  if (!Number.isFinite(igBudget) || igBudget < 0) igBudget = 0;
  if (!Number.isFinite(ytBudget) || ytBudget < 0) ytBudget = 0;

  const totalBatch = Math.max(igBudget, ytBudget);
  if (totalBatch === 0) {
    console.log('Paylaşılacak video sayısı 0 olarak ayarlandı, çıkılıyor.');
    return;
  }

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
    console.log(`Hedef plan        : IG=${igBudget} video, YouTube=${ytBudget} video (toplam ${totalBatch} slot)`);
    console.log('İlk sıradaki video:', nextVideo);
    console.log('\n--- Örnek Instagram Caption ---\n' + captions.instagramCaption);
    console.log('\n--- Örnek YouTube Başlık ---\n' + captions.youtubeTitle);
    return;
  }

  // Instagram 24 saatlik canli kotayi kontrol et ki 2207042 hatasina carpmayalim
  if (igBudget > 0) {
    try {
      const quota = await getInstagramQuota(config);
      console.log(`Instagram 24 saatlik canlı kota: ${quota.used}/${quota.total} (kalan: ${quota.remaining})`);
      // Guvenlik payi olarak 1 slot birak (99/100)
      const safeRemaining = Math.max(0, quota.remaining - 1);
      if (igBudget > safeRemaining) {
        console.log(`IG hedefi canlı kotaya göre güncellendi: ${igBudget} -> ${safeRemaining}`);
        igBudget = safeRemaining;
      }
    } catch (err) {
      console.warn(`Instagram kota sorgusu başarısız (devam ediliyor): ${err.message}`);
    }
  }

  const effectiveBatch = Math.max(igBudget, ytBudget);
  if (effectiveBatch === 0) {
    console.log('Instagram günlük kotası dolu ve YouTube hedefi 0 — bir sonraki saatte tekrar denenecek.');
    return;
  }

  console.log(`\n=== Toplu Paylaşım Başlıyor: IG=${igBudget}, YouTube=${ytBudget} ===`);

  let igPosted = 0;
  let ytPosted = 0;
  let igQuotaHit = false;
  let ytQuotaHit = false;
  let totalSuccessSlots = 0;

  try {
    for (let slot = 1; slot <= effectiveBatch; slot++) {
      const wantIg = !igQuotaHit && igPosted < igBudget;
      const wantYt = !ytQuotaHit && ytPosted < ytBudget;
      if (!wantIg && !wantYt) break;

      const slotPlatforms = [];
      if (wantIg) slotPlatforms.push('instagram');
      if (wantYt) slotPlatforms.push('youtube');

      const fetched = await fetchNextValidVideo(
        queue,
        state,
        handledIds,
        config,
        `[Slot ${slot}/${effectiveBatch} -> ${slotPlatforms.join('+')}]`
      );

      if (fetched.exhausted) {
        console.log('Kuyruktaki tüm videolar tamamlandı!');
        break;
      }

      const { item, prepared } = fetched;
      const captions = generateCaptionPackage(state.recentCaptionIndexes);
      const result = {
        fileId: item.id,
        fileName: item.name,
        postedAt: new Date().toISOString(),
        platforms: slotPlatforms,
        instagram: null,
        youtube: null,
      };

      let anySuccess = false;

      if (wantIg) {
        try {
          console.log('Instagram Reels yükleniyor...');
          const igRes = await publishInstagramReel({
            filePath: prepared.filePath,
            caption: captions.instagramCaption,
            config,
          });
          result.instagram = { ok: true, ...igRes };
          igPosted++;
          anySuccess = true;
          console.log(`Instagram OK (${igPosted}/${igBudget})! Media ID: ${igRes.mediaId}`);
        } catch (err) {
          result.instagram = { ok: false, error: err.message };
          console.error(`Instagram HATA: ${err.message}`);
          if (/limit|quota|2207042|too many/i.test(err.message)) {
            console.warn('Instagram günlük yayınlama limitine ulaşıldı, bu çalıştırmada IG durduruluyor.');
            igQuotaHit = true;
          }
        }
      }

      if (wantYt) {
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
          ytPosted++;
          anySuccess = true;
          console.log(`YouTube OK (${ytPosted}/${ytBudget})! ${ytRes.url} (${ytRes.privacyStatus})`);
        } catch (err) {
          result.youtube = { ok: false, error: err.message };
          console.error(`YouTube HATA: ${err.message}`);
          if (/quota|uploadLimitExceeded|exceeded/i.test(err.message)) {
            console.warn('YouTube günlük yükleme kotası doldu, bu çalıştırmada YouTube durduruluyor.');
            ytQuotaHit = true;
          }
        }
      }

      if (anySuccess) {
        totalSuccessSlots++;
        handledIds.add(item.id);
        appendLog(POSTED_LOG_PATH, result);
        state.totalPosted++;
        state.recentCaptionIndexes = captions.updatedRecent;
        state.lastPost = result;
        writeState(state);
      } else {
        // Iki platform da hata verdiyse (ve kota degilse) sonraki slota gecmeden durumu kaydet
        state.cursor--;
        writeState(state);
        if (igQuotaHit && (!wantYt || ytQuotaHit)) break;
        if (ytQuotaHit && (!wantIg || igQuotaHit)) break;
      }

      cleanTmpDir();

      // Paylasimlar arasi kisa nefes (Meta rate-limit dostu)
      if (slot < effectiveBatch && ((!igQuotaHit && igPosted < igBudget) || (!ytQuotaHit && ytPosted < ytBudget))) {
        await sleep(5000);
      }
    }

    console.log(`\n=== Çalıştırma Özeti: IG=${igPosted}/${igBudget}, YouTube=${ytPosted}/${ytBudget} ===`);
    if (totalSuccessSlots === 0 && !igQuotaHit && !ytQuotaHit) {
      throw new Error('Bu çalıştırmada hiçbir video paylaşılamadı.');
    }
  } finally {
    cleanTmpDir();
  }
}

main().catch((err) => {
  console.error('Çalıştırma hatası:', err.message);
  process.exit(1);
});
