import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT_DIR, getConfig } from '../src/config.mjs';

const PORT = 3333;
const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;

const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];
const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

function buildAuthUrl(clientId, scopes, state) {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', scopes.join(' '));
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('state', state);
  return u.toString();
}

function saveEnvKey(key, value) {
  const envPath = path.join(ROOT_DIR, '.env');
  let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const regex = new RegExp(`^${key}=.*`, 'm');
  if (regex.test(envContent)) {
    envContent = envContent.replace(regex, `${key}=${value}`);
  } else {
    envContent = `${envContent.trimEnd()}\n${key}=${value}\n`;
  }
  fs.writeFileSync(envPath, envContent, 'utf8');
}

async function main() {
  const config = getConfig();
  if (!config.googleClientId || !config.googleClientSecret) {
    console.error('Hata: Önce .env dosyasına GOOGLE_CLIENT_ID ve GOOGLE_CLIENT_SECRET yazın.');
    process.exit(1);
  }

  const driveUrl = buildAuthUrl(config.googleClientId, DRIVE_SCOPES, 'drive');
  const ytUrl = buildAuthUrl(config.googleClientId, YOUTUBE_SCOPES, 'youtube');

  const done = { drive: false, youtube: false };

  console.log('\n=== Google Drive & YouTube Ayrı Yetkilendirme (Marka Hesabı Uyumlu) ===\n');
  console.log('1) GOOGLE DRIVE YETKİLENDİRME LİNKİ (Kişisel Gmail hesabını seç):');
  console.log(driveUrl);
  console.log('\n2) YOUTUBE YETKİLENDİRME LİNKİ (Shorts atacağın YouTube kanalını / Marka Hesabını seç):');
  console.log(ytUrl);
  console.log('\nİki linkten onay bekleniyor...\n');

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
      if (reqUrl.pathname !== '/oauth2callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const state = reqUrl.searchParams.get('state') || 'drive';
      const error = reqUrl.searchParams.get('error');
      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h2>Yetkilendirme iptal edildi (${state}): ${error}</h2>`);
        return;
      }

      const code = reqUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Code parametresi eksik.');
        return;
      }

      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: config.googleClientId,
          client_secret: config.googleClientSecret,
          redirect_uri: REDIRECT_URI,
          grant_type: 'authorization_code',
        }).toString(),
      });

      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.refresh_token) {
        console.error(`Token alınamadı (${state}):`, tokenData);
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h2>Refresh token alınamadı (${state}). Terminale bakın.</h2>`);
        return;
      }

      const envKey = state === 'youtube' ? 'YOUTUBE_REFRESH_TOKEN' : 'GOOGLE_DRIVE_REFRESH_TOKEN';
      saveEnvKey(envKey, tokenData.refresh_token);
      done[state] = true;

      console.log(`BAŞARILI! ${envKey} otomatik olarak .env dosyasına kaydedildi.`);

      const remaining = !done.drive ? 'Google Drive' : !done.youtube ? 'YouTube' : null;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        remaining
          ? `<h2>${envKey} kaydedildi!</h2><p>Şimdi sohbete dönüp <b>${remaining}</b> linkine tıkla.</p>`
          : `<h2>Tebrikler! Hem Google Drive hem YouTube token'ları .env dosyasına kaydedildi.</h2><p>Bu sekmeyi kapatabilirsin.</p>`
      );

      if (done.drive && done.youtube) {
        console.log('\nHER İKİ TOKEN DA KAYDEDİLDİ! Sunucu kapatılıyor.');
        server.close();
      }
    } catch (err) {
      console.error('Hata:', err);
      res.writeHead(500);
      res.end('Server error');
    }
  });

  server.listen(PORT);
}

main();
