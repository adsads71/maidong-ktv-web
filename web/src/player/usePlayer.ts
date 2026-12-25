import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { reportEnded, reportProgress } from '../api';
import type { RoomSnapshot, VocalMode } from '../types';
import { buildStreamUrl, chooseAudioSwitch, clampSeek } from './playerUtils';

export interface UsePlayerResult {
  videoRef: { current: HTMLVideoElement | null };
  playBlocked: boolean;
  unlock: () => void;
  playbackError: string | null;
  retry: () => void;
}

interface ActivePlayback {
  epoch: number;
  streamUrl: string;
  hls: Hls | null;
  native: boolean;
  vocal: VocalMode;
  recoveredMedia: boolean;
}

interface AudioTrackLike {
  name?: string;
}

const MAX_ENDED_RETRIES = 5;

function readTracks(hls: Hls | null): AudioTrackLike[] {
  if (!hls || !Array.isArray(hls.audioTracks)) return [];
  return hls.audioTracks.map((track) => ({ name: (track as { name?: string }).name }));
}

/**
 * Drives the single <video> element from the server-authoritative room state.
 * The <video> must stay mounted for the lifetime of the page (PlayerPage keeps it rendered and
 * hides the stage when idle), otherwise the element listeners below would never be attached.
 */
export function usePlayer(state: RoomSnapshot | null): UsePlayerResult {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playBlocked, setPlayBlocked] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const stateRef = useRef<RoomSnapshot | null>(state);
  stateRef.current = state;
  const activeRef = useRef<ActivePlayback | null>(null);
  const lastProgressAtRef = useRef(0);
  const lastSeekSeqRef = useRef<number | null>(null);
  const endedTimersRef = useRef<Set<number>>(new Set());

  function stopPlayback(): void {
    const video = videoRef.current;
    const active = activeRef.current;
    activeRef.current = null;
    if (active?.hls) {
      try {
        active.hls.destroy();
      } catch {
        /* ignore */
      }
    }
    if (video) {
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      try {
        video.removeAttribute('src');
        video.load();
      } catch {
        /* ignore */
      }
    }
    setPlayBlocked(false);
    setPlaybackError(null);
  }

  function clearEndedTimers(): void {
    for (const timer of endedTimersRef.current) window.clearTimeout(timer);
    endedTimersRef.current.clear();
  }

  function sendEnded(epoch: number, attempt: number): void {
    reportEnded(epoch).catch(() => {
      if (attempt >= MAX_ENDED_RETRIES) return;
      if (stateRef.current?.epoch !== epoch) return;
      const timer = window.setTimeout(
        () => {
          endedTimersRef.current.delete(timer);
          if (stateRef.current?.epoch !== epoch) return;
          sendEnded(epoch, attempt + 1);
        },
        Math.min(5000, 300 * 2 ** attempt),
      );
      endedTimersRef.current.add(timer);
    });
  }

  function tryPlay(video: HTMLVideoElement): void {
    if (!stateRef.current?.playing) return;
    video
      .play()
      .then(() => setPlayBlocked(false))
      .catch((error: unknown) => {
        if ((error as { name?: string })?.name === 'NotAllowedError') setPlayBlocked(true);
      });
  }

  function startPlayback(target: RoomSnapshot): void {
    const video = videoRef.current;
    if (!video || !target.streamUrl) return;
    stopPlayback();

    const vocal = target.vocalMode;
    const url = buildStreamUrl(target.streamUrl, vocal);
    const playback: ActivePlayback = {
      epoch: target.epoch,
      streamUrl: target.streamUrl,
      hls: null,
      native: false,
      vocal,
      recoveredMedia: false,
    };
    activeRef.current = playback;

    const applyInitialPosition = (): void => {
      if (target.positionSec <= 0) return;
      try {
        const seekable = video.seekable;
        const end = seekable.length > 0 ? seekable.end(seekable.length - 1) : 0;
        if (end > 0 && target.positionSec <= end) {
          video.currentTime = target.positionSec;
        } else if (end > 0 && target.positionSec > end) {
          video.currentTime = 0;
        }
      } catch {
        /* ignore seek errors before metadata is ready */
      }
    };

    video.addEventListener(
      'loadedmetadata',
      () => {
        if (activeRef.current !== playback) return;
        applyInitialPosition();
        setPlaybackError(null);
        tryPlay(video);
      },
      { once: true },
    );

    if (Hls.isSupported()) {
      const hls = new Hls({ startPosition: target.positionSec > 0 ? target.positionSec : -1 });
      playback.hls = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (activeRef.current !== playback) return;
        const mode = stateRef.current?.vocalMode ?? vocal;
        const choice = chooseAudioSwitch(readTracks(hls), mode);
        if (choice.kind === 'inplace') {
          try {
            hls.audioTrack = choice.index;
          } catch {
            /* ignore */
          }
        }
        setPlaybackError(null);
        applyInitialPosition();
        tryPlay(video);
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        console.warn('[player] hls fatal error', data.type, data.details);
        if (activeRef.current !== playback) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !playback.recoveredMedia) {
          playback.recoveredMedia = true;
          try {
            hls.recoverMediaError();
            return;
          } catch {
            /* fall through to the retry overlay */
          }
        }
        setPlaybackError('视频播放出错，请点击重试');
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      return;
    }

    if (video.canPlayType('application/vnd.apple.mpegurl') !== '') {
      playback.native = true;
      video.src = url;
      try {
        video.load();
      } catch {
        /* ignore */
      }
    }
  }

  // Attach element-level reporting listeners while mounted.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnded = () => {
      const active = activeRef.current;
      if (!active) return;
      sendEnded(active.epoch, 0);
    };
    const onTimeUpdate = () => {
      const active = activeRef.current;
      if (!active) return;
      const now = Date.now();
      if (now - lastProgressAtRef.current < 1000) return;
      lastProgressAtRef.current = now;
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      void reportProgress(active.epoch, video.currentTime || 0, duration).catch(() => {});
    };
    const onError = () => {
      if (!activeRef.current) return;
      setPlaybackError('视频播放出错，请点击重试');
    };
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('error', onError);
    return () => {
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('error', onError);
    };
  }, []);

  // Load / tear down playback when the epoch or stream changes.
  useEffect(() => {
    const current = stateRef.current;
    if (!current || current.phase !== 'ready' || !current.streamUrl) {
      if (activeRef.current) stopPlayback();
      return;
    }
    const active = activeRef.current;
    if (active && active.epoch === current.epoch && active.streamUrl === current.streamUrl) return;
    startPlayback(current);
  }, [state?.epoch, state?.streamUrl, state?.phase]);

  // Play / pause intent.
  useEffect(() => {
    const video = videoRef.current;
    const current = stateRef.current;
    if (!video || !current) return;
    if (!current.playing) {
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      return;
    }
    const active = activeRef.current;
    if (!active || active.epoch !== current.epoch || current.phase !== 'ready') return;
    tryPlay(video);
  }, [state?.playing]);

  // Output volume (0..100 -> element volume 0..1).
  useEffect(() => {
    const video = videoRef.current;
    const volume = stateRef.current?.musicVolume;
    if (!video || typeof volume !== 'number') return;
    try {
      video.volume = Math.min(1, Math.max(0, volume / 100));
    } catch {
      /* iOS ignores programmatic volume */
    }
  }, [state?.musicVolume]);

  // Original / accompaniment switching.
  useEffect(() => {
    const video = videoRef.current;
    const current = stateRef.current;
    if (!video || !current) return;
    const active = activeRef.current;
    if (!active || active.epoch !== current.epoch) return;
    const mode = current.vocalMode;
    if (active.vocal === mode) return;

    if (active.hls) {
      const choice = chooseAudioSwitch(readTracks(active.hls), mode);
      if (choice.kind === 'inplace') {
        try {
          active.hls.audioTrack = choice.index;
          active.vocal = mode;
          return;
        } catch {
          /* fall through to reload */
        }
      }
    }

    // Native HLS (or in-place switch unavailable): reload at the current position with the new default track.
    const position = video.currentTime || 0;
    startPlayback({ ...current, positionSec: position, vocalMode: mode });
  }, [state?.vocalMode]);

  // Remote seek: react to seekSeq only (progress reports also update positionSec).
  useEffect(() => {
    const current = stateRef.current;
    if (!current) return;
    if (lastSeekSeqRef.current === null) {
      lastSeekSeqRef.current = current.seekSeq;
      return;
    }
    if (lastSeekSeqRef.current === current.seekSeq) return;
    lastSeekSeqRef.current = current.seekSeq;
    const video = videoRef.current;
    if (!video) return;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    try {
      video.currentTime = clampSeek(current.positionSec, duration);
    } catch {
      /* ignore */
    }
  }, [state?.seekSeq]);

  // Tear down on unmount.
  useEffect(
    () => () => {
      clearEndedTimers();
      stopPlayback();
    },
    [],
  );

  function unlock(): void {
    const video = videoRef.current;
    if (!video) return;
    video
      .play()
      .then(() => {
        setPlayBlocked(false);
        setPlaybackError(null);
      })
      .catch(() => {});
  }

  function retry(): void {
    const current = stateRef.current;
    if (!current) return;
    setPlaybackError(null);
    if (current.phase === 'ready' && current.streamUrl) {
      startPlayback(current);
    }
  }

  return { videoRef, playBlocked, unlock, playbackError, retry };
}
