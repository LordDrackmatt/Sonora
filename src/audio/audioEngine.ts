import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  fetchFullTrackDirectAudioCandidates,
  fetchFullTrackVideoIds,
  isNativeApp,
  NATIVE_VR_USER_AGENT,
  resolvePlayableRadioUrlNative,
  type NativeAudioCandidate,
} from '../lib/apkFallback';
import type { EqualizerPreset, Track } from '../types/music';

interface SonoraMediaStatePayload {
  nativeActive?: boolean;
  playing?: boolean;
  generation?: number;
  endedGen?: number;
  errorGen?: number;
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
  private usingPreviewStream = false;

  private ytPlayer: YTPlayerInstance | null = null;
  private ytReadyPromise: Promise<YTPlayerInstance | null> | null = null;
  private usingYouTubeStream = false;
  private ytCandidates: string[] = [];
  private ytCandidateIndex = 0;
  private ytHasStartedPlaying = false;
  private ytPollTimer: number | null = null;
  private ytWatchdogTimer: number | null = null;

  private fullTrackCache = new Map<string, string[]>();
  private inflightFullTrack = new Map<string, Promise<string[]>>();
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
  private keepAliveAudio: HTMLAudioElement | null = null;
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
  private nativeHooked = false;
  private lastAutoTrackGenHandled = 0;
  private queuedNextNativePayload: {
    trackId: string;
    title: string;
    artist: string;
    url: string;
    userAgent: string;
  } | null = null;

  private onTimeUpdateCb?: (posSec: number, durSec: number) => void;
  private onEndedCb?: () => void;
  private onErrorCb?: (message: string) => void;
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
      this.handleNativeFailure();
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
    this.usingNativeService = true;
    this.nativeGen = newGen;
    this.nativeErrorHandled = false;
    this.nativeEndedHandled = false;
    this.nativeCandidates = [];
    this.nativeCandidateIndex = 0;
    this.queuedNextNativePayload = null;
    this.isPlaying = true;
    this.positionSec = 0;
    this.onTimeUpdateCb?.(0, this.durationSec);
    this.onNativeTrackAdvancedCb?.(trackId);
  }

  private handleNativeEnded(): void {
    if (!this.usingNativeService || this.nativeEndedHandled) return;
    if (this.nativeTrack?.isLive) return;
    this.nativeEndedHandled = true;
    this.usingNativeService = false;
    this.clearNativePollTimer();
    this.isPlaying = false;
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
  ): Promise<number> {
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

  private handleNativeFailure(): void {
    if (!this.usingNativeService || this.nativeErrorHandled) return;
    const gen = this.nativePlayGen;
    const track = this.nativeTrack;
    const resumePos = Math.max(0, Math.floor(this.positionSec));

    // Retry next ExoPlayer direct-audio candidate before falling back to WebView
    const nextCandidateIdx = this.nativeCandidateIndex + 1;
    if (
      track &&
      this.playGeneration === gen &&
      this.isPlaying &&
      nextCandidateIdx < this.nativeCandidates.length
    ) {
      const nextCand = this.nativeCandidates[nextCandidateIdx];
      this.nativeCandidateIndex = nextCandidateIdx;
      if (nextCand?.url) {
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
          this.handleNativeFailure();
        });
        return;
      }
    }

    const fallbackIds = [...this.nativeFallbackVideoIds];
    const fallbackUrl = this.nativeFallbackUrl;
    this.nativeErrorHandled = true;
    this.usingNativeService = false;
    this.clearNativePollTimer();
    if (!track || this.playGeneration !== gen || !this.isPlaying) return;

    if (track.source === 'radio' || track.source === 'podcast') {
      void this.playHtmlAudioStream(fallbackUrl, track, resumePos, gen);
      return;
    }

    if (fallbackIds.length > 0) {
      void this.playHtmlAudioStream(fallbackUrl, track, resumePos, gen, fallbackIds).then((ok) => {
        if (ok || this.playGeneration !== gen || !this.isPlaying) return;
        void this.ensureYouTubePlayer().then((player) => {
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (player && this.startYouTubePlayback(fallbackIds, player, resumePos, gen)) return;
          void this.playPreviewOrSynth(track, resumePos, gen, true);
        });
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
      this.handleNativeFailure();
      return;
    }
    if (!this.isPlaying) return;
    if (
      typeof st.durationSec === 'number' &&
      st.durationSec > 1 &&
      !this.nativeTrack?.isLive
    ) {
      this.durationSec = Math.max(1, Math.round(st.durationSec));
    }
    if (typeof st.positionSec === 'number' && st.positionSec >= 0) {
      this.positionSec = this.nativeTrack?.isLive ? 0 : st.positionSec;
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
    }, 350);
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

  private ensureVisibilityHooks(): void {
    this.ensureNativeEventHook();
    if (this.visibilityHooked || typeof document === 'undefined') return;
    this.visibilityHooked = true;
    const recoverBackgroundPlayback = () => {
      if (!this.isPlaying || this.usingNativeService) return;
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      if (this.usingPreviewStream && this.htmlAudio) {
        if (this.htmlAudio.paused) {
          void this.htmlAudio.play().catch(() => {});
        }
      } else {
        this.startKeepAlive();
        if (this.usingYouTubeStream && this.ytPlayer) {
          try {
            const st = this.ytPlayer.getPlayerState?.();
            if (st === 2 || st === -1 || st === 5) {
              this.ytPlayer.playVideo();
            }
          } catch {
            // Ignore YT state errors
          }
        }
      }
    };
    document.addEventListener('visibilitychange', recoverBackgroundPlayback);
    window.addEventListener('pageshow', recoverBackgroundPlayback);
    window.addEventListener('online', recoverBackgroundPlayback);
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

  private startKeepAlive(): void {
    if (isNativeApp()) return;
    if (typeof document === 'undefined' || !this.isPlaying || this.usingPreviewStream) return;
    if (!this.keepAliveAudio) {
      const ka = new Audio(this.getSilentWavUrl());
      ka.loop = true;
      ka.preload = 'auto';
      // Non-zero tiny volume keeps iOS/Android background media session active with zero audible output
      ka.volume = 0.01;
      ka.setAttribute('playsinline', 'true');
      ka.setAttribute('webkit-playsinline', 'true');
      this.keepAliveAudio = ka;
    }
    if (this.keepAliveAudio.paused) {
      void this.keepAliveAudio.play().catch(() => {});
    }
  }

  private stopKeepAlive(): void {
    if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
      this.keepAliveAudio.pause();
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
    return `${track.id}::${track.title.toLowerCase()}::${track.artist.toLowerCase()}`;
  }

  private resolveFullTrackIds(track: Track): Promise<string[]> {
    if (track.source === 'catalog' || track.source === 'radio' || track.source === 'podcast') {
      return Promise.resolve([]);
    }
    if (track.id.startsWith('yt_')) {
      const rawVid = track.id.slice(3);
      if (/^[A-Za-z0-9_-]{11}$/.test(rawVid)) {
        return Promise.resolve([rawVid]);
      }
    }
    const key = this.getFullTrackCacheKey(track);
    const cached = this.fullTrackCache.get(key);
    if (cached) return Promise.resolve(cached);

    const inflight = this.inflightFullTrack.get(key);
    if (inflight) return inflight;

    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
    const req = fetchFullTrackVideoIds(track.title, track.artist, expectedDur)
      .then((ids) => {
        if (ids.length > 0) {
          this.fullTrackCache.set(key, ids);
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

  private ensureYouTubePlayer(): Promise<YTPlayerInstance | null> {
    if (this.ytPlayer) return Promise.resolve(this.ytPlayer);
    if (this.ytReadyPromise) return this.ytReadyPromise;

    this.ytReadyPromise = new Promise<YTPlayerInstance | null>((resolve) => {
      let settled = false;
      const finish = (player: YTPlayerInstance | null) => {
        if (settled) return;
        settled = true;
        resolve(player);
      };

      const timeout = window.setTimeout(() => finish(null), 5000);

      const mountPlayer = () => {
        if (!window.YT?.Player) {
          window.clearTimeout(timeout);
          finish(null);
          return;
        }
        let host = document.getElementById('sonora-yt-host');
        if (!host) {
          host = document.createElement('div');
          host.id = 'sonora-yt-host';
          host.style.position = 'fixed';
          host.style.left = '0';
          host.style.bottom = '0';
          host.style.width = '2px';
          host.style.height = '2px';
          host.style.opacity = '0.01';
          host.style.pointerEvents = 'none';
          host.style.zIndex = '-1';
          document.body.appendChild(host);
        }

        const genAtCreate = this.playGeneration;
        void genAtCreate;

        const player = new window.YT.Player(host, {
          width: 240,
          height: 135,
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            enablejsapi: 1,
            fs: 0,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: (ev) => {
              window.clearTimeout(timeout);
              this.ytPlayer = ev.target;
              const iframe = document.querySelector<HTMLIFrameElement>('#sonora-yt-host iframe, iframe#sonora-yt-host');
              if (iframe) {
                iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
                iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
              }
              finish(ev.target);
            },
            onStateChange: (ev) => {
              this.handleYtStateChange(ev.data, ev.target);
            },
            onError: () => {
              this.handleYtError();
            },
          },
        });
        const createdIframe = document.querySelector<HTMLIFrameElement>('#sonora-yt-host iframe, iframe#sonora-yt-host');
        if (createdIframe) {
          createdIframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
          createdIframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
        }
        this.ytPlayer = player;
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
          finish(null);
        };
        document.head.appendChild(script);
      }
    }).then((player) => {
      if (!player) this.ytReadyPromise = null;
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
      this.clearYtWatchdog();
      this.clearYtBgFallbackTimer();
      this.startKeepAlive();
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
          const candidateIds = [...this.ytCandidates];
          this.ytBgFallbackTimer = window.setTimeout(() => {
            this.ytBgFallbackTimer = null;
            if (!this.isPlaying || !this.usingYouTubeStream || this.playGeneration !== gen) return;
            const st = this.ytPlayer?.getPlayerState?.();
            if (st === 1 || st === 3) return;
            void (async () => {
              if (isNativeApp() && candidateIds.length > 0) {
                const cands = await fetchFullTrackDirectAudioCandidates(candidateIds);
                const first = cands[0];
                if (
                  first?.url &&
                  this.isPlaying &&
                  this.playGeneration === gen
                ) {
                  this.stopYtOnly();
                  if (
                    await this.playNativeAudioStream(
                      first.url,
                      track,
                      resumeSec,
                      gen,
                      first.userAgent || NATIVE_VR_USER_AGENT,
                      candidateIds,
                      cands,
                    )
                  ) {
                    return;
                  }
                  const ok = await this.playHtmlAudioStream(first.url, track, resumeSec, gen);
                  if (ok) return;
                }
              }
              if (!this.isPlaying || this.playGeneration !== gen) return;
              this.stopYtOnly();
              void this.playPreviewOrSynth(track, resumeSec, gen);
            })();
          }, 900);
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
    const nextIdx = this.ytCandidateIndex + 1;
    if (nextIdx < this.ytCandidates.length && this.ytPlayer) {
      this.ytCandidateIndex = nextIdx;
      this.ytHasStartedPlaying = false;
      this.ytPlayer.loadVideoById({ videoId: this.ytCandidates[nextIdx], startSeconds: 0 });
      this.ytPlayer.playVideo();
      this.armYtWatchdog(this.playGeneration);
      return;
    }

    const gen = this.playGeneration;
    const track = this.currentTrack;
    this.stopYtOnly();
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
    this.ytWatchdogTimer = window.setTimeout(() => {
      if (this.playGeneration !== gen || !this.usingYouTubeStream || !this.isPlaying) return;
      const state = this.ytPlayer?.getPlayerState?.();
      if (this.ytHasStartedPlaying || state === 1 || state === 3) return;
      this.handleYtError();
    }, 5500);
  }

  private clearYtPollTimer(): void {
    if (this.ytPollTimer !== null) {
      window.clearInterval(this.ytPollTimer);
      this.ytPollTimer = null;
    }
  }

  private clearYtWatchdog(): void {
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

  private stopYtOnly(): void {
    this.clearYtTimers();
    this.usingYouTubeStream = false;
    this.ytHasStartedPlaying = false;
    this.ytAutoResumeAttempts = 0;
    this.ytCandidates = [];
    this.ytCandidateIndex = 0;
    try {
      this.ytPlayer?.pauseVideo();
    } catch {
      // Ignore if YT player isn't mounted yet
    }
  }

  public setCallbacks(
    onTimeUpdate: (posSec: number, durSec: number) => void,
    onEnded: () => void,
    onError?: (message: string) => void,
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
      if (isNativeApp() && track.previewUrl) {
        const payload = {
          trackId: track.id,
          title: track.title || 'Sonora',
          artist: track.artist || '',
          url: track.previewUrl,
          userAgent: '',
        };
        this.queuedNextNativePayload = payload;
        this.pushNextTrackToNative(payload);
      }
      return;
    }

    if (track.source === 'radio' || track.source === 'podcast') {
      this.queuedNextNativePayload = null;
      if (isNativeApp()) this.clearNextTrackOnNative();
      return;
    }

    void this.resolveFullTrackIds(track).then(async (ids) => {
      if (!isNativeApp()) return;
      if (ids.length > 0) {
        const cands = await fetchFullTrackDirectAudioCandidates(ids);
        const best = cands[0];
        if (best?.url) {
          const payload = {
            trackId: track.id,
            title: track.title || 'Sonora',
            artist: track.artist || '',
            url: best.url,
            userAgent: best.userAgent,
          };
          this.queuedNextNativePayload = payload;
          this.pushNextTrackToNative(payload);
          return;
        }
      }
      if (track.previewUrl) {
        const payload = {
          trackId: track.id,
          title: track.title || 'Sonora',
          artist: track.artist || '',
          url: track.previewUrl,
          userAgent: '',
        };
        this.queuedNextNativePayload = payload;
        this.pushNextTrackToNative(payload);
      }
    });
    if (!isNativeApp()) {
      void this.ensureYouTubePlayer();
    }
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
  ): Promise<boolean> {
    if (this.playGeneration !== gen || !this.isPlaying || !streamUrl) return false;
    try {
      this.stopKeepAlive();
      const nativeGen = await this.invokeNativePlayUrl(
        streamUrl,
        track.title || 'Sonora',
        track.artist || '',
        userAgent,
        track.isLive ? 0 : Math.max(0, startSec),
        this.volume,
        this.muted,
        Boolean(track.isLive),
      );
      if (this.playGeneration !== gen || !this.isPlaying || !nativeGen || nativeGen <= 0) {
        return false;
      }
      this.usingNativeService = true;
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
      this.startNativePollTimer();
      return true;
    } catch {
      this.usingNativeService = false;
      this.clearNativePollTimer();
      return false;
    }
  }

  public async playTrack(track: Track, startSec = 0): Promise<void> {
    this.ensureVisibilityHooks();
    const gen = ++this.playGeneration;
    this.stopInternal(true);
    this.currentTrack = track;
    this.positionSec = track.isLive ? 0 : Math.max(0, startSec);
    this.durationSec = track.isLive ? 0 : Math.max(10, Math.round(track.durationMs / 1000));
    this.stepIndex = 0;
    this.isPlaying = true;
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);

    if (track.source !== 'catalog' && track.source !== 'radio' && track.source !== 'podcast') {
      if (isNativeApp()) {
        // Keep foreground wakelocks active while resolving stream URL
        this.syncAndroidNativeMedia(true, track);
        const videoIds = await this.resolveFullTrackIds(track);
        if (this.playGeneration !== gen || !this.isPlaying) return;

        if (videoIds.length > 0) {
          const candidates = await fetchFullTrackDirectAudioCandidates(videoIds);
          if (this.playGeneration !== gen || !this.isPlaying) return;

          const first = candidates[0];
          if (first?.url) {
            if (
              await this.playNativeAudioStream(
                first.url,
                track,
                startSec,
                gen,
                first.userAgent || NATIVE_VR_USER_AGENT,
                videoIds,
                candidates,
              )
            ) {
              return;
            }
            const directOk = await this.playHtmlAudioStream(
              first.url,
              track,
              startSec,
              gen,
              videoIds,
            );
            if (directOk) return;
            if (this.playGeneration !== gen || !this.isPlaying) return;
          }

          const player = await this.ensureYouTubePlayer();
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (player && this.startYouTubePlayback(videoIds, player, startSec, gen)) {
            return;
          }
        }
      } else {
        // Start keep-alive immediately inside user gesture so iOS/Android keeps background session unlocked
        this.startKeepAlive();
        const [videoIds, player] = await Promise.all([
          this.resolveFullTrackIds(track),
          this.ensureYouTubePlayer(),
        ]);

        if (this.playGeneration !== gen || !this.isPlaying) return;

        if (videoIds.length > 0 && player && this.startYouTubePlayback(videoIds, player, startSec, gen)) {
          return;
        }
      }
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
  ): Promise<boolean> {
    if (this.playGeneration !== gen || !this.isPlaying) return false;
    try {
      this.stopKeepAlive();
      if (this.htmlAudio) {
        this.htmlAudio.pause();
        this.htmlAudio.src = '';
        this.htmlAudio = null;
      }
      const audio = new Audio();
      audio.preload = 'auto';
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      audio.setAttribute('x-webkit-airplay', 'allow');
      audio.src = streamUrl;
      audio.volume = this.muted ? 0 : this.volume;
      this.htmlAudio = audio;
      this.usingPreviewStream = true;
      let bgPauseRecovered = false;
      let failedOnce = false;

      audio.addEventListener('loadedmetadata', () => {
        if (this.htmlAudio !== audio) return;
        if (!track.isLive && audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
          this.durationSec = Math.max(1, Math.round(audio.duration));
          if (startSec > 0 && startSec < this.durationSec) {
            audio.currentTime = startSec;
          }
          this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
        }
      });
      audio.addEventListener('timeupdate', () => {
        if (this.htmlAudio !== audio) return;
        this.positionSec = track.isLive ? 0 : audio.currentTime;
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      });
      audio.addEventListener('pause', () => {
        if (this.htmlAudio !== audio || !this.isPlaying || bgPauseRecovered) return;
        if (document.hidden) {
          bgPauseRecovered = true;
          if (this.htmlAutoResumeTimer !== null) window.clearTimeout(this.htmlAutoResumeTimer);
          this.htmlAutoResumeTimer = window.setTimeout(() => {
            this.htmlAutoResumeTimer = null;
            if (this.htmlAudio === audio && this.isPlaying && audio.paused) {
              void audio.play().catch(() => {});
            }
          }, 160);
        }
      });
      audio.addEventListener('ended', () => {
        if (this.htmlAudio !== audio) return;
        if (track.isLive) return;
        this.isPlaying = false;
        this.syncAndroidNativeMedia(false, track);
        this.onEndedCb?.();
      });
      audio.addEventListener('error', () => {
        if (this.htmlAudio !== audio || this.playGeneration !== gen || failedOnce) return;
        failedOnce = true;
        if (track.source === 'radio' || track.source === 'podcast') {
          this.isPlaying = false;
          this.usingPreviewStream = false;
          this.syncAndroidNativeMedia(false, track);
          this.onErrorCb?.(
            track.source === 'radio'
              ? 'No se pudo conectar con esta emisora en directo.'
              : 'No se pudo reproducir este episodio de podcast.',
          );
        } else if (fallbackVideoIds && fallbackVideoIds.length > 0 && this.isPlaying) {
          const resumePos = Math.max(0, Math.floor(this.positionSec || startSec));
          this.htmlAudio = null;
          this.usingPreviewStream = false;
          void this.ensureYouTubePlayer().then((player) => {
            if (this.playGeneration !== gen || !this.isPlaying) return;
            if (player && this.startYouTubePlayback(fallbackVideoIds, player, resumePos, gen)) {
              return;
            }
            void this.playPreviewOrSynth(track, resumePos, gen);
          });
        }
      });

      await audio.play();
      return true;
    } catch {
      if (this.htmlAudio) {
        this.htmlAudio.pause();
        this.htmlAudio.src = '';
        this.htmlAudio = null;
      }
      this.usingPreviewStream = false;
      return false;
    }
  }

  private async playPreviewOrSynth(
    track: Track,
    startSec: number,
    gen: number,
    skipNativePreview = false,
  ): Promise<void> {
    if (this.playGeneration !== gen || !this.isPlaying) return;

    if (track.previewUrl) {
      let streamUrl = track.previewUrl;
      if (isNativeApp() && track.source === 'radio') {
        streamUrl = await resolvePlayableRadioUrlNative(streamUrl);
        if (this.playGeneration !== gen || !this.isPlaying) return;
      }
      if (
        !skipNativePreview &&
        isNativeApp() &&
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
        );
        return;
      }
    }

    if (this.playGeneration !== gen || !this.isPlaying) return;
    if (track.source === 'radio' || track.source === 'podcast') {
      this.isPlaying = false;
      this.syncAndroidNativeMedia(false, track);
      this.onErrorCb?.('Audio no disponible para esta emisión.');
      return;
    }
    this.usingPreviewStream = false;
    this.ensureContext();
    this.startKeepAlive();
    this.startSynthLoop();
    this.startClockLoop();
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
  }

  public pause(): void {
    this.isPlaying = false;
    if (this.htmlAutoResumeTimer !== null) {
      window.clearTimeout(this.htmlAutoResumeTimer);
      this.htmlAutoResumeTimer = null;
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
    } else if (this.usingPreviewStream && this.htmlAudio) {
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
      const bridge = this.getNativeBridge();
      if (bridge?.resumePlayback) bridge.resumePlayback();
      else if (isNativeApp() && SonoraMediaCap) void SonoraMediaCap.resumePlayback().catch(() => {});
      return;
    }
    this.syncAndroidNativeMedia(true, this.currentTrack);
    if (this.usingYouTubeStream && this.ytPlayer) {
      this.startKeepAlive();
      try {
        this.ytPlayer.playVideo();
        this.startYtPollTimer();
      } catch {
        if (fallbackTrack) void this.playTrack(fallbackTrack, startSec);
      }
    } else if (this.usingPreviewStream && this.htmlAudio) {
      this.stopKeepAlive();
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
      this.ensureContext();
      this.startKeepAlive();
      this.startSynthLoop();
      this.startClockLoop();
    }
  }

  public seek(seconds: number): void {
    if (this.currentTrack?.isLive) return;
    const clamped = Math.max(0, Math.min(this.durationSec, seconds));
    this.positionSec = clamped;
    if (this.usingNativeService) {
      const bridge = this.getNativeBridge();
      if (bridge?.seekTo) bridge.seekTo(clamped);
      else if (isNativeApp() && SonoraMediaCap) {
        void SonoraMediaCap.seekTo({ seconds: clamped }).catch(() => {});
      }
    } else if (this.usingYouTubeStream && this.ytPlayer) {
      try {
        this.ytPlayer.seekTo(clamped, true);
      } catch {
        // Ignore
      }
    } else if (this.usingPreviewStream && this.htmlAudio) {
      this.htmlAudio.currentTime = clamped;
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
    if (this.htmlAudio) {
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
      const delta = (now - this.lastTickTime) / 1000;
      this.lastTickTime = now;
      this.positionSec += delta;
      if (this.positionSec >= this.durationSec) {
        this.positionSec = this.durationSec;
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
        this.isPlaying = false;
        this.clearTimers();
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

  private stopInternal(keepNativeService = false): void {
    this.clearTimers();
    this.clearNativePollTimer();
    if (this.usingNativeService) {
      this.usingNativeService = false;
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
    this.stopKeepAlive();
    this.nextSynthNoteTime = 0;
    if (this.htmlAutoResumeTimer !== null) {
      window.clearTimeout(this.htmlAutoResumeTimer);
      this.htmlAutoResumeTimer = null;
    }
    if (this.htmlAudio) {
      this.htmlAudio.pause();
      this.htmlAudio.src = '';
      this.htmlAudio = null;
    }
    this.usingPreviewStream = false;
  }
}

export const audioEngine = new SonoraAudioEngine();
