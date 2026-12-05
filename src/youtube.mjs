import fs from 'node:fs';
import { getGoogleAccessToken } from './google-auth.mjs';

const YT_API = 'https://www.googleapis.com/youtube/v3';
const YT_UPLOAD_API = 'https://www.googleapis.com/upload/youtube/v3/videos';

export async function checkYouTubeChannel(config) {
  const token = await getGoogleAccessToken(config, { service: 'youtube' });
  const url = new URL(`${YT_API}/channels`);
  url.searchParams.set('part', 'snippet,statistics');
  url.searchParams.set('mine', 'true');

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(`YouTube API hatası: ${data.error?.message || `HTTP ${res.status}`}`);
  }

  const channel = Array.isArray(data.items) ? data.items[0] : null;
  if (!channel) {
    throw new Error('Bu Google hesabına bağlı YouTube kanalı bulunamadı.');
  }

  return {
    id: channel.id,
    title: channel.snippet?.title || '',
    subscribers: channel.statistics?.subscriberCount || '0',
    videoCount: channel.statistics?.videoCount || '0',
  };
}

export async function uploadYouTubeShort({ filePath, title, description, tags = [], config }) {
  const token = await getGoogleAccessToken(config, { service: 'youtube' });
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;

  const metadata = {
    snippet: {
      title,
      description,
      tags,
      categoryId: '23', // Comedy (Komedi)
      defaultLanguage: 'tr',
      defaultAudioLanguage: 'tr',
    },
    status: {
      privacyStatus: config.ytPrivacyStatus || 'public',
      selfDeclaredMadeForKids: false,
    },
  };

  // 1) Resumable upload oturumu baslat
  const initUrl = new URL(YT_UPLOAD_API);
  initUrl.searchParams.set('uploadType', 'resumable');
  initUrl.searchParams.set('part', 'snippet,status');

  const initRes = await fetch(initUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(fileSize),
      'X-Upload-Content-Type': 'video/mp4',
    },
    body: JSON.stringify(metadata),
  });

  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    throw new Error(`YouTube yükleme başlatılamadı (HTTP ${initRes.status}): ${errText.slice(0, 300)}`);
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('YouTube API yükleme URL (Location) başlığını döndürmedi.');
  }

  // 2) Video dosyasini PUT ile gonder
  const videoBuffer = fs.readFileSync(filePath);
  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Length': String(fileSize),
      'Content-Type': 'video/mp4',
    },
    body: videoBuffer,
  });

  const uploadData = await uploadRes.json().catch(() => ({}));
  if (!uploadRes.ok || !uploadData.id) {
    const msg = uploadData.error?.message || `HTTP ${uploadRes.status}`;
    throw new Error(`YouTube video yükleme hatası: ${msg}`);
  }

  return {
    videoId: uploadData.id,
    url: `https://youtube.com/shorts/${uploadData.id}`,
    privacyStatus: uploadData.status?.privacyStatus || config.ytPrivacyStatus,
  };
}
