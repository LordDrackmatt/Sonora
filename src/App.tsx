import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FolderArchive,
  Heart,
  Home,
  Library,
  LogOut,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Shuffle,
  Trash2,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleProvider } from './firebase';
import { audioEngine, EQ_PRESETS, type EqBands } from './audio/audioEngine';
import { GENRE_CARDS } from './data/catalog';
import {
  deleteFavoriteRadioFromFirestore,
  deletePlaylistFromFirestore,
  ensureUserProfile,
  loadUserLibrary,
  recordHistoryToFirestore,
  saveFavoriteRadioToFirestore,
  savePlaylistToFirestore,
  saveTrackToFirestore,
  updateUserPreferences,
} from './lib/firestoreLibrary';
import {
  apiUrl,
  fetchAlbumCatalog,
  fetchArtistCatalog,
  fetchArtistInfo,
  fetchLyrics,
  fetchNewReleases,
  fetchPlaylistCatalog,
  fetchPodcastDetail,
  fetchRecommendedStyles,
  getDownloadTrackUrl,
  hasBackendServer,
  isNativeApp,
  resolveBestDownloadableAudio,
  resolveRadioStreamUrl,
  searchCatalog,
  searchPodcastsFallback,
  searchRadioFallback,
  type ArtistReleaseHint,
} from './lib/apkFallback';
import {
  formatDurationMs,
  formatTotalPlaylistDuration,
  getSpanishGreeting,
} from './lib/formatters';
import type {
  ArtistBioMetadata,
  AudioQuality,
  EqualizerPreset,
  HistoryItem,
  LyricLine,
  Playlist,
  PodcastEpisode,
  PodcastShow,
  RadioStation,
  ReleaseType,
  RepeatMode,
  Track,
  TrackCandidateVersion,
  TrackPlaybackError,
  ViewMode,
} from './types/music';

function formatReleaseTypeLabel(rt?: ReleaseType): string {
  switch (rt) {
    case 'compile':
      return 'Recopilatorio';
    case 'single':
      return 'Sencillo';
    case 'ep':
      return 'EP';
    case 'live':
      return 'En directo';
    case 'soundtrack':
      return 'Banda sonora';
    case 'remix':
      return 'Instrumental / Remix';
    default:
      return 'Álbum';
  }
}
import { CoverImage } from './components/CoverImage';
import { FullscreenPlayer } from './components/FullscreenPlayer';
import { PlayerBar, type RightDrawerTab } from './components/PlayerBar';
import { PlaylistModal } from './components/PlaylistModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RightPanel } from './components/RightPanel';
import { SpotifyImporter } from './components/SpotifyImporter';
import {
  TrackTable,
  type TrackSortDirection,
  type TrackSortField,
} from './components/TrackTable';
import { VersionPickerModal } from './components/VersionPickerModal';

const LOCAL_STORAGE_KEY = 'sonora_library_v2';

const LEGACY_DEMO_PLAYLIST_IDS = new Set([
  'pl_noche_synth',
  'pl_cafe_latino',
  'pl_enfoque_total',
  'pl_ciudad_nocturna',
  'pl_costa_solar',
  'pl_rock_ensayo',
]);

const LEGACY_DEMO_ARTISTS = new Set([
  'Nadia Vela',
  'Vértice 84',
  'Cuarteto del Malecón',
  'Elena Morales',
  'Bruno Alarcón',
  'Klara & Sol',
  'Kairo',
  'Sombra Sur',
  'Marlena',
  'Isla Brava',
  'Los del Garaje',
  'Estación Central',
]);

function isLegacyDemoTrackId(id: string): boolean {
  return /^cat_\d+$/.test(id);
}

interface FollowedArtistMeta {
  artistId?: string;
  coverUrl?: string;
  genres?: string[];
  knownAlbums?: string[];
  knownTracks?: string[];
}

interface RecentHomeContext {
  kind: 'playlist' | 'artist';
  id: string;
  name: string;
  coverUrl: string;
  artistId?: string;
  isRemote?: boolean;
  playedAtMs: number;
}

interface LocalSnapshot {
  customTracks: Track[];
  playlists: Playlist[];
  favoriteIds: string[];
  favoriteRadios?: RadioStation[];
  followedArtists: string[];
  followedArtistMeta?: Record<string, FollowedArtistMeta>;
  history: HistoryItem[];
  recentContexts?: RecentHomeContext[];
}

function loadLocalSnapshot(): LocalSnapshot | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalSnapshot;
    return {
      customTracks: (parsed.customTracks ?? []).filter(
        (t) => t && !isLegacyDemoTrackId(t.id),
      ),
      playlists: (parsed.playlists ?? [])
        .filter((p) => p && !LEGACY_DEMO_PLAYLIST_IDS.has(p.id))
        .map((p) => ({
          ...p,
          source: 'local',
          trackIds: (p.trackIds ?? []).filter((id) => !isLegacyDemoTrackId(id)),
        })),
      favoriteIds: (parsed.favoriteIds ?? []).filter((id) => !isLegacyDemoTrackId(id)),
      favoriteRadios: parsed.favoriteRadios ?? [],
      followedArtists: (parsed.followedArtists ?? []).filter(
        (name) => !LEGACY_DEMO_ARTISTS.has(name),
      ),
      followedArtistMeta: parsed.followedArtistMeta ?? {},
      history: (parsed.history ?? []).filter((h) => h && !isLegacyDemoTrackId(h.trackId)),
      recentContexts: (parsed.recentContexts ?? []).filter(
        (c) =>
          c &&
          (c.kind === 'playlist' || c.kind === 'artist') &&
          Boolean(c.id && c.name) &&
          !(c.kind === 'playlist' && LEGACY_DEMO_PLAYLIST_IDS.has(c.id)) &&
          !(c.kind === 'artist' && LEGACY_DEMO_ARTISTS.has(c.name)),
      ),
    };
  } catch {
    return null;
  }
}

const PLAYBACK_SESSION_KEY = 'sonora_playback_session_v1';

interface PlaybackSessionSnapshot {
  currentTrack: Track;
  positionSec: number;
  durationSec: number;
  contextTracks: Track[];
  queue: Track[];
  shuffle: boolean;
  repeatMode: RepeatMode;
  volume?: number;
  muted?: boolean;
  view?: ViewMode;
  updatedAt: number;
}

function loadPlaybackSession(): PlaybackSessionSnapshot | null {
  try {
    const raw = window.localStorage.getItem(PLAYBACK_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PlaybackSessionSnapshot>;
    if (!parsed?.currentTrack?.id || !parsed.currentTrack.title) return null;
    if (isLegacyDemoTrackId(parsed.currentTrack.id)) return null;
    const contextTracks = Array.isArray(parsed.contextTracks)
      ? parsed.contextTracks.filter((t) => t && t.id && !isLegacyDemoTrackId(t.id)).slice(0, 250)
      : [];
    const queue = Array.isArray(parsed.queue)
      ? parsed.queue.filter((t) => t && t.id && !isLegacyDemoTrackId(t.id)).slice(0, 60)
      : [];
    return {
      currentTrack: parsed.currentTrack,
      positionSec:
        !parsed.currentTrack.isLive && Number.isFinite(parsed.positionSec)
          ? Math.max(0, Number(parsed.positionSec))
          : 0,
      durationSec: parsed.currentTrack.isLive
        ? 0
        : Number.isFinite(parsed.durationSec) && Number(parsed.durationSec) > 0
          ? Math.round(Number(parsed.durationSec))
          : Math.max(10, Math.round((parsed.currentTrack.durationMs || 0) / 1000)),
      contextTracks: contextTracks.length > 0 ? contextTracks : [parsed.currentTrack],
      queue,
      shuffle: Boolean(parsed.shuffle),
      repeatMode:
        parsed.repeatMode === 'one' || parsed.repeatMode === 'all' ? parsed.repeatMode : 'off',
      volume:
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.min(1, Math.max(0, parsed.volume))
          : undefined,
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : undefined,
      view: parsed.view,
      updatedAt: Number(parsed.updatedAt || Date.now()),
    };
  } catch {
    return null;
  }
}

interface FastSearchInputProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  externalValue: string;
  onDebouncedChange: (val: string) => void;
  onFirstTypeNavigate?: () => void;
  onFocus?: () => void;
  placeholder: string;
  className: string;
  clearButtonClassName: string;
  clearAriaLabel: string;
}

const FastSearchInput = memo(function FastSearchInput({
  inputRef,
  externalValue,
  onDebouncedChange,
  onFirstTypeNavigate,
  onFocus,
  placeholder,
  className,
  clearButtonClassName,
  clearAriaLabel,
}: FastSearchInputProps) {
  const [draft, setDraft] = useState(externalValue);
  const composingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const lastEmittedRef = useRef(externalValue);
  const pendingEmitsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (composingRef.current) return;
    if (externalValue === lastEmittedRef.current) {
      pendingEmitsRef.current.clear();
      return;
    }
    if (externalValue !== '' && pendingEmitsRef.current.has(externalValue)) {
      pendingEmitsRef.current.delete(externalValue);
      return;
    }
    pendingEmitsRef.current.clear();
    lastEmittedRef.current = externalValue;
    setDraft(externalValue);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [externalValue]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    },
    [],
  );

  const scheduleEmit = (val: string, immediate = false) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const emit = () => {
      if (val === lastEmittedRef.current) return;
      lastEmittedRef.current = val;
      if (val !== '') {
        if (pendingEmitsRef.current.size > 20) {
          pendingEmitsRef.current.clear();
        }
        pendingEmitsRef.current.add(val);
      } else {
        pendingEmitsRef.current.clear();
      }
      startTransition(() => {
        onDebouncedChange(val);
      });
    };
    if (immediate) {
      emit();
    } else {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        emit();
      }, 240);
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={draft}
        onFocus={onFocus}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          const val = e.currentTarget.value;
          setDraft(val);
          scheduleEmit(val, false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            scheduleEmit(e.currentTarget.value, true);
            e.currentTarget.blur();
            (document.activeElement as HTMLElement | null)?.blur?.();
          }
        }}
        onChange={(e) => {
          const val = e.target.value;
          setDraft(val);
          onFirstTypeNavigate?.();
          if (!composingRef.current) {
            scheduleEmit(val, val === '');
          }
        }}
        placeholder={placeholder}
        className={className}
      />
      {draft ? (
        <button
          type="button"
          onClick={() => {
            setDraft('');
            scheduleEmit('', true);
            inputRef.current?.focus();
          }}
          aria-label={clearAriaLabel}
          className={clearButtonClassName}
        >
          <X className="w-4 h-4" />
        </button>
      ) : null}
    </>
  );
});

export default function App() {
  const initialSnapshot = useMemo(() => loadLocalSnapshot(), []);
  const initialSession = useMemo(() => loadPlaybackSession(), []);

  const [tracksById, setTracksById] = useState<Record<string, Track>>(() => {
    const map: Record<string, Track> = {};
    for (const t of initialSnapshot?.customTracks ?? []) map[t.id] = t;
    if (initialSession) {
      map[initialSession.currentTrack.id] = initialSession.currentTrack;
      for (const t of initialSession.contextTracks) {
        if (!map[t.id]) map[t.id] = t;
      }
      for (const t of initialSession.queue) {
        if (!map[t.id]) map[t.id] = t;
      }
    }
    return map;
  });

  const [playlists, setPlaylists] = useState<Playlist[]>(
    () => initialSnapshot?.playlists ?? [],
  );
  const [favoriteIds, setFavoriteIds] = useState<string[]>(
    () => initialSnapshot?.favoriteIds ?? [],
  );
  const [favoriteRadios, setFavoriteRadios] = useState<RadioStation[]>(
    () => initialSnapshot?.favoriteRadios ?? [],
  );
  const [followedArtistsList, setFollowedArtistsList] = useState<string[]>(
    () => initialSnapshot?.followedArtists ?? [],
  );
  const [followedArtistMeta, setFollowedArtistMeta] = useState<Record<string, FollowedArtistMeta>>(
    () => initialSnapshot?.followedArtistMeta ?? {},
  );
  const [history, setHistory] = useState<HistoryItem[]>(
    () => initialSnapshot?.history ?? [],
  );
  const [recentContexts, setRecentContexts] = useState<RecentHomeContext[]>(
    () => initialSnapshot?.recentContexts ?? [],
  );

  // Navigation stack (restore last local playlist / favorites view when reopening Sonora)
  const initialRestoredView = useMemo<ViewMode | null>(() => {
    const v = initialSession?.view;
    if (!v) return null;
    if (v.type === 'favorites' || v.type === 'history') return v;
    if (
      v.type === 'playlist' &&
      (initialSnapshot?.playlists ?? []).some((p) => p.id === v.playlistId)
    ) {
      return v;
    }
    return null;
  }, [initialSession, initialSnapshot]);
  const [navStack, setNavStack] = useState<ViewMode[]>(() =>
    initialRestoredView ? [{ type: 'home' }, initialRestoredView] : [{ type: 'home' }],
  );
  const [navIndex, setNavIndex] = useState(() => (initialRestoredView ? 1 : 0));
  const currentView = navStack[navIndex] ?? { type: 'home' };

  const navigateTo = useCallback(
    (view: ViewMode) => {
      setNavStack((prev) => [...prev.slice(0, navIndex + 1), view]);
      setNavIndex((prev) => prev + 1);
    },
    [navIndex],
  );

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navStack.length - 1;

  // Sidebar & Filters
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'playlists' | 'artists'>('all');
  const [librarySearch, setLibrarySearch] = useState('');
  const [librarySort, setLibrarySort] = useState<'recent' | 'alpha'>('recent');
  const [artistSelectMode, setArtistSelectMode] = useState(false);
  const [selectedArtists, setSelectedArtists] = useState<string[]>([]);
  const [homeChip, setHomeChip] = useState<'all' | 'music'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [playlistFilterText, setPlaylistFilterText] = useState('');
  const [playlistSortById, setPlaylistSortById] = useState<
    Record<string, { field: TrackSortField; direction: TrackSortDirection }>
  >(() => {
    try {
      const raw = window.localStorage.getItem('sonora_playlist_sort_v1');
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<
        string,
        { field?: TrackSortField; direction?: TrackSortDirection }
      >;
      const valid: Record<string, { field: TrackSortField; direction: TrackSortDirection }> = {};
      for (const [k, v] of Object.entries(parsed || {})) {
        if (
          v &&
          (v.field === 'default' || v.field === 'title' || v.field === 'artist' || v.field === 'duration') &&
          (v.direction === 'asc' || v.direction === 'desc')
        ) {
          valid[k] = { field: v.field, direction: v.direction };
        }
      }
      return valid;
    } catch {
      return {};
    }
  });

  // Remote live catalog search & dynamic artist/album hydration
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pageSearchInputRef = useRef<HTMLInputElement>(null);
  const [recommendedStyles, setRecommendedStyles] = useState<
    Array<{
      id: string;
      label: string;
      playlists: Array<{
        id: string;
        name: string;
        owner: string;
        coverUrl: string;
        trackCount: number;
      }>;
    }>
  >([]);
  const [loadingRecommendedStyles, setLoadingRecommendedStyles] = useState(true);
  const [selectedHomeStyle, setSelectedHomeStyle] = useState<string>('rock');
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [madeForYouItems, setMadeForYouItems] = useState<
    Array<{ id: string; name: string; coverUrl: string; reasonLabel: string }>
  >([]);
  const [loadingMadeForYou, setLoadingMadeForYou] = useState(false);
  const [newReleases, setNewReleases] = useState<
    Array<{
      id: string;
      title: string;
      artist: string;
      coverUrl: string;
      releaseDate: string;
      year?: number;
      recordType: ReleaseType;
      styleLabel: string;
      sourceType: 'followed' | 'style';
    }>
  >([]);
  const [newReleasesFilter, setNewReleasesFilter] = useState<'all' | 'followed' | 'style'>('all');
  const [loadingNewReleases, setLoadingNewReleases] = useState(false);
  const [remotePlaylistsById, setRemotePlaylistsById] = useState<Record<string, Playlist>>({});
  const [isSearching, setIsSearching] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState<{
    query: string;
    tracks: Track[];
    artists: Array<{ id: string; name: string; coverUrl: string; monthlyListeners: number; genre?: string }>;
    albums: Array<{
      id: string;
      name: string;
      artist: string;
      coverUrl: string;
      year?: number;
      reissueYear?: number;
      recordType?: ReleaseType;
      releaseDate?: string;
    }>;
    playlists: Array<{ id: string; name: string; owner: string; coverUrl: string; trackCount: number }>;
  }>({ query: '', tracks: [], artists: [], albums: [], playlists: [] });
  const [dynamicArtists, setDynamicArtists] = useState<
    Record<
      string,
      {
        id?: string;
        name: string;
        coverUrl: string;
        monthlyListeners: number;
        bio?: string;
        description?: string;
        genres?: string[];
        wikiUrl?: string;
        tracks: Track[];
        albums: Array<{
          id: string;
          name: string;
          artist: string;
          coverUrl: string;
          year?: number;
          reissueYear?: number;
          recordType?: ReleaseType;
          releaseDate?: string;
        }>;
      }
    >
  >({});
  const [artistInfoByName, setArtistInfoByName] = useState<Record<string, ArtistBioMetadata>>({});
  const [lyricsByTrackId, setLyricsByTrackId] = useState<
    Record<
      string,
      { loading?: boolean; synced?: boolean; lines: LyricLine[]; plainLines: string[] }
    >
  >({});
  const [lyricsOffsetByTrackId, setLyricsOffsetByTrackId] = useState<Record<string, number>>(() => {
    try {
      const raw = window.localStorage.getItem('sonora_lyrics_offsets_v1');
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, number>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const [dynamicAlbums, setDynamicAlbums] = useState<
    Record<
      string,
      {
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
        tracks: Track[];
      }
    >
  >({});
  const [discographyFilter, setDiscographyFilter] = useState<'all' | ReleaseType>('all');
  const [showAllArtistTracks, setShowAllArtistTracks] = useState(false);
  const [loadingEntity, setLoadingEntity] = useState(false);

  // Radio Stations State
  const [radioStations, setRadioStations] = useState<RadioStation[]>([]);
  const [loadingRadio, setLoadingRadio] = useState(false);
  const [radioQuery, setRadioQuery] = useState('');
  const [radioTag, setRadioTag] = useState('all');
  const [radioCountry, setRadioCountry] = useState<'ES' | 'ALL' | 'FAV'>('ES');
  const radioSearchInputRef = useRef<HTMLInputElement>(null);

  // Podcasts State
  const [podcasts, setPodcasts] = useState<PodcastShow[]>([]);
  const [loadingPodcasts, setLoadingPodcasts] = useState(false);
  const [podcastQuery, setPodcastQuery] = useState('');
  const [podcastGenre, setPodcastGenre] = useState('all');
  const podcastSearchInputRef = useRef<HTMLInputElement>(null);
  const [podcastDetails, setPodcastDetails] = useState<
    Record<string, { podcast: PodcastShow; episodes: PodcastEpisode[] }>
  >({});
  const [loadingPodcastDetail, setLoadingPodcastDetail] = useState(false);

  // Playback State (initialized from last saved session so reopening resumes right where you left off)
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(
    () => initialSession?.currentTrack.id ?? null,
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionSec, setPositionSec] = useState(() => initialSession?.positionSec ?? 0);
  const [durationSec, setDurationSec] = useState(() => initialSession?.durationSec ?? 0);
  const [volume, setVolume] = useState(() => initialSession?.volume ?? 0.78);
  const [muted, setMuted] = useState(() => initialSession?.muted ?? false);
  const [shuffle, setShuffle] = useState(() => initialSession?.shuffle ?? false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>(
    () => initialSession?.repeatMode ?? 'off',
  );
  const [playbackContext, setPlaybackContext] = useState<Track[]>(
    () => initialSession?.contextTracks ?? [],
  );
  const [queue, setQueue] = useState<Track[]>(() => initialSession?.queue ?? []);
  const [audioQuality, setAudioQuality] = useState<AudioQuality>('high');
  const [sleepMinutesLeft, setSleepMinutesLeft] = useState<number | null>(null);

  // Right Drawer, Equalizer, Fullscreen & Modals
  const [activeDrawer, setActiveDrawer] = useState<RightDrawerTab>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1280 ? 'nowPlaying' : null,
  );
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [eqPreset, setEqPreset] = useState<EqualizerPreset>('flat');
  const [eqBands, setEqBands] = useState<EqBands>(EQ_PRESETS.flat.bands);
  const [playlistModal, setPlaylistModal] = useState<
    { mode: 'create' } | { mode: 'edit'; playlist: Playlist } | null
  >(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [trackErrors, setTrackErrors] = useState<Record<string, TrackPlaybackError>>({});
  const [selectedTrackError, setSelectedTrackError] = useState<TrackPlaybackError | null>(null);
  const [copiedErrorMode, setCopiedErrorMode] = useState<'single' | 'all' | null>(null);
  const [versionPickerTrack, setVersionPickerTrack] = useState<Track | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const isAutoSkippingRef = useRef(false);
  const autoSkipTimerRef = useRef<number | null>(null);
  const [githubZipModalOpen, setGithubZipModalOpen] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [githubZipError, setGithubZipError] = useState<string | null>(null);
  const [zipBlobUrl, setZipBlobUrl] = useState<string | null>(null);
  const [zipSizeMb, setZipSizeMb] = useState<string | null>(null);
  const [zipLinkCopied, setZipLinkCopied] = useState(false);

  // Firebase Auth
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSynced, setCloudSynced] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 3000);
  }, []);

  const copyTextToClipboard = useCallback(async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below for WebView/iframe
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }, []);

  const formatTrackErrorReport = useCallback((err: TrackPlaybackError): string => {
    const durSec = err.durationMs && err.durationMs > 0 ? Math.round(err.durationMs / 1000) : 0;
    const lines = [
      `Canción: ${err.artist} - ${err.title}`,
      err.album ? `Álbum: ${err.album}` : '',
      durSec > 0 ? `Duración esperada: ${formatDurationMs(err.durationMs || 0)} (${durSec}s)` : '',
      `ID: ${err.trackId}${err.trackSource ? ` (${err.trackSource})` : ''}`,
      err.platform ? `Entorno: ${err.platform}` : '',
      `Código: ${err.code}`,
      `Error: ${err.message}`,
      err.detail ? `Detalle: ${err.detail}` : '',
      err.sourcesChecked && err.sourcesChecked.length > 0
        ? `Fuentes: ${err.sourcesChecked.join(', ')}`
        : '',
      `Hora: ${new Date(err.timestamp).toISOString()}`,
    ].filter(Boolean);
    return lines.join('\n');
  }, []);

  useEffect(() => {
    return () => {
      if (zipBlobUrl) {
        URL.revokeObjectURL(zipBlobUrl);
      }
    };
  }, [zipBlobUrl]);

  const triggerBlobDownload = useCallback((url: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sonora-github.zip';
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => {
      if (link.parentNode) {
        link.parentNode.removeChild(link);
      }
    }, 1000);
  }, []);

  const handleDownloadGithubZip = useCallback(async () => {
    setDownloadingZip(true);
    setGithubZipError(null);
    try {
      const response = await fetch(apiUrl('/api/export/github-zip'), { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`No se pudo generar el ZIP (${response.status})`);
      }
      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        throw new Error('El archivo ZIP recibido está vacío');
      }
      const url = URL.createObjectURL(blob);
      setZipBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setZipSizeMb((blob.size / (1024 * 1024)).toFixed(1));
      triggerBlobDownload(url);
      showToast('ZIP preparado: sonora-github.zip');
    } catch (err) {
      setGithubZipError(
        err instanceof Error
          ? err.message
          : 'El navegador bloqueó la descarga automática. Usa el enlace directo de abajo.',
      );
    } finally {
      setDownloadingZip(false);
    }
  }, [showToast, triggerBlobDownload]);

  const handleOpenGithubZipModal = useCallback(() => {
    setGithubZipModalOpen(true);
    setZipLinkCopied(false);
    void handleDownloadGithubZip();
  }, [handleDownloadGithubZip]);

  const handleCopyZipLink = useCallback(async () => {
    const directUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}/api/export/github-zip`
        : '/api/export/github-zip';
    try {
      await navigator.clipboard.writeText(directUrl);
      setZipLinkCopied(true);
      showToast('Enlace de descarga copiado');
      window.setTimeout(() => setZipLinkCopied(false), 2500);
    } catch {
      showToast('Selecciona y copia el enlace manualmente');
    }
  }, [showToast]);

  // Local persistence
  useEffect(() => {
    try {
      const referencedIds = new Set<string>(favoriteIds);
      for (const pl of playlists) {
        for (const id of pl.trackIds) referencedIds.add(id);
      }
      for (const h of history) referencedIds.add(h.trackId);
      const customTracks = Object.values(tracksById).filter(
        (t) => !isLegacyDemoTrackId(t.id) && (t.source === 'spotify' || referencedIds.has(t.id)),
      );
      window.localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({
          customTracks,
          playlists,
          favoriteIds,
          favoriteRadios,
          followedArtists: followedArtistsList,
          followedArtistMeta,
          history: history.slice(0, 40),
          recentContexts: recentContexts.slice(0, 12),
        } satisfies LocalSnapshot),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [tracksById, playlists, favoriteIds, favoriteRadios, followedArtistsList, followedArtistMeta, history, recentContexts]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'sonora_lyrics_offsets_v1',
        JSON.stringify(lyricsOffsetByTrackId),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [lyricsOffsetByTrackId]);

  // Persist last playback session (track, position, playlist/context, queue, view) so reopening resumes where you stopped
  const lastSessionSaveRef = useRef(0);
  const sessionSnapshotRef = useRef<{
    currentTrack: Track | null;
    positionSec: number;
    durationSec: number;
    playbackContext: Track[];
    queue: Track[];
    shuffle: boolean;
    repeatMode: RepeatMode;
    volume: number;
    muted: boolean;
    view: ViewMode;
  }>({
    currentTrack: null,
    positionSec: 0,
    durationSec: 0,
    playbackContext: [],
    queue: [],
    shuffle: false,
    repeatMode: 'off',
    volume: 0.78,
    muted: false,
    view: { type: 'home' },
  });
  sessionSnapshotRef.current = {
    currentTrack: currentTrackId ? tracksById[currentTrackId] ?? null : null,
    positionSec,
    durationSec,
    playbackContext,
    queue,
    shuffle,
    repeatMode,
    volume,
    muted,
    view: currentView,
  };

  const persistPlaybackSession = useCallback(() => {
    try {
      const snap = sessionSnapshotRef.current;
      if (!snap.currentTrack) return;
      // Slice context up to 250 tracks centered around the active track to stay safely within localStorage limits
      let contextSlice = snap.playbackContext;
      if (contextSlice.length > 250) {
        const idx = contextSlice.findIndex((t) => t.id === snap.currentTrack?.id);
        const start = idx >= 0 ? Math.max(0, Math.min(idx - 100, contextSlice.length - 250)) : 0;
        contextSlice = contextSlice.slice(start, start + 250);
      }
      const payload: PlaybackSessionSnapshot = {
        currentTrack: snap.currentTrack,
        positionSec: snap.currentTrack.isLive ? 0 : Math.max(0, snap.positionSec),
        durationSec: snap.currentTrack.isLive ? 0 : Math.max(0, snap.durationSec),
        contextTracks: contextSlice,
        queue: snap.queue.slice(0, 60),
        shuffle: snap.shuffle,
        repeatMode: snap.repeatMode,
        volume: snap.volume,
        muted: snap.muted,
        view:
          snap.view.type === 'playlist' ||
          snap.view.type === 'favorites' ||
          snap.view.type === 'history' ||
          snap.view.type === 'home'
            ? snap.view
            : undefined,
        updatedAt: Date.now(),
      };
      window.localStorage.setItem(PLAYBACK_SESSION_KEY, JSON.stringify(payload));
      audioEngine.saveLastTrackToNative(snap.currentTrack, payload.positionSec, payload.durationSec);
      lastSessionSaveRef.current = Date.now();
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  // Save immediately when track/context/queue/mode/view/pause changes
  useEffect(() => {
    persistPlaybackSession();
  }, [
    currentTrackId,
    isPlaying,
    playbackContext,
    queue,
    shuffle,
    repeatMode,
    volume,
    muted,
    currentView,
    persistPlaybackSession,
  ]);

  // Save position every ~4s while playing
  useEffect(() => {
    if (!isPlaying) return;
    if (Date.now() - lastSessionSaveRef.current >= 4000) {
      persistPlaybackSession();
    }
  }, [isPlaying, positionSec, persistPlaybackSession]);

  // Flush session right before app is backgrounded or closed
  useEffect(() => {
    const flush = () => persistPlaybackSession();
    const onVis = () => {
      if (document.hidden) persistPlaybackSession();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [persistPlaybackSession]);

  // Restore volume/muted and pre-warm the restored song + next tracks on launch
  useEffect(() => {
    if (!initialSession) return;
    if (typeof initialSession.volume === 'number') {
      audioEngine.setVolume(initialSession.volume);
    }
    if (typeof initialSession.muted === 'boolean') {
      audioEngine.setMuted(initialSession.muted);
    }
    const idx = initialSession.contextTracks.findIndex(
      (t) => t.id === initialSession.currentTrack.id,
    );
    const ordered: Track[] = [initialSession.currentTrack];
    if (idx >= 0) {
      ordered.push(...initialSession.contextTracks.slice(idx + 1, idx + 20));
    } else {
      ordered.push(...initialSession.contextTracks.slice(0, 19));
    }
    audioEngine.prewarmTracks(ordered, { front: true, limit: 20, warmStreamsCount: 8 });
  }, [initialSession]);

  // Sleep timer countdown
  useEffect(() => {
    if (sleepMinutesLeft === null) return;
    const id = window.setInterval(() => {
      setSleepMinutesLeft((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          audioEngine.pause();
          setIsPlaying(false);
          showToast('Temporizador finalizado — reproducción pausada');
          return null;
        }
        return prev - 1;
      });
    }, 60000);
    return () => window.clearInterval(id);
  }, [sleepMinutesLeft, showToast]);

  // Firebase Auth & Firestore Hydration
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFbUser(user);
      setAuthReady(true);
      if (!user) {
        setCloudSynced(false);
        return;
      }

      try {
        const prefs = await ensureUserProfile(user.uid, user.displayName || user.email || 'Oyente');
        if (prefs) {
          setVolume(prefs.volume);
          audioEngine.setVolume(prefs.volume);
          setShuffle(prefs.shuffle);
          setRepeatMode(prefs.repeatMode);
        }

        const cloud = await loadUserLibrary(user.uid);
        const validSavedTracks = cloud.savedTracks.filter((t) => !isLegacyDemoTrackId(t.id));
        if (validSavedTracks.length > 0) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of validSavedTracks) next[t.id] = t;
            return next;
          });
        }
        const validCloudPlaylists = cloud.playlists
          .filter((p) => !LEGACY_DEMO_PLAYLIST_IDS.has(p.id))
          .map((p) => ({
            ...p,
            source: 'local' as const,
            trackIds: (p.trackIds ?? []).filter((id) => !isLegacyDemoTrackId(id)),
          }));
        if (validCloudPlaylists.length > 0) {
          setPlaylists((prev) => {
            const merged = new Map<string, Playlist>();
            for (const p of prev) merged.set(p.id, p);
            for (const p of validCloudPlaylists) merged.set(p.id, p);
            return Array.from(merged.values());
          });
        }
        const validCloudFavorites = cloud.favoriteIds.filter((id) => !isLegacyDemoTrackId(id));
        if (validCloudFavorites.length > 0) {
          setFavoriteIds((prev) => Array.from(new Set([...prev, ...validCloudFavorites])));
        }
        if (cloud.favoriteRadios.length > 0) {
          setFavoriteRadios((prev) => {
            const merged = new Map<string, RadioStation>();
            for (const s of prev) merged.set(s.id, s);
            for (const s of cloud.favoriteRadios) merged.set(s.id, s);
            return Array.from(merged.values());
          });
        }
        if (cloud.history.length > 0) {
          setHistory(cloud.history.filter((h) => !isLegacyDemoTrackId(h.trackId)));
        }
        setCloudSynced(true);
      } catch (err) {
        console.error('Error hydrating Firestore library:', err);
      }
    });
    return unsub;
  }, []);

  const loadRecommendedStyles = useCallback(() => {
    setLoadingRecommendedStyles(true);
    fetchRecommendedStyles()
      .then((styles) => {
        if (styles.length > 0) {
          setRecommendedStyles(styles);
          setSelectedHomeStyle((prev) =>
            prev && (prev === 'all' || styles.some((s) => s.id === prev))
              ? prev
              : styles[0].id,
          );
        }
      })
      .catch(() => {
        // Ignore network error; Home shows clean retry option
      })
      .finally(() => {
        setLoadingRecommendedStyles(false);
      });
  }, []);

  useEffect(() => {
    loadRecommendedStyles();
  }, [loadRecommendedStyles]);

  useEffect(() => {
    if (!styleMenuOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStyleMenuOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [styleMenuOpen]);

  const activeNewReleaseArtists = useMemo<ArtistReleaseHint[]>(() => {
    const knownTracksList = Object.values(tracksById);
    const buildHint = (name: string): ArtistReleaseHint => {
      const meta = followedArtistMeta[name];
      const dyn =
        (meta?.artistId ? dynamicArtists[meta.artistId] : undefined) ?? dynamicArtists[name];
      const info = artistInfoByName[name];
      const matchingTracks = knownTracksList.filter(
        (t) =>
          t.artist.toLowerCase() === name.toLowerCase() &&
          t.source !== 'radio' &&
          t.source !== 'podcast',
      );
      const knownAlbums = Array.from(
        new Set([
          ...matchingTracks.map((t) => t.album).filter(Boolean),
          ...(meta?.knownAlbums ?? []),
          ...(dyn?.albums?.map((a) => a.name) ?? []),
        ]),
      ).slice(0, 12);
      const knownTracks = Array.from(
        new Set([
          ...matchingTracks.map((t) => t.title).filter(Boolean),
          ...(meta?.knownTracks ?? []),
          ...(dyn?.tracks?.map((t) => t.title) ?? []),
        ]),
      ).slice(0, 12);
      const genres = Array.from(
        new Set([
          ...(meta?.genres ?? []),
          ...(dyn?.genres ?? []),
          ...(info?.genres ?? []),
          ...matchingTracks
            .map((t) => t.genre)
            .filter((g) => g && g !== 'Spotify' && g !== 'Importada'),
        ]),
      ).slice(0, 5);

      return {
        name,
        artistId: meta?.artistId || dyn?.id,
        genres: genres.length > 0 ? genres : undefined,
        knownAlbums: knownAlbums.length > 0 ? knownAlbums : undefined,
        knownTracks: knownTracks.length > 0 ? knownTracks : undefined,
      };
    };

    if (followedArtistsList.length > 0) {
      return followedArtistsList.slice(0, 8).map(buildHint);
    }

    // Fallback to artists from favorites/playlists if user hasn't followed artists yet
    const extraArtists: string[] = [];
    const seen = new Set<string>();
    for (const id of favoriteIds) {
      const t = tracksById[id];
      if (t && t.source !== 'radio' && t.source !== 'podcast' && !seen.has(t.artist)) {
        seen.add(t.artist);
        extraArtists.push(t.artist);
      }
    }
    if (extraArtists.length > 0) return extraArtists.slice(0, 6).map(buildHint);
    for (const t of knownTracksList) {
      if (t.source !== 'radio' && t.source !== 'podcast' && !seen.has(t.artist)) {
        seen.add(t.artist);
        extraArtists.push(t.artist);
        if (extraArtists.length >= 6) break;
      }
    }
    return extraArtists.map(buildHint);
  }, [followedArtistsList, followedArtistMeta, dynamicArtists, artistInfoByName, favoriteIds, tracksById]);

  const activeNewReleaseStyles = useMemo(() => {
    const styles = new Set<string>();
    for (const artistHint of activeNewReleaseArtists) {
      for (const g of artistHint.genres ?? []) styles.add(g);
    }
    for (const id of favoriteIds) {
      const t = tracksById[id];
      if (t?.genre && t.source !== 'radio' && t.source !== 'podcast') styles.add(t.genre);
    }
    if (selectedHomeStyle && selectedHomeStyle !== 'all') {
      const matchedStyle = recommendedStyles.find((s) => s.id === selectedHomeStyle);
      if (matchedStyle) styles.add(matchedStyle.label);
    }
    return Array.from(styles).slice(0, 5);
  }, [activeNewReleaseArtists, favoriteIds, tracksById, selectedHomeStyle, recommendedStyles]);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingNewReleases(true);
    fetchNewReleases(activeNewReleaseArtists, activeNewReleaseStyles, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setNewReleases(items);
        }
      })
      .catch(() => {
        // Ignore abort/network errors cleanly
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingNewReleases(false);
      });
    return () => controller.abort();
  }, [activeNewReleaseArtists, activeNewReleaseStyles]);

  const currentTrack = currentTrackId ? tracksById[currentTrackId] ?? null : null;
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const followedArtistsSet = useMemo(() => new Set(followedArtistsList), [followedArtistsList]);

  const fetchedArtistInfoRef = useRef<Set<string>>(new Set());
  const fetchedLyricsIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const artistName = currentTrack?.artist?.trim();
    if (!artistName || currentTrack?.source === 'radio' || currentTrack?.source === 'podcast') {
      return;
    }
    if (fetchedArtistInfoRef.current.has(artistName)) {
      return;
    }
    fetchedArtistInfoRef.current.add(artistName);
    fetchArtistInfo(artistName)
      .then((info: ArtistBioMetadata | null) => {
        if (!info) return;
        setArtistInfoByName((prev) => ({
          ...prev,
          [artistName]: info,
        }));
      })
      .catch(() => {
        fetchedArtistInfoRef.current.delete(artistName);
      });
  }, [currentTrack?.artist, currentTrack?.source]);

  const fetchedLyricsDurationRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!currentTrack || currentTrack.source === 'radio' || currentTrack.source === 'podcast') {
      return;
    }
    const trackId = currentTrack.id;
    if (currentTrack.lyrics && currentTrack.lyrics.length > 0) return;
    const effectiveDurSec =
      !currentTrack.isLive && durationSec > 35
        ? Math.round(durationSec)
        : currentTrack.durationMs > 35000
          ? Math.round(currentTrack.durationMs / 1000)
          : 0;
    const prevDur = fetchedLyricsDurationRef.current.get(trackId);
    const alreadyFetched = fetchedLyricsIdsRef.current.has(trackId);
    const durShiftedSignificantly =
      alreadyFetched &&
      effectiveDurSec > 35 &&
      typeof prevDur === 'number' &&
      prevDur > 35 &&
      Math.abs(effectiveDurSec - prevDur) >= 4;
    if (alreadyFetched && !durShiftedSignificantly) return;

    fetchedLyricsIdsRef.current.add(trackId);
    fetchedLyricsDurationRef.current.set(trackId, effectiveDurSec);
    if (!alreadyFetched) {
      setLyricsByTrackId((prev) => ({
        ...prev,
        [trackId]: { loading: true, synced: false, lines: [], plainLines: [] },
      }));
    }

    fetchLyrics(
      currentTrack.title,
      currentTrack.artist,
      currentTrack.album,
      effectiveDurSec > 35 ? effectiveDurSec : undefined,
    )
      .then((data) => {
        setLyricsByTrackId((prev) => ({
          ...prev,
          [trackId]: {
            loading: false,
            synced: Boolean(data.synced),
            lines: data.lines,
            plainLines: data.plainLines,
          },
        }));
      })
      .catch(() => {
        if (!alreadyFetched) {
          setLyricsByTrackId((prev) => ({
            ...prev,
            [trackId]: { loading: false, synced: false, lines: [], plainLines: [] },
          }));
        }
      });
  }, [currentTrack?.id, durationSec]);

  const handleAdjustLyricsOffset = useCallback(
    (deltaSec: number) => {
      if (!currentTrack) return;
      const trackId = currentTrack.id;
      setLyricsOffsetByTrackId((prev) => {
        const nextVal = Math.max(
          -15,
          Math.min(15, Math.round(((prev[trackId] ?? 0) + deltaSec) * 10) / 10),
        );
        return { ...prev, [trackId]: nextVal };
      });
    },
    [currentTrack],
  );

  const favoriteTracks = useMemo(
    () => favoriteIds.map((id) => tracksById[id]).filter((t): t is Track => Boolean(t)),
    [favoriteIds, tracksById],
  );

  const playbackRef = useRef({
    currentTrackId,
    playbackContext,
    queue,
    shuffle,
    repeatMode,
    fbUser,
  });
  playbackRef.current = {
    currentTrackId,
    playbackContext,
    queue,
    shuffle,
    repeatMode,
    fbUser,
  };

  const shuffleNextIdRef = useRef<string | null>(null);

  const recordRecentContext = useCallback((ctx: Omit<RecentHomeContext, 'playedAtMs'>) => {
    if (!ctx.id || !ctx.name) return;
    setRecentContexts((prev) => {
      const next: RecentHomeContext[] = [
        { ...ctx, playedAtMs: Date.now() },
        ...prev.filter((item) => !(item.kind === ctx.kind && item.id === ctx.id)),
      ];
      return next.slice(0, 12);
    });
  }, []);

  const playTrackNow = useCallback((track: Track, contextList?: Track[]) => {
    if (autoSkipTimerRef.current !== null) {
      window.clearTimeout(autoSkipTimerRef.current);
      autoSkipTimerRef.current = null;
    }
    if (isAutoSkippingRef.current) {
      isAutoSkippingRef.current = false;
    } else {
      consecutiveErrorsRef.current = 0;
    }
    shuffleNextIdRef.current = null;
    setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
    if (contextList && contextList.length > 0) {
      setPlaybackContext(contextList);
    }
    setCurrentTrackId(track.id);
    setIsPlaying(true);
    setPositionSec(0);
    setDurationSec(track.isLive ? 0 : Math.max(10, Math.round(track.durationMs / 1000)));
    void audioEngine.playTrack(track);

    const entry: HistoryItem = {
      id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      coverUrl: track.coverUrl,
      playedAtMs: Date.now(),
    };
    setHistory((prev) => [entry, ...prev].slice(0, 40));
    if (playbackRef.current.fbUser) {
      void recordHistoryToFirestore(playbackRef.current.fbUser.uid, entry);
    }
  }, []);

  const handleNextTrack = useCallback(() => {
    const state = playbackRef.current;
    if (state.repeatMode === 'one' && state.currentTrackId) {
      const curr = tracksById[state.currentTrackId];
      if (curr) {
        playTrackNow(curr, state.playbackContext);
        return;
      }
    }

    if (state.queue.length > 0) {
      const [nextFromQueue, ...restQueue] = state.queue;
      setQueue(restQueue);
      playTrackNow(nextFromQueue, state.playbackContext);
      return;
    }

    const list = state.playbackContext;
    if (list.length === 0) return;

    if (state.shuffle) {
      const candidates = list.filter((t) => t.id !== state.currentTrackId);
      const pool = candidates.length > 0 ? candidates : list;
      const plannedId = shuffleNextIdRef.current;
      shuffleNextIdRef.current = null;
      const planned = plannedId ? pool.find((t) => t.id === plannedId) : undefined;
      const pick = planned || pool[Math.floor(Math.random() * pool.length)];
      if (pick) playTrackNow(pick, list);
      return;
    }

    const idx = list.findIndex((t) => t.id === state.currentTrackId);
    const nextIdx = idx + 1;
    if (nextIdx < list.length) {
      playTrackNow(list[nextIdx], list);
    } else if (state.repeatMode === 'all') {
      playTrackNow(list[0], list);
    } else {
      setIsPlaying(false);
    }
  }, [playTrackNow, tracksById]);

  const handlePrevTrack = useCallback(() => {
    if (!currentTrack?.isLive && positionSec > 4) {
      audioEngine.seek(0);
      setPositionSec(0);
      return;
    }
    const list = playbackContext;
    if (list.length === 0) return;
    const idx = list.findIndex((t) => t.id === currentTrackId);
    const prevIdx = idx > 0 ? idx - 1 : list.length - 1;
    playTrackNow(list[prevIdx], list);
  }, [currentTrack?.isLive, positionSec, playbackContext, currentTrackId, playTrackNow]);

  useEffect(() => {
    audioEngine.setCallbacks(
      (pos, dur) => {
        setPositionSec(pos);
        setDurationSec(dur);
        if (pos >= 1.5) {
          consecutiveErrorsRef.current = 0;
          const activeId = playbackRef.current.currentTrackId;
          if (activeId) {
            setTrackErrors((prev) => {
              if (!prev[activeId]) return prev;
              const next = { ...prev };
              delete next[activeId];
              return next;
            });
          }
        }
      },
      () => {
        handleNextTrack();
      },
      (msg, info) => {
        const state = playbackRef.current;
        const failedId = info?.track?.id ?? state.currentTrackId;
        const failedTrack =
          info?.track ??
          (failedId
            ? tracksById[failedId] ?? state.playbackContext.find((t) => t.id === failedId)
            : undefined);

        if (failedTrack) {
          const platformLabel = isNativeApp()
            ? hasBackendServer()
              ? 'App nativa (con servidor)'
              : 'App nativa (sin servidor)'
            : 'Web';
          const errEntry: TrackPlaybackError = {
            trackId: failedTrack.id,
            title: failedTrack.title,
            artist: failedTrack.artist,
            album: failedTrack.album,
            durationMs: failedTrack.durationMs,
            trackSource: failedTrack.source,
            platform: platformLabel,
            code: info?.code || 'PLAYBACK_ERROR',
            message: msg,
            detail: info?.detail,
            sourcesChecked: info?.sourcesChecked,
            timestamp: Date.now(),
          };
          setTrackErrors((prev) => ({ ...prev, [failedTrack.id]: errEntry }));
        }

        // Auto-skip to the next track if available, with loop protection
        const remainingCount =
          state.queue.length + Math.max(0, state.playbackContext.length - 1);
        const curIdx = state.playbackContext.findIndex((t) => t.id === state.currentTrackId);
        const hasNextInList =
          state.queue.length > 0 ||
          (state.repeatMode !== 'one' &&
            ((curIdx >= 0 && curIdx + 1 < state.playbackContext.length) ||
              (state.repeatMode === 'all' && state.playbackContext.length > 1) ||
              (state.shuffle && state.playbackContext.length > 1)));
        const errCode = info?.code || 'PLAYBACK_ERROR';
        const isInfraErr = errCode === 'TIMEOUT' || errCode === 'NETWORK_ERROR' || errCode === 'NO_BACKEND';
        const maxSkips = isInfraErr
          ? Math.min(Math.max(remainingCount, 1), 3)
          : Math.min(Math.max(remainingCount, 1), 5);

        if (hasNextInList && consecutiveErrorsRef.current < maxSkips) {
          consecutiveErrorsRef.current += 1;
          showToast(
            failedTrack
              ? `Error en «${failedTrack.title}» — pasando a la siguiente`
              : 'Error al reproducir — pasando a la siguiente',
          );
          if (autoSkipTimerRef.current !== null) window.clearTimeout(autoSkipTimerRef.current);
          autoSkipTimerRef.current = window.setTimeout(() => {
            autoSkipTimerRef.current = null;
            isAutoSkippingRef.current = true;
            handleNextTrack();
          }, 420);
          return;
        }

        consecutiveErrorsRef.current = 0;
        isAutoSkippingRef.current = false;
        setIsPlaying(false);
        showToast(msg);
      },
      (action) => {
        if (action === 'play') {
          if (!audioEngine.isNativePlaybackActive()) {
            const s = mediaControlsRef.current;
            if (s.currentTrack) {
              if (audioEngine.hasLoadedTrack(s.currentTrack.id)) {
                audioEngine.resume(s.currentTrack, s.positionSec);
              } else {
                void audioEngine.playTrack(s.currentTrack, s.positionSec);
              }
            }
          }
          setIsPlaying(true);
        } else if (action === 'pause') setIsPlaying(false);
        else if (action === 'next') handleNextTrack();
        else if (action === 'prev') handlePrevTrack();
      },
      (advancedTrackId) => {
        const state = playbackRef.current;
        const candidate =
          tracksById[advancedTrackId] ||
          state.queue.find((t) => t.id === advancedTrackId) ||
          state.playbackContext.find((t) => t.id === advancedTrackId);
        if (!candidate) return;
        setTracksById((prev) => (prev[candidate.id] ? prev : { ...prev, [candidate.id]: candidate }));
        if (state.queue[0]?.id === candidate.id) {
          setQueue((prev) => prev.slice(1));
        }
        setCurrentTrackId(candidate.id);
        setIsPlaying(true);
        setPositionSec(0);
        setDurationSec(
          candidate.isLive ? 0 : Math.max(10, Math.round(candidate.durationMs / 1000)),
        );
        audioEngine.syncCurrentTrackMetadata(candidate);
        const entry: HistoryItem = {
          id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          trackId: candidate.id,
          title: candidate.title,
          artist: candidate.artist,
          coverUrl: candidate.coverUrl,
          playedAtMs: Date.now(),
        };
        setHistory((prev) => [entry, ...prev].slice(0, 40));
        if (state.fbUser) {
          void recordHistoryToFirestore(state.fbUser.uid, entry);
        }
      },
    );
  }, [handleNextTrack, handlePrevTrack, showToast, tracksById]);

  const handleTogglePlay = useCallback(() => {
    if (!currentTrack) return;
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      if (audioEngine.hasLoadedTrack(currentTrack.id)) {
        audioEngine.resume(currentTrack, positionSec);
      } else {
        void audioEngine.playTrack(currentTrack, positionSec);
      }
      setIsPlaying(true);
    }
  }, [currentTrack, isPlaying, positionSec]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === 'Escape' && fullscreenOpen) {
        setFullscreenOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, fullscreenOpen]);

  const mediaControlsRef = useRef({
    currentTrack,
    isPlaying,
    positionSec,
    durationSec,
    playTrackNow,
    handleTogglePlay,
    handleNextTrack,
    handlePrevTrack,
  });
  mediaControlsRef.current = {
    currentTrack,
    isPlaying,
    positionSec,
    durationSec,
    playTrackNow,
    handleTogglePlay,
    handleNextTrack,
    handlePrevTrack,
  };

  // Lock-screen & background OS Media Session controls + metadata (web/PWA only; native APK uses SonoraMediaService)
  useEffect(() => {
    if (isNativeApp()) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!currentTrack) {
      ms.metadata = null;
      ms.playbackState = 'none';
      return;
    }

    const resolveArtworkUrl = (raw?: string) => {
      try {
        return new URL(raw || '/pwa-512x512.png', window.location.origin).href;
      } catch {
        return `${window.location.origin}/pwa-512x512.png`;
      }
    };

    const artUrl = resolveArtworkUrl(currentTrack.coverUrl);
    const resolveArtworkType = (url: string) => {
      const clean = url.toLowerCase().split('?')[0];
      if (clean.endsWith('.png')) return 'image/png';
      if (clean.endsWith('.webp')) return 'image/webp';
      return 'image/jpeg';
    };
    if (typeof MediaMetadata !== 'undefined') {
      ms.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || 'Sonora',
        artwork: [
          { src: artUrl, sizes: '512x512', type: resolveArtworkType(artUrl) },
          { src: `${window.location.origin}/pwa-192x192.png`, sizes: '192x192', type: 'image/png' },
        ],
      });
    }
    ms.playbackState = isPlaying ? 'playing' : 'paused';

    const safeSetAction = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported actions on specific browsers
      }
    };

    safeSetAction('play', () => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack) return;
      if (audioEngine.hasLoadedTrack(s.currentTrack.id)) {
        audioEngine.resume(s.currentTrack, s.positionSec);
      } else {
        void audioEngine.playTrack(s.currentTrack, s.positionSec);
      }
      setIsPlaying(true);
    });
    safeSetAction('pause', () => {
      audioEngine.pause();
      setIsPlaying(false);
    });
    safeSetAction('stop', () => {
      audioEngine.pause();
      setIsPlaying(false);
    });
    safeSetAction('previoustrack', () => {
      mediaControlsRef.current.handlePrevTrack();
    });
    safeSetAction('nexttrack', () => {
      mediaControlsRef.current.handleNextTrack();
    });
    safeSetAction('seekto', (details) => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack || s.currentTrack.isLive || details.seekTime === undefined) return;
      audioEngine.seek(details.seekTime);
      setPositionSec(details.seekTime);
    });
    safeSetAction('seekbackward', (details) => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack || s.currentTrack.isLive) return;
      const nextPos = Math.max(0, s.positionSec - (details.seekOffset || 10));
      audioEngine.seek(nextPos);
      setPositionSec(nextPos);
    });
    safeSetAction('seekforward', (details) => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack || s.currentTrack.isLive) return;
      const nextPos = Math.min(s.durationSec, s.positionSec + (details.seekOffset || 10));
      audioEngine.seek(nextPos);
      setPositionSec(nextPos);
    });
  }, [currentTrack, isPlaying]);

  useEffect(() => {
    if (isNativeApp()) return;
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }
    if (!currentTrack || currentTrack.isLive || !Number.isFinite(durationSec) || durationSec <= 0) {
      try {
        navigator.mediaSession.setPositionState();
      } catch {
        // Ignore
      }
      return;
    }
    try {
      const safeDur = Math.max(1, durationSec);
      const safePos = Number.isFinite(positionSec) ? Math.max(0, Math.min(safeDur, positionSec)) : 0;
      navigator.mediaSession.setPositionState({
        duration: safeDur,
        playbackRate: isPlaying ? 1 : 0,
        position: safePos,
      });
    } catch {
      // Ignore invalid position state on transitional frames
    }
  }, [currentTrack, isPlaying, durationSec, Math.floor(positionSec)]);

  const favoriteRadioSet = useMemo(
    () => new Set(favoriteRadios.map((s) => s.id)),
    [favoriteRadios],
  );

  const handleToggleFavoriteRadio = useCallback(
    (station: RadioStation) => {
      const exists = favoriteRadioSet.has(station.id);
      setFavoriteRadios((prev) =>
        exists
          ? prev.filter((s) => s.id !== station.id)
          : [station, ...prev.filter((s) => s.id !== station.id)],
      );
      showToast(
        exists
          ? `${station.name} quitada de emisoras favoritas`
          : `${station.name} guardada en emisoras favoritas`,
      );
      if (fbUser) {
        if (exists) void deleteFavoriteRadioFromFirestore(fbUser.uid, station.id);
        else void saveFavoriteRadioToFirestore(fbUser.uid, station);
      }
    },
    [favoriteRadioSet, fbUser, showToast],
  );

  const handleToggleFavorite = useCallback(
    (track: Track) => {
      if (track.source === 'radio') {
        const matched =
          favoriteRadios.find((s) => s.id === track.id) ||
          radioStations.find((s) => s.id === track.id);
        if (matched) {
          handleToggleFavoriteRadio(matched);
          return;
        }
        let rawStream = track.previewUrl || '';
        try {
          if (rawStream.includes('/api/radio/stream?url=')) {
            const u = new URL(rawStream, window.location.origin);
            rawStream = u.searchParams.get('url') || rawStream;
          }
        } catch {
          // Keep raw previewUrl
        }
        handleToggleFavoriteRadio({
          id: track.id,
          name: track.title,
          streamUrl: rawStream,
          coverUrl: track.coverUrl,
          country: track.artist.split(' · ')[0] || 'España',
          countryCode: 'ES',
          tags: [track.genre || 'Radio'],
          bitrate: 128,
          codec: 'MP3',
          dialLabel: track.subtitle?.split(' · ').slice(0, 3).join(' · '),
        });
        return;
      }

      setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
      const nextLiked = !favoriteSet.has(track.id);
      setFavoriteIds((prev) =>
        nextLiked
          ? [track.id, ...prev.filter((id) => id !== track.id)]
          : prev.filter((id) => id !== track.id),
      );
      showToast(
        nextLiked
          ? `Añadida a Canciones que te gustan`
          : `Quitada de Canciones que te gustan`,
      );
      if (nextLiked) {
        audioEngine.prewarmTracks([track], { front: true, limit: 1, warmStreamsCount: 1 });
      }
      if (fbUser) void saveTrackToFirestore(fbUser.uid, track, nextLiked);
    },
    [favoriteSet, favoriteRadios, radioStations, handleToggleFavoriteRadio, fbUser, showToast],
  );

  const handleToggleFollowArtist = useCallback(
    (artistName: string, artistIdOverride?: string) => {
      const exists = followedArtistsSet.has(artistName);
      setFollowedArtistsList((prev) =>
        exists ? prev.filter((a) => a !== artistName) : [artistName, ...prev],
      );
      if (!exists) {
        const dyn =
          (artistIdOverride ? dynamicArtists[artistIdOverride] : undefined) ??
          dynamicArtists[artistName];
        const info = artistInfoByName[artistName];
        const matchingTracks = Object.values(tracksById).filter(
          (t) =>
            t.artist.toLowerCase() === artistName.toLowerCase() &&
            t.source !== 'radio' &&
            t.source !== 'podcast',
        );
        const resolvedId = artistIdOverride || dyn?.id;
        const resolvedCover = dyn?.coverUrl || info?.coverUrl || matchingTracks[0]?.coverUrl;
        const genres = Array.from(
          new Set([
            ...(dyn?.genres ?? []),
            ...(info?.genres ?? []),
            ...matchingTracks
              .map((t) => t.genre)
              .filter((g) => g && g !== 'Spotify' && g !== 'Importada'),
          ]),
        ).slice(0, 5);
        const knownAlbums = Array.from(
          new Set([
            ...(dyn?.albums?.map((a) => a.name) ?? []),
            ...matchingTracks.map((t) => t.album).filter(Boolean),
          ]),
        ).slice(0, 12);
        const knownTracks = Array.from(
          new Set([
            ...(dyn?.tracks?.map((t) => t.title) ?? []),
            ...matchingTracks.map((t) => t.title).filter(Boolean),
          ]),
        ).slice(0, 12);

        setFollowedArtistMeta((prev) => ({
          ...prev,
          [artistName]: {
            artistId: resolvedId || prev[artistName]?.artistId,
            coverUrl: resolvedCover || prev[artistName]?.coverUrl,
            genres: genres.length > 0 ? genres : prev[artistName]?.genres,
            knownAlbums: knownAlbums.length > 0 ? knownAlbums : prev[artistName]?.knownAlbums,
            knownTracks: knownTracks.length > 0 ? knownTracks : prev[artistName]?.knownTracks,
          },
        }));
      }
      showToast(exists ? `Dejaste de seguir a ${artistName}` : `Siguiendo a ${artistName}`);
    },
    [followedArtistsSet, dynamicArtists, artistInfoByName, tracksById, showToast],
  );

  const handleAddToQueue = useCallback(
    (track: Track) => {
      setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
      setQueue((prev) => [...prev, track]);
      showToast(`Añadida a la cola`);
    },
    [showToast],
  );

  const handleMoveQueueItem = useCallback((fromIdx: number, toIdx: number) => {
    setQueue((prev) => {
      if (toIdx < 0 || toIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, item);
      return copy;
    });
  }, []);

  const handleAddToPlaylist = useCallback(
    (playlistId: string, track: Track) => {
      setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
      let updatedPl: Playlist | null = null;
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId) return pl;
          if (pl.trackIds.includes(track.id)) return pl;
          updatedPl = { ...pl, trackIds: [...pl.trackIds, track.id] };
          return updatedPl;
        }),
      );
      showToast(`Añadida a la playlist`);
      audioEngine.prewarmTracks([track], { front: true, limit: 1, warmStreamsCount: 1 });
      if (fbUser) {
        void saveTrackToFirestore(fbUser.uid, track, favoriteSet.has(track.id));
        if (updatedPl) void savePlaylistToFirestore(fbUser.uid, updatedPl);
      }
    },
    [fbUser, favoriteSet, showToast],
  );

  const handleRemoveFromPlaylist = useCallback(
    (playlistId: string, trackId: string) => {
      let updatedPl: Playlist | null = null;
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId) return pl;
          updatedPl = { ...pl, trackIds: pl.trackIds.filter((id) => id !== trackId) };
          return updatedPl;
        }),
      );
      if (fbUser && updatedPl) void savePlaylistToFirestore(fbUser.uid, updatedPl);
    },
    [fbUser],
  );

  const handleSavePlaylistModal = useCallback(
    (name: string, description: string) => {
      if (!playlistModal) return;
      if (playlistModal.mode === 'create') {
        const newPl: Playlist = {
          id: `pl_${Date.now()}`,
          name,
          description: description || 'Playlist personalizada creada en Sonora.',
          coverUrl: GENRE_CARDS[playlists.length % GENRE_CARDS.length]?.cover || '',
          source: 'local',
          trackIds: [],
          createdAtMs: Date.now(),
        };
        setPlaylists((prev) => [newPl, ...prev]);
        navigateTo({ type: 'playlist', playlistId: newPl.id });
        showToast(`Playlist "${name}" creada`);
        if (fbUser) void savePlaylistToFirestore(fbUser.uid, newPl);
      } else {
        const updated: Playlist = {
          ...playlistModal.playlist,
          name,
          description,
        };
        setPlaylists((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        showToast(`Playlist "${name}" actualizada`);
        if (fbUser) void savePlaylistToFirestore(fbUser.uid, updated);
      }
      setPlaylistModal(null);
    },
    [playlistModal, playlists.length, navigateTo, showToast, fbUser],
  );

  const handleDeletePlaylist = useCallback(
    (playlistId: string) => {
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      navigateTo({ type: 'home' });
      showToast('Playlist eliminada');
      if (fbUser) void deletePlaylistFromFirestore(fbUser.uid, playlistId);
    },
    [navigateTo, showToast, fbUser],
  );

  const handleToggleFollowPlaylist = useCallback(
    (pl: Playlist) => {
      const exists = playlists.some((p) => p.id === pl.id);
      if (exists) {
        setPlaylists((prev) => prev.filter((p) => p.id !== pl.id));
        setRemotePlaylistsById((prev) => ({ ...prev, [pl.id]: pl }));
        showToast(`Dejaste de seguir "${pl.name}"`);
        if (fbUser) void deletePlaylistFromFirestore(fbUser.uid, pl.id);
      } else {
        const savedPl: Playlist = { ...pl, source: 'local' };
        setPlaylists((prev) => (prev.some((p) => p.id === savedPl.id) ? prev : [savedPl, ...prev]));
        showToast(`"${pl.name}" añadida a Tu biblioteca`);
        const plTracks = savedPl.trackIds
          .map((tid) => tracksById[tid])
          .filter((tr): tr is Track => Boolean(tr));
        if (plTracks.length > 0) {
          audioEngine.prewarmTracks(plTracks, { front: true, limit: 120, warmStreamsCount: 8 });
        }
        if (fbUser) {
          void savePlaylistToFirestore(fbUser.uid, savedPl);
          for (const tid of savedPl.trackIds.slice(0, 60)) {
            const tr = tracksById[tid];
            if (tr) void saveTrackToFirestore(fbUser.uid, tr, favoriteSet.has(tid));
          }
        }
      }
    },
    [playlists, showToast, fbUser, tracksById, favoriteSet],
  );

  const handleDownloadTrack = useCallback(
    async (track: Track) => {
      if (!track?.title || track.source === 'radio' || track.source === 'podcast') return;
      const durationSec = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
      showToast(`Buscando audio completo de máxima calidad para «${track.title}»...`);
      try {
        if (hasBackendServer()) {
          const url = getDownloadTrackUrl({
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec,
          });
          const resp = await fetch(url);
          if (!resp.ok) {
            let errMsg =
              'No se encontró una versión completa descargable (vistas previas de 30s desactivadas).';
            try {
              const errJson = (await resp.json()) as { error?: string };
              if (errJson.error) errMsg = errJson.error;
            } catch {
              // Use default message
            }
            showToast(errMsg);
            return;
          }
          const sourceLabel = resp.headers.get('X-Sonora-Source') || 'fuente abierta';
          const formatLabel = (resp.headers.get('X-Sonora-Format') || 'mp3').toUpperCase();
          const disp = resp.headers.get('Content-Disposition') || '';
          const fnMatch = disp.match(/filename="([^"]+)"/i);
          const safeName =
            fnMatch?.[1] ||
            `${track.artist ? `${track.artist} - ` : ''}${track.title}`.replace(
              /[<>:"/\\|?*]/g,
              '_',
            ) + `.${formatLabel.toLowerCase()}`;

          const blob = await resp.blob();
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = safeName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
          showToast(`Descarga lista (${formatLabel} · ${sourceLabel})`);
          return;
        }

        const best = await resolveBestDownloadableAudio(track.title, track.artist, durationSec, track.album);
        if (!best?.url) {
          showToast(
            'No se encontró una versión completa descargable (vistas previas de 30s desactivadas).',
          );
          return;
        }
        const safeExt = best.ext || 'mp3';
        const safeName =
          `${track.artist ? `${track.artist} - ` : ''}${track.title}`.replace(
            /[<>:"/\\|?*]/g,
            '_',
          ) + `.${safeExt}`;
        const a = document.createElement('a');
        a.href = best.url;
        a.download = safeName;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast(
          `Descargando audio completo (${(best.format || 'MP3').toUpperCase()} · ${best.source || 'abierta'})`,
        );
      } catch {
        showToast('No se pudo descargar el archivo de audio.');
      }
    },
    [showToast],
  );

  const handleSelectTrackVersion = useCallback(
    (track: Track, chosen: TrackCandidateVersion, backups: string[]) => {
      audioEngine.overrideResolvedTrack(track, chosen.videoId, backups);
      setTrackErrors((prev) => {
        if (!prev[track.id]) return prev;
        const next = { ...prev };
        delete next[track.id];
        return next;
      });
      setVersionPickerTrack(null);
      showToast(`Versión guardada: ${chosen.title}`);
      const ctx = playbackContext.some((t) => t.id === track.id)
        ? playbackContext
        : [track];
      playTrackNow(track, ctx);
    },
    [playbackContext, playTrackNow, showToast],
  );

  const handleAutoResearchTrack = useCallback(
    async (track: Track) => {
      showToast(`Volviendo a buscar «${track.title}»...`);
      const res = await audioEngine.researchTracks([track]);
      if (res.updated > 0) {
        setTrackErrors((prev) => {
          if (!prev[track.id]) return prev;
          const next = { ...prev };
          delete next[track.id];
          return next;
        });
        setVersionPickerTrack(null);
        showToast(`Enlace actualizado para «${track.title}»`);
        const ctx = playbackContext.some((t) => t.id === track.id)
          ? playbackContext
          : [track];
        playTrackNow(track, ctx);
      } else {
        showToast(`No se encontró una nueva versión para «${track.title}»`);
      }
    },
    [playbackContext, playTrackNow, showToast],
  );

  const handleImportComplete = useCallback(
    async ({
      playlists: importedPlaylists,
      likedTracks,
      allTracks,
      followedArtists: importedArtists = [],
    }: {
      playlists: Playlist[];
      likedTracks: Track[];
      allTracks: Track[];
      followedArtists?: string[];
    }) => {
      setTracksById((prev) => {
        const next = { ...prev };
        for (const t of allTracks) next[t.id] = t;
        for (const t of likedTracks) next[t.id] = t;
        return next;
      });

      const normalizedPlaylists: Playlist[] = importedPlaylists.map((p) => ({
        ...p,
        source: 'local',
        spotifyOwner:
          p.spotifyOwner && p.spotifyOwner.toLowerCase() !== 'spotify' ? p.spotifyOwner : undefined,
      }));

      if (normalizedPlaylists.length > 0) {
        setPlaylists((prev) => {
          const map = new Map<string, Playlist>();
          for (const p of normalizedPlaylists) map.set(p.id, p);
          for (const p of prev) if (!map.has(p.id)) map.set(p.id, p);
          return Array.from(map.values());
        });
      }

      if (likedTracks.length > 0) {
        const likedIds = likedTracks.map((t) => t.id);
        setFavoriteIds((prev) => Array.from(new Set([...likedIds, ...prev])));
      }

      const cleanImportedArtists = Array.from(
        new Set(importedArtists.map((a) => a.trim()).filter(Boolean)),
      );
      if (cleanImportedArtists.length > 0) {
        setFollowedArtistsList((prev) => {
          const seen = new Set(prev.map((a) => a.toLowerCase()));
          const added = cleanImportedArtists.filter((a) => {
            const k = a.toLowerCase();
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          return [...added, ...prev];
        });
      }

      if (fbUser) {
        const likedSet = new Set(likedTracks.map((t) => t.id));
        for (const pl of normalizedPlaylists) {
          await savePlaylistToFirestore(fbUser.uid, pl);
        }
        for (const t of allTracks.slice(0, 120)) {
          await saveTrackToFirestore(
            fbUser.uid,
            t,
            likedSet.has(t.id) || favoriteSet.has(t.id),
          );
        }
      }

      const summaryParts: string[] = [];
      if (normalizedPlaylists.length > 0) summaryParts.push(`${normalizedPlaylists.length} listas`);
      if (likedTracks.length > 0) summaryParts.push(`${likedTracks.length} favoritos`);
      if (cleanImportedArtists.length > 0) summaryParts.push(`${cleanImportedArtists.length} artistas`);
      // Pre-resolve imported songs calmly in background (round-robin across lists so every list starts faster)
      const trackLookup = new Map<string, Track>();
      for (const t of allTracks) trackLookup.set(t.id, t);
      for (const t of likedTracks) trackLookup.set(t.id, t);
      const listsToInterleave: Track[][] = [];
      if (likedTracks.length > 0) listsToInterleave.push(likedTracks);
      for (const pl of normalizedPlaylists) {
        const plTracks = pl.trackIds
          .map((id) => trackLookup.get(id))
          .filter((t): t is Track => Boolean(t));
        if (plTracks.length > 0) listsToInterleave.push(plTracks);
      }
      const seenPrewarm = new Set<string>();
      const toPrewarm: Track[] = [];
      const maxLen = listsToInterleave.reduce((m, arr) => Math.max(m, arr.length), 0);
      for (let i = 0; i < maxLen && toPrewarm.length < 450; i += 1) {
        for (const arr of listsToInterleave) {
          const t = arr[i];
          if (t && !seenPrewarm.has(t.id)) {
            seenPrewarm.add(t.id);
            toPrewarm.push(t);
          }
        }
      }
      for (const t of allTracks) {
        if (toPrewarm.length >= 450) break;
        if (!seenPrewarm.has(t.id)) {
          seenPrewarm.add(t.id);
          toPrewarm.push(t);
        }
      }
      if (toPrewarm.length > 0) {
        audioEngine.prewarmTracks(toPrewarm, { front: true, limit: 450, warmStreamsCount: 12 });
      }
      showToast(
        `Biblioteca actualizada: ${summaryParts.join(', ') || 'sin cambios'} añadidos.`,
      );
    },
    [fbUser, favoriteSet, showToast],
  );

  const handleGoogleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
      showToast('Sesión sincronizada en la nube');
    } catch (err) {
      console.error('Google Sign-In failed:', err);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOut(auth);
    showToast('Sesión en la nube cerrada');
  };

  // Derived data
  const allKnownTracks = useMemo(() => Object.values(tracksById), [tracksById]);

  const albumsMap = useMemo(() => {
    const map = new Map<
      string,
      { name: string; artist: string; coverUrl: string; year?: number; tracks: Track[] }
    >();
    for (const t of allKnownTracks) {
      const existing = map.get(t.album);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.year && t.year) existing.year = t.year;
      } else {
        map.set(t.album, {
          name: t.album,
          artist: t.artist,
          coverUrl: t.coverUrl,
          year: t.year,
          tracks: [t],
        });
      }
    }
    return map;
  }, [allKnownTracks]);

  const uniqueArtists = useMemo(() => {
    const map = new Map<string, { name: string; coverUrl: string; monthlyListeners: number }>();
    for (const t of allKnownTracks) {
      if (t.source !== 'radio' && t.source !== 'podcast' && !map.has(t.artist)) {
        map.set(t.artist, { name: t.artist, coverUrl: t.coverUrl, monthlyListeners: 450000 });
      }
    }
    return Array.from(map.values());
  }, [allKnownTracks]);

  const sidebarPlaylists = useMemo(() => {
    let list = playlists;
    const q = librarySearch.trim().toLowerCase();
    if (q) {
      list = list.filter((p) => p.name.toLowerCase().includes(q));
    }
    if (librarySort === 'alpha') {
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    }
    return list;
  }, [playlists, librarySearch, librarySort]);

  const sidebarArtists = useMemo(() => {
    let list = followedArtistsList;
    const q = librarySearch.trim().toLowerCase();
    if (q) {
      list = list.filter((name) => name.toLowerCase().includes(q));
    }
    if (librarySort === 'alpha') {
      return [...list].sort((a, b) => a.localeCompare(b, 'es'));
    }
    return list;
  }, [followedArtistsList, librarySearch, librarySort]);

  const selectedArtistsSet = useMemo(() => new Set(selectedArtists), [selectedArtists]);

  const handleToggleSelectArtist = useCallback((artistName: string) => {
    setSelectedArtists((prev) =>
      prev.includes(artistName)
        ? prev.filter((name) => name !== artistName)
        : [...prev, artistName],
    );
  }, []);

  const handleDeleteSelectedArtists = useCallback(() => {
    if (selectedArtists.length === 0) return;
    const toRemove = new Set(selectedArtists);
    setFollowedArtistsList((prev) => prev.filter((name) => !toRemove.has(name)));
    setFollowedArtistMeta((prev) => {
      const next = { ...prev };
      for (const name of toRemove) delete next[name];
      return next;
    });
    const count = toRemove.size;
    setSelectedArtists([]);
    setArtistSelectMode(false);
    showToast(
      count === 1
        ? 'Se eliminó 1 artista de tu biblioteca.'
        : `Se eliminaron ${count} artistas de tu biblioteca.`,
    );
  }, [selectedArtists, showToast]);

  const activeSearchTerm = (searchQuery.trim() || selectedGenre || '').trim();

  const handleDebouncedSearchChange = useCallback((val: string) => {
    setSearchQuery(val);
  }, []);

  const handleSearchFocusNavigate = useCallback(() => {
    if (currentView.type !== 'search') {
      navigateTo({ type: 'search' });
    }
  }, [currentView.type, navigateTo]);

  useEffect(() => {
    if (!activeSearchTerm) {
      setIsSearching(false);
      setRemoteSearch({ query: '', tracks: [], artists: [], albums: [], playlists: [] });
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearching(true);
      try {
        const data = await searchCatalog(activeSearchTerm, controller.signal);
        const fetchedTracks = data.tracks;
        const fetchedArtists = data.artists;
        const fetchedAlbums = data.albums;
        const fetchedPlaylists = data.playlists;

        if (fetchedTracks.length > 0) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of fetchedTracks) {
              if (!next[t.id]) next[t.id] = t;
            }
            return next;
          });
        }
        setRemoteSearch({
          query: activeSearchTerm,
          tracks: fetchedTracks,
          artists: fetchedArtists,
          albums: fetchedAlbums,
          playlists: fetchedPlaylists,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setRemoteSearch({
            query: activeSearchTerm,
            tracks: [],
            artists: [],
            albums: [],
            playlists: [],
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, 60);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeSearchTerm]);

  const searchTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const localMatches = allKnownTracks.filter((t) => {
      const matchesGenre = !selectedGenre || t.genre.toLowerCase() === selectedGenre.toLowerCase();
      if (!q) return matchesGenre;
      return (
        matchesGenre &&
        (t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q) ||
          t.genre.toLowerCase().includes(q))
      );
    });
    if (remoteSearch.query.toLowerCase() !== activeSearchTerm.toLowerCase()) {
      return localMatches;
    }
    const seen = new Set(localMatches.map((t) => t.id));
    const merged = [...localMatches];
    for (const rt of remoteSearch.tracks) {
      if (!seen.has(rt.id)) {
        seen.add(rt.id);
        merged.push(rt);
      }
    }
    return merged;
  }, [allKnownTracks, searchQuery, selectedGenre, remoteSearch, activeSearchTerm]);

  const searchArtists = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !selectedGenre) return [];
    const remote =
      remoteSearch.query.toLowerCase() === activeSearchTerm.toLowerCase()
        ? remoteSearch.artists
        : [];
    const remoteByName = new Map(remote.map((ra) => [ra.name.toLowerCase(), ra]));
    const local: Array<{
      id?: string;
      name: string;
      coverUrl: string;
      monthlyListeners: number;
      genre?: string;
    }> = q
      ? uniqueArtists
          .filter((a) => a.name.toLowerCase().includes(q))
          .map((a) => {
            const match = remoteByName.get(a.name.toLowerCase());
            return match
              ? { ...a, id: match.id, coverUrl: match.coverUrl || a.coverUrl, genre: match.genre }
              : a;
          })
      : [];
    const seen = new Set(remote.map((ra) => ra.name.toLowerCase()));
    const exactLocalFirst = local.filter(
      (la) => la.name.toLowerCase() === q && !seen.has(la.name.toLowerCase()),
    );
    const otherLocal = local.filter(
      (la) => la.name.toLowerCase() !== q && !seen.has(la.name.toLowerCase()),
    );
    return [...exactLocalFirst, ...remote, ...otherLocal];
  }, [uniqueArtists, searchQuery, selectedGenre, remoteSearch, activeSearchTerm]);

  const searchAlbums = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !selectedGenre) return [];
    const local = q
      ? Array.from(albumsMap.values()).filter(
          (al) => al.name.toLowerCase().includes(q) || al.artist.toLowerCase().includes(q),
        )
      : [];
    const remote =
      remoteSearch.query.toLowerCase() === activeSearchTerm.toLowerCase()
        ? remoteSearch.albums
        : [];
    const seen = new Set(local.map((al) => al.name.toLowerCase()));
    return [
      ...local,
      ...remote.filter((ra) => !seen.has(ra.name.toLowerCase())),
    ];
  }, [albumsMap, searchQuery, selectedGenre, remoteSearch, activeSearchTerm]);

  const searchPlaylists = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !selectedGenre) return [];
    const local = q ? playlists.filter((p) => p.name.toLowerCase().includes(q)) : [];
    return local;
  }, [playlists, searchQuery, selectedGenre]);

  const remoteSearchPlaylists = useMemo(() => {
    if (remoteSearch.query.toLowerCase() !== activeSearchTerm.toLowerCase()) return [];
    return remoteSearch.playlists;
  }, [remoteSearch, activeSearchTerm]);

  const activePlaylist =
    currentView.type === 'playlist'
      ? playlists.find((p) => p.id === currentView.playlistId) ??
        remotePlaylistsById[currentView.playlistId] ??
        null
      : null;

  const sortTrackList = useCallback(
    (tracks: Track[], sort: { field: TrackSortField; direction: TrackSortDirection }): Track[] => {
      if (sort.field === 'default' || tracks.length <= 1) return tracks;
      const factor = sort.direction === 'asc' ? 1 : -1;
      const copy = [...tracks];
      copy.sort((a, b) => {
        if (sort.field === 'title') {
          const cmp = a.title.localeCompare(b.title, 'es', { sensitivity: 'base', numeric: true });
          if (cmp !== 0) return cmp * factor;
          return a.artist.localeCompare(b.artist, 'es', { sensitivity: 'base', numeric: true }) * factor;
        }
        if (sort.field === 'artist') {
          const cmp = a.artist.localeCompare(b.artist, 'es', { sensitivity: 'base', numeric: true });
          if (cmp !== 0) return cmp * factor;
          const alb = (a.album || '').localeCompare(b.album || '', 'es', { sensitivity: 'base', numeric: true });
          if (alb !== 0) return alb * factor;
          return a.title.localeCompare(b.title, 'es', { sensitivity: 'base', numeric: true }) * factor;
        }
        const diff = (a.durationMs || 0) - (b.durationMs || 0);
        if (diff !== 0) return diff * factor;
        return a.title.localeCompare(b.title, 'es', { sensitivity: 'base', numeric: true });
      });
      return copy;
    },
    [],
  );

  const persistPlaylistSort = useCallback(
    (next: Record<string, { field: TrackSortField; direction: TrackSortDirection }>) => {
      try {
        window.localStorage.setItem('sonora_playlist_sort_v1', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
    },
    [],
  );

  const updateListSort = useCallback(
    (listKey: string, field: TrackSortField, direction?: TrackSortDirection) => {
      setPlaylistSortById((prev) => {
        const cur = prev[listKey] ?? { field: 'default', direction: 'asc' };
        const nextDir: TrackSortDirection =
          direction ?? (field === 'default' ? 'asc' : cur.field === field ? (cur.direction === 'asc' ? 'desc' : 'asc') : 'asc');
        const next = { ...prev };
        if (field === 'default') {
          delete next[listKey];
        } else {
          next[listKey] = { field, direction: nextDir };
        }
        persistPlaylistSort(next);
        return next;
      });
    },
    [persistPlaylistSort],
  );

  const activePlaylistSort = activePlaylist
    ? playlistSortById[activePlaylist.id] ?? { field: 'default' as TrackSortField, direction: 'asc' as TrackSortDirection }
    : { field: 'default' as TrackSortField, direction: 'asc' as TrackSortDirection };

  const favoritesSort =
    playlistSortById['__favorites__'] ?? { field: 'default' as TrackSortField, direction: 'asc' as TrackSortDirection };

  const sortedFavoriteTracks = useMemo(
    () => sortTrackList(favoriteTracks, favoritesSort),
    [favoriteTracks, favoritesSort, sortTrackList],
  );

  const activePlaylistTracks = useMemo(() => {
    if (!activePlaylist) return [];
    const tracks = activePlaylist.trackIds
      .map((id) => tracksById[id])
      .filter((t): t is Track => Boolean(t));
    const q = playlistFilterText.trim().toLowerCase();
    const filtered = !q
      ? tracks
      : tracks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.album.toLowerCase().includes(q),
        );
    return sortTrackList(filtered, activePlaylistSort);
  }, [activePlaylist, tracksById, playlistFilterText, activePlaylistSort, sortTrackList]);

  // Pre-resolve tracks in background when opening a playlist or favorites list
  useEffect(() => {
    if (currentView.type === 'playlist' && activePlaylistTracks.length > 0) {
      audioEngine.prewarmTracks(activePlaylistTracks, {
        front: true,
        limit: 80,
        warmStreamsCount: 12,
      });
    } else if (currentView.type === 'favorites' && favoriteTracks.length > 0) {
      audioEngine.prewarmTracks(favoriteTracks, {
        front: true,
        limit: 80,
        warmStreamsCount: 10,
      });
    }
  }, [currentView, activePlaylistTracks, favoriteTracks]);

  // Silently pre-resolve links across all loaded playlists and favorites after initial render/hydration
  useEffect(() => {
    if (playlists.length === 0 && favoriteTracks.length === 0) return;
    const timer = window.setTimeout(() => {
      const listsToInterleave: Track[][] = [];
      if (favoriteTracks.length > 0) listsToInterleave.push(favoriteTracks);
      for (const pl of playlists) {
        const plTracks = pl.trackIds
          .map((id) => tracksById[id])
          .filter((t): t is Track => Boolean(t));
        if (plTracks.length > 0) listsToInterleave.push(plTracks);
      }
      if (listsToInterleave.length === 0) return;
      const seen = new Set<string>();
      const ordered: Track[] = [];
      const maxLen = listsToInterleave.reduce((m, arr) => Math.max(m, arr.length), 0);
      for (let i = 0; i < maxLen && ordered.length < 450; i += 1) {
        for (const arr of listsToInterleave) {
          const t = arr[i];
          if (t && !seen.has(t.id)) {
            seen.add(t.id);
            ordered.push(t);
          }
        }
      }
      if (ordered.length > 0) {
        audioEngine.prewarmTracks(ordered, { limit: 450, warmStreamsCount: 10 });
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [playlists, favoriteTracks, tracksById]);

  const upcomingContext = useMemo(() => {
    const idx = playbackContext.findIndex((t) => t.id === currentTrackId);
    if (idx === -1) return playbackContext;
    return playbackContext.slice(idx + 1);
  }, [playbackContext, currentTrackId]);

  useEffect(() => {
    if (!isPlaying) return;
    if (repeatMode === 'one' && currentTrack) {
      audioEngine.prefetchTrack(currentTrack);
      return;
    }
    let nextTrack: Track | undefined = queue[0] ?? upcomingContext[0];
    if (!nextTrack && repeatMode === 'all' && playbackContext.length > 0) {
      nextTrack = playbackContext[0];
    }
    if (shuffle && playbackContext.length > 1 && queue.length === 0) {
      const pool = playbackContext.filter((t) => t.id !== currentTrackId);
      if (pool.length > 0) {
        const existing = shuffleNextIdRef.current
          ? pool.find((t) => t.id === shuffleNextIdRef.current)
          : undefined;
        const chosen = existing || pool[Math.floor(Math.random() * pool.length)];
        shuffleNextIdRef.current = chosen.id;
        nextTrack = chosen;
      } else {
        shuffleNextIdRef.current = null;
      }
    } else {
      shuffleNextIdRef.current = null;
    }
    audioEngine.prefetchTrack(nextTrack ?? null);
    const curIdx = playbackContext.findIndex((t) => t.id === currentTrackId);
    if (curIdx > 0) {
      audioEngine.warmTrack(playbackContext[curIdx - 1]);
    } else if (playbackContext.length > 1) {
      audioEngine.warmTrack(playbackContext[playbackContext.length - 1]);
    }
    const secondNext = queue[1] ?? upcomingContext[1] ?? null;
    if (secondNext && secondNext.id !== nextTrack?.id) {
      audioEngine.warmTrack(secondNext);
    }
  }, [isPlaying, queue, upcomingContext, playbackContext, repeatMode, shuffle, currentTrack, currentTrackId]);

  // Radio stations loader
  useEffect(() => {
    if (currentView.type !== 'radio' || radioCountry === 'FAV') {
      setLoadingRadio(false);
      return;
    }
    const controller = new AbortController();
    setLoadingRadio(true);
    const timer = window.setTimeout(async () => {
      try {
        if (hasBackendServer()) {
          const params = new URLSearchParams({ country: radioCountry });
          if (radioQuery.trim()) params.set('q', radioQuery.trim());
          if (radioTag !== 'all') params.set('tag', radioTag);
          const resp = await fetch(apiUrl(`/api/radio/stations?${params.toString()}`), {
            signal: controller.signal,
          });
          if (resp.ok) {
            const data = (await resp.json()) as { stations?: RadioStation[] };
            setRadioStations(data.stations ?? []);
            return;
          }
        }
        const stations = await searchRadioFallback(radioCountry, radioQuery, radioTag, controller.signal);
        setRadioStations(stations);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const stations = await searchRadioFallback(radioCountry, radioQuery, radioTag).catch(() => []);
          setRadioStations(stations);
        }
      } finally {
        if (!controller.signal.aborted) setLoadingRadio(false);
      }
    }, 220);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentView.type, radioQuery, radioTag, radioCountry]);

  const displayedRadioStations = useMemo(() => {
    if (radioCountry !== 'FAV') return radioStations;
    const q = radioQuery.trim().toLowerCase().replace(/(\d+),(\d+)/g, '$1.$2');
    return favoriteRadios.filter((st) => {
      if (radioTag !== 'all') {
        const tagMatch = st.tags.some((t) => t.toLowerCase().includes(radioTag.toLowerCase()));
        if (!tagMatch) return false;
      }
      if (!q) return true;
      const haystack = [
        st.name,
        st.country,
        st.dialLabel || '',
        ...(st.dials?.map((d) => `${d.freq} ${d.city}`) ?? []),
        ...st.tags,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [radioCountry, radioStations, favoriteRadios, radioQuery, radioTag]);

  // Podcasts catalog loader
  useEffect(() => {
    if (currentView.type !== 'podcasts') return;
    const controller = new AbortController();
    setLoadingPodcasts(true);
    const timer = window.setTimeout(async () => {
      try {
        if (hasBackendServer()) {
          const params = new URLSearchParams();
          if (podcastQuery.trim()) params.set('q', podcastQuery.trim());
          if (podcastGenre !== 'all') params.set('genre', podcastGenre);
          const resp = await fetch(apiUrl(`/api/podcasts/search?${params.toString()}`), {
            signal: controller.signal,
          });
          if (resp.ok) {
            const data = (await resp.json()) as { podcasts?: PodcastShow[] };
            setPodcasts(data.podcasts ?? []);
            return;
          }
        }
        const shows = await searchPodcastsFallback(podcastQuery, podcastGenre, controller.signal);
        setPodcasts(shows);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const shows = await searchPodcastsFallback(podcastQuery, podcastGenre).catch(() => []);
          setPodcasts(shows);
        }
      } finally {
        if (!controller.signal.aborted) setLoadingPodcasts(false);
      }
    }, 240);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentView.type, podcastQuery, podcastGenre]);

  const stationToTrack = useCallback(
    (s: RadioStation): Track => ({
      id: s.id,
      title: s.name,
      artist: s.dialLabel
        ? `${s.country || 'España'} · ${s.dialLabel.split(' · ')[0]}`
        : s.country || 'Radio en directo',
      album: 'Emisoras de radio',
      durationMs: 0,
      coverUrl: s.coverUrl,
      previewUrl: resolveRadioStreamUrl(s.streamUrl),
      genre: s.tags[0] || 'Radio',
      source: 'radio',
      isLive: true,
      subtitle: [s.dialLabel, s.country, ...s.tags, s.bitrate ? `${s.bitrate} kbps` : '']
        .filter(Boolean)
        .join(' · '),
      bpm: 100,
      keyIndex: 0,
    }),
    [],
  );

  const episodeToTrack = useCallback(
    (ep: PodcastEpisode): Track => ({
      id: ep.id,
      title: ep.title,
      artist: ep.author || ep.podcastTitle,
      album: ep.podcastTitle,
      albumId: ep.podcastId,
      durationMs: ep.durationMs || 1800000,
      coverUrl: ep.coverUrl,
      previewUrl: ep.audioUrl.startsWith('http://')
        ? resolveRadioStreamUrl(ep.audioUrl)
        : ep.audioUrl,
      genre: ep.genre || 'Podcast',
      source: 'podcast',
      subtitle: ep.description || ep.podcastTitle,
      bpm: 95,
      keyIndex: 0,
    }),
    [],
  );

  const openPodcast = useCallback(
    async (podcastId: string, title?: string, author?: string, coverUrl?: string) => {
      if (!podcastId) return;
      setMobileLibraryOpen(false);
      navigateTo({ type: 'podcast', podcastId, title, author, coverUrl });
      if (podcastDetails[podcastId]) return;
      setLoadingPodcastDetail(true);
      try {
        const data = await fetchPodcastDetail(podcastId);
        if (data.podcast) {
          const eps = data.episodes ?? [];
          setPodcastDetails((prev) => ({
            ...prev,
            [podcastId]: { podcast: data.podcast!, episodes: eps },
          }));
          if (eps.length > 0) {
            setTracksById((prev) => {
              const next = { ...prev };
              for (const ep of eps) next[ep.id] = episodeToTrack(ep);
              return next;
            });
          }
        }
      } catch {
        // Keep loading fallback clean
      } finally {
        setLoadingPodcastDetail(false);
      }
    },
    [episodeToTrack, navigateTo, podcastDetails],
  );

  const handleVolumeChange = (vol: number) => {
    setVolume(vol);
    setMuted(vol === 0);
    audioEngine.setMuted(vol === 0);
    audioEngine.setVolume(vol);
    if (fbUser) void updateUserPreferences(fbUser.uid, { volume: vol });
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    audioEngine.setMuted(nextMuted);
  };

  const handleToggleShuffle = () => {
    const next = !shuffle;
    setShuffle(next);
    if (fbUser) void updateUserPreferences(fbUser.uid, { shuffle: next });
  };

  const handleCycleRepeat = () => {
    const next: RepeatMode =
      repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
    setRepeatMode(next);
    if (fbUser) void updateUserPreferences(fbUser.uid, { repeatMode: next });
  };

  const handleSelectEqPreset = (preset: EqualizerPreset) => {
    setEqPreset(preset);
    const bands = EQ_PRESETS[preset].bands;
    setEqBands(bands);
    audioEngine.setEqBands(bands);
  };

  const handleUpdateEqBand = (band: keyof EqBands, value: number) => {
    const next = { ...eqBands, [band]: value };
    setEqPreset('custom');
    setEqBands(next);
    audioEngine.setEqBands(next);
  };

  const handleChangeQuality = (q: AudioQuality) => {
    setAudioQuality(q);
    showToast(
      `Calidad de audio: ${q === 'lossless' ? 'Estudio' : q === 'high' ? 'Alta' : 'Normal'}`,
    );
  };

  const openArtist = async (artistName: string, artistId?: string) => {
    setMobileLibraryOpen(false);
    setDiscographyFilter('all');
    setShowAllArtistTracks(false);
    const knownMeta = followedArtistMeta[artistName];
    const resolvedInputId = artistId || knownMeta?.artistId;
    const cacheKey = resolvedInputId || artistName;
    navigateTo({ type: 'artist', artistName, artistId: resolvedInputId });
    if (!dynamicArtists[cacheKey]) {
      setLoadingEntity(true);
      try {
        const data = await fetchArtistCatalog(artistName, resolvedInputId);
        if (data.tracks?.length) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of data.tracks) next[t.id] = t;
            return next;
          });
        }
        if (data.artist) {
          const resolvedArtist = data.artist;
          const resolvedId = resolvedArtist.id || resolvedInputId;
          const payload = {
            id: resolvedId,
            name: resolvedArtist.name,
            coverUrl: resolvedArtist.coverUrl,
            monthlyListeners: resolvedArtist.monthlyListeners,
            bio: resolvedArtist.bio,
            description: resolvedArtist.description,
            genres: resolvedArtist.genres,
            wikiUrl: resolvedArtist.wikiUrl,
            tracks: data.tracks ?? [],
            albums: data.albums ?? [],
          };
          setDynamicArtists((prev) => ({
            ...prev,
            [cacheKey]: payload,
            ...(resolvedId ? { [resolvedId]: payload } : {}),
            ...(!resolvedInputId && resolvedArtist.name ? { [resolvedArtist.name]: payload } : {}),
          }));
          setArtistInfoByName((prev) => ({
            ...prev,
            [resolvedArtist.name]: {
              name: resolvedArtist.name,
              coverUrl: resolvedArtist.coverUrl,
              monthlyListeners: resolvedArtist.monthlyListeners,
              bio: resolvedArtist.bio,
              description: resolvedArtist.description,
              genres: resolvedArtist.genres,
              wikiUrl: resolvedArtist.wikiUrl,
            },
            [artistName]: {
              name: resolvedArtist.name,
              coverUrl: resolvedArtist.coverUrl,
              monthlyListeners: resolvedArtist.monthlyListeners,
              bio: resolvedArtist.bio,
              description: resolvedArtist.description,
              genres: resolvedArtist.genres,
              wikiUrl: resolvedArtist.wikiUrl,
            },
          }));
          if (followedArtistsSet.has(resolvedArtist.name) || followedArtistsSet.has(artistName)) {
            const keyName = followedArtistsSet.has(artistName) ? artistName : resolvedArtist.name;
            const localArtistTracks = Object.values(tracksById).filter(
              (t) =>
                t.artist.toLowerCase() === keyName.toLowerCase() &&
                t.source !== 'radio' &&
                t.source !== 'podcast',
            );
            const payloadTrackKeys = new Set(
              payload.tracks.map((t) => t.title.toLowerCase().trim()),
            );
            const payloadAlbumKeys = new Set(
              payload.albums.map((a) => a.name.toLowerCase().trim()),
            );
            const sharesCatalog =
              Boolean(resolvedInputId) ||
              localArtistTracks.length === 0 ||
              localArtistTracks.some(
                (t) =>
                  payloadTrackKeys.has(t.title.toLowerCase().trim()) ||
                  (t.album && payloadAlbumKeys.has(t.album.toLowerCase().trim())),
              );
            if (sharesCatalog) {
              setFollowedArtistMeta((prev) => ({
                ...prev,
                [keyName]: {
                  artistId: resolvedId || prev[keyName]?.artistId,
                  coverUrl: resolvedArtist.coverUrl || prev[keyName]?.coverUrl,
                  genres: resolvedArtist.genres?.length ? resolvedArtist.genres : prev[keyName]?.genres,
                  knownAlbums:
                    payload.albums.length > 0
                      ? payload.albums.map((a) => a.name).slice(0, 12)
                      : prev[keyName]?.knownAlbums,
                  knownTracks:
                    payload.tracks.length > 0
                      ? payload.tracks.map((t) => t.title).slice(0, 12)
                      : prev[keyName]?.knownTracks,
                },
              }));
            }
          }
        }
      } catch {
        // Ignore network errors and show local fallback tracks
      } finally {
        setLoadingEntity(false);
      }
    }
  };

  const openAlbum = async (albumName: string, artistHint?: string, albumId?: string) => {
    setMobileLibraryOpen(false);
    const cacheKey = albumId || albumName;
    navigateTo({ type: 'album', albumName, albumId });
    const existing = albumsMap.get(albumName);
    const isLocalCatalogAlbum =
      !albumId && existing && existing.tracks.some((t) => t.source === 'catalog');
    if (isLocalCatalogAlbum) return;

    if (!dynamicAlbums[cacheKey]) {
      setLoadingEntity(true);
      try {
        const data = await fetchAlbumCatalog(albumName, artistHint, albumId);
        if (data.tracks?.length) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of data.tracks) next[t.id] = t;
            return next;
          });
          const resolved = {
            id: data.album?.id,
            name: data.album?.name || albumName,
            artist: data.album?.artist || artistHint || 'Artista',
            coverUrl: data.album?.coverUrl || data.tracks[0]?.coverUrl || '',
            year: data.album?.year,
            reissueYear: data.album?.reissueYear,
            releaseDate: data.album?.releaseDate,
            recordType: data.album?.recordType,
            label: data.album?.label,
            genres: data.album?.genres,
            copyright: data.album?.copyright,
            tracks: data.tracks,
          };
          setDynamicAlbums((prev) => ({
            ...prev,
            [cacheKey]: resolved,
            ...(data.album?.id ? { [data.album.id]: resolved } : {}),
          }));
          if (data.album?.id && data.album.recordType) {
            const targetAid = data.album.id;
            const targetRt = data.album.recordType;
            setDynamicArtists((prev) => {
              let changed = false;
              const next: typeof prev = { ...prev };
              for (const [k, art] of Object.entries(prev)) {
                if (art.albums.some((a) => a.id === targetAid && a.recordType !== targetRt)) {
                  changed = true;
                  next[k] = {
                    ...art,
                    albums: art.albums.map((a) =>
                      a.id === targetAid ? { ...a, recordType: targetRt } : a,
                    ),
                  };
                }
              }
              return changed ? next : prev;
            });
          }
        }
      } catch {
        // Fallback to local album tracks
      } finally {
        setLoadingEntity(false);
      }
    }
  };

  const playAlbumDirectly = async (albumName: string, artistHint?: string, albumId?: string) => {
    const cacheKey = albumId || albumName;
    const cached = dynamicAlbums[cacheKey] || (albumId ? dynamicAlbums[albumId] : undefined);
    if (cached?.tracks?.length) {
      playTrackNow(cached.tracks[0], cached.tracks);
      return;
    }
    const existing = albumsMap.get(albumName);
    if (!albumId && existing?.tracks?.length) {
      playTrackNow(existing.tracks[0], existing.tracks);
      return;
    }
    setLoadingEntity(true);
    try {
      const data = await fetchAlbumCatalog(albumName, artistHint, albumId);
      if (data.tracks?.length) {
        setTracksById((prev) => {
          const next = { ...prev };
          for (const t of data.tracks) next[t.id] = t;
          return next;
        });
        const resolved = {
          id: data.album?.id,
          name: data.album?.name || albumName,
          artist: data.album?.artist || artistHint || 'Artista',
          coverUrl: data.album?.coverUrl || data.tracks[0]?.coverUrl || '',
          year: data.album?.year,
          reissueYear: data.album?.reissueYear,
          releaseDate: data.album?.releaseDate,
          recordType: data.album?.recordType,
          label: data.album?.label,
          genres: data.album?.genres,
          copyright: data.album?.copyright,
          tracks: data.tracks,
        };
        setDynamicAlbums((prev) => ({
          ...prev,
          [cacheKey]: resolved,
          ...(data.album?.id ? { [data.album.id]: resolved } : {}),
        }));
        playTrackNow(data.tracks[0], data.tracks);
      } else {
        showToast('No se encontraron canciones para este lanzamiento');
      }
    } catch {
      showToast('No se pudo reproducir este lanzamiento');
    } finally {
      setLoadingEntity(false);
    }
  };

  const openRemotePlaylist = async (plId: string, autoPlay = false) => {
    const existing = playlists.find((p) => p.id === plId) ?? remotePlaylistsById[plId];
    if (existing) {
      if (autoPlay) {
        const plTracks = existing.trackIds
          .map((id) => tracksById[id])
          .filter((t): t is Track => Boolean(t));
        if (plTracks[0]) {
          recordRecentContext({
            kind: 'playlist',
            id: existing.id,
            name: existing.name,
            coverUrl: existing.coverUrl || plTracks[0].coverUrl || '',
            isRemote: existing.id.startsWith('dz_pl_') || Boolean(remotePlaylistsById[existing.id]),
          });
          playTrackNow(plTracks[0], plTracks);
          return;
        }
      } else {
        navigateTo({ type: 'playlist', playlistId: existing.id });
        return;
      }
    }
    setLoadingEntity(true);
    try {
      const pl = await fetchPlaylistCatalog(plId);
      if (!pl) throw new Error('No se pudo cargar');
      if (pl.tracks) {
        setTracksById((prev) => {
          const next = { ...prev };
          for (const t of pl.tracks) next[t.id] = t;
          return next;
        });
        const newPl: Playlist = {
          id: pl.id,
          name: pl.name,
          description: pl.description,
          coverUrl: pl.coverUrl,
          spotifyOwner:
            pl.spotifyOwner && pl.spotifyOwner.toLowerCase() !== 'spotify'
              ? pl.spotifyOwner
              : undefined,
          source: 'local',
          trackIds: pl.tracks.map((t) => t.id),
          createdAtMs: Date.now(),
        };
        setRemotePlaylistsById((prev) => ({ ...prev, [newPl.id]: newPl }));
        if (autoPlay && pl.tracks[0]) {
          recordRecentContext({
            kind: 'playlist',
            id: newPl.id,
            name: newPl.name,
            coverUrl: newPl.coverUrl || pl.tracks[0].coverUrl || '',
            isRemote: true,
          });
          playTrackNow(pl.tracks[0], pl.tracks);
        } else {
          navigateTo({ type: 'playlist', playlistId: newPl.id });
        }
      }
    } catch {
      showToast('No se pudo abrir esa playlist');
    } finally {
      setLoadingEntity(false);
    }
  };

  const openSearchView = () => {
    setMobileLibraryOpen(false);
    if (currentView.type !== 'search') {
      navigateTo({ type: 'search' });
    }
  };

  const recentHomeItems = useMemo(() => {
    const out: RecentHomeContext[] = [];
    const seen = new Set<string>();
    for (const item of recentContexts) {
      if (item.kind !== 'playlist') continue;
      const key = item.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= 6) return out;
    }
    return out;
  }, [recentContexts]);

  const savedPlaylistIdsSet = useMemo(() => new Set(playlists.map((p) => p.id)), [playlists]);
  const savedPlaylistNamesSet = useMemo(
    () =>
      new Set(
        playlists
          .map((p) => p.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
          .filter(Boolean),
      ),
    [playlists],
  );

  const personalRecSeeds = useMemo(() => {
    const scores = new Map<
      string,
      { label: string; query: string; weight: number; reasonLabel: string }
    >();
    const normalizeSeedKey = (val: string) =>
      val.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    const isValidArtist = (name: string) => {
      const clean = name.trim();
      return clean.length >= 2 && clean.toLowerCase() !== 'varios' && clean.toLowerCase() !== 'radio';
    };
    const isValidGenre = (genre: string) => {
      const clean = genre.trim();
      const low = clean.toLowerCase();
      return (
        clean.length >= 3 &&
        low !== 'spotify' &&
        low !== 'importada' &&
        low !== 'radio' &&
        low !== 'podcast' &&
        low !== 'música' &&
        low !== 'musica'
      );
    };
    const addSeed = (label: string, query: string, weight: number, reasonLabel: string) => {
      const key = normalizeSeedKey(label);
      if (!key) return;
      const existing = scores.get(key);
      if (existing) {
        existing.weight += weight;
        if (weight >= 4 && existing.reasonLabel.startsWith('Según tus listas')) {
          existing.reasonLabel = reasonLabel;
        }
      } else {
        scores.set(key, { label: label.trim(), query: query.trim(), weight, reasonLabel });
      }
    };

    // 1. Mis artistas seguidos
    for (const artistName of followedArtistsList.slice(0, 12)) {
      if (isValidArtist(artistName)) {
        addSeed(artistName, artistName, 5, `De tus artistas · ${artistName}`);
      }
      const meta = followedArtistMeta[artistName];
      for (const g of (meta?.genres ?? []).slice(0, 2)) {
        if (isValidGenre(g)) {
          addSeed(g, `${g} hits`, 2.5, `Según tus artistas · ${g}`);
        }
      }
    }

    // 2. Mis reproducciones (historial reciente)
    for (const h of history.slice(0, 30)) {
      const tr = tracksById[h.trackId];
      if (tr && (tr.source === 'radio' || tr.source === 'podcast')) continue;
      const artistName = (h.artist || tr?.artist || '').split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
      if (isValidArtist(artistName)) {
        addSeed(artistName, artistName, 3, `Porque escuchas a ${artistName}`);
      }
      if (tr?.genre && isValidGenre(tr.genre)) {
        addSeed(tr.genre, `${tr.genre} mix`, 1.5, `Por tus reproducciones · ${tr.genre}`);
      }
    }

    // 3. Mis listas y favoritos (solo como semillas, nunca mostrar las listas guardadas)
    for (const pl of playlists.slice(0, 10)) {
      for (const tid of pl.trackIds.slice(0, 25)) {
        const tr = tracksById[tid];
        if (!tr || tr.source === 'radio' || tr.source === 'podcast') continue;
        const primaryArtist = tr.artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
        if (isValidArtist(primaryArtist)) {
          addSeed(primaryArtist, primaryArtist, 1.8, `Según tus listas · ${primaryArtist}`);
        }
        if (tr.genre && isValidGenre(tr.genre)) {
          addSeed(tr.genre, `${tr.genre} playlist`, 1.2, `Según tus listas · ${tr.genre}`);
        }
      }
    }
    for (const fid of favoriteIds.slice(0, 25)) {
      const tr = tracksById[fid];
      if (!tr || tr.source === 'radio' || tr.source === 'podcast') continue;
      const primaryArtist = tr.artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
      if (isValidArtist(primaryArtist)) {
        addSeed(primaryArtist, primaryArtist, 2.2, `Por tus me gusta · ${primaryArtist}`);
      }
      if (tr.genre && isValidGenre(tr.genre)) {
        addSeed(tr.genre, `${tr.genre} hits`, 1.2, `Por tus me gusta · ${tr.genre}`);
      }
    }

    return Array.from(scores.values())
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 5);
  }, [followedArtistsList, followedArtistMeta, history, playlists, favoriteIds, tracksById]);

  const personalRecSeedsKey = useMemo(
    () => personalRecSeeds.map((s) => `${s.label}:${s.reasonLabel}`).join('|'),
    [personalRecSeeds],
  );

  useEffect(() => {
    if (personalRecSeeds.length === 0) {
      setMadeForYouItems([]);
      setLoadingMadeForYou(false);
      return;
    }
    const controller = new AbortController();
    setLoadingMadeForYou(true);

    Promise.all(
      personalRecSeeds.map(async (seed) => {
        try {
          const data = await searchCatalog(seed.query, controller.signal);
          return { seed, playlists: data.playlists ?? [] };
        } catch {
          return { seed, playlists: [] };
        }
      }),
    )
      .then((groups) => {
        if (controller.signal.aborted) return;
        const picked: Array<{ id: string; name: string; coverUrl: string; reasonLabel: string }> = [];
        const seenIds = new Set<string>(savedPlaylistIdsSet);
        const seenNames = new Set<string>(savedPlaylistNamesSet);
        const normalizeName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

        // Interleave results round-robin across seeds for variety
        for (let round = 0; round < 4 && picked.length < 8; round += 1) {
          for (const g of groups) {
            if (picked.length >= 8) break;
            const candidates = g.playlists.filter((p) => Boolean(p.id && p.name && p.coverUrl));
            const pl = candidates[round];
            if (!pl) continue;
            const norm = normalizeName(pl.name);
            if (seenIds.has(pl.id) || (norm && seenNames.has(norm))) continue;
            seenIds.add(pl.id);
            if (norm) seenNames.add(norm);
            picked.push({
              id: pl.id,
              name: pl.name,
              coverUrl: pl.coverUrl,
              reasonLabel: g.seed.reasonLabel,
            });
          }
        }
        setMadeForYouItems(picked);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMadeForYou(false);
      });

    return () => controller.abort();
  }, [personalRecSeedsKey, savedPlaylistIdsSet, savedPlaylistNamesSet]);

  const madeForYouRecommended = useMemo(() => {
    const picked: Array<{ id: string; name: string; coverUrl: string; reasonLabel: string }> = [];
    const seenIds = new Set<string>(savedPlaylistIdsSet);
    const seenNames = new Set<string>(savedPlaylistNamesSet);
    const normalizeName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

    for (const item of madeForYouItems) {
      const norm = normalizeName(item.name);
      if (seenIds.has(item.id) || (norm && seenNames.has(norm))) continue;
      seenIds.add(item.id);
      if (norm) seenNames.add(norm);
      picked.push(item);
      if (picked.length >= 8) return picked;
    }

    for (const styleGroup of recommendedStyles) {
      for (const pl of styleGroup.playlists.slice(0, 1)) {
        if (picked.length >= 8) return picked;
        const norm = normalizeName(pl.name);
        if (seenIds.has(pl.id) || (norm && seenNames.has(norm))) continue;
        seenIds.add(pl.id);
        if (norm) seenNames.add(norm);
        picked.push({
          id: pl.id,
          name: pl.name,
          coverUrl: pl.coverUrl,
          reasonLabel: `Mix de ${styleGroup.label}`,
        });
      }
    }
    if (picked.length < 8) {
      for (const styleGroup of recommendedStyles) {
        for (const pl of styleGroup.playlists.slice(1)) {
          if (picked.length >= 8) return picked;
          const norm = normalizeName(pl.name);
          if (seenIds.has(pl.id) || (norm && seenNames.has(norm))) continue;
          seenIds.add(pl.id);
          if (norm) seenNames.add(norm);
          picked.push({
            id: pl.id,
            name: pl.name,
            coverUrl: pl.coverUrl,
            reasonLabel: `Mix de ${styleGroup.label}`,
          });
        }
      }
    }
    return picked.slice(0, 8);
  }, [madeForYouItems, recommendedStyles, savedPlaylistIdsSet, savedPlaylistNamesSet]);

  return (
    <div
      className="h-dvh w-full bg-black text-zinc-100 flex flex-col overflow-hidden select-none"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      {/* Authentic Spotify Desktop Top Global Bar */}
      <header className="h-14 px-3 md:px-4 bg-black flex items-center justify-between gap-4 shrink-0">
        {/* Left: Brand + Back/Forward */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigateTo({ type: 'home' })}
            className="flex items-center gap-2 pr-2"
          >
            <img
              src="/pwa-192x192.png"
              alt="Sonora"
              className="w-8 h-8 rounded-lg object-cover shrink-0"
            />
            <span className="hidden sm:inline text-base font-bold tracking-tight text-white">
              Sonora
            </span>
          </button>

          <button
            type="button"
            onClick={() => canGoBack && setNavIndex((i) => i - 1)}
            disabled={!canGoBack}
            aria-label="Atrás"
            className="w-8 h-8 rounded-full bg-[#121212] hover:bg-[#1f1f1f] flex items-center justify-center text-zinc-300 hover:text-white disabled:opacity-35 transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => canGoForward && setNavIndex((i) => i + 1)}
            disabled={!canGoForward}
            aria-label="Adelante"
            className="w-8 h-8 rounded-full bg-[#121212] hover:bg-[#1f1f1f] flex items-center justify-center text-zinc-300 hover:text-white disabled:opacity-35 transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {/* Center: Home Icon + Spotify Search Pill */}
        <div className="flex-1 max-w-xl flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigateTo({ type: 'home' })}
            title="Inicio"
            aria-label="Inicio"
            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-colors ${
              currentView.type === 'home'
                ? 'bg-[#282828] text-white'
                : 'bg-[#1f1f1f] text-zinc-300 hover:text-white hover:scale-105'
            }`}
          >
            <Home className="w-5 h-5" />
          </button>

          <form
            action="."
            onSubmit={(e) => {
              e.preventDefault();
              searchInputRef.current?.blur();
              pageSearchInputRef.current?.blur();
              (document.activeElement as HTMLElement | null)?.blur?.();
              if (currentView.type !== 'search') navigateTo({ type: 'search' });
            }}
            className="flex-1 relative flex items-center"
          >
            <button
              type="button"
              onClick={openSearchView}
              aria-label="Buscar"
              className="absolute left-3.5 text-zinc-400 hover:text-white"
            >
              <Search className="w-4 h-4" />
            </button>
            <FastSearchInput
              inputRef={searchInputRef}
              externalValue={searchQuery}
              onDebouncedChange={handleDebouncedSearchChange}
              onFocus={handleSearchFocusNavigate}
              onFirstTypeNavigate={handleSearchFocusNavigate}
              placeholder="¿Qué quieres reproducir?"
              className="w-full h-10 pl-10 pr-20 text-sm bg-[#1f1f1f] hover:bg-[#2a2a2a] focus:bg-[#242424] border border-transparent focus:border-white/30 rounded-full text-white placeholder-zinc-400 focus:outline-none transition-colors [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
              clearButtonClassName="absolute right-10 text-zinc-400 hover:text-white p-1"
              clearAriaLabel="Limpiar búsqueda"
            />
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedGenre(null);
                openSearchView();
              }}
              title="Explorar todo"
              aria-label="Explorar todo"
              className="absolute right-3 pl-2 border-l border-white/15 text-zinc-400 hover:text-white"
            >
              <Compass className="w-4 h-4" />
            </button>
          </form>
        </div>

        {/* Right: PWA Install, GitHub ZIP, Import & Cloud Account */}
        <div className="flex items-center gap-2 shrink-0">
          {!isNativeApp() && <PWAInstallButton />}
          {!isNativeApp() && (
            <button
              type="button"
              onClick={handleOpenGithubZipModal}
              title="Descargar código completo en ZIP con instrucciones LEEME.md para GitHub"
              className="px-3 py-2 text-xs font-semibold bg-[#1f1f1f] hover:bg-[#2a2a2a] text-zinc-100 rounded-full flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <FolderArchive className="w-3.5 h-3.5 text-[#1db954]" />
              <span className="sm:hidden">ZIP</span>
              <span className="hidden sm:inline">ZIP GitHub</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigateTo({ type: 'import' })}
            className="px-3.5 py-2 text-xs font-bold bg-white hover:scale-[1.03] text-black rounded-full flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-transform"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Importar listas</span>
          </button>

          {authReady && (
            fbUser ? (
              <button
                type="button"
                onClick={handleGoogleSignOut}
                title={`Sincronizado como ${fbUser.email || fbUser.displayName}. Clic para salir.`}
                className="w-9 h-9 rounded-full bg-[#1f1f1f] hover:bg-[#2a2a2a] flex items-center justify-center text-zinc-200 transition-colors"
              >
                <Cloud className={`w-4 h-4 ${cloudSynced ? 'text-[#1db954]' : 'text-zinc-400'}`} />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleGoogleSignIn}
                title="Guardar tu biblioteca en la nube"
                className="px-3 py-2 text-xs font-semibold bg-[#1f1f1f] hover:bg-[#2a2a2a] text-zinc-200 rounded-full flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <CloudOff className="w-3.5 h-3.5 text-zinc-400" />
                <span className="hidden lg:inline">Guardar nube</span>
              </button>
            )
          )}
        </div>
      </header>

      {/* Main 3-Panel Bento Row */}
      <div className="flex-1 flex gap-2 px-2 min-h-0 overflow-hidden relative">
        {/* Left Sidebar: Tu Biblioteca (docked on md+, slide-over drawer on mobile) */}
        {mobileLibraryOpen && (
          <div
            onClick={() => setMobileLibraryOpen(false)}
            className="fixed inset-0 bg-black/70 z-30 md:hidden"
          />
        )}
        <aside
          className={`${
            mobileLibraryOpen
              ? 'fixed left-2 top-16 bottom-[88px] w-[min(300px,calc(100vw-24px))] z-40 flex shadow-2xl border border-white/10'
              : 'hidden md:flex'
          } bg-[#121212] rounded-lg flex-col shrink-0 transition-all duration-200 overflow-hidden ${
            sidebarCollapsed && !mobileLibraryOpen ? 'md:w-[76px]' : 'md:w-64 lg:w-72'
          }`}
        >
          {/* Quick Spaces: Radio & Podcasts */}
          <div className="px-3.5 pt-3 pb-1 flex flex-col gap-1 border-b border-white/10">
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'radio' });
              }}
              title="Emisoras de radio"
              className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-md text-left transition-colors ${
                currentView.type === 'radio'
                  ? 'bg-[#1db954]/15 text-[#1db954] font-bold'
                  : 'text-zinc-300 hover:text-white hover:bg-white/[0.06] font-semibold'
              }`}
            >
              <Radio className={`w-4 h-4 shrink-0 ${sidebarCollapsed && !mobileLibraryOpen ? 'mx-auto' : ''}`} />
              {(!sidebarCollapsed || mobileLibraryOpen) && (
                <span className="text-xs truncate flex-1">Emisoras de radio</span>
              )}
              {(!sidebarCollapsed || mobileLibraryOpen) && favoriteRadios.length > 0 && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white/10 text-[#1db954]">
                  {favoriteRadios.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'podcasts' });
              }}
              title="Podcasts"
              className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-md text-left transition-colors ${
                currentView.type === 'podcasts' || currentView.type === 'podcast'
                  ? 'bg-[#1db954]/15 text-[#1db954] font-bold'
                  : 'text-zinc-300 hover:text-white hover:bg-white/[0.06] font-semibold'
              }`}
            >
              <Mic className={`w-4 h-4 shrink-0 ${sidebarCollapsed && !mobileLibraryOpen ? 'mx-auto' : ''}`} />
              {(!sidebarCollapsed || mobileLibraryOpen) && (
                <span className="text-xs truncate">Podcasts</span>
              )}
            </button>
          </div>

          {/* Header */}
          <div className="p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setSidebarCollapsed((c) => !c)}
                title={sidebarCollapsed ? 'Expandir Tu Biblioteca' : 'Contraer Tu Biblioteca'}
                className="flex items-center gap-2.5 text-zinc-400 hover:text-white transition-colors"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="w-5 h-5 mx-auto" />
                ) : (
                  <>
                    <Library className="w-5 h-5" />
                    <span className="text-sm font-bold">Tu Biblioteca</span>
                  </>
                )}
              </button>

              {(!sidebarCollapsed || mobileLibraryOpen) && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileLibraryOpen(false);
                      setPlaylistModal({ mode: 'create' });
                    }}
                    title="Crear una nueva playlist"
                    aria-label="Crear una nueva playlist"
                    className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-[#1f1f1f] transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                  {mobileLibraryOpen ? (
                    <button
                      type="button"
                      onClick={() => setMobileLibraryOpen(false)}
                      title="Cerrar biblioteca"
                      aria-label="Cerrar biblioteca"
                      className="md:hidden p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-[#1f1f1f] transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setSidebarCollapsed(true)}
                    title="Contraer biblioteca"
                    className="hidden md:inline-flex p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-[#1f1f1f] transition-colors"
                  >
                    <PanelLeftClose className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            {!sidebarCollapsed && (
              <>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {(
                    [
                      { id: 'all', label: 'Todo' },
                      { id: 'playlists', label: `Playlists (${playlists.length})` },
                      { id: 'artists', label: `Artistas (${followedArtistsList.length})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setLibraryFilter(tab.id);
                        if (tab.id !== 'artists') {
                          setArtistSelectMode(false);
                          setSelectedArtists([]);
                        }
                      }}
                      className={`px-3 py-1 text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 ${
                        libraryFilter === tab.id
                          ? 'bg-white text-black'
                          : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={librarySearch}
                      onChange={(e) => setLibrarySearch(e.target.value)}
                      placeholder="Buscar en Tu Biblioteca"
                      className="w-full pl-8 pr-2 py-1 text-xs bg-[#1f1f1f] rounded text-zinc-200 placeholder-zinc-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setLibrarySort((s) => (s === 'recent' ? 'alpha' : 'recent'))
                    }
                    className="text-[11px] font-medium text-zinc-400 hover:text-white whitespace-nowrap shrink-0"
                  >
                    {librarySort === 'recent' ? 'Recientes' : 'A–Z'}
                  </button>
                </div>

                {libraryFilter === 'artists' && followedArtistsList.length > 0 && (
                  <div className="flex items-center justify-between gap-1.5 pt-0.5">
                    {!artistSelectMode ? (
                      <button
                        type="button"
                        onClick={() => {
                          setArtistSelectMode(true);
                          setSelectedArtists([]);
                        }}
                        className="text-[11px] font-medium text-zinc-300 hover:text-white bg-[#232323] hover:bg-[#2e2e2e] px-2.5 py-1 rounded transition-colors"
                      >
                        Seleccionar
                      </button>
                    ) : (
                      <>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const allVisibleSelected =
                                sidebarArtists.length > 0 &&
                                sidebarArtists.every((name) => selectedArtistsSet.has(name));
                              if (allVisibleSelected) {
                                setSelectedArtists([]);
                              } else {
                                setSelectedArtists(sidebarArtists);
                              }
                            }}
                            className="text-[11px] font-medium text-zinc-300 hover:text-white bg-[#232323] hover:bg-[#2e2e2e] px-2 py-1 rounded transition-colors"
                          >
                            {sidebarArtists.length > 0 &&
                            sidebarArtists.every((name) => selectedArtistsSet.has(name))
                              ? 'Ninguno'
                              : 'Todos'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setArtistSelectMode(false);
                              setSelectedArtists([]);
                            }}
                            className="text-[11px] font-medium text-zinc-400 hover:text-white px-1.5 py-1 rounded transition-colors"
                          >
                            Cancelar
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={selectedArtists.length === 0}
                          onClick={handleDeleteSelectedArtists}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:hover:bg-rose-600 px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Eliminar ({selectedArtists.length})</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Library Items */}
          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
            {libraryFilter !== 'artists' && (
              <button
                type="button"
                onClick={() => {
                  setMobileLibraryOpen(false);
                  navigateTo({ type: 'favorites' });
                }}
                className={`w-full flex items-center gap-3 p-2 rounded-md text-left transition-colors ${
                  currentView.type === 'favorites' ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                }`}
              >
                <div className="w-12 h-12 rounded bg-gradient-to-br from-[#450af5] via-[#6b4df9] to-[#c4efd9] flex items-center justify-center shrink-0">
                  <Heart className="w-5 h-5 text-white fill-white" />
                </div>
                {(!sidebarCollapsed || mobileLibraryOpen) && (
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-sm font-medium truncate ${
                        currentView.type === 'favorites' ? 'text-[#1db954]' : 'text-white'
                      }`}
                    >
                      Canciones que te gustan
                    </p>
                    <p className="text-xs text-zinc-400 truncate">
                      Playlist · <span className="font-mono-tabular">{favoriteTracks.length}</span> canciones
                    </p>
                  </div>
                )}
              </button>
            )}

            {libraryFilter !== 'artists' &&
              sidebarPlaylists.map((pl) => {
                const active =
                  currentView.type === 'playlist' && currentView.playlistId === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => {
                      setMobileLibraryOpen(false);
                      setPlaylistFilterText('');
                      navigateTo({ type: 'playlist', playlistId: pl.id });
                    }}
                    className={`w-full flex items-center gap-3 p-2 rounded-md text-left transition-colors ${
                      active ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                    }`}
                  >
                    <CoverImage
                      src={pl.coverUrl}
                      alt={pl.name}
                      sizeClass="w-12 h-12"
                      className="rounded"
                    />
                    {(!sidebarCollapsed || mobileLibraryOpen) && (
                      <div className="min-w-0 flex-1">
                        <p className={`text-sm font-medium truncate ${active ? 'text-[#1db954]' : 'text-white'}`}>
                          {pl.name}
                        </p>
                        <p className="text-xs text-zinc-400 truncate">
                          Playlist ·{' '}
                          <span className="font-mono-tabular">{pl.trackIds.length}</span> canciones
                        </p>
                      </div>
                    )}
                  </button>
                );
              })}

            {(libraryFilter === 'all' || libraryFilter === 'artists') &&
              sidebarArtists.map((artistName) => {
                const artistMeta = followedArtistMeta[artistName];
                const artistCover =
                  artistMeta?.coverUrl ||
                  dynamicArtists[artistName]?.coverUrl ||
                  artistInfoByName[artistName]?.coverUrl;
                const active =
                  currentView.type === 'artist' && currentView.artistName === artistName;
                const isSelected = selectedArtistsSet.has(artistName);
                const selecting = libraryFilter === 'artists' && artistSelectMode;
                return (
                  <button
                    key={artistName}
                    type="button"
                    onClick={() => {
                      if (selecting) {
                        handleToggleSelectArtist(artistName);
                      } else {
                        setMobileLibraryOpen(false);
                        void openArtist(artistName, artistMeta?.artistId);
                      }
                    }}
                    className={`w-full flex items-center gap-3 p-2 rounded-md text-left transition-colors ${
                      selecting && isSelected
                        ? 'bg-[#1db954]/15 ring-1 ring-[#1db954]/50'
                        : active
                          ? 'bg-white/10'
                          : 'hover:bg-white/[0.06]'
                    }`}
                  >
                    {selecting && (
                      <span
                        aria-hidden="true"
                        className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                          isSelected
                            ? 'bg-[#1db954] border-[#1db954] text-black'
                            : 'border-zinc-500 text-transparent'
                        }`}
                      >
                        <Check className="w-3 h-3 stroke-[3]" />
                      </span>
                    )}
                    <CoverImage
                      src={artistCover}
                      alt={artistName}
                      sizeClass="w-12 h-12"
                      className="rounded-full"
                    />
                    {(!sidebarCollapsed || mobileLibraryOpen) && (
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-white truncate">{artistName}</p>
                        <p className="text-xs text-zinc-400 truncate">Artista</p>
                      </div>
                    )}
                  </button>
                );
              })}

            {(!sidebarCollapsed || mobileLibraryOpen) && (
              <button
                type="button"
                onClick={() => {
                  setMobileLibraryOpen(false);
                  navigateTo({ type: 'history' });
                }}
                className={`w-full flex items-center gap-3 p-2 rounded-md text-left transition-colors ${
                  currentView.type === 'history' ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                }`}
              >
                <div className="w-12 h-12 rounded bg-[#232323] flex items-center justify-center shrink-0">
                  <Clock className="w-5 h-5 text-zinc-300" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-white truncate">Escuchado recientemente</p>
                  <p className="text-xs text-zinc-400 truncate">Historial</p>
                </div>
              </button>
            )}
          </div>
        </aside>

        {/* Center Viewport */}
        <main className="flex-1 bg-[#121212] rounded-lg overflow-y-auto min-w-0">
          {/* Mobile Sub-nav */}
          <div className="flex md:hidden items-center justify-around gap-2 overflow-x-auto border-b border-white/10 py-2.5 px-2 text-xs sticky top-0 bg-[#121212]/95 backdrop-blur z-20">
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'home' });
              }}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'home' ? 'text-white font-bold' : 'text-zinc-400'}`}
            >
              Inicio
            </button>
            <button
              type="button"
              onClick={openSearchView}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'search' ? 'text-white font-bold' : 'text-zinc-400'}`}
            >
              Buscar
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'radio' });
              }}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'radio' ? 'text-[#1db954] font-bold' : 'text-zinc-400'}`}
            >
              Radio
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'podcasts' });
              }}
              className={`whitespace-nowrap shrink-0 ${
                currentView.type === 'podcasts' || currentView.type === 'podcast'
                  ? 'text-[#1db954] font-bold'
                  : 'text-zinc-400'
              }`}
            >
              Podcasts
            </button>
            <button
              type="button"
              onClick={() => setMobileLibraryOpen((o) => !o)}
              className={`whitespace-nowrap shrink-0 ${mobileLibraryOpen ? 'text-[#1db954] font-bold' : 'text-zinc-400'}`}
            >
              Biblioteca
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'import' });
              }}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'import' ? 'text-[#1db954] font-bold' : 'text-zinc-400'}`}
            >
              Importar
            </button>
          </div>

          {/* HOME VIEW */}
          {currentView.type === 'home' && (
            <div className="bg-gradient-to-b from-[#1f2933]/70 via-[#121212] to-[#121212] px-5 md:px-6 py-5 space-y-8 pb-10">
              {/* Filter Chips */}
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                  {(
                    [
                      { id: 'all', label: 'Todo' },
                      { id: 'music', label: 'Música' },
                    ] as const
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setHomeChip(chip.id)}
                      className={`px-3.5 py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 ${
                        homeChip === chip.id
                          ? 'bg-white text-black'
                          : 'bg-white/10 text-white hover:bg-white/15'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => navigateTo({ type: 'radio' })}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-full bg-white/10 text-white hover:bg-white/15 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Radio className="w-3.5 h-3.5 text-[#1db954]" />
                    Emisoras de radio
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo({ type: 'podcasts' })}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-full bg-white/10 text-white hover:bg-white/15 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Mic className="w-3.5 h-3.5 text-[#1db954]" />
                    Podcasts
                  </button>
                </div>
                <span className="hidden sm:block text-xs font-medium text-zinc-400">
                  {getSpanishGreeting()}
                </span>
              </div>

              {/* Recent 6 Played Playlists Quick-Play Grid */}
              {recentHomeItems.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {recentHomeItems.map((item) => {
                    const localPl = playlists.find((p) => p.id === item.id);
                    const cachedPl = localPl ?? remotePlaylistsById[item.id];
                    const cover = cachedPl?.coverUrl || item.coverUrl;
                    return (
                      <div
                        key={`playlist-${item.id}`}
                        onClick={() => {
                          if (cachedPl) navigateTo({ type: 'playlist', playlistId: cachedPl.id });
                          else void openRemotePlaylist(item.id, false);
                        }}
                        className="group flex items-center justify-between gap-2.5 bg-white/[0.08] hover:bg-white/[0.15] rounded overflow-hidden cursor-pointer transition-colors pr-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <CoverImage
                            src={cover}
                            alt={item.name}
                            sizeClass="w-11 h-11 shrink-0"
                          />
                          <p className="text-xs font-bold text-white truncate">{item.name}</p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (cachedPl) {
                              const plTracks = cachedPl.trackIds
                                .map((id) => tracksById[id])
                                .filter((t): t is Track => Boolean(t));
                              if (plTracks[0]) {
                                recordRecentContext({
                                  kind: 'playlist',
                                  id: cachedPl.id,
                                  name: cachedPl.name,
                                  coverUrl: cachedPl.coverUrl || plTracks[0].coverUrl || '',
                                  isRemote: item.isRemote,
                                });
                                playTrackNow(plTracks[0], plTracks);
                                return;
                              }
                            }
                            void openRemotePlaylist(item.id, true);
                          }}
                          aria-label={`Reproducir ${item.name}`}
                          className="w-8 h-8 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 group-hover:opacity-100 hover:scale-105 transition-all shrink-0 shadow-xl"
                        >
                          <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Shelf 1: Listas recomendadas por estilos musicales (menú desplegable) */}
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-xl font-bold text-white tracking-tight">
                    Listas recomendadas por estilos
                  </h2>
                  {recommendedStyles.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setStyleMenuOpen(true)}
                      aria-haspopup="listbox"
                      aria-expanded={styleMenuOpen}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-full bg-[#242424] hover:bg-[#303030] border border-white/15 text-white transition-colors shrink-0"
                    >
                      <span>
                        {selectedHomeStyle === 'all'
                          ? 'Todos los estilos'
                          : recommendedStyles.find((s) => s.id === selectedHomeStyle)?.label ||
                            'Elegir estilo'}
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-zinc-300 transition-transform ${
                          styleMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                  ) : !loadingRecommendedStyles ? (
                    <button
                      type="button"
                      onClick={loadRecommendedStyles}
                      className="px-3.5 py-2 text-xs font-semibold rounded-full bg-[#242424] hover:bg-[#303030] border border-white/15 text-white transition-colors shrink-0"
                    >
                      Reintentar estilos
                    </button>
                  ) : null}
                </div>

                  {loadingRecommendedStyles && recommendedStyles.length === 0 ? (
                    <div className="flex gap-2.5 overflow-x-auto pb-2">
                      {Array.from({ length: 6 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="w-28 sm:w-32 shrink-0 bg-[#181818] rounded-md p-2 space-y-2 animate-pulse"
                        >
                          <div className="aspect-square w-full rounded bg-white/10" />
                          <div className="h-3 bg-white/10 rounded w-4/5" />
                          <div className="h-2.5 bg-white/10 rounded w-3/5" />
                        </div>
                      ))}
                    </div>
                  ) : (
                  <div className="space-y-4">
                    {recommendedStyles
                      .filter((st) => selectedHomeStyle === 'all' || st.id === selectedHomeStyle)
                      .map((styleGroup) => (
                        <div key={styleGroup.id} className="space-y-2.5">
                          {selectedHomeStyle === 'all' && (
                            <div className="flex items-center justify-between">
                              <h3 className="text-sm font-bold text-zinc-200">{styleGroup.label}</h3>
                              <button
                                type="button"
                                onClick={() => setSelectedHomeStyle(styleGroup.id)}
                                className="text-[11px] font-semibold text-zinc-400 hover:text-white hover:underline"
                              >
                                Solo este estilo
                              </button>
                            </div>
                          )}
                          <div className="flex gap-2.5 overflow-x-auto pb-2">
                            {styleGroup.playlists.map((pl) => (
                              <div
                                key={`${styleGroup.id}-${pl.id}`}
                                onClick={() => void openRemotePlaylist(pl.id, false)}
                                className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-2"
                              >
                                <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                                  <CoverImage
                                    src={pl.coverUrl}
                                    alt={pl.name}
                                    sizeClass="w-full h-full"
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void openRemotePlaylist(pl.id, true);
                                    }}
                                    aria-label={`Reproducir ${pl.name}`}
                                    className="absolute bottom-1.5 right-1.5 w-8 h-8 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                                  >
                                    <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                                  </button>
                                </div>
                                <div className="min-w-0 space-y-0.5">
                                  <p className="text-xs font-bold text-white truncate">{pl.name}</p>
                                  <p className="text-[11px] text-zinc-400 truncate">
                                    {styleGroup.label} · {pl.trackCount}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                  </div>
                  )}
                </section>

              {/* Shelf 2: Hecho para ti */}
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-xl font-bold text-white tracking-tight">Hecho para ti</h2>
                  <button
                    type="button"
                    onClick={() => setPlaylistModal({ mode: 'create' })}
                    className="text-xs font-bold text-zinc-400 hover:text-white hover:underline"
                  >
                    Crear playlist
                  </button>
                </div>

                {(loadingMadeForYou || loadingRecommendedStyles) && madeForYouRecommended.length === 0 ? (
                  <div className="flex gap-2.5 overflow-x-auto pb-2">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="w-28 sm:w-32 shrink-0 bg-[#181818] rounded-md p-2 space-y-2 animate-pulse"
                      >
                        <div className="aspect-square w-full rounded bg-white/10" />
                        <div className="h-3 bg-white/10 rounded w-4/5" />
                        <div className="h-2.5 bg-white/10 rounded w-3/5" />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex gap-2.5 overflow-x-auto pb-2">
                    {madeForYouRecommended.map((pl) => (
                      <div
                        key={`mfy-${pl.id}`}
                        onClick={() => void openRemotePlaylist(pl.id, false)}
                        className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-2"
                      >
                        <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                          <CoverImage src={pl.coverUrl} alt={pl.name} sizeClass="w-full h-full" />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openRemotePlaylist(pl.id, true);
                            }}
                            aria-label={`Reproducir ${pl.name}`}
                            className="absolute bottom-1.5 right-1.5 w-8 h-8 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                          >
                            <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                          </button>
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-xs font-bold text-white truncate">{pl.name}</p>
                          <p className="text-[11px] text-zinc-400 truncate">
                            {pl.reasonLabel}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Shelf 3: Novedades de los grupos que sigues o de tus estilos */}
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Novedades</h2>
                    <p className="text-xs text-zinc-400">
                      Últimos lanzamientos de los grupos que sigues y dentro de sus estilos
                    </p>
                  </div>
                  {newReleases.some((r) => r.sourceType === 'followed') && (
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          { id: 'all', label: 'Todos' },
                          { id: 'followed', label: 'Tus grupos' },
                          { id: 'style', label: 'Mismos estilos' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setNewReleasesFilter(tab.id)}
                          className={`px-2.5 py-1 text-[11px] font-semibold rounded-full transition-colors ${
                            newReleasesFilter === tab.id
                              ? 'bg-white text-black'
                              : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {loadingNewReleases && newReleases.length === 0 ? (
                  <div className="flex gap-2.5 overflow-x-auto pb-2">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="w-28 sm:w-32 shrink-0 bg-[#181818] rounded-md p-2 space-y-2 animate-pulse"
                      >
                        <div className="aspect-square w-full rounded bg-white/10" />
                        <div className="h-3 bg-white/10 rounded w-4/5" />
                        <div className="h-2.5 bg-white/10 rounded w-3/5" />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex gap-2.5 overflow-x-auto pb-2">
                    {newReleases
                      .filter((item) => {
                        const hasFollowed = newReleases.some((r) => r.sourceType === 'followed');
                        const activeFilter = hasFollowed ? newReleasesFilter : 'all';
                        return activeFilter === 'all' || item.sourceType === activeFilter;
                      })
                      .map((item) => (
                        <div
                          key={`${item.id}-${item.artist}`}
                          onClick={() => void openAlbum(item.title, item.artist, item.id)}
                          className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-2"
                        >
                          <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                            <CoverImage
                              src={item.coverUrl}
                              alt={item.title}
                              sizeClass="w-full h-full"
                            />
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void playAlbumDirectly(item.title, item.artist, item.id);
                              }}
                              aria-label={`Reproducir ${item.title}`}
                              className="absolute bottom-1.5 right-1.5 w-8 h-8 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                            >
                              <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                            </button>
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-bold text-white truncate">{item.title}</p>
                            <p className="text-[11px] text-zinc-300 truncate">{item.artist}</p>
                            <p className="text-[10px] text-zinc-400 truncate">
                              {item.year ? `${item.year} · ` : ''}
                              {item.sourceType === 'followed' ? 'Sigues' : item.styleLabel}
                            </p>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* SEARCH VIEW */}
          {currentView.type === 'search' && (
            <div className="px-5 md:px-6 py-6 space-y-6 pb-10">
              {/* Inline Search Box inside Search page (keyboard opens only when tapped, closes on Ir/Enter) */}
              <form
                action="."
                onSubmit={(e) => {
                  e.preventDefault();
                  pageSearchInputRef.current?.blur();
                  searchInputRef.current?.blur();
                  (document.activeElement as HTMLElement | null)?.blur?.();
                }}
                className="flex items-center gap-2 max-w-xl"
              >
                <button
                  type="button"
                  onClick={() => {
                    pageSearchInputRef.current?.blur();
                    searchInputRef.current?.blur();
                    if (selectedGenre) {
                      setSelectedGenre(null);
                    } else if (searchQuery.trim()) {
                      setSearchQuery('');
                    } else if (canGoBack) {
                      setNavIndex((i) => i - 1);
                    } else {
                      navigateTo({ type: 'home' });
                    }
                  }}
                  aria-label="Atrás"
                  title="Atrás"
                  className="w-10 h-10 rounded-full bg-[#242424] hover:bg-[#323232] border border-white/10 text-zinc-200 hover:text-white flex items-center justify-center shrink-0 transition-colors"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <FastSearchInput
                    inputRef={pageSearchInputRef}
                    externalValue={searchQuery}
                    onDebouncedChange={handleDebouncedSearchChange}
                    placeholder="Busca canciones, artistas, álbumes o playlists..."
                    className="w-full h-11 pl-10 pr-9 text-sm bg-[#242424] border border-white/10 focus:border-white/40 rounded-full text-white placeholder-zinc-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                    clearButtonClassName="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    clearAriaLabel="Borrar búsqueda"
                  />
                </div>
              </form>

              {!searchQuery.trim() && !selectedGenre ? (
                <section className="space-y-4">
                  <h1 className="text-2xl font-bold text-white">Explorar todo</h1>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {GENRE_CARDS.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          pageSearchInputRef.current?.blur();
                          searchInputRef.current?.blur();
                          setSelectedGenre(g.id);
                        }}
                        className="relative h-32 rounded-lg overflow-hidden text-left p-4 transition-transform hover:scale-[1.01]"
                        style={{ backgroundColor: g.accent }}
                      >
                        <span className="relative z-10 text-lg font-bold text-white drop-shadow">
                          {g.label}
                        </span>
                        <img
                          src={g.cover}
                          alt={g.label}
                          referrerPolicy="no-referrer"
                          className="absolute -right-3 -bottom-2 w-24 h-24 object-cover rounded-md rotate-20 shadow-xl"
                        />
                      </button>
                    ))}
                  </div>
                </section>
              ) : (
                <div className="space-y-8">
                  <div className="flex items-center justify-between gap-3">
                    <h1 className="text-xl font-bold text-white">
                      {selectedGenre ? `Estilo: ${selectedGenre}` : `Resultados para "${searchQuery}"`}
                    </h1>
                    {selectedGenre && (
                      <button
                        type="button"
                        onClick={() => setSelectedGenre(null)}
                        className="px-3 py-1.5 text-xs font-semibold bg-white/10 hover:bg-white/20 text-white rounded-full"
                      >
                        Quitar filtro ×
                      </button>
                    )}
                  </div>

                  {isSearching && searchArtists.length === 0 && searchTracks.length === 0 && (
                    <div className="py-10 text-center text-sm text-zinc-400">
                      Buscando artistas, canciones y álbumes...
                    </div>
                  )}

                  {searchArtists.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Artistas</h2>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                        {searchArtists.map((artist) => {
                          const artistId = 'id' in artist ? artist.id : undefined;
                          const artistGenre = 'genre' in artist ? artist.genre : undefined;
                          return (
                            <div
                              key={artistId || artist.name}
                              onClick={() => void openArtist(artist.name, artistId)}
                              className="bg-[#181818] hover:bg-[#282828] rounded-lg p-3.5 cursor-pointer transition-colors space-y-3"
                            >
                              <CoverImage
                                src={artist.coverUrl}
                                alt={artist.name}
                                sizeClass="w-full aspect-square"
                                className="rounded-full"
                              />
                              <div>
                                <p className="text-sm font-bold text-white truncate">{artist.name}</p>
                                <p className="text-xs text-zinc-400 truncate">
                                  {artistGenre ? `Artista · ${artistGenre}` : 'Artista'}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {/* Spotify Top Result + Top 5 Songs 2-Column Split */}
                  {searchTracks.length > 0 && (
                    <div className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-6 items-stretch">
                      <div className="space-y-3">
                        <h2 className="text-lg font-bold text-white">Resultado principal</h2>
                        <div
                          onClick={() => {
                            if (currentTrackId === searchTracks[0].id) handleTogglePlay();
                            else playTrackNow(searchTracks[0], searchTracks);
                          }}
                          className="group relative bg-[#181818] hover:bg-[#282828] rounded-lg p-5 cursor-pointer transition-colors space-y-4 h-[232px] flex flex-col justify-between"
                        >
                          <CoverImage
                            src={searchTracks[0].coverUrl}
                            alt={searchTracks[0].title}
                            sizeClass="w-24 h-24"
                            className="rounded-md shadow-xl"
                          />
                          <div className="space-y-1 min-w-0 pr-12">
                            <p className="text-2xl font-extrabold text-white truncate">
                              {searchTracks[0].title}
                            </p>
                            <p className="text-xs text-zinc-400 truncate">
                              Canción ·{' '}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openArtist(searchTracks[0].artist);
                                }}
                                className="text-white hover:underline font-semibold"
                              >
                                {searchTracks[0].artist}
                              </button>
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (currentTrackId === searchTracks[0].id) handleTogglePlay();
                              else playTrackNow(searchTracks[0], searchTracks);
                            }}
                            aria-label={`Reproducir ${searchTracks[0].title}`}
                            className="absolute bottom-5 right-5 w-12 h-12 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-100 sm:opacity-0 sm:translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-2xl"
                          >
                            {currentTrackId === searchTracks[0].id && isPlaying ? (
                              <Pause className="w-5 h-5 fill-black" />
                            ) : (
                              <Play className="w-5 h-5 fill-black ml-0.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-3">
                        <h2 className="text-lg font-bold text-white">Canciones</h2>
                        <TrackTable
                          tracks={searchTracks.slice(0, 5)}
                          currentTrackId={currentTrackId}
                          isPlaying={isPlaying}
                          favoriteIds={favoriteSet}
                          playlists={playlists}
                          onPlayTrack={playTrackNow}
                          onTogglePlay={handleTogglePlay}
                          onToggleFavorite={handleToggleFavorite}
                          onAddToQueue={handleAddToQueue}
                          onAddToPlaylist={handleAddToPlaylist}
                          onOpenArtist={(name) => void openArtist(name)}
                          onOpenAlbum={(name, artistHint, aid) => void openAlbum(name, artistHint, aid)}
                          onDownloadTrack={(t) => void handleDownloadTrack(t)}
                          onChooseVersion={(t) => setVersionPickerTrack(t)}
                          trackErrors={trackErrors}
                          onInspectTrackError={(err) => setSelectedTrackError(err)}
                          showAlbumColumn={false}
                        />
                      </div>
                    </div>
                  )}

                  {searchAlbums.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Álbumes y lanzamientos</h2>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                        {searchAlbums.map((al) => {
                          const rt = 'recordType' in al ? al.recordType : undefined;
                          const typeLabel = formatReleaseTypeLabel(rt);
                          return (
                            <div
                              key={`${al.name}-${al.artist}-${'id' in al ? al.id : ''}`}
                              onClick={() =>
                                void openAlbum(al.name, al.artist, 'id' in al ? al.id : undefined)
                              }
                              className="bg-[#181818] hover:bg-[#282828] rounded-lg p-3.5 cursor-pointer transition-colors space-y-3"
                            >
                              <CoverImage
                                src={al.coverUrl}
                                alt={al.name}
                                sizeClass="w-full aspect-square"
                                className="rounded-md"
                              />
                              <div>
                                <p className="text-sm font-bold text-white truncate">{al.name}</p>
                                <p className="text-xs text-zinc-400 truncate">
                                  {al.year ? (
                                    <>
                                      <span className="font-mono-tabular">{al.year}</span> ·{' '}
                                    </>
                                  ) : null}
                                  {typeLabel} · {al.artist}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {(searchPlaylists.length > 0 || remoteSearchPlaylists.length > 0) && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Playlists</h2>
                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-2.5">
                        {searchPlaylists.map((pl) => (
                          <div
                            key={pl.id}
                            onClick={() => navigateTo({ type: 'playlist', playlistId: pl.id })}
                            className="bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors space-y-2"
                          >
                            <CoverImage
                              src={pl.coverUrl}
                              alt={pl.name}
                              sizeClass="w-full aspect-square"
                              className="rounded"
                            />
                            <p className="text-xs font-bold text-white truncate">{pl.name}</p>
                          </div>
                        ))}
                        {remoteSearchPlaylists.map((pl) => (
                          <div
                            key={pl.id}
                            onClick={() => void openRemotePlaylist(pl.id)}
                            className="bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors space-y-2"
                          >
                            <CoverImage
                              src={pl.coverUrl}
                              alt={pl.name}
                              sizeClass="w-full aspect-square"
                              className="rounded"
                            />
                            <div>
                              <p className="text-xs font-bold text-white truncate">{pl.name}</p>
                              <p className="text-[11px] text-zinc-400 truncate">
                                {pl.owner} · {pl.trackCount}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {searchTracks.length > 5 && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Más canciones</h2>
                      <TrackTable
                        tracks={searchTracks.slice(5, 85)}
                        currentTrackId={currentTrackId}
                        isPlaying={isPlaying}
                        favoriteIds={favoriteSet}
                        playlists={playlists}
                        onPlayTrack={playTrackNow}
                        onTogglePlay={handleTogglePlay}
                        onToggleFavorite={handleToggleFavorite}
                        onAddToQueue={handleAddToQueue}
                        onAddToPlaylist={handleAddToPlaylist}
                        onOpenArtist={(name) => void openArtist(name)}
                        onOpenAlbum={(name, artistHint, aid) => void openAlbum(name, artistHint, aid)}
                        onDownloadTrack={(t) => void handleDownloadTrack(t)}
                        onChooseVersion={(t) => setVersionPickerTrack(t)}
                        trackErrors={trackErrors}
                        onInspectTrackError={(err) => setSelectedTrackError(err)}
                      />
                    </section>
                  )}

                  {!isSearching && searchTracks.length === 0 && searchArtists.length === 0 && (
                    <div className="py-16 text-center space-y-2">
                      <p className="text-base font-bold text-white">
                        No se encontraron resultados para "{activeSearchTerm}"
                      </p>
                      <p className="text-xs text-zinc-400 max-w-md mx-auto">
                        Prueba con el nombre del grupo + ciudad/estilo (p. ej. "los everglades"), o pega aquí directamente el enlace de Spotify del artista o álbum.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* FAVORITES VIEW */}
          {currentView.type === 'favorites' && (
            <div className="pb-10">
              <div className="bg-gradient-to-b from-[#5038a0] via-[#342569]/70 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                <div className="w-40 h-40 sm:w-48 sm:h-48 rounded bg-gradient-to-br from-[#450af5] via-[#6b4df9] to-[#c4efd9] flex items-center justify-center shadow-2xl shrink-0">
                  <Heart className="w-16 h-16 text-white fill-white" />
                </div>
                <div className="space-y-2 min-w-0">
                  <p className="text-xs font-semibold text-white">Playlist</p>
                  <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight">
                    Canciones que te gustan
                  </h1>
                  <p className="text-xs text-zinc-200 pt-1">
                    {fbUser?.displayName || 'Tu biblioteca'}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{favoriteTracks.length}</span> canciones
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    {formatTotalPlaylistDuration(favoriteTracks.map((t) => t.durationMs))}
                  </p>
                </div>
              </div>

              <div className="px-6 py-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      disabled={sortedFavoriteTracks.length === 0}
                      onClick={() => {
                        if (sortedFavoriteTracks[0]) playTrackNow(sortedFavoriteTracks[0], sortedFavoriteTracks);
                      }}
                      aria-label="Reproducir Canciones que te gustan"
                      className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                    >
                      <Play className="w-6 h-6 fill-black ml-0.5" />
                    </button>
                    <button
                      type="button"
                      disabled={sortedFavoriteTracks.length === 0}
                      onClick={() => {
                        setShuffle(true);
                        const pick = sortedFavoriteTracks[Math.floor(Math.random() * sortedFavoriteTracks.length)];
                        if (pick) playTrackNow(pick, sortedFavoriteTracks);
                      }}
                      aria-label="Modo aleatorio"
                      className="p-2 text-zinc-400 hover:text-white disabled:opacity-40"
                    >
                      <Shuffle className="w-6 h-6" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Ordenar canciones"
                      value={favoritesSort.field}
                      onChange={(e) =>
                        updateListSort('__favorites__', e.target.value as TrackSortField, 'asc')
                      }
                      className="px-3 py-1.5 text-xs bg-[#1f1f1f] border border-white/10 rounded-full text-zinc-200 focus:outline-none focus:border-white/30"
                    >
                      <option value="default">Orden original</option>
                      <option value="title">Por nombre</option>
                      <option value="artist">Por grupo</option>
                      <option value="duration">Por duración</option>
                    </select>
                    {favoritesSort.field !== 'default' && (
                      <button
                        type="button"
                        onClick={() =>
                          updateListSort(
                            '__favorites__',
                            favoritesSort.field,
                            favoritesSort.direction === 'asc' ? 'desc' : 'asc',
                          )
                        }
                        aria-label={favoritesSort.direction === 'asc' ? 'Cambiar a descendente' : 'Cambiar a ascendente'}
                        title={favoritesSort.direction === 'asc' ? 'Ascendente' : 'Descendente'}
                        className="p-1.5 bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-white/10 rounded-full text-zinc-200 transition-colors"
                      >
                        {favoritesSort.direction === 'asc' ? (
                          <ArrowUp className="w-3.5 h-3.5" />
                        ) : (
                          <ArrowDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                <TrackTable
                  tracks={sortedFavoriteTracks}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteSet}
                  playlists={playlists}
                  inlineEntityLinks={false}
                  sortField={favoritesSort.field}
                  sortDirection={favoritesSort.direction}
                  onSortChange={(field) => updateListSort('__favorites__', field)}
                  onPlayTrack={playTrackNow}
                  onTogglePlay={handleTogglePlay}
                  onToggleFavorite={handleToggleFavorite}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={handleAddToPlaylist}
                  onOpenArtist={openArtist}
                  onOpenAlbum={openAlbum}
                  onDownloadTrack={(t) => void handleDownloadTrack(t)}
                  onChooseVersion={(t) => setVersionPickerTrack(t)}
                  trackErrors={trackErrors}
                  onInspectTrackError={(err) => setSelectedTrackError(err)}
                  emptyMessage="Aún no tienes canciones guardadas. Pulsa + en cualquier canción o importa tus favoritos."
                />
              </div>
            </div>
          )}

          {/* PLAYLIST VIEW */}
          {currentView.type === 'playlist' && activePlaylist && (() => {
            const isInLibrary = playlists.some((p) => p.id === activePlaylist.id);
            const isRemoteDiscoverable =
              activePlaylist.id.startsWith('dz_pl_') ||
              Boolean(remotePlaylistsById[activePlaylist.id]);
            return (
            <div className="pb-10">
              <div className="bg-gradient-to-b from-[#2f3b44] via-[#1c2329]/70 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                <CoverImage
                  src={activePlaylist.coverUrl}
                  alt={activePlaylist.name}
                  sizeClass="w-40 h-40 sm:w-48 sm:h-48"
                  className="rounded shadow-2xl"
                />
                <div className="space-y-2 min-w-0 flex-1">
                  <p className="text-xs font-semibold text-white">Playlist</p>
                  <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight break-words">
                    {activePlaylist.name}
                  </h1>
                  {activePlaylist.description && (
                    <p className="text-sm text-zinc-300 max-w-2xl">{activePlaylist.description}</p>
                  )}
                  <p className="text-xs text-zinc-200 pt-1">
                    {activePlaylist.spotifyOwner &&
                    activePlaylist.spotifyOwner.toLowerCase() !== 'spotify'
                      ? activePlaylist.spotifyOwner
                      : fbUser?.displayName || 'Sonora'}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{activePlaylistTracks.length}</span> canciones
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    {formatTotalPlaylistDuration(activePlaylistTracks.map((t) => t.durationMs))}
                  </p>
                </div>
              </div>

              <div className="px-6 py-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={activePlaylistTracks.length === 0}
                      onClick={() => {
                        const isPlayingThis =
                          isPlaying && activePlaylistTracks.some((t) => t.id === currentTrackId);
                        if (isPlayingThis) {
                          handleTogglePlay();
                        } else if (activePlaylistTracks[0]) {
                          recordRecentContext({
                            kind: 'playlist',
                            id: activePlaylist.id,
                            name: activePlaylist.name,
                            coverUrl: activePlaylist.coverUrl || activePlaylistTracks[0].coverUrl || '',
                            isRemote: isRemoteDiscoverable,
                          });
                          playTrackNow(activePlaylistTracks[0], activePlaylistTracks);
                        }
                      }}
                      aria-label="Reproducir playlist"
                      className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                    >
                      {isPlaying && activePlaylistTracks.some((t) => t.id === currentTrackId) ? (
                        <Pause className="w-6 h-6 fill-black" />
                      ) : (
                        <Play className="w-6 h-6 fill-black ml-0.5" />
                      )}
                    </button>

                    {(isRemoteDiscoverable || !isInLibrary) && (
                      <button
                        type="button"
                        onClick={() => handleToggleFollowPlaylist(activePlaylist)}
                        className={`px-5 py-1.5 text-xs font-bold rounded-full border transition-colors ${
                          isInLibrary
                            ? 'border-[#1ed760] text-[#1ed760] bg-[#1ed760]/10 hover:bg-[#1ed760]/20'
                            : 'border-zinc-400 text-white hover:border-white hover:bg-white/10'
                        }`}
                      >
                        {isInLibrary ? 'Siguiendo' : 'Seguir'}
                      </button>
                    )}

                    {isInLibrary && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPlaylistModal({ mode: 'edit', playlist: activePlaylist })}
                          className="px-3.5 py-1.5 bg-white/10 hover:bg-white/20 text-white text-xs font-semibold rounded-full flex items-center gap-1.5 transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Editar</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeletePlaylist(activePlaylist.id)}
                          className="px-3.5 py-1.5 bg-white/10 hover:bg-rose-500/25 hover:text-rose-200 text-zinc-300 text-xs font-semibold rounded-full flex items-center gap-1.5 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Eliminar</span>
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="Ordenar playlist"
                        value={activePlaylistSort.field}
                        onChange={(e) =>
                          updateListSort(activePlaylist.id, e.target.value as TrackSortField, 'asc')
                        }
                        className="px-3 py-1.5 text-xs bg-[#1f1f1f] border border-white/10 rounded-full text-zinc-200 focus:outline-none focus:border-white/30"
                      >
                        <option value="default">Orden original</option>
                        <option value="title">Por nombre</option>
                        <option value="artist">Por grupo</option>
                        <option value="duration">Por duración</option>
                      </select>
                      {activePlaylistSort.field !== 'default' && (
                        <button
                          type="button"
                          onClick={() =>
                            updateListSort(
                              activePlaylist.id,
                              activePlaylistSort.field,
                              activePlaylistSort.direction === 'asc' ? 'desc' : 'asc',
                            )
                          }
                          aria-label={activePlaylistSort.direction === 'asc' ? 'Cambiar a descendente' : 'Cambiar a ascendente'}
                          title={activePlaylistSort.direction === 'asc' ? 'Ascendente' : 'Descendente'}
                          className="p-1.5 bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-white/10 rounded-full text-zinc-200 transition-colors"
                        >
                          {activePlaylistSort.direction === 'asc' ? (
                            <ArrowUp className="w-3.5 h-3.5" />
                          ) : (
                            <ArrowDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={playlistFilterText}
                      onChange={(e) => setPlaylistFilterText(e.target.value)}
                      placeholder="Buscar en esta playlist"
                      className="px-3.5 py-1.5 text-xs bg-[#1f1f1f] rounded-full text-zinc-200 placeholder-zinc-400 focus:outline-none"
                    />
                  </div>
                </div>

                <TrackTable
                  tracks={activePlaylistTracks}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteSet}
                  playlists={playlists}
                  inlineEntityLinks={false}
                  sortField={activePlaylistSort.field}
                  sortDirection={activePlaylistSort.direction}
                  onSortChange={(field) => updateListSort(activePlaylist.id, field)}
                  onPlayTrack={(track, list) => {
                    recordRecentContext({
                      kind: 'playlist',
                      id: activePlaylist.id,
                      name: activePlaylist.name,
                      coverUrl: activePlaylist.coverUrl || track.coverUrl || '',
                      isRemote: isRemoteDiscoverable,
                    });
                    playTrackNow(track, list);
                  }}
                  onTogglePlay={handleTogglePlay}
                  onToggleFavorite={handleToggleFavorite}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={handleAddToPlaylist}
                  onRemoveFromPlaylist={
                    isInLibrary
                      ? (trackId) => handleRemoveFromPlaylist(activePlaylist.id, trackId)
                      : undefined
                  }
                  onOpenArtist={openArtist}
                  onOpenAlbum={openAlbum}
                  onDownloadTrack={(t) => void handleDownloadTrack(t)}
                  onChooseVersion={(t) => setVersionPickerTrack(t)}
                  trackErrors={trackErrors}
                  onInspectTrackError={(err) => setSelectedTrackError(err)}
                  emptyMessage="Esta playlist está vacía."
                />
              </div>
            </div>
            );
          })()}

          {/* ARTIST VIEW */}
          {currentView.type === 'artist' && (() => {
            const dyn =
              (currentView.artistId ? dynamicArtists[currentView.artistId] : undefined) ??
              dynamicArtists[currentView.artistName];
            const artistName = dyn?.name || currentView.artistName;
            const cachedInfo = artistInfoByName[artistName] ?? artistInfoByName[currentView.artistName];
            const localTracks = allKnownTracks.filter((t) => t.artist === artistName);
            const artistTracks = dyn?.tracks?.length ? dyn.tracks : localTracks;
            const localAlbums = Array.from(albumsMap.values()).filter(
              (al) => al.artist === artistName,
            );
            const artistAlbums = dyn?.albums?.length ? dyn.albums : localAlbums;
            const cover = dyn?.coverUrl || cachedInfo?.coverUrl || artistTracks[0]?.coverUrl;
            const monthlyListeners = dyn?.monthlyListeners || cachedInfo?.monthlyListeners || 0;
            const artistGenres = dyn?.genres?.length
              ? dyn.genres
              : cachedInfo?.genres?.length
                ? cachedInfo.genres
                : [];
            const artistBio = dyn?.bio || cachedInfo?.bio || dyn?.description || cachedInfo?.description;
            const artistWikiUrl = dyn?.wikiUrl || cachedInfo?.wikiUrl;
            const isFollowing = followedArtistsSet.has(artistName);

            return (
              <div className="pb-10">
                <div className="relative h-64 sm:h-72 overflow-hidden flex items-end p-6">
                  {cover && (
                    <img
                      src={cover}
                      alt={artistName}
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover opacity-55"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#121212] via-[#121212]/40 to-transparent" />
                  <div className="relative z-10 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-white">
                      <BadgeCheck className="w-4 h-4 text-[#3d91f4] fill-[#3d91f4] stroke-white" />
                      <span>Artista verificado</span>
                    </div>
                    <h1 className="text-4xl sm:text-6xl font-extrabold text-white tracking-tight">
                      {artistName}
                    </h1>
                    {(monthlyListeners > 0 || artistGenres.length > 0) && (
                      <p className="text-sm text-zinc-200 font-mono-tabular">
                        {monthlyListeners > 0
                          ? `${monthlyListeners.toLocaleString('es-ES')} oyentes mensuales${artistGenres.length > 0 ? ` · ${artistGenres.slice(0, 3).join(', ')}` : ''}`
                          : artistGenres.slice(0, 3).join(', ')}
                      </p>
                    )}
                  </div>
                </div>

                <div className="px-6 py-5 space-y-8">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      disabled={artistTracks.length === 0}
                      onClick={() => {
                        if (artistTracks[0]) {
                          recordRecentContext({
                            kind: 'artist',
                            id: artistName,
                            name: dyn?.name || artistName,
                            coverUrl: cover || artistTracks[0].coverUrl || '',
                            artistId: currentView.artistId || dyn?.id,
                          });
                          playTrackNow(artistTracks[0], artistTracks);
                        }
                      }}
                      className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 text-black flex items-center justify-center transition-transform shadow-xl"
                    >
                      <Play className="w-6 h-6 fill-black ml-0.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleToggleFollowArtist(artistName, currentView.artistId || dyn?.id)
                      }
                      className={`px-5 py-1.5 text-xs font-bold rounded-full border transition-colors ${
                        isFollowing
                          ? 'border-white text-white bg-white/10'
                          : 'border-zinc-500 text-white hover:border-white'
                      }`}
                    >
                      {isFollowing ? 'Siguiendo' : 'Seguir'}
                    </button>
                  </div>

                  <section className="space-y-3">
                    <h2 className="text-xl font-bold text-white">Populares</h2>
                    {loadingEntity && artistTracks.length === 0 ? (
                      <p className="text-sm text-zinc-400 py-6">Cargando canciones del artista...</p>
                    ) : (
                      <>
                        <TrackTable
                          tracks={showAllArtistTracks ? artistTracks : artistTracks.slice(0, 5)}
                          currentTrackId={currentTrackId}
                          isPlaying={isPlaying}
                          favoriteIds={favoriteSet}
                          playlists={playlists}
                          onPlayTrack={(track, list) => {
                            recordRecentContext({
                              kind: 'artist',
                              id: artistName,
                              name: dyn?.name || artistName,
                              coverUrl: cover || track.coverUrl || '',
                              artistId: currentView.artistId || dyn?.id,
                            });
                            playTrackNow(track, list);
                          }}
                          onTogglePlay={handleTogglePlay}
                          onToggleFavorite={handleToggleFavorite}
                          onAddToQueue={handleAddToQueue}
                          onAddToPlaylist={handleAddToPlaylist}
                          onOpenArtist={(name) => void openArtist(name)}
                          onOpenAlbum={(name, artistHint, aid) =>
                            void openAlbum(name, artistHint || artistName, aid)
                          }
                          onDownloadTrack={(t) => void handleDownloadTrack(t)}
                          onChooseVersion={(t) => setVersionPickerTrack(t)}
                          trackErrors={trackErrors}
                          onInspectTrackError={(err) => setSelectedTrackError(err)}
                        />
                        {artistTracks.length > 5 && (
                          <button
                            type="button"
                            onClick={() => setShowAllArtistTracks((s) => !s)}
                            className="text-xs font-bold text-zinc-400 hover:text-white pt-1"
                          >
                            {showAllArtistTracks ? 'Mostrar menos' : `Ver más (${artistTracks.length})`}
                          </button>
                        )}
                      </>
                    )}
                  </section>

                  {(artistAlbums.length > 0 || loadingEntity) && (() => {
                    const counts: Record<ReleaseType, number> = {
                      album: 0,
                      compile: 0,
                      live: 0,
                      single: 0,
                      ep: 0,
                      soundtrack: 0,
                      remix: 0,
                    };
                    for (const al of artistAlbums) {
                      const rt: ReleaseType = 'recordType' in al && al.recordType ? al.recordType : 'album';
                      counts[rt] = (counts[rt] || 0) + 1;
                    }
                    const categoryTabs: Array<{ id: 'all' | ReleaseType; label: string; count: number }> = [
                      { id: 'all', label: 'Todo', count: artistAlbums.length },
                      { id: 'album', label: 'Álbumes', count: counts.album },
                      { id: 'compile', label: 'Recopilatorios', count: counts.compile },
                      { id: 'live', label: 'En directo', count: counts.live },
                      { id: 'single', label: 'Sencillos', count: counts.single },
                      { id: 'ep', label: 'EP', count: counts.ep },
                      { id: 'soundtrack', label: 'Bandas sonoras', count: counts.soundtrack },
                      { id: 'remix', label: 'Instrumental / Remix', count: counts.remix },
                    ];
                    const visibleTabs = categoryTabs.filter((t) => t.id === 'all' || t.count > 0);
                    const filteredAlbums = artistAlbums.filter((al) => {
                      if (discographyFilter === 'all') return true;
                      const rt: ReleaseType = 'recordType' in al && al.recordType ? al.recordType : 'album';
                      return rt === discographyFilter;
                    });

                    return (
                      <section className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <h2 className="text-xl font-bold text-white">
                            Discografía{artistAlbums.length > 0 ? ` (${artistAlbums.length})` : ''}
                          </h2>
                          {artistAlbums.length > 0 && (
                            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                              {visibleTabs.map((tab) => (
                                <button
                                  key={tab.id}
                                  type="button"
                                  onClick={() => setDiscographyFilter(tab.id)}
                                  className={`px-3 py-1 text-xs font-semibold rounded-full whitespace-nowrap transition-colors ${
                                    discographyFilter === tab.id
                                      ? 'bg-white text-black'
                                      : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                                  }`}
                                >
                                  {tab.label} ({tab.count})
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {loadingEntity && artistAlbums.length === 0 ? (
                          <p className="text-sm text-zinc-400 py-4">Cargando discografía completa...</p>
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
                            {filteredAlbums.map((al) => {
                              const rt: ReleaseType =
                                'recordType' in al && al.recordType ? al.recordType : 'album';
                              const typeLabel = formatReleaseTypeLabel(rt);
                              return (
                                <div
                                  key={'id' in al ? al.id : `${al.name}-${al.year}`}
                                  onClick={() =>
                                    void openAlbum(al.name, al.artist, 'id' in al ? al.id : undefined)
                                  }
                                  className="group bg-[#181818] hover:bg-[#282828] rounded-lg p-3.5 cursor-pointer transition-colors space-y-3"
                                >
                                  <CoverImage
                                    src={al.coverUrl}
                                    alt={al.name}
                                    sizeClass="w-full aspect-square"
                                    className="rounded-md"
                                  />
                                  <div className="min-w-0">
                                    <p className="text-sm font-bold text-white truncate">{al.name}</p>
                                    <p className="text-xs text-zinc-400 truncate">
                                      {al.year ? (
                                        <>
                                          <span className="font-mono-tabular">{al.year}</span> ·{' '}
                                        </>
                                      ) : null}
                                      {typeLabel}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    );
                  })()}

                  {(artistBio || artistGenres.length > 0) && (
                    <section className="space-y-3 max-w-3xl">
                      <h2 className="text-xl font-bold text-white">Información</h2>
                      <div className="bg-[#181818] rounded-xl p-5 sm:p-6 flex flex-col sm:flex-row gap-5 items-start">
                        {cover && (
                          <CoverImage
                            src={cover}
                            alt={artistName}
                            sizeClass="w-24 h-24 sm:w-28 sm:h-28 shrink-0"
                            className="rounded-full"
                          />
                        )}
                        <div className="space-y-2.5 min-w-0">
                          {(monthlyListeners > 0 || artistGenres.length > 0) && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                              {monthlyListeners > 0 && (
                                <span className="font-mono-tabular font-semibold text-white">
                                  {monthlyListeners.toLocaleString('es-ES')} oyentes mensuales
                                </span>
                              )}
                              {artistGenres.length > 0 && (
                                <span>
                                  {monthlyListeners > 0 ? '· ' : ''}Géneros: {artistGenres.join(', ')}
                                </span>
                              )}
                            </div>
                          )}
                          {artistBio && (
                            <p className="text-sm text-zinc-300 leading-relaxed">{artistBio}</p>
                          )}
                          {artistWikiUrl && (
                            <a
                              href={artistWikiUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-block text-xs font-semibold text-[#1db954] hover:underline pt-1"
                            >
                              Leer biografía completa en Wikipedia
                            </a>
                          )}
                        </div>
                      </div>
                    </section>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ALBUM VIEW */}
          {currentView.type === 'album' && (() => {
            const albumKey = currentView.albumId || currentView.albumName;
            const dynAlbum = dynamicAlbums[albumKey] ?? dynamicAlbums[currentView.albumName];
            const album = dynAlbum ?? albumsMap.get(currentView.albumName);
            const albumTracks = album?.tracks || [];
            const recordLabel = formatReleaseTypeLabel(dynAlbum?.recordType);
            const genresText = dynAlbum?.genres?.length ? dynAlbum.genres.join(' · ') : '';
            const formattedReleaseDate = (() => {
              const raw = dynAlbum?.releaseDate;
              if (!raw) return null;
              const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
              if (!match) return raw;
              const [, y, m, d] = match;
              if (m === '01' && d === '01') return y;
              const parsed = new Date(Number(y), Number(m) - 1, Number(d));
              return Number.isNaN(parsed.getTime())
                ? raw
                : parsed.toLocaleDateString('es-ES', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  });
            })();

            return (
              <div className="pb-10">
                <div className="bg-gradient-to-b from-[#3b2f2f] via-[#1f1a1a]/70 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                  <CoverImage
                    src={album?.coverUrl}
                    alt={album?.name || currentView.albumName}
                    sizeClass="w-40 h-40 sm:w-48 sm:h-48"
                    className="rounded shadow-2xl"
                  />
                  <div className="space-y-2 min-w-0">
                    <p className="text-xs font-semibold text-white">
                      {recordLabel}
                      {genresText ? ` · ${genresText}` : ''}
                    </p>
                    <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight">
                      {album?.name || currentView.albumName}
                    </h1>
                    <p className="text-xs text-zinc-200 pt-1 flex flex-wrap items-center gap-y-1">
                      <button
                        type="button"
                        onClick={() => album?.artist && void openArtist(album.artist)}
                        className="font-bold hover:underline"
                      >
                        {album?.artist || 'Artista'}
                      </button>
                      {album?.year ? (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            {album.year}
                            {dynAlbum?.reissueYear && dynAlbum.reissueYear !== album.year
                              ? ` (Edición ${dynAlbum.reissueYear})`
                              : ''}
                          </span>
                        </>
                      ) : null}
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{albumTracks.length}</span>{' '}
                      <span className="ml-1">{albumTracks.length === 1 ? 'canción' : 'canciones'}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      {formatTotalPlaylistDuration(albumTracks.map((t) => t.durationMs))}
                    </p>
                  </div>
                </div>

                <div className="px-6 py-5 space-y-5">
                  <button
                    type="button"
                    disabled={albumTracks.length === 0}
                    onClick={() => {
                      if (albumTracks[0]) playTrackNow(albumTracks[0], albumTracks);
                    }}
                    className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                  >
                    <Play className="w-6 h-6 fill-black ml-0.5" />
                  </button>

                  {loadingEntity && albumTracks.length === 0 ? (
                    <p className="text-sm text-zinc-400 py-6">Cargando todas las canciones del álbum...</p>
                  ) : (
                    <>
                      <TrackTable
                        tracks={albumTracks}
                        currentTrackId={currentTrackId}
                        isPlaying={isPlaying}
                        favoriteIds={favoriteSet}
                        playlists={playlists}
                        inlineEntityLinks={false}
                        onPlayTrack={playTrackNow}
                        onTogglePlay={handleTogglePlay}
                        onToggleFavorite={handleToggleFavorite}
                        onAddToQueue={handleAddToQueue}
                        onAddToPlaylist={handleAddToPlaylist}
                        onOpenArtist={(name) => void openArtist(name)}
                        onOpenAlbum={(name, artistHint, aid) =>
                          void openAlbum(name, artistHint || album?.artist, aid || currentView.albumId)
                        }
                        onDownloadTrack={(t) => void handleDownloadTrack(t)}
                        onChooseVersion={(t) => setVersionPickerTrack(t)}
                        trackErrors={trackErrors}
                        onInspectTrackError={(err) => setSelectedTrackError(err)}
                      />

                      {(formattedReleaseDate || dynAlbum?.label || dynAlbum?.copyright) && (
                        <div className="pt-4 border-t border-white/10 space-y-1 text-xs text-zinc-400">
                          {formattedReleaseDate && (
                            <p>Fecha de lanzamiento: {formattedReleaseDate}</p>
                          )}
                          {dynAlbum?.label && <p>Sello discográfico: {dynAlbum.label}</p>}
                          {dynAlbum?.copyright && <p className="text-[11px] text-zinc-500">{dynAlbum.copyright}</p>}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {/* HISTORY VIEW */}
          {currentView.type === 'history' && (
            <div className="px-6 py-6 max-w-4xl space-y-6 pb-10">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-2xl font-bold text-white">Escuchado recientemente</h1>
                  <p className="text-xs text-zinc-400 mt-1">
                    Historial de reproducción de tu sesión
                  </p>
                </div>
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHistory([])}
                    className="text-xs font-semibold text-zinc-400 hover:text-white"
                  >
                    Limpiar
                  </button>
                )}
              </div>

              {history.length === 0 ? (
                <div className="py-14 text-center border border-white/10 rounded-lg bg-[#181818]">
                  <Compass className="w-8 h-8 text-zinc-500 mx-auto mb-2" />
                  <p className="text-sm text-zinc-400">
                    Todavía no has reproducido ninguna canción.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-white/5 bg-[#181818] rounded-lg overflow-hidden">
                  {history.map((item) => {
                    const trackObj = tracksById[item.trackId];
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-white/[0.06] transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <CoverImage
                            src={item.coverUrl}
                            alt={item.title}
                            sizeClass="w-10 h-10"
                            className="rounded"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-white truncate">{item.title}</p>
                            <button
                              type="button"
                              onClick={() => openArtist(item.artist)}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate block"
                            >
                              {item.artist}
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="text-xs font-mono-tabular text-zinc-500">
                            {new Date(item.playedAtMs).toLocaleTimeString('es-ES', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          {trackObj && (
                            <button
                              type="button"
                              onClick={() => playTrackNow(trackObj)}
                              aria-label={`Reproducir ${item.title}`}
                              className="p-2 rounded-full bg-[#1ed760] text-black hover:scale-105 transition-transform"
                            >
                              <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* RADIO STATIONS VIEW */}
          {currentView.type === 'radio' && (
            <div className="bg-gradient-to-b from-[#173026]/80 via-[#121212] to-[#121212] px-5 md:px-6 py-6 space-y-6 pb-10">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-16 h-16 md:w-20 md:h-20 rounded-xl bg-gradient-to-br from-[#1db954] to-emerald-800 flex items-center justify-center shadow-2xl shrink-0">
                    <Radio className="w-8 h-8 md:w-10 md:h-10 text-black" />
                  </div>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-[#1db954]">
                      En directo
                    </p>
                    <h1 className="text-2xl md:text-4xl font-extrabold text-white tracking-tight">
                      Emisoras de radio
                    </h1>
                    <p className="text-xs text-zinc-300 mt-1">
                      Emisoras en directo de España y el mundo · busca por nombre, ciudad o dial FM
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      { id: 'ES', label: 'España' },
                      { id: 'ALL', label: 'Internacional' },
                      { id: 'FAV', label: `Favoritas (${favoriteRadios.length})` },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setRadioCountry(c.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full transition-colors flex items-center gap-1.5 ${
                        radioCountry === c.id
                          ? 'bg-white text-black'
                          : 'bg-white/10 text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      {c.id === 'FAV' && (
                        <Heart
                          className={`w-3.5 h-3.5 ${
                            radioCountry === 'FAV'
                              ? 'fill-black text-black'
                              : favoriteRadios.length > 0
                                ? 'fill-[#1db954] text-[#1db954]'
                                : ''
                          }`}
                        />
                      )}
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <form
                  action="."
                  onSubmit={(e) => {
                    e.preventDefault();
                    radioSearchInputRef.current?.blur();
                    (document.activeElement as HTMLElement | null)?.blur?.();
                  }}
                  className="relative flex-1 max-w-md"
                >
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={radioSearchInputRef}
                    type="search"
                    enterKeyHint="search"
                    value={radioQuery}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                        (document.activeElement as HTMLElement | null)?.blur?.();
                      }
                    }}
                    onChange={(e) => setRadioQuery(e.target.value)}
                    placeholder="Buscar emisora o dial FM (ej. Rock FM, 101.7, 93.9)..."
                    className="w-full h-10 pl-10 pr-8 text-sm bg-[#242424] border border-white/10 focus:border-white/40 rounded-full text-white placeholder-zinc-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                  />
                  {radioQuery && (
                    <button
                      type="button"
                      onClick={() => setRadioQuery('')}
                      aria-label="Limpiar búsqueda de radio"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </form>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {(
                    [
                      { id: 'all', label: 'Destacadas' },
                      { id: 'pop', label: 'Pop' },
                      { id: 'rock', label: 'Rock' },
                      { id: 'indie', label: 'Indie' },
                      { id: 'electronic', label: 'Electrónica' },
                      { id: 'jazz', label: 'Jazz' },
                      { id: '80s', label: '80s' },
                      { id: 'latin', label: 'Latino' },
                      { id: 'news', label: 'Noticias' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRadioTag(t.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full whitespace-nowrap shrink-0 transition-colors ${
                        radioTag === t.id
                          ? 'bg-[#1db954] text-black'
                          : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {radioCountry !== 'FAV' &&
                favoriteRadios.length > 0 &&
                !radioQuery.trim() &&
                radioTag === 'all' && (
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white flex items-center gap-2">
                        <Heart className="w-4 h-4 fill-[#1db954] text-[#1db954]" />
                        Tus emisoras favoritas
                      </h2>
                      <button
                        type="button"
                        onClick={() => setRadioCountry('FAV')}
                        className="text-xs font-semibold text-zinc-400 hover:text-white transition-colors"
                      >
                        Ver todas ({favoriteRadios.length})
                      </button>
                    </div>
                    <div className="flex gap-2.5 overflow-x-auto pb-1">
                      {favoriteRadios.map((st) => {
                        const active = currentTrackId === st.id;
                        const favTracks = favoriteRadios.map(stationToTrack);
                        const tr = stationToTrack(st);
                        return (
                          <div
                            key={`fav_strip_${st.id}`}
                            onClick={() => {
                              if (active) handleTogglePlay();
                              else playTrackNow(tr, favTracks);
                            }}
                            className={`group shrink-0 w-44 rounded-lg p-2.5 cursor-pointer transition-colors flex items-center gap-2.5 ${
                              active
                                ? 'bg-[#1db954]/15 border border-[#1db954]/50'
                                : 'bg-[#181818] hover:bg-[#282828] border border-white/5'
                            }`}
                          >
                            <div className="relative w-11 h-11 rounded overflow-hidden bg-black/50 shrink-0">
                              <CoverImage src={st.coverUrl} alt={st.name} sizeClass="w-full h-full" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p
                                className={`text-xs font-bold truncate ${
                                  active ? 'text-[#1db954]' : 'text-white'
                                }`}
                              >
                                {st.name}
                              </p>
                              <p className="text-[10px] text-zinc-400 truncate">
                                {st.dialLabel ? st.dialLabel.split(' · ')[0] : st.tags[0] || st.country}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleFavoriteRadio(st);
                              }}
                              aria-label={`Quitar ${st.name} de favoritas`}
                              className="p-1 text-[#1db954] hover:scale-110 transition-transform shrink-0"
                            >
                              <Heart className="w-3.5 h-3.5 fill-[#1db954]" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

              {loadingRadio && displayedRadioStations.length === 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {Array.from({ length: 10 }).map((_, idx) => (
                    <div key={idx} className="bg-[#181818] rounded-lg p-3 space-y-2.5 animate-pulse">
                      <div className="aspect-square w-full rounded bg-white/10" />
                      <div className="h-3.5 bg-white/10 rounded w-3/4" />
                      <div className="h-2.5 bg-white/10 rounded w-1/2" />
                    </div>
                  ))}
                </div>
              ) : displayedRadioStations.length === 0 ? (
                <div className="py-14 text-center border border-white/10 rounded-lg bg-[#181818]">
                  <Radio className="w-8 h-8 text-zinc-500 mx-auto mb-2" />
                  <p className="text-sm text-zinc-300">
                    {radioCountry === 'FAV'
                      ? 'Todavía no tienes emisoras favoritas. Pulsa el corazón en cualquier emisora para guardarla.'
                      : 'No se encontraron emisoras con esos filtros.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                  {displayedRadioStations.map((st) => {
                    const active = currentTrackId === st.id;
                    const isFavStation = favoriteRadioSet.has(st.id);
                    const stationTracks = displayedRadioStations.map(stationToTrack);
                    const tr = stationToTrack(st);
                    return (
                      <div
                        key={st.id}
                        onClick={() => {
                          if (active) handleTogglePlay();
                          else playTrackNow(tr, stationTracks);
                        }}
                        className={`group rounded-lg p-3 cursor-pointer transition-colors flex flex-col gap-2.5 ${
                          active
                            ? 'bg-[#1db954]/15 border border-[#1db954]/50'
                            : 'bg-[#181818] hover:bg-[#282828] border border-transparent'
                        }`}
                      >
                        <div className="relative aspect-square w-full rounded-md overflow-hidden bg-black/50 shadow-md">
                          <CoverImage
                            src={st.coverUrl}
                            alt={st.name}
                            sizeClass="w-full h-full"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleFavoriteRadio(st);
                            }}
                            aria-label={
                              isFavStation
                                ? `Quitar ${st.name} de favoritas`
                                : `Guardar ${st.name} en favoritas`
                            }
                            title={
                              isFavStation ? 'Quitar de favoritas' : 'Guardar emisora en favoritas'
                            }
                            className={`absolute top-2 right-2 w-8 h-8 rounded-full bg-black/70 backdrop-blur-sm flex items-center justify-center transition-all ${
                              isFavStation
                                ? 'text-[#1db954] opacity-100'
                                : 'text-zinc-200 hover:text-white opacity-90 sm:opacity-0 sm:group-hover:opacity-100'
                            }`}
                          >
                            <Heart
                              className={`w-4 h-4 ${isFavStation ? 'fill-[#1db954]' : ''}`}
                            />
                          </button>
                          {active && isPlaying && (
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/80 text-[#1db954] text-[10px] font-bold flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#1db954] animate-pulse" />
                              EN DIRECTO
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (active) handleTogglePlay();
                              else playTrackNow(tr, stationTracks);
                            }}
                            aria-label={active && isPlaying ? `Pausar ${st.name}` : `Escuchar ${st.name}`}
                            className={`absolute bottom-2 right-2 w-9 h-9 rounded-full bg-[#1ed760] text-black flex items-center justify-center shadow-xl transition-all ${
                              active
                                ? 'opacity-100 translate-y-0'
                                : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105'
                            }`}
                          >
                            {active && isPlaying ? (
                              <Pause className="w-4 h-4 fill-black" />
                            ) : (
                              <Play className="w-4 h-4 fill-black ml-0.5" />
                            )}
                          </button>
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <p
                            className={`text-xs font-bold truncate ${
                              active ? 'text-[#1db954]' : 'text-white'
                            }`}
                          >
                            {st.name}
                          </p>
                          {st.dialLabel && (
                            <p className="text-[11px] font-medium text-[#1db954] truncate">
                              {st.dialLabel}
                            </p>
                          )}
                          <p className="text-[11px] text-zinc-400 truncate">
                            {st.tags[0] || st.country}
                            {st.bitrate ? ` · ${st.bitrate} kbps` : ''}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* PODCASTS DIRECTORY VIEW */}
          {currentView.type === 'podcasts' && (
            <div className="bg-gradient-to-b from-[#2b1f3b]/75 via-[#121212] to-[#121212] px-5 md:px-6 py-6 space-y-6 pb-10">
              <div className="flex items-center gap-4">
                <div className="w-16 h-16 md:w-20 md:h-20 rounded-xl bg-gradient-to-br from-purple-500 to-indigo-800 flex items-center justify-center shadow-2xl shrink-0">
                  <Mic className="w-8 h-8 md:w-10 md:h-10 text-white" />
                </div>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-purple-300">
                    Programas y episodios
                  </p>
                  <h1 className="text-2xl md:text-4xl font-extrabold text-white tracking-tight">
                    Podcasts
                  </h1>
                  <p className="text-xs text-zinc-300 mt-1">
                    Descubre los podcasts más escuchados y reproduce sus episodios completos
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <form
                  action="."
                  onSubmit={(e) => {
                    e.preventDefault();
                    podcastSearchInputRef.current?.blur();
                    (document.activeElement as HTMLElement | null)?.blur?.();
                  }}
                  className="relative flex-1 max-w-md"
                >
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={podcastSearchInputRef}
                    type="search"
                    enterKeyHint="search"
                    value={podcastQuery}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                        (document.activeElement as HTMLElement | null)?.blur?.();
                      }
                    }}
                    onChange={(e) => setPodcastQuery(e.target.value)}
                    placeholder="Buscar podcasts o temas..."
                    className="w-full h-10 pl-10 pr-8 text-sm bg-[#242424] border border-white/10 focus:border-white/40 rounded-full text-white placeholder-zinc-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                  />
                  {podcastQuery && (
                    <button
                      type="button"
                      onClick={() => setPodcastQuery('')}
                      aria-label="Limpiar búsqueda de podcasts"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </form>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {(
                    [
                      { id: 'all', label: 'Top España' },
                      { id: 'Música', label: 'Música' },
                      { id: 'Comedia', label: 'Comedia' },
                      { id: 'Noticias', label: 'Noticias' },
                      { id: 'Historia', label: 'Historia' },
                      { id: 'Tecnología', label: 'Tecnología' },
                      { id: 'Cultura', label: 'Cultura' },
                      { id: 'Deportes', label: 'Deportes' },
                      { id: 'Ciencia', label: 'Ciencia' },
                    ] as const
                  ).map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setPodcastGenre(g.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full whitespace-nowrap shrink-0 transition-colors ${
                        podcastGenre === g.id
                          ? 'bg-[#1db954] text-black'
                          : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>

              {loadingPodcasts && podcasts.length === 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {Array.from({ length: 10 }).map((_, idx) => (
                    <div key={idx} className="bg-[#181818] rounded-lg p-3 space-y-2.5 animate-pulse">
                      <div className="aspect-square w-full rounded bg-white/10" />
                      <div className="h-3.5 bg-white/10 rounded w-4/5" />
                      <div className="h-2.5 bg-white/10 rounded w-3/5" />
                    </div>
                  ))}
                </div>
              ) : podcasts.length === 0 ? (
                <div className="py-14 text-center border border-white/10 rounded-lg bg-[#181818]">
                  <Mic className="w-8 h-8 text-zinc-500 mx-auto mb-2" />
                  <p className="text-sm text-zinc-300">
                    No se encontraron podcasts para esa búsqueda.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                  {podcasts.map((pod) => (
                    <div
                      key={pod.id}
                      onClick={() => void openPodcast(pod.id, pod.title, pod.author, pod.coverUrl)}
                      className="group bg-[#181818] hover:bg-[#282828] rounded-lg p-3 cursor-pointer transition-colors flex flex-col gap-2.5"
                    >
                      <div className="aspect-square w-full rounded-md overflow-hidden shadow-md">
                        <CoverImage
                          src={pod.coverUrl}
                          alt={pod.title}
                          sizeClass="w-full h-full"
                          className="group-hover:scale-[1.03] transition-transform duration-300"
                        />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-bold text-white truncate">{pod.title}</p>
                        <p className="text-[11px] text-zinc-400 truncate">{pod.author}</p>
                        <p className="text-[10px] text-zinc-500 truncate">{pod.genre}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* PODCAST SHOW DETAIL VIEW */}
          {currentView.type === 'podcast' && (() => {
            const detail = podcastDetails[currentView.podcastId];
            const showInfo = detail?.podcast ?? {
              id: currentView.podcastId,
              title: currentView.title || 'Podcast',
              author: currentView.author || 'Creador',
              coverUrl: currentView.coverUrl || '',
              genre: 'Podcast',
            };
            const episodes = detail?.episodes ?? [];
            const epTracks = episodes.map(episodeToTrack);
            return (
              <div className="pb-10">
                <div className="bg-gradient-to-b from-[#3b2957] via-[#1f172b] to-[#121212] px-6 py-7 flex flex-col sm:flex-row items-start sm:items-end gap-6">
                  <CoverImage
                    src={showInfo.coverUrl}
                    alt={showInfo.title}
                    sizeClass="w-40 h-40 md:w-48 md:h-48"
                    className="rounded-lg shadow-2xl shrink-0"
                  />
                  <div className="space-y-2 min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wider text-purple-300">
                      Podcast · {showInfo.genre}
                    </p>
                    <h1 className="text-3xl md:text-5xl font-extrabold text-white tracking-tight">
                      {showInfo.title}
                    </h1>
                    <p className="text-sm text-zinc-200 font-semibold">{showInfo.author}</p>
                    {episodes.length > 0 && (
                      <p className="text-xs text-zinc-400">
                        {episodes.length} episodios recientes disponibles
                      </p>
                    )}
                  </div>
                </div>

                <div className="px-6 py-5 space-y-5">
                  {episodes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => playTrackNow(epTracks[0], epTracks)}
                      className="px-5 py-2.5 rounded-full bg-[#1ed760] hover:scale-105 text-black text-xs font-bold inline-flex items-center gap-2 transition-transform shadow-xl"
                    >
                      <Play className="w-4 h-4 fill-black" />
                      Reproducir último episodio
                    </button>
                  )}

                  {loadingPodcastDetail && episodes.length === 0 ? (
                    <p className="text-sm text-zinc-400 py-6">Cargando episodios del podcast...</p>
                  ) : episodes.length === 0 ? (
                    <div className="py-10 text-center border border-white/10 rounded-lg bg-[#181818]">
                      <p className="text-sm text-zinc-400">
                        No se encontraron episodios reproducibles para este programa.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-white/10 bg-[#181818] rounded-xl overflow-hidden">
                      {episodes.map((ep, idx) => {
                        const tr = epTracks[idx];
                        const active = currentTrackId === tr.id;
                        return (
                          <div
                            key={ep.id}
                            onClick={() => {
                              if (active) handleTogglePlay();
                              else playTrackNow(tr, epTracks);
                            }}
                            className={`p-4 flex items-start justify-between gap-4 cursor-pointer transition-colors ${
                              active ? 'bg-white/10' : 'hover:bg-white/[0.05]'
                            }`}
                          >
                            <div className="flex items-start gap-3.5 min-w-0 flex-1">
                              <CoverImage
                                src={ep.coverUrl}
                                alt={ep.title}
                                sizeClass="w-12 h-12"
                                className="rounded shrink-0 mt-0.5"
                              />
                              <div className="min-w-0 space-y-1">
                                <p
                                  className={`text-sm font-bold leading-snug ${
                                    active ? 'text-[#1db954]' : 'text-white'
                                  }`}
                                >
                                  {ep.title}
                                </p>
                                {ep.description && (
                                  <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                                    {ep.description}
                                  </p>
                                )}
                                <p className="text-[11px] text-zinc-500 font-mono-tabular">
                                  {ep.releaseDate ? `${ep.releaseDate} · ` : ''}
                                  {formatDurationMs(ep.durationMs)}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (active) handleTogglePlay();
                                else playTrackNow(tr, epTracks);
                              }}
                              aria-label={active && isPlaying ? `Pausar ${ep.title}` : `Reproducir ${ep.title}`}
                              className="w-9 h-9 rounded-full bg-[#1ed760] text-black flex items-center justify-center shrink-0 hover:scale-105 transition-transform shadow-md mt-1"
                            >
                              {active && isPlaying ? (
                                <Pause className="w-4 h-4 fill-black" />
                              ) : (
                                <Play className="w-4 h-4 fill-black ml-0.5" />
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* IMPORTER VIEW */}
          {currentView.type === 'import' && (
            <div className="px-6 py-6">
              <SpotifyImporter onImportComplete={handleImportComplete} />
            </div>
          )}
        </main>

        {/* Right Panel: Now Playing / Queue / Lyrics / EQ */}
        {activeDrawer && (
          <RightPanel
            activeTab={activeDrawer}
            currentTrack={currentTrack}
            artistInfo={
              currentTrack
                ? dynamicArtists[currentTrack.artist] ?? artistInfoByName[currentTrack.artist]
                : undefined
            }
            lyricsData={currentTrack ? lyricsByTrackId[currentTrack.id] : undefined}
            lyricsOffsetSec={currentTrack ? lyricsOffsetByTrackId[currentTrack.id] ?? 0 : 0}
            onAdjustLyricsOffset={handleAdjustLyricsOffset}
            isPlaying={isPlaying}
            positionSec={positionSec}
            queue={queue}
            upcomingContext={upcomingContext}
            isFavorite={Boolean(
              currentTrack &&
                (currentTrack.source === 'radio'
                  ? favoriteRadioSet.has(currentTrack.id)
                  : favoriteSet.has(currentTrack.id)),
            )}
            followedArtists={followedArtistsSet}
            eqPreset={eqPreset}
            eqBands={eqBands}
            onClose={() => setActiveDrawer(null)}
            onSelectTab={(tab) => setActiveDrawer(tab)}
            onPlayTrack={(track) => playTrackNow(track)}
            onSeek={(sec) => {
              setPositionSec(sec);
              audioEngine.seek(sec);
            }}
            onToggleFavorite={() => {
              if (currentTrack) handleToggleFavorite(currentTrack);
            }}
            onToggleFollowArtist={handleToggleFollowArtist}
            onOpenArtist={openArtist}
            onOpenAlbum={(albumName, artistHint, albumId) => {
              if (currentTrack?.source === 'radio') {
                navigateTo({ type: 'radio' });
              } else if (currentTrack?.source === 'podcast' && currentTrack.albumId) {
                void openPodcast(
                  currentTrack.albumId,
                  currentTrack.album,
                  currentTrack.artist,
                  currentTrack.coverUrl,
                );
              } else {
                void openAlbum(albumName, artistHint, albumId);
              }
            }}
            onMoveQueueItem={handleMoveQueueItem}
            onRemoveFromQueue={(index) =>
              setQueue((prev) => prev.filter((_, i) => i !== index))
            }
            onClearQueue={() => setQueue([])}
            onSelectEqPreset={handleSelectEqPreset}
            onUpdateEqBand={handleUpdateEqBand}
          />
        )}
      </div>

      {/* Bottom Black Spotify Player Bar */}
      <PlayerBar
        currentTrack={currentTrack}
        isPlaying={isPlaying}
        positionSec={positionSec}
        durationSec={durationSec}
        volume={volume}
        muted={muted}
        shuffle={shuffle}
        repeatMode={repeatMode}
        isFavorite={Boolean(
          currentTrack &&
            (currentTrack.source === 'radio'
              ? favoriteRadioSet.has(currentTrack.id)
              : favoriteSet.has(currentTrack.id)),
        )}
        activeDrawer={activeDrawer}
        audioQuality={audioQuality}
        sleepMinutesLeft={sleepMinutesLeft}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrevTrack}
        onNext={handleNextTrack}
        onSeek={(sec) => {
          setPositionSec(sec);
          audioEngine.seek(sec);
        }}
        onVolumeChange={handleVolumeChange}
        onToggleMute={handleToggleMute}
        onToggleShuffle={handleToggleShuffle}
        onCycleRepeat={handleCycleRepeat}
        onToggleFavorite={() => {
          if (currentTrack) handleToggleFavorite(currentTrack);
        }}
        onToggleDrawer={(tab) => setActiveDrawer((curr) => (curr === tab ? null : tab))}
        onOpenArtist={openArtist}
        onOpenAlbum={openAlbum}
        onOpenRadio={() => navigateTo({ type: 'radio' })}
        onOpenPodcast={(podcastId, title, author, coverUrl) =>
          void openPodcast(podcastId, title, author, coverUrl)
        }
        onChangeQuality={handleChangeQuality}
        onSetSleepTimer={(mins) => {
          setSleepMinutesLeft(mins);
          showToast(
            mins === null
              ? 'Temporizador desactivado'
              : `La música se pausará en ${mins} minutos`,
          );
        }}
        onOpenFullscreen={() => setFullscreenOpen(true)}
      />

      {/* Fullscreen Now Playing Overlay */}
      {fullscreenOpen && currentTrack && (
        <FullscreenPlayer
          track={currentTrack}
          lyricsData={lyricsByTrackId[currentTrack.id]}
          lyricsOffsetSec={lyricsOffsetByTrackId[currentTrack.id] ?? 0}
          onAdjustLyricsOffset={handleAdjustLyricsOffset}
          isPlaying={isPlaying}
          positionSec={positionSec}
          durationSec={durationSec}
          volume={volume}
          muted={muted}
          shuffle={shuffle}
          repeatMode={repeatMode}
          isFavorite={
            currentTrack.source === 'radio'
              ? favoriteRadioSet.has(currentTrack.id)
              : favoriteSet.has(currentTrack.id)
          }
          onClose={() => setFullscreenOpen(false)}
          onTogglePlay={handleTogglePlay}
          onPrev={handlePrevTrack}
          onNext={handleNextTrack}
          onSeek={(sec) => {
            setPositionSec(sec);
            audioEngine.seek(sec);
          }}
          onVolumeChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
          onToggleShuffle={handleToggleShuffle}
          onCycleRepeat={handleCycleRepeat}
          onToggleFavorite={() => handleToggleFavorite(currentTrack)}
          onDownloadTrack={(t) => void handleDownloadTrack(t)}
        />
      )}

      {/* Playlist Create/Edit Modal */}
      {playlistModal && (
        <PlaylistModal
          mode={playlistModal.mode}
          initialName={playlistModal.mode === 'edit' ? playlistModal.playlist.name : ''}
          initialDescription={
            playlistModal.mode === 'edit' ? playlistModal.playlist.description : ''
          }
          onClose={() => setPlaylistModal(null)}
          onSave={handleSavePlaylistModal}
        />
      )}

      {/* Version Picker / Re-search Modal */}
      <VersionPickerModal
        track={versionPickerTrack}
        onClose={() => setVersionPickerTrack(null)}
        onSelectVersion={handleSelectTrackVersion}
        onAutoResearch={handleAutoResearchTrack}
      />

      {/* GitHub ZIP Export Modal */}
      {githubZipModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#181818] border border-white/10 rounded-2xl p-5 shadow-2xl text-white">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#1db954]/15 flex items-center justify-center shrink-0">
                  <FolderArchive className="w-5 h-5 text-[#1db954]" />
                </div>
                <div>
                  <h3 className="text-base font-bold leading-tight">Exportar ZIP para GitHub</h3>
                  <p className="text-xs text-zinc-400">
                    Incluye el proyecto completo y <span className="text-zinc-200 font-medium">LEEME.md</span> sin claves privadas
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGithubZipModalOpen(false)}
                aria-label="Cerrar"
                className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {githubZipError && (
              <div className="mb-4 p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-200">
                {githubZipError}
              </div>
            )}

            <div className="space-y-2.5">
              {downloadingZip ? (
                <button
                  type="button"
                  disabled
                  className="w-full py-2.5 px-4 rounded-full bg-[#1db954]/70 text-black text-sm font-bold flex items-center justify-center gap-2 cursor-wait"
                >
                  <Download className="w-4 h-4 animate-bounce" />
                  <span>Generando sonora-github.zip...</span>
                </button>
              ) : zipBlobUrl ? (
                <a
                  href={zipBlobUrl}
                  download="sonora-github.zip"
                  className="w-full py-2.5 px-4 rounded-full bg-[#1ed760] hover:bg-[#1db954] text-black text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    Descargar sonora-github.zip{zipSizeMb ? ` (${zipSizeMb} MB)` : ''}
                  </span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleDownloadGithubZip()}
                  className="w-full py-2.5 px-4 rounded-full bg-[#1ed760] hover:bg-[#1db954] text-black text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>Reintentar descarga ZIP</span>
                </button>
              )}

              <a
                href="/api/export/github-zip"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2.5 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Abrir descarga directa en nueva pestaña</span>
              </a>
            </div>

            <div className="mt-4 pt-4 border-t border-white/10 space-y-2">
              <p className="text-[11px] text-zinc-400">
                Si la vista previa bloquea las descargas automáticas, abre la descarga en una pestaña nueva o copia este enlace en tu navegador:
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={
                    typeof window !== 'undefined'
                      ? `${window.location.origin}/api/export/github-zip`
                      : '/api/export/github-zip'
                  }
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-black/50 border border-white/10 text-[11px] text-zinc-300 font-mono truncate focus:outline-none focus:border-[#1db954]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyZipLink()}
                  className="px-3 py-1.5 rounded-lg bg-[#242424] hover:bg-[#303030] text-xs font-semibold text-white flex items-center gap-1.5 shrink-0 transition-colors"
                >
                  {zipLinkCopied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#1db954]" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copiar</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Style Selector Overlay (outside scroll/overflow containers so it is never clipped) */}
      {styleMenuOpen && recommendedStyles.length > 0 && (
        <div
          className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setStyleMenuOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Elegir estilo musical"
        >
          <div
            className="w-[min(340px,calc(100vw-2rem))] max-h-[72dvh] bg-[#242424] border border-white/15 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
              <h3 className="text-sm font-bold text-white">Elegir estilo musical</h3>
              <button
                type="button"
                onClick={() => setStyleMenuOpen(false)}
                aria-label="Cerrar menú de estilos"
                className="p-1 rounded-full text-zinc-300 hover:text-white hover:bg-white/10 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto py-1.5" role="listbox">
              <button
                type="button"
                role="option"
                aria-selected={selectedHomeStyle === 'all'}
                onClick={() => {
                  setSelectedHomeStyle('all');
                  setStyleMenuOpen(false);
                }}
                className={`w-full px-4 py-2.5 text-left text-sm flex items-center justify-between hover:bg-white/10 transition-colors ${
                  selectedHomeStyle === 'all' ? 'text-[#1db954] font-bold' : 'text-zinc-100'
                }`}
              >
                <span>Todos los estilos</span>
                {selectedHomeStyle === 'all' && <Check className="w-4 h-4 shrink-0" />}
              </button>
              <div className="my-1.5 border-t border-white/10" />
              {recommendedStyles.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  role="option"
                  aria-selected={selectedHomeStyle === st.id}
                  onClick={() => {
                    setSelectedHomeStyle(st.id);
                    setStyleMenuOpen(false);
                  }}
                  className={`w-full px-4 py-2.5 text-left text-sm flex items-center justify-between hover:bg-white/10 transition-colors ${
                    selectedHomeStyle === st.id ? 'text-[#1db954] font-bold' : 'text-zinc-100'
                  }`}
                >
                  <span>{st.label}</span>
                  {selectedHomeStyle === st.id && <Check className="w-4 h-4 shrink-0" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Track Playback Error Detail Modal */}
      {selectedTrackError && (() => {
        const allErrors = Object.values(trackErrors).sort((a, b) => b.timestamp - a.timestamp);
        const singleReport = formatTrackErrorReport(selectedTrackError);
        const allReport = allErrors
          .map((e, i) => `[${i + 1}/${allErrors.length}]\n${formatTrackErrorReport(e)}`)
          .join('\n\n---\n\n');
        return (
          <div
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
            onClick={() => {
              setSelectedTrackError(null);
              setCopiedErrorMode(null);
            }}
          >
            <div
              className="w-full max-w-md bg-[#1f1f1f] border border-amber-500/30 rounded-xl shadow-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-9 h-9 rounded-full bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                    <AlertCircle className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-white truncate">
                      {selectedTrackError.title}
                    </h3>
                    <p className="text-xs text-zinc-400 truncate">
                      {selectedTrackError.artist}
                      {selectedTrackError.album ? ` · ${selectedTrackError.album}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTrackError(null);
                    setCopiedErrorMode(null);
                  }}
                  aria-label="Cerrar"
                  className="p-1 text-zinc-400 hover:text-white rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="bg-black/40 border border-white/10 rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-amber-300">Motivo del error</span>
                  <span className="text-[10px] font-mono text-zinc-400 bg-white/10 px-2 py-0.5 rounded">
                    {selectedTrackError.code}
                  </span>
                </div>
                <p className="text-sm text-zinc-100 leading-snug">{selectedTrackError.message}</p>
                {selectedTrackError.detail && (
                  <p className="text-xs text-zinc-400 leading-relaxed">{selectedTrackError.detail}</p>
                )}
                {selectedTrackError.sourcesChecked && selectedTrackError.sourcesChecked.length > 0 && (
                  <p className="text-[11px] text-zinc-500 pt-1">
                    Fuentes consultadas: {selectedTrackError.sourcesChecked.join(', ')}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-zinc-400">
                  Datos para copiar y enviarme:
                </span>
                <pre className="text-[11px] font-mono text-zinc-300 bg-black/50 border border-white/10 rounded-lg p-2.5 whitespace-pre-wrap break-words select-all max-h-40 overflow-y-auto">
                  {singleReport}
                </pre>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void copyTextToClipboard(singleReport).then((ok) => {
                      if (ok) {
                        setCopiedErrorMode('single');
                        showToast('Error copiado al portapapeles');
                        window.setTimeout(() => setCopiedErrorMode((m) => (m === 'single' ? null : m)), 2000);
                      } else {
                        showToast('No se pudo copiar automáticamente; selecciona el texto de arriba');
                      }
                    });
                  }}
                  className="px-3 py-2 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 rounded-full inline-flex items-center gap-1.5 transition-colors"
                >
                  {copiedErrorMode === 'single' ? (
                    <Check className="w-3.5 h-3.5 text-[#1ed760]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedErrorMode === 'single' ? 'Copiado' : 'Copiar error'}</span>
                </button>
                {allErrors.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextToClipboard(allReport).then((ok) => {
                        if (ok) {
                          setCopiedErrorMode('all');
                          showToast(`${allErrors.length} errores copiados`);
                          window.setTimeout(() => setCopiedErrorMode((m) => (m === 'all' ? null : m)), 2000);
                        } else {
                          showToast('No se pudo copiar automáticamente');
                        }
                      });
                    }}
                    className="px-3 py-2 text-xs font-semibold text-amber-200 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 rounded-full inline-flex items-center gap-1.5 transition-colors"
                  >
                    {copiedErrorMode === 'all' ? (
                      <Check className="w-3.5 h-3.5 text-[#1ed760]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedErrorMode === 'all'
                        ? 'Todos copiados'
                        : `Copiar todos (${allErrors.length})`}
                    </span>
                  </button>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTrackError(null);
                    setCopiedErrorMode(null);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-zinc-300 hover:text-white bg-white/10 hover:bg-white/15 rounded-full transition-colors"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const tr = tracksById[selectedTrackError.trackId];
                    const id = selectedTrackError.trackId;
                    setSelectedTrackError(null);
                    setCopiedErrorMode(null);
                    setTrackErrors((prev) => {
                      const next = { ...prev };
                      delete next[id];
                      return next;
                    });
                    if (tr) playTrackNow(tr);
                  }}
                  className="px-4 py-2 text-xs font-bold text-black bg-[#1ed760] hover:bg-[#1fdf64] rounded-full inline-flex items-center gap-1.5 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reintentar</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Subtle Toast */}
      {toastMsg && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 px-4 py-2 bg-[#1ed760] text-black text-xs font-bold rounded-full shadow-2xl max-w-[90vw] truncate">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
