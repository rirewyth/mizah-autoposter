import fs from 'node:fs';

function requireInstagramCredentials(config) {
  const missing = [];
  if (!config.igUserId) missing.push('IG_USER_ID');
  if (!config.igAccessToken) missing.push('IG_ACCESS_TOKEN');
  if (missing.length > 0) {
    throw new Error(`Eksik Instagram kimlik bilgileri: ${missing.join(', ')}`);
  }
}

async function graphRequest(endpoint, config, { method = 'GET', params = {} } = {}) {
  const baseUrl = `https://graph.facebook.com/${config.graphApiVersion}`;
  const url = new URL(`${baseUrl}${endpoint}`);
  const form = new URLSearchParams();
  form.set('access_token', config.igAccessToken);

  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      form.set(k, String(v));
    }
  }

  let res;
  if (method === 'GET') {
    for (const [k, v] of form.entries()) url.searchParams.set(k, v);
    res = await fetch(url);
  } else {
    res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  }

  const data = await res.json();
  if (!res.ok || data.error) {
    const msg = data.error?.message || `HTTP ${res.status}`;
    const code = data.error?.code ? ` [kod ${data.error.code}]` : '';
    throw new Error(`Meta Graph API hatası${code}: ${msg}`);
  }
  return data;
}

async function waitForContainer(creationId, config, maxAttempts = 45) {
  for (let i = 0; i < maxAttempts; i++) {
    const info = await graphRequest(`/${creationId}`, config, {
      params: { fields: 'status_code,status' },
    });

    if (info.status_code === 'FINISHED') return;
    if (info.status_code === 'ERROR' || info.status_code === 'EXPIRED') {
      throw new Error(`Instagram medya işleme başarısız (${info.status_code}): ${info.status || ''}`);
    }

    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error('Instagram medya işleme zaman aşımına uğradı.');
}

export async function checkInstagramAccount(config) {
  requireInstagramCredentials(config);
  return graphRequest(`/${config.igUserId}`, config, {
    params: { fields: 'id,username,media_count' },
  });
}

export async function getInstagramQuota(config) {
  requireInstagramCredentials(config);
  const res = await graphRequest(`/${config.igUserId}/content_publishing_limit`, config, {
    params: { fields: 'config,quota_usage' },
  });
  const entry = Array.isArray(res.data) ? res.data[0] : null;
  const total = Number(entry?.config?.quota_total ?? 50);
  const used = Number(entry?.quota_usage ?? 0);
  return {
    total,
    used,
    remaining: Math.max(0, total - used),
  };
}

export async function findInstagramAccounts(config) {
  if (!config.igAccessToken) {
    throw new Error('IG_ACCESS_TOKEN tanımlı değil.');
  }

  const results = [];
  try {
    const mePage = await graphRequest('/me', config, {
      params: { fields: 'id,name,instagram_business_account{id,username}' },
    });
    if (mePage.instagram_business_account) {
      results.push({
        pageId: mePage.id,
        pageName: mePage.name,
        igId: mePage.instagram_business_account.id,
        igUsername: mePage.instagram_business_account.username || '',
      });
      return results;
    }
  } catch {
    // /me bir kullanici token'iysa /me/accounts'a dus
  }

  const pages = await graphRequest('/me/accounts', config, {
    params: { fields: 'id,name,instagram_business_account{id,username}' },
  });

  const list = Array.isArray(pages.data) ? pages.data : [];
  for (const p of list) {
    results.push({
      pageId: p.id,
      pageName: p.name,
      igId: p.instagram_business_account?.id || null,
      igUsername: p.instagram_business_account?.username || null,
    });
  }
  return results;
}

/**
 * Meta Resumable Upload API (rupload.facebook.com) ile yerel MP4 dosyasini
 * harici sunucu / S3 / R2 gerektirmeden dogrudan Instagram Reels olarak yayinlar.
 */
export async function publishInstagramReel({ filePath, caption, config }) {
  requireInstagramCredentials(config);

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;

  // 1) Resumable container baslat
  const container = await graphRequest(`/${config.igUserId}/media`, config, {
    method: 'POST',
    params: {
      media_type: 'REELS',
      upload_type: 'resumable',
      caption: caption || '',
      share_to_feed: config.igShareToFeed ? 'true' : 'false',
    },
  });

  const creationId = container.id;
  const uploadUri =
    container.uri ||
    `https://rupload.facebook.com/ig-api-upload/${config.graphApiVersion}/${creationId}`;

  // 2) Video binary icerigini rupload.facebook.com'a yukle
  const videoBuffer = fs.readFileSync(filePath);
  const uploadRes = await fetch(uploadUri, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${config.igAccessToken}`,
      offset: '0',
      file_size: String(fileSize),
      'Content-Type': 'application/octet-stream',
    },
    body: videoBuffer,
  });

  const uploadText = await uploadRes.text();
  let uploadData = {};
  try {
    uploadData = JSON.parse(uploadText);
  } catch {
    uploadData = { raw: uploadText };
  }

  if (!uploadRes.ok || uploadData.success === false || uploadData.error) {
    const msg =
      uploadData.error?.message ||
      uploadData.message ||
      uploadData.debug_info?.message ||
      `HTTP ${uploadRes.status}: ${uploadText.slice(0, 200)}`;
    throw new Error(`Instagram video yükleme hatası: ${msg}`);
  }

  // 3) Meta tarafinda islenmesini bekle
  await waitForContainer(creationId, config);

  // 4) Yayinla
  const published = await graphRequest(`/${config.igUserId}/media_publish`, config, {
    method: 'POST',
    params: { creation_id: creationId },
  });

  return {
    mediaId: published.id,
    creationId,
  };
}
