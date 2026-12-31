import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  Mic2,
  Minimize2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { LyricLine, RepeatMode, Track } from '../types/music';
import { formatSeconds } from '../lib/formatters';
import { CoverImage } from './CoverImage';

interface FullscreenPlayerProps {
  track: Track;
  lyricsData?: {
    loading?: boolean;
    synced?: boolean;
    lines?: LyricLine[];
    plainLines?: string[];
  };
  lyricsOffsetSec?: number;
  onAdjustLyricsOffset?: (deltaSec: number) => void;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  isFavorite: boolean;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleFavorite: () => void;
  onDownloadTrack?: (track: Track) => void;
}

export function FullscreenPlayer({
  track,
  lyricsData,
  lyricsOffsetSec = 0,
  onAdjustLyricsOffset,
  isPlaying,
  positionSec,
  durationSec,
  volume,
  muted,
  shuffle,
  repeatMode,
  isFavorite,
  onClose,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onToggleShuffle,
  onCycleRepeat,
  onToggleFavorite,
  onDownloadTrack,
}: FullscreenPlayerProps) {
  const [mobileShowLyrics, setMobileShowLyrics] = useState(false);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);
  const lyricsScrollRef = useRef<HTMLDivElement | null>(null);
  const progressPct = durationSec > 0 ? Math.min(100, (positionSec / durationSec) * 100) : 0;

  const syncedLines =
    track.lyrics && track.lyrics.length > 0 ? track.lyrics : lyricsData?.lines ?? [];
  const plainLines =
    track.plainLyrics && track.plainLyrics.length > 0
      ? track.plainLyrics
      : lyricsData?.plainLines ?? [];

  const effectivePosSec = Math.max(0, positionSec + lyricsOffsetSec);
  const activeLyricIndex = syncedLines.findIndex((line, i) => {
    const nextLine = syncedLines[i + 1];
    return effectivePosSec >= line.timeSec && (!nextLine || effectivePosSec < nextLine.timeSec);
  });

  useEffect(() => {
    if (activeLyricIndex < 0) return;
    const el = activeLyricRef.current;
    const scroller = lyricsScrollRef.current;
    if (!el || !scroller) return;
    const elRect = el.getBoundingClientRect();
    const sRect = scroller.getBoundingClientRect();
    const targetTop =
      scroller.scrollTop + (elRect.top - sRect.top) - sRect.height / 2 + elRect.height / 2;
    scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
  }, [activeLyricIndex, mobileShowLyrics]);

  return (
    <div className="fixed inset-0 z-50 bg-[#0b0d0e] flex flex-col justify-between p-6 md:p-12 overflow-hidden">
      {/* Subtle blurred album backdrop */}
      <div
        className="absolute inset-0 opacity-25 blur-3xl scale-110 pointer-events-none"
        style={{
          backgroundImage: `url(${track.coverUrl})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }}
      />
      <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-black/75 to-black/95 pointer-events-none" />

      {/* Top row */}
      <div className="relative z-10 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div />
        <div className="min-w-0 text-center max-w-[60vw] sm:max-w-md">
          <p className="text-xs font-medium text-zinc-400">Reproduciendo de</p>
          <p className="text-sm font-semibold text-white truncate">{track.album}</p>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setMobileShowLyrics((v) => !v)}
            aria-label="Ver letras"
            className={`lg:hidden px-3 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              mobileShowLyrics
                ? 'bg-[#1db954] text-black'
                : 'bg-white/10 hover:bg-white/20 text-white'
            }`}
          >
            <Mic2 className="w-4 h-4" />
            <span>Letra</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Salir de pantalla completa"
            className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
          >
            <Minimize2 className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center: Cover + Lyrics */}
      <div className="relative z-10 flex-1 grid grid-cols-1 lg:grid-cols-2 items-center justify-items-center gap-8 max-w-6xl w-full mx-auto py-6 min-h-0">
        <div
          className={`${
            mobileShowLyrics ? 'hidden lg:flex' : 'flex'
          } flex-col items-center text-center gap-5 w-full`}
        >
          <CoverImage
            src={track.coverUrl}
            alt={track.title}
            sizeClass="w-64 h-64 sm:w-80 sm:h-80 md:w-96 md:h-96"
            className="rounded-xl shadow-2xl"
          />
          <div className="flex flex-col items-center text-center w-full max-w-md gap-3">
            <div className="min-w-0 w-full">
              <h1 className="text-2xl md:text-3xl font-bold text-white truncate">{track.title}</h1>
              <p className="text-base text-zinc-300 truncate">{track.artist}</p>
            </div>
            <div className="flex items-center justify-center gap-3 shrink-0">
              {onDownloadTrack && track.source !== 'radio' && track.source !== 'podcast' && (
                <button
                  type="button"
                  onClick={() => onDownloadTrack(track)}
                  title="Descargar audio completo"
                  aria-label="Descargar audio completo"
                  className="w-9 h-9 rounded-full border border-zinc-400 text-zinc-300 hover:border-white hover:text-white flex items-center justify-center transition-colors"
                >
                  <Download className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onToggleFavorite}
                aria-label={isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                  isFavorite
                    ? 'bg-[#1db954] text-black'
                    : 'border border-zinc-400 text-zinc-300 hover:border-white hover:text-white'
                }`}
              >
                {isFavorite ? <Check className="w-4 h-4 stroke-[3]" /> : <Plus className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        <div
          ref={lyricsScrollRef}
          className={`${
            mobileShowLyrics ? 'flex' : 'hidden lg:flex'
          } flex-col items-center text-center justify-start w-full max-w-xl max-h-full lg:max-h-[60vh] overflow-y-auto space-y-3 px-2 min-h-0`}
        >
          {track.source === 'radio' || track.source === 'podcast' ? (
            <div className="space-y-3 my-auto text-center">
              <p className="text-xs font-bold uppercase tracking-wider text-[#1db954]">
                {track.source === 'radio' ? 'Emisora en directo' : 'Episodio de podcast'}
              </p>
              <p className="text-lg md:text-xl font-semibold text-white/90 leading-relaxed">
                {track.subtitle || `${track.album} · ${track.artist}`}
              </p>
            </div>
          ) : syncedLines.length > 0 ? (
            <>
              <div className="flex flex-wrap items-center justify-center gap-3 pb-1 w-full">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1db954]">
                  <span
                    className={`w-2 h-2 rounded-full bg-[#1db954] ${
                      isPlaying ? 'animate-pulse' : 'opacity-50'
                    }`}
                  />
                  Letra sincronizada
                </span>
                {onAdjustLyricsOffset && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-white/60 font-mono-tabular">
                      {lyricsOffsetSec > 0 ? '+' : ''}
                      {lyricsOffsetSec.toFixed(1)}s
                    </span>
                    <button
                      type="button"
                      onClick={() => onAdjustLyricsOffset(-0.5)}
                      className="px-2.5 py-1 text-xs font-semibold rounded bg-white/10 hover:bg-white/20 text-white transition-colors"
                    >
                      −0.5s
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdjustLyricsOffset(0.5)}
                      className="px-2.5 py-1 text-xs font-semibold rounded bg-white/10 hover:bg-white/20 text-white transition-colors"
                    >
                      +0.5s
                    </button>
                  </div>
                )}
              </div>
              {syncedLines.map((line, i) => {
                const active = i === activeLyricIndex;
                const isPast = activeLyricIndex >= 0 && i < activeLyricIndex;
                const isNext = activeLyricIndex >= 0 && i === activeLyricIndex + 1;
                return (
                  <button
                    key={`${line.timeSec}-${i}`}
                    ref={active ? activeLyricRef : undefined}
                    type="button"
                    onClick={() => onSeek(Math.max(0, line.timeSec - lyricsOffsetSec))}
                    className={`w-full text-center text-xl md:text-2xl leading-snug transition-all duration-300 ease-out rounded-xl ${
                      active
                        ? 'text-white font-extrabold bg-[#1db954]/15 border border-[#1db954]/35 px-4 py-2 shadow-[0_0_28px_rgba(29,185,84,0.28)] drop-shadow-[0_0_10px_rgba(255,255,255,0.5)]'
                        : isPast
                          ? 'text-white/30 font-semibold px-4 py-0.5 hover:text-white/70'
                          : isNext
                            ? 'text-white/60 font-bold px-4 py-0.5 hover:text-white/85'
                            : 'text-white/35 font-semibold px-4 py-0.5 hover:text-white/70'
                    }`}
                  >
                    {line.text}
                  </button>
                );
              })}
            </>
          ) : plainLines.length > 0 ? (
            <div className="space-y-3 text-center w-full">
              {plainLines.map((line, i) => (
                <p
                  key={i}
                  className="text-lg md:text-xl font-semibold text-white/85 leading-relaxed"
                >
                  {line}
                </p>
              ))}
            </div>
          ) : lyricsData?.loading ? (
            <p className="text-xl font-semibold text-white/50 my-auto text-center">
              Buscando letra de la canción...
            </p>
          ) : (
            <p className="text-xl font-semibold text-white/40 my-auto text-center">
              Letra no disponible para esta pista
            </p>
          )}
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="relative z-10 max-w-4xl w-full mx-auto space-y-4">
        {track.isLive ? (
          <div className="flex items-center justify-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wide text-[#1db954]">
              <span className="w-2.5 h-2.5 rounded-full bg-[#1db954] animate-pulse" />
              EN DIRECTO
            </span>
            <div className="flex-1 max-w-md h-1.5 bg-[#1db954]/70 rounded-full" />
            <span className="text-xs text-zinc-400">{track.genre}</span>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="text-xs font-mono-tabular text-zinc-400 w-10 text-right">
              {formatSeconds(positionSec)}
            </span>
            <div className="relative flex-1 h-4 flex items-center group">
              <div className="w-full h-1.5 bg-white/20 rounded-full overflow-hidden">
                <div className="h-full bg-white group-hover:bg-[#1db954]" style={{ width: `${progressPct}%` }} />
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(1, durationSec)}
                value={Math.min(positionSec, durationSec)}
                onChange={(e) => onSeek(Number(e.target.value))}
                aria-label="Progreso de reproducción"
                className="sonora-range absolute inset-0 w-full opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
              />
            </div>
            <span className="text-xs font-mono-tabular text-zinc-400 w-10">
              {formatSeconds(durationSec)}
            </span>
          </div>
        )}

        <div className="flex items-center justify-center sm:justify-between">
          <div className="w-28 hidden sm:block" />
          <div className="flex items-center justify-center gap-6">
            <button
              type="button"
              onClick={onToggleShuffle}
              className={shuffle ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'}
            >
              <Shuffle className="w-5 h-5" />
            </button>
            <button type="button" onClick={onPrev} className="text-zinc-200 hover:text-white">
              <SkipBack className="w-6 h-6 fill-current" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              className="w-14 h-14 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 transition-transform"
            >
              {isPlaying ? <Pause className="w-6 h-6 fill-black" /> : <Play className="w-6 h-6 fill-black ml-0.5" />}
            </button>
            <button type="button" onClick={onNext} className="text-zinc-200 hover:text-white">
              <SkipForward className="w-6 h-6 fill-current" />
            </button>
            <button
              type="button"
              onClick={onCycleRepeat}
              className={repeatMode !== 'off' ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'}
            >
              {repeatMode === 'one' ? <Repeat1 className="w-5 h-5" /> : <Repeat className="w-5 h-5" />}
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-2 w-28">
            <button type="button" onClick={onToggleMute} className="text-zinc-300 hover:text-white">
              {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className="w-20 accent-[#1db954]"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
