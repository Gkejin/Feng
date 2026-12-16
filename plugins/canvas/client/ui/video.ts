/**
 * 视频块：截帧、按时间条只用一段、几段视频接成一条（多镜头拼接）。
 * 截帧画进 canvas 出 PNG；拼接把各段按顺序在 canvas 上放一遍，连声音一起录成 WebM。
 * 时间换算、拼接顺序是纯函数，单测直接引；真正播和录用浏览器的 video、MediaRecorder。
 */
import type { Trim } from './api';

/** 秒数写成「分:秒.十分之一秒」，时间条和提示里都这么写。 */
export function clockOf(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** 这一段从几秒到几秒：没设时间条就是整段；结束超出时长按时长算。 */
export function spanOf(trim: Trim | undefined, duration: number): { start: number; end: number } {
  const total = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const start = Math.min(Math.max(0, trim?.start ?? 0), total);
  const end = Math.min(Math.max(start, trim?.end ?? total), total);
  return { start, end };
}

/** 拼接顺序：有连线的顺着连线走（从没有来路的那段开始），其余按从左到右、从上到下。 */
export function stitchOrder(
  clips: readonly { readonly id: string; readonly x: number; readonly y: number }[],
  edges: readonly { readonly source: string; readonly target: string }[],
): string[] {
  const ids = new Set(clips.map((clip) => clip.id));
  const next = new Map<string, string>();
  const hasIncoming = new Set<string>();
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || next.has(edge.source)) continue;
    next.set(edge.source, edge.target);
    hasIncoming.add(edge.target);
  }
  const byPlace = [...clips].sort((a, b) => a.x - b.x || a.y - b.y);
  const order: string[] = [];
  const seen = new Set<string>();
  for (const clip of byPlace) {
    if (seen.has(clip.id) || hasIncoming.has(clip.id)) continue;
    let cursor: string | undefined = clip.id;
    while (cursor !== undefined && !seen.has(cursor)) {
      order.push(cursor);
      seen.add(cursor);
      cursor = next.get(cursor);
    }
  }
  for (const clip of byPlace) {
    if (!seen.has(clip.id)) {
      order.push(clip.id);
      seen.add(clip.id);
    }
  }
  return order;
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error('这段视频打不开，确认素材还在、是 MP4 或 WebM'));
    video.src = url;
  });
}

function seek(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - time) < 0.01) {
      resolve();
      return;
    }
    video.onseeked = () => resolve();
    video.currentTime = time;
  });
}

/** 截一帧：在 time 秒处画成 PNG，回 base64（不带 data: 前缀）和宽高。 */
export async function grabFrame(
  url: string,
  time: number,
): Promise<{ base64: string; width: number; height: number }> {
  const video = await loadVideo(url);
  await seek(video, Math.min(Math.max(0, time), Math.max(0, video.duration - 0.05)));
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d');
  if (context === null || canvas.width === 0) throw new Error('这一帧画不出来，换个时间再截');
  context.drawImage(video, 0, 0);
  const dataUrl = canvas.toDataURL('image/png');
  return {
    base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
    width: canvas.width,
    height: canvas.height,
  };
}

/** 视频当前那一帧的封面（整张画布导出时用）。 */
export async function posterOf(url: string, time: number): Promise<string> {
  const frame = await grabFrame(url, time);
  return `data:image/png;base64,${frame.base64}`;
}

/**
 * 几段接成一条：每段按时间条只放那一段，画面按第一段的宽高等比放进去，声音一起录。
 * onProgress 给 0~1；回 WebM 的 Blob。
 */
export async function stitchClips(
  clips: readonly { readonly url: string; readonly trim?: Trim }[],
  onProgress: (ratio: number) => void,
): Promise<Blob> {
  if (clips.length === 0) throw new Error('先选要接起来的视频块');
  if (typeof MediaRecorder === 'undefined') throw new Error('这个版本的风录不了视频，更新风后再试');
  const videos = await Promise.all(clips.map((clip) => loadVideo(clip.url)));
  const spans = videos.map((video, index) => spanOf(clips[index]?.trim, video.duration));
  const total = spans.reduce((sum, span) => sum + (span.end - span.start), 0);
  if (total <= 0) throw new Error('选的视频都没有可放的部分，检查时间条');
  const first = videos[0];
  const canvas = document.createElement('canvas');
  canvas.width = first !== undefined && first.videoWidth > 0 ? first.videoWidth : 1280;
  canvas.height = first !== undefined && first.videoHeight > 0 ? first.videoHeight : 720;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('画面画不出来，重启风再试');
  const stream = canvas.captureStream(30);
  const audio = new AudioContext();
  const sound = audio.createMediaStreamDestination();
  for (const track of sound.stream.getAudioTracks()) stream.addTrack(track);
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  recorder.start(500);
  let done = 0;
  try {
    for (const [index, video] of videos.entries()) {
      const span = spans[index] ?? { start: 0, end: 0 };
      if (span.end <= span.start) continue;
      video.muted = false;
      const source = audio.createMediaElementSource(video);
      source.connect(sound);
      await seek(video, span.start);
      await video.play();
      await new Promise<void>((resolve) => {
        const draw = (): void => {
          const scale = Math.min(
            canvas.width / video.videoWidth,
            canvas.height / video.videoHeight,
          );
          const width = video.videoWidth * scale;
          const height = video.videoHeight * scale;
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(
            video,
            (canvas.width - width) / 2,
            (canvas.height - height) / 2,
            width,
            height,
          );
          onProgress(Math.min(1, (done + (video.currentTime - span.start)) / total));
          if (video.currentTime >= span.end || video.ended) {
            video.pause();
            resolve();
            return;
          }
          requestAnimationFrame(draw);
        };
        draw();
      });
      source.disconnect();
      done += span.end - span.start;
    }
  } finally {
    recorder.stop();
    await stopped;
    await audio.close();
  }
  onProgress(1);
  return new Blob(chunks, { type: 'video/webm' });
}

/** Blob 转 base64（不带 data: 前缀），交外壳落盘用。 */
export function base64OfBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('视频读不出来，再试一次'));
    reader.readAsDataURL(blob);
  });
}
