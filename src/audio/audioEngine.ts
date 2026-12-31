import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  buildTrackStreamUrl,
  fetchAllOpenArchiveCandidates,
  fetchAltTrackDirectAudioCandidates,
  fetchFullTrackDirectAudioCandidates,
  fetchFullTrackVideoIds,
  getNativePlatform,
  hasBackendServer,
  isMobileWebBrowser,
  isNativeApp,
  NATIVE_VR_USER_AGENT,
  resolvePlayableRadioUrlNative,
  resolveTrackStreamOnServer,
  type NativeAudioCandidate,
} from '../lib/apkFallback';
import { prewarmNativeAudioResolvers } from '../lib/nativeCatalog';
import type { EqualizerPreset, Track } from '../types/music';

interface SonoraMediaStatePayload {
  nativeActive?: boolean;
  playing?: boolean;
  generation?: number;
  endedGen?: number;
  errorGen?: number;
  errorMsg?: string;
  positionSec?: number;
  durationSec?: number;
  autoTrackId?: string;
  autoTrackGen?: number;
}

interface SonoraMediaEventPayload {
  type?: string;
  gen?: number;
  extra?: string | null;
}

interface SonoraMediaCapPlugin {
  playUrl(options: {
    url: string;
    title: string;
    artist: string;
    userAgent: string;
    startSec: number;
    volume: number;
    muted: boolean;
    isLive: boolean;
    loop?: boolean;
  }): Promise<{ generation: number }>;
  preparePlaying(options: { title: string; artist: string }): Promise<void>;
  setNextTrack(options: {
    url: string;
    title: string;
    artist: string;
    userAgent: string;
    trackId: string;
  }): Promise<void>;
  clearNextTrack(): Promise<void>;
  pausePlayback(): Promise<void>;
  resumePlayback(): Promise<void>;
  seekTo(options: { seconds: number }): Promise<void>;
  setVolume(options: { volume: number; muted: boolean }): Promise<void>;
  stopNativeAudio(): Promise<void>;
  getState(): Promise<SonoraMediaStatePayload>;
  saveLastTrack(options: {
    url: string;
    userAgent: string;
    title: string;
    artist: string;
    album: string;
    trackId: string;
    durationSec: number;
    positionSec: number;
    isLive: boolean;
  }): Promise<void>;
  setPlaybackState(options: { playing: boolean; title: string; artist: string }): Promise<void>;
  addListener(
    eventName: 'mediaEvent',
    listenerFunc: (event: SonoraMediaEventPayload) => void,
  ): Promise<PluginListenerHandle>;
}

const SonoraMediaCap: SonoraMediaCapPlugin | null =
  typeof window !== 'undefined' ? registerPlugin<SonoraMediaCapPlugin>('SonoraMedia') : null;

export interface EqBands {
  low: number; // -12 to +12 dB
  mid: number;
  high: number;
}

export const EQ_PRESETS: Record<EqualizerPreset, { label: string; bands: EqBands }> = {
  flat: { label: 'Plano (Estudio)', bands: { low: 0, mid: 0, high: 0 } },
  bass: { label: 'Graves profundos', bands: { low: 7, mid: -1, high: 2 } },
  vocal: { label: 'Voces claras', bands: { low: -2, mid: 6, high: 3 } },
  electronic: { label: 'Electrónica', bands: { low: 6, mid: -2, high: 5 } },
  acoustic: { label: 'Acústico', bands: { low: 2, mid: 3, high: 4 } },
  custom: { label: 'Personalizado', bands: { low: 0, mid: 0, high: 0 } },
};

// Musical scales (Hz root notes in octave 3)
const SCALE_ROOTS = [130.81, 146.83, 164.81, 174.61, 196.0, 220.0, 246.94];
const PENTATONIC_RATIOS = [1, 1.122, 1.26, 1.498, 1.682, 2, 2.245, 2.52];
const CHORD_PROGRESSIONS = [
  [0, 2, 4], // I
  [3, 5, 7], // IV
  [4, 6, 8], // V
  [5, 7, 9], // vi
];

interface YTPlayerInstance {
  loadVideoById: (opts: { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
}

interface YTGlobal {
  Player: new (
    elementId: string | HTMLElement,
    options: {
      height?: string | number;
      width?: string | number;
      host?: string;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onError?: (event: { data: number; target: YTPlayerInstance }) => void;
      };
    },
  ) => YTPlayerInstance;
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

class SonoraAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private lowFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private highFilter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;

  private htmlAudio: HTMLAudioElement | null = null;
  private htmlAudioBound = false;
  private htmlAudioHoldingSession = false;
  private htmlAudioIsSynthLoop = false;
  private htmlStreamGen = 0;
  private htmlStreamTrack: Track | null = null;
  private htmlStreamStartSec = 0;
  private htmlStreamFallbackIds: string[] = [];
  private htmlStreamEstablished = false;
  private htmlBgResumeCount = 0;
  private htmlSeekApplied = false;
  private usingPreviewStream = false;

  private ytPlayer: YTPlayerInstance | null = null;
  private ytReadyPromise: Promise<YTPlayerInstance | null> | null = null;
  private usingYouTubeStream = false;
  private ytCandidates: string[] = [];
  private ytCandidateIndex = 0;
  private ytHasStartedPlaying = false;
  private ytPollTimer: number | null = null;
  private ytWatchdogTimer: number | null = null;
  private ytNudgeTimer: number | null = null;
  private ytSuspendedToFallback = false;
  private ytUpgradeAttemptedGen = 0;
  private ytAltSearchedGen = 0;
  private ytFailedGen = 0;
  private ytResumePositionSec = 0;
  private ytResumeCandidates: string[] = [];
  private ytBackgroundFallbackUrl = '';

  private fullTrackCache = new Map<string, string[]>();
  private inflightFullTrack = new Map<string, Promise<string[]>>();
  private persistentTrackCacheLoaded = false;
  private persistentTrackCacheMeta = new Map<string, number>();
  private persistentCacheSaveTimer: number | null = null;
  private prewarmQueue: Array<{ track: Track; warmStream: boolean }> = [];
  private prewarmQueuedKeys = new Set<string>();
  private prewarmDoneKeys = new Set<string>();
  private prewarmActiveWorkers = 0;
  private prefetchedStreamMap = new Map<
    string,
    {
      hasFull: boolean;
      hasFallback: boolean;
      streamMode: 'full' | 'fallback' | 'none';
      videoIds: string[];
      directUrl?: string;
      isDirect?: boolean;
      source?: string;
      errorCode?: string;
      errorMessage?: string;
      errorDetail?: string;
      sourcesChecked?: string[];
    }
  >();
  private inflightStreamResolve = new Map<
    string,
    Promise<{
      hasFull: boolean;
      hasFallback: boolean;
      streamMode: 'full' | 'fallback' | 'none';
      videoIds: string[];
      directUrl?: string;
      isDirect?: boolean;
      source?: string;
      errorCode?: string;
      errorMessage?: string;
      errorDetail?: string;
      sourcesChecked?: string[];
    }>
  >();
  private htmlCutoffRetriedGen = -1;
  private serverStreamFailedGen = -1;
  private nativeTriedUrls = new Set<string>();
  private nativeTriedUrlsGen = -1;
  private nativeFailedSources = new Map<string, number>();
  private nativeFailedSourceErrors = new Map<string, string>();
  private nativeYtIframeFallbackGen = -1;
  private ytDirectBlockedUntilMs = 0;
  private ytDirectConsecutive403 = 0;
  private lastYtErrorCode: number | null = null;
  private lastYtInitError: string | null = null;
  private nativePendingFallbackError: {
    gen: number;
    track: Track;
    message: string;
    code: 'STREAM_ERROR' | 'NOT_FOUND';
    detail: string;
    sourcesChecked: string[];
  } | null = null;
  private playGeneration = 0;

  private currentTrack: Track | null = null;
  private isPlaying = false;
  private volume = 0.78;
  private muted = false;
  private eqBands: EqBands = { low: 0, mid: 0, high: 0 };

  private positionSec = 0;
  private durationSec = 180;
  private stepIndex = 0;
  private tickTimer: number | null = null;
  private synthTimer: number | null = null;
  private lastTickTime = 0;
  private nextSynthNoteTime = 0;
  private keepAliveUrl: string | null = null;
  private ytBgFallbackTimer: number | null = null;
  private ytAutoResumeAttempts = 0;
  private htmlAutoResumeTimer: number | null = null;
  private visibilityHooked = false;

  private usingNativeService = false;
  private nativeGen = 0;
  private nativePlayGen = 0;
  private nativePollTimer: number | null = null;
  private nativeTrack: Track | null = null;
  private nativeFallbackVideoIds: string[] = [];
  private nativeFallbackUrl = '';
  private nativeCandidates: NativeAudioCandidate[] = [];
  private nativeCandidateIndex = 0;
  private nativeErrorHandled = false;
  private nativeEndedHandled = false;
  private nativeLoopingSynth = false;
  private nativeAltRetryGen = 0;
  private nativeHooked = false;
  private lastAutoTrackGenHandled = 0;
  private synthAnchorMs = 0;
  private synthAnchorPosSec = 0;
  private synthLoopCache = new Map<string, { blobUrl: string; dataUri: string; loopSec: number }>();
  private prefetchedNativeCandidates = new Map<
    string,
    { ts: number; candidates: NativeAudioCandidate[]; videoIds: string[] }
  >();
  private persistentDirectUrlsLoaded = false;
  private persistentDirectCacheSaveTimer: number | null = null;
  private savedDirectUrlKeys = new Set<string>();
  private ytRefreshAttemptedGen = -1;
  private nativePrefetchSeq = 0;
  private queuedNextNativePayload: {
    trackId: string;
    title: string;
    artist: string;
    url: string;
    userAgent: string;
    candidates?: NativeAudioCandidate[];
    videoIds?: string[];
  } | null = null;

  private onTimeUpdateCb?: (posSec: number, durSec: number) => void;
  private onEndedCb?: () => void;
  private onErrorCb?: (
    message: string,
    info?: { track?: Track; code?: string; detail?: string; sourcesChecked?: string[] },
  ) => void;
  private onRemoteActionCb?: (action: 'play' | 'pause' | 'next' | 'prev') => void;
  private onNativeTrackAdvancedCb?: (trackId: string) => void;

  private lastHandledNativeEventKey = '';
  private lastHandledNativeEventAt = 0;

  private getNativeBridge(): {
    playUrl?: (
      url: string,
      title: string,
      artist: string,
      userAgent: string,
      startSec: number,
      volume: number,
      muted: boolean,
      isLive: boolean,
    ) => number;
    preparePlaying?: (title: string, artist: string) => void;
    setNextTrack?: (
      url: string,
      title: string,
      artist: string,
      userAgent: string,
      trackId: string,
    ) => void;
    clearNextTrack?: () => void;
    pausePlayback?: () => void;
    resumePlayback?: () => void;
    seekTo?: (seconds: number) => void;
    setVolume?: (volume: number, muted: boolean) => void;
    stopNativeAudio?: () => void;
    getState?: () => string;
    saveLastTrack?: (
      url: string,
      userAgent: string,
      title: string,
      artist: string,
      album: string,
      trackId: string,
      durationSec: number,
      positionSec: number,
      isLive: boolean,
    ) => void;
    setPlaybackState?: (p: boolean, title: string, artist: string) => void;
  } | null {
    if (typeof window === 'undefined') return null;
    return (
      (
        window as unknown as {
          SonoraNativeMedia?: {
            playUrl?: (
              url: string,
              title: string,
              artist: string,
              userAgent: string,
              startSec: number,
              volume: number,
              muted: boolean,
              isLive: boolean,
            ) => number;
            preparePlaying?: (title: string, artist: string) => void;
            setNextTrack?: (
              url: string,
              title: string,
              artist: string,
              userAgent: string,
              trackId: string,
            ) => void;
            clearNextTrack?: () => void;
            pausePlayback?: () => void;
            resumePlayback?: () => void;
            seekTo?: (seconds: number) => void;
            setVolume?: (volume: number, muted: boolean) => void;
            stopNativeAudio?: () => void;
            getState?: () => string;
            saveLastTrack?: (
              url: string,
              userAgent: string,
              title: string,
              artist: string,
              album: string,
              trackId: string,
              durationSec: number,
              positionSec: number,
              isLive: boolean,
            ) => void;
            setPlaybackState?: (p: boolean, title: string, artist: string) => void;
          };
        }
      ).SonoraNativeMedia ?? null
    );
  }

  private handleIncomingNativeEvent(detail: SonoraMediaEventPayload): void {
    const evType = detail.type || '';
    const evGen = Number(detail.gen || 0);
    const evKey = `${evType}:${evGen}:${detail.extra ?? ''}`;
    const now = performance.now();
    if (evKey === this.lastHandledNativeEventKey && now - this.lastHandledNativeEventAt < 450) {
      return;
    }
    this.lastHandledNativeEventKey = evKey;
    this.lastHandledNativeEventAt = now;

    if (evType === 'remote_next') {
      this.onRemoteActionCb?.('next');
      return;
    }
    if (evType === 'remote_prev') {
      this.onRemoteActionCb?.('prev');
      return;
    }
    if (evType === 'remote_pause') {
      if (this.isPlaying) {
        this.isPlaying = false;
        this.onRemoteActionCb?.('pause');
      }
      return;
    }
    if (evType === 'remote_play') {
      if (!this.isPlaying) {
        this.isPlaying = true;
        this.onRemoteActionCb?.('play');
      }
      return;
    }
    if (evType === 'remote_seek' && detail.extra) {
      const s = Number.parseFloat(detail.extra);
      if (Number.isFinite(s) && s >= 0) {
        this.positionSec = s;
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      }
      return;
    }
    if (evType === 'next_started' && detail.extra && evGen > 0) {
      this.applyNativeAutoAdvance(evGen, detail.extra);
      return;
    }

    if (!this.usingNativeService || evGen !== this.nativeGen) return;

    if (evType === 'ready' && detail.extra) {
      const dur = Number.parseFloat(detail.extra);
      if (Number.isFinite(dur) && dur > 0 && !this.nativeTrack?.isLive) {
        this.durationSec = Math.max(1, Math.round(dur));
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      }
    } else if (evType === 'ended') {
      this.handleNativeEnded();
    } else if (evType === 'error') {
      const cleanedErr = detail.extra ? String(detail.extra).replace(/^exo_/i, '').trim() : '';
      this.handleNativeFailure(cleanedErr || undefined);
    }
  }

  private ensureNativeEventHook(): void {
    if (this.nativeHooked || typeof window === 'undefined') return;
    this.nativeHooked = true;
    window.addEventListener('sonora-native-media', ((ev: CustomEvent<SonoraMediaEventPayload>) => {
      this.handleIncomingNativeEvent(ev.detail || {});
    }) as EventListener);
    if (isNativeApp() && SonoraMediaCap) {
      void SonoraMediaCap.addListener('mediaEvent', (payload) => {
        this.handleIncomingNativeEvent(payload || {});
      }).catch(() => {});
    }
  }

  private applyNativeAutoAdvance(newGen: number, trackId: string): void {
    if (!trackId || newGen <= this.lastAutoTrackGenHandled) return;
    this.lastAutoTrackGenHandled = newGen;
    const prevQueued =
      this.queuedNextNativePayload && this.queuedNextNativePayload.trackId === trackId
        ? this.queuedNextNativePayload
        : null;
    this.usingNativeService = true;
    this.nativeGen = newGen;
    this.nativeErrorHandled = false;
    this.nativeEndedHandled = false;
    this.nativeCandidates = prevQueued?.candidates ? [...prevQueued.candidates] : [];
    this.nativeCandidateIndex = 0;
    this.nativeFallbackVideoIds = prevQueued?.videoIds ? [...prevQueued.videoIds] : [];
    this.nativeFallbackUrl = prevQueued?.url || '';
    this.queuedNextNativePayload = null;
    this.isPlaying = true;
    this.positionSec = 0;
    this.onTimeUpdateCb?.(0, this.durationSec);
    this.onNativeTrackAdvancedCb?.(trackId);
  }

  private handleNativeEnded(): void {
    if (!this.usingNativeService || this.nativeEndedHandled) return;
    if (this.nativeTrack?.isLive) return;
    const wasLoopingSynth = this.nativeLoopingSynth;
    this.nativeEndedHandled = true;
    this.usingNativeService = false;
    this.nativeLoopingSynth = false;
    this.clearNativePollTimer();
    this.isPlaying = false;
    if (wasLoopingSynth) {
      const bridge = this.getNativeBridge();
      if (bridge?.pausePlayback) bridge.pausePlayback();
      else if (isNativeApp() && SonoraMediaCap) void SonoraMediaCap.pausePlayback().catch(() => {});
    }
    this.onEndedCb?.();
  }

  private async invokeNativePlayUrl(
    url: string,
    title: string,
    artist: string,
    userAgent: string,
    startSec: number,
    volume: number,
    muted: boolean,
    isLive: boolean,
    loop = false,
  ): Promise<number> {
    if (isNativeApp() && SonoraMediaCap && loop) {
      try {
        const res = await SonoraMediaCap.playUrl({
          url,
          title,
          artist,
          userAgent,
          startSec,
          volume,
          muted,
          isLive,
          loop,
        });
        if (Number(res?.generation || 0) > 0) return Number(res.generation);
      } catch {
        // Fallback to sync bridge below
      }
    }
    const bridge = this.getNativeBridge();
    if (bridge?.playUrl) {
      const g = bridge.playUrl(url, title, artist, userAgent, startSec, volume, muted, isLive);
      if (g > 0) return g;
    }
    if (isNativeApp() && SonoraMediaCap) {
      try {
        const res = await SonoraMediaCap.playUrl({
          url,
          title,
          artist,
          userAgent,
          startSec,
          volume,
          muted,
          isLive,
          loop,
        });
        return Number(res?.generation || 0);
      } catch {
        return 0;
      }
    }
    return 0;
  }

  private pushNextTrackToNative(payload: {
    url: string;
    title: string;
    artist: string;
    userAgent: string;
    trackId: string;
  }): void {
    const bridge = this.getNativeBridge();
    if (bridge?.setNextTrack) {
      bridge.setNextTrack(
        payload.url,
        payload.title,
        payload.artist,
        payload.userAgent,
        payload.trackId,
      );
      return;
    }
    if (isNativeApp() && SonoraMediaCap) {
      void SonoraMediaCap.setNextTrack(payload).catch(() => {});
    }
  }

  private clearNextTrackOnNative(): void {
    const bridge = this.getNativeBridge();
    if (bridge?.clearNextTrack) {
      bridge.clearNextTrack();
      return;
    }
    if (isNativeApp() && SonoraMediaCap) {
      void SonoraMediaCap.clearNextTrack().catch(() => {});
    }
  }

  public saveLastTrackToNative(
    track: Track | null | undefined,
    positionSec: number,
    durationSec: number,
    streamUrl = '',
    userAgent = '',
  ): void {
    if (!track || !this.isAndroidNative()) return;
    const cleanUrl = streamUrl && !streamUrl.startsWith('data:audio/') ? streamUrl : '';
    const title = track.title || 'Sonora';
    const artist = track.artist || '';
    const album = track.album || '';
    const trackId = track.id || '';
    const dur = track.isLive ? 0 : Math.max(0, Number.isFinite(durationSec) ? durationSec : Math.round(track.durationMs / 1000));
    const pos = track.isLive ? 0 : Math.max(0, Number.isFinite(positionSec) ? positionSec : 0);
    const isLive = Boolean(track.isLive);

    const bridge = this.getNativeBridge();
    if (bridge?.saveLastTrack) {
      bridge.saveLastTrack(cleanUrl, userAgent, title, artist, album, trackId, dur, pos, isLive);
      return;
    }
    if (isNativeApp() && SonoraMediaCap) {
      void SonoraMediaCap.saveLastTrack({
        url: cleanUrl,
        userAgent,
        title,
        artist,
        album,
        trackId,
        durationSec: dur,
        positionSec: pos,
        isLive,
      }).catch(() => {});
    }
  }

  public isNativePlaybackActive(): boolean {
    if (!this.isAndroidNative()) return false;
    try {
      const raw = this.getNativeBridge()?.getState?.();
      if (!raw) return this.usingNativeService;
      const st = JSON.parse(raw) as SonoraMediaStatePayload;
      return Boolean(st.nativeActive && st.playing);
    } catch {
      return this.usingNativeService;
    }
  }

  private handleNativeFailure(exoErrMsg?: string): void {
    if (!this.usingNativeService || this.nativeErrorHandled) return;
    const gen = this.nativePlayGen;
    const track = this.nativeTrack;
    const resumePos = Math.max(0, Math.floor(this.positionSec));

    if (this.nativeTriedUrlsGen !== gen) {
      this.nativeTriedUrlsGen = gen;
      this.nativeTriedUrls.clear();
      this.nativeFailedSources.clear();
      this.nativeFailedSourceErrors.clear();
    }
    const failedCand = this.nativeCandidates[this.nativeCandidateIndex];
    const failedSrcLabel = failedCand?.url
      ? failedCand.source || (failedCand.videoId?.startsWith('pt_hls_dm_') ? 'dailymotion' : 'youtube')
      : '';
    if (failedCand?.url) {
      this.nativeTriedUrls.add(failedCand.url);
      this.nativeFailedSources.set(failedSrcLabel, (this.nativeFailedSources.get(failedSrcLabel) || 0) + 1);
      if (exoErrMsg && !this.nativeFailedSourceErrors.has(failedSrcLabel)) {
        this.nativeFailedSourceErrors.set(failedSrcLabel, exoErrMsg);
      }
    } else if (this.nativeFallbackUrl) {
      this.nativeTriedUrls.add(this.nativeFallbackUrl);
    }

    // Circuit breaker: only trip after 2 consecutive YouTube googlevideo.com HTTP 403s
    // (so a single VISIONOS 403 still tries ANDROID_VR / ANDROID / alternate IDs first!),
    // and use a 3-minute cooldown (never 15 minutes).
    const isYt403 =
      failedSrcLabel === 'youtube' &&
      Boolean(exoErrMsg && /\b403\b|BAD_HTTP_STATUS/i.test(exoErrMsg));
    if (isYt403 && this.isAndroidNative()) {
      this.ytDirectConsecutive403 += 1;
      void this.ensureYouTubePlayer();
      if (this.ytDirectConsecutive403 >= 2) {
        this.ytDirectBlockedUntilMs = Date.now() + 3 * 60 * 1000;
      }
    }

    // Retry next ExoPlayer direct-audio candidate before falling back to WebView
    const skipYtDirect =
      this.isAndroidNative() &&
      this.ytDirectConsecutive403 >= 2 &&
      this.ytDirectBlockedUntilMs > Date.now();
    let nextCandidateIdx = this.nativeCandidateIndex + 1;
    while (nextCandidateIdx < this.nativeCandidates.length) {
      const cand = this.nativeCandidates[nextCandidateIdx];
      const candSrc = cand?.source || (cand?.videoId?.startsWith('pt_hls_dm_') ? 'dailymotion' : 'youtube');
      if (!cand?.url || this.nativeTriedUrls.has(cand.url)) {
        nextCandidateIdx += 1;
        continue;
      }
      if (skipYtDirect && candSrc === 'youtube') {
        this.nativeTriedUrls.add(cand.url);
        nextCandidateIdx += 1;
        continue;
      }
      break;
    }
    if (
      track &&
      this.playGeneration === gen &&
      this.isPlaying &&
      nextCandidateIdx < this.nativeCandidates.length
    ) {
      const nextCand = this.nativeCandidates[nextCandidateIdx];
      this.nativeCandidateIndex = nextCandidateIdx;
      if (nextCand?.url && !this.nativeTriedUrls.has(nextCand.url)) {
        this.nativeErrorHandled = true;
        void this.invokeNativePlayUrl(
          nextCand.url,
          track.title || 'Sonora',
          track.artist || '',
          nextCand.userAgent,
          track.isLive ? 0 : resumePos,
          this.volume,
          this.muted,
          Boolean(track.isLive),
        ).then((nextNativeGen) => {
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (nextNativeGen > 0) {
            this.nativeGen = nextNativeGen;
            this.nativeFallbackUrl = nextCand.url;
            this.nativeErrorHandled = false;
            return;
          }
          this.nativeErrorHandled = false;
          this.handleNativeFailure('invoke_failed');
        });
        return;
      }
    }

    const triedCandidates = [...this.nativeCandidates];
    const fallbackIds = [...this.nativeFallbackVideoIds];
    const fallbackUrl = this.nativeFallbackUrl;
    this.nativeErrorHandled = true;
    this.usingNativeService = false;
    this.nativeLoopingSynth = false;
    this.clearNativePollTimer();
    if (!track || this.playGeneration !== gen || !this.isPlaying) return;

    if (track.source === 'radio' || track.source === 'podcast') {
      void this.playHtmlAudioStream(fallbackUrl, track, resumePos, gen);
      return;
    }

    if (this.isAndroidNative()) {
      for (const c of triedCandidates) {
        if (c?.url) this.nativeTriedUrls.add(c.url);
      }
      const cacheKey = this.getFullTrackCacheKey(track);
      this.prefetchedNativeCandidates.delete(cacheKey);
      this.removePersistentDirectUrl(cacheKey);
      void (async () => {
        if (
          this.nativeAltRetryGen !== gen &&
          track.source !== 'catalog' &&
          track.title
        ) {
          this.nativeAltRetryGen = gen;
          const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
          // Run ALL 9 open-source archives (incl. Dailymotion, Odysee, SC, Audius, IA, Bandcamp, PeerTube, Funkwhale, Wikimedia)
          // in parallel instead of only re-querying YouTube (which caused endless YouTube 403 loops)!
          const allOpenPromise = fetchAllOpenArchiveCandidates(
            track.title,
            track.artist,
            expectedDur,
            true,
            track.album,
          );
          const ytDirectBlocked = this.ytDirectBlockedUntilMs > Date.now();
          const ytTriedCount = this.nativeFailedSources.get('youtube') || 0;
          const ytRetryPromise =
            !ytDirectBlocked && ytTriedCount === 0 && fallbackIds.length > 0
              ? fetchFullTrackDirectAudioCandidates(
                  fallbackIds,
                  track.title,
                  track.artist,
                  expectedDur,
                  true,
                  track.album,
                )
              : Promise.resolve([] as NativeAudioCandidate[]);

          const [allOpen, ytRetry] = await Promise.all([allOpenPromise, ytRetryPromise]);
          const altCandidates = [...allOpen, ...ytRetry].filter(
            (c) => c.url && !this.nativeTriedUrls.has(c.url),
          );
          if (this.playGeneration !== gen || !this.isPlaying) return;
          const firstAlt = altCandidates[0];
          if (firstAlt?.url) {
            if (
              await this.playNativeAudioStream(
                firstAlt.url,
                track,
                resumePos,
                gen,
                firstAlt.userAgent || NATIVE_VR_USER_AGENT,
                fallbackIds,
                altCandidates,
              )
            ) {
              return;
            }
            if (this.playGeneration !== gen || !this.isPlaying) return;
          }
        }
        if (hasBackendServer() && !fallbackUrl.includes('/api/catalog/track-stream')) {
          const proxyAutoUrl = buildTrackStreamUrl({
            videoIds: fallbackIds,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined,
            mode: 'full',
          });
          if (await this.playNativeAudioStream(proxyAutoUrl, track, resumePos, gen, 'Sonora/1.1', fallbackIds)) {
            return;
          }
        }
        // Build honest per-source diagnostic report showing every source's actual ExoPlayer error
        const failedSummary = Array.from(this.nativeFailedSources.entries())
          .map(([src, cnt]) => {
            const perErr = this.nativeFailedSourceErrors.get(src);
            const countTxt = `${cnt} ${cnt === 1 ? 'falló' : 'fallaron'}`;
            return perErr ? `${src} (${countTxt}: ${perErr})` : `${src} (${countTxt})`;
          })
          .join(', ');
        const hadCandidates = this.nativeTriedUrls.size > 0;
        const exoNote =
          this.nativeFailedSourceErrors.size === 0 && exoErrMsg ? ` · ExoPlayer: ${exoErrMsg}` : '';
        const sourcesList = [
          'YouTube Music',
          'SoundCloud',
          'Audius',
          'Odysee',
          'Dailymotion',
          'Internet Archive',
          'Bandcamp',
          'PeerTube',
          'Funkwhale',
          'Wikimedia',
        ];
        const pendingError = {
          gen,
          track,
          message: hadCandidates
            ? 'Se encontró la canción, pero ningún servidor de audio pudo reproducirla en el móvil.'
            : 'No se encontró una versión completa original para esta canción (vistas previas de 30s desactivadas).',
          code: (hadCandidates ? 'STREAM_ERROR' : 'NOT_FOUND') as 'STREAM_ERROR' | 'NOT_FOUND',
          detail: hadCandidates
            ? `Rechazadas por el reproductor: ${failedSummary || 'sin detalle'}${exoNote}.`
            : 'Se consultaron YouTube Music, SoundCloud, Audius, Odysee, Dailymotion, Internet Archive, Bandcamp, PeerTube, Funkwhale y Wikimedia.',
          sourcesChecked: sourcesList,
        };

        // Final fallback on Android APK: official YouTube IFrame Player runs YouTube's own
        // BotGuard/PO-token engine inside WebView when direct googlevideo.com streams return HTTP 403.
        if (
          fallbackIds.length > 0 &&
          this.nativeYtIframeFallbackGen !== gen &&
          this.ytFailedGen !== gen
        ) {
          this.nativeYtIframeFallbackGen = gen;
          this.nativePendingFallbackError = pendingError;
          this.lastYtErrorCode = null;
          this.syncAndroidNativeMedia(true, track);
          const ytPlayer = await this.ensureYouTubePlayer();
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (ytPlayer && this.startYouTubePlayback(fallbackIds, ytPlayer, resumePos, gen)) {
            return;
          }
          this.nativePendingFallbackError = null;
        }

        // 30-second previews are completely disabled for real music tracks
        this.isPlaying = false;
        this.syncAndroidNativeMedia(false, track);
        this.onErrorCb?.(pendingError.message, {
          track,
          code: pendingError.code,
          detail: pendingError.detail,
          sourcesChecked: pendingError.sourcesChecked,
        });
      })();
      return;
    }

    if (fallbackIds.length > 0 && !this.isMobileAudioFirst() && !document.hidden) {
      void this.ensureYouTubePlayer().then((player) => {
        if (this.playGeneration !== gen || !this.isPlaying) return;
        if (player && this.startYouTubePlayback(fallbackIds, player, resumePos, gen)) return;
        void this.playPreviewOrSynth(track, resumePos, gen, true);
      });
      return;
    }
    void this.playPreviewOrSynth(track, resumePos, gen, true);
  }

  private applyNativePolledState(st: SonoraMediaStatePayload): void {
    if (!this.usingNativeService) return;
    if (
      st.autoTrackId &&
      Number(st.autoTrackGen || 0) > this.nativeGen &&
      Number(st.autoTrackGen || 0) > this.lastAutoTrackGenHandled
    ) {
      this.applyNativeAutoAdvance(Number(st.autoTrackGen), st.autoTrackId);
    }
    if (Number(st.endedGen || 0) === this.nativeGen) {
      this.handleNativeEnded();
      return;
    }
    if (Number(st.errorGen || 0) === this.nativeGen) {
      this.handleNativeFailure(st.errorMsg);
      return;
    }
    if (!this.isPlaying) return;
    if (this.nativeLoopingSynth) {
      return;
    }
    if (
      typeof st.durationSec === 'number' &&
      st.durationSec > 1 &&
      !this.nativeTrack?.isLive
    ) {
      this.durationSec = Math.max(1, Math.round(st.durationSec));
    }
    if (typeof st.positionSec === 'number' && st.positionSec >= 0) {
      this.positionSec = this.nativeTrack?.isLive ? 0 : st.positionSec;
      // Save proven-working open-archive URL permanently once audio actually advances
      if (this.positionSec >= 1.5 && this.nativeTrack && this.nativeTrack.source !== 'catalog' && this.nativeTrack.source !== 'radio' && this.nativeTrack.source !== 'podcast') {
        const activeCand = this.nativeCandidates[this.nativeCandidateIndex];
        if (activeCand?.source === 'youtube') {
          this.ytDirectConsecutive403 = 0;
          this.ytDirectBlockedUntilMs = 0;
        }
        if (activeCand?.url && activeCand.source && activeCand.source !== 'youtube') {
          const cacheKey = this.getFullTrackCacheKey(this.nativeTrack);
          if (!this.savedDirectUrlKeys.has(`${cacheKey}::${activeCand.url}`)) {
            this.savedDirectUrlKeys.add(`${cacheKey}::${activeCand.url}`);
            this.saveWorkingDirectCandidate(cacheKey, activeCand, this.nativeFallbackVideoIds);
          }
        }
      }
    }
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
  }

  private startNativePollTimer(): void {
    this.clearNativePollTimer();
    this.nativePollTimer = window.setInterval(() => {
      if (!this.usingNativeService) return;
      const raw = this.getNativeBridge()?.getState?.();
      if (raw) {
        try {
          const st = JSON.parse(raw) as SonoraMediaStatePayload;
          this.applyNativePolledState(st);
        } catch {
          // Ignore malformed bridge JSON
        }
        return;
      }
      if (isNativeApp() && SonoraMediaCap) {
        void SonoraMediaCap.getState()
          .then((st) => this.applyNativePolledState(st || {}))
          .catch(() => {});
      }
    }, 180);
  }

  private clearNativePollTimer(): void {
    if (this.nativePollTimer !== null) {
      window.clearInterval(this.nativePollTimer);
      this.nativePollTimer = null;
    }
  }

  private syncAndroidNativeMedia(playing: boolean, track?: Track | null): void {
    if (typeof window === 'undefined') return;
    const title = track?.title || 'Sonora';
    const artist = track?.artist || '';
    try {
      const bridge = this.getNativeBridge();
      if (bridge) {
        if (playing && bridge.preparePlaying) {
          bridge.preparePlaying(title, artist);
        } else {
          bridge.setPlaybackState?.(playing, title, artist);
        }
        return;
      }
      if (isNativeApp() && SonoraMediaCap) {
        if (playing) {
          void SonoraMediaCap.preparePlaying({ title, artist }).catch(() => {});
        } else {
          void SonoraMediaCap.setPlaybackState({ playing, title, artist }).catch(() => {});
        }
      }
    } catch {
      // Ignore outside Android WebView
    }
  }

  private isAndroidNative(): boolean {
    return isNativeApp() && getNativePlatform() === 'android';
  }

  private isMobileAudioFirst(): boolean {
    return !this.isAndroidNative() && (isNativeApp() || isMobileWebBrowser());
  }

  private ensurePersistentHtmlAudio(): HTMLAudioElement {
    if (this.htmlAudio && this.htmlAudioBound) return this.htmlAudio;
    const audio = this.htmlAudio ?? new Audio();
    audio.preload = 'auto';
    audio.setAttribute('playsinline', 'true');
    audio.setAttribute('webkit-playsinline', 'true');
    audio.setAttribute('x-webkit-airplay', 'allow');
    this.htmlAudio = audio;

    if (!this.htmlAudioBound) {
      this.htmlAudioBound = true;

      audio.addEventListener('loadedmetadata', () => {
        if (this.htmlAudio !== audio || this.htmlAudioHoldingSession || !this.htmlStreamTrack) return;
        const tr = this.htmlStreamTrack;
        if (this.htmlAudioIsSynthLoop) {
          if (
            this.htmlStreamStartSec > 0 &&
            !this.htmlSeekApplied &&
            audio.duration &&
            Number.isFinite(audio.duration) &&
            audio.duration > 0
          ) {
            this.htmlSeekApplied = true;
            audio.currentTime = this.htmlStreamStartSec % audio.duration;
          }
          return;
        }
        if (!tr.isLive && audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
          this.durationSec = Math.max(1, Math.round(audio.duration));
          if (this.htmlStreamStartSec > 0 && !this.htmlSeekApplied) {
            this.htmlSeekApplied = true;
            if (this.htmlStreamStartSec < Math.max(0, audio.duration - 2)) {
              audio.currentTime = this.htmlStreamStartSec;
            } else {
              audio.currentTime = 0;
            }
          }
          this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
          const expectedSec = tr.durationMs > 0 ? Math.round(tr.durationMs / 1000) : 0;
          if (
            !isNativeApp() &&
            !this.isAndroidNative() &&
            tr.source !== 'radio' &&
            tr.source !== 'podcast' &&
            tr.source !== 'catalog' &&
            !document.hidden &&
            this.ytUpgradeAttemptedGen !== this.playGeneration &&
            expectedSec > 65 &&
            audio.duration > 4 &&
            audio.duration <= 45
          ) {
            void this.upgradeShortPreviewToFullYouTube(tr, this.playGeneration, this.htmlStreamGen);
          }
        }
      });

      audio.addEventListener('playing', () => {
        if (this.htmlAudio !== audio || this.htmlAudioHoldingSession || !this.htmlStreamTrack) return;
        this.htmlStreamEstablished = true;
        this.htmlBgResumeCount = 0;
        if (!isNativeApp() && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
          navigator.mediaSession.playbackState = 'playing';
        }
      });

      audio.addEventListener('timeupdate', () => {
        if (this.htmlAudio !== audio || this.htmlAudioHoldingSession || !this.htmlStreamTrack) return;
        if (this.htmlAudioIsSynthLoop) {
          const elapsed = Math.max(0, (performance.now() - this.synthAnchorMs) / 1000);
          this.positionSec = Math.min(this.durationSec, this.synthAnchorPosSec + elapsed);
          this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
          if (this.isPlaying && this.positionSec >= this.durationSec) {
            this.isPlaying = false;
            this.htmlAudioIsSynthLoop = false;
            this.clearClockTimer();
            if (this.htmlAudio && !this.htmlAudioHoldingSession) {
              this.htmlAudio.pause();
            }
            this.syncAndroidNativeMedia(false, this.htmlStreamTrack);
            this.onEndedCb?.();
          }
          return;
        }
        this.positionSec = this.htmlStreamTrack.isLive ? 0 : audio.currentTime;
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      });

      audio.addEventListener('pause', () => {
        if (
          this.htmlAudio !== audio ||
          this.htmlAudioHoldingSession ||
          !this.htmlStreamTrack ||
          !this.isPlaying ||
          audio.ended
        ) {
          return;
        }
        if (this.htmlBgResumeCount < 6) {
          const pausedStreamGen = this.htmlStreamGen;
          if (this.htmlAutoResumeTimer !== null) window.clearTimeout(this.htmlAutoResumeTimer);
          this.htmlAutoResumeTimer = window.setTimeout(() => {
            this.htmlAutoResumeTimer = null;
            if (
              document.hidden &&
              this.htmlAudio === audio &&
              !this.htmlAudioHoldingSession &&
              this.htmlStreamGen === pausedStreamGen &&
              this.isPlaying &&
              audio.paused &&
              !audio.ended
            ) {
              this.htmlBgResumeCount += 1;
              void audio.play().catch(() => {});
            }
          }, 160);
        }
      });

      audio.addEventListener('ended', () => {
        if (this.htmlAudio !== audio || this.htmlAudioHoldingSession || !this.htmlStreamTrack) return;
        const tr = this.htmlStreamTrack;
        if (tr.isLive || this.htmlAudioIsSynthLoop) return;
        this.isPlaying = false;
        this.clearClockTimer();
        this.syncAndroidNativeMedia(false, tr);
        this.onEndedCb?.();
      });

      audio.addEventListener('error', () => {
        if (
          this.htmlAudio !== audio ||
          this.htmlAudioHoldingSession ||
          !this.htmlStreamEstablished ||
          !this.usingPreviewStream
        ) {
          return;
        }
        const tr = this.htmlStreamTrack;
        const gen = this.playGeneration;
        const fallbackIds = [...this.htmlStreamFallbackIds];
        const prevSrc = audio.currentSrc || audio.src || '';
        const resumePos = Math.max(0, Math.floor(this.positionSec || this.htmlStreamStartSec));
        this.htmlStreamEstablished = false;
        this.htmlAudioIsSynthLoop = false;
        this.usingPreviewStream = false;
        this.clearClockTimer();
        if (!tr || !this.isPlaying) return;

        if (tr.source === 'radio' || tr.source === 'podcast') {
          this.isPlaying = false;
          this.syncAndroidNativeMedia(false, tr);
          this.onErrorCb?.(
            tr.source === 'radio'
              ? 'No se pudo conectar con esta emisora en directo.'
              : 'No se pudo reproducir este episodio de podcast.',
            { track: tr, code: 'STREAM_ERROR', detail: `Falló la conexión de audio (${tr.source}).` },
          );
          return;
        }

        // Recover transparently once from a transient mid-song cutoff before switching/failing
        if (this.htmlCutoffRetriedGen !== gen && prevSrc && prevSrc.includes('/api/catalog/track-stream')) {
          this.htmlCutoffRetriedGen = gen;
          const sep = prevSrc.includes('?') ? '&' : '?';
          const retryUrl = `${prevSrc.replace(/&startSec=\d+/g, '').replace(/&retry=\d+/g, '')}${sep}startSec=${resumePos}&retry=${Date.now()}`;
          void this.playHtmlAudioStream(retryUrl, tr, resumePos, gen, fallbackIds).then((ok) => {
            if (ok || this.playGeneration !== gen || !this.isPlaying) return;
            if (!this.isMobileAudioFirst() && !document.hidden && fallbackIds.length > 0) {
              this.holdHtmlAudioSession();
              void this.ensureYouTubePlayer().then((player) => {
                if (this.playGeneration !== gen || !this.isPlaying) return;
                if (player && this.startYouTubePlayback(fallbackIds, player, resumePos, gen)) return;
                void this.playPreviewOrSynth(tr, resumePos, gen);
              });
              return;
            }
            void this.playPreviewOrSynth(tr, resumePos, gen);
          });
          return;
        }

        if (!this.isMobileAudioFirst() && !document.hidden && fallbackIds.length > 0) {
          this.holdHtmlAudioSession();
          void this.ensureYouTubePlayer().then((player) => {
            if (this.playGeneration !== gen || !this.isPlaying) return;
            if (player && this.startYouTubePlayback(fallbackIds, player, resumePos, gen)) {
              return;
            }
            void this.playPreviewOrSynth(tr, resumePos, gen);
          });
          return;
        }
        void this.playPreviewOrSynth(tr, resumePos, gen);
      });
    }

    return audio;
  }

  private holdHtmlAudioSession(): void {
    if (typeof window === 'undefined' || this.isAndroidNative()) return;
    const audio = this.ensurePersistentHtmlAudio();
    const silentUrl = this.getSilentWavUrl();
    this.htmlAudioHoldingSession = true;
    this.htmlStreamTrack = null;
    this.htmlStreamEstablished = false;
    this.usingPreviewStream = false;
    audio.srcObject = null;
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0.005;
    if (audio.src !== silentUrl) {
      audio.src = silentUrl;
    }
    if (audio.paused) {
      void audio.play().catch(() => {});
    }
  }

  private async handoffYouTubeToBackgroundAudio(
    track: Track,
    resumeSec: number,
    gen: number,
  ): Promise<void> {
    if (!this.isPlaying || this.playGeneration !== gen) return;
    const candidateIds =
      this.ytResumeCandidates.length > 0 ? [...this.ytResumeCandidates] : [...this.ytCandidates];
    this.ytResumeCandidates = candidateIds;
    this.ytResumePositionSec = Math.max(0, resumeSec);
    this.ytSuspendedToFallback = true;

    const fallbackUrl =
      this.ytBackgroundFallbackUrl ||
      (hasBackendServer()
        ? buildTrackStreamUrl({
            videoIds: candidateIds,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: track.durationMs > 0 ? Math.round(track.durationMs / 1000) : undefined,
            mode: 'full',
          })
        : '');

    if (isNativeApp() && (candidateIds.length > 0 || track.title)) {
      const cands = await fetchFullTrackDirectAudioCandidates(
        candidateIds,
        track.title,
        track.artist,
        track.durationMs > 0 ? Math.round(track.durationMs / 1000) : undefined,
      );
      const first = cands[0];
      if (first?.url && this.isPlaying && this.playGeneration === gen) {
        this.stopYtOnly(true);
        if (
          this.isAndroidNative() &&
          (await this.playNativeAudioStream(
            first.url,
            track,
            resumeSec,
            gen,
            first.userAgent || NATIVE_VR_USER_AGENT,
            candidateIds,
            cands,
          ))
        ) {
          return;
        }
        const ok = await this.playHtmlAudioStream(first.url, track, resumeSec, gen, candidateIds);
        if (ok) return;
      }
    }

    if (!this.isPlaying || this.playGeneration !== gen) return;
    this.stopYtOnly(true);

    if (fallbackUrl) {
      if (
        this.isAndroidNative() &&
        (await this.playNativeAudioStream(fallbackUrl, track, resumeSec, gen, 'Sonora/1.1', candidateIds))
      ) {
        return;
      }
      const ok = await this.playHtmlAudioStream(fallbackUrl, track, resumeSec, gen, candidateIds);
      if (ok) return;
    }

    if (!this.isPlaying || this.playGeneration !== gen) return;
    await this.playPreviewOrSynth(track, resumeSec, gen);
  }

  private restoreYouTubeFromBackground(): void {
    if (
      !this.isPlaying ||
      this.usingNativeService ||
      !this.ytSuspendedToFallback ||
      !this.currentTrack ||
      this.ytResumeCandidates.length === 0 ||
      document.hidden
    ) {
      return;
    }
    const track = this.currentTrack;
    const gen = this.playGeneration;
    const candidateIds = [...this.ytResumeCandidates];
    const totalExpected =
      track.durationMs > 0 ? Math.round(track.durationMs / 1000) : this.durationSec;
    const elapsedInFallback = this.usingPreviewStream ? Math.max(0, this.positionSec) : 0;
    const resumeSec = Math.max(0, Math.floor(this.ytResumePositionSec + elapsedInFallback));
    this.ytSuspendedToFallback = false;

    if (totalExpected > 10 && resumeSec >= totalExpected - 4) {
      return;
    }

    this.holdHtmlAudioSession();
    void this.ensureYouTubePlayer().then((player) => {
      if (this.playGeneration !== gen || !this.isPlaying || document.hidden) return;
      if (player && this.startYouTubePlayback(candidateIds, player, resumeSec, gen)) {
        return;
      }
      void this.playPreviewOrSynth(track, resumeSec, gen);
    });
  }

  private ensureVisibilityHooks(): void {
    this.ensureNativeEventHook();
    if (this.isAndroidNative()) {
      prewarmNativeAudioResolvers();
    }
    if (this.visibilityHooked || typeof document === 'undefined') return;
    this.visibilityHooked = true;
    const handleVisibilityOrLifecycle = () => {
      if (!this.isPlaying || this.usingNativeService) return;
      if (document.hidden) {
        if (this.usingYouTubeStream && this.currentTrack) {
          let curPos = this.positionSec;
          try {
            const ytCur = this.ytPlayer?.getCurrentTime?.();
            if (typeof ytCur === 'number' && Number.isFinite(ytCur) && ytCur >= 0) {
              curPos = ytCur;
            }
          } catch {
            // Keep tracked positionSec
          }
          this.holdHtmlAudioSession();
          void this.handoffYouTubeToBackgroundAudio(
            this.currentTrack,
            Math.max(0, Math.floor(curPos)),
            this.playGeneration,
          );
          return;
        }
        if (this.usingPreviewStream && this.htmlAudio && !this.htmlAudioHoldingSession) {
          if (this.htmlAudio.paused) {
            void this.htmlAudio.play().catch(() => {});
          }
        } else {
          if (this.ctx && this.ctx.state !== 'running') {
            void this.ctx.resume().catch(() => {});
          }
          this.holdHtmlAudioSession();
        }
        return;
      }

      if (this.ytSuspendedToFallback && this.ytResumeCandidates.length > 0) {
        this.restoreYouTubeFromBackground();
        return;
      }
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      if (this.usingPreviewStream && this.htmlAudio && !this.htmlAudioHoldingSession) {
        if (this.htmlAudio.paused) {
          void this.htmlAudio.play().catch(() => {});
        }
      } else if (this.usingYouTubeStream && this.ytPlayer) {
        this.startKeepAlive();
        try {
          const st = this.ytPlayer.getPlayerState?.();
          if (st === 2 || st === -1 || st === 5) {
            this.ytPlayer.playVideo();
          }
        } catch {
          // Ignore YT state errors
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrLifecycle);
    window.addEventListener('pageshow', handleVisibilityOrLifecycle);
    window.addEventListener('online', handleVisibilityOrLifecycle);
    if (!this.isAndroidNative() && !isNativeApp()) {
      const prewarmYt = () => {
        if (!document.hidden && !this.ytPlayer) {
          void this.ensureYouTubePlayer();
        }
      };
      window.addEventListener('pointerdown', prewarmYt, { once: true, passive: true });
      window.addEventListener('keydown', prewarmYt, { once: true, passive: true });
    }
  }

  private getSilentWavUrl(): string {
    if (this.keepAliveUrl) return this.keepAliveUrl;
    // 1-second mono 8kHz 8-bit silent PCM WAV (all 0x80 = zero amplitude)
    const sampleRate = 8000;
    const numSamples = sampleRate;
    const buffer = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buffer);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples, true);
    new Uint8Array(buffer, 44).fill(128);
    const blob = new Blob([buffer], { type: 'audio/wav' });
    this.keepAliveUrl = URL.createObjectURL(blob);
    return this.keepAliveUrl;
  }

  private getSynthLoopAssets(track: Track): { blobUrl: string; dataUri: string; loopSec: number } {
    const bpm = track.bpm || 105;
    const keyIndex = track.keyIndex || 0;
    const cacheKey = `${bpm}:${keyIndex}`;
    const existing = this.synthLoopCache.get(cacheKey);
    if (existing) return existing;

    const rootFreq = SCALE_ROOTS[keyIndex % SCALE_ROOTS.length];
    const sampleRate = 22050;
    const eighthSec = 60 / bpm / 2;
    const totalSteps = 32;
    const loopSec = Math.max(4, totalSteps * eighthSec);
    const numSamples = Math.round(loopSec * sampleRate);
    const pcm = new Float32Array(numSamples);

    const addTone = (freq: number, startSec: number, durSec: number, gain: number, tri: boolean) => {
      const startIdx = Math.floor(startSec * sampleRate);
      const len = Math.max(1, Math.floor(durSec * sampleRate));
      for (let i = 0; i < len; i += 1) {
        const idx = (startIdx + i) % numSamples;
        const t = i / sampleRate;
        const env = i < sampleRate * 0.02 ? i / (sampleRate * 0.02) : Math.exp((-4.5 * i) / len);
        const phase = (t * freq) % 1;
        const wave = tri
          ? 1 - 4 * Math.abs(Math.round(phase - 0.25) - (phase - 0.25))
          : Math.sin(2 * Math.PI * phase);
        pcm[idx] += wave * gain * env;
      }
    };

    for (let step = 0; step < totalSteps; step += 1) {
      const stepTime = step * eighthSec;
      const barStep = step % 8;
      const chordIdx = Math.floor(step / 8) % CHORD_PROGRESSIONS.length;
      const chord = CHORD_PROGRESSIONS[chordIdx];

      if (barStep === 0) {
        for (const deg of chord) {
          const ratio = PENTATONIC_RATIOS[deg % PENTATONIC_RATIOS.length];
          const oct = deg >= PENTATONIC_RATIOS.length ? 2 : 1;
          addTone(rootFreq * ratio * oct, stepTime, 1.45, 0.09, true);
        }
      }
      if (barStep === 0 || barStep === 3 || barStep === 4) {
        const bassRatio = PENTATONIC_RATIOS[chord[0] % PENTATONIC_RATIOS.length];
        addTone((rootFreq * bassRatio) / 2, stepTime, 0.35, 0.19, false);
      }
      if (barStep % 2 === 0 || barStep === 5) {
        const noteDeg = chord[(step + chordIdx) % chord.length];
        const ratio = PENTATONIC_RATIOS[noteDeg % PENTATONIC_RATIOS.length];
        addTone(rootFreq * ratio * (barStep === 6 ? 4 : 2), stepTime, 0.35, 0.075, false);
      }
    }

    const headerSize = 44;
    const buffer = new ArrayBuffer(headerSize + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i += 1) {
      const clamped = Math.max(-0.95, Math.min(0.95, pcm[i]));
      view.setInt16(headerSize + i * 2, Math.round(clamped * 32767), true);
    }

    const bytes = new Uint8Array(buffer);
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    let bin = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      bin += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    const dataUri = `data:audio/wav;base64,${btoa(bin)}`;

    const asset = { blobUrl, dataUri, loopSec };
    if (this.synthLoopCache.size >= 12) {
      const oldestKey = this.synthLoopCache.keys().next().value;
      if (oldestKey) {
        const old = this.synthLoopCache.get(oldestKey);
        if (old?.blobUrl) URL.revokeObjectURL(old.blobUrl);
        this.synthLoopCache.delete(oldestKey);
      }
    }
    this.synthLoopCache.set(cacheKey, asset);
    return asset;
  }

  private startKeepAlive(): void {
    if (this.isAndroidNative()) return;
    if (typeof document === 'undefined' || !this.isPlaying || this.usingPreviewStream) return;
    this.holdHtmlAudioSession();
  }

  private stopKeepAlive(): void {
    if (this.htmlAudioHoldingSession && this.htmlAudio) {
      this.htmlAudioHoldingSession = false;
      if (!this.htmlAudio.paused) {
        this.htmlAudio.pause();
      }
    }
  }

  private ensureContext(): AudioContext {
    this.ensureVisibilityHooks();
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.ctx.addEventListener('statechange', () => {
        if (
          this.isPlaying &&
          !this.usingPreviewStream &&
          !this.usingYouTubeStream &&
          this.ctx &&
          this.ctx.state !== 'running'
        ) {
          void this.ctx.resume().catch(() => {});
        }
      });

      this.lowFilter = this.ctx.createBiquadFilter();
      this.lowFilter.type = 'lowshelf';
      this.lowFilter.frequency.value = 140;
      this.lowFilter.gain.value = this.eqBands.low;

      this.midFilter = this.ctx.createBiquadFilter();
      this.midFilter.type = 'peaking';
      this.midFilter.frequency.value = 1000;
      this.midFilter.Q.value = 1.1;
      this.midFilter.gain.value = this.eqBands.mid;

      this.highFilter = this.ctx.createBiquadFilter();
      this.highFilter.type = 'highshelf';
      this.highFilter.frequency.value = 5200;
      this.highFilter.gain.value = this.eqBands.high;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.82;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume * 0.45;

      this.lowFilter.connect(this.midFilter);
      this.midFilter.connect(this.highFilter);
      this.highFilter.connect(this.analyser);
      this.analyser.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private getFullTrackCacheKey(track: Track): string {
    return `${track.id}::${track.title.toLowerCase()}::${track.artist.toLowerCase()}::${(track.album || '').toLowerCase()}`;
  }

  private ensurePersistentTrackCacheLoaded(): void {
    if (this.persistentTrackCacheLoaded) return;
    this.persistentTrackCacheLoaded = true;
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem('sonora_resolved_video_ids_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, { ids?: string[]; ts?: number }>;
        const now = Date.now();
        for (const [k, entry] of Object.entries(parsed || {})) {
          if (!entry || !Array.isArray(entry.ids) || entry.ids.length === 0) continue;
          const valid = entry.ids.filter((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id));
          if (valid.length > 0) {
            // No expiration: keep working links permanently until they actually fail
            this.fullTrackCache.set(k, valid);
            this.persistentTrackCacheMeta.set(k, Number(entry.ts || now));
          }
        }
      }
    } catch {
      // Ignore malformed/unavailable storage
    }
    this.ensurePersistentDirectUrlsLoaded();
  }

  private ensurePersistentDirectUrlsLoaded(): void {
    if (this.persistentDirectUrlsLoaded) return;
    this.persistentDirectUrlsLoaded = true;
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem('sonora_resolved_direct_urls_v1');
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<
        string,
        { ts?: number; candidates?: NativeAudioCandidate[]; videoIds?: string[] }
      >;
      const now = Date.now();
      for (const [k, entry] of Object.entries(parsed || {})) {
        if (!entry || !Array.isArray(entry.candidates) || entry.candidates.length === 0) continue;
        const validCands = entry.candidates.filter(
          (c) => c && typeof c.url === 'string' && c.url.startsWith('https://') && c.source !== 'youtube',
        );
        if (validCands.length > 0) {
          this.prefetchedNativeCandidates.set(k, {
            ts: Number(entry.ts || now),
            candidates: validCands,
            videoIds: Array.isArray(entry.videoIds) ? entry.videoIds : [],
          });
        }
      }
    } catch {
      // Ignore malformed/unavailable storage
    }
  }

  private saveWorkingDirectCandidate(
    cacheKey: string,
    cand: NativeAudioCandidate,
    videoIds: string[],
  ): void {
    if (!cand?.url || cand.source === 'youtube') return;
    const prev = this.prefetchedNativeCandidates.get(cacheKey);
    const merged: NativeAudioCandidate[] = [cand];
    const seen = new Set<string>([cand.url]);
    if (prev?.candidates) {
      for (const c of prev.candidates) {
        if (c?.url && !seen.has(c.url) && c.source !== 'youtube') {
          seen.add(c.url);
          merged.push(c);
        }
      }
    }
    this.prefetchedNativeCandidates.set(cacheKey, {
      ts: Date.now(),
      candidates: merged.slice(0, 6),
      videoIds: videoIds.length > 0 ? videoIds : (prev?.videoIds ?? []),
    });
    this.schedulePersistDirectUrls();
  }

  private removePersistentDirectUrl(cacheKey: string): void {
    for (const k of Array.from(this.savedDirectUrlKeys)) {
      if (k.startsWith(`${cacheKey}::`)) {
        this.savedDirectUrlKeys.delete(k);
      }
    }
    this.schedulePersistDirectUrls();
  }

  private schedulePersistDirectUrls(): void {
    if (typeof window === 'undefined') return;
    if (this.persistentDirectCacheSaveTimer !== null) return;
    this.persistentDirectCacheSaveTimer = window.setTimeout(() => {
      this.persistentDirectCacheSaveTimer = null;
      try {
        const entries = Array.from(this.prefetchedNativeCandidates.entries())
          .map(([k, val]) => ({
            k,
            ts: val.ts || Date.now(),
            candidates: val.candidates.filter((c) => c?.url && c.source !== 'youtube').slice(0, 3),
            videoIds: val.videoIds.slice(0, 3),
          }))
          .filter((e) => e.candidates.length > 0)
          .sort((a, b) => b.ts - a.ts)
          .slice(0, 1200);
        const obj: Record<string, { ts: number; candidates: NativeAudioCandidate[]; videoIds: string[] }> = {};
        for (const e of entries) {
          obj[e.k] = { ts: e.ts, candidates: e.candidates, videoIds: e.videoIds };
        }
        window.localStorage.setItem('sonora_resolved_direct_urls_v1', JSON.stringify(obj));
      } catch {
        // Ignore quota errors
      }
    }, 1000);
  }

  private schedulePersistTrackCache(): void {
    if (typeof window === 'undefined') return;
    if (this.persistentCacheSaveTimer !== null) return;
    this.persistentCacheSaveTimer = window.setTimeout(() => {
      this.persistentCacheSaveTimer = null;
      try {
        const entries = Array.from(this.fullTrackCache.entries())
          .map(([k, ids]) => ({ k, ids, ts: this.persistentTrackCacheMeta.get(k) || Date.now() }))
          .sort((a, b) => b.ts - a.ts)
          .slice(0, 2500);
        const obj: Record<string, { ids: string[]; ts: number }> = {};
        for (const e of entries) {
          obj[e.k] = { ids: e.ids, ts: e.ts };
        }
        window.localStorage.setItem('sonora_resolved_video_ids_v1', JSON.stringify(obj));
      } catch {
        // Ignore quota errors
      }
    }, 800);
  }

  private resolveFullTrackIds(track: Track, forceRefresh = false): Promise<string[]> {
    if (track.source === 'catalog' || track.source === 'radio' || track.source === 'podcast') {
      return Promise.resolve([]);
    }
    if (track.id.startsWith('yt_')) {
      const rawVid = track.id.slice(3);
      if (/^[A-Za-z0-9_-]{11}$/.test(rawVid)) {
        return Promise.resolve([rawVid]);
      }
    }
    this.ensurePersistentTrackCacheLoaded();
    const key = this.getFullTrackCacheKey(track);
    if (!forceRefresh) {
      const cached = this.fullTrackCache.get(key);
      if (cached && cached.length > 0) return Promise.resolve(cached);
    } else {
      this.fullTrackCache.delete(key);
      this.persistentTrackCacheMeta.delete(key);
      this.schedulePersistTrackCache();
    }

    const inflight = !forceRefresh ? this.inflightFullTrack.get(key) : undefined;
    if (inflight) return inflight;

    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
    const req = fetchFullTrackVideoIds(track.title, track.artist, expectedDur, track.album, forceRefresh)
      .then((ids) => {
        if (ids.length > 0) {
          this.fullTrackCache.set(key, ids);
          this.persistentTrackCacheMeta.set(key, Date.now());
          this.schedulePersistTrackCache();
        }
        return ids;
      })
      .catch(() => [] as string[])
      .finally(() => {
        this.inflightFullTrack.delete(key);
      });

    this.inflightFullTrack.set(key, req);
    return req;
  }

  private resolveServerStreamCached(
    track: Track,
    ids: string[],
  ): Promise<{
    hasFull: boolean;
    hasFallback: boolean;
    streamMode: 'full' | 'fallback' | 'none';
    videoIds: string[];
    directUrl?: string;
    isDirect?: boolean;
    source?: string;
    errorCode?: string;
    errorMessage?: string;
    errorDetail?: string;
    sourcesChecked?: string[];
  }> {
    const cacheKey = this.getFullTrackCacheKey(track);
    const cached = this.prefetchedStreamMap.get(cacheKey);
    if (cached && (cached.hasFull || cached.hasFallback)) {
      return Promise.resolve(cached);
    }
    const inflight = this.inflightStreamResolve.get(cacheKey);
    if (inflight) return inflight;

    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
    const req = resolveTrackStreamOnServer(
      ids,
      track.title,
      track.artist,
      expectedDur,
      track.previewUrl,
      track.album,
    )
      .then((status) => {
        const entry = { ...status, videoIds: ids };
        if (status.hasFull || status.hasFallback) {
          this.prefetchedStreamMap.set(cacheKey, entry);
        }
        return entry;
      })
      .finally(() => {
        this.inflightStreamResolve.delete(cacheKey);
      });

    this.inflightStreamResolve.set(cacheKey, req);
    return req;
  }

  private ensureYouTubePlayer(): Promise<YTPlayerInstance | null> {
    if (this.ytPlayer) return Promise.resolve(this.ytPlayer);
    if (this.ytReadyPromise) return this.ytReadyPromise;

    this.lastYtInitError = null;
    this.ytReadyPromise = new Promise<YTPlayerInstance | null>((resolve) => {
      let settled = false;
      const finish = (player: YTPlayerInstance | null, errReason?: string) => {
        if (settled) return;
        settled = true;
        if (!player && errReason) {
          this.lastYtInitError = errReason;
        }
        resolve(player);
      };

      const timeout = window.setTimeout(() => {
        const host = document.getElementById('sonora-yt-host');
        if (host && !this.ytPlayer) {
          host.replaceChildren();
        }
        finish(null, 'ready_timeout_9s');
      }, 9000);

      const mountPlayer = () => {
        if (!window.YT?.Player) {
          window.clearTimeout(timeout);
          finish(null, 'api_missing_yt');
          return;
        }
        let host = document.getElementById('sonora-yt-host');
        if (!host) {
          host = document.createElement('div');
          host.id = 'sonora-yt-host';
          host.style.position = 'fixed';
          host.style.right = '0';
          host.style.bottom = '0';
          host.style.width = '240px';
          host.style.height = '135px';
          host.style.opacity = '0.001';
          host.style.pointerEvents = 'none';
          host.style.zIndex = '0';
          document.body.appendChild(host);
        }

        const mountEl = document.createElement('div');
        mountEl.id = 'sonora-yt-mount';
        host.replaceChildren(mountEl);

        const origin = window.location.origin;
        try {
          new window.YT.Player(mountEl, {
            width: 240,
            height: 135,
            host: 'https://www.youtube.com',
            playerVars: {
              autoplay: 1,
              controls: 0,
              disablekb: 1,
              fs: 0,
              modestbranding: 1,
              playsinline: 1,
              rel: 0,
              enablejsapi: 1,
              origin,
              widget_referrer: origin,
            },
            events: {
              onReady: (ev) => {
                window.clearTimeout(timeout);
                this.ytPlayer = ev.target;
                this.lastYtInitError = null;
                const readyIframe = host?.querySelector('iframe') as HTMLIFrameElement | null;
                if (readyIframe) {
                  readyIframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
                  readyIframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
                }
                finish(ev.target);
              },
              onStateChange: (ev) => {
                this.handleYtStateChange(ev.data, ev.target);
              },
              onError: (ev: { data?: number }) => {
                this.lastYtErrorCode = typeof ev?.data === 'number' ? ev.data : null;
                this.handleYtError();
              },
            },
          });
          const createdIframe = host.querySelector('iframe') as HTMLIFrameElement | null;
          if (createdIframe) {
            createdIframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
            createdIframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
          }
        } catch (err) {
          window.clearTimeout(timeout);
          host.replaceChildren();
          finish(null, `init_exception: ${err instanceof Error ? err.message : String(err)}`);
        }
      };

      if (window.YT?.Player) {
        mountPlayer();
        return;
      }

      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevReady?.();
        mountPlayer();
      };

      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.onerror = () => {
          window.clearTimeout(timeout);
          script.remove();
          finish(null, 'api_script_error');
        };
        document.head.appendChild(script);
      }
    }).then((player) => {
      if (!player) {
        this.ytReadyPromise = null;
        this.ytPlayer = null;
        // Don't keep direct YouTube blocked if the IFrame fallback itself isn't usable here
        this.ytDirectBlockedUntilMs = 0;
      }
      return player;
    });

    return this.ytReadyPromise;
  }

  private handleYtStateChange(state: number, player: YTPlayerInstance): void {
    if (!this.usingYouTubeStream) return;
    // 1 = PLAYING, 2 = PAUSED, 3 = BUFFERING, 0 = ENDED
    if (state === 1) {
      this.ytHasStartedPlaying = true;
      this.ytAutoResumeAttempts = 0;
      this.lastYtErrorCode = null;
      this.nativePendingFallbackError = null;
      this.clearYtWatchdog();
      this.clearYtBgFallbackTimer();
      this.startKeepAlive();
      // Promote the proven-working YouTube videoId to index 0 and save permanently
      if (this.currentTrack && !this.currentTrack.id.startsWith('yt_')) {
        const workingId = this.ytCandidates[this.ytCandidateIndex];
        if (workingId && /^[A-Za-z0-9_-]{11}$/.test(workingId)) {
          const cacheKey = this.getFullTrackCacheKey(this.currentTrack);
          const reordered = [workingId, ...this.ytCandidates.filter((id) => id !== workingId)];
          this.fullTrackCache.set(cacheKey, reordered);
          this.persistentTrackCacheMeta.set(cacheKey, Date.now());
          this.schedulePersistTrackCache();
        }
      }
      if (isNativeApp()) {
        this.syncAndroidNativeMedia(true, this.currentTrack);
      }
      if (this.muted) player.mute();
      else {
        player.unMute();
        player.setVolume(Math.round(this.volume * 100));
      }
      const dur = player.getDuration();
      if (Number.isFinite(dur) && dur > 10) {
        this.durationSec = Math.round(dur);
      }
      const cur = player.getCurrentTime();
      if (Number.isFinite(cur) && cur >= 0) {
        this.positionSec = cur;
      }
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      this.startYtPollTimer();
    } else if (state === 2) {
      // Mobile browsers often force-pause YouTube video embeds when screen locks or switching apps.
      if (this.isPlaying && this.currentTrack) {
        if (this.ytAutoResumeAttempts < 2) {
          this.ytAutoResumeAttempts += 1;
          window.setTimeout(() => {
            if (this.isPlaying && this.usingYouTubeStream && this.ytPlayer === player) {
              try {
                player.playVideo();
              } catch {
                // Ignore
              }
            }
          }, 120);
        }
        if (document.hidden && this.ytBgFallbackTimer === null) {
          const gen = this.playGeneration;
          const track = this.currentTrack;
          const resumeSec = Math.max(0, Math.floor(this.positionSec));
          this.ytBgFallbackTimer = window.setTimeout(() => {
            this.ytBgFallbackTimer = null;
            if (!this.isPlaying || !this.usingYouTubeStream || this.playGeneration !== gen) return;
            const st = this.ytPlayer?.getPlayerState?.();
            if (st === 1 || st === 3) return;
            void this.handoffYouTubeToBackgroundAudio(track, resumeSec, gen);
          }, 250);
        }
      }
    } else if (state === 3) {
      this.clearYtWatchdog();
      this.clearYtBgFallbackTimer();
    } else if (state === 0) {
      const cur = player.getCurrentTime();
      if (this.ytHasStartedPlaying && (cur > 3 || this.durationSec <= 15)) {
        this.isPlaying = false;
        this.clearYtTimers();
        this.stopKeepAlive();
        this.syncAndroidNativeMedia(false, this.currentTrack);
        this.onEndedCb?.();
      }
    }
  }

  private handleYtError(): void {
    if (!this.usingYouTubeStream || !this.currentTrack) return;
    this.clearYtWatchdog();
    const gen = this.playGeneration;
    const track = this.currentTrack;
    const cacheKey = this.getFullTrackCacheKey(track);
    const prefetched = this.prefetchedStreamMap.get(cacheKey);
    const nextIdx = this.ytCandidateIndex + 1;
    const maxYtAttempts = prefetched?.hasFull ? Math.min(2, this.ytCandidates.length) : this.ytCandidates.length;

    if (nextIdx < maxYtAttempts && this.ytPlayer) {
      this.ytCandidateIndex = nextIdx;
      this.ytHasStartedPlaying = false;
      this.ytPlayer.loadVideoById({ videoId: this.ytCandidates[nextIdx], startSeconds: 0 });
      this.ytPlayer.playVideo();
      this.armYtWatchdog(gen);
      return;
    }

    const triedIds = new Set(this.ytCandidates);
    // If the permanently cached link(s) died, evict them and search fresh once!
    if (
      !track.id.startsWith('yt_') &&
      this.ytRefreshAttemptedGen !== gen &&
      this.ytPlayer &&
      track.title
    ) {
      this.ytRefreshAttemptedGen = gen;
      this.fullTrackCache.delete(cacheKey);
      this.persistentTrackCacheMeta.delete(cacheKey);
      this.schedulePersistTrackCache();
      const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
      void fetchFullTrackVideoIds(track.title, track.artist, expectedDur, track.album, true).then((freshIds) => {
        if (this.playGeneration !== gen || !this.isPlaying || !this.usingYouTubeStream || !this.ytPlayer) {
          return;
        }
        const unseen = freshIds.filter((id) => !triedIds.has(id));
        if (unseen.length > 0) {
          this.ytCandidates = [...this.ytCandidates, ...unseen];
          this.fullTrackCache.set(cacheKey, unseen);
          this.persistentTrackCacheMeta.set(cacheKey, Date.now());
          this.schedulePersistTrackCache();
          this.ytCandidateIndex = triedIds.size;
          this.ytHasStartedPlaying = false;
          this.ytPlayer.loadVideoById({ videoId: unseen[0], startSeconds: 0 });
          this.ytPlayer.playVideo();
          this.armYtWatchdog(gen);
          return;
        }
        this.ytFailedGen = gen;
        this.stopYtOnly(true);
        void this.playPreviewOrSynth(track, 0, gen);
      });
      return;
    }
    if (
      track.id.startsWith('yt_') &&
      this.ytAltSearchedGen !== gen &&
      this.ytPlayer &&
      track.title
    ) {
      this.ytAltSearchedGen = gen;
      const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
      void fetchFullTrackVideoIds(track.title, track.artist, expectedDur, track.album, true).then((altIds) => {
        if (this.playGeneration !== gen || !this.isPlaying || !this.usingYouTubeStream || !this.ytPlayer) {
          return;
        }
        const fresh = altIds.filter((id) => !triedIds.has(id));
        if (fresh.length > 0) {
          this.ytCandidates = [...this.ytCandidates, ...fresh];
          this.fullTrackCache.set(cacheKey, this.ytCandidates);
          this.ytCandidateIndex = triedIds.size;
          this.ytHasStartedPlaying = false;
          this.ytPlayer.loadVideoById({ videoId: fresh[0], startSeconds: 0 });
          this.ytPlayer.playVideo();
          this.armYtWatchdog(gen);
          return;
        }
        this.ytFailedGen = gen;
        this.stopYtOnly(true);
        void this.playPreviewOrSynth(track, 0, gen);
      });
      return;
    }

    this.ytFailedGen = gen;
    this.stopYtOnly(true);
    if (this.nativePendingFallbackError && this.nativePendingFallbackError.gen === gen) {
      const pending = this.nativePendingFallbackError;
      this.nativePendingFallbackError = null;
      const ytNote =
        this.lastYtErrorCode !== null
          ? ` · YouTube IFrame: error ${this.lastYtErrorCode}`
          : ' · YouTube IFrame: no inició';
      this.isPlaying = false;
      this.syncAndroidNativeMedia(false, pending.track);
      this.onErrorCb?.(pending.message, {
        track: pending.track,
        code: pending.code,
        detail: `${pending.detail.replace(/\.$/, '')}${ytNote}.`,
        sourcesChecked: pending.sourcesChecked,
      });
      return;
    }
    if (!isNativeApp() && hasBackendServer()) {
      const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
      void this.resolveServerStreamCached(track, this.ytCandidates).then((st) => {
        if (this.playGeneration !== gen || !this.isPlaying) return;
        if (st.hasFull && st.isDirect) {
          const fullUrl = buildTrackStreamUrl({
            videoIds: this.ytCandidates,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: expectedDur,
            mode: 'full',
          });
          void this.playHtmlAudioStream(fullUrl, track, 0, gen, this.ytCandidates).then((ok) => {
            if (!ok && this.playGeneration === gen && this.isPlaying) {
              void this.playPreviewOrSynth(track, 0, gen);
            }
          });
          return;
        }
        void this.playPreviewOrSynth(track, 0, gen);
      });
      return;
    }
    void this.playPreviewOrSynth(track, 0, gen);
  }

  private startYtPollTimer(): void {
    this.clearYtPollTimer();
    this.ytPollTimer = window.setInterval(() => {
      if (!this.usingYouTubeStream || !this.isPlaying || !this.ytPlayer) return;
      const dur = this.ytPlayer.getDuration();
      if (Number.isFinite(dur) && dur > 10) {
        this.durationSec = Math.round(dur);
      }
      const cur = this.ytPlayer.getCurrentTime();
      if (Number.isFinite(cur) && cur >= 0) {
        this.positionSec = cur;
      }
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
    }, 250);
  }

  private armYtWatchdog(gen: number): void {
    this.clearYtWatchdog();
    this.ytNudgeTimer = window.setTimeout(() => {
      this.ytNudgeTimer = null;
      if (this.playGeneration !== gen || !this.usingYouTubeStream || !this.isPlaying) return;
      const state = this.ytPlayer?.getPlayerState?.();
      if (!this.ytHasStartedPlaying && (state === -1 || state === 5 || state === 2)) {
        try {
          this.ytPlayer?.playVideo();
        } catch {
          // Ignore nudge failure
        }
      }
    }, 1200);
    this.ytWatchdogTimer = window.setTimeout(() => {
      if (this.playGeneration !== gen || !this.usingYouTubeStream || !this.isPlaying) return;
      const state = this.ytPlayer?.getPlayerState?.();
      if (this.ytHasStartedPlaying || state === 1 || state === 3) return;
      this.handleYtError();
    }, isNativeApp() ? 4200 : 3000);
  }

  private clearYtPollTimer(): void {
    if (this.ytPollTimer !== null) {
      window.clearInterval(this.ytPollTimer);
      this.ytPollTimer = null;
    }
  }

  private clearYtWatchdog(): void {
    if (this.ytNudgeTimer !== null) {
      window.clearTimeout(this.ytNudgeTimer);
      this.ytNudgeTimer = null;
    }
    if (this.ytWatchdogTimer !== null) {
      window.clearTimeout(this.ytWatchdogTimer);
      this.ytWatchdogTimer = null;
    }
  }

  private clearYtBgFallbackTimer(): void {
    if (this.ytBgFallbackTimer !== null) {
      window.clearTimeout(this.ytBgFallbackTimer);
      this.ytBgFallbackTimer = null;
    }
  }

  private clearYtTimers(): void {
    this.clearYtPollTimer();
    this.clearYtWatchdog();
    this.clearYtBgFallbackTimer();
  }

  private stopYtOnly(preserveFallbackContext = false): void {
    this.clearYtTimers();
    this.usingYouTubeStream = false;
    this.ytHasStartedPlaying = false;
    this.ytAutoResumeAttempts = 0;
    this.ytCandidates = [];
    this.ytCandidateIndex = 0;
    if (!preserveFallbackContext) {
      this.ytSuspendedToFallback = false;
      this.ytResumePositionSec = 0;
      this.ytResumeCandidates = [];
      this.ytBackgroundFallbackUrl = '';
    }
    try {
      this.ytPlayer?.pauseVideo();
    } catch {
      // Ignore if YT player isn't mounted yet
    }
  }

  public setCallbacks(
    onTimeUpdate: (posSec: number, durSec: number) => void,
    onEnded: () => void,
    onError?: (
      message: string,
      info?: { track?: Track; code?: string; detail?: string; sourcesChecked?: string[] },
    ) => void,
    onRemoteAction?: (action: 'play' | 'pause' | 'next' | 'prev') => void,
    onNativeTrackAdvanced?: (trackId: string) => void,
  ) {
    this.onTimeUpdateCb = onTimeUpdate;
    this.onEndedCb = onEnded;
    this.onErrorCb = onError;
    this.onRemoteActionCb = onRemoteAction;
    this.onNativeTrackAdvancedCb = onNativeTrackAdvanced;
  }

  public hasLoadedTrack(trackId: string): boolean {
    return this.currentTrack?.id === trackId;
  }

  public syncCurrentTrackMetadata(track: Track): void {
    this.currentTrack = track;
    this.nativeTrack = track;
    this.durationSec = track.isLive ? 0 : Math.max(10, Math.round(track.durationMs / 1000));
  }

  public prefetchTrack(track: Track | null | undefined): void {
    if (!track) {
      this.queuedNextNativePayload = null;
      if (isNativeApp()) this.clearNextTrackOnNative();
      return;
    }

    if (track.source === 'catalog') {
      if (this.isAndroidNative() && track.previewUrl) {
        const payload = {
          trackId: track.id,
          title: track.title || 'Sonora',
          artist: track.artist || '',
          url: track.previewUrl,
          userAgent: '',
        };
        this.queuedNextNativePayload = payload;
        this.pushNextTrackToNative(payload);
      } else {
        this.queuedNextNativePayload = null;
        if (isNativeApp()) this.clearNextTrackOnNative();
      }
      return;
    }

    if (track.source === 'radio' || track.source === 'podcast') {
      this.queuedNextNativePayload = null;
      if (isNativeApp()) this.clearNextTrackOnNative();
      return;
    }

    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
    const cacheKey = this.getFullTrackCacheKey(track);

    if (this.isAndroidNative()) {
      const prefetchSeq = ++this.nativePrefetchSeq;
      const existingCached = this.prefetchedNativeCandidates.get(cacheKey);
      if (existingCached && existingCached.candidates.length > 0) {
        const best = existingCached.candidates[0];
        const payload = {
          trackId: track.id,
          title: track.title || 'Sonora',
          artist: track.artist || '',
          url: best.url,
          userAgent: best.userAgent,
          candidates: existingCached.candidates,
          videoIds: existingCached.videoIds,
        };
        this.queuedNextNativePayload = payload;
        this.pushNextTrackToNative(payload);
        return;
      }

      // Run SoundCloud/Audius immediately in parallel with YouTube search so next track is ALWAYS full-length and fast
      const altPromise = fetchAltTrackDirectAudioCandidates(track.title, track.artist, expectedDur, false, track.album);
      const ytIdsPromise = this.resolveFullTrackIds(track);
      let queuedFull = false;

      const queueFull = (candidates: NativeAudioCandidate[], videoIds: string[]) => {
        if (candidates.length === 0) return;
        const prev = this.prefetchedNativeCandidates.get(cacheKey);
        const mergedCandidates: NativeAudioCandidate[] = [];
        const seen = new Set<string>();
        const pushList = (list: NativeAudioCandidate[]) => {
          for (const c of list) {
            if (c?.url && !seen.has(c.url)) {
              seen.add(c.url);
              mergedCandidates.push(c);
            }
          }
        };
        pushList(candidates);
        if (prev && prev.candidates.length > 0) {
          pushList(prev.candidates);
        }
        // Prefer official YouTube album streams first, then SoundCloud progressive/HLS, then Audius
        mergedCandidates.sort((a, b) => {
          const rank = (c: NativeAudioCandidate) => {
            const id = c.videoId || '';
            if (!id.startsWith('sc_') && !id.startsWith('aud_')) return 0;
            if (id.startsWith('sc_prog_')) return 1;
            if (id.startsWith('sc_hls_')) return 2;
            return 3;
          };
          return rank(a) - rank(b);
        });
        const mergedIds = videoIds.length > 0 ? videoIds : (prev?.videoIds ?? []);
        this.prefetchedNativeCandidates.set(cacheKey, {
          ts: Date.now(),
          candidates: mergedCandidates,
          videoIds: mergedIds,
        });
        if (this.nativePrefetchSeq !== prefetchSeq) return;
        const firstId = mergedCandidates[0].videoId || '';
        if (queuedFull && (firstId.startsWith('sc_') || firstId.startsWith('aud_'))) {
          return;
        }
        queuedFull = true;
        const best = mergedCandidates[0];
        const payload = {
          trackId: track.id,
          title: track.title || 'Sonora',
          artist: track.artist || '',
          url: best.url,
          userAgent: best.userAgent,
          candidates: mergedCandidates,
          videoIds: mergedIds,
        };
        this.queuedNextNativePayload = payload;
        this.pushNextTrackToNative(payload);
      };

      void altPromise
        .then((altCands) => {
          if (altCands.length > 0) {
            queueFull(altCands, this.fullTrackCache.get(cacheKey) ?? []);
          }
        })
        .catch(() => {});

      void ytIdsPromise
        .then(async (ids) => {
          if (ids.length === 0) return;
          const allCands = await fetchFullTrackDirectAudioCandidates(
            ids,
            track.title,
            track.artist,
            expectedDur,
            false,
            track.album,
          );
          if (allCands.length > 0) {
            queueFull(allCands, ids);
          }
        })
        .catch(() => {});

      // Never queue a 30s previewUrl as queuedNextNativePayload; if no full track is ready yet,
      // onEnded will run playTrack() and resolve a full track on demand.
      this.queuedNextNativePayload = null;
      this.clearNextTrackOnNative();
      return;
    }

    void this.resolveFullTrackIds(track).then(async (ids) => {
      if (hasBackendServer()) {
        await this.resolveServerStreamCached(track, ids);
      }
    });
    if (!isNativeApp()) {
      void this.ensureYouTubePlayer();
    }
  }

  public warmTrack(track: Track | null | undefined): void {
    if (!track || track.source === 'catalog' || track.source === 'radio' || track.source === 'podcast') {
      return;
    }
    const cacheKey = this.getFullTrackCacheKey(track);
    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
    if (this.isAndroidNative()) {
      const existing = this.prefetchedNativeCandidates.get(cacheKey);
      if (existing && existing.candidates.length > 0) {
        return;
      }
      const altPromise = fetchAltTrackDirectAudioCandidates(track.title, track.artist, expectedDur, false, track.album);
      void altPromise
        .then((cands) => {
          if (cands.length > 0) {
            this.prefetchedNativeCandidates.set(cacheKey, {
              ts: Date.now(),
              candidates: cands,
              videoIds: this.fullTrackCache.get(cacheKey) ?? [],
            });
          }
        })
        .catch(() => {});
      void this.resolveFullTrackIds(track).catch(() => {});
      return;
    }
    if (hasBackendServer()) {
      void this.resolveServerStreamCached(track, []).catch(() => {});
    }
    void this.resolveFullTrackIds(track).catch(() => {});
  }

  public prewarmTracks(
    tracks: Track[],
    opts?: { front?: boolean; limit?: number; warmStreamsCount?: number },
  ): void {
    if (!tracks || tracks.length === 0) return;
    this.ensurePersistentTrackCacheLoaded();
    const limit = opts?.limit ?? 60;
    const warmStreamsCount = opts?.warmStreamsCount ?? 10;
    const slice = tracks.slice(0, limit);
    const items: Array<{ track: Track; warmStream: boolean }> = [];

    for (let i = 0; i < slice.length; i += 1) {
      const t = slice[i];
      if (!t || !t.title || t.source === 'catalog' || t.source === 'radio' || t.source === 'podcast') {
        continue;
      }
      const key = this.getFullTrackCacheKey(t);
      const wantStream = i < warmStreamsCount;
      const hasCachedIds = this.fullTrackCache.has(key) || t.id.startsWith('yt_');
      const hasCachedStream = this.isAndroidNative()
        ? (() => {
            const c = this.prefetchedNativeCandidates.get(key);
            return Boolean(c && c.candidates.length > 0);
          })()
        : this.prefetchedStreamMap.has(key);

      if (hasCachedIds && (!wantStream || hasCachedStream)) {
        this.prewarmDoneKeys.add(key);
        continue;
      }
      if (this.prewarmQueuedKeys.has(key)) {
        if (opts?.front) {
          const existingIdx = this.prewarmQueue.findIndex(
            (q) => this.getFullTrackCacheKey(q.track) === key,
          );
          if (existingIdx > 0) {
            const [existing] = this.prewarmQueue.splice(existingIdx, 1);
            if (wantStream) existing.warmStream = true;
            this.prewarmQueue.unshift(existing);
          } else if (existingIdx === 0 && wantStream) {
            this.prewarmQueue[0].warmStream = true;
          }
        }
        continue;
      }
      if (this.prewarmDoneKeys.has(key) && !wantStream) continue;

      this.prewarmQueuedKeys.add(key);
      items.push({ track: t, warmStream: wantStream });
    }

    if (items.length === 0) return;
    if (opts?.front) {
      this.prewarmQueue.unshift(...items);
    } else {
      this.prewarmQueue.push(...items);
    }
    const MAX_QUEUE = 500;
    if (this.prewarmQueue.length > MAX_QUEUE) {
      const dropped = this.prewarmQueue.splice(MAX_QUEUE);
      for (const d of dropped) {
        this.prewarmQueuedKeys.delete(this.getFullTrackCacheKey(d.track));
      }
    }
    this.pumpPrewarmQueue();
  }

  private pumpPrewarmQueue(): void {
    const MAX_WORKERS = 2;
    while (this.prewarmActiveWorkers < MAX_WORKERS && this.prewarmQueue.length > 0) {
      const job = this.prewarmQueue.shift();
      if (!job) break;
      const key = this.getFullTrackCacheKey(job.track);
      this.prewarmQueuedKeys.delete(key);
      this.prewarmActiveWorkers += 1;

      void (async () => {
        try {
          const ids = await this.resolveFullTrackIds(job.track);
          if (job.warmStream) {
            const expectedDur =
              job.track.durationMs > 35000 ? Math.round(job.track.durationMs / 1000) : undefined;
            if (this.isAndroidNative()) {
              const existing = this.prefetchedNativeCandidates.get(key);
              if (!existing || existing.candidates.length === 0) {
                const ytDirectAllowed = this.ytDirectBlockedUntilMs <= Date.now();
                const [altCands, ytCands] = await Promise.all([
                  fetchAltTrackDirectAudioCandidates(
                    job.track.title,
                    job.track.artist,
                    expectedDur,
                    false,
                    job.track.album,
                  ).catch(() => [] as NativeAudioCandidate[]),
                  ytDirectAllowed && ids.length > 0
                    ? fetchFullTrackDirectAudioCandidates(
                        ids,
                        job.track.title,
                        job.track.artist,
                        expectedDur,
                        false,
                        job.track.album,
                      ).catch(() => [] as NativeAudioCandidate[])
                    : Promise.resolve([] as NativeAudioCandidate[]),
                ]);
                const merged = [...ytCands, ...altCands];
                if (merged.length > 0) {
                  this.prefetchedNativeCandidates.set(key, {
                    ts: Date.now(),
                    candidates: merged,
                    videoIds: ids,
                  });
                }
              }
            } else if (hasBackendServer()) {
              await this.resolveServerStreamCached(job.track, ids).catch(() => null);
            }
          }
          this.prewarmDoneKeys.add(key);
        } catch {
          // Ignore background prewarm failures silently
        } finally {
          window.setTimeout(() => {
            this.prewarmActiveWorkers = Math.max(0, this.prewarmActiveWorkers - 1);
            this.pumpPrewarmQueue();
          }, 120);
        }
      })();
    }
  }

  public clearCachedTrack(track: Track): void {
    if (!track) return;
    this.ensurePersistentTrackCacheLoaded();
    const key = this.getFullTrackCacheKey(track);
    this.fullTrackCache.delete(key);
    this.persistentTrackCacheMeta.delete(key);
    this.prefetchedNativeCandidates.delete(key);
    this.prefetchedStreamMap.delete(key);
    this.prewarmDoneKeys.delete(key);
    this.prewarmQueuedKeys.delete(key);
    this.prewarmQueue = this.prewarmQueue.filter(
      (q) => this.getFullTrackCacheKey(q.track) !== key,
    );
    this.removePersistentDirectUrl(key);
    this.schedulePersistTrackCache();
  }

  public overrideResolvedTrack(track: Track, videoId: string, backupIds: string[] = []): void {
    if (!track || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return;
    this.clearCachedTrack(track);
    const key = this.getFullTrackCacheKey(track);
    const uniqueIds = Array.from(
      new Set([videoId, ...backupIds.filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id))]),
    ).slice(0, 5);
    this.fullTrackCache.set(key, uniqueIds);
    this.persistentTrackCacheMeta.set(key, Date.now());
    this.prewarmDoneKeys.add(key);
    this.schedulePersistTrackCache();
  }

  public async researchTracks(
    tracks: Track[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ updated: number; failed: number }> {
    const valid = tracks.filter(
      (t) => t && t.title && t.source !== 'catalog' && t.source !== 'radio' && t.source !== 'podcast',
    );
    if (valid.length === 0) return { updated: 0, failed: 0 };
    for (const t of valid) {
      this.clearCachedTrack(t);
    }
    let done = 0;
    let updated = 0;
    let failed = 0;
    let idx = 0;
    const workers = Math.min(2, valid.length);
    const runWorker = async () => {
      while (idx < valid.length) {
        const current = valid[idx];
        idx += 1;
        try {
          const ids = await this.resolveFullTrackIds(current, true);
          if (ids.length > 0) updated += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
        done += 1;
        onProgress?.(done, valid.length);
      }
    };
    await Promise.all(Array.from({ length: workers }, () => runWorker()));
    return { updated, failed };
  }

  private startYouTubePlayback(
    videoIds: string[],
    player: YTPlayerInstance,
    startSec: number,
    gen: number,
  ): boolean {
    this.usingYouTubeStream = true;
    this.ytCandidates = videoIds;
    this.ytCandidateIndex = 0;
    this.ytHasStartedPlaying = false;
    this.ytAutoResumeAttempts = 0;

    try {
      if (this.muted) player.mute();
      else {
        player.unMute();
        player.setVolume(Math.round(this.volume * 100));
      }
      player.loadVideoById({ videoId: videoIds[0], startSeconds: startSec });
      player.playVideo();
      this.startYtPollTimer();
      this.armYtWatchdog(gen);
      return true;
    } catch {
      this.stopYtOnly();
      return false;
    }
  }

  private async playNativeAudioStream(
    streamUrl: string,
    track: Track,
    startSec: number,
    gen: number,
    userAgent: string,
    fallbackVideoIds?: string[],
    allCandidates?: NativeAudioCandidate[],
    loopSynth = false,
  ): Promise<boolean> {
    if (this.playGeneration !== gen || !this.isPlaying || !streamUrl) return false;
    try {
      this.stopKeepAlive();
      const nativeGen = await this.invokeNativePlayUrl(
        streamUrl,
        track.title || 'Sonora',
        track.artist || '',
        userAgent,
        track.isLive || loopSynth ? 0 : Math.max(0, startSec),
        this.volume,
        this.muted,
        Boolean(track.isLive),
        loopSynth,
      );
      if (this.playGeneration !== gen || !this.isPlaying || !nativeGen || nativeGen <= 0) {
        return false;
      }
      this.usingNativeService = true;
      this.nativeLoopingSynth = loopSynth;
      this.nativeGen = nativeGen;
      this.nativePlayGen = gen;
      this.nativeTrack = track;
      this.nativeFallbackUrl = streamUrl;
      this.nativeFallbackVideoIds = fallbackVideoIds ? [...fallbackVideoIds] : [];
      this.nativeCandidates = allCandidates ? [...allCandidates] : [];
      this.nativeCandidateIndex = 0;
      this.nativeErrorHandled = false;
      this.nativeEndedHandled = false;
      if (this.queuedNextNativePayload && this.queuedNextNativePayload.trackId !== track.id) {
        this.pushNextTrackToNative(this.queuedNextNativePayload);
      }
      if (loopSynth) {
        this.synthAnchorMs = performance.now();
        this.synthAnchorPosSec = Math.max(0, startSec);
        this.startClockLoop();
      }
      if (!loopSynth && streamUrl && !streamUrl.startsWith('data:audio/')) {
        this.saveLastTrackToNative(
          track,
          track.isLive ? 0 : Math.max(0, startSec),
          this.durationSec,
          streamUrl,
          userAgent,
        );
      }
      this.startNativePollTimer();
      return true;
    } catch {
      this.usingNativeService = false;
      this.nativeLoopingSynth = false;
      this.clearNativePollTimer();
      return false;
    }
  }

  public async playTrack(track: Track, startSec = 0): Promise<void> {
    this.ensureVisibilityHooks();
    const gen = ++this.playGeneration;
    const isAndroidNative = this.isAndroidNative();
    const isMobileAudioFirst = this.isMobileAudioFirst();
    this.stopInternal(true, !isAndroidNative);
    this.currentTrack = track;
    this.positionSec = track.isLive ? 0 : Math.max(0, startSec);
    this.durationSec = track.isLive ? 0 : Math.max(10, Math.round(track.durationMs / 1000));
    this.stepIndex = 0;
    this.isPlaying = true;
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);

    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;

    // Fast synchronous HTMLAudioElement transition for Mobile Web/PWA, radios, podcasts, catalog, and prefetched tracks
    if (!isAndroidNative) {
      if ((track.source === 'radio' || track.source === 'podcast' || track.source === 'catalog') && track.previewUrl) {
        if (!(isNativeApp() && track.source === 'radio')) {
          const ok = await this.playHtmlAudioStream(track.previewUrl, track, startSec, gen);
          if (ok || this.playGeneration !== gen || !this.isPlaying) return;
        }
      } else if (track.source === 'catalog') {
        this.isPlaying = false;
        this.onErrorCb?.('Audio no disponible para esta pista.');
        return;
      } else {
        const cacheKey = this.getFullTrackCacheKey(track);
        const prefetched = this.prefetchedStreamMap.get(cacheKey);
        if (prefetched && prefetched.hasFull) {
          this.ytResumeCandidates = prefetched.videoIds;
          const fastUrl = prefetched.directUrl
            ? prefetched.directUrl
            : buildTrackStreamUrl({
                videoIds: prefetched.videoIds,
                title: track.title,
                artist: track.artist,
                album: track.album,
                durationSec: expectedDur,
                mode: 'full',
              });
          const fastOk = await this.playHtmlAudioStream(
            fastUrl,
            track,
            startSec,
            gen,
            prefetched.videoIds,
          );
          if (fastOk || this.playGeneration !== gen || !this.isPlaying) return;
          this.prefetchedStreamMap.delete(cacheKey);
        }

        // Synchronous full playback when prefetched/cached in foreground, or background full-audio when hidden
        const cachedIds = track.id.startsWith('yt_')
          ? [track.id.slice(3)].filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id))
          : (prefetched?.videoIds?.length ? prefetched.videoIds : this.fullTrackCache.get(cacheKey)) ?? [];

        if (!isNativeApp() && !document.hidden && cachedIds.length > 0 && this.ytPlayer) {
          this.holdHtmlAudioSession();
          this.ytResumeCandidates = cachedIds;
          this.ytBackgroundFallbackUrl = hasBackendServer()
            ? buildTrackStreamUrl({
                videoIds: cachedIds,
                title: track.title,
                artist: track.artist,
                album: track.album,
                durationSec: expectedDur,
                mode: 'full',
              })
            : '';
          if (this.startYouTubePlayback(cachedIds, this.ytPlayer, startSec, gen)) {
            return;
          }
        }

        if (
          !isNativeApp() &&
          document.hidden &&
          hasBackendServer()
        ) {
          const instantFullUrl = buildTrackStreamUrl({
            videoIds: cachedIds,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: expectedDur,
            mode: 'full',
          });
          const autoOk = await this.playHtmlAudioStream(
            instantFullUrl,
            track,
            startSec,
            gen,
            cachedIds,
          );
          if (autoOk) return;
          if (this.playGeneration !== gen || !this.isPlaying) return;
          this.isPlaying = false;
          this.onErrorCb?.(
            'No se encontró una versión completa original para esta canción (vistas previas de 30s desactivadas).',
            { track, code: 'NOT_FOUND', detail: 'No se pudo iniciar la reproducción en segundo plano.' },
          );
          return;
        }
      }

      if (!isNativeApp()) {
        this.holdHtmlAudioSession();
      }
    }

    if (track.source !== 'catalog' && track.source !== 'radio' && track.source !== 'podcast') {
      if (isAndroidNative) {
        // Keep foreground wakelocks active while resolving stream URL
        this.syncAndroidNativeMedia(true, track);
        if (this.queuedNextNativePayload?.trackId === track.id) {
          this.queuedNextNativePayload = null;
        }
        const cacheKey = this.getFullTrackCacheKey(track);

        const ytDirectBlocked = this.ytDirectBlockedUntilMs > Date.now();
        const prewarmedYtPromise = ytDirectBlocked ? this.ensureYouTubePlayer() : Promise.resolve(null);

        // Instant playback (0ms network wait) if this track has a saved working link!
        this.ensurePersistentTrackCacheLoaded();
        const prefetchedNative = this.prefetchedNativeCandidates.get(cacheKey);
        if (prefetchedNative && prefetchedNative.candidates.length > 0) {
          const usableCached = ytDirectBlocked
            ? prefetchedNative.candidates.filter((c) => c.source !== 'youtube')
            : prefetchedNative.candidates;
          for (let i = 0; i < usableCached.length; i += 1) {
            const cachedCand = usableCached[i];
            if (!cachedCand?.url) continue;
            if (
              await this.playNativeAudioStream(
                cachedCand.url,
                track,
                startSec,
                gen,
                cachedCand.userAgent || NATIVE_VR_USER_AGENT,
                prefetchedNative.videoIds,
                usableCached.slice(i),
              )
            ) {
              return;
            }
            if (this.playGeneration !== gen || !this.isPlaying) return;
          }
          if (!ytDirectBlocked) {
            this.prefetchedNativeCandidates.delete(cacheKey);
          }
        }

        const videoIdsPromise = this.resolveFullTrackIds(track);
        // Start SoundCloud & Audius immediately once (in-flight deduped in nativeCatalog.ts)
        const directAltPromise = fetchAltTrackDirectAudioCandidates(
          track.title,
          track.artist,
          expectedDur,
          false,
          track.album,
        );
        let resolvedVideoIds: string[] = [];
        const ytCandidatesPromise = videoIdsPromise.then(async (ids) => {
          resolvedVideoIds = ids;
          if (ids.length === 0 || ytDirectBlocked) return [] as NativeAudioCandidate[];
          return fetchFullTrackDirectAudioCandidates(ids, track.title, track.artist, expectedDur, false, track.album);
        });

        const mergeUnique = (lists: NativeAudioCandidate[][]): NativeAudioCandidate[] => {
          const out: NativeAudioCandidate[] = [];
          const seen = new Set<string>();
          for (const list of lists) {
            for (const c of list) {
              if (c?.url && !seen.has(c.url)) {
                seen.add(c.url);
                out.push(c);
              }
            }
          }
          return out;
        };

        let earlyYt: NativeAudioCandidate[] = [];
        let earlyAlt: NativeAudioCandidate[] = [];
        let ytSettled = false;
        let altSettled = false;
        const searchStartMs = Date.now();
        const TOTAL_SEARCH_BUDGET_MS = 10000;

        const ytTracked = ytCandidatesPromise
          .then((cands) => {
            earlyYt = cands;
            return cands;
          })
          .catch(() => [] as NativeAudioCandidate[])
          .finally(() => {
            ytSettled = true;
          });

        const altTracked = directAltPromise
          .then((cands) => {
            earlyAlt = cands;
            return cands;
          })
          .catch(() => [] as NativeAudioCandidate[])
          .finally(() => {
            altSettled = true;
          });

        const waitForFirstCandidates = (
          budgetMs: number,
          ignoreYt = false,
          ignoreAlt = false,
        ): Promise<'yt' | 'alt' | 'done' | 'timeout'> =>
          new Promise((resolve) => {
            if (!ignoreYt && earlyYt.length > 0) {
              resolve('yt');
              return;
            }
            if (!ignoreAlt && earlyAlt.length > 0) {
              resolve('alt');
              return;
            }
            if ((ignoreYt || ytSettled) && (ignoreAlt || altSettled)) {
              resolve('done');
              return;
            }
            let settled = false;
            const finish = (kind: 'yt' | 'alt' | 'done' | 'timeout') => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve(kind);
            };
            const timer = window.setTimeout(() => finish('timeout'), Math.max(200, budgetMs));
            if (!ignoreYt && !ytSettled) {
              void ytTracked.then((cands) => {
                if (cands.length > 0) finish('yt');
                else if (ignoreAlt || altSettled) finish('done');
              });
            }
            if (!ignoreAlt && !altSettled) {
              void altTracked.then((cands) => {
                if (cands.length > 0) finish('alt');
                else if (ignoreYt || ytSettled) finish('done');
              });
            }
          });

        const triedUrls = new Set<string>();
        const allFoundCandidates: NativeAudioCandidate[] = [];
        const tryCandidatesList = async (list: NativeAudioCandidate[]): Promise<boolean> => {
          const fresh = list.filter((c) => c?.url && !triedUrls.has(c.url));
          if (fresh.length === 0) return false;
          for (const c of fresh) {
            triedUrls.add(c.url);
            allFoundCandidates.push(c);
          }
          for (let i = 0; i < fresh.length; i += 1) {
            const cand = fresh[i];
            if (
              await this.playNativeAudioStream(
                cand.url,
                track,
                startSec,
                gen,
                cand.userAgent || NATIVE_VR_USER_AGENT,
                resolvedVideoIds,
                fresh.slice(i),
              )
            ) {
              this.prefetchedNativeCandidates.set(cacheKey, {
                ts: Date.now(),
                candidates: mergeUnique([fresh.slice(i), allFoundCandidates]),
                videoIds: resolvedVideoIds,
              });
              return true;
            }
            if (this.playGeneration !== gen || !this.isPlaying) return true;
          }
          return false;
        };

        const isHlsCand = (c: NativeAudioCandidate) =>
          c.videoId.startsWith('sc_hls_') || c.videoId.startsWith('pt_hls_');

        // Fast path: when direct googlevideo.com URLs returned HTTP 403 recently, jump straight
        // to the prewarmed YouTube IFrame Player once videoIds arrive (~0.8-2s total startup)
        // unless a verified official open-archive stream is already available for ExoPlayer.
        if (ytDirectBlocked && !document.hidden) {
          const fastIds = await Promise.race([
            videoIdsPromise.then((ids) => {
              resolvedVideoIds = ids;
              return ids;
            }),
            new Promise<string[]>((resolve) => window.setTimeout(() => resolve([]), 2600)),
          ]);
          if (this.playGeneration !== gen || !this.isPlaying) return;
          const verifiedFastAlt = earlyAlt.filter((c) => Boolean(c.isVerifiedOfficial));
          if (verifiedFastAlt.length > 0) {
            const orderedVerified = mergeUnique([
              verifiedFastAlt.filter((c) => !isHlsCand(c)),
              verifiedFastAlt.filter((c) => isHlsCand(c)),
            ]);
            if (await tryCandidatesList(orderedVerified)) return;
            if (this.playGeneration !== gen || !this.isPlaying) return;
          }
          if (fastIds.length > 0) {
            const ytPlayer = await prewarmedYtPromise;
            if (this.playGeneration !== gen || !this.isPlaying) return;
            if (ytPlayer) {
              this.nativeYtIframeFallbackGen = gen;
              this.nativePendingFallbackError = {
                gen,
                track,
                message: 'No se pudo reproducir la canción en YouTube desde el móvil.',
                code: 'STREAM_ERROR',
                detail: 'Streams directos de YouTube bloqueados temporalmente (HTTP 403).',
                sourcesChecked: ['YouTube Music', 'SoundCloud', 'Audius', 'Odysee', 'Dailymotion'],
              };
              this.lastYtErrorCode = null;
              this.syncAndroidNativeMedia(true, track);
              if (this.startYouTubePlayback(fastIds, ytPlayer, startSec, gen)) {
                return;
              }
              this.nativePendingFallbackError = null;
            }
          }
        }

        // Start playback quickly on verified official candidates from either YT or open archives.
        // If only unverified SoundCloud/Audius uploads arrive first, wait up to 1600ms for official
        // YouTube Music so fan covers/retunings/remixes never beat the original studio track.
        let winner = await waitForFirstCandidates(TOTAL_SEARCH_BUDGET_MS);
        if (this.playGeneration !== gen || !this.isPlaying) return;

        if (winner === 'alt') {
          const verifiedAltCheck = earlyAlt.filter((c) => Boolean(c.isVerifiedOfficial));
          if (verifiedAltCheck.length === 0 && !ytSettled && !ytDirectBlocked) {
            const waitOfficialMs = Math.min(550, Math.max(200, TOTAL_SEARCH_BUDGET_MS - (Date.now() - searchStartMs)));
            const ytWinner = await waitForFirstCandidates(waitOfficialMs, false, true);
            if (this.playGeneration !== gen || !this.isPlaying) return;
            if (ytWinner === 'yt') {
              winner = 'yt';
            }
          }
        }

        if (winner === 'yt' || winner === 'alt') {
          const verifiedAlt = earlyAlt.filter((c) => Boolean(c.isVerifiedOfficial));
          const unverifiedAlt = earlyAlt.filter((c) => !c.isVerifiedOfficial);
          const verifiedNonHls = verifiedAlt.filter((c) => !isHlsCand(c));
          const verifiedHls = verifiedAlt.filter((c) => isHlsCand(c));
          const unverifiedNonHls = unverifiedAlt.filter((c) => !isHlsCand(c));
          const unverifiedHls = unverifiedAlt.filter((c) => isHlsCand(c));
          const orderedFirst =
            winner === 'yt'
              ? mergeUnique([earlyYt, verifiedNonHls, verifiedHls, unverifiedNonHls, unverifiedHls])
              : mergeUnique([verifiedNonHls, earlyYt, verifiedHls, unverifiedNonHls, unverifiedHls]);
          if (await tryCandidatesList(orderedFirst)) return;
          if (this.playGeneration !== gen || !this.isPlaying) return;

          // If the first winner's candidates all failed in ExoPlayer, wait for the OTHER promise if still running!
          const remainingBudget = TOTAL_SEARCH_BUDGET_MS - (Date.now() - searchStartMs);
          if (remainingBudget > 250 && (!ytSettled || !altSettled)) {
            winner = await waitForFirstCandidates(
              remainingBudget,
              winner === 'yt' && earlyYt.length > 0 && ytSettled,
              winner === 'alt' && earlyAlt.length > 0 && altSettled,
            );
            if (this.playGeneration !== gen || !this.isPlaying) return;
            if (winner === 'yt' || winner === 'alt') {
              if (await tryCandidatesList(mergeUnique([earlyYt, earlyAlt]))) return;
              if (this.playGeneration !== gen || !this.isPlaying) return;
            }
          }
        }

        // Try any late-arriving candidates we haven't tested yet
        if (await tryCandidatesList(mergeUnique([earlyYt, earlyAlt]))) return;
        if (this.playGeneration !== gen || !this.isPlaying) return;

        const videoIds = resolvedVideoIds;
        if (hasBackendServer()) {
          const proxyFullUrl = buildTrackStreamUrl({
            videoIds,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: expectedDur,
            mode: 'full',
          });
          if (
            await this.playNativeAudioStream(
              proxyFullUrl,
              track,
              startSec,
              gen,
              'Sonora/1.1',
              videoIds,
            )
          ) {
            return;
          }
          if (this.playGeneration !== gen || !this.isPlaying) return;
        }

        // Final fallback on Android APK: if we found real YouTube videoIds (e.g. direct googlevideo
        // returned HTTP 403 or was skipped by circuit breaker), always try YouTube IFrame Player
        // before giving up or emitting a misleading NOT_FOUND.
        if (
          resolvedVideoIds.length > 0 &&
          !document.hidden &&
          this.nativeYtIframeFallbackGen !== gen &&
          this.ytFailedGen !== gen
        ) {
          this.nativeYtIframeFallbackGen = gen;
          const ytPlayer = await this.ensureYouTubePlayer();
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (ytPlayer) {
            this.nativePendingFallbackError = {
              gen,
              track,
              message: 'Se encontró la canción, pero el reproductor móvil no pudo iniciarla.',
              code: 'STREAM_ERROR',
              detail: ytDirectBlocked
                ? 'Streams directos de YouTube bloqueados temporalmente (HTTP 403).'
                : 'No se obtuvieron streams directos reproducibles de YouTube.',
              sourcesChecked: [
                'YouTube Music',
                'SoundCloud',
                'Audius',
                'Odysee',
                'Internet Archive',
                'Bandcamp',
                'PeerTube',
                'Funkwhale',
                'Wikimedia',
                'Dailymotion',
              ],
            };
            this.lastYtErrorCode = null;
            this.syncAndroidNativeMedia(true, track);
            if (this.startYouTubePlayback(resolvedVideoIds, ytPlayer, startSec, gen)) {
              return;
            }
            this.nativePendingFallbackError = null;
          }
        }

        const timedOut = !ytSettled || !altSettled;
        const foundAnyStreamOrId = allFoundCandidates.length > 0 || resolvedVideoIds.length > 0;
        // 30-second previews are completely disabled for real music tracks
        this.isPlaying = false;
        this.syncAndroidNativeMedia(false, track);
        this.onErrorCb?.(
          timedOut
            ? 'Tiempo de espera agotado buscando la canción en los servidores abiertos.'
            : foundAnyStreamOrId
              ? 'Se encontró la canción, pero ningún servidor de audio pudo reproducirla en el móvil.'
              : 'No se encontró una versión completa original para esta canción (vistas previas de 30s desactivadas).',
          {
            track,
            code: timedOut ? 'TIMEOUT' : foundAnyStreamOrId ? 'STREAM_ERROR' : 'NOT_FOUND',
            detail: timedOut
              ? 'La búsqueda en móvil tardó más de 10 segundos en responder. Pulsa Reintentar o comprueba la conexión.'
              : resolvedVideoIds.length > 0 && allFoundCandidates.length === 0
                ? ytDirectBlocked
                  ? `YouTube directo bloqueado temporalmente (HTTP 403) y YouTube IFrame no pudo iniciarse en el móvil${this.lastYtInitError ? ` (${this.lastYtInitError})` : ''}.`
                  : `Se encontró la canción en YouTube Music, pero no entregó audio reproducible${this.lastYtInitError ? ` (IFrame: ${this.lastYtInitError})` : ' (posible bloqueo regional o restricción de edad)'}.`
                : 'Se buscaron YouTube Music, SoundCloud, Audius, Odysee, Internet Archive, Bandcamp, PeerTube, Funkwhale, Wikimedia y Dailymotion.',
            sourcesChecked: [
              'YouTube Music',
              'SoundCloud',
              'Audius',
              'Odysee',
              'Internet Archive',
              'Bandcamp',
              'PeerTube',
              'Funkwhale',
              'Wikimedia',
              'Dailymotion',
            ],
          },
        );
        return;
      } else {
        // Launch YouTube ID search, YouTube player init, and server full-stream lookup IN PARALLEL
        // (never stall 1.5s waiting serially before starting YouTube search!)
        const videoIdsPromise = this.resolveFullTrackIds(track);
        const playerPromise =
          document.hidden || isNativeApp() ? Promise.resolve(null) : this.ensureYouTubePlayer();
        const serverDirectPromise =
          !isNativeApp() && hasBackendServer() ? this.resolveServerStreamCached(track, []) : Promise.resolve(null);

        const fastWinner = await Promise.race([
          serverDirectPromise.then((st) => (st?.hasFull && st.isDirect ? { kind: 'server' as const, st } : null)),
          videoIdsPromise.then((ids) => (ids.length > 0 ? { kind: 'yt' as const, ids } : null)),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 700)),
        ]);
        if (this.playGeneration !== gen || !this.isPlaying) return;
        if (fastWinner?.kind === 'server' && fastWinner.st) {
          const fullUrl = buildTrackStreamUrl({
            videoIds: fastWinner.st.videoIds,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: expectedDur,
            mode: 'full',
          });
          const fullOk = await this.playHtmlAudioStream(fullUrl, track, startSec, gen, fastWinner.st.videoIds);
          if (fullOk) return;
          if (this.playGeneration !== gen || !this.isPlaying) return;
          this.serverStreamFailedGen = gen;
          this.prefetchedStreamMap.delete(this.getFullTrackCacheKey(track));
          if (!isMobileAudioFirst) this.holdHtmlAudioSession();
        }

        const [videoIds, prewarmedPlayer] = await Promise.all([videoIdsPromise, playerPromise]);
        if (this.playGeneration !== gen || !this.isPlaying) return;

        this.ytResumeCandidates = videoIds;
        this.ytBackgroundFallbackUrl = hasBackendServer()
          ? buildTrackStreamUrl({
              videoIds,
              title: track.title,
              artist: track.artist,
              album: track.album,
              durationSec: expectedDur,
              mode: 'full',
            })
          : '';

        if (isNativeApp()) {
          const candidates = await fetchFullTrackDirectAudioCandidates(
            videoIds,
            track.title,
            track.artist,
            expectedDur,
            false,
            track.album,
          );
          if (this.playGeneration !== gen || !this.isPlaying) return;
          for (const cand of candidates) {
            if (!cand?.url) continue;
            const directOk = await this.playHtmlAudioStream(
              cand.url,
              track,
              startSec,
              gen,
              videoIds,
            );
            if (directOk) return;
            if (this.playGeneration !== gen || !this.isPlaying) return;
          }
        }

        // Foreground web playback: start YouTube immediately when ready so we don't stall on a
        // sequential server round-trip; resolve server stream in parallel as warm/background fallback.
        if (!isNativeApp() && !document.hidden && videoIds.length > 0 && prewarmedPlayer) {
          if (hasBackendServer()) {
            void this.resolveServerStreamCached(track, videoIds).catch(() => null);
          }
          if (this.startYouTubePlayback(videoIds, prewarmedPlayer, startSec, gen)) {
            return;
          }
        }

        if (hasBackendServer()) {
          const resolvedStatus = await this.resolveServerStreamCached(track, videoIds);
          if (this.playGeneration !== gen || !this.isPlaying) return;

          if (this.serverStreamFailedGen !== gen && resolvedStatus.hasFull && resolvedStatus.isDirect) {
            const fullUrl = buildTrackStreamUrl({
              videoIds,
              title: track.title,
              artist: track.artist,
              album: track.album,
              durationSec: expectedDur,
              mode: 'full',
            });
            const fullOk = await this.playHtmlAudioStream(fullUrl, track, startSec, gen, videoIds);
            if (fullOk) return;
            if (this.playGeneration !== gen || !this.isPlaying) return;
            this.serverStreamFailedGen = gen;
            if (!isMobileAudioFirst) this.holdHtmlAudioSession();
          }

          if (this.serverStreamFailedGen !== gen && resolvedStatus.hasFull) {
            const fullUrl = buildTrackStreamUrl({
              videoIds,
              title: track.title,
              artist: track.artist,
              album: track.album,
              durationSec: expectedDur,
              mode: 'full',
            });
            const fullOk = await this.playHtmlAudioStream(fullUrl, track, startSec, gen, videoIds);
            if (fullOk) return;
            if (this.playGeneration !== gen || !this.isPlaying) return;
            this.serverStreamFailedGen = gen;
            if (!isMobileAudioFirst) this.holdHtmlAudioSession();
          }

          // 30-second previews are completely disabled for real music tracks
        }

        if (document.hidden) {
          await this.handoffYouTubeToBackgroundAudio(track, startSec, gen);
          return;
        }

        if (!isNativeApp()) {
          const player = prewarmedPlayer ?? (await this.ensureYouTubePlayer());
          if (this.playGeneration !== gen || !this.isPlaying) return;

          if (document.hidden) {
            await this.handoffYouTubeToBackgroundAudio(track, startSec, gen);
            return;
          }

          if (videoIds.length > 0 && player && this.startYouTubePlayback(videoIds, player, startSec, gen)) {
            return;
          }
        }
      }
    } else if (isAndroidNative && track.source === 'catalog') {
      this.syncAndroidNativeMedia(true, track);
      if (track.previewUrl) {
        if (await this.playNativeAudioStream(track.previewUrl, track, startSec, gen, '')) {
          return;
        }
      }
      if (this.playGeneration !== gen || !this.isPlaying) return;
      this.isPlaying = false;
      this.syncAndroidNativeMedia(false, track);
      this.onErrorCb?.('Audio no disponible para esta pista.');
      return;
    } else if (isNativeApp()) {
      this.syncAndroidNativeMedia(true, track);
    }

    if (this.playGeneration !== gen || !this.isPlaying) return;
    await this.playPreviewOrSynth(track, startSec, gen);
  }

  private async playHtmlAudioStream(
    streamUrl: string,
    track: Track,
    startSec: number,
    gen: number,
    fallbackVideoIds?: string[],
    isLoop = false,
  ): Promise<boolean> {
    if (this.playGeneration !== gen || !this.isPlaying || !streamUrl) return false;
    const audio = this.ensurePersistentHtmlAudio();
    const streamGen = ++this.htmlStreamGen;

    this.htmlAudioHoldingSession = false;
    this.htmlAudioIsSynthLoop = isLoop;
    this.htmlStreamTrack = track;
    this.htmlStreamStartSec = startSec;
    this.htmlStreamFallbackIds = fallbackVideoIds ? [...fallbackVideoIds] : [];
    this.htmlStreamEstablished = false;
    this.htmlBgResumeCount = 0;
    this.htmlSeekApplied = false;
    this.usingPreviewStream = true;
    if (isLoop) {
      this.synthAnchorMs = performance.now();
      this.synthAnchorPosSec = Math.max(0, startSec);
      this.startClockLoop();
    }

    try {
      const playOutcome = await new Promise<boolean>((resolve) => {
        let settled = false;
        const done = (ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          audio.removeEventListener('playing', onOk);
          audio.removeEventListener('canplay', onOk);
          audio.removeEventListener('error', onErr);
          resolve(ok);
        };
        const onOk = () => done(true);
        const onErr = () => done(false);
        const timer = window.setTimeout(() => done(!audio.error && audio.readyState >= 2), 9500);

        audio.addEventListener('playing', onOk, { once: true });
        audio.addEventListener('canplay', onOk, { once: true });
        audio.addEventListener('error', onErr, { once: true });

        audio.srcObject = null;
        audio.loop = isLoop;
        audio.preload = 'auto';
        audio.volume = this.muted ? 0 : this.volume;
        audio.src = streamUrl;
        void audio.play().catch(() => {
          window.setTimeout(() => done(false), 60);
        });
      });

      if (!playOutcome || this.playGeneration !== gen || !this.isPlaying || this.htmlStreamGen !== streamGen) {
        if (this.htmlStreamGen === streamGen && !this.htmlAudioHoldingSession) {
          this.usingPreviewStream = false;
          this.htmlAudioIsSynthLoop = false;
          this.htmlStreamEstablished = false;
          if (isLoop) this.clearClockTimer();
        }
        return false;
      }

      this.htmlStreamEstablished = true;
      return true;
    } catch {
      if (this.htmlStreamGen === streamGen && !this.htmlAudioHoldingSession) {
        this.usingPreviewStream = false;
        this.htmlAudioIsSynthLoop = false;
        this.htmlStreamEstablished = false;
        if (isLoop) this.clearClockTimer();
      }
      return false;
    }
  }

  private async upgradeShortPreviewToFullYouTube(
    track: Track,
    playGen: number,
    streamGen: number,
  ): Promise<void> {
    if (
      this.playGeneration !== playGen ||
      this.htmlStreamGen !== streamGen ||
      this.ytUpgradeAttemptedGen === playGen ||
      !this.isPlaying ||
      document.hidden ||
      isNativeApp()
    ) {
      return;
    }
    this.ytUpgradeAttemptedGen = playGen;
    const idsPromise =
      this.htmlStreamFallbackIds.length > 0
        ? Promise.resolve(this.htmlStreamFallbackIds)
        : this.resolveFullTrackIds(track);
    const [ids, player] = await Promise.all([idsPromise, this.ensureYouTubePlayer()]);
    if (
      this.playGeneration !== playGen ||
      this.htmlStreamGen !== streamGen ||
      !this.isPlaying ||
      !this.usingPreviewStream ||
      this.htmlStreamTrack?.id !== track.id ||
      document.hidden ||
      !player ||
      ids.length === 0
    ) {
      return;
    }
    const resumeSec = Math.max(0, Math.floor(this.htmlAudio?.currentTime || this.positionSec || 0));
    this.ytResumeCandidates = ids;
    const expectedDur = track.durationMs > 0 ? Math.round(track.durationMs / 1000) : undefined;
    this.ytBackgroundFallbackUrl = hasBackendServer()
      ? buildTrackStreamUrl({
          videoIds: ids,
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationSec: expectedDur,
          mode: 'full',
        })
      : '';
    this.holdHtmlAudioSession();
    if (!this.startYouTubePlayback(ids, player, resumeSec, playGen)) {
      void this.playPreviewOrSynth(track, resumeSec, playGen);
    }
  }

  private async playPreviewOrSynth(
    track: Track,
    startSec: number,
    gen: number,
    skipNativePreview = false,
  ): Promise<void> {
    if (this.playGeneration !== gen || !this.isPlaying) return;

    if (track.source !== 'radio' && track.source !== 'podcast') {
      let resolvedStatus: Awaited<ReturnType<typeof this.resolveServerStreamCached>> | null = null;
      if (hasBackendServer()) {
        const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
        resolvedStatus = await this.resolveServerStreamCached(track, this.ytResumeCandidates);
        if (this.playGeneration !== gen || !this.isPlaying) return;
        if (!isNativeApp() && !document.hidden && !resolvedStatus.hasFull && this.ytFailedGen !== gen && this.ytUpgradeAttemptedGen !== gen) {
          this.ytUpgradeAttemptedGen = gen;
          const [ids, player] = await Promise.all([
            this.resolveFullTrackIds(track),
            this.ensureYouTubePlayer(),
          ]);
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (ids.length > 0 && player && this.startYouTubePlayback(ids, player, startSec, gen)) {
            return;
          }
        }
        if (this.serverStreamFailedGen !== gen && resolvedStatus.hasFull) {
          const proxyFullUrl = buildTrackStreamUrl({
            videoIds: this.ytResumeCandidates,
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: expectedDur,
            mode: 'full',
          });
          if (
            !skipNativePreview &&
            this.isAndroidNative() &&
            (await this.playNativeAudioStream(proxyFullUrl, track, startSec, gen, 'Sonora/1.1'))
          ) {
            return;
          }
          const ok = await this.playHtmlAudioStream(
            proxyFullUrl,
            track,
            startSec,
            gen,
            this.ytResumeCandidates,
          );
          if (ok) return;
          this.serverStreamFailedGen = gen;
        }
      }
      // Never play 30s previewUrl or fetchFallbackAudioUrl for real music tracks
      if (track.source !== 'catalog') {
        if (this.playGeneration !== gen || !this.isPlaying) return;
        this.usingPreviewStream = false;
        this.isPlaying = false;
        this.syncAndroidNativeMedia(false, track);
        this.onErrorCb?.(
          resolvedStatus?.errorMessage ||
            'No se encontró una versión completa original para esta canción (vistas previas de 30s desactivadas).',
          {
            track,
            code: resolvedStatus?.errorCode || 'NOT_FOUND',
            detail:
              resolvedStatus?.errorDetail ||
              'Se omitieron vistas previas de 30s, directos, covers, instrumentales y MIDIs.',
            sourcesChecked: resolvedStatus?.sourcesChecked,
          },
        );
        return;
      }
    }

    if (track.previewUrl && (track.source === 'radio' || track.source === 'podcast' || track.source === 'catalog')) {
      let streamUrl = track.previewUrl;
      if (isNativeApp() && track.source === 'radio') {
        streamUrl = await resolvePlayableRadioUrlNative(streamUrl);
        if (this.playGeneration !== gen || !this.isPlaying) return;
      }
      if (
        !skipNativePreview &&
        this.isAndroidNative() &&
        (await this.playNativeAudioStream(streamUrl, track, startSec, gen, ''))
      ) {
        return;
      }
      const ok = await this.playHtmlAudioStream(streamUrl, track, startSec, gen);
      if (ok) return;
      if (track.source === 'radio' || track.source === 'podcast') {
        this.isPlaying = false;
        this.syncAndroidNativeMedia(false, track);
        this.onErrorCb?.(
          track.source === 'radio'
            ? 'No se pudo conectar con esta emisora en directo.'
            : 'No se pudo reproducir este episodio de podcast.',
          { track, code: 'STREAM_ERROR', detail: 'El flujo de audio no respondió o fue bloqueado.' },
        );
        return;
      }
    }

    if (this.playGeneration !== gen || !this.isPlaying) return;
    if (track.source === 'radio' || track.source === 'podcast') {
      this.isPlaying = false;
      this.syncAndroidNativeMedia(false, track);
      this.onErrorCb?.('Audio no disponible para esta emisión.', {
        track,
        code: 'NO_STREAM_URL',
        detail: 'La emisión no tiene una URL de audio válida.',
      });
      return;
    }
    this.usingPreviewStream = false;
    this.isPlaying = false;
    this.syncAndroidNativeMedia(false, track);
    this.onErrorCb?.('No se pudo cargar el audio original de esta canción.', {
      track,
      code: 'LOAD_FAILED',
      detail: 'El formato o el servidor de origen no pudo reproducirse en este dispositivo.',
    });
  }

  public pause(): void {
    this.isPlaying = false;
    if (this.htmlAutoResumeTimer !== null) {
      window.clearTimeout(this.htmlAutoResumeTimer);
      this.htmlAutoResumeTimer = null;
    }
    if (this.htmlAudioIsSynthLoop || this.nativeLoopingSynth) {
      const elapsed = Math.max(0, (performance.now() - this.synthAnchorMs) / 1000);
      this.positionSec = Math.min(this.durationSec, this.synthAnchorPosSec + elapsed);
      this.synthAnchorPosSec = this.positionSec;
      this.clearClockTimer();
    }
    this.stopKeepAlive();
    if (this.usingNativeService) {
      const bridge = this.getNativeBridge();
      if (bridge?.pausePlayback) bridge.pausePlayback();
      else if (isNativeApp() && SonoraMediaCap) void SonoraMediaCap.pausePlayback().catch(() => {});
      return;
    }
    this.syncAndroidNativeMedia(false, this.currentTrack);
    if (this.usingYouTubeStream && this.ytPlayer) {
      this.clearYtTimers();
      try {
        this.ytPlayer.pauseVideo();
      } catch {
        // Ignore
      }
    } else if (this.usingPreviewStream && this.htmlAudio && !this.htmlAudioHoldingSession) {
      this.htmlAudio.pause();
    } else {
      this.clearTimers();
    }
  }

  public resume(fallbackTrack?: Track, startSec = 0): void {
    this.ensureVisibilityHooks();
    if (!this.currentTrack || (fallbackTrack && this.currentTrack.id !== fallbackTrack.id)) {
      if (fallbackTrack) {
        void this.playTrack(fallbackTrack, startSec);
      }
      return;
    }
    this.isPlaying = true;
    if (this.usingNativeService) {
      if (this.nativeLoopingSynth) {
        this.synthAnchorMs = performance.now();
        this.synthAnchorPosSec = this.positionSec;
        this.startClockLoop();
      }
      const bridge = this.getNativeBridge();
      if (bridge?.resumePlayback) bridge.resumePlayback();
      else if (isNativeApp() && SonoraMediaCap) void SonoraMediaCap.resumePlayback().catch(() => {});
      return;
    }
    this.syncAndroidNativeMedia(true, this.currentTrack);
    if (this.usingYouTubeStream && this.ytPlayer) {
      if (document.hidden && this.currentTrack) {
        this.holdHtmlAudioSession();
        void this.handoffYouTubeToBackgroundAudio(
          this.currentTrack,
          Math.max(0, Math.floor(this.positionSec || startSec)),
          this.playGeneration,
        );
        return;
      }
      this.startKeepAlive();
      try {
        this.ytPlayer.playVideo();
        this.startYtPollTimer();
      } catch {
        if (fallbackTrack) void this.playTrack(fallbackTrack, startSec);
      }
    } else if (this.usingPreviewStream && this.htmlAudio && !this.htmlAudioHoldingSession) {
      this.htmlBgResumeCount = 0;
      if (this.htmlAudioIsSynthLoop) {
        this.synthAnchorMs = performance.now();
        this.synthAnchorPosSec = this.positionSec;
        this.startClockLoop();
      }
      void this.htmlAudio.play().catch(() => {
        if (
          this.currentTrack?.source === 'radio' ||
          this.currentTrack?.source === 'podcast'
        ) {
          this.isPlaying = false;
          this.syncAndroidNativeMedia(false, this.currentTrack);
          this.onErrorCb?.('No se pudo reanudar la emisión.');
          return;
        }
        if (fallbackTrack) {
          void this.playTrack(fallbackTrack, this.positionSec || startSec);
        }
      });
    } else {
      this.isPlaying = false;
      if (fallbackTrack) {
        void this.playTrack(fallbackTrack, this.positionSec || startSec);
      }
    }
  }

  public seek(seconds: number): void {
    if (this.currentTrack?.isLive) return;
    const clamped = Math.max(0, Math.min(this.durationSec, seconds));
    this.positionSec = clamped;
    if (this.usingNativeService) {
      if (this.nativeLoopingSynth) {
        this.synthAnchorMs = performance.now();
        this.synthAnchorPosSec = clamped;
      } else {
        const bridge = this.getNativeBridge();
        if (bridge?.seekTo) bridge.seekTo(clamped);
        else if (isNativeApp() && SonoraMediaCap) {
          void SonoraMediaCap.seekTo({ seconds: clamped }).catch(() => {});
        }
      }
    } else if (this.usingYouTubeStream && this.ytPlayer) {
      try {
        this.ytPlayer.seekTo(clamped, true);
      } catch {
        // Ignore
      }
    } else if (this.usingPreviewStream && this.htmlAudio) {
      if (this.htmlAudioIsSynthLoop) {
        this.synthAnchorMs = performance.now();
        this.synthAnchorPosSec = clamped;
        const d = this.htmlAudio.duration;
        if (Number.isFinite(d) && d > 0) {
          this.htmlAudio.currentTime = clamped % d;
        }
      } else {
        this.htmlAudio.currentTime = clamped;
      }
    }
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.usingNativeService) {
      const bridge = this.getNativeBridge();
      if (bridge?.setVolume) bridge.setVolume(this.volume, this.muted);
      else if (isNativeApp() && SonoraMediaCap) {
        void SonoraMediaCap.setVolume({ volume: this.volume, muted: this.muted }).catch(() => {});
      }
    }
    if (this.ytPlayer) {
      try {
        if (this.muted) this.ytPlayer.mute();
        else {
          this.ytPlayer.unMute();
          this.ytPlayer.setVolume(Math.round(this.volume * 100));
        }
      } catch {
        // Ignore
      }
    }
    if (this.htmlAudio && !this.htmlAudioHoldingSession) {
      this.htmlAudio.volume = this.muted ? 0 : this.volume;
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : this.volume * 0.45,
        this.ctx.currentTime,
        0.04,
      );
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.setVolume(this.volume);
  }

  public setEqBands(bands: EqBands): void {
    this.eqBands = { ...bands };
    if (this.ctx && this.lowFilter && this.midFilter && this.highFilter) {
      const now = this.ctx.currentTime;
      this.lowFilter.gain.setTargetAtTime(bands.low, now, 0.05);
      this.midFilter.gain.setTargetAtTime(bands.mid, now, 0.05);
      this.highFilter.gain.setTargetAtTime(bands.high, now, 0.05);
    }
  }

  public getSpectrumBars(barCount = 24): number[] {
    if (!this.isPlaying) {
      return Array.from({ length: barCount }, () => 0.08);
    }
    if (
      !this.usingNativeService &&
      !this.usingPreviewStream &&
      !this.usingYouTubeStream &&
      this.analyser
    ) {
      const data = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.getByteFrequencyData(data);
      const bars: number[] = [];
      for (let i = 0; i < barCount; i += 1) {
        const idx = Math.floor((i / barCount) * Math.min(data.length, 28));
        bars.push(Math.max(0.1, (data[idx] || 0) / 255));
      }
      return bars;
    }
    // Smooth rhythmic envelope when playing streamed tracks
    const t = performance.now() * 0.006;
    return Array.from({ length: barCount }, (_, i) => {
      const wave = Math.sin(t + i * 0.45) * 0.35 + Math.cos(t * 1.4 - i * 0.25) * 0.25 + 0.45;
      return Math.max(0.12, Math.min(0.95, wave));
    });
  }

  private startClockLoop(): void {
    this.clearClockTimer();
    this.lastTickTime = performance.now();
    this.tickTimer = window.setInterval(() => {
      if (!this.isPlaying) return;
      const now = performance.now();
      if (this.htmlAudioIsSynthLoop || this.nativeLoopingSynth) {
        this.positionSec = this.synthAnchorPosSec + Math.max(0, (now - this.synthAnchorMs) / 1000);
      } else {
        const delta = (now - this.lastTickTime) / 1000;
        this.positionSec += delta;
      }
      this.lastTickTime = now;
      if (this.positionSec >= this.durationSec) {
        this.positionSec = this.durationSec;
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
        this.isPlaying = false;
        const wasHtmlLoop = this.htmlAudioIsSynthLoop;
        this.htmlAudioIsSynthLoop = false;
        this.clearTimers();
        if (wasHtmlLoop && this.htmlAudio && !this.htmlAudioHoldingSession) {
          this.htmlAudio.pause();
        }
        if (this.nativeLoopingSynth) {
          this.handleNativeEnded();
          return;
        }
        this.onEndedCb?.();
        return;
      }
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
    }, 250);
  }

  private startSynthLoop(): void {
    this.clearSynthTimer();
    if (!this.currentTrack || !this.ctx) return;
    const bpm = this.currentTrack.bpm || 105;
    const eighthSec = 60 / bpm / 2;
    this.nextSynthNoteTime = Math.max(this.ctx.currentTime + 0.04, this.nextSynthNoteTime || 0);
    if (this.nextSynthNoteTime > this.ctx.currentTime + 2) {
      this.nextSynthNoteTime = this.ctx.currentTime + 0.04;
    }

    const scheduleStepAt = (noteTime: number) => {
      if (!this.currentTrack || !this.ctx || !this.lowFilter) return;
      const rootFreq = SCALE_ROOTS[this.currentTrack.keyIndex % SCALE_ROOTS.length];
      const barStep = this.stepIndex % 8;
      const chordIndex = Math.floor(this.stepIndex / 8) % CHORD_PROGRESSIONS.length;
      const chord = CHORD_PROGRESSIONS[chordIndex];

      if (barStep === 0) {
        for (const degree of chord) {
          const ratio = PENTATONIC_RATIOS[degree % PENTATONIC_RATIOS.length];
          const oct = degree >= PENTATONIC_RATIOS.length ? 2 : 1;
          this.triggerTone(rootFreq * ratio * oct, 'triangle', 1.6, 0.09, noteTime);
        }
      }

      if (barStep === 0 || barStep === 3 || barStep === 4) {
        const bassDegree = chord[0];
        const bassRatio = PENTATONIC_RATIOS[bassDegree % PENTATONIC_RATIOS.length];
        this.triggerTone((rootFreq * bassRatio) / 2, 'sine', 0.35, 0.22, noteTime);
      }

      if (barStep % 2 === 0 || barStep === 5) {
        const noteDeg = chord[(this.stepIndex + chordIndex) % chord.length];
        const ratio = PENTATONIC_RATIOS[noteDeg % PENTATONIC_RATIOS.length];
        const melodyFreq = rootFreq * ratio * (barStep === 6 ? 4 : 2);
        this.triggerTone(melodyFreq, 'sine', 0.38, 0.08, noteTime);
      }

      if (barStep === 0 || barStep === 4) {
        this.triggerKick(noteTime);
      }
      if (barStep % 2 === 1) {
        this.triggerHat(noteTime);
      }

      this.stepIndex += 1;
    };

    const scheduleAhead = () => {
      if (!this.isPlaying || !this.currentTrack || !this.ctx || !this.lowFilter) return;
      if (this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      // Lookahead of 1.35s keeps playback seamless even when background timers throttle to 1Hz
      const horizon = this.ctx.currentTime + 1.35;
      if (this.nextSynthNoteTime < this.ctx.currentTime) {
        this.nextSynthNoteTime = this.ctx.currentTime + 0.03;
      }
      while (this.nextSynthNoteTime < horizon) {
        scheduleStepAt(this.nextSynthNoteTime);
        this.nextSynthNoteTime += eighthSec;
      }
    };

    scheduleAhead();
    this.synthTimer = window.setInterval(scheduleAhead, 220);
  }

  private triggerTone(
    freq: number,
    type: OscillatorType,
    durationSec: number,
    peakGain: number,
    startTime: number,
  ): void {
    if (!this.ctx || !this.lowFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    osc.connect(gain);
    gain.connect(this.lowFilter);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.05);
  }

  private triggerKick(startTime: number): void {
    if (!this.ctx || !this.lowFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, startTime);
    osc.frequency.exponentialRampToValueAtTime(42, startTime + 0.14);

    gain.gain.setValueAtTime(0.24, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.18);

    osc.connect(gain);
    gain.connect(this.lowFilter);
    osc.start(startTime);
    osc.stop(startTime + 0.2);
  }

  private triggerHat(startTime: number): void {
    if (!this.ctx || !this.lowFilter) return;
    const bufferSize = Math.floor(this.ctx.sampleRate * 0.035);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.3));
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6800;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.045, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.035);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.lowFilter);
    noise.start(startTime);
  }

  private clearClockTimer(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private clearSynthTimer(): void {
    if (this.synthTimer !== null) {
      window.clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearClockTimer();
    this.clearSynthTimer();
  }

  private stopInternal(keepNativeService = false, preserveHtmlSession = false): void {
    this.clearTimers();
    this.clearNativePollTimer();
    if (this.usingNativeService) {
      this.usingNativeService = false;
      this.nativeLoopingSynth = false;
      this.nativeTrack = null;
      this.nativeFallbackVideoIds = [];
      const bridge = this.getNativeBridge();
      if (keepNativeService) {
        if (bridge?.stopNativeAudio) bridge.stopNativeAudio();
        else if (isNativeApp() && SonoraMediaCap) void SonoraMediaCap.stopNativeAudio().catch(() => {});
      } else {
        if (bridge?.pausePlayback) bridge.pausePlayback();
        else if (isNativeApp() && SonoraMediaCap) void SonoraMediaCap.pausePlayback().catch(() => {});
      }
    }
    this.stopYtOnly();
    this.nextSynthNoteTime = 0;
    if (this.htmlAutoResumeTimer !== null) {
      window.clearTimeout(this.htmlAutoResumeTimer);
      this.htmlAutoResumeTimer = null;
    }
    this.htmlStreamTrack = null;
    this.htmlStreamEstablished = false;
    this.htmlAudioIsSynthLoop = false;
    this.usingPreviewStream = false;
    if (!preserveHtmlSession) {
      this.stopKeepAlive();
      this.htmlAudioHoldingSession = false;
      if (this.htmlAudio) {
        this.htmlAudio.pause();
        this.htmlAudio.removeAttribute('src');
        this.htmlAudio.load();
      }
    }
  }
}

export const audioEngine = new SonoraAudioEngine();
