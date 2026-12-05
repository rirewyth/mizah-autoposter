# Mizah Autoposter (Google Drive 100K -> Instagram Reels + YouTube Shorts)

Google Drive klasöründeki 100.000+ videoyu tek seferde indeksleyip karıştıran, hiçbir harici sunucu veya ücretli depolama gerektirmeden **GitHub Actions** üzerinden günde belirlenen saatlerde hem **Instagram Reels** hem **YouTube Shorts** olarak otomatik paylaşan sıfır bağımlılıklı Node.js sistemi.

## Özellikler
- **Sıfır ek sunucu / S3 / R2 maliyeti:** Instagram için Meta'nın resmi **Resumable Upload (`rupload.facebook.com`)**, YouTube için resmi **YouTube Data API v3 Resumable Upload** kullanılır.
- **100K+ video dostu:** Tüm arşiv tek seferde taranıp sıkıştırılmış `data/video-queue.txt.gz` dosyasına karıştırılarak kaydedilir. Her paylaşımda sadece küçük `data/state.json` ve tek satırlık log güncellenir — aynı video asla 2 kez atılmaz.
- **Olduğu gibi yükler (watermark yok):** Video zaten Reels/Shorts uyumlu MP4 (H.264/AAC) ise hiç yeniden kodlamadan orijinal kalitede yükler. Sadece uyumsuz format/codec (`.webm`, `.mkv`, HEVC vb.) çıkarsa sessizce uyumlu MP4'e çevirir. Bozuk veya çok uzun videoları otomatik atlayıp sıradakine geçer.
- **Otomatik Türkçe mizah açıklamaları:** 48+ farklı Türkçe mizah başlığı/açıklaması ve her seferinde değişen etiket kombinasyonları üretir; son 30 paylaşımda aynı açıklamayı tekrar etmez.
- **Tek Google OAuth:** Hem Google Drive hem YouTube için tek bir `GOOGLE_REFRESH_TOKEN` yeterlidir.

---

## Kurulum (Adım Adım)

### 1) Ayrı Bir Private GitHub Reposu Oluştur
Bu klasör (`mizah-autoposter`) tamamen bağımsızdır. GitHub'da **Private (Gizli)** yeni bir repo aç ve sadece bu klasörün içeriğini oraya push'la:

```bash
cd mizah-autoposter
git init
git add .
git commit -m "init: mizah autoposter"
git branch -M main
git remote add origin https://github.com/KULLANICI_ADIN/mizah-autoposter.git
git push -u origin main
```

> Private repolarda GitHub Actions aylık **2.000 dakika ücretsizdir**. Günde 4 paylaşım ayda ~150–200 dakika civarı harcar, yani tamamen ücretsiz çalışır.

---

### 2) Google Cloud Kurulumu (Drive + YouTube Tek Seferde)
1. [Google Cloud Console](https://console.cloud.google.com/) üzerinde yeni bir proje aç.
2. **APIs & Services -> Library** bölümünden şu iki API'yi etkinleştir:
   - **Google Drive API**
   - **YouTube Data API v3**
3. **OAuth consent screen**:
   - External seçip uygulama adı ve kendi mailini gir.
   - Scopes kısmına `drive.readonly`, `youtube.upload`, `youtube.readonly` ekle.
   - **ÖNEMLİ:** Refresh token'ın 7 günde bir düşmemesi için OAuth Consent Screen durumunu **Publish App (In Production)** yap.
4. **Credentials -> Create Credentials -> OAuth client ID**:
   - Application type: **Web application**
   - Authorized redirect URIs kısmına şunu ekle:
     `http://localhost:3333/oauth2callback`
   - Oluşan `Client ID` ve `Client Secret` değerlerini kopyala.
5. Bilgisayarında `.env.example` dosyasını `.env` olarak kopyala, `GOOGLE_CLIENT_ID` ve `GOOGLE_CLIENT_SECRET` alanlarını doldurup tek seferlik şu komutu çalıştır:
   ```bash
   npm run google-auth
   ```
   Çıkan linke tarayıcıdan girip Drive + YouTube hesabınla onay ver. Terminalde sana `GOOGLE_REFRESH_TOKEN` verecek.
6. **Drive Klasör ID'si:** Videoların olduğu klasörü Google Drive'da aç. Adres çubuğundaki `.../folders/<BURADAKİ_KISIM>` senin `GDRIVE_FOLDER_ID` değerindir.

> **YouTube Public Notu:** Google Cloud'da yeni açılan doğrulanmamış projelerde YouTube API yüklemeleri başlangıçta otomatik `private` (özel) olarak kilitlenebilir. Direkt `public` yayınlamak için Google Cloud'un ücretsiz **YouTube API Compliance Audit** formunu bir kez doldurman gerekir.

---

### 3) Instagram Kurulumu (Meta Graph API)
1. Instagram mizah hesabının **Profesyonel (İşletme veya İçerik Üreticisi)** olduğundan ve bir **Facebook Sayfasına** bağlı olduğundan emin ol.
2. [Meta for Developers](https://developers.facebook.com/) üzerinden `instagram_basic` ve `instagram_content_publish` izinli **Uzun Ömürlü Token** (veya hiç süresi dolmayan **Business Manager System User Token**) al.
3. `.env` içine `IG_ACCESS_TOKEN` yazıp hesap ID'ni tek komutla bulabilirsin:
   ```bash
   npm run find-ig
   ```
   Çıkan `IG_USER_ID` değerini not et.

---

### 4) Bağlantıları Lokal Test Et (Opsiyonel ama Önerilen)
`.env` dosyanı doldurduktan sonra:
```bash
npm run check
```
Drive klasörü, Instagram hesabı ve YouTube kanalı `OK` diyorsa her şey hazır!

---

### 5) GitHub Secrets Ekle
GitHub reponda **Settings -> Secrets and variables -> Actions -> New repository secret** kısmına şu 6 değeri ekle:

| Secret Adı | Açıklama |
|---|---|
| `GOOGLE_CLIENT_ID` | Google Cloud OAuth Client ID |
| `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth Client Secret |
| `GOOGLE_REFRESH_TOKEN` | `npm run google-auth` ile aldığın token |
| `GDRIVE_FOLDER_ID` | 100k videonun olduğu Drive klasör ID'si |
| `IG_USER_ID` | Instagram İşletme/İçerik Üreticisi hesap ID'si |
| `IG_ACCESS_TOKEN` | Meta Graph API Access Token |

---

### 6) 100K Videoyu İndeksle ve Başlat!
1. GitHub reponda **Actions** sekmesine gir.
2. Soldan **Google Drive 100K Video İndeksle** iş akışını seç -> **Run workflow** butonuna bas.
   - Tüm klasör ve alt klasörleri tarayıp karıştırır, `data/video-queue.txt.gz` olarak repoya kaydeder.
3. Ardından **Mizah Auto-Post (IG Reels + YT Shorts)** iş akışını seçip önce `dry_run: true` ile test edebilir, sonra otomatik programa bırakabilirsin!

## Paylaşım Saatlerini Değiştirme
Varsayılan olarak Türkiye saatiyle günde 4 video atar: **12:30, 17:00, 20:30, 23:00**.
Saatleri veya günlük adedi değiştirmek için `.github/workflows/autopost.yml` içindeki `cron` satırlarını düzenlemen yeterlidir (GitHub Actions UTC saatini kullanır, Türkiye = UTC+3).

> **Günlük Limit Notu:** YouTube Data API ücretsiz kotası günde **10.000 birimdir** ve 1 video yükleme **1.600 birim** harcar. Bu nedenle günde en fazla **6 YouTube Shorts** ücretsiz atılabilir (4/gün hem güvenli hem kota dostudur).
