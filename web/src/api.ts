import type { HotResponse, RoomSnapshot, SearchResponse, VocalMode } from './types';

export class ApiError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };
  const res = await fetch(path, { cache: 'no-store', ...init, headers });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response body */
  }
  if (!res.ok || data?.ok === false) {
    throw new ApiError(
      typeof data?.error === 'string' && data.error ? data.error : '操作失败',
      typeof data?.code === 'string' ? data.code : undefined,
      res.status,
    );
  }
  return data as T;
}

export async function getState(): Promise<RoomSnapshot> {
  return request<RoomSnapshot & { ok: true }>('/api/v1/state');
}

export function searchSongs(
  p: { q: string; type: 'song' | 'singer'; page: number; pageSize: number },
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const params = new URLSearchParams({
    q: p.q,
    type: p.type,
    page: String(p.page),
    pageSize: String(p.pageSize),
  });
  return request<SearchResponse>(`/api/v1/songs?${params.toString()}`, { signal });
}

export function getHot(page: number, pageSize = 10): Promise<HotResponse> {
  return request<HotResponse>(`/api/v1/hot?page=${page}&pageSize=${pageSize}`);
}

export async function addToQueue(songId: string): Promise<void> {
  await request('/api/v1/queue', { method: 'POST', body: JSON.stringify({ songId }) });
}

export async function topQueue(id: string): Promise<void> {
  await request(`/api/v1/queue/${encodeURIComponent(id)}`, { method: 'PATCH', body: '{}' });
}

export async function removeQueue(id: string): Promise<void> {
  await request(`/api/v1/queue/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function playerAction(action: 'pause' | 'resume' | 'next' | 'replay'): Promise<void> {
  await request('/api/v1/player/actions', { method: 'POST', body: JSON.stringify({ action }) });
}

export async function seekTo(positionSec: number): Promise<void> {
  await request('/api/v1/player/actions', {
    method: 'POST',
    body: JSON.stringify({ action: 'seek', position: positionSec }),
  });
}

export async function patchAudio(values: { vocalMode?: VocalMode; musicVolume?: number }): Promise<void> {
  await request('/api/v1/player/audio', { method: 'PATCH', body: JSON.stringify(values) });
}

export async function reportProgress(epoch: number, positionSec: number, durationSec: number): Promise<void> {
  await request('/api/v1/player/progress', {
    method: 'POST',
    body: JSON.stringify({ epoch, positionSec, durationSec }),
  });
}

export async function reportEnded(epoch: number): Promise<void> {
  await request('/api/v1/player/ended', { method: 'POST', body: JSON.stringify({ epoch }) });
}

export async function triggerLibrarySync(force = false): Promise<{ started: boolean }> {
  return request('/api/v1/library/sync', { method: 'POST', body: JSON.stringify({ force }) });
}
