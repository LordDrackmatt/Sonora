import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { Track, TrackCandidateVersion } from '../types/music';
import { searchTrackCandidates } from '../lib/apkFallback';
import { formatDurationMs, formatSeconds } from '../lib/formatters';

interface VersionPickerModalProps {
  track: Track | null;
  onClose: () => void;
  onSelectVersion: (
    track: Track,
    chosen: TrackCandidateVersion,
    backups: string[],
  ) => void;
  onAutoResearch: (track: Track) => Promise<void>;
}

export function VersionPickerModal({
  track,
  onClose,
  onSelectVersion,
  onAutoResearch,
}: VersionPickerModalProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [autoSearching, setAutoSearching] = useState(false);
  const [candidates, setCandidates] = useState<TrackCandidateVersion[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);

  const runSearch = useCallback(
    async (customQ?: string) => {
      if (!track) return;
      setLoading(true);
      try {
        const expectedDur =
          track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
        const rows = await searchTrackCandidates({
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationSec: expectedDur,
          query: customQ && customQ.trim() ? customQ.trim() : undefined,
        });
        setCandidates(rows);
      } catch {
        setCandidates([]);
      } finally {
        setLoading(false);
        setSearchedOnce(true);
      }
    },
    [track],
  );

  useEffect(() => {
    if (!track) {
      setCandidates([]);
      setSearchedOnce(false);
      return;
    }
    const defaultQ = [track.artist, track.title, track.album].filter(Boolean).join(' ');
    setQuery(defaultQ);
    void runSearch();
  }, [track, runSearch]);

  useEffect(() => {
    if (!track) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [track, onClose]);

  if (!track) return null;

  const expectedDurSec =
    track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : 0;

  return (
    <div
      className="fixed inset-0 z-[95] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] bg-[#181818] border border-white/10 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-white/10">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-white truncate">
              Elegir versión de la canción
            </h2>
            <p className="text-xs text-zinc-400 truncate mt-0.5">
              {track.artist} — <span className="text-zinc-200">{track.title}</span>
              {track.album ? ` · ${track.album}` : ''}
              {track.durationMs > 0 ? ` · ${formatDurationMs(track.durationMs)}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search Controls */}
        <div className="px-5 py-3.5 border-b border-white/10 space-y-2.5 bg-[#141414]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query);
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar artista, canción, disco o año..."
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-[#242424] border border-white/10 rounded-lg text-white placeholder-zinc-500 focus:outline-none focus:border-[#1db954]"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="px-3.5 py-2 rounded-lg bg-[#1db954] hover:bg-[#1ed760] disabled:opacity-50 text-black text-xs font-bold transition-colors shrink-0"
            >
              Buscar
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                const q = `${track.artist} ${track.title} original`;
                setQuery(q);
                void runSearch(q);
              }}
              className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-[11px] font-medium text-zinc-200 transition-colors"
            >
              Añadir «original»
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                const q = `${track.artist} ${track.title}`;
                setQuery(q);
                void runSearch(q);
              }}
              className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-[11px] font-medium text-zinc-200 transition-colors"
            >
              Sin álbum
            </button>
            {track.year && (
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  const q = `${track.artist} ${track.title} ${track.year}`;
                  setQuery(q);
                  void runSearch(q);
                }}
                className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-[11px] font-medium text-zinc-200 transition-colors"
              >
                Año {track.year}
              </button>
            )}
            <button
              type="button"
              disabled={autoSearching || loading}
              onClick={async () => {
                setAutoSearching(true);
                try {
                  await onAutoResearch(track);
                } finally {
                  setAutoSearching(false);
                }
              }}
              className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-white/15 hover:bg-white/10 text-[11px] font-medium text-zinc-200 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3 h-3 ${autoSearching ? 'animate-spin' : ''}`} />
              <span>Limpiar caché y auto-buscar</span>
            </button>
          </div>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-3 space-y-2">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-zinc-400">
              <Loader2 className="w-6 h-6 animate-spin text-[#1db954]" />
              <p className="text-xs">Buscando versiones disponibles…</p>
            </div>
          ) : candidates.length === 0 ? (
            <div className="py-12 text-center space-y-1.5">
              <p className="text-sm font-medium text-zinc-200">
                {searchedOnce
                  ? 'No se encontraron versiones con esa búsqueda.'
                  : 'Preparando búsqueda…'}
              </p>
              <p className="text-xs text-zinc-400">
                Prueba a quitar el nombre del álbum o añadir el año del disco original.
              </p>
            </div>
          ) : (
            candidates.map((cand) => {
              const durDiff =
                expectedDurSec > 0 && cand.durationSec
                  ? Math.abs(cand.durationSec - expectedDurSec)
                  : null;
              const isOriginalClean =
                !cand.isLive && !cand.isCompilation && !cand.isReissue;
              const backups = candidates
                .filter((c) => c.videoId !== cand.videoId && c.isPlayable !== false)
                .slice(0, 3)
                .map((c) => c.videoId);

              return (
                <button
                  key={cand.videoId}
                  type="button"
                  onClick={() => onSelectVersion(track, cand, backups)}
                  className="w-full text-left flex items-center gap-3 p-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.06] hover:border-[#1db954]/50 transition-all group"
                >
                  <div className="relative w-16 h-12 rounded-lg overflow-hidden bg-zinc-900 shrink-0">
                    {cand.thumbnailUrl && (
                      <img
                        src={cand.thumbnailUrl}
                        alt=""
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    )}
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                      <Play className="w-5 h-5 text-[#1db954] fill-[#1db954]" />
                    </div>
                  </div>

                  <div className="flex-1 min-w-0">
                    <p className="text-xs sm:text-sm font-semibold text-white truncate">
                      {cand.title}
                    </p>
                    <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                      {cand.channel}
                      {cand.album ? ` · ${cand.album}` : ''}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      {cand.isPlayable === false ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-300">
                          <AlertTriangle className="w-3 h-3" />
                          Restringida en web
                        </span>
                      ) : isOriginalClean ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#1ed760]">
                          <CheckCircle2 className="w-3 h-3" />
                          Estudio original
                        </span>
                      ) : null}
                      {cand.isReissue && (
                        <span className="text-[10px] font-medium text-amber-300">
                          Reedición / remaster
                        </span>
                      )}
                      {cand.isCompilation && (
                        <span className="text-[10px] font-medium text-orange-300">
                          Recopilatorio
                        </span>
                      )}
                      {cand.isLive && (
                        <span className="text-[10px] font-medium text-rose-300">
                          Directo / acústico
                        </span>
                      )}
                      {durDiff !== null && durDiff <= 5 && (
                        <span className="text-[10px] font-medium text-zinc-300">
                          · Duración exacta
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-1 shrink-0 pl-1">
                    <span className="text-xs font-mono-tabular text-zinc-300">
                      {cand.durationSec ? formatSeconds(cand.durationSec) : '--:--'}
                    </span>
                    <span className="text-[10px] text-[#1ed760] font-semibold opacity-80 group-hover:opacity-100">
                      Usar
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
