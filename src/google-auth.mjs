const tokenCache = new Map();

export function requireGoogleCredentials(config, service = 'default') {
  const missing = [];
  if (!config.googleClientId) missing.push('GOOGLE_CLIENT_ID');
  if (!config.googleClientSecret) missing.push('GOOGLE_CLIENT_SECRET');

  const refreshToken =
    service === 'drive'
      ? config.googleDriveRefreshToken
      : service === 'youtube'
        ? config.youtubeRefreshToken
        : config.googleRefreshToken;

  if (!refreshToken) {
    if (service === 'drive') {
      missing.push('GOOGLE_DRIVE_REFRESH_TOKEN (veya GOOGLE_REFRESH_TOKEN)');
    } else if (service === 'youtube') {
      missing.push('YOUTUBE_REFRESH_TOKEN (veya GOOGLE_REFRESH_TOKEN)');
    } else {
      missing.push('GOOGLE_REFRESH_TOKEN');
    }
  }

  if (missing.length > 0) {
    throw new Error(`Eksik Google kimlik bilgileri: ${missing.join(', ')}`);
  }
  return refreshToken;
}

export async function getGoogleAccessToken(config, { service = 'default', forceRefresh = false } = {}) {
  const refreshToken = requireGoogleCredentials(config, service);
  const cacheKey = `${service}:${refreshToken.slice(0, 12)}`;

  const now = Date.now();
  const cached = tokenCache.get(cacheKey);
  if (!forceRefresh && cached && now < cached.expiresAt - 60_000) {
    return cached.accessToken;
  }

  const form = new URLSearchParams({
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    const detail = data.error_description || data.error || `HTTP ${res.status}`;
    throw new Error(`Google OAuth (${service}) token yenileme hatası: ${detail}`);
  }

  tokenCache.set(cacheKey, {
    accessToken: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600) * 1000,
  });
  return data.access_token;
}
