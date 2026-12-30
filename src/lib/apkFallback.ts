import { Capacitor } from '@capacitor/core';
import { formatDialLabel, SPANISH_FM_STATIONS } from '../data/spanishRadio';
import type {
  ArtistBioMetadata,
  LyricLine,
  PodcastEpisode,
  PodcastShow,
  RadioStation,
  ReleaseType,
  Track,
  TrackCandidateVersion,
} from '../types/music';
import {
  fetchAlbumCatalogNative,
  fetchArtistCatalogNative,
  fetchArtistInfoNative,
  fetchLyricsNative,
  fetchNewReleasesNative,
  fetchPlaylistCatalogNative,
  fetchPodcastDetailNative,
  fetchRecommendedStylesNative,
  importSpotifyNative,
  NATIVE_VR_USER_AGENT,
  resolveFullTrackNative,
  resolveFallbackAudioUrlNative,
  resolveAllOpenArchiveCandidatesNative,
  resolveAltDirectAudioCandidatesNative,
  resolveBestDownloadableAudioNative,
  resolveNativeDirectAudioCandidates,
  resolveNativeDirectAudioUrl,
  resolvePlayableRadioStreamNative,
  searchCatalogNative,
  searchTrackCandidatesNative,
  type ArtistReleaseHint,
  type ImportedPlaylistPayload,
  type NativeAudioCandidate,
  type NewReleaseItem,
  type RecommendedStyleGroup,
  type SearchAlbumResult,
  type SearchArtistResult,
  type SearchPlaylistResult,
} from './nativeCatalog';

export { NATIVE_VR_USER_AGENT };
export type {
  ArtistReleaseHint,
  ImportedPlaylistPayload,
  NativeAudioCandidate,
  NewReleaseItem,
  RecommendedStyleGroup,
  SearchAlbumResult,
  SearchArtistResult,
  SearchPlaylistResult,
};

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getNativePlatform(): 'android' | 'ios' | 'web' {
  try {
    if (!Capacitor.isNativePlatform()) return 'web';
    const p = Capacitor.getPlatform();
    if (p === 'android' || p === 'ios') return p;
    return 'web';
  } catch {
    return 'web';
  }
}

export function isMobileWebBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua)) {
    return true;
  }
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1) {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(pointer: coarse)')?.matches &&
    (navigator.maxTouchPoints || 0) > 0
  ) {
    return true;
  }
  return false;
}

export function getApiBaseUrl(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem('sonora_api_base')?.trim();
    if (saved) return saved.replace(/\/+$/, '');
  }
  return '';
}

export function apiUrl(path: string): string {
  const base = getApiBaseUrl();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function hasBackendServer(): boolean {
  if (!isNativeApp()) return true;
  return Boolean(getApiBaseUrl());
}

export function resolveRadioStreamUrl(streamUrl: string): string {
  if (hasBackendServer()) {
    return apiUrl(`/api/radio/stream?url=${encodeURIComponent(streamUrl)}`);
  }
  return streamUrl;
}

export async function resolvePlayableRadioUrlNative(streamUrl: string): Promise<string> {
  if (!isNativeApp()) return streamUrl;
  return resolvePlayableRadioStreamNative(streamUrl);
}

export async function fetchFullTrackVideoIds(
  title: string,
  artist: string,
  durationSec?: number,
  album?: string,
  forceRefresh = false,
): Promise<string[]> {
  if (hasBackendServer()) {
    try {
      const params = new URLSearchParams({ title, artist });
      if (durationSec && durationSec > 35) {
        params.set('durationSec', String(Math.round(durationSec)));
      }
      if (album && album.trim()) {
        params.set('album', album.trim().slice(0, 140));
      }
      if (forceRefresh) {
        params.set('refresh', '1');
      }
      const resp = await fetch(apiUrl(`/api/catalog/full-track?${params.toString()}`), {
        signal: AbortSignal.timeout(4800),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { videoIds?: string[] };
        if (Array.isArray(data.videoIds) && data.videoIds.length > 0) {
          return data.videoIds;
        }
      }
    } catch {
      // Fall through to client/native resolver if native or unreachable
    }
    if (!isNativeApp()) return [];
  }

  return resolveFullTrackNative(title, artist, durationSec, album, forceRefresh);
}

export async function searchTrackCandidates(opts: {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  query?: string;
}): Promise<TrackCandidateVersion[]> {
  if (hasBackendServer()) {
    try {
      const params = new URLSearchParams({
        title: opts.title,
        artist: opts.artist,
      });
      if (opts.album && opts.album.trim()) params.set('album', opts.album.trim().slice(0, 140));
      if (opts.durationSec && opts.durationSec > 35) {
        params.set('durationSec', String(Math.round(opts.durationSec)));
      }
      if (opts.query && opts.query.trim()) params.set('query', opts.query.trim().slice(0, 180));
      const resp = await fetch(apiUrl(`/api/catalog/track-candidates?${params.toString()}`), {
        signal: AbortSignal.timeout(8500),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { candidates?: TrackCandidateVersion[] };
        if (Array.isArray(data.candidates)) return data.candidates;
      }
    } catch {
      // Fall back to native resolver below if native
    }
    if (!isNativeApp()) return [];
  }
  return searchTrackCandidatesNative(opts);
}

export function buildTrackStreamUrl(opts: {
  videoIds?: string[];
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  mode: 'full' | 'fallback' | 'auto';
  fallbackUrl?: string;
}): string {
  const params = new URLSearchParams();
  if (opts.videoIds && opts.videoIds.length > 0) {
    params.set('ids', opts.videoIds.slice(0, 3).join(','));
  }
  params.set('title', opts.title);
  params.set('artist', opts.artist);
  if (opts.album && opts.album.trim()) {
    params.set('album', opts.album.trim().slice(0, 140));
  }
  if (opts.durationSec && opts.durationSec > 0) {
    params.set('durationSec', String(Math.round(opts.durationSec)));
  }
  params.set('mode', opts.mode);
  if (opts.fallbackUrl) {
    params.set('fallbackUrl', opts.fallbackUrl);
  }
  return apiUrl(`/api/catalog/track-stream?${params.toString()}`);
}

export async function resolveTrackStreamOnServer(
  videoIds: string[],
  title: string,
  artist: string,
  durationSec?: number,
  fallbackUrl?: string,
  album?: string,
): Promise<{
  hasFull: boolean;
  hasFallback: boolean;
  streamMode: 'full' | 'fallback' | 'none';
  isDirect?: boolean;
  source?: string;
  errorCode?: string;
  errorMessage?: string;
  errorDetail?: string;
  sourcesChecked?: string[];
}> {
  if (!hasBackendServer()) {
    return {
      hasFull: false,
      hasFallback: false,
      streamMode: 'none',
      errorCode: 'NO_BACKEND',
      errorMessage: 'Sin servidor de resolución disponible.',
    };
  }
  try {
    const params = new URLSearchParams({ title, artist });
    if (videoIds.length > 0) params.set('ids', videoIds.slice(0, 3).join(','));
    if (album && album.trim()) {
      params.set('album', album.trim().slice(0, 140));
    }
    if (durationSec && durationSec > 0) {
      params.set('durationSec', String(Math.round(durationSec)));
    }
    if (fallbackUrl) {
      params.set('fallbackUrl', fallbackUrl);
    }
    const resp = await fetch(apiUrl(`/api/catalog/resolve-stream?${params.toString()}`), {
      signal: AbortSignal.timeout(8500),
    });
    const ct = resp.headers.get('content-type') || '';
    if (!resp.ok || !ct.includes('application/json')) {
      return {
        hasFull: false,
        hasFallback: false,
        streamMode: 'none',
        errorCode: `HTTP_${resp.status}`,
        errorMessage: `El servidor respondió con estado ${resp.status} al buscar el audio.`,
      };
    }
    const data = (await resp.json()) as {
      hasFull?: boolean;
      hasFallback?: boolean;
      streamMode?: 'full' | 'fallback' | 'none';
      isDirect?: boolean;
      source?: string;
      errorCode?: string;
      errorMessage?: string;
      errorDetail?: string;
      sourcesChecked?: string[];
    };
    const hasFull = Boolean(data.hasFull);
    const hasFallback = Boolean(data.hasFallback);
    return {
      hasFull,
      hasFallback,
      streamMode: data.streamMode ?? (hasFull ? 'full' : hasFallback ? 'fallback' : 'none'),
      isDirect: Boolean(data.isDirect),
      source: data.source,
      errorCode: data.errorCode,
      errorMessage: data.errorMessage,
      errorDetail: data.errorDetail,
      sourcesChecked: data.sourcesChecked,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      hasFull: false,
      hasFallback: false,
      streamMode: 'none',
      errorCode: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      errorMessage: isTimeout
        ? 'Tiempo de espera agotado buscando la canción en los servidores abiertos.'
        : 'Error de red al conectar con el servidor de audio.',
    };
  }
}

export async function prefetchTrackStreamOnServer(
  videoIds: string[],
  title: string,
  artist: string,
  durationSec?: number,
  album?: string,
): Promise<{ hasFull: boolean; hasFallback: boolean }> {
  const res = await resolveTrackStreamOnServer(videoIds, title, artist, durationSec, undefined, album);
  return { hasFull: res.hasFull, hasFallback: res.hasFallback };
}

export async function fetchFallbackAudioUrl(
  title: string,
  artist: string,
): Promise<string | null> {
  return resolveFallbackAudioUrlNative(title, artist);
}

export async function fetchAltTrackDirectAudioCandidates(
  title: string,
  artist: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNativeApp() || !title.trim()) return [];
  try {
    return await resolveAltDirectAudioCandidatesNative(title, artist, durationSec, forceRefresh, album);
  } catch {
    return [];
  }
}

export async function fetchAllOpenArchiveCandidates(
  title: string,
  artist: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNativeApp() || !title.trim()) return [];
  try {
    return await resolveAllOpenArchiveCandidatesNative(title, artist, durationSec, forceRefresh, album);
  } catch {
    return [];
  }
}

export async function resolveBestDownloadableAudio(
  title: string,
  artist: string,
  durationSec?: number,
  album?: string,
): Promise<NativeAudioCandidate | null> {
  if (!title.trim()) return null;
  if (isNativeApp()) {
    try {
      return await resolveBestDownloadableAudioNative(title, artist, durationSec, album);
    } catch {
      return null;
    }
  }
  return null;
}

export function getDownloadTrackUrl(opts: {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
}): string {
  const params = new URLSearchParams({
    title: opts.title,
    artist: opts.artist,
  });
  if (opts.album && opts.album.trim()) {
    params.set('album', opts.album.trim().slice(0, 140));
  }
  if (opts.durationSec && opts.durationSec > 35) {
    params.set('durationSec', String(Math.round(opts.durationSec)));
  }
  return apiUrl(`/api/catalog/download-track?${params.toString()}`);
}

export async function fetchFullTrackDirectAudioCandidates(
  videoIds: string[],
  title?: string,
  artist?: string,
  durationSec?: number,
  forceRefresh = false,
  album?: string,
): Promise<NativeAudioCandidate[]> {
  if (!isNativeApp() || (videoIds.length === 0 && !title)) return [];
  try {
    return await resolveNativeDirectAudioCandidates(
      videoIds,
      title,
      artist,
      durationSec,
      forceRefresh,
      album,
    );
  } catch {
    return [];
  }
}

export async function fetchFullTrackDirectAudioUrl(
  videoIds: string[],
  title?: string,
  artist?: string,
  durationSec?: number,
): Promise<string | null> {
  if (!isNativeApp() || (videoIds.length === 0 && !title)) return null;
  try {
    return await resolveNativeDirectAudioUrl(videoIds, title, artist, durationSec);
  } catch {
    return null;
  }
}

export async function searchCatalog(
  query: string,
  signal?: AbortSignal,
): Promise<{
  tracks: Track[];
  artists: SearchArtistResult[];
  albums: SearchAlbumResult[];
  playlists: SearchPlaylistResult[];
}> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl(`/api/search?q=${encodeURIComponent(query)}`), { signal });
    if (!resp.ok) throw new Error('search failed');
    const data = (await resp.json()) as {
      tracks?: Track[];
      artists?: SearchArtistResult[];
      albums?: SearchAlbumResult[];
      playlists?: SearchPlaylistResult[];
    };
    return {
      tracks: data.tracks ?? [],
      artists: data.artists ?? [],
      albums: data.albums ?? [],
      playlists: data.playlists ?? [],
    };
  }
  return searchCatalogNative(query, signal);
}

export async function fetchRecommendedStyles(): Promise<RecommendedStyleGroup[]> {
  if (hasBackendServer()) {
    try {
      const resp = await fetch(apiUrl('/api/catalog/recommended-styles'));
      if (resp.ok) {
        const data = (await resp.json()) as { styles?: RecommendedStyleGroup[] };
        if (data.styles?.length) return data.styles;
      }
    } catch {
      // Fall back below if native
    }
    if (!isNativeApp()) return [];
  }
  return fetchRecommendedStylesNative();
}

export async function fetchNewReleases(
  artists: Array<string | ArtistReleaseHint>,
  styles: string[],
  signal?: AbortSignal,
): Promise<NewReleaseItem[]> {
  if (hasBackendServer()) {
    try {
      const resp = await fetch(apiUrl('/api/catalog/new-releases'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artists, styles }),
        signal,
      });
      if (resp.ok) {
        const data = (await resp.json()) as { items?: NewReleaseItem[] };
        return data.items ?? [];
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
    if (!isNativeApp()) return [];
  }
  return fetchNewReleasesNative(artists, styles, signal);
}

export async function fetchArtistInfo(artistName: string): Promise<ArtistBioMetadata | null> {
  if (hasBackendServer()) {
    try {
      const resp = await fetch(
        apiUrl(`/api/catalog/artist-info?name=${encodeURIComponent(artistName)}`),
        { signal: AbortSignal.timeout(6000) },
      );
      if (resp.ok) return (await resp.json()) as ArtistBioMetadata;
    } catch {
      // Ignore
    }
    if (!isNativeApp()) return null;
  }
  return fetchArtistInfoNative(artistName);
}

export async function fetchLyrics(
  title: string,
  artist: string,
  album?: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainLines: string[] }> {
  if (hasBackendServer()) {
    try {
      const params = new URLSearchParams({ title, artist });
      if (album) params.set('album', album);
      if (durationSec && durationSec > 0) params.set('durationSec', String(Math.round(durationSec)));
      const resp = await fetch(apiUrl(`/api/catalog/lyrics?${params.toString()}`), {
        signal: AbortSignal.timeout(6500),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          synced?: boolean;
          lines?: LyricLine[];
          plainLines?: string[];
        };
        return {
          synced: Boolean(data.synced),
          lines: data.lines ?? [],
          plainLines: data.plainLines ?? [],
        };
      }
    } catch {
      // Ignore
    }
    if (!isNativeApp()) return { synced: false, lines: [], plainLines: [] };
  }
  return fetchLyricsNative(title, artist, album, durationSec);
}

export async function fetchArtistCatalog(
  artistName: string,
  artistId?: string,
): Promise<{
  artist: (ArtistBioMetadata & { id?: string; coverUrl: string; monthlyListeners: number }) | null;
  tracks: Track[];
  albums: SearchAlbumResult[];
}> {
  if (hasBackendServer()) {
    const params = new URLSearchParams({ name: artistName });
    if (artistId) params.set('id', artistId);
    const resp = await fetch(apiUrl(`/api/catalog/artist?${params.toString()}`));
    if (!resp.ok) return { artist: null, tracks: [], albums: [] };
    return (await resp.json()) as {
      artist: (ArtistBioMetadata & { id?: string; coverUrl: string; monthlyListeners: number }) | null;
      tracks: Track[];
      albums: SearchAlbumResult[];
    };
  }
  return fetchArtistCatalogNative(artistName, artistId || '');
}

export async function fetchAlbumCatalog(
  albumName: string,
  artistHint?: string,
  albumId?: string,
): Promise<{
  album: {
    id?: string;
    name: string;
    artist: string;
    coverUrl: string;
    year?: number;
    reissueYear?: number;
    releaseDate?: string;
    recordType?: ReleaseType;
    label?: string;
    genres?: string[];
    copyright?: string;
  } | null;
  tracks: Track[];
}> {
  if (hasBackendServer()) {
    const params = new URLSearchParams({ name: albumName });
    if (artistHint) params.set('artist', artistHint);
    if (albumId) params.set('id', albumId);
    const resp = await fetch(apiUrl(`/api/catalog/album?${params.toString()}`));
    if (!resp.ok) return { album: null, tracks: [] };
    return (await resp.json()) as {
      album: {
        id?: string;
        name: string;
        artist: string;
        coverUrl: string;
        year?: number;
        reissueYear?: number;
        releaseDate?: string;
        recordType?: ReleaseType;
        label?: string;
        genres?: string[];
        copyright?: string;
      } | null;
      tracks: Track[];
    };
  }
  return fetchAlbumCatalogNative(albumId || '', albumName, artistHint || '');
}

export async function fetchPlaylistCatalog(plId: string): Promise<{
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  spotifyOwner: string;
  source: 'spotify';
  tracks: Track[];
} | null> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl(`/api/catalog/playlist/${encodeURIComponent(plId)}`));
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      playlist?: {
        id: string;
        name: string;
        description: string;
        coverUrl: string;
        spotifyOwner: string;
        source: 'spotify';
        tracks: Track[];
      };
    };
    return data.playlist ?? null;
  }
  return fetchPlaylistCatalogNative(plId);
}

export async function fetchPodcastDetail(podcastId: string): Promise<{
  podcast: PodcastShow | null;
  episodes: PodcastEpisode[];
}> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl(`/api/podcasts/${encodeURIComponent(podcastId)}`));
    if (!resp.ok) return { podcast: null, episodes: [] };
    const data = (await resp.json()) as {
      podcast?: PodcastShow;
      episodes?: PodcastEpisode[];
    };
    return {
      podcast: data.podcast ?? null,
      episodes: data.episodes ?? [],
    };
  }
  return fetchPodcastDetailNative(podcastId);
}

export async function importSpotifyPlaylists(
  input: string,
): Promise<{
  playlists?: ImportedPlaylistPayload[];
  followedArtists?: string[];
  warning?: string;
  error?: string;
}> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl('/api/import/spotify'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    });
    const data = (await resp.json()) as {
      playlists?: ImportedPlaylistPayload[];
      followedArtists?: string[];
      warning?: string;
      error?: string;
    };
    if (!resp.ok) {
      return { error: data.error || 'No se pudieron importar las listas.' };
    }
    return {
      playlists: data.playlists ?? [],
      followedArtists: data.followedArtists ?? [],
      warning: data.warning,
    };
  }
  return importSpotifyNative(input);
}

export async function searchRadioFallback(
  country: string,
  query: string,
  tag: string,
  signal?: AbortSignal,
): Promise<RadioStation[]> {
  const qNorm = query
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d+),(\d+)/g, '$1.$2');

  const dialMatch = qNorm.match(/\b(\d{2,3}\.\d{1,2})\b/);
  const dialNumber = dialMatch?.[1] ?? null;
  const cityHints = [
    'madrid',
    'barcelona',
    'valencia',
    'sevilla',
    'bilbao',
    'zaragoza',
    'malaga',
    'alicante',
    'murcia',
    'palma',
    'valladolid',
    'granada',
    'cordoba',
  ];
  const cityHint = cityHints.find((c) => qNorm.includes(c)) ?? null;

  const curated: RadioStation[] = [];
  if (country === 'ES' || country === 'ALL') {
    for (const st of SPANISH_FM_STATIONS) {
      if (tag !== 'all') {
        const tagNorm = tag.toLowerCase();
        const tagHit =
          st.tags.some((t) => t.toLowerCase().includes(tagNorm)) ||
          st.searchTags.some((t) => t.toLowerCase().includes(tagNorm));
        if (!tagHit) continue;
      }
      if (qNorm) {
        const hay = [
          st.name,
          ...st.aliases,
          ...st.tags,
          ...st.searchTags,
          ...(st.dials?.map((d) => `${d.freq} fm ${d.city}`) ?? []),
        ]
          .join(' ')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (!hay.includes(qNorm) && !(dialNumber && hay.includes(dialNumber))) {
          continue;
        }
      }
      curated.push({
        id: st.id,
        name: st.name,
        streamUrl: st.streamUrl,
        coverUrl: st.coverUrl,
        country: st.country,
        countryCode: st.countryCode,
        tags: st.tags,
        bitrate: st.bitrate,
        codec: st.codec,
        homepage: st.homepage,
        dials: st.dials,
        dialLabel: formatDialLabel(st.dials, dialNumber, cityHint),
      });
    }
  }

  try {
    const params = new URLSearchParams({
      limit: '35',
      hidebroken: 'true',
      order: 'clickcount',
      reverse: 'true',
    });
    if (country !== 'ALL') params.set('countrycode', country);
    if (query.trim()) params.set('name', query.trim());
    if (tag !== 'all') params.set('tag', tag);

    const resp = await fetch(`https://de1.api.radio-browser.info/json/stations/search?${params.toString()}`, {
      signal,
    });
    if (resp.ok) {
      const rows = (await resp.json()) as Array<{
        stationuuid?: string;
        name?: string;
        url_resolved?: string;
        url?: string;
        favicon?: string;
        country?: string;
        countrycode?: string;
        tags?: string;
        bitrate?: number;
        codec?: string;
        homepage?: string;
      }>;
      const seen = new Set(curated.map((s) => s.name.toLowerCase()));
      for (const r of rows) {
        const stream = r.url_resolved || r.url;
        const name = (r.name || '').trim();
        if (!stream || !name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        curated.push({
          id: `rb_${r.stationuuid || name}`,
          name,
          streamUrl: stream,
          coverUrl:
            r.favicon || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
          country: r.country || country,
          countryCode: r.countrycode || country,
          tags: (r.tags || '')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 3),
          bitrate: r.bitrate || 128,
          codec: r.codec || 'MP3',
          homepage: r.homepage,
        });
      }
    }
  } catch {
    // Curated stations remain available offline/on timeout
  }

  return curated;
}

export async function searchPodcastsFallback(
  query: string,
  genre: string,
  signal?: AbortSignal,
): Promise<PodcastShow[]> {
  try {
    const term = query.trim() || (genre !== 'all' ? `${genre} podcast español` : 'podcast español');
    const resp = await fetch(
      `https://itunes.apple.com/search?media=podcast&country=ES&limit=24&term=${encodeURIComponent(term)}`,
      { signal },
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      results?: Array<{
        collectionId?: number;
        collectionName?: string;
        artistName?: string;
        artworkUrl600?: string;
        artworkUrl100?: string;
        primaryGenreName?: string;
        trackCount?: number;
      }>;
    };
    return (data.results ?? [])
      .filter((r) => r.collectionId && r.collectionName)
      .map((r) => ({
        id: String(r.collectionId!),
        title: r.collectionName!,
        author: r.artistName || 'Podcast',
        coverUrl: r.artworkUrl600 || r.artworkUrl100 || '/src/assets/images/cover_deep_focus_1797270671884.jpg',
        genre: r.primaryGenreName || 'Podcast',
        episodeCount: r.trackCount || 0,
      }));
  } catch {
    return [];
  }
}
