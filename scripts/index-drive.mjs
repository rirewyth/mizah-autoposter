import { getConfig } from '../src/config.mjs';
import { checkDriveFolder, listAllVideosInFolder } from '../src/drive.mjs';
import { readHandledIds, readState, writeQueue, writeState } from '../src/store.mjs';

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function main() {
  const config = getConfig();
  const folder = await checkDriveFolder(config.gdriveFolderId, config);
  console.log(`Google Drive klasörü taranıyor: "${folder.name}" (${folder.id})...`);

  const startedAt = Date.now();
  const allVideos = await listAllVideosInFolder(config.gdriveFolderId, config);
  const handledIds = readHandledIds();
  const maxBytes = config.maxFileSizeMb * 1024 * 1024;

  const filtered = [];
  let alreadyHandledCount = 0;
  let oversizedCount = 0;

  for (const v of allVideos) {
    if (handledIds.has(v.id)) {
      alreadyHandledCount++;
      continue;
    }
    if (v.size > 0 && v.size > maxBytes) {
      oversizedCount++;
      continue;
    }
    filtered.push({ id: v.id, name: v.name });
  }

  shuffleInPlace(filtered);
  writeQueue(filtered);

  const state = readState();
  state.cursor = 0;
  state.totalIndexed = filtered.length;
  state.indexedAt = new Date().toISOString();
  writeState(state);

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('\n=== İndeksleme Tamamlandı ===');
  console.log(`Toplam bulunan video     : ${allVideos.length.toLocaleString('tr-TR')}`);
  console.log(`Daha önce işlenen (atlandı): ${alreadyHandledCount.toLocaleString('tr-TR')}`);
  console.log(`Boyut limiti üstü (> ${config.maxFileSizeMb}MB): ${oversizedCount.toLocaleString('tr-TR')}`);
  console.log(`Kuyruğa alınan (karışık) : ${filtered.length.toLocaleString('tr-TR')}`);
  console.log(`Süre                     : ${elapsedSec} saniye`);
}

main().catch((err) => {
  console.error('İndeksleme hatası:', err.message);
  process.exit(1);
});
