import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function checkFfmpegAvailable() {
  try {
    await execFileAsync('ffprobe', ['-version']);
    await execFileAsync('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
}

export async function probeVideo(filePath) {
  const stat = fs.statSync(filePath);
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);

  const data = JSON.parse(stdout);
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const formatName = String(data.format?.format_name || '');
  const duration = Number(data.format?.duration || videoStream?.duration || 0);

  return {
    sizeBytes: stat.size,
    sizeMb: stat.size / (1024 * 1024),
    duration,
    formatName,
    hasVideo: Boolean(videoStream),
    videoCodec: videoStream?.codec_name || null,
    pixFmt: videoStream?.pix_fmt || null,
    width: Number(videoStream?.width || 0),
    height: Number(videoStream?.height || 0),
    hasAudio: Boolean(audioStream),
    audioCodec: audioStream?.codec_name || null,
  };
}

export function validateVideoInfo(info, config) {
  if (!info.hasVideo) {
    return { ok: false, reason: 'Video akışı bulunamadı (bozuk veya sadece ses dosyası).' };
  }
  if (info.sizeBytes < 10 * 1024) {
    return { ok: false, reason: `Dosya çok küçük (${info.sizeBytes} byte).` };
  }
  if (info.sizeMb > config.maxFileSizeMb) {
    return {
      ok: false,
      reason: `Dosya boyutu limiti aşıyor (${info.sizeMb.toFixed(1)} MB > ${config.maxFileSizeMb} MB).`,
    };
  }
  if (!Number.isFinite(info.duration) || info.duration < config.minDurationSec) {
    return {
      ok: false,
      reason: `Video süresi çok kısa (${info.duration.toFixed(1)}s < ${config.minDurationSec}s).`,
    };
  }
  if (info.duration > config.maxDurationSec) {
    return {
      ok: false,
      reason: `Video süresi limiti aşıyor (${info.duration.toFixed(1)}s > ${config.maxDurationSec}s).`,
    };
  }
  return { ok: true };
}

function isInstagramReadyMp4(info, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const isMp4Container = ext === '.mp4' && info.formatName.includes('mp4');
  const isH264 = info.videoCodec === 'h264';
  const isSafePixFmt = !info.pixFmt || info.pixFmt === 'yuv420p';
  const isSafeAudio = !info.hasAudio || info.audioCodec === 'aac';
  return isMp4Container && isH264 && isSafePixFmt && isSafeAudio;
}

/**
 * Video zaten Instagram Reels & YouTube Shorts uyumlu MP4 (H.264/AAC) ise
 * hic dokunmadan oldugu gibi dondurur.
 * Sadece uyumsuz format/codec (mkv, webm, hevc, vp9 vb.) varsa kayipsiza yakin
 * sekilde uyumlu MP4'e cevirir (watermark veya icerik degisikligi yapmaz).
 */
export async function prepareVideoIfNeeded(inputPath, config) {
  const hasFfmpeg = await checkFfmpegAvailable();
  if (!hasFfmpeg) {
    const stat = fs.statSync(inputPath);
    if (stat.size > config.maxFileSizeMb * 1024 * 1024) {
      return {
        ok: false,
        reason: `Dosya boyutu limiti aşıyor (${(stat.size / (1024 * 1024)).toFixed(1)} MB).`,
      };
    }
    return { ok: true, filePath: inputPath, converted: false, info: { sizeBytes: stat.size } };
  }

  let info;
  try {
    info = await probeVideo(inputPath);
  } catch (err) {
    return { ok: false, reason: `ffprobe okunamadı (bozuk dosya): ${err.message}` };
  }

  const validation = validateVideoInfo(info, config);
  if (!validation.ok) {
    return validation;
  }

  if (isInstagramReadyMp4(info, inputPath)) {
    return { ok: true, filePath: inputPath, converted: false, info };
  }

  const outputPath = path.join(
    path.dirname(inputPath),
    `${path.basename(inputPath, path.extname(inputPath))}_compat.mp4`
  );

  // Video zaten H.264 + yuv420p ise sadece container/sesi hızlıca uyumlu hale getir
  const canCopyVideo = info.videoCodec === 'h264' && (!info.pixFmt || info.pixFmt === 'yuv420p');
  const args = [
    '-y',
    '-i', inputPath,
    ...(canCopyVideo
      ? ['-c:v', 'copy']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p']),
    ...(info.hasAudio ? ['-c:a', 'aac', '-b:a', '128k', '-ar', '44100'] : ['-an']),
    '-movflags', '+faststart',
    outputPath,
  ];

  await execFileAsync('ffmpeg', args, { maxBuffer: 10 * 1024 * 1024 });
  const newInfo = await probeVideo(outputPath);

  if (newInfo.sizeMb > config.maxFileSizeMb) {
    return {
      ok: false,
      reason: `Dönüştürülen dosya boyut limitini aşıyor (${newInfo.sizeMb.toFixed(1)} MB).`,
    };
  }

  return { ok: true, filePath: outputPath, converted: true, info: newInfo };
}
